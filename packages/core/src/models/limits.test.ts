import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { OneDb } from "../db/oneDb.js";
import { MemoryHub } from "../memory/memoryHub.js";
import { Notices } from "../notices.js";
import { updateSettings } from "../settings/settings.js";
import { textOf } from "../texts.js";
import { claudeLimits, codexLimits, hitLimit, LimitLog, limitText, type LimitReading } from "./limits.js";
import { askModel } from "./providers.js";
import { answerChat, type ChatRequest } from "./routing.js";
import { UsageLog } from "./usage.js";

let dir: string;
let db: OneDb;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "solum-limits-"));
  db = new OneDb({ workspaceDir: dir });
  vi.stubEnv("PATH", dir);
  vi.stubEnv("OLLAMA_HOST", "127.0.0.1:9");
});
afterEach(() => {
  vi.unstubAllEnvs();
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

const HOUR = 3_600_000;
const seconds = (date: Date) => Math.floor(date.getTime() / 1000);
const event = (info: unknown) => ({ type: "rate_limit_event", rate_limit_info: info });
const noon = new Date(2030, 0, 10, 12);
const inHours = (hours: number, from = noon) => new Date(from.getTime() + hours * HOUR);

describe("what Claude reports", () => {
  it("reads each window with its share and its reset", () => {
    expect(claudeLimits([event({
      status: "allowed_warning", resetsAt: seconds(inHours(50)), rateLimitType: "seven_day", utilization: 0.94, overageStatus: "allowed", overageResetsAt: seconds(inHours(500)),
      unifiedWindows: { five_hour: { utilization: 0.29, resetsAt: seconds(inHours(2)), status: "allowed" }, seven_day: { utilization: 0.94, resetsAt: seconds(inHours(50)), status: "allowed_warning" } },
    })], noon)).toEqual([
      { window: "five_hour", usedPct: 29, reached: false, resetsAt: inHours(2).toISOString() },
      { window: "seven_day", usedPct: 94, reached: false, resetsAt: inHours(50).toISOString() },
    ]);
    // Older versions name one window, and not how much of it is used.
    expect(claudeLimits([event({ status: "allowed", resetsAt: seconds(inHours(2)), rateLimitType: "five_hour" })], noon))
      .toEqual([{ window: "five_hour", reached: false, resetsAt: inHours(2).toISOString() }]);
  });

  it("gives nothing for a form that it does not know", () => {
    for (const info of [undefined, null, 5, "five_hour", [], {}, { rateLimitType: "overage", status: "rejected", resetsAt: seconds(inHours(2)) }, { rateLimitType: "one_year", utilization: 0.5 },
      { rateLimitType: "constructor", utilization: 0.5 }, { unifiedWindows: 7 }, { unifiedWindows: { five_hour: null, seven_day: "x", other: { utilization: 1 } } }]) {
      expect(claudeLimits([event(info)], noon), JSON.stringify(info)).toEqual([]);
    }
    for (const value of [52, -0.1, "0.5", null, {}]) expect(claudeLimits([event({ rateLimitType: "five_hour", utilization: value })], noon)).toEqual([{ window: "five_hour", reached: false }]);
    for (const value of [seconds(inHours(-1)), inHours(2).getTime(), "soon", 1.5, null]) {
      expect(claudeLimits([event({ rateLimitType: "five_hour", utilization: 0.5, resetsAt: value })], noon)).toEqual([{ window: "five_hour", usedPct: 50, reached: false }]);
    }
  });

  it("takes only the name of the window from the words of an error", () => {
    const words = (result: string, is_error = true) => claudeLimits([{ type: "result", is_error, result }], noon);
    expect(words("You've hit your weekly limit · resets 11am (UTC)")).toEqual([{ window: "seven_day", reached: true }]);
    expect(words("You've hit your Opus limit")).toEqual([{ window: "seven_day_opus", reached: true }]);
    expect(words("You've hit your monthly spend limit")).toEqual([]);
    // An answer that talks about limits is no limit.
    expect(words("You've hit your weekly limit", false)).toEqual([]);
  });
});

describe("what Codex reports", () => {
  const failed = (message: unknown) => codexLimits([{ type: "turn.failed", error: { message } }], noon, noon);

  it("reads when to try again, by the time of this computer", () => {
    expect(failed("You’ve hit your usage limit. Upgrade to Pro (https://chatgpt.com/explore/pro) or try again at 3:45 PM.")).toEqual([{ reached: true, resetsAt: new Date(2030, 0, 10, 15, 45).toISOString() }]);
    expect(failed("You've hit your usage limit. Try again at Jan 13th, 2030 12:05 AM.")).toEqual([{ reached: true, resetsAt: new Date(2030, 0, 13, 0, 5).toISOString() }]);
    expect(codexLimits([{ type: "error", message: "stream disconnected before completion: You've hit your usage limit. Try again at 9:00 PM." }], noon, noon)).toMatchObject([{ resetsAt: new Date(2030, 0, 10, 21).toISOString() }]);
  });

  it("knows no time when none was given, or when it can be another day", () => {
    for (const message of ["You've hit your usage limit. Try again later.", "You've hit your usage limit. Try again at 25:00 PM.", "You've hit your usage limit. Try again at 11:00 AM.",
      "You've hit your usage limit. Try again at Foo 3rd, 2030 9:00 PM.", "You've hit your usage limit. Try again at Jan 3rd, 2099 9:00 PM."]) expect(failed(message), message).toEqual([{ reached: true }]);
    const before = new Date(2030, 0, 9, 23, 59);
    expect(codexLimits([{ type: "turn.failed", error: { message: "You've hit your usage limit. Try again at 11:59 PM." } }], before, new Date(2030, 0, 10, 0, 0, 5))).toEqual([{ reached: true }]);
    for (const message of [undefined, null, 5, "Quota exceeded. Check your plan and billing details.", "Reconnecting... 1/5"]) expect(failed(message)).toEqual([]);
    expect(codexLimits([{ type: "error", message: "You've hit your usage limit. Try again at 3:45 PM." }, { type: "turn.completed" }], noon, noon)).toEqual([]);
    expect(codexLimits([{ type: "turn.failed" }, { type: "error" }], noon, noon)).toEqual([]);
  });
});

/** A stand-in that notes how it was called, prints these lines and exits. */
function install(command: string, lines: (object | string)[], exit = 0) {
  writeFileSync(join(dir, command), `#!${process.execPath}
    const fs = require("node:fs");
    fs.writeFileSync(${JSON.stringify(join(dir, `${command}.json`))}, JSON.stringify({ args: process.argv.slice(2), input: fs.readFileSync(0, "utf8") }));
    console.log(${JSON.stringify(lines.map((line) => (typeof line === "string" ? line : JSON.stringify(line))).join("\n"))}); process.exitCode = ${exit};`);
  chmodSync(join(dir, command), 0o755);
}
const called = (command: string) => JSON.parse(readFileSync(join(dir, `${command}.json`), "utf8")) as { args: string[]; input: string };
const ok = (result = "From Claude") => ({ type: "result", is_error: false, result });
const codexOk = [{ type: "item.completed", item: { type: "agent_message", text: "From Codex" } }, { type: "turn.completed" }];
const REJECTED = { type: "result", is_error: true, result: "You've hit your weekly limit · resets 11am (UTC)" };
const chat = (request: Partial<ChatRequest> = {}, at = new Date()) => answerChat(db, {
  message: "What is new?", modelId: "auto", contextSnippets: [], recordStats: { total: 0, tasks: 0, projects: 0, events: 0 }, ...request,
}, { now: () => at });
/** The stand-ins are run at the real time, so their resets are ahead of that. */
const soon = (hours: number) => new Date(Math.floor(Date.now() / 1000) * 1000 + hours * HOUR);

describe("askModel", () => {
  it("gives the readings along with an answer, and never fails because of them", async () => {
    install("claude", [event({ status: "allowed", rateLimitType: "five_hour", utilization: 0.1 }), ok()]);
    expect(await askModel("claude", { system: "", prompt: "Hi" })).toEqual({ text: "From Claude", limits: [{ window: "five_hour", usedPct: 10, reached: false }] });
    install("claude", ['{"type":"rate_limit_event","rate_limit_info":{"st', event(null), event({ unifiedWindows: [1] }), "[debug] request", ok()]);
    expect(await askModel("claude", { system: "", prompt: "Hi" })).toEqual({ text: "From Claude" });
  });

  it("says when a limit resets, without the program's offers to buy more", async () => {
    const reset = soon(30);
    install("claude", [event({ status: "rejected", resetsAt: seconds(reset), rateLimitType: "seven_day", overageStatus: "rejected" }), REJECTED], 1);
    const error = await askModel("claude", { system: "", prompt: "Hi" }).catch((failure: unknown) => failure as Error);
    expect(error).toMatchObject({ kind: "limit", message: expect.stringMatching(/^Claude: Its weekly limit is used up\. It resets on \w{3} \d+, \d+:\d\d [AP]M\.$/) });
    expect(textOf(error)).toEqual({ key: "{name}: {reason}", params: { name: "Claude", reason: limitText({ window: "seven_day", resetsAt: reset.toISOString() }) } });
    const year = soon(48), stamp = `${year.toLocaleString("en-US", { month: "short" })} ${year.getDate()}th, ${year.getFullYear()} 9:00 PM`;
    install("codex", [{ type: "turn.failed", error: { message: `You've hit your usage limit. Visit https://chatgpt.com/codex/settings/usage to purchase more credits or try again at ${stamp}.` } }], 1);
    const other = await askModel("codex", { system: "", prompt: "Hi" }).catch((failure: unknown) => failure as Error);
    expect(other).toMatchObject({ kind: "limit", message: expect.stringMatching(/^Codex: Its limit is used up\. It resets on .* 9:00 PM\.$/) });
  });

  it("knows a limit also when the program ends without a word about it", async () => {
    install("claude", [event({ status: "rejected", resetsAt: seconds(soon(3)), rateLimitType: "five_hour" })], 1);
    await expect(askModel("claude", { system: "", prompt: "Hi" })).rejects.toMatchObject({ kind: "limit", message: expect.stringContaining("5-hour limit is used up") });
    // Near a limit is not at one.
    install("claude", [event({ status: "allowed_warning", resetsAt: seconds(soon(3)), rateLimitType: "five_hour", utilization: 0.97 })], 1);
    await expect(askModel("claude", { system: "", prompt: "Hi" })).rejects.toMatchObject({ kind: "failed", message: expect.stringContaining("exit code 1") });
  });
});

it("passes nothing to a program that could agree to paid use, and nothing but the request as input", async () => {
  // The whole lists, so that each new argument has to be looked at here: does it buy, raise or confirm anything?
  const claude = (tools: string) => ["-p", "--output-format", "stream-json", "--verbose", "--system-prompt-file", "instructions.txt", "--tools", tools, "--strict-mcp-config", "--setting-sources", "",
    "--disable-slash-commands", "--permission-mode", "dontAsk", "--no-session-persistence"];
  const codex = (search: string) => ["exec", "--json", "--ephemeral", "--skip-git-repo-check", "--ignore-user-config", "--ignore-rules", "--sandbox", "read-only", "-c", `web_search="${search}"`,
    ...["shell_tool", "unified_exec", "view_image", "apps", "plugins", "hooks", "multi_agent", "browser_use", "computer_use", "image_generation"].flatMap((name) => ["-c", `features.${name}=false`]), "-"];
  install("claude", [ok()]);
  install("codex", codexOk);
  const request = { system: "Rules.", prompt: "/usage-credits yes" };
  await askModel("claude", request);
  expect(called("claude")).toEqual({ args: claude(""), input: request.prompt });
  await askModel("claude", { ...request, web: true, effort: "low" });
  expect(called("claude").args).toEqual([...claude("WebSearch").toSpliced(1, 0, "--effort", "low"), "--allowedTools", "WebSearch"]);
  await askModel("codex", request);
  expect(called("codex")).toEqual({ args: codex("disabled"), input: `Rules.\n\n${request.prompt}` });
  await askModel("codex", { ...request, web: true, effort: "low" });
  expect(called("codex").args).toEqual(codex("live").toSpliced(1, 0, "-c", 'model_reasoning_effort="low"'));
});

describe("Auto at a limit", () => {
  const limited = (reset: Date) => install("claude", [event({ status: "rejected", resetsAt: seconds(reset), rateLimitType: "five_hour", utilization: 1 }), REJECTED], 1);
  beforeEach(() => updateSettings(db, { models: { providerPriority: ["claude", "codex"] } }));

  it("says which limit, when it resets and who answered, and asks again only after the reset, also after a restart", async () => {
    const reset = soon(4);
    install("codex", codexOk);
    limited(reset);
    const { modelUsed, routing } = await chat();
    expect(modelUsed).toBe("codex");
    // The words name the weekly limit too, but only the event says when.
    expect(routing!.skipped).toEqual([{ model: "claude", reason: expect.stringContaining("Claude: Its 5-hour limit is used up. It resets on"), limit: { window: "five_hour", resetsAt: reset.toISOString() } }]);
    expect(new UsageLog(db).list(2)[1]).toMatchObject({ model: "claude", status: "limit", limit: { window: "five_hour", resetsAt: reset.toISOString() }, error: expect.not.stringContaining("hit your") });

    db.close();
    db = new OneDb({ workspaceDir: dir });
    install("claude", [ok()]);
    rmSync(join(dir, "claude.json"), { force: true });
    expect((await chat()).routing!.skipped).toEqual([{ model: "claude", reason: expect.stringMatching(/^Its 5-hour limit is used up\. It resets on/), limit: { window: "five_hour", resetsAt: reset.toISOString() } }]);
    expect(existsSync(join(dir, "claude.json"))).toBe(false);
    expect((await chat({}, new Date(reset.getTime() + 1000))).modelUsed).toBe("claude");
  });

  it("goes back to it at once when the user got an answer from it by hand, or wants no other", async () => {
    install("codex", codexOk);
    limited(soon(4));
    await chat();
    install("claude", [ok()]);
    updateSettings(db, { models: { autoFallbackOnRateLimit: false } });
    expect((await chat()).modelUsed).toBe("claude");
    updateSettings(db, { models: { autoFallbackOnRateLimit: true } });
    limited(soon(4));
    await chat();
    install("claude", [ok()]);
    expect((await chat()).modelUsed).toBe("codex");
    expect((await chat({ modelId: "claude" })).modelUsed).toBe("claude");
    expect((await chat()).modelUsed).toBe("claude");
  });

  it("switches nothing by itself in Manual, and never sends a message elsewhere that has to stay here", async () => {
    install("codex", codexOk);
    limited(soon(4));
    await expect(chat({ modelId: "claude" })).rejects.toThrow(/^Claude: Its 5-hour limit is used up\. It resets on/);
    await expect(chat({ onDevice: true })).rejects.toThrow("does not run on this computer");
    expect(existsSync(join(dir, "codex.json"))).toBe(false);
  });
});

describe("LimitLog", () => {
  const save = (readings: LimitReading[], now: Date, answered = true) => new LimitLog(db).save("claude", readings, { answered, now });
  const list = (now: Date) => new LimitLog(db).list(now);
  const week = { window: "seven_day", usedPct: 60, reached: false, resetsAt: inHours(20).toISOString() } as const;

  it("shows no window as used that has started over since", () => {
    save([week, { window: "five_hour", usedPct: 90, reached: false }], noon);
    expect(list(inHours(1))).toMatchObject([{ window: "five_hour", usedPct: 90, over: false, at: noon.toISOString() }, { window: "seven_day", usedPct: 60, over: false }]);
    // Five hours later it has started over, also when nobody said when.
    const [five, seven] = list(inHours(20));
    expect(five).toEqual({ model: "claude", window: "five_hour", at: noon.toISOString(), over: true, reached: false, room: false });
    expect(seven).toMatchObject({ over: true, reached: false, room: false });
    expect(seven).not.toHaveProperty("usedPct");
  });

  it("forgets a limit once the program answers again, and keeps a reset that it named before", () => {
    save([{ ...week, reached: true, usedPct: 100 }], noon, false);
    save([{ window: "seven_day", reached: true }], inHours(1), false);
    expect(list(inHours(1))).toMatchObject([{ reached: true, resetsAt: week.resetsAt }]);
    new LimitLog(db).save("codex", [{ reached: true, resetsAt: inHours(3).toISOString() }], { answered: false, now: noon });
    expect(list(inHours(1))).toHaveLength(2);
    save([], inHours(2));
    new LimitLog(db).save("codex", [], { answered: true, now: inHours(2) });
    expect(list(inHours(2))).toEqual([expect.objectContaining({ model: "claude", reached: false, over: false })]);
    expect(list(inHours(2))[0]).not.toHaveProperty("usedPct");
  });

  it("hints at room only shortly before the reset and by a fresh value", () => {
    save([week], noon);
    expect(list(inHours(0.5))[0]!.room).toBe(true);
    expect(list(inHours(2))[0]!.room).toBe(false);
    save([{ ...week, resetsAt: inHours(100).toISOString() }], noon);
    expect(list(noon)[0]!.room).toBe(false);
    save([{ ...week, usedPct: 76 }], noon);
    expect(list(noon)[0]!.room).toBe(false);
    save([{ window: "seven_day", reached: false, resetsAt: week.resetsAt }], noon);
    expect(list(noon)[0]!.room).toBe(false);
  });

  it("takes the limit that lasts longest", () => {
    expect(hitLimit([])).toBeUndefined();
    expect(hitLimit([{ window: "five_hour", reached: true, resetsAt: inHours(1).toISOString() }, { window: "seven_day", reached: true, resetsAt: inHours(9).toISOString() }, { window: "seven_day_opus", reached: false }]))
      .toEqual({ window: "seven_day", resetsAt: inHours(9).toISOString() });
  });

  it("warns once for each window from the user's mark on, also after a restart, and not at all when that is off", async () => {
    const hub = new MemoryHub(dir);
    await hub.init();
    const warnings = async (now: Date) => (await new Notices(db, hub).list(now)).notices.filter(({ kind }) => kind === "limit");
    save([{ ...week, usedPct: 79 }], noon);
    expect(await warnings(noon)).toEqual([]);
    save([{ ...week, usedPct: 80 }], noon);
    const [first, ...rest] = await warnings(noon);
    expect(first).toMatchObject({ kind: "limit", model: "claude", window: "seven_day", usedPct: 80, reached: false, resetsAt: week.resetsAt, seen: false });
    expect(rest).toEqual([]);
    await new Notices(db, hub).markSeen([first!.id], noon);
    db.close();
    db = new OneDb({ workspaceDir: dir });
    // More of the same window, whose reset is now given a few seconds later.
    save([{ ...week, usedPct: 95, resetsAt: inHours(20.001).toISOString() }], inHours(1));
    expect(await warnings(inHours(1))).toMatchObject([{ id: first!.id, usedPct: 95, seen: true }]);
    updateSettings(db, { models: { limitWarnings: false } });
    expect(await warnings(inHours(1))).toEqual([]);
    updateSettings(db, { models: { limitWarnings: true, limitWarningPct: 96 } });
    expect(await warnings(inHours(1))).toEqual([]);
    updateSettings(db, { models: { limitWarningPct: 50 } });
    expect(await warnings(inHours(1))).toMatchObject([{ seen: true }]);
    expect(await warnings(inHours(21))).toEqual([]);
    save([{ ...week, usedPct: 81, resetsAt: inHours(188).toISOString() }], inHours(22));
    expect(await warnings(inHours(22))).toMatchObject([{ seen: false }]);
    // Nobody can tell one window from the next without a reset time.
    save([{ window: "five_hour", usedPct: 99, reached: false }], inHours(22));
    expect(await warnings(inHours(22))).toHaveLength(1);
    expect(() => updateSettings(db, { models: { limitWarningPct: 0 } })).toThrow("from 1 to 100");
  });
});
