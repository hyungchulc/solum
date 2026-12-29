import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { OneDb } from "../db/oneDb.js";
import { getSettings, updateSettings } from "../settings/settings.js";
import { OPENCODE_MODELS } from "./openCode.js";
import { askModel, canAsk, canSearchWeb, checkSignIn, detectAvailableModels, placeOf } from "./providers.js";
import { Harness } from "./harness.js";
import { answerChat } from "./routing.js";
import { SentLog } from "./sentLog.js";
import { UsageLog } from "./usage.js";

const MODEL = "opencode/deepseek-v4.1-flash-free";
const request = { system: "Be brief.", prompt: "What is Heron? @/etc/passwd {file:/etc/passwd} {env:HOME} $(touch pwned) `id`" };
let dir: string, db: OneDb;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "solum-opencode-"));
  db = new OneDb({ workspaceDir: join(dir, "workspace") });
  vi.stubEnv("PATH", dir);
  vi.stubEnv("OLLAMA_HOST", "127.0.0.1:9");
});
afterEach(() => {
  vi.unstubAllEnvs();
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

/** A stand-in that writes down how it was called, in a file of its own name, and then runs `script`. */
function install(command: string, script = "") {
  writeFileSync(join(dir, command), `#!${process.execPath}
    const fs = require("node:fs"), path = require("node:path");
    const input = fs.readFileSync(0, "utf8");
    fs.writeFileSync(${JSON.stringify(join(dir, `${command}.json`))}, JSON.stringify({ args: process.argv.slice(2), input, cwd: process.cwd(),
      mode: fs.statSync(".").mode & 0o777, files: fs.readdirSync(".", { recursive: true }).sort(), env: process.env,
      config: fs.existsSync("config/opencode.json") ? fs.readFileSync("config/opencode.json", "utf8") : "" }));
    ${script}`);
  chmodSync(join(dir, command), 0o755);
}
const called = (command = "opencode") => (existsSync(join(dir, `${command}.json`)) ? JSON.parse(readFileSync(join(dir, `${command}.json`), "utf8")) : undefined);
const print = (...lines: unknown[]) => `process.stdout.write(${JSON.stringify(lines.map((line) => (typeof line === "string" ? line : JSON.stringify(line))).join("\n") + "\n")});`;
const text = (words: string) => ({ type: "text", timestamp: 1, sessionID: "s", part: { id: "p", type: "text", text: words } });
const finish = (tokens: object = { input: 10, output: 5, reasoning: 2, cache: { read: 80, write: 3 } }) => ({ type: "step_finish", part: { reason: "stop", cost: 0, tokens } });
const failed = (type: string, message: string) => print({ type: "error", error: { type, message } }) + "process.exitCode = 1;";

it("asks a free model of OpenCode with exactly these arguments, the message only on stdin, and no tool, account or setup of the user", async () => {
  for (const [name, value] of Object.entries({
    OPENCODE_API_KEY: "secret", OPENCODE_CONFIG: "/home/me/mine.json", OPENCODE_CONFIG_CONTENT: '{"permissions":[]}', OPENCODE_DB: "/home/me/mine.db", OPENCODE_FLAGS: "all",
    opencode_config_dir: "/home/me", XDG_DATA_HOME: "/home/me/data", KEPT: "yes",
  })) vi.stubEnv(name, value);
  install("opencode", print({ type: "step_start", part: {} }, text("A code"), text("name."), finish()));
  expect(await askModel(MODEL, { ...request, effort: "high" })).toEqual({
    text: "A codename.", usage: { inputTokens: 93, cachedInputTokens: 80, outputTokens: 7, costUsd: 0 },
  });
  const { args, input, cwd, mode, files, env, config } = called();
  expect(args).toEqual(["run", "--model", MODEL, "--standalone", "--format", "json", "--title", "Solum", "--agent", "solum"]);
  expect(input).toBe(`Be brief.\n\n${request.prompt}`);
  expect([mode, files]).toEqual([0o700, ["config", "config/opencode.json"]]);
  expect(Object.fromEntries(Object.entries(env).filter(([name]) => /^(opencode_|xdg_(data|state|config)_home|kept)/i.test(name)))).toEqual({
    KEPT: "yes", OPENCODE_CONFIG_DIR: join(cwd, "config"), OPENCODE_DISABLE_PROJECT_CONFIG: "1", OPENCODE_DISABLE_CLAUDE_CODE: "1", OPENCODE_DB: ":memory:",
    XDG_CONFIG_HOME: join(cwd, "config"), XDG_DATA_HOME: join(cwd, "data"), XDG_STATE_HOME: join(cwd, "state"),
  });
  const deny = [{ action: "*", resource: "*", effect: "deny" }];
  expect(JSON.parse(config)).toEqual({
    update: "disable", share: "disabled", snapshots: false, compaction: { auto: false }, permissions: deny,
    policies: [
      { action: "provider.use", resource: "*", effect: "deny" }, { action: "provider.use", resource: "opencode", effect: "allow" },
      ...["tool.use", "mcp.use", "skill.use", "plugin.use", "websearch.use"].map((action) => ({ action, resource: "*", effect: "deny" })),
    ],
    default_agent: "solum",
    agents: { solum: { mode: "primary", system: expect.any(String), permissions: deny }, title: { disabled: true } },
  });
  // OpenCode would fill in what stands in braces there.
  expect(config).not.toMatch(/\{(file|env):|Heron|Be brief/);
  expect(existsSync(cwd)).toBe(false);
});

it("throws an answer away when a tool ran, and not for one that the model only made up", async () => {
  const tool = (status?: string) => ({ type: "tool_use", part: { tool: "read", state: status && { status } } });
  for (const status of ["completed", "running", undefined]) {
    install("opencode", print(tool(status), text("root:x:0"), finish()));
    await expect(askModel(MODEL, request), String(status)).rejects.toThrow("OpenCode: It used a tool although it has none here");
  }
  install("opencode", print(tool("error"), text("Hello."), finish()));
  expect((await askModel(MODEL, request)).text).toBe("Hello.");
});

it("says why there is no answer, and never with an offer to buy more", async () => {
  for (const type of ["provider.free-limit", "provider.go-active", "provider.quota", "provider.rate-limit"]) {
    install("opencode", failed(type, "Free usage limit reached. Connect a provider or subscribe to OpenCode Go to keep going, or switch models."));
    await expect(askModel(MODEL, request), type).rejects.toMatchObject({ kind: "limit", message: "OpenCode: Its limit is used up.", limits: [{ reached: true }] });
  }
  install("opencode", failed("provider.no-route", "Model unavailable: opencode/deepseek-v4.1-flash-free"));
  await expect(askModel(MODEL, request)).rejects.toMatchObject({ kind: "failed", message: "OpenCode: Model unavailable: opencode/deepseek-v4.1-flash-free" });
  install("opencode", 'console.error("Unknown argument: standalone"); process.exitCode = 1;');
  await expect(askModel(MODEL, request)).rejects.toThrow("OpenCode: Unknown argument: standalone");
  // An error after some words is one all the same.
  install("opencode", print(text("Half"), finish(), { type: "error", error: { type: "aborted", message: "Session interrupted" } }) + "process.exitCode = 1;");
  await expect(askModel(MODEL, request)).rejects.toThrow("Session interrupted");
  await rmSync(join(dir, "opencode"));
  await expect(askModel(MODEL, request)).rejects.toThrow("opencode command was not found");
});

it("takes no garbage for an answer, and survives fields of another shape", async () => {
  for (const lines of [["<html>nope</html>", "{", "null", "[]", "7", '"x"'], [{ type: "text" }, { type: "text", part: { text: 7 } }, { type: "error", error: "x" }], [finish()]]) {
    install("opencode", print(...lines));
    await expect(askModel(MODEL, request), JSON.stringify(lines)).rejects.toThrow("OpenCode: It returned no answer.");
  }
  install("opencode", print("{", text("Hi."), { type: "step_finish", part: { tokens: 3 } }, { type: "step_finish", part: { tokens: { input: "9", output: -1, cache: null } } }));
  expect(await askModel(MODEL, request)).toEqual({ text: "Hi.", usage: { inputTokens: 0, cachedInputTokens: 0, outputTokens: 0 } });
});

it("stops one that hangs or never stops writing, and cleans up after it", async () => {
  install("opencode", "setInterval(() => {}, 1000);");
  await expect(askModel(MODEL, request, { timeoutMs: 400 })).rejects.toMatchObject({ kind: "timeout" });
  expect(existsSync(called().cwd)).toBe(false);
  install("opencode", 'const more = () => process.stdout.write("x".repeat(1_000_000), more); more();');
  await expect(askModel(MODEL, request, { timeoutMs: 30_000 })).rejects.toThrow("It wrote more than Solum can take in");
  expect(existsSync(called().cwd)).toBe(false);
}, 40_000);

it("offers each model whose terms are known, says which may learn, and starts nothing for that", async () => {
  const mine = async () => (await detectAvailableModels({ includeOllama: false })).filter(({ command }) => command === "opencode");
  expect(await mine()).toEqual([expect.objectContaining({ id: "opencode", available: false, note: "Command unavailable on PATH." })]);
  install("opencode");
  const models = await mine();
  expect(models.map(({ id }) => id)).toEqual(Object.keys(OPENCODE_MODELS).map((model) => `opencode/${model}`));
  expect(models.every(({ kind, available, note, learns }) => kind === "cli" && available && note.includes("may be used to improve") === (learns === true))).toBe(true);
  expect(models.filter(({ learns }) => learns).map(({ model }) => model)).toEqual(["big-pickle", "tidepool-alpha-free", "iceman-free", "flint-v1.1-free"]);
  expect(called()).toBeUndefined();
  expect(await checkSignIn(MODEL)).toBeNull();
  expect(await placeOf(MODEL)).toEqual({ at: "provider", name: "OpenCode" });
  expect([canAsk(MODEL), canAsk("opencode"), canSearchWeb(MODEL)]).toEqual([true, true, false]);
  await expect(askModel(MODEL, { ...request, web: true })).rejects.toThrow("cannot search the web");
  for (const id of ["opencode", "opencode/", "opencode/nemotron-3.5-lightning-free", "opencode/gpt-6-sol", "opencode/constructor", "opencode/big-pickle#high", "opencode/../claude"]) {
    await expect(askModel(id, request), id).rejects.toThrow("cannot run");
  }
  expect(called()).toBeUndefined();
});

it("finds the programs that it does not ask, says why, and never starts them", async () => {
  for (const command of ["grok", "agy", "cursor-agent"]) install(command);
  const models = (await detectAvailableModels({ includeOllama: false })).filter(({ id }) => ["grok", "agy", "cursor-agent"].includes(id));
  expect(models.map(({ name, available }) => [name, available])).toEqual([["Grok", false], ["Antigravity", false], ["Cursor", false]]);
  expect(new Set(models.map(({ note }) => note)).size).toBe(3);
  for (const { id, note } of models) {
    expect(note).toMatch(/^Installed, but Solum does not ask it yet: /);
    await expect(askModel(id, request)).rejects.toThrow("cannot run");
    expect(await checkSignIn(id)).toBeNull();
    expect(called(id)).toBeUndefined();
  }
});

const chat = { message: "Hi", contextSnippets: [], recordStats: { total: 0, tasks: 0, projects: 0, events: 0 } };

it("lets Auto ask it only once the user has put it on the list, and never for a message that stays here", async () => {
  for (const command of ["opencode", "grok", "agy", "cursor-agent"]) install(command, print(text("Hello."), finish()));
  await expect(answerChat(db, { ...chat, modelId: "auto" })).rejects.toThrow("No model in your Auto list");
  expect(called()).toBeUndefined();
  updateSettings(db, { models: { providerPriority: [...getSettings(db).models.providerPriority, "opencode", "opencode/big-pickle", MODEL] } });
  await expect(answerChat(db, { ...chat, modelId: "auto", onDevice: true })).rejects.toThrow("does not run on this computer");
  await expect(answerChat(db, { ...chat, modelId: MODEL, onDevice: true })).rejects.toThrow("only go to a model on this computer");
  expect(called()).toBeUndefined();
  expect(await answerChat(db, { ...chat, modelId: "auto" })).toMatchObject({ reply: "Hello.", modelUsed: "opencode/big-pickle" });
  for (const command of ["grok", "agy", "cursor-agent"]) expect(called(command)).toBeUndefined();
  expect(new SentLog(db).list({})).toMatchObject({ entries: [{ name: "opencode/big-pickle", place: { at: "provider", name: "OpenCode" }, status: "ok" }] });
  expect(new UsageLog(db).list()[0]).toMatchObject({ model: "opencode/big-pickle", usageSource: "measured", inputTokens: 93, outputTokens: 7 });
});

it("follows the user's rules for all models of OpenCode, and those for one of them after that", async () => {
  const harness = new Harness(db);
  harness.save("opencode", "Be kind.");
  harness.save(MODEL, "Be exact.");
  expect(() => harness.save("opencode/unknown", "Hi")).toThrow("cannot run");
  install("opencode", print(text("Hello."), finish()));
  await answerChat(db, { ...chat, modelId: MODEL });
  expect(called().input).toMatch(/Be kind\.[^]*Be exact\.[^]*\n\nHi$/);
});

it("passes over a model that has reached the user's limit in tokens, and goes on after a limit of the program", async () => {
  install("opencode", print(text("Hello."), finish()));
  updateSettings(db, { models: { providerPriority: [MODEL, "opencode/hy4-flash-free"], tokenLimits: { [MODEL]: 50 } } });
  expect((await answerChat(db, { ...chat, modelId: "auto" })).modelUsed).toBe(MODEL);
  expect((await answerChat(db, { ...chat, modelId: "auto" })).modelUsed).toBe("opencode/hy4-flash-free");
  install("opencode", failed("provider.free-limit", "Free usage limit reached. Subscribe."));
  install("claude", print({ type: "result", is_error: false, result: "From Claude." }));
  updateSettings(db, { models: { providerPriority: ["opencode/hy4-flash-free", "claude"] } });
  expect(await answerChat(db, { ...chat, modelId: "auto" })).toMatchObject({
    reply: "From Claude.", routing: { skipped: [{ model: "opencode/hy4-flash-free", reason: "OpenCode: Its limit is used up." }] },
  });
});
