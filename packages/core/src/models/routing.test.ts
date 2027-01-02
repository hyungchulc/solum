import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { OneDb } from "../db/oneDb.js";
import { updateSettings } from "../settings/settings.js";
import { EVERY_MODEL, Harness } from "./harness.js";
import { answerChat, classifyTask, runRouted, sameDestination, type ChatRequest } from "./routing.js";
import { budgetStatus, UsageLog } from "./usage.js";
import { runnable } from "../../../../scripts/testing/stand-in.mjs";

let dir: string;
let db: OneDb;
let ollama: http.Server;
const start = new Date(2030, 0, 10, 12);

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "solum-routing-"));
  db = new OneDb({ workspaceDir: dir });
  ollama = http.createServer((req, res) => {
    res.end(JSON.stringify(req.url === "/api/tags"
      ? { models: [{ name: "small" }, { name: "big:cloud", remote_host: "https://ollama.com:443" }] }
      : { message: { content: "From Ollama" }, prompt_eval_count: 3, eval_count: 2 }));
  });
  await new Promise<void>((resolve) => ollama.listen(0, "127.0.0.1", resolve));
  vi.stubEnv("PATH", dir);
  vi.stubEnv("OLLAMA_HOST", `127.0.0.1:${(ollama.address() as AddressInfo).port}`);
  install("ollama", "");
  claude({ result: "From Claude", total_cost_usd: 0.4, usage: { input_tokens: 10, output_tokens: 5 } });
  codex({ type: "item.completed", item: { type: "agent_message", text: "From Codex" } }, { type: "turn.completed" });
});

afterEach(() => {
  vi.unstubAllEnvs();
  ollama.closeAllConnections();
  ollama.close();
  db.close();
  rmSync(dir, { recursive: true, force: true, maxRetries: 10 });
});

function install(command: string, script: string) {
  writeFileSync(join(dir, command), `#!${process.execPath}\nif (["auth", "login"].includes(process.argv[2])) process.exit(0);\nrequire("node:fs").readFileSync(0);\n${script}`);
  runnable(join(dir, command));
}
const claude = (result: object) => install("claude", `console.log(${JSON.stringify(JSON.stringify({ type: "result", is_error: false, ...result }))});`);
const codex = (...events: object[]) => install("codex", `console.log(${JSON.stringify(events.map((event) => JSON.stringify(event)).join("\n"))});`);

const chat = (request: Partial<ChatRequest> = {}, at = start) => answerChat(db, {
  message: "What is new?", modelId: "quota", contextSnippets: ["A note."], recordStats: { total: 0, tasks: 0, projects: 0, events: 0 }, ...request,
}, { now: () => at });
const allow = (...order: string[]) => updateSettings(db, { models: { providerPriority: order } });
const later = (minutes: number) => new Date(start.getTime() + minutes * 60_000);

describe("classifyTask", () => {
  it("guesses the kind of task in English, Korean and Japanese", () => {
    for (const [message, task] of [
      ["What is due today?", "quick_lookup"], ["Fix this bug in the parser", "coding"], ["이 함수 왜 안 돼?", "coding"],
      ["두 요금제를 비교해줘", "analysis"], ["この関数が動かない", "coding"], ["2つのプランを比較して", "analysis"],
      ["今日のレコードを見せて", "quick_lookup"], ["QRコードはどこ?", "quick_lookup"], ["認証コードが届かない", "quick_lookup"], ["このコードを直して", "coding"], ["x".repeat(601), "analysis"], ["Please ".repeat(12), "chat"],
    ] as const) expect(classifyTask(message), message.slice(0, 40)).toBe(task);
  });
});

describe("Quota", () => {
  it("passes on how long to think only when the user chose it", async () => {
    install("claude", 'console.log(JSON.stringify({ type: "result", is_error: false, result: process.argv.slice(2).join(" ") }));');
    install("codex", 'console.log(JSON.stringify({ type: "item.completed", item: { type: "agent_message", text: process.argv.slice(2).join(" ") } })); console.log(JSON.stringify({ type: "turn.completed" }));');
    const args = async (modelId: string) => (await chat({ modelId })).reply;
    expect(await args("claude")).not.toContain("effort");
    expect(await args("codex")).not.toContain("effort");
    updateSettings(db, { models: { reasoningEffort: "high" } });
    expect(await args("claude")).toMatch(/^-p --effort high --output-format/);
    expect(await args("codex")).toMatch(/^exec -c model_reasoning_effort="high" --json .* -$/);
    expect(await args("ollama/small")).toBe("From Ollama");
  });

  it("gives each model the user's rules for it", async () => {
    const echo = 'const fs = require("node:fs"); console.log(JSON.stringify({ type: "result", is_error: false, result: fs.readFileSync("instructions.txt", "utf8") }));';
    install("claude", echo);
    allow("codex", "claude");
    install("codex", "process.exitCode = 1;");
    const harness = new Harness(db);
    harness.save(EVERY_MODEL, "Call me John.");
    harness.save("claude", "Use short sentences.");
    harness.save("codex", "Use long sentences.");
    const kind = harness.save("task:quick_lookup", "One word.");
    harness.save("task:coding", "Show the code.");
    // From a version of Solum that did not note the rules.
    new UsageLog(db);
    db.sqlite.exec("ALTER TABLE model_usage DROP COLUMN rules");
    const { reply, rules } = await chat();
    expect(reply).toBe(harness.compose("claude", { task: "quick_lookup" }).prompt);
    expect(reply).toMatch(/Call me John\.[^]*Use short sentences\.[^]*One word\./);
    expect(reply).not.toMatch(/long|Show the code/);
    expect(harness.used(rules!).map(({ scope }) => scope)).toEqual([EVERY_MODEL, "claude", "task:quick_lookup"]);
    expect(rules!.at(-1)).toBe(kind.id);
    expect(new UsageLog(db).list().map((call) => [call.model, call.rules])).toEqual([["claude", rules], ["codex", expect.arrayContaining([kind.id])]]);
    // A model that takes no rules names none.
    expect(await chat({ modelId: "solum-local" })).not.toHaveProperty("rules");
    // Solum makes a dashboard itself, whichever model is chosen.
    for (const modelId of ["claude", "quota"]) {
      const made = await chat({ modelId, message: "Build a live dashboard for my projects" });
      expect(made).toMatchObject({ modelUsed: "solum-local", generatedDashboard: {} });
      expect(made).not.toHaveProperty("rules");
    }
    expect(new UsageLog(db).list()).toHaveLength(2);
  });

  it("asks nobody when the user has switched off every program", async () => {
    allow();
    await expect(chat()).rejects.toThrow("No program is connected that Solum may ask");
    expect(new UsageLog(db).list()).toEqual([]);
  });

  it("asks a model on this computer only when no program is left, and goes by the user's choice for a role only in a job", async () => {
    allow("ollama/small", "claude");
    updateSettings(db, { models: { taskOverrides: { coding: "codex" } } });
    expect(await chat({ message: "Fix this bug" })).toMatchObject({ reply: "From Claude", routing: { task: "coding", skipped: [] } });
    const job = await runRouted(db, { usedFor: "scheduled_prompt", about: [], modelId: "auto", task: "coding", textLength: 1, run: async (modelUsed, _, send) => ({ reply: (await send({ system: "", prompt: "Fix it" })).text, modelUsed }) });
    expect(job).toMatchObject({ reply: "From Codex", routing: { mode: "auto", reason: expect.stringContaining("Your choice for coding.") } });
    updateSettings(db, { models: { providersOff: ["claude", "codex"] } });
    expect(await chat()).toMatchObject({ reply: "From Ollama", routing: { skipped: [], reason: "It runs on this computer and uses up no subscription." } });
  });

  it("moves on when a model fails, says why, and leaves one alone for an hour that has not said when its limit resets", async () => {
    allow("claude", "codex");
    claude({ is_error: true, result: "You've hit your session limit · resets 3pm" });
    const first = await chat();
    expect(first).toMatchObject({ reply: "From Codex", modelUsed: "codex" });
    expect(first.routing!.skipped).toEqual([{ model: "claude", reason: "Its 5-hour limit is used up.", limit: { window: "five_hour" }, asked: true }]);

    claude({ result: "From Claude" });
    for (const minutes of [1, 59]) expect((await chat({}, later(minutes))).modelUsed).toBe("codex");
    expect((await chat({}, later(61))).modelUsed).toBe("claude");

    install("claude", "process.exitCode = 1;");
    install("codex", "process.exitCode = 1;");
    await expect(chat({}, later(62))).rejects.toThrow(/No program could answer\..*Codex: .*Claude Code: /s);
  });

  it("stays with the limited model when the user turned the fallback off", async () => {
    allow("claude", "codex");
    updateSettings(db, { models: { autoFallbackOnRateLimit: false } });
    claude({ is_error: true, result: "You've hit your session limit · resets 3pm" });
    await expect(chat()).rejects.toThrow("5-hour limit is used up");
    claude({ result: "From Claude" });
    expect((await chat({}, later(1))).modelUsed).toBe("claude");
  });

  it("asks only models on this computer once the monthly budget is used up, until the next month", async () => {
    allow("claude", "codex", "ollama");
    updateSettings(db, { models: { monthlyBudgetUsd: 0.3 } });
    expect((await chat()).modelUsed).toBe("claude");
    const { modelUsed, routing } = await chat();
    expect(modelUsed).toBe("ollama/small");
    expect(routing!.skipped).toMatchObject([
      { model: "codex", reason: expect.stringContaining("budget") }, { model: "claude", reason: expect.stringContaining("budget") },
    ]);
    expect((await chat({}, new Date(2030, 1, 1, 1))).modelUsed).toBe("claude");
  });

  it("passes over a model at its own limit of tokens until the budget starts over, unless the user picks it", async () => {
    allow("claude", "codex");
    updateSettings(db, { models: { tokenLimits: { claude: 15, codex: 1_000_000 } } });
    // Codex reports no tokens, so they are estimated.
    expect([(await chat()).modelUsed, (await chat()).modelUsed]).toEqual(["claude", "codex"]);
    const { modelUsed, routing } = await chat();
    expect(modelUsed).toBe("codex");
    expect(routing!.skipped).toEqual([{ model: "claude", reason: "Your limit of 15 tokens a month for it is reached." }]);
    expect(budgetStatus(db, start).models).toEqual([
      { model: "claude", limitTokens: 15, usedTokens: 15, incomplete: false, usedUp: true },
      { model: "codex", limitTokens: 1_000_000, usedTokens: expect.any(Number), incomplete: true, usedUp: false },
    ]);
    expect((await chat({ modelId: "claude" })).modelUsed).toBe("claude");
    updateSettings(db, { models: { providersOff: ["codex"] } });
    expect((await chat({}, new Date(2030, 1, 1, 1))).modelUsed).toBe("claude");
    updateSettings(db, { models: { tokenLimits: { claude: 0 } } });
    expect((await chat()).modelUsed).toBe("claude");
    expect(budgetStatus(db, start).models).toMatchObject([{ model: "codex" }]);
  });

  it("estimates more tokens for as many letters of Korean or Japanese, and the same as before for English", async () => {
    allow("codex");
    const used = async (message: string, answer: string) => {
      codex({ type: "item.completed", item: { type: "agent_message", text: answer } }, { type: "turn.completed" });
      await chat({ message, contextSnippets: [] });
      const { usageSource, inputTokens, outputTokens } = new UsageLog(db).list(1)[0]!;
      return [usageSource, inputTokens, outputTokens];
    };
    expect(await used("What is new?", "Not much.")).toEqual(["estimated", 3, 3]);
    expect(await used("요즘 새 소식 있어?", "별일 없어.")).toEqual(["estimated", 8, 5]);
    expect(await used("最近どう？", "特にない。")).toEqual(["estimated", 5, 5]);
  });

  it("looks at the limits and the switches again before each next model, because they can change while one is at work", async () => {
    allow("claude", "codex", "ollama");
    install("agy", "");
    updateSettings(db, { models: { tokenLimits: { codex: 100 } } });
    claude({ is_error: true, result: "You've hit your session limit" });
    const log = new UsageLog(db), record = log.record.bind(log);
    // As soon as the failed call is recorded, another request uses the rest and the user switches the one after that off.
    vi.spyOn(UsageLog.prototype, "record").mockImplementationOnce((call) => {
      const saved = record(call);
      record({ at: start.toISOString(), model: "codex", task: "chat", reason: "", status: "ok", inputTokens: 60, cachedInputTokens: 0, outputTokens: 40, usageSource: "measured", durationMs: 1 });
      updateSettings(db, { models: { providersOff: ["agy"] } });
      return saved;
    });
    const { modelUsed, routing } = await chat();
    expect(modelUsed).toBe("ollama/small");
    expect(routing!.skipped).toEqual([
      { model: "claude", reason: expect.stringContaining("5-hour limit is used up"), limit: { window: "five_hour" }, asked: true },
      { model: "codex", reason: "Your limit of 100 tokens a month for it is reached." },
    ]);
  });

  it("counts what a call reported, and says when one reported nothing", async () => {
    updateSettings(db, { models: { tokenLimits: { claude: 100, codex: 100 } }, usage: { resetDayOfMonth: 5 } });
    const log = new UsageLog(db);
    const call = (model: string, usageSource: "measured" | "estimated" | "unknown", tokens: number, at = start) =>
      log.record({ at: at.toISOString(), model, task: "chat", reason: "", status: "ok", inputTokens: tokens, cachedInputTokens: tokens, outputTokens: 1, usageSource, durationMs: 1 });
    call("claude", "measured", 50, new Date(2030, 0, 4, 23));
    call("claude", "measured", 20);
    call("codex", "measured", 20);
    call("codex", "unknown", 0);
    expect(budgetStatus(db, start).models).toEqual([
      { model: "claude", limitTokens: 100, usedTokens: 21, incomplete: false, usedUp: false },
      { model: "codex", limitTokens: 100, usedTokens: 22, incomplete: true, usedUp: false },
    ]);
    expect(budgetStatus(db, new Date(2030, 1, 5)).models).toMatchObject([{ usedTokens: 0 }, { usedTokens: 0, incomplete: false }]);
  });

  it("counts the budget from the user's reset day, and each local day by itself", async () => {
    const log = new UsageLog(db);
    const call = (at: Date, costUsd?: number, model = "claude") => log.record({
      at: at.toISOString(), model, task: "chat", reason: "", status: "ok", inputTokens: 10, cachedInputTokens: 0, outputTokens: 1,
      usageSource: "measured", ...(costUsd !== undefined && { costUsd }), durationMs: 1,
    });
    updateSettings(db, { models: { monthlyBudgetUsd: 10 }, usage: { resetDayOfMonth: 31, quotaWarningThresholdPct: 50 } });
    call(new Date(2030, 0, 30, 23), 100);
    call(new Date(2030, 0, 31, 0), 4);
    expect(budgetStatus(db, new Date(2030, 1, 27, 12))).toEqual({
      limitUsd: 10, spentUsd: 4, callsWithoutCost: 0, since: new Date(2030, 0, 31).toISOString(), resetsAt: new Date(2030, 1, 28).toISOString(),
      warning: false, usedUp: false, models: [],
    });
    call(new Date(2030, 1, 27, 23, 59), 1);
    call(new Date(2030, 1, 27, 23, 59), undefined, "codex");
    expect(budgetStatus(db, new Date(2030, 1, 27, 23, 59))).toMatchObject({ spentUsd: 5, callsWithoutCost: 1, warning: true, usedUp: false });
    call(new Date(2030, 1, 27, 23, 59), 0, "codex");
    // February ends before the 31st, and the reset is at midnight.
    expect(budgetStatus(db, new Date(2030, 1, 28))).toMatchObject({ spentUsd: 0, resetsAt: new Date(2030, 2, 31).toISOString() });
    expect(budgetStatus(db, new Date(2030, 0, 1))).toMatchObject({ since: new Date(2029, 11, 31).toISOString() });
    expect(log.daily(new Date(2030, 0, 31), new Date(2031, 0, 1)).map((day) => [day.date, day.model, day.calls, day.costUsd, day.callsWithoutCost])).toEqual([
      ["2030-01-31", "claude", 1, 4, 0], ["2030-02-27", "codex", 2, 0, 1], ["2030-02-27", "claude", 1, 1, 0],
    ]);
    // Later calls belong neither to an earlier budget nor to earlier totals.
    expect(budgetStatus(db, new Date(2030, 1, 1))).toMatchObject({ spentUsd: 4, callsWithoutCost: 0, warning: false });
    expect(log.totals(new Date(2030, 0, 31), new Date(2030, 1, 1))).toMatchObject([{ model: "claude", calls: 1, costUsd: 4 }]);
  });

  it("keeps an on-device message on this computer", async () => {
    allow("claude", "ollama/big:cloud", "ollama/small");
    const answer = await chat({ onDevice: true });
    expect(answer.modelUsed).toBe("ollama/small");
    expect(answer.routing!.skipped.map(({ model }) => model)).toEqual(["claude", "ollama/big:cloud"]);
    await expect(chat({ onDevice: true, modelId: "claude" })).rejects.toThrow("only go to a model on this computer");
    expect((await chat({ onDevice: true, modelId: "ollama/small" })).modelUsed).toBe("ollama/small");
    updateSettings(db, { models: { taskOverrides: { local_private: "ollama" } } });
    expect((await chat({ onDevice: true })).routing!.reason).toBe("Your choice for messages that stay on this computer.");
    updateSettings(db, { models: { taskOverrides: { local_private: "" } } });
    allow("claude");
    await expect(chat({ onDevice: true })).rejects.toThrow("does not run on this computer");
    expect(new UsageLog(db).list().map(({ model }) => model)).toEqual(["ollama/small", "ollama/small", "ollama/small"]);
  });

  it("does not count an Ollama server on another computer as this computer", async () => {
    vi.stubEnv("OLLAMA_HOST", "gpu.lan:11434");
    const asked: string[] = [];
    vi.stubGlobal("fetch", async (url: URL) => {
      asked.push(url.pathname);
      return new Response(JSON.stringify({ models: [{ name: "small" }] }));
    });
    try {
      allow("ollama", "ollama/small");
      await expect(chat({ onDevice: true })).rejects.toThrow("does not run on this computer");
      await expect(chat({ onDevice: true, modelId: "ollama/small" })).rejects.toThrow("only go to a model on this computer");
      expect(new Set(asked)).toEqual(new Set(["/api/tags"]));
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("does not try another model after the user stopped waiting", async () => {
    allow("claude", "codex");
    install("claude", "setInterval(() => {}, 1000);");
    const request = { message: "Hi", modelId: "quota", contextSnippets: [], recordStats: { total: 0, tasks: 0, projects: 0, events: 0 } };
    await expect(answerChat(db, request, { signal: AbortSignal.timeout(300) })).rejects.toThrow("Claude Code was stopped");
    const log = new UsageLog(db);
    expect(log.list()).toMatchObject([{ model: "claude", status: "stopped", usageSource: "unknown" }]);
    expect(log.totals(new Date(0))).toMatchObject([{ calls: 1, failures: 0, estimatedCalls: 0, unknownCalls: 1 }]);
  });
});

describe("usage", () => {
  it("records each call without its text, and marks estimates", async () => {
    await chat({ modelId: "claude" });
    await chat({ modelId: "codex" });
    await chat({ modelId: "solum-local" });
    await chat({ modelId: "claude", message: "Build a dashboard" });
    const log = new UsageLog(db);
    expect(log.list()).toMatchObject([
      { model: "codex", usageSource: "estimated", inputTokens: 5, outputTokens: 3, status: "ok", reason: "Chosen by you." },
      { model: "claude", usageSource: "measured", inputTokens: 10, outputTokens: 5, costUsd: 0.4 },
    ]);
    expect(JSON.stringify(log.list())).not.toMatch(/A note|What is new|From C/);
    const totals = log.totals(start, later(600_000));
    expect(totals.find(({ model }) => model === "claude")).toMatchObject({ calls: 1, failures: 0, costUsd: 0.4, estimatedCalls: 0, unknownCalls: 0 });
    expect(totals.find(({ model }) => model === "codex")).toMatchObject({ estimatedCalls: 1 });
    expect(totals.find(({ model }) => model === "codex")).not.toHaveProperty("costUsd");
    expect(log.totals(later(1), later(600_000))).toEqual([]);
  });
});

describe("a picture of a marked part that did not go along", () => {
  // What the daemon writes into the attached text when only the text of a marked part goes (#520).
  const marked = "Marked by the user: a part of this screen, upper right, from 70% to 95% of the width and from 5% to 45% of the height.\nNot included: the picture of that part. This model cannot be given pictures here.";
  it("holds the text back from a model elsewhere under 'only an AI on this computer', and gives it to one on this computer", async () => {
    updateSettings(db, { privacy: { pictureOutside: "local_only" } });
    for (const modelId of ["claude", "codex", "ollama/big:cloud"]) {
      await expect(chat({ modelId, contextSnippets: [marked] }), modelId).rejects.toThrow("You chose that screen pictures go only to an AI on this computer, so nothing was sent to " + modelId + ".");
    }
    // Nothing reached any of them.
    expect(new UsageLog(db).list().filter(({ status }) => status === "ok")).toEqual([]);
    // A model on this computer gets the text as before: only the picture is kept from a model elsewhere.
    expect((await chat({ modelId: "ollama/small", contextSnippets: [marked] })).reply).toBe("From Ollama");
    // Quota passes over the models elsewhere and lets the one on this computer answer the text.
    allow("claude", "ollama/big:cloud", "ollama/small");
    const quota = await chat({ contextSnippets: [marked] });
    expect(quota.modelUsed).toBe("ollama/small");
    expect(quota.routing!.skipped.map(({ model }) => model)).toEqual(["claude", "ollama/big:cloud"]);
    // With another choice the text goes to a model elsewhere as before.
    updateSettings(db, { privacy: { pictureOutside: "always" } });
    expect((await chat({ modelId: "claude", contextSnippets: [marked] })).reply).toBe("From Claude");
    updateSettings(db, { privacy: { pictureOutside: "" } });
    expect((await chat({ modelId: "claude", contextSnippets: [marked] })).reply).toBe("From Claude");
    // A message that is not about a marked part is not held back.
    updateSettings(db, { privacy: { pictureOutside: "local_only" } });
    expect((await chat({ modelId: "claude", contextSnippets: ["A note."] })).reply).toBe("From Claude");
  });
});

describe("local-only final dispatch", () => {
  const local = { models: [{ name: "small" }] };
  const ask = (modelId: string, onDevice: boolean, check = vi.fn()) => answerChat(db, {
    modelId, onDevice, message: "Synthetic note", contextSnippets: ["Fixture only"], recordStats: { total: 0, tasks: 0, projects: 0, events: 0 },
  }, { check });
  it.each([
    ["HTTP error", 503, local], ["missing", 200, { models: [] }], ["invalid", 200, { models: [{ name: "small", remote_host: null }] }],
    ["remote host", 200, { models: [{ name: "small", remote_host: "https://fixture.invalid" }] }],
    ["remote model only", 200, { models: [{ name: "small", remote_model: "fixture" }] }],
    ["ambiguous", 200, { models: [{ name: "small" }, { name: "small:latest" }] }],
    ["redirect", 307, local],
  ] as const)("refuses %s after discovery, before final check and POST", async (_label, code, response) => {
    for (const [modelId,onDevice] of [["ollama/small",true],["quota",true],["quota",false]] as const) {
      allow("ollama");
      let tags = 0, posts = 0, redirects = 0;
      ollama.removeAllListeners("request").on("request", (req, res) => {
        if (req.url === "/api/tags") {
          if (++tags === 1) res.end(JSON.stringify(local));
          else if (code === 307) res.writeHead(307,{location:"/redirected"}).end();
          else res.writeHead(code).end(JSON.stringify(response));
        } else if (req.url === "/redirected") { redirects++; res.end(JSON.stringify(local)); }
        else { posts++; res.end(JSON.stringify({message:{content:"Must not arrive"}})); }
      });
      const check=vi.fn();
      await expect(ask(modelId,onDevice,check)).rejects.toThrow("does not run on this computer");
      expect([tags,posts,redirects]).toEqual([2,0,0]); expect(check).not.toHaveBeenCalled();
    }
  });
  it("passes the proven local destination to the last check, then sends only to the snapshotted origin", async () => {
    let tags=0, posts=0;
    ollama.removeAllListeners("request").on("request", (req,res)=>{
      if(req.url==="/api/tags"){tags++;res.end(JSON.stringify(local));}
      else {posts++;res.end(JSON.stringify({message:{content:"Fixture answer"}}));}
    });
    const original=process.env.OLLAMA_HOST!;
    const check=vi.fn(()=>vi.stubEnv("OLLAMA_HOST","127.0.0.1:1"));
    try { expect((await ask("ollama/small",true,check)).reply).toBe("Fixture answer"); }
    finally {vi.stubEnv("OLLAMA_HOST",original);}
    expect(check).toHaveBeenCalledExactlyOnceWith({model:"ollama/small",place:{at:"here"}});
    expect([tags,posts]).toEqual([2,1]);
    const refused=vi.fn(()=>{throw new Error("Fixture restriction changed")});
    await expect(ask("ollama/small",true,refused)).rejects.toThrow("Fixture restriction changed");
    expect(posts).toBe(1);
  });
  it("still permits a deliberately selected remote model without the local-only flag", async()=>{
    let posts=0;
    ollama.removeAllListeners("request").on("request", (req,res)=>{
      if(req.url==="/api/tags")res.end(JSON.stringify({models:[{name:"small",remote_host:"https://fixture.invalid"}]}));
      else {posts++;res.end(JSON.stringify({message:{content:"Fixture remote answer"}}));}
    });
    const check=vi.fn();
    expect((await ask("ollama/small",false,check)).reply).toBe("Fixture remote answer");
    expect(check).toHaveBeenCalledExactlyOnceWith({model:"ollama/small",place:{at:"provider",name:"Ollama"}});
    expect(posts).toBe(1);
  });
});

it("knows a place again by the name that an earlier version has stored for it", () => {
  const to = (name: string, model = "claude") => ({ model, place: { at: "provider" as const, name } });
  for (const account of ["", " (Work)"]) expect(sameDestination(to("Claude" + account), to("Claude Code" + account))).toBe(true);
  expect(sameDestination(to("Claude (Work)"), to("Claude Code"))).toBe(false);
  expect(sameDestination(to("Claude"), to("Claude Code", "claude/opus"))).toBe(false);
});

describe("explicit named models and Fast",()=>{
  const catalog=(fast=true)=>JSON.stringify({models:[{slug:"fixture-codex",visibility:"list",supported_reasoning_levels:[{effort:"low"},{effort:"high"}],service_tiers:fast?[{id:"priority"}]:[]}]});
  it("uses exact model, actual Fast argument, explicit level, and keeps provider accounting",async()=>{
    vi.stubEnv("CODEX_HOME",dir);writeFileSync(join(dir,"models_cache.json"),catalog());
    install("codex", 'console.log(JSON.stringify({type:"item.completed",item:{type:"agent_message",text:JSON.stringify(process.argv.slice(2))}})); console.log(JSON.stringify({type:"turn.completed"}));');
    const result=await chat({modelId:"codex/fixture-codex/fast",effort:"high"});
    expect(result.modelUsed).toBe("codex/fixture-codex/fast");
    expect(JSON.parse(result.reply)).toEqual(expect.arrayContaining(["--model","fixture-codex",'service_tier="fast"','model_reasoning_effort="high"']));
    const standard=await chat({modelId:"codex/fixture-codex",effort:"low"});
    expect(JSON.parse(standard.reply)).not.toContain('service_tier="fast"');
    expect(new UsageLog(db).list().every(call=>call.model==="codex")).toBe(true);
    await expect(chat({modelId:"codex/fixture-codex/fast",effort:"maximum" as never})).rejects.toMatchObject({unsent:true});
    await expect(chat({modelId:"codex/fixture-codex",onDevice:true})).rejects.toThrow("only go to a model on this computer");
    writeFileSync(join(dir,"models_cache.json"),catalog(false));
    await expect(chat({modelId:"codex/fixture-codex/fast"})).rejects.toMatchObject({unsent:true});
    await expect(chat({modelId:"codex/unknown"})).rejects.toMatchObject({unsent:true});
  });
  it("Claude aliases are explicit names, not arbitrary flags or extra provider recipients",async()=>{
    install("claude",`if(process.argv.includes("--help")){console.log("--model <model>  Model alias 'sonnet'\\n--effort <level>  low medium high");process.exit(0);}console.log(JSON.stringify({type:"result",result:JSON.stringify(process.argv.slice(2))}));`);
    const result=await chat({modelId:"claude/sonnet",effort:"high"});
    expect(result.modelUsed).toBe("claude/sonnet");
    expect(JSON.parse(result.reply)).toEqual(expect.arrayContaining(["--model","sonnet","--effort","high"]));
  });
});
