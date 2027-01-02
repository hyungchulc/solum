import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { OneDb } from "../db/oneDb.js";
import { updateSettings } from "../settings/settings.js";
import { runnable } from "../../../../scripts/testing/stand-in.mjs";
import { askModel, type ModelError } from "./providers.js";
import { answerChat } from "./routing.js";
import { UsageLog } from "./usage.js";

let dir: string, db: OneDb;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "solum-finished-"));
  db = new OneDb({ workspaceDir: dir });
  vi.stubEnv("PATH", dir);
  vi.stubEnv("OLLAMA_HOST", "127.0.0.1:9");
});
afterEach(() => { vi.unstubAllEnvs(); db.close(); rmSync(dir, { recursive: true, force: true, maxRetries: 10 }); });

/** Writes this, and then does something. By itself it stumbles while it ends. */
const install = (command: string, output: string, then = 'console.error("connecting\\ncould not write its log"); process.exitCode = 1;') => {
  writeFileSync(join(dir, command), `#!${process.execPath}\nif (["auth", "login"].includes(process.argv[2])) process.exit(0);\nrequire("node:fs").readFileSync(0);\nprocess.stdout.write(${JSON.stringify(output)});\n${then}`);
  runnable(join(dir, command));
};
const lines = (...events: object[]) => events.map((event) => `${JSON.stringify(event)}\n`).join("");
const said = { type: "item.completed", item: { type: "agent_message", text: "All of it." } };
/** A whole result of each program, and what it used. */
const WHOLE = {
  claude: lines({ type: "system", subtype: "init", tools: [] }, { type: "result", subtype: "success", is_error: false, result: "All of it.", usage: { input_tokens: 40, output_tokens: 7 } }),
  codex: lines({ type: "turn.started" }, said, { type: "turn.completed", usage: { input_tokens: 40, cached_input_tokens: 0, output_tokens: 7 } }),
  agy: lines({ event: "result", result: { status: "SUCCESS", response: "All of it.", usage: { input_tokens: 40, output_tokens: 7 } } }),
  opencode: lines({ type: "step_start", part: {} }, { type: "text", part: { text: "All of it." } }, { type: "step_finish", part: { reason: "stop", cost: 0, tokens: { input: 40, output: 7 } } }),
};
const PROGRAMS = Object.entries(WHOLE), idOf = (program: string) => program === "opencode" ? "opencode/deepseek-v4.1-flash-free" : program;
const ask = (modelId: string, signal?: AbortSignal) => answerChat(db, { message: "What is new?", modelId, contextSnippets: [], recordStats: { total: 0, tasks: 0, projects: 0, events: 0 } }, { signal });
const last = () => new UsageLog(db).list(1)[0]!;

const alive = (pid: number) => { try { return process.kill(pid, 0); } catch { return false; } };

describe("a program that has given its whole answer", () => {
  it.each(PROGRAMS)("%s: nobody waits for what it does then, and it is ended when that takes long", async (program, output) => {
    install(program, output, `require("node:fs").writeFileSync(${JSON.stringify(join(dir, "at"))}, JSON.stringify({ pid: process.pid, cwd: process.cwd() })); setInterval(() => {}, 1000);`);
    const began = Date.now();
    expect(await ask(idOf(program))).toMatchObject({ reply: "All of it." });
    // It would go on for ever, and its time to put things in order is two seconds.
    const { pid, cwd } = await vi.waitFor(() => JSON.parse(readFileSync(join(dir, "at"), "utf8")) as { pid: number; cwd: string }, 5000);
    expect(alive(pid) || Date.now() - began > 2000).toBe(true);
    expect(last()).toMatchObject({ status: "ok", usageSource: "measured", inputTokens: 40, outputTokens: 7 });
    await vi.waitFor(() => expect([alive(pid), existsSync(cwd)]).toEqual([false, false]), { timeout: 10_000, interval: 50 });
  }, 20_000);

  it.each(PROGRAMS)("%s: that it ends with an error is no fault of the answer", async (program, output) => {
    install(program, output);
    expect(await askModel(idOf(program), { system: "", prompt: "Hi" })).toEqual({ text: "All of it.", usage: expect.objectContaining({ inputTokens: 40, outputTokens: 7 }) });
    expect(await ask(idOf(program))).toMatchObject({ reply: "All of it." });
    expect(last()).toMatchObject({ status: "ok", usageSource: "measured", inputTokens: 40, outputTokens: 7 });
    expect(last().error).toBeUndefined();
  });

  it.each(PROGRAMS)("%s: an answer that was cut off is an error", async (program, output) => {
    for (const cut of [output.slice(0, -12), output.slice(0, output.length / 2)]) {
      install(program, cut);
      await expect(askModel(idOf(program), { system: "", prompt: "Hi" })).rejects.toThrow(/could not write its log|does not know/);
      await expect(ask(idOf(program))).rejects.toThrow();
      expect(last()).toMatchObject({ status: "error" });
    }
  });

  it.each([
    ["claude", lines({ type: "result", subtype: "success", is_error: true, result: "Not today", usage: { input_tokens: 40, output_tokens: 7 } }), "Not today"],
    ["claude", lines({ type: "result", subtype: "error_max_turns", is_error: false, result: "Half", usage: { input_tokens: 40, output_tokens: 7 } }), "its log"],
    ["codex", lines({ type: "turn.started" }, said, { type: "turn.completed", usage: { input_tokens: 40, output_tokens: 7 } }, { type: "turn.started" }, { type: "turn.failed", error: { message: "Broken" } }), "its log"],
    ["agy", lines({ event: "result", result: { status: "ERROR", response: "Half", error: "Broken", usage: { input_tokens: 40, output_tokens: 7 } } }), "Broken"],
    ["opencode", lines({ type: "text", part: { text: "Half" } }, { type: "step_finish", part: { reason: "length", tokens: { input: 40, output: 7 } } }), "its log"],
    ["opencode", lines({ type: "tool_use", part: { state: { status: "completed" } } }, { type: "text", part: { text: "Done" } }, { type: "step_finish", part: { reason: "stop", tokens: { input: 40, output: 7 } } }), "used a tool"],
  ])("%s: a result that says it failed, or came after a tool, is an error, and what it used is counted", async (program, output, words) => {
    install(program, output);
    const failure = await askModel(idOf(program), { system: "", prompt: "Hi" }).catch((error: ModelError) => error) as ModelError;
    expect(failure.message).toContain(words);
    expect(failure.usage).toMatchObject({ inputTokens: 40, outputTokens: 7 });
    await expect(ask(idOf(program))).rejects.toThrow(words);
    expect(last()).toMatchObject({ status: "error", usageSource: "measured", inputTokens: 40 });
  });

  it("throws away what came with a tool beside those that it may have, also when it is complete", async () => {
    const init = (tools: string[]) => lines({ type: "system", subtype: "init", tools }), tools = { name: "solum", url: "http://127.0.0.1:9/mcp", token: "t", names: ["look"] };
    install("claude", init(["Bash"]) + WHOLE.claude.split("\n")[1]! + "\n");
    await expect(askModel("claude", { system: "", prompt: "Hi", tools })).rejects.toThrow("Bash");
    install("claude", WHOLE.claude.split("\n")[1]! + "\n");
    await expect(askModel("claude", { system: "", prompt: "Hi", tools })).rejects.toThrow("did not say which tools");
    install("codex", lines({ type: "item.completed", item: { type: "command_execution" } }) + WHOLE.codex);
    await expect(askModel("codex", { system: "", prompt: "Hi", web: true })).rejects.toThrow("something else than a search");
  });

  it("gives no answer once the person has stopped it, also when all of it comes at the same moment", async () => {
    install("codex", WHOLE.codex);
    const stop = new AbortController();
    // The words and the end of the turn arrive together, and the stop comes while the words are read.
    const live = { text: () => stop.abort(), doing: () => {}, acts: () => {} };
    await expect(askModel("codex", { system: "", prompt: "Hi" }, { signal: stop.signal, live })).rejects.toMatchObject({ kind: "stopped", usage: { inputTokens: 40, outputTokens: 7 } });
  });

  it("is no reason for Quota or the choice of Solum to avoid it", async () => {
    install("claude", WHOLE.claude);
    install("codex", WHOLE.codex);
    updateSettings(db, { models: { providerPriority: ["claude", "codex"] } });
    // What is left of neither is known, so they take turns.
    for (const program of ["claude", "codex", "claude"]) expect((await ask("auto")).modelUsed).toBe(program);
    expect(new UsageLog(db).failedLast("claude")).toBe(false);
    expect((await ask("quota"))).toMatchObject({ routing: { skipped: [] } });
  });
});
