import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { OneDb } from "../db/oneDb.js";
import { updateSettings } from "../settings/settings.js";
import type { SettingsPatch } from "../types.js";
import { GROK_COMPATIBILITY_TTL_MS } from "./grokCompatibility.js";
import { Harness } from "./harness.js";
import { LimitLog } from "./limits.js";
import { SentLog } from "./sentLog.js";
import { checkSignIn } from "./providers.js";
import { answerChat, classifyTask, programRooms, quotaOrder, roleOf, runRouted, whyFull, type ChatRequest, type RoutedCall } from "./routing.js";
import { budgetStatus, UsageLog } from "./usage.js";
import { runnable } from "../../../../scripts/testing/stand-in.mjs";

let dir: string, db: OneDb;
// The commands report times that are read by the real clock.
const HOUR = 3_600_000, now = new Date(Math.floor(Date.now() / 1000) * 1000);
const inHours = (hours: number) => new Date(now.getTime() + hours * HOUR);

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "solum-quota-"));
  db = new OneDb({ workspaceDir: dir });
  vi.stubEnv("PATH", dir); vi.stubEnv("OLLAMA_HOST", "127.0.0.1:9");
  claude(); codex();
  models({ routingMode: "quota", providerPriority: ["claude", "codex"] });
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.unstubAllEnvs(); db.close(); rmSync(dir, { recursive: true, force: true, maxRetries: 10 }); });

const models = (patch: SettingsPatch["models"]) => updateSettings(db, { models: patch });
/** A stand-in that writes down each call with its arguments. `body` runs for a request, and `signedIn` answers a question about the sign-in. */
function install(command: string, body: string, signedIn = true, help = "") {
  writeFileSync(join(dir, command), `#!${process.execPath}
    const fs = require("node:fs"), args = process.argv.slice(2);
    ${help && `if (args.includes("--help")) { console.log(${JSON.stringify(help)}); process.exit(0); }`}
    if (["auth", "login"].includes(args[0])) process.exit(${signedIn ? 0 : 1});
    fs.appendFileSync(${JSON.stringify(join(dir, `${command}.log`))}, args.join(" ") + "\\n"); fs.readFileSync(0);
    const say = (line) => console.log(JSON.stringify(line));
    ${body}`);
  runnable(join(dir, command));
}
const window = (hours: number, utilization: number) => ({ utilization, resetsAt: Math.floor(inHours(hours).getTime() / 1000), status: "allowed" });
const claude = (windows: object = {}, help = "") => install("claude", `
  say({ type: "rate_limit_event", rate_limit_info: { status: "allowed", unifiedWindows: ${JSON.stringify(windows)} } });
  say({ type: "result", is_error: false, result: "From Claude", usage: { input_tokens: 10, output_tokens: 5 } });`, true, help);
const codex = (help = "") => install("codex", 'say({ type: "item.completed", item: { type: "agent_message", text: "From Codex" } }); say({ type: "turn.completed", usage: { input_tokens: 10, output_tokens: 5 } });', true, help);
const calls = (command: string) => existsSync(join(dir, `${command}.log`)) ? readFileSync(join(dir, `${command}.log`), "utf8").trim().split("\n") : [];
/** Ollama on this computer. Returns the models that it was asked for. */
const ollama = (tags: object) => {
  const asked: string[] = [];
  vi.stubGlobal("fetch", async (url: URL, init?: { body: string }) => {
    if (url.pathname === "/api/tags") return new Response(JSON.stringify(tags));
    asked.push(JSON.parse(init!.body).model);
    return new Response(JSON.stringify({ message: { content: "From Ollama" } }));
  });
  return asked;
};
/** What Claude has reported before. */
const reported = (usedPct: number, hours: number, more: object = {}, at = now) => new LimitLog(db).save("claude", [{ window: "seven_day", usedPct, reached: false, resetsAt: inHours(hours).toISOString(), ...more }], { answered: false, now: at });

const chat = (request: Partial<ChatRequest> = {}, at = now) => answerChat(db, {
  message: "What is new?", modelId: "quota", contextSnippets: [], recordStats: { total: 0, tasks: 0, projects: 0, events: 0 }, ...request,
}, { now: () => at });

/** What nobody waits for, and where Solum chooses by the work too. */
const job = (message = "What is new?", more: Partial<RoutedCall> = {}, at = now) => {
  const task = classifyTask(message);
  return runRouted(db, { usedFor: "scheduled_prompt", about: [], modelId: "auto", task, role: roleOf(message, task), textLength: message.length, bare: true,
    run: async (modelUsed, { effort }, send) => ({ reply: (await send({ system: "", prompt: message, effort })).text, modelUsed }), ...more }, { now: () => at });
};

describe("Quota", () => {
  it("asks the subscription whose room would expire first, whatever the order says, and tells by which numbers", async () => {
    models({ providerPriority: ["codex", "claude"] });
    reported(38, 9);
    const { modelUsed, routing } = await chat();
    expect(modelUsed).toBe("claude");
    expect(routing).toMatchObject({ mode: "quota", skipped: [], reason: expect.stringMatching(/^62% of its weekly limit is left by its last report, and that resets on .+\.$/) });
    expect(routing!.why).toEqual([{ key: "{left}% of its {window} limit is left by its last report, and that resets on {resetsAt}.", params: { left: 62, window: { key: "weekly" }, resetsAt: inHours(9).toISOString() } }]);
    expect(new UsageLog(db).list()[0]).toMatchObject({ mode: "quota", why: routing!.why });
    // No weaker model and no level, though the message looks easy.
    expect(calls("claude")[0]).not.toMatch(/--model|--effort/);
  });

  it("goes by what each answer reports, and takes turns where nothing is reported", async () => {
    claude({ seven_day: window(100, 0.95) });
    expect((await chat()).routing).toMatchObject({ reason: "It has not said lately how much of its plan is left, so it comes after those that have." });
    // Claude has only the reserve by now, so Codex answers every time.
    expect([(await chat()).modelUsed, (await chat()).modelUsed]).toEqual(["codex", "codex"]);
    models({ reserves: { claude: 0 } });
    // Something is left there, and nobody knows that of Codex.
    expect([(await chat()).modelUsed, (await chat()).modelUsed]).toEqual(["claude", "claude"]);
    models({ quotaTurns: true });
    expect([(await chat()).modelUsed, (await chat()).modelUsed, (await chat()).modelUsed]).toEqual(["codex", "claude", "codex"]);
  });

  it("uses the reserve for the user when nobody has anything else, and never for what runs by itself", async () => {
    models({ providerPriority: ["claude"] });
    reported(95, 100);
    const paced = () => runRouted(db, { usedFor: "chat", about: [], modelId: "quota", task: "chat", textLength: 1, paced: true, run: async (modelUsed, _, send) => ({ reply: (await send({ system: "", prompt: "x" })).text, modelUsed }) }, { now: () => now });
    await expect(paced()).rejects.toThrow("nothing that runs by itself uses that");
    expect(calls("claude")).toEqual([]);
    expect((await chat()).routing!.reason).toBe("No other can be asked before it, so it uses the 10% that you keep.");
    reported(95, 23);
    expect((await paced()).modelUsed).toBe("claude");
  });

  it("asks nobody whose limit is used up until it resets, also when the program would go on", async () => {
    reported(100, 5);
    const { modelUsed, routing } = await chat();
    expect(modelUsed).toBe("codex");
    // It was not even tried, because the other one had room.
    expect(routing!.skipped).toEqual([]);
    expect(calls("claude")).toEqual([]);
    expect((await chat({}, inHours(5.1))).modelUsed).toBe("claude");
  });

  it("asks the one whose limit ends first when all are at one, and says so, but not for what runs by itself", async () => {
    const all = { key: "Every program is at its limit. This one was asked all the same, because its limit ends first." };
    reported(100, 5);
    new LimitLog(db).save("codex", [{ window: "seven_day", usedPct: 100, reached: true, resetsAt: inHours(30).toISOString() }], { answered: false, now });
    await expect(job("Hi", { paced: true })).rejects.toThrow(/Claude Code: Its weekly limit is used up.*Codex: Its weekly limit is used up/s);
    expect([calls("claude"), calls("codex")]).toEqual([[], []]);
    expect(await chat()).toMatchObject({ modelUsed: "claude", routing: { why: [all], skipped: [{ model: "codex", limit: { window: "seven_day" } }] } });
    // It refuses, and then the message ends with what each of them said, once.
    install("claude", `say({ type: "rate_limit_event", rate_limit_info: { status: "rejected", rateLimitType: "seven_day", resetsAt: ${Math.floor(inHours(5).getTime() / 1000)} } }); say({ type: "result", is_error: true, result: "You've hit your weekly limit" });`);
    reported(100, 5);
    await expect(chat()).rejects.toThrow(/^No program could answer\. Codex: Its weekly limit is used up\. It resets on [^\n]+\nClaude Code: Its weekly limit is used up\. It resets on [^\n]+$/);
    expect([calls("claude").length, calls("codex").length]).toEqual([2, 0]);
    // A limit of the user's own holds in any case.
    models({ tokenCapDay: 1 });
    await expect(chat()).rejects.toThrow("Your limit of 1 tokens a day for all models is reached.");
  });

  it("asks every connected program that the user has not switched off, whether or not it stands in the order", async () => {
    models({ providerPriority: ["claude"], providersOff: [] });
    expect([(await chat()).modelUsed, (await chat()).modelUsed]).toEqual(["claude", "codex"]);
    models({ providersOff: ["codex"] });
    expect([(await chat()).modelUsed, (await chat()).modelUsed]).toEqual(["claude", "claude"]);
    expect((await job()).modelUsed).toBe("claude");
    models({ providersOff: ["codex", "claude"] });
    await expect(chat()).rejects.toThrow("No program is connected that Solum may ask. Connect one in Settings.");
  });

  it("leaves a program alone for an hour that refuses without saying until when, and then asks it again", async () => {
    models({ providerPriority: ["codex", "claude"] });
    install("codex", 'say({ type: "turn.failed", error: { message: "You have hit your usage limit." } }); process.exitCode = 1;');
    expect(await chat()).toMatchObject({ modelUsed: "claude", routing: { skipped: [{ model: "codex", asked: true }] } });
    expect(quotaOrder(db, ["codex", "claude"], now)).toMatchObject([{ model: "claude" }, { model: "codex", state: "used", resetsAt: undefined }]);
    install("claude", "process.exitCode = 1;");
    await chat().catch(() => undefined);
    codex();
    claude();
    expect((await chat()).modelUsed).toBe("claude");
    expect((await chat({}, inHours(1.1))).modelUsed).toBe("codex");
  });

  it("goes on after a limit only when the user wants that", async () => {
    const reset = inHours(3).toISOString();
    install("claude", `say({ type: "rate_limit_event", rate_limit_info: { status: "rejected", rateLimitType: "five_hour", resetsAt: ${Math.floor(inHours(3).getTime() / 1000)} } }); say({ type: "result", is_error: true, result: "You've hit your session limit" });`);
    models({ autoFallbackOnRateLimit: false });
    await expect(chat()).rejects.toThrow("Its 5-hour limit is used up");
    // The next one is a choice and no fallback: Quota begins with who has something left.
    expect(await chat()).toMatchObject({ modelUsed: "codex", routing: { skipped: [] } });
    models({ autoFallbackOnRateLimit: true });
    install("codex", "process.exitCode = 1;");
    await expect(job("Hi", { paced: true })).rejects.toThrow(/Claude Code: Its 5-hour limit is used up/);
    expect(calls("claude")).toHaveLength(1);
    expect(new LimitLog(db).list(now)).toMatchObject([{ reached: true, resetsAt: reset }]);
  });

  it("lets two at once go to different ones, and leads one that meets a limit on to the next", async () => {
    expect((await Promise.all([chat(), chat()])).map(({ modelUsed }) => modelUsed).sort()).toEqual(["claude", "codex"]);
    // Both see the same 40%, and the first one to arrive uses it up.
    reported(60, 20);
    install("claude", `const first = join => { try { fs.mkdirSync(join); return true; } catch { return false; } };
      if (first(${JSON.stringify(join(dir, "used"))})) say({ type: "result", is_error: false, result: "From Claude" });
      else { say({ type: "rate_limit_event", rate_limit_info: { status: "rejected", rateLimitType: "seven_day", resetsAt: ${Math.floor(inHours(20).getTime() / 1000)} } }); say({ type: "result", is_error: true, result: "You've hit your weekly limit" }); }`);
    const both = await Promise.all([chat(), chat()]);
    expect(both.map(({ modelUsed }) => modelUsed).sort()).toEqual(["claude", "codex"]);
    expect(both.find(({ modelUsed }) => modelUsed === "codex")!.routing!.skipped).toMatchObject([{ model: "claude", limit: { window: "seven_day" } }]);
  });

  it("looks again at what is left after a failure that took time", async () => {
    models({ providerPriority: ["grok", "codex", "claude"] });
    new LimitLog(db).save("codex", [{ window: "seven_day", usedPct: 10, reached: false, resetsAt: inHours(10).toISOString() }], { answered: false, now });
    install("codex", "process.exitCode = 1;");
    const log = new UsageLog(db), record = log.record.bind(log);
    vi.spyOn(UsageLog.prototype, "record").mockImplementationOnce((call) => { reported(0, 10); return record(call); });
    const { modelUsed, routing } = await chat();
    expect([modelUsed, routing!.skipped.map(({ model }) => model), routing!.reason]).toEqual(["claude", ["codex"], expect.stringContaining("100% of its weekly limit is left")]);
    vi.restoreAllMocks();
  });

  it("passes over a program that is signed out, by its own word, until it is signed in", async () => {
    reported(0, 10);
    const clock = vi.spyOn(performance, "now"), later = () => { const now = performance.now(); clock.mockReturnValue(now + 5 * 60_000 + 1); };
    install("claude", 'say({ type: "result", is_error: true, result: "Invalid API key" });', false);
    // Before its first answer it is asked whether it is signed in, and so it gets no message that cannot be answered.
    expect((await chat()).routing!.skipped).toEqual([{ model: "claude", reason: "It is not signed in." }]);
    install("claude", 'say({ type: "result", is_error: true, result: "Invalid API key" });');
    // That holds for a while, so that not every message has to wait for it.
    expect(await chat()).toMatchObject({ modelUsed: "codex", routing: { skipped: [] } });
    expect(calls("claude")).toEqual([]);
    later();
    expect((await chat()).routing!.skipped).toMatchObject([{ model: "claude", reason: "Invalid API key" }]);
    install("claude", "", false);
    expect((await chat()).routing!.skipped).toEqual([{ model: "claude", reason: "It is not signed in." }]);
    expect(calls("claude")).toHaveLength(1);
    claude(); later();
    expect((await chat()).modelUsed).toBe("claude");
  });

  it("keeps the budget, the limits of the user and the switch for this computer", async () => {
    reported(0, 10);
    models({ tokenLimits: { claude: 15 } });
    expect([(await chat()).modelUsed, (await chat()).modelUsed]).toEqual(["claude", "codex"]);
    await expect(chat({ onDevice: true })).rejects.toThrow("does not run on this computer");
    models({ monthlyBudgetUsd: 1 });
    new UsageLog(db).record({ at: now.toISOString(), model: "codex", task: "chat", reason: "", status: "ok", inputTokens: 1, cachedInputTokens: 0, outputTokens: 1, usageSource: "measured", costUsd: 2, durationMs: 1 });
    const before = calls("codex").length;
    await expect(chat()).rejects.toThrow("budget");
    expect([calls("codex").length, calls("claude").length]).toEqual([before, 1]);
    // What the user picks is always asked.
    expect((await chat({ modelId: "claude" })).routing).toMatchObject({ mode: "manual", reason: "Chosen by you." });
  });

  it("goes on with a workspace from before there were modes, and counts what was used there", async () => {
    // As an earlier version made the table, without the columns that came since.
    db.sqlite.exec(`DROP TABLE IF EXISTS model_usage; CREATE TABLE model_usage (id TEXT PRIMARY KEY, at TEXT NOT NULL, model TEXT NOT NULL, task TEXT NOT NULL, reason TEXT NOT NULL, status TEXT NOT NULL, error TEXT,
      input_tokens INTEGER NOT NULL, cached_input_tokens INTEGER NOT NULL, output_tokens INTEGER NOT NULL, usage_source TEXT NOT NULL, cost_usd REAL, duration_ms INTEGER NOT NULL);
      INSERT INTO model_usage VALUES ('1', '${now.toISOString()}', 'claude', 'chat', 'First available in your list for chat.', 'limit', NULL, 40, 0, 20, 'measured', NULL, 1);`);
    expect(new UsageLog(db).list()).toEqual([expect.not.objectContaining({ mode: expect.anything(), why: expect.anything() })]);
    // Nobody said until when that limit holds, so it is asked.
    expect((await chat()).modelUsed).toBe("claude");
    models({ dailyTokenLimits: { claude: 60 } });
    expect(await job()).toMatchObject({ modelUsed: "codex", routing: { skipped: [{ model: "claude" }] } });
  });

  it("counts a day and all models together", async () => {
    const at = new Date(2030, 0, 10, 23, 59), next = new Date(2030, 0, 11);
    models({ dailyTokenLimits: { claude: 15 } });
    expect([(await chat({}, at)).modelUsed, (await chat({}, at)).modelUsed]).toEqual(["claude", "codex"]);
    expect((await chat({}, at)).routing!.skipped).toEqual([{ model: "claude", reason: "Your limit of 15 tokens a day for it is reached." }]);
    models({ tokenCapDay: 45 });
    await expect(chat({}, at)).rejects.toThrow("Your limit of 45 tokens a day for all models is reached.");
    expect(budgetStatus(db, at).caps).toMatchObject([{ period: "day", usedTokens: 45, usedUp: true, resetsAt: next.toISOString() }, { model: "claude", period: "day", usedTokens: 15, usedUp: true }]);
    expect((await chat({}, next)).modelUsed).toBe("claude");
    models({ tokenCapDay: 0, tokenCapMonth: 60, dailyTokenLimits: { claude: 0 } });
    await expect(chat({}, next)).rejects.toThrow("a month for all models is reached");
  });

  it("tells what runs by itself which limit is used up, also without a fallback, and never asks then", async () => {
    models({ providerPriority: ["claude"], autoFallbackOnRateLimit: false });
    reported(100, 100);
    const paced = runRouted(db, { usedFor: "chat", about: [], modelId: "quota", task: "chat", textLength: 1, paced: true, run: async () => { throw new Error("asked"); } }, { now: () => now });
    await expect(paced).rejects.toThrow("Its weekly limit is used up. It resets on");
  });

  it("asks what runs here before one whose limit is used up when the user wants no fallback", async () => {
    install("ollama", "");
    ollama({ models: [{ name: "small" }] });
    models({ providerPriority: ["claude", "ollama"], autoFallbackOnRateLimit: false });
    reported(100, 5);
    expect(await chat()).toMatchObject({ modelUsed: "ollama/small", routing: { reason: "It runs on this computer and uses up no subscription.", skipped: [] } });
    models({ providerPriority: ["claude"] });
    expect((await chat()).routing!.reason).toBe("It says that its limit is used up. Every other one is too, or cannot be asked.");
  });

  it("counts only all of a limit as used up, and not almost all", async () => {
    models({ providerPriority: ["claude"], reserves: { claude: 0 } });
    claude({ seven_day: window(100, 0.996) });
    await chat();
    expect(new LimitLog(db).list()).toMatchObject([{ usedPct: 99, reached: false }]);
    expect((await chat()).modelUsed).toBe("claude");
  });

  it("looks at the limits of the user, the list and the limits of the program once more right before the call", async () => {
    const between = (change: () => void) => {
      const begin = SentLog.prototype.begin;
      // Reading the rules comes after the choice and before the call.
      vi.spyOn(Harness.prototype, "compose").mockImplementationOnce(() => { change(); return { prompt: "", versions: [] }; });
      vi.spyOn(SentLog.prototype, "begin").mockImplementation(function (this: SentLog, entry) { begun.push(entry.name); return begin.call(this, entry); });
    };
    const begun: string[] = [], used = () => new UsageLog(db).record({ at: now.toISOString(), model: "claude", task: "chat", reason: "", status: "ok", inputTokens: 100, cachedInputTokens: 0, outputTokens: 0, usageSource: "measured", durationMs: 1 });
    reported(0, 10);
    for (const [change, reason] of [
      [() => { models({ dailyTokenLimits: { claude: 50 } }); used(); }, "Your limit of 50 tokens a day for it is reached."],
      [() => { models({ dailyTokenLimits: { claude: 0 }, providerPriority: ["codex"] }); }, "It is no longer in your list."],
      [() => { models({ providerPriority: ["claude", "codex"] }); }, undefined],
      [() => { reported(100, 9); }, "Its weekly limit is used up"],
    ] as const) {
      if (reason?.startsWith("Its")) reported(0, 10);
      else if (reason?.includes("list")) models({ dailyTokenLimits: { claude: 0 } });
      else if (!reason) models({ providerPriority: ["claude", "codex"] });
      begun.length = 0;
      between(change);
      const { modelUsed, routing } = await chat();
      expect([modelUsed, begun, routing!.skipped.map(({ model }) => model)], reason).toEqual(reason ? ["codex", ["codex"], ["claude"]] : ["claude", ["claude"], []]);
      if (reason) expect(routing!.skipped[0]!.reason).toContain(reason);
      vi.restoreAllMocks();
    }
    // What was passed over in that way was no failure.
    expect(new UsageLog(db).list().filter(({ status }) => status !== "ok")).toEqual([]);
  });

  it("shows its order without asking anybody", () => {
    reported(95, 100);
    expect(quotaOrder(db, ["claude", "codex"], now)).toMatchObject([
      { model: "codex", reserve: 10, state: "unknown", left: undefined, why: { key: "It has not said lately how much of its plan is left, so it comes after those that have." } },
      { model: "claude", reserve: 10, state: "reserve", left: 5, resetsAt: inHours(100).toISOString(), why: { key: "Only the {reserve}% that you keep is left." } },
    ]);
    // One that Quota would pass over because of a limit of the user has no place before the others, and the reason says so.
    models({ dailyTokenLimits: { codex: 1 } });
    new UsageLog(db).record({ at: now.toISOString(), model: "codex", task: "chat", reason: "", status: "ok", inputTokens: 1, cachedInputTokens: 0, outputTokens: 1, usageSource: "measured", durationMs: 1 });
    expect(quotaOrder(db, ["claude", "codex"], now).map(({ model, why }) => [model, why.key])).toEqual([["claude", "Only the {reserve}% that you keep is left."], ["codex", "Your limit of {limit} tokens a day for it is reached."]]);
    expect([calls("claude"), calls("codex")]).toEqual([[], []]);
  });

  it("shows what is left of one that it does not take, too, after the others", () => {
    reported(95, 100);
    models({ providersOff: ["claude"] });
    expect(quotaOrder(db, ["claude", "codex", "ollama"], now).map(({ model }) => model)).toEqual(["codex"]);
    expect(programRooms(db, ["claude", "codex", "ollama"], now)).toMatchObject([{ model: "codex", state: "unknown" }, { model: "claude", state: "reserve", left: 5, off: true }]);
    expect(programRooms(db, ["claude", "codex"], now)[0]).not.toHaveProperty("off");
  });

  it("lets work begin in the background until the plan or a limit of the user is used up, and says which", () => {
    const why = (of: string, here = false) => whyFull(db, of, here, now);
    reported(99, 10);
    expect([why("claude"), why("claude/sonnet"), why("codex"), why("ollama/small", true)]).toEqual([undefined, undefined, undefined, undefined]);
    reported(100, 9);
    for (const of of ["claude", "claude/sonnet"]) expect(why(of)).toMatchObject({ key: "Its {window} limit is used up. It resets on {resetsAt}.", params: { window: { key: "weekly" } } });
    new UsageLog(db).record({ at: now.toISOString(), model: "codex", task: "agent_task", reason: "", status: "ok", inputTokens: 90, cachedInputTokens: 0, outputTokens: 10, costUsd: 2, usageSource: "measured", durationMs: 1 });
    models({ dailyTokenLimits: { codex: 101 }, monthlyBudgetUsd: 3 });
    expect(why("codex/gpt-6-mini")).toBeUndefined();
    models({ dailyTokenLimits: { codex: 100 } });
    expect(why("codex/gpt-6-mini")).toEqual({ key: "Your limit of {limit} tokens a day for it is reached.", params: { limit: "100" } });
    models({ dailyTokenLimits: {}, monthlyBudgetUsd: 2 });
    expect([why("codex"), why("ollama/small", true)]).toEqual([{ key: "This month's budget of ${limit} is used up.", params: { limit: 2 } }, undefined]);
  });
});

describe("a message with pictures", () => {
  /** What the help of each says when it takes pictures. */
  const CLAUDE = '  --input-format <format>  Input format: "text" (default), or "stream-json"', CODEX = "  -i, --image <FILE>...\n          Optional image(s) to attach to the initial prompt";
  const photo = { mimeType: "image/jpeg" as const, dataBase64: Buffer.from("\xff\xd8\xff\xe0 a made-up photo", "latin1").toString("base64"), name: "harbour.jpg" };
  const asked: string[] = [];
  /** As the daemon gives them: only who sees pictures gets one. */
  const withPhoto = (seeing: string[]): Partial<ChatRequest> => ({ pictures: true, attached: async (id) => { asked.push(id); return { texts: [`Attached image: harbour.jpg`], ...(seeing.includes(id) && { images: [photo] }) }; } });
  beforeEach(() => { asked.length = 0; });

  it("goes to one that sees them while that has something left, and else to one that gets only the text", async () => {
    codex(CODEX);
    // What is left of this one would expire first.
    reported(38, 9);
    expect((await chat()).modelUsed).toBe("claude");
    const { modelUsed, routing } = await chat(withPhoto(["codex"]));
    expect([modelUsed, asked]).toEqual(["codex", ["codex"]]);
    expect(routing!.why!.at(-1)).toEqual({ key: "It can look at the picture." });
    new LimitLog(db).save("codex", [{ window: "seven_day", usedPct: 95, reached: false, resetsAt: inHours(100).toISOString() }], { answered: false, now });
    // Only what the user keeps is left there.
    expect((await chat(withPhoto(["codex"]))).modelUsed).toBe("claude");
    expect(asked).toEqual(["codex", "claude"]);
  });

  it("stays on this computer when it has to, with one here that sees them first", async () => {
    vi.stubGlobal("fetch", async (url: URL, init?: { body?: string }) => {
      const model = init?.body && (JSON.parse(init.body) as { model: string }).model;
      if (url.pathname === "/api/tags") return new Response(JSON.stringify({ models: [{ name: "blind:1b" }, { name: "seer:1b" }] }));
      if (url.pathname === "/api/show") return new Response(JSON.stringify({ capabilities: model === "seer:1b" ? ["completion", "vision"] : ["completion"] }));
      return new Response(JSON.stringify({ message: { content: `From ${model}` } }));
    });
    claude({}, CLAUDE); install("ollama", "");
    models({ providerPriority: ["claude", "ollama/blind:1b", "ollama/seer:1b"] });
    expect((await chat({ onDevice: true })).reply).toBe("From blind:1b");
    expect((await chat({ onDevice: true, ...withPhoto(["ollama/seer:1b"]) })).reply).toBe("From seer:1b");
    expect(calls("claude")).toEqual([]);
  });

  it("gives what was attached by hand whatever is chosen for pictures of the screen, and writes down its name", async () => {
    claude({}, CLAUDE);
    updateSettings(db, { privacy: { pictureOutside: "never" } });
    await chat({ modelId: "claude", ...withPhoto(["claude"]) });
    expect(calls("claude")).toHaveLength(1);
    expect(new SentLog(db).list().entries[0]!.parts).toContainEqual({ kind: "pictures", count: 1, names: ["harbour.jpg"] });
    // One of the screen has no name, and keeps to the choice.
    const { name: _, ...ofTheScreen } = photo;
    await expect(chat({ modelId: "claude", images: [ofTheScreen], ...withPhoto(["claude"]) })).rejects.toThrow("This model cannot take the picture, so nothing was sent.");
    expect(calls("claude")).toHaveLength(1);
  });

  it("gives none to anybody outside in private mode, because nothing can be taken out of it", async () => {
    claude({}, CLAUDE);
    updateSettings(db, { privacy: { privateMode: true, privateLocalOnly: false } });
    await expect(chat({ modelId: "claude", ...withPhoto(["claude"]) })).rejects.toThrow("This model cannot take the picture, so nothing was sent.");
    expect(calls("claude")).toEqual([]);
    expect((await chat({ modelId: "claude", ...withPhoto([]) })).reply).toBe("From Claude");
  });
});

describe("a message that stays on this computer", () => {
  it("goes nowhere else, whatever the mode, the roles, the names and the order say", async () => {
    install("ollama", "");
    const asked = ollama({ models: [{ name: "small" }, { name: "big:cloud", remote_host: "https://ollama.com" }] });
    models({ tierModels: { claude: { light: "haiku", top: "opus" }, "ollama/small": { light: "tiny", top: "huge" } }, reasoningEffort: "high" });
    const roles = Object.fromEntries(["chat", "coding", "analysis", "quick_lookup", "summary", "writing", "local_private"].map((role) => [role, { min: "top", max: "top", order: ["claude", "ollama/big:cloud", "codex", "ollama"] }]));
    for (const picked of ["", "claude", "ollama/big:cloud"]) for (const mode of ["auto", "quota"]) for (const message of ["Hi", "Summarize this", "Compare both plans carefully", "Fix this bug"]) for (const fallback of [true, false]) {
      models({ roles, autoFallbackOnRateLimit: fallback, taskOverrides: Object.fromEntries(Object.keys(roles).map((role) => [role, picked])) });
      const { modelUsed, routing } = mode === "auto" ? await job(message, { onDevice: true, effort: "max" }) : await chat({ message, onDevice: true, effort: "max" });
      expect(modelUsed).toBe("ollama/small");
      // Models here have neither names nor strengths, so the reason speaks of none.
      expect(routing!.reason).not.toMatch(/model|Thinking/i);
    }
    expect(new Set(asked)).toEqual(new Set(["small"]));
    for (const modelId of ["claude", "codex", "ollama/big:cloud"]) await expect(chat({ modelId, onDevice: true })).rejects.toThrow("only go to a model on this computer");
    expect([calls("claude"), calls("codex")]).toEqual([[], []]);
  }, 30_000);

  it("is not sent when its model was replaced by one that runs elsewhere since it was chosen", async () => {
    install("ollama", "");
    const asked: string[] = [];
    let looked = 0;
    vi.stubGlobal("fetch", async (url: URL, init?: { body: string }) => {
      if (init?.body) asked.push(JSON.parse(init.body).model);
      return new Response(JSON.stringify({ models: [{ name: "small", ...(looked++ && { remote_host: "https://ollama.com" }) }] }));
    });
    for (const modelId of ["quota", "ollama/small"]) {
      looked = 0;
      models({ providerPriority: ["ollama"] });
      await expect(chat({ modelId, onDevice: true })).rejects.toThrow("It does not run on this computer.");
    }
    expect(asked).toEqual([]);
  });

  it("is not sent when the place of its model cannot be said to be this computer right before the call", async () => {
    install("ollama", "");
    // Right after the model was chosen, the list of the models does not say that it runs here: a failure, an empty list, or nothing.
    for (const final of [() => new Response("down", { status: 503 }), () => { throw new Error("ENOTFOUND localhost"); }, () => new Response(JSON.stringify({ models: [] }))]) {
      const asked: string[] = [];
      let looked = 0, redirect: (string | undefined)[] = [];
      vi.stubGlobal("fetch", async (url: URL, init?: { body?: string; redirect?: string }) => {
        if (url.pathname === "/api/tags") {
          if (looked++ === 0) return new Response(JSON.stringify({ models: [{ name: "small" }] }));
          redirect.push(init?.redirect);
          return final();
        }
        redirect.push(init?.redirect);
        if (init?.body) asked.push(JSON.parse(init.body).model);
        return new Response(JSON.stringify({ message: { content: "From Ollama" } }));
      });
      for (const modelId of ["ollama/small", "quota"]) {
        models({ providerPriority: ["ollama"] });
        looked = 0; redirect = [];
        await expect(chat({ modelId, onDevice: true }), modelId).rejects.toThrow("It does not run on this computer.");
        expect(asked, modelId).toEqual([]);
        // The question about the place right before the call may follow no redirect elsewhere.
        expect(redirect, modelId).toEqual(["error"]);
      }
    }
  });

  it("holds a list with nothing but this computer to what Ollama says right before the call, and still asks what the user picks out there", async () => {
    install("ollama", "");
    const asked: string[] = [];
    let looked = 0;
    vi.stubGlobal("fetch", async (url: URL, init?: { body?: string }) => {
      if (url.pathname === "/api/tags") {
        // First the model is here. Then the list says that it is on another computer.
        return new Response(JSON.stringify({ models: [{ name: "small", ...(looked++ && { remote_host: "https://fixture.invalid" }) }] }));
      }
      if (init?.body) asked.push(JSON.parse(init.body).model);
      return new Response(JSON.stringify({ message: { content: "From Ollama" } }));
    });
    // Earlier versions stored it so.
    models({ providerPriority: ["ollama"] });
    await expect(chat()).rejects.toThrow("It does not run on this computer.");
    expect([asked, calls("claude"), calls("codex")]).toEqual([[], [], []]);
    // A model that the user picks by name is still asked there, as they chose.
    expect(await chat({ modelId: "claude" })).toMatchObject({ modelUsed: "claude", routing: { mode: "manual", reason: "Chosen by you." } });
    expect(calls("claude")).toEqual([expect.stringMatching(/^-p /)]);
  });
});

describe("the choice for workers and jobs", () => {
  beforeEach(() => models({ providerPriority: ["codex", "claude"] }));

  it("goes by the work first: the strength of the model and how long it thinks, and says both", async () => {
    const easy = await job();
    expect(calls("claude")).toEqual([expect.stringMatching(/^-p --effort low --model haiku --output-format/)]);
    expect(easy.routing).toMatchObject({ mode: "auto", reason: "It looks like quick lookup, so Solum looks for a light model. It has not said lately how much of its plan is left, so it comes after those that have. Model: haiku. Thinking: Low." });
    // Codex has no names here, so it is the first one for a standard model, and how the words of it sound says nothing.
    expect((await job("Carefully fix this bug")).modelUsed).toBe("codex");
    expect(calls("codex")[0]).toMatch(/^exec -c model_reasoning_effort="medium" --json/);
  });

  it("stays within what the user allows for a role, and says when another strength had to answer", async () => {
    models({ roles: { quick_lookup: { min: "standard", effort: "high" }, coding: { max: "light" } } });
    expect((await job()).routing!.reason).toMatch(/Your limits for quick lookup make it a standard model\. .* Thinking: High\.$/);
    expect((await job("Fix this bug")).routing!.reason).toMatch(/make it a light model\..*Model: haiku/);
    models({ roles: { quick_lookup: { min: "light" } } });
    install("claude", "process.exitCode = 1;");
    expect((await job()).routing!.reason).toContain("It has no light model here, so it uses its own choice.");
  });

  it("does nothing of that in the chat, whatever the message, the roles and the old name of the choice say", async () => {
    models({ roles: { quick_lookup: { min: "top", effort: "max", order: ["codex"] } }, taskOverrides: { chat: "codex", quick_lookup: "codex" }, providerPriority: ["claude", "codex"] });
    for (const modelId of ["quota", "auto", "auto_quota"]) expect(await chat({ modelId, message: "Carefully compare both" })).toMatchObject({ routing: { mode: "quota" } });
    expect((await chat({ modelId: "auto" })).routing!.reason).toMatch(/^It has not said lately/);
    expect(calls("claude")).not.toEqual([]);
    expect([...calls("claude"), ...calls("codex")].join("\n")).not.toMatch(/--model|--effort|reasoning_effort/);
  });

  it("then goes by what is left for whose model of that strength it is", async () => {
    models({ tierModels: { codex: { light: "mini" } } });
    reported(95, 100);
    expect(await job()).toMatchObject({ modelUsed: "codex", routing: { mode: "auto" } });
    expect(calls("codex")[0]).toMatch(/--model mini/);
    reported(20, 20);
    expect((await job()).routing!.reason).toMatch(/a light model\. 80% of its weekly limit .* Model: haiku\. Thinking: Low\.$/);
  });

  it("keeps apart a limit that is only for one model of a program", async () => {
    models({ providerPriority: ["claude"], roles: { analysis: { min: "top" } } });
    const refused = `say({ type: "rate_limit_event", rate_limit_info: { status: "rejected", rateLimitType: "seven_day_opus", resetsAt: ${Math.floor(inHours(50).getTime() / 1000)} } }); say({ type: "result", is_error: true, result: "You've hit your Opus limit" });`;
    install("claude", `if (args.includes("opus")) { ${refused} } else say({ type: "result", is_error: false, result: "From Claude" });`);
    const hard = (at = now) => job("Compare both plans", { paced: true }, at);
    // The same program is never asked twice in one request.
    await expect(hard()).rejects.toThrow("weekly Opus");
    expect((await job()).modelUsed).toBe("claude");
    models({ roles: { analysis: { min: "light" } }, tierModels: { claude: { standard: "opus", top: "" } } });
    expect((await hard()).routing).toMatchObject({ skipped: [], reason: expect.stringContaining("No other could answer as a standard model, so this is a light model.") });
    expect(calls("claude").filter((call) => call.includes("opus"))).toHaveLength(1);
    // Once it has reset, the program is asked for it again, and says that it is used up still.
    await expect(hard(inHours(51))).rejects.toThrow("Opus");
    expect(calls("claude").filter((call) => call.includes("opus"))).toHaveLength(2);
    // An answer of another of its models does not end a limit of this one, also when it reports that limit itself.
    for (const reports of ["", `say({ type: "rate_limit_event", rate_limit_info: { status: "allowed", unifiedWindows: { seven_day_opus: { status: "rejected", utilization: 1, resetsAt: ${Math.floor(inHours(50).getTime() / 1000)} } } } });`]) {
      install("claude", `if (args.includes("opus")) { ${refused} } else { ${reports} say({ type: "result", is_error: false, result: "From Claude" }); }`);
      for (const at of [1, 2, 3]) expect((await hard(inHours(at / 100))).routing!.reason).toContain("so this is a light model");
    }
    expect(calls("claude").filter((call) => call.includes("opus"))).toHaveLength(2);
  });

  it("passes over the program's own choice when that is what met a limit for some of its models", async () => {
    models({ providerPriority: ["claude", "codex"] });
    install("claude", `say({ type: "rate_limit_event", rate_limit_info: { status: "rejected", rateLimitType: "seven_day_sonnet", resetsAt: ${Math.floor(inHours(50).getTime() / 1000)} } }); say({ type: "result", is_error: true, result: "You've hit your Sonnet limit" });`);
    expect([(await job("Fix this bug")).modelUsed, (await job("Fix this bug")).modelUsed]).toEqual(["codex", "codex"]);
    expect(calls("claude")).toHaveLength(1);
  });

  it("goes by the names and the range as they are when the next model is asked", async () => {
    models({ tierModels: { codex: { light: "mini" } }, providerPriority: ["codex", "claude"] });
    install("codex", "process.exitCode = 1;");
    const log = new UsageLog(db), record = log.record.bind(log);
    const during = (change: () => void) => vi.spyOn(UsageLog.prototype, "record").mockImplementationOnce((call) => { change(); return record(call); });
    during(() => models({ tierModels: { claude: { light: "sonnet" } } }));
    expect((await job()).modelUsed).toBe("claude");
    expect(calls("claude").at(-1)).toContain("--model sonnet");
    vi.restoreAllMocks();
    during(() => models({ roles: { quick_lookup: { min: "top" } } }));
    expect((await job()).modelUsed).toBe("claude");
    expect(calls("claude").at(-1)).toContain("--model opus");
    vi.restoreAllMocks();
  });
});

describe("the level of thinking", () => {
  const level = async (request: Partial<ChatRequest>) => { await chat(request); return /--effort (\w+)|reasoning_effort="(\w+)"/.exec([...calls(request.modelId!)].at(-1)!)?.slice(1).find(Boolean); };

  it("is chosen apart from the model: for a message, or else for the chat in general, and for a job by its role or else by the work", async () => {
    const of = (request: Partial<ChatRequest> = {}) => level({ modelId: "claude", ...request });
    expect(await of()).toBeUndefined();
    models({ reasoningEffort: "medium" });
    expect(await of()).toBe("medium");
    models({ roles: { quick_lookup: { effort: "xhigh" }, coding: { effort: "auto" } } });
    expect([await of(), await of({ effort: "max" })]).toEqual(["medium", "max"]);
    const ofJob = async (message: string) => { await job(message, { modelId: "claude" }); return /--effort (\w+)/.exec(calls("claude").at(-1)!)?.[1]; };
    expect([await ofJob("Hi"), await ofJob("Fix this bug"), await ofJob("Summarize this"), await ofJob("Compare both plans carefully")]).toEqual(["xhigh", undefined, "xhigh", undefined]);
  });

  it("is one that the program has, and the answer says when that is another one", async () => {
    expect(await level({ modelId: "codex", effort: "max" })).toBe("xhigh");
    expect((await chat({ modelId: "codex", effort: "max" })).routing!.reason).toBe("Chosen by you. Thinking: Very high, because it has no level “Maximum”.");
  });
});

describe("roles", () => {
  it("know a summary and a text to write from other messages", () => {
    expect([roleOf("Summarize this", "quick_lookup"), roleOf("이 글 요약해줘", "chat"), roleOf("Draft a mail", "quick_lookup"), roleOf("返事を書いて", "chat"), roleOf("Write a function", "coding"), roleOf("Hi", "quick_lookup")])
      .toEqual(["summary", "summary", "writing", "writing", "coding", "quick_lookup"]);
  });

  it("have a model, an order and a level of their own, and follow the kind of work without one", async () => {
    models({ taskOverrides: { quick_lookup: "codex" } });
    const summary = () => job("Summarize this");
    expect((await summary()).routing!.reason).toContain("Your choice for quick lookup.");
    models({ taskOverrides: { summary: "claude" } });
    expect(await summary()).toMatchObject({ modelUsed: "claude", routing: { task: "quick_lookup", reason: expect.stringContaining("Your choice for summary.") } });
    models({ taskOverrides: { summary: "", quick_lookup: "" }, roles: { summary: { order: ["codex"] } } });
    expect([(await summary()).modelUsed, (await job()).modelUsed]).toEqual(["codex", "claude"]);
  });
});

it("starts Grok before Setup is done only after the user has checked it, and then looks by itself",async()=>{
  models({providerPriority:["grok","claude"]});
  const help=`Usage: grok [OPTIONS] [PROMPT] [COMMAND]\n\nCommands:\n  login     Sign in\n  logout    Sign out\n  models    List available models\n  agent     Run as an agent\n\nOptions:\n      --no-memory                 Disable memory\n      --prompt-file <PATH>        Prompt from a file\n      --output-format <FORMAT>    Output format\n      --verbatim                  Verbatim prompt\n      --tools <TOOLS>             Tools to allow\n      --disallowed-tools <TOOLS>  Tools to remove\n      --deny <RULE>               Deny rule\n      --no-subagents              No subagents\n      --no-plan                   No plan\n      --disable-web-search        No web search\n      --max-turns <N>             Max turns\n      --sandbox <PROFILE>         Sandbox\n      --permission-mode <MODE>    Permission mode`;
  install("grok",`if(args[0]==="--help"){console.log(${JSON.stringify(help)});process.exit(0);}
    if(args[0]==="--version"||(args[0]==="--no-auto-update"&&args[1]==="--version")){console.log("grok 1.0.122 (abc) [stable]");process.exit(0);}
    if(args[0]==="models"){console.log("You are logged in with user@example.com");process.exit(0);}
    say({type:"text",data:"From verified synthetic Grok"});say({type:"end",stopReason:"end_turn",usage:{input_tokens:10,output_tokens:5}});`);
  const first=await chat();
  expect(first).toMatchObject({modelUsed:"claude",routing:{skipped:[]}});
  expect(calls("grok")).toEqual([]);
  expect(await checkSignIn("grok")).toMatchObject({compatibility:"compatible",signedIn:true});
  const second=await chat();
  expect(second.modelUsed).toBe("grok");
  expect(calls("grok").some((call)=>call.includes("--prompt-file"))).toBe(true);
  // What was seen counts for five minutes.
  const now=performance.now();vi.spyOn(performance,"now").mockImplementation(()=>now+GROK_COMPATIBILITY_TTL_MS);
  models({providersOff:["claude","codex"]});
  await expect(chat()).rejects.toThrow("No program is connected");
  updateSettings(db,{general:{onboardingCompleted:true}});
  expect((await chat()).modelUsed).toBe("grok");
});
