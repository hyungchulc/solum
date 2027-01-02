import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { OneDb } from "../db/oneDb.js";
import { MemoryHub } from "../memory/memoryHub.js";
import { Notices } from "../notices.js";
import { updateSettings } from "../settings/settings.js";
import { textOf } from "../texts.js";
import { afterAnswer, claudeLimits, codexLimits, hitLimit, LimitLog, limitText, type LimitReading } from "./limits.js";
import { askModel } from "./providers.js";
import { answerChat, type ChatRequest } from "./routing.js";
import { UsageLog } from "./usage.js";
import { runnable } from "../../../../scripts/testing/stand-in.mjs";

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
  rmSync(dir, { recursive: true, force: true, maxRetries: 10 });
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
    for (const info of [undefined, null, 5, "five_hour", [], {}, { rateLimitType: "overage", status: "allowed", resetsAt: seconds(inHours(2)) }, { rateLimitType: "one_year", utilization: 0.5 },
      { rateLimitType: "constructor", utilization: 0.5 }, { unifiedWindows: 7 }, { unifiedWindows: { five_hour: null, seven_day: "x", other: { utilization: 1 } } }]) {
      expect(claudeLimits([event(info)], noon), JSON.stringify(info)).toEqual([]);
    }
    for (const value of [52, -0.1, "0.5", null, {}]) expect(claudeLimits([event({ rateLimitType: "five_hour", utilization: value })], noon)).toStrictEqual([{ window: "five_hour" }]);
    for (const value of [0, seconds(inHours(-6)), seconds(inHours(7)), seconds(inHours(24 * 365)), inHours(2).getTime(), "soon", 1.5, null]) {
      expect(claudeLimits([event({ rateLimitType: "five_hour", utilization: 0.5, resetsAt: value })], noon)).toStrictEqual([{ window: "five_hour", usedPct: 50 }]);
    }
  });

  it("knows a limit without a name for it, unless there was an answer", () => {
    const refused = event({ rateLimitType: "seven_day_new", status: "rejected", resetsAt: seconds(inHours(2)) });
    expect(claudeLimits([refused], noon)).toEqual([{ reached: true }]);
    expect(claudeLimits([refused, { type: "result", is_error: true, result: "Request rejected." }], noon)).toEqual([{ reached: true }]);
    // Solum does not know this window, so it cannot tell what takes the limit back either. Only an answer does.
    expect(claudeLimits([refused, event({ rateLimitType: "seven_day_new", status: "allowed" })], noon)).toEqual([{ reached: true }]);
    expect(afterAnswer(claudeLimits([refused, { type: "result", is_error: false, result: "Hi" }], noon))).toEqual([]);
    // The same when it stands among the windows of an event that allows another one, also a later one.
    const nested = event({ rateLimitType: "seven_day", status: "allowed", unifiedWindows: { seven_day_new: { status: "rejected", utilization: 1 }, five_hour: { status: "allowed" } } });
    for (const events of [[nested], [nested, event({ rateLimitType: "five_hour", status: "allowed" })], [event({ status: "allowed", unifiedWindows: { seven_day_new: { status: "rejected" } } })]]) {
      expect(claudeLimits(events, noon).filter(({ reached }) => reached)).toEqual([{ reached: true }]);
      expect(afterAnswer(claudeLimits([...events, { type: "result", is_error: false, result: "Hi" }], noon)).some(({ reached }) => reached)).toBe(false);
    }
  });

  it("goes by the last word on each window, and marks one that has started over meanwhile", () => {
    const five = (info: object) => event({ rateLimitType: "five_hour", ...info }), reached = five({ status: "rejected", resetsAt: seconds(inHours(2)) });
    expect(claudeLimits([reached, five({ status: "allowed" })], noon)).toMatchObject([{ reached: false }]);
    // An event about another window that only says how much of this one is used.
    expect(claudeLimits([reached, event({ rateLimitType: "seven_day", status: "allowed", unifiedWindows: { five_hour: { utilization: 1 } } })], noon))
      .toMatchObject([{ window: "five_hour", reached: true, usedPct: 100, resetsAt: inHours(2).toISOString() }, { window: "seven_day", reached: false }]);
    const past = five({ status: "rejected", utilization: 1, resetsAt: seconds(inHours(-0.1)) });
    expect(claudeLimits([past], noon)).toEqual([{ window: "five_hour", usedPct: 100, reached: true, over: true }]);
    expect(claudeLimits([past, five({ status: "allowed", utilization: 0, resetsAt: seconds(inHours(4.9)) })], noon)).toEqual([{ window: "five_hour", usedPct: 0, reached: false, resetsAt: new Date(seconds(inHours(4.9)) * 1000).toISOString() }]);
  });

  it("does not mix the window that is over with the one that runs now", () => {
    const five = (hours: number, info: object = {}) => event({ rateLimitType: "five_hour", resetsAt: seconds(inHours(hours)), ...info }), rejected = { status: "rejected" };
    // Nobody said that the new window is used up, too.
    expect(claudeLimits([five(-0.1, rejected), five(4.9, { utilization: 0.01 })], noon)).toEqual([{ window: "five_hour", reached: true, over: true }]);
    for (const old of [{}, { status: "allowed" }, { status: "new_word" }]) {
      expect(claudeLimits([five(2, rejected), five(-0.1, old)], noon)).toEqual([{ window: "five_hour", reached: true, resetsAt: inHours(2).toISOString() }]);
    }
  });

  it("keeps the state of each window through every order of events and every end", () => {
    const reset = inHours(2), events = {
      rejected: event({ rateLimitType: "five_hour", status: "rejected", resetsAt: seconds(reset) }), statusless: event({ rateLimitType: "five_hour", utilization: 1 }),
      unknown: event({ rateLimitType: "five_hour", status: "throttled" }), week: event({ rateLimitType: "seven_day", status: "allowed" }),
      allowed: event({ rateLimitType: "five_hour", status: "allowed" }), unnamed: event({ rateLimitType: "one_year", status: "rejected" }),
    };
    type Name = keyof typeof events;
    const orders = (left: Name[]): Name[][] => [[], ...left.flatMap((name) => orders(left.filter((other) => other !== name)).map((rest) => [name, ...rest]))];
    const ends = { success: [{ type: "result", is_error: false, result: "Hi" }], error: [{ type: "result", is_error: true, result: "Request rejected." }], none: [] };
    /** What must come out, told without the code: which limit is in the way. */
    const wanted = (names: Name[], end: string) => {
      if (end === "success") return undefined;
      if (names.includes("rejected") && names.lastIndexOf("allowed") < names.indexOf("rejected")) return { window: "five_hour", resetsAt: reset.toISOString() };
      return names.includes("unnamed") ? {} : undefined;
    };
    let checked = 0;
    for (const names of orders(Object.keys(events) as Name[])) for (const [end, last] of Object.entries(ends)) {
      const readings = claudeLimits([...names.map((name) => events[name]), ...last], noon), left = end === "success" ? afterAnswer(readings) : readings;
      expect(hitLimit(left), `${names} ${end}`).toEqual(wanted(names, end));
      expect(left.find(({ window }) => window === "seven_day")?.reached, `${names} ${end}`).toBe(names.includes("week") ? false : undefined);
      checked++;
    }
    expect(checked).toBe(1957 * 3);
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
    expect(afterAnswer(codexLimits([{ type: "error", message: "You've hit your usage limit. Try again at 3:45 PM." }, { type: "turn.completed" }], noon, noon))).toEqual([]);
    expect(codexLimits([{ type: "turn.failed" }, { type: "error" }], noon, noon)).toEqual([]);
  });

  it("keeps a limit of Codex that another failure follows or comes before", () => {
    const limit = (time: string) => ({ type: "error", message: `You've hit your usage limit. Try again at ${time}.` });
    const other = { type: "error", message: "stream disconnected" }, failed = { type: "turn.failed", error: { message: "Request failed." } };
    const nine = [{ reached: true, resetsAt: new Date(2030, 0, 10, 21).toISOString() }], read = (...events: object[]) => codexLimits(events, noon, noon);
    for (const events of [[limit("9:00 PM"), failed], [failed, limit("9:00 PM")], [limit("9:00 PM"), other, failed], [other, limit("9:00 PM"), other]]) expect(read(...events)).toMatchObject(nine);
    expect(read(limit("3:00 PM"), other, limit("9:00 PM"), failed)).toMatchObject(nine);
    expect(read({ type: "turn.failed", error: { message: "You've hit your usage limit. Try again at 9:00 PM." } }, other)).toMatchObject(nine);
    expect(read({ type: "error", message: "You have hit your usage limit. Try again later." }, failed)).toEqual([{ reached: true }]);
    // An answer can say those words too.
    expect(read({ type: "item.completed", item: { type: "agent_message", text: limit("9:00 PM").message } }, failed)).toEqual([]);
  });
});

describe("a time that Codex cannot have meant", () => {
  const at = (when: string, now: Date) => codexLimits([{ type: "turn.failed", error: { message: `You've hit your usage limit. Try again at ${when}.` } }], now, now);
  const feb = new Date(2030, 1, 20, 12), leap = new Date(2028, 1, 20, 12);

  it("gives no reset rather than another one", () => {
    for (const when of ["Feb 31st, 2030 9:00 PM", "Feb 30th, 2030 9:00 PM", "Feb 29th, 2030 9:00 PM", "Feb 0th, 2030 9:00 PM", "Mar 32nd, 2030 9:00 AM", "Mar 99th, 2030 9:00 PM", "13 3rd, 2030 9:00 PM", "Xxx 3rd, 2030 9:00 PM",
      "Feb 21st, 2030 0:00 PM", "Feb 21st, 2030 0:30 AM", "Feb 21st, 2030 13:00 PM", "Feb 21st, 2030 13:00 AM", "Feb 21st, 2030 24:00 AM", "Feb 21st, 2030 24:00", "Feb 21st, 2030 9:60 PM", "Feb 21st, 2030 9:5 PM", "Feb 21st, 2030 21:00",
      "Feb 21st, 30 9:00 PM", "Feb 21st, 0030 9:00 PM", "Feb 19th, 2030 9:00 PM", "Apr 19th, 2030 9:00 PM", "Feb 21st, 2030 9:00 PM UTC", "0:00 PM", "13:00 PM", "24:00 AM", "9:60 PM", "9:00 PM (UTC)", "9:00 PM tomorrow"]) {
      expect(at(when, feb), when).toEqual([{ reached: true }]);
    }
    expect(at("Apr 31st, 2030 9:00 PM", new Date(2030, 3, 20))).toEqual([{ reached: true }]);
    expect(at("Feb 28th, 2030 9:00 PM", feb)).toEqual([{ reached: true, resetsAt: new Date(2030, 1, 28, 21).toISOString() }]);
    expect(at("Feb 29th, 2028 12:00 AM", leap)).toEqual([{ reached: true, resetsAt: new Date(2028, 1, 29).toISOString() }]);
    expect(at("12:59 PM", feb)).toEqual([{ reached: true, resetsAt: new Date(2030, 1, 20, 12, 59).toISOString() }]);
  });

  it("knows the hours that the clocks skip and repeat", () => {
    vi.stubEnv("TZ", "America/New_York");
    const spring = new Date("2030-03-10T04:00:00Z"), autumn = new Date("2030-11-03T04:30:00Z");
    expect(new Date(2030, 2, 10, 2, 30).getHours()).toBe(3);
    for (const when of ["Mar 10th, 2030 2:30 AM", "Mar 10th, 2030 2:00 AM"]) expect(at(when, spring), when).toEqual([{ reached: true }]);
    expect(at("2:30 AM", new Date("2030-03-10T06:00:00Z"))).toEqual([{ reached: true }]);
    expect(at("Mar 10th, 2030 3:00 AM", spring)).toEqual([{ reached: true, resetsAt: "2030-03-10T07:00:00.000Z" }]);
    expect(at("Mar 10th, 2030 1:59 AM", spring)).toEqual([{ reached: true, resetsAt: "2030-03-10T06:59:00.000Z" }]);
    for (const when of ["1:00 AM", "1:30 AM"]) expect(at(when, autumn), when).toEqual([{ reached: true }]);
    expect(at("2:00 AM", autumn)).toEqual([{ reached: true, resetsAt: "2030-11-03T07:00:00.000Z" }]);
    expect(at("12:45 AM", autumn)).toEqual([{ reached: true, resetsAt: "2030-11-03T04:45:00.000Z" }]);
  });
});

/** A stand-in that is signed in, notes how it was called, prints these lines and exits. */
function install(command: string, lines: (object | string)[], exit = 0) {
  writeFileSync(join(dir, command), `#!${process.execPath}
    if (["auth", "login"].includes(process.argv[2])) process.exit(0);
    const fs = require("node:fs");
    fs.writeFileSync(${JSON.stringify(join(dir, `${command}.json`))}, JSON.stringify({ args: process.argv.slice(2), input: fs.readFileSync(0, "utf8") }));
    console.log(${JSON.stringify(lines.map((line) => (typeof line === "string" ? line : JSON.stringify(line))).join("\n"))}); process.exitCode = ${exit};`);
  runnable(join(dir, command));
}
const called = (command: string) => JSON.parse(readFileSync(join(dir, `${command}.json`), "utf8")) as { args: string[]; input: string };
const ok = (result = "From Claude") => ({ type: "result", is_error: false, result });
const codexOk = [{ type: "item.completed", item: { type: "agent_message", text: "From Codex" } }, { type: "turn.completed" }];
const REJECTED = { type: "result", is_error: true, result: "You've hit your weekly limit · resets 11am (UTC)" };
const chat = (request: Partial<ChatRequest> = {}, at = new Date()) => answerChat(db, {
  message: "What is new?", modelId: "quota", contextSnippets: [], recordStats: { total: 0, tasks: 0, projects: 0, events: 0 }, ...request,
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
    expect(error).toMatchObject({ kind: "limit", message: expect.stringMatching(/^Claude Code: Its weekly limit is used up\. It resets on \w{3} \d+, \d+:\d\d [AP]M\.$/) });
    expect(textOf(error)).toEqual({ key: "{name}: {reason}", params: { name: "Claude Code", reason: limitText({ window: "seven_day", resetsAt: reset.toISOString() }) } });
    const year = soon(48), stamp = `${year.toLocaleString("en-US", { month: "short" })} ${year.getDate()}th, ${year.getFullYear()} 9:00 PM`;
    install("codex", [{ type: "turn.failed", error: { message: `You've hit your usage limit. Visit https://chatgpt.com/codex/settings/usage to purchase more credits or try again at ${stamp}.` } }], 1);
    const other = await askModel("codex", { system: "", prompt: "Hi" }).catch((failure: unknown) => failure as Error);
    expect(other).toMatchObject({ kind: "limit", message: expect.stringMatching(/^Codex: Its limit is used up\. It resets on .* 9:00 PM\.$/) });
  });

  it("says it in Solum's words also when nobody knows until when, and takes a full disk for no limit", async () => {
    const reasonFor = async (message: string) => {
      install("codex", [{ type: "turn.failed", error: { message } }], 1);
      return textOf(await askModel("codex", { system: "", prompt: "Hi" }).catch((failure: unknown) => failure as Error))?.params?.reason;
    };
    expect(await reasonFor("You've hit your usage limit. Visit https://chatgpt.com/codex/settings/usage to purchase more credits.")).toEqual({ key: "Its limit is used up." });
    expect(await reasonFor("429 Too Many Requests")).toEqual({ key: "Its limit is used up." });
    expect(await reasonFor("EDQUOT: disk quota exceeded, write")).toBe("EDQUOT: disk quota exceeded, write");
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

describe("a limit that only the event tells", () => {
  const reset = soon(2), reached = event({ status: "rejected", resetsAt: seconds(reset), rateLimitType: "five_hour" });
  const refused = (result: string) => ({ type: "result", is_error: true, result });
  const hit = { window: "five_hour", resetsAt: reset.toISOString() };
  /** Notes each start, before its answer, since nobody waits for what it does after that. */
  const counting = (command: string, lines: object[], exit = 0, then = "") => {
    install(command, lines, exit);
    const path = join(dir, command), note = `fs.appendFileSync(${JSON.stringify(join(dir, `${command}.starts`))}, "x"); `;
    writeFileSync(path, readFileSync(path, "utf8").replace("console.log(", () => `${note}console.log(`) + then);
  };
  /** Quota would begin with somebody else after a limit or an answer. */
  const forget = () => { new LimitLog(db); new UsageLog(db); db.sqlite.exec("DELETE FROM model_limits; DELETE FROM model_usage"); };
  const starts = (command: string) => (existsSync(join(dir, `${command}.starts`)) ? readFileSync(join(dir, `${command}.starts`), "utf8").length : 0);
  beforeEach(() => updateSettings(db, { models: { providerPriority: ["claude", "codex"], autoFallbackOnRateLimit: false } }));

  it("starts no other provider when the user wants none, whatever the words, the order and the exit code are", async () => {
    counting("codex", codexOk);
    let calls = 0;
    const plain = refused("Request rejected.");
    for (const [exit, ...lines] of [[0, reached, plain], [1, reached, plain], [0, plain, reached], [1, plain, reached], [1, reached, refused("")], [1, reached, refused("API Error: 500")]] as [number, ...object[]][]) {
      forget();
      counting("claude", lines, exit);
      const name = JSON.stringify([exit, ...lines]);
      await expect(chat(), name).rejects.toMatchObject({ kind: "limit", message: expect.stringMatching(/^Claude Code: Its 5-hour limit is used up\. It resets on/), limits: [{ ...hit, reached: true }] });
      expect(new UsageLog(db).list(1), name).toMatchObject([{ model: "claude", status: "limit", limit: hit }]);
      expect(new LimitLog(db).list(), name).toMatchObject([{ model: "claude", ...hit, reached: true }]);
      expect(starts("claude"), name).toBe(++calls);
    }
    expect(starts("codex")).toBe(0);
  });

  it("does the same for one without a name, without a result or with an answer that failed, and goes on only with the user's yes", async () => {
    counting("codex", codexOk);
    for (const lines of [[event({ status: "rejected", rateLimitType: "seven_day_new" }), refused("Request rejected.")], [reached], [reached, ok("Half an answer")], [reached, ok(" ")]]) {
      forget();
      counting("claude", lines, 1);
      await expect(chat(), JSON.stringify(lines)).rejects.toMatchObject({ kind: "limit" });
    }
    expect(starts("codex")).toBe(0);
    updateSettings(db, { models: { autoFallbackOnRateLimit: true } });
    forget();
    counting("claude", [reached, refused("Request rejected.")], 1);
    expect((await chat()).routing!.skipped).toMatchObject([{ model: "claude", limit: hit }]);
    expect(starts("codex")).toBe(1);
  });

  it("goes by the state of each window, whatever is said after it", async () => {
    counting("codex", codexOk);
    const five = (info: object) => event({ rateLimitType: "five_hour", ...info }), week = event({ rateLimitType: "seven_day", status: "allowed", resetsAt: seconds(soon(50)) });
    const statusless = five({ utilization: 1 }), unknown = five({ status: "throttled" }), unnamed = event({ rateLimitType: "one_year", status: "rejected" }), plain = refused("Request rejected.");
    let calls = 0;
    for (const [limit, ...lines] of [[hit, reached, statusless], [hit, reached, unknown], [hit, reached, week], [hit, reached, week, unknown, statusless], [hit, five({ status: "allowed" }), reached, week],
      [{}, unnamed, week], [{}, unnamed, five({ status: "allowed" }), statusless]] as [object, ...object[]][]) {
      for (const end of [[plain], [], [ok(" ")]]) for (const exit of [0, 1]) {
        forget();
        counting("claude", [...lines, ...end], exit);
        const name = JSON.stringify([exit, ...lines, ...end]);
        await expect(chat(), name).rejects.toMatchObject({ kind: "limit" });
        expect(new UsageLog(db).list(1)[0], name).toMatchObject({ model: "claude", status: "limit" });
        expect(new UsageLog(db).list(1)[0]!.limit, name).toEqual(limit);
        expect(starts("claude"), name).toBe(++calls);
        expect(starts("codex"), name).toBe(0);
      }
      forget();
      counting("claude", [...lines, ok()]);
      expect(await chat(), JSON.stringify(lines)).toMatchObject({ reply: "From Claude", routing: { skipped: [] } });
      expect(new LimitLog(db).list().filter((known) => known.reached)).toEqual([]);
      calls++;
    }
    expect(starts("codex")).toBe(0);
    // The program took it back itself, so this failure is another one.
    for (const status of ["allowed", "allowed_warning"]) {
      counting("claude", [reached, five({ status }), plain], 1);
      expect((await chat()).modelUsed).toBe("codex");
    }
    expect(starts("codex")).toBe(2);
  }, 30_000);

  it("holds for Codex, too: words of an answer that failed do not take the limit back", async () => {
    updateSettings(db, { models: { providerPriority: ["codex", "claude"] } });
    counting("claude", [ok()]);
    counting("codex", [{ type: "error", message: "You've hit your usage limit. Try again later." }, ...codexOk], 1);
    await expect(chat()).rejects.toMatchObject({ kind: "limit", limits: [{ reached: true }] });
    expect(starts("claude")).toBe(0);
    forget();
    counting("codex", [{ type: "error", message: "You have hit your usage limit. Try again later." }, { type: "turn.failed", error: { message: "Request failed." } }], 1);
    await expect(chat()).rejects.toMatchObject({ kind: "limit", limits: [{ reached: true }] });
    expect(starts("claude")).toBe(0);
    forget();
    counting("codex", [{ type: "error", message: "You've hit your usage limit. Try again later." }, ...codexOk]);
    expect((await chat()).modelUsed).toBe("codex");
    expect(new LimitLog(db).list()).toEqual([]);
  });

  it("keeps an answer that came all the same, and another failure what it is", async () => {
    counting("codex", codexOk);
    for (const lines of [[reached, ok()], [ok(), reached]]) {
      forget();
      counting("claude", lines);
      expect(await chat()).toMatchObject({ reply: "From Claude", modelUsed: "claude", routing: { skipped: [] } });
      expect(new UsageLog(db).list(1)).toMatchObject([{ status: "ok" }]);
    }
    expect(starts("codex")).toBe(0);
    counting("claude", [event({ status: "allowed_warning", resetsAt: seconds(reset), rateLimitType: "five_hour", utilization: 0.99 }), refused("Request rejected.")], 1);
    await expect(askModel("claude", { system: "", prompt: "Hi" })).rejects.toMatchObject({ kind: "failed", message: "Claude Code: Request rejected." });
  });

  it("keeps what was said about a limit before the program had to be stopped", async () => {
    counting("codex", codexOk);
    counting("claude", [reached], 0, "setInterval(() => {}, 1000);");
    const waiting = (options: object) => answerChat(db, { message: "Hi", modelId: "claude", contextSnippets: [], recordStats: { total: 0, tasks: 0, projects: 0, events: 0 } }, options);
    // Two at once.
    await Promise.all([
      expect(waiting({ timeoutMs: 2000 })).rejects.toMatchObject({ kind: "timeout", limits: [{ ...hit, reached: true }] }),
      expect(waiting({ signal: AbortSignal.timeout(2000) })).rejects.toMatchObject({ kind: "stopped", limits: [{ ...hit, reached: true }] }),
    ]);
    expect(new LimitLog(db).list()).toMatchObject([{ model: "claude", ...hit, reached: true }]);
    expect(starts("codex")).toBe(0);
  });
});

describe("Quota at a limit", () => {
  const limited = (reset: Date) => install("claude", [event({ status: "rejected", resetsAt: seconds(reset), rateLimitType: "five_hour", utilization: 1 }), REJECTED], 1);
  beforeEach(() => updateSettings(db, { models: { providerPriority: ["claude", "codex"] } }));

  it("says which limit, when it resets and who answered, and asks again only after the reset, also after a restart", async () => {
    const reset = soon(4);
    install("codex", codexOk);
    limited(reset);
    const { modelUsed, routing } = await chat();
    expect(modelUsed).toBe("codex");
    // The words name the weekly limit too, but only the event says when.
    expect(routing!.skipped).toEqual([{ model: "claude", reason: expect.stringContaining("Its 5-hour limit is used up. It resets on"), limit: { window: "five_hour", resetsAt: reset.toISOString() }, asked: true }]);
    expect(new UsageLog(db).list(2)[1]).toMatchObject({ model: "claude", status: "limit", limit: { window: "five_hour", resetsAt: reset.toISOString() }, error: expect.not.stringContaining("hit your") });

    db.close();
    db = new OneDb({ workspaceDir: dir });
    install("claude", [ok()]);
    rmSync(join(dir, "claude.json"), { force: true });
    expect(await chat()).toMatchObject({ modelUsed: "codex", routing: { skipped: [] } });
    expect(existsSync(join(dir, "claude.json"))).toBe(false);
    updateSettings(db, { models: { providersOff: ["codex"] } });
    expect((await chat({}, new Date(reset.getTime() + 1000))).routing!.skipped).toEqual([]);
    expect(existsSync(join(dir, "claude.json"))).toBe(true);
  });

  it("goes back to it at once when the user got an answer from it by hand", async () => {
    install("codex", codexOk);
    limited(soon(4));
    await chat();
    install("claude", [event({ status: "allowed", rateLimitType: "seven_day", utilization: 0.2, resetsAt: seconds(soon(50)) }), ok()]);
    expect((await chat()).modelUsed).toBe("codex");
    expect((await chat({ modelId: "claude" })).modelUsed).toBe("claude");
    expect((await chat()).modelUsed).toBe("claude");
  });

  it("switches nothing by itself in Manual, and never sends a message elsewhere that has to stay here", async () => {
    install("codex", codexOk);
    limited(soon(4));
    await expect(chat({ modelId: "claude" })).rejects.toThrow(/^Claude Code: Its 5-hour limit is used up\. It resets on/);
    await expect(chat({ onDevice: true })).rejects.toThrow("does not run on this computer");
    expect(existsSync(join(dir, "codex.json"))).toBe(false);
  });
});

it("tells when a limit ends by what the program has said of its usage before, where it names no time with its refusal", async () => {
  install("codex", [{ type: "turn.failed", error: { message: "You've hit your usage limit." } }], 1);
  const reason = async () => textOf(await chat({ modelId: "codex" }).catch((failure: unknown) => failure as Error))?.params?.reason;
  const said = (reading: LimitReading, asked = new Date()) => new LimitLog(db).save("codex", [reading], { answered: false, now: asked, asked });
  expect(await reason()).toEqual({ key: "Its limit is used up." });
  said({ window: "five_hour", usedPct: 40, resetsAt: soon(2).toISOString() });
  expect(await reason()).toEqual({ key: "Its limit is used up." });
  const week = { window: "seven_day", resetsAt: soon(50).toISOString() } as const;
  said({ ...week, usedPct: 100 });
  expect(await reason()).toEqual(limitText(week));
  // The router goes on asking it, because only the program itself can say that it refuses until then.
  expect(new UsageLog(db).list(1)[0]!.limit).toEqual({});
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

  it("learns from a later look at the usage when a limit ends that was hit without a time", () => {
    const week = { window: "seven_day", resetsAt: inHours(50).toISOString() } as const, look = (usedPct: number) => new LimitLog(db).save("claude", [{ ...week, usedPct }], { answered: false, now: inHours(1), asked: inHours(1) });
    save([{ window: "seven_day", reached: true }], noon, false);
    look(40);
    expect(new LimitLog(db).list(inHours(1))).toMatchObject([{ window: "seven_day", reached: true, at: noon.toISOString() }]);
    expect(new LimitLog(db).list(inHours(1))[0]).not.toHaveProperty("resetsAt");
    look(100);
    expect(new LimitLog(db).list(inHours(1))).toMatchObject([{ ...week, reached: true, at: noon.toISOString() }]);
    expect(new LimitLog(db).list(inHours(51))).toMatchObject([{ reached: false, over: true }]);
  });

  it("lets only a report that allows the window, or an answer, take a limit back", async () => {
    const hub = new MemoryHub(dir);
    await hub.init();
    const read = (info: object, now: Date) => save(claudeLimits([event({ rateLimitType: "five_hour", ...info })], now), now, false);
    const state = (now: Date) => list(now).map(({ window, reached }) => [window, reached]);
    const reset = seconds(inHours(3)), rejected = { status: "rejected", resetsAt: reset };
    read(rejected, noon);
    for (const info of [{ utilization: 1 }, { utilization: 1, resetsAt: reset }, { status: "throttled" }]) {
      read(info, inHours(1));
      expect(state(inHours(1)), JSON.stringify(info)).toEqual([["five_hour", true]]);
      expect((await new Notices(db, hub).list(inHours(1))).notices).toMatchObject([{ kind: "limit", reached: true, resetsAt: inHours(3).toISOString() }]);
    }
    read({ rateLimitType: "seven_day", status: "allowed" }, inHours(1));
    expect(state(inHours(1))).toEqual([["five_hour", true], ["seven_day", false]]);
    // The next window is another one, and nobody said anything about that.
    read({ utilization: 0.1, resetsAt: seconds(inHours(8)) }, inHours(4));
    expect(state(inHours(4))[0]).toEqual(["five_hour", false]);
    for (const status of ["allowed", "allowed_warning"]) {
      read({ status: "rejected", resetsAt: seconds(inHours(8)) }, inHours(4));
      read({ status }, inHours(4));
      expect(state(inHours(4))[0], status).toEqual(["five_hour", false]);
    }
    // Without a reset it counts for as long as the window can have lasted.
    read({ status: "rejected" }, inHours(20));
    read({ utilization: 1 }, inHours(21));
    expect(state(inHours(21))[0]).toEqual(["five_hour", true]);
    save([], inHours(21));
    read({ status: "rejected" }, inHours(21));
    read({ utilization: 0.1, resetsAt: seconds(inHours(31)) }, inHours(27));
    expect(state(inHours(27))[0]).toEqual(["five_hour", false]);
  });

  it("takes nothing about the window that runs now from a call that began in the one before", async () => {
    const hub = new MemoryHub(dir);
    await hub.init();
    const read = (utilization: number, resets: Date, now: Date, status = "allowed") => claudeLimits([event({ rateLimitType: "five_hour", status, utilization, resetsAt: seconds(resets) })], now);
    const reset = inHours(1), after = inHours(1.01), next = inHours(6);
    // Alone, it says nothing about how much is used now.
    save(read(0.95, reset, after), after);
    expect(list(after)).toEqual([]);
    // Of two calls at once, the one that began first ends last.
    save(read(0.02, next, after), after);
    save(read(0.95, reset, after), after);
    save(read(1, reset, after, "rejected"), after, false);
    expect(list(after)).toMatchObject([{ usedPct: 2, reached: false, resetsAt: next.toISOString() }]);
    expect((await new Notices(db, hub).list(after)).notices).toEqual([]);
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
