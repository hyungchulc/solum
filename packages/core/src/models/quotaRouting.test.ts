import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { OneDb } from "../db/oneDb.js";
import { updateSettings } from "../settings/settings.js";
import type { SettingsPatch } from "../types.js";
import { LimitLog } from "./limits.js";
import { answerChat, quotaOrder, roleOf, runRouted, type ChatRequest } from "./routing.js";
import { budgetStatus, UsageLog } from "./usage.js";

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
afterEach(() => { vi.unstubAllEnvs(); db.close(); rmSync(dir, { recursive: true, force: true }); });

const models = (patch: SettingsPatch["models"]) => updateSettings(db, { models: patch });
/** A stand-in that writes down each call with its arguments. `body` runs for a request, and `signedIn` answers a question about the sign-in. */
function install(command: string, body: string, signedIn = true) {
  writeFileSync(join(dir, command), `#!${process.execPath}
    const fs = require("node:fs"), args = process.argv.slice(2);
    if (["auth", "login"].includes(args[0])) process.exit(${signedIn ? 0 : 1});
    fs.appendFileSync(${JSON.stringify(join(dir, `${command}.log`))}, args.join(" ") + "\\n"); fs.readFileSync(0);
    const say = (line) => console.log(JSON.stringify(line));
    ${body}`);
  chmodSync(join(dir, command), 0o755);
}
const window = (hours: number, utilization: number) => ({ utilization, resetsAt: Math.floor(inHours(hours).getTime() / 1000), status: "allowed" });
const claude = (windows: object = {}) => install("claude", `
  say({ type: "rate_limit_event", rate_limit_info: { status: "allowed", unifiedWindows: ${JSON.stringify(windows)} } });
  say({ type: "result", is_error: false, result: "From Claude", usage: { input_tokens: 10, output_tokens: 5 } });`);
const codex = () => install("codex", 'say({ type: "item.completed", item: { type: "agent_message", text: "From Codex" } }); say({ type: "turn.completed", usage: { input_tokens: 10, output_tokens: 5 } });');
const calls = (command: string) => existsSync(join(dir, `${command}.log`)) ? readFileSync(join(dir, `${command}.log`), "utf8").trim().split("\n") : [];
/** What Claude has reported before. */
const reported = (usedPct: number, hours: number, more: object = {}, at = now) => new LimitLog(db).save("claude", [{ window: "seven_day", usedPct, reached: false, resetsAt: inHours(hours).toISOString(), ...more }], { answered: false, now: at });

const chat = (request: Partial<ChatRequest> = {}, at = now) => answerChat(db, {
  message: "What is new?", modelId: "quota", contextSnippets: [], recordStats: { total: 0, tasks: 0, projects: 0, events: 0 }, ...request,
}, { now: () => at });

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
    expect((await chat()).routing).toMatchObject({ reason: "It has not reported lately how much is left, so it takes its place as if a week's limit were used evenly." });
    // Claude has only the reserve by now, so Codex answers every time.
    expect([(await chat()).modelUsed, (await chat()).modelUsed]).toEqual(["codex", "codex"]);
    models({ reserves: { claude: 0 } });
    // 5% for four days is less than an even week.
    expect((await chat()).modelUsed).toBe("codex");
    models({ quotaTurns: true });
    expect([(await chat()).modelUsed, (await chat()).modelUsed, (await chat()).modelUsed]).toEqual(["claude", "codex", "claude"]);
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
    install("codex", "process.exitCode = 1;");
    await expect(chat()).rejects.toThrow(/codex: .*claude: Its weekly limit is used up\. It resets on/s);
    expect(calls("claude")).toEqual([]);
    expect((await chat({}, inHours(5.1))).modelUsed).toBe("claude");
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
    await expect(chat()).rejects.toThrow(/claude: Its 5-hour limit is used up/);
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
    models({ providerPriority: ["grok", "codex", "claude"], taskOverrides: { quick_lookup: "codex" } });
    install("codex", "process.exitCode = 1;");
    const log = new UsageLog(db), record = log.record.bind(log);
    vi.spyOn(UsageLog.prototype, "record").mockImplementationOnce((call) => { reported(0, 10); return record(call); });
    const { modelUsed, routing } = await chat();
    expect([modelUsed, routing!.skipped.map(({ model }) => model)]).toEqual(["claude", ["codex"]]);
    vi.restoreAllMocks();
  });

  it("passes over a program that is signed out, by its own word, until it is signed in", async () => {
    reported(0, 10);
    install("claude", 'say({ type: "result", is_error: true, result: "Invalid API key" });', false);
    expect((await chat()).routing!.skipped).toMatchObject([{ model: "claude", reason: "Claude: Invalid API key" }]);
    expect((await chat()).routing!.skipped).toEqual([{ model: "claude", reason: "It is not signed in." }]);
    expect(calls("claude")).toHaveLength(1);
    claude();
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

  it("counts a day and all models together", async () => {
    const at = new Date(2030, 0, 10, 23, 59), next = new Date(2030, 0, 11), auto = { modelId: "auto" };
    models({ dailyTokenLimits: { claude: 15 } });
    expect([(await chat(auto, at)).modelUsed, (await chat(auto, at)).modelUsed]).toEqual(["claude", "codex"]);
    expect((await chat(auto, at)).routing!.skipped).toEqual([{ model: "claude", reason: "Your limit for Auto of 15 tokens a day for it is reached." }]);
    models({ tokenCapDay: 45 });
    await expect(chat({}, at)).rejects.toThrow("Your limit for Auto of 45 tokens a day for all models is reached.");
    expect(budgetStatus(db, at).caps).toMatchObject([{ period: "day", usedTokens: 45, usedUp: true, resetsAt: next.toISOString() }, { model: "claude", period: "day", usedTokens: 15, usedUp: true }]);
    expect((await chat(auto, next)).modelUsed).toBe("claude");
    models({ tokenCapDay: 0, tokenCapMonth: 60, dailyTokenLimits: { claude: 0 } });
    await expect(chat({}, next)).rejects.toThrow("a month for all models is reached");
  });

  it("shows its order without asking anybody", () => {
    reported(95, 100);
    expect(quotaOrder(db, now).map(({ model, reserve, why }) => [model, reserve, why.key.slice(0, 20)])).toEqual([["codex", 10, "It has not reported "], ["claude", 10, "Only the {reserve}% "]]);
    expect([calls("claude"), calls("codex")]).toEqual([[], []]);
  });
});

describe("Auto by how hard a message is", () => {
  beforeEach(() => models({ routingMode: "auto", autoDifficulty: true, tierModels: { claude: { light: "haiku", top: "opus" } }, providerPriority: ["codex", "claude"] }));

  it("picks the strength of the model and how long it thinks, and says both", async () => {
    const easy = await chat({ modelId: "auto" });
    expect(calls("claude")).toEqual([expect.stringMatching(/^-p --effort low --model haiku --output-format/)]);
    expect(easy.routing).toMatchObject({ mode: "auto", reason: "It looks like quick lookup, so Auto looks for a light model. First available in your list for quick lookup. Model: haiku. Thinking: Low." });
    await chat({ modelId: "auto", message: "Compare both plans carefully" });
    expect(calls("claude")[1]).toMatch(/--effort high --model opus/);
    // Codex has no names here, so it is the first in the list for a standard one.
    expect((await chat({ modelId: "auto", message: "Fix this bug" })).modelUsed).toBe("codex");
    expect(calls("codex")[0]).toMatch(/^exec -c model_reasoning_effort="medium" --json/);
  });

  it("stays within what the user allows for a role, and says when another strength had to answer", async () => {
    models({ roles: { quick_lookup: { min: "standard" }, coding: { max: "light" } } });
    expect((await chat({ modelId: "auto" })).routing!.reason).toMatch(/Your limits for quick lookup make it a standard model\. First available/);
    expect((await chat({ modelId: "auto", message: "Fix this bug" })).routing!.reason).toMatch(/make it a light model\..*Model: haiku/);
    models({ roles: { quick_lookup: { min: "light" } } });
    install("claude", "process.exitCode = 1;");
    expect((await chat({ modelId: "auto" })).routing!.reason).toContain("It has no light model here, so it uses its own choice.");
  });

  it("does nothing of that for Quota alone, for this computer, or while it is off", async () => {
    await chat({ modelId: "quota" });
    models({ autoDifficulty: false });
    await chat({ modelId: "auto" });
    expect([...calls("claude"), ...calls("codex")].join("\n")).not.toMatch(/--model|--effort|reasoning_effort/);
  });

  it("lets Quota pick whose model of that strength it is", async () => {
    models({ tierModels: { codex: { light: "mini" } } });
    reported(95, 100);
    const { modelUsed, routing } = await chat({ modelId: "auto_quota" });
    expect([modelUsed, routing!.mode]).toEqual(["codex", "auto_quota"]);
    expect(calls("codex")[0]).toMatch(/--model mini/);
    reported(20, 20);
    expect((await chat({ modelId: "auto_quota" })).routing!.reason).toMatch(/a light model\. 80% of its weekly limit .* Model: haiku\. Thinking: Low\.$/);
  });

  it("keeps apart a limit that is only for one model of a program", async () => {
    models({ providerPriority: ["claude"] });
    const refused = `say({ type: "rate_limit_event", rate_limit_info: { status: "rejected", rateLimitType: "seven_day_opus", resetsAt: ${Math.floor(inHours(50).getTime() / 1000)} } }); say({ type: "result", is_error: true, result: "You've hit your Opus limit" });`;
    install("claude", `if (args.includes("opus")) { ${refused} } else say({ type: "result", is_error: false, result: "From Claude" });`);
    const hard = { modelId: "auto", message: "Compare both plans carefully" };
    // The same program is never asked twice in one request.
    await expect(chat(hard)).rejects.toThrow("weekly Opus");
    expect((await chat({ modelId: "auto" })).modelUsed).toBe("claude");
    const { routing } = await chat(hard);
    expect(routing).toMatchObject({ skipped: [{ model: "claude", limit: { window: "seven_day_opus" } }], reason: expect.stringContaining("No other could answer as a top model, so this is a standard model.") });
    expect(calls("claude").filter((call) => call.includes("opus"))).toHaveLength(1);
    // Once it has reset, the program is asked for it again, and says that it is used up still.
    await expect(chat(hard, inHours(51))).rejects.toThrow("Opus");
    expect(calls("claude").filter((call) => call.includes("opus"))).toHaveLength(2);
  });
});

describe("the level of thinking", () => {
  const level = async (request: Partial<ChatRequest>) => { await chat(request); return /--effort (\w+)|reasoning_effort="(\w+)"/.exec([...calls(request.modelId!)].at(-1)!)?.slice(1).find(Boolean); };

  it("is chosen apart from the model: for a message, then for a role, then in general", async () => {
    const of = (request: Partial<ChatRequest> = {}) => level({ modelId: "claude", ...request });
    expect(await of()).toBeUndefined();
    models({ reasoningEffort: "medium" });
    expect(await of()).toBe("medium");
    models({ roles: { quick_lookup: { effort: "xhigh" }, coding: { effort: "auto" } } });
    expect([await of(), await of({ effort: "max" }), await of({ message: "Fix this bug" }), await of({ message: "Fix this bug", effort: "low" })]).toEqual(["xhigh", "max", undefined, "low"]);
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

  it("have a model, an order and a level of their own, and follow the kind of message without one", async () => {
    models({ routingMode: "auto", taskOverrides: { quick_lookup: "codex" } });
    const summary = { modelId: "auto", message: "Summarize this" };
    expect((await chat(summary)).routing!.reason).toBe("Your choice for quick lookup.");
    models({ taskOverrides: { summary: "claude" } });
    expect(await chat(summary)).toMatchObject({ modelUsed: "claude", routing: { task: "quick_lookup", reason: "Your choice for summary." } });
    models({ taskOverrides: { summary: "", quick_lookup: "" }, roles: { summary: { order: ["codex"] } } });
    expect([(await chat(summary)).modelUsed, (await chat({ modelId: "auto" })).modelUsed]).toEqual(["codex", "claude"]);
  });
});
