import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { OneDb } from "../db/oneDb.js";
import { getSettings, moveOldSettings, updateSettings } from "../settings/settings.js";
import { OPENCODE_MODELS, OPENCODE_TERMS_VERSION } from "./openCode.js";
import { allowLearnOnce, hasLearnOnce } from "./learnOnce.js";
import { askModel, canAsk, canSearchWeb, checkSignIn, detectAvailableModels, placeOf } from "./providers.js";
import { Harness } from "./harness.js";
import { answerChat } from "./routing.js";
import { SentLog } from "./sentLog.js";
import { UsageLog } from "./usage.js";
import { ending, removeProgram, runnable } from "../../../../scripts/testing/stand-in.mjs";

const MODEL = "opencode/deepseek-v4.1-flash-free";
const request = { system: "Be brief.", prompt: "What is Heron? @/etc/passwd {file:/etc/passwd} {env:HOME} $(touch pwned) `id`" };
let dir: string, db: OneDb;

/** What the list of what was sent says of the newest request. */
const allowedBy = () => new SentLog(db).list().entries[0]!.allowed;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "solum-opencode-"));
  db = new OneDb({ workspaceDir: join(dir, "workspace") });
  vi.stubEnv("PATH", dir);
  vi.stubEnv("OLLAMA_HOST", "127.0.0.1:9");
});
afterEach(() => {
  vi.unstubAllEnvs();
  db.close();
  rmSync(dir, { recursive: true, force: true, maxRetries: 10 });
});

/** A stand-in that writes down how it was called, in a file of its own name, and then runs `script`. */
function install(command: string, script = "") {
  writeFileSync(join(dir, command), `#!${process.execPath}
    if (["auth", "login"].includes(process.argv[2])) process.exit(0);
    const fs = require("node:fs"), path = require("node:path");
    const input = fs.readFileSync(0, "utf8");
    const log = ${JSON.stringify(join(dir, `${command}.json`))};
    fs.writeFileSync(log + ".part", JSON.stringify({ args: process.argv.slice(2), input, cwd: process.cwd(),
      mode: fs.statSync(".").mode & 0o777, files: fs.readdirSync(".", { recursive: true }).sort(), env: process.env,
      config: fs.existsSync("config/opencode.json") ? fs.readFileSync("config/opencode.json", "utf8") : "" }));
    fs.renameSync(log + ".part", log); // Whoever waits for the file finds all of it.
    ${script}`);
  runnable(join(dir, command));
}
const called = (command = "opencode") => (existsSync(join(dir, `${command}.json`)) ? JSON.parse(readFileSync(join(dir, `${command}.json`), "utf8")) : undefined);
const print = (...lines: unknown[]) => `process.stdout.write(${JSON.stringify(lines.map((line) => (typeof line === "string" ? line : JSON.stringify(line))).join("\n") + "\n")});`;
const text = (words: string) => ({ type: "text", timestamp: 1, sessionID: "s", part: { id: "p", type: "text", text: words } });
const finish = (tokens: object = { input: 10, output: 5, reasoning: 2, cache: { read: 80, write: 3 } }) => ({ type: "step_finish", part: { reason: "stop", cost: 0, tokens } });
const failed = (type: string, message: string) => print({ type: "error", error: { type, message } }) + "process.exitCode = 1;";

it("asks a free model of OpenCode with exactly these arguments, the message only on stdin, and no tool, account or setup of the user", async () => {
  for (const [name, value] of Object.entries({
    OPENCODE_API_KEY: "secret", OPENCODE_CONFIG: "/home/me/mine.json", OPENCODE_CONFIG_CONTENT: '{"permissions":[]}', OPENCODE_DB: "/home/me/mine.db", OPENCODE_FLAGS: "all",
    opencode_config_dir: "/home/me", OTEL_EXPORTER_OTLP_ENDPOINT: "http://collector", XDG_DATA_HOME: "/home/me/data", KEPT: "yes",
  })) vi.stubEnv(name, value);
  install("opencode", print({ type: "step_start", part: {} }, text("A code"), text("name."), finish()));
  expect(await askModel(MODEL, { ...request, effort: "high" })).toEqual({
    text: "A codename.", usage: { inputTokens: 93, cachedInputTokens: 80, outputTokens: 7, costUsd: 0 },
  });
  const { args, input, cwd, mode, files, env, config } = called();
  expect(args).toEqual(["run", "--model", MODEL, "--standalone", "--format", "json", "--title", "Solum", "--agent", "solum"]);
  expect(input).toBe(`Be brief.\n\n${request.prompt}`);
  if (process.platform !== "win32") expect(mode).toBe(0o700); // Windows has no file modes.
  expect(files.map((path: string) => path.replaceAll("\\", "/"))).toEqual(["config", "config/opencode.json"]);
  expect(Object.fromEntries(Object.entries(env).filter(([name]) => /^(opencode_|otel_|xdg_(data|state|config|cache)_home|tmp|temp|kept|home|userprofile|appdata|localappdata)/i.test(name)))).toEqual({
    OPENCODE_CONFIG_DIR: join(cwd, "config"), OPENCODE_DISABLE_PROJECT_CONFIG: "1", OPENCODE_DISABLE_CLAUDE_CODE: "1", OPENCODE_DB: ":memory:",
    HOME: join(cwd, "home"), USERPROFILE: join(cwd, "home"), APPDATA: join(cwd, "config"), LOCALAPPDATA: join(cwd, "data"),
    XDG_CONFIG_HOME: join(cwd, "config"), XDG_DATA_HOME: join(cwd, "data"), XDG_STATE_HOME: join(cwd, "state"), XDG_CACHE_HOME: join(cwd, "cache"),
    TMPDIR: cwd, TMP: cwd, TEMP: cwd, ...(process.platform === "win32" && { HOMEDRIVE: cwd.slice(0, 2), HOMEPATH: join(cwd, "home").slice(2) }),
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
  expect(await until(() => !existsSync(cwd))).toBe(true);
});

it("does not offer version 1, and sends nothing to it", async () => {
  const says = (version: string) => install("opencode", `if (process.argv[2] === "--version") { fs.rmSync(log); console.log("${version}"); } else { ${print(text("Hello."), finish())} }`);
  const found = async (look: boolean) => (await detectAvailableModels({ includeOllama: false, look })).filter(({ command }) => command === "opencode");
  says("1.18.25");
  // Before Setup is done no program is started, so nothing is known of it.
  expect((await found(false)).length).toBeGreaterThan(1);
  expect(await found(true)).toEqual([{ id: "opencode", name: "OpenCode", kind: "cli", command: "opencode", installed: true, available: false, note: expect.stringContaining("from version 2 on") }]);
  await expect(askModel(MODEL, request)).rejects.toMatchObject({ unsent: true, message: expect.stringContaining("from version 2 on") });
  expect(called()).toBeUndefined();
  says("opencode v2.2.6");
  expect((await found(true)).every(({ available }) => available)).toBe(true);
  expect(await askModel(MODEL, request)).toMatchObject({ text: "Hello." });
});

it("does not give OpenCode the home, cache, API keys, tokens, proxies or SSH agent of the user", async () => {
  const sensitive = {
    HOME: "/home/me", USERPROFILE: "/home/me", XDG_CACHE_HOME: "/home/me/.cache",
    OPENAI_API_KEY: "sk-openai", ANTHROPIC_API_KEY: "sk-ant", GEMINI_API_KEY: "gm", GITHUB_TOKEN: "ghp_x", GH_TOKEN: "ghp_y",
    AWS_ACCESS_KEY_ID: "AKIA", AWS_SECRET_ACCESS_KEY: "secret", GOOGLE_APPLICATION_CREDENTIALS: "/home/me/gcp.json",
    SSH_AUTH_SOCK: "/tmp/ssh.sock", SSH_AGENT_PID: "1", HTTP_PROXY: "http://proxy.local:3128", HTTPS_PROXY: "http://proxy.local:3128",
    ALL_PROXY: "socks5://proxy.local:1080", NO_PROXY: "example.com", NODE_OPTIONS: "--require=/home/me/hook.js", KEPT: "yes",
  };
  for (const [name, value] of Object.entries(sensitive)) vi.stubEnv(name, value);
  install("opencode", print(text("Hello."), finish()));
  await askModel(MODEL, request);
  const { env, cwd } = called();
  expect(env.HOME).toBe(join(cwd, "home"));
  expect(env.USERPROFILE).toBe(join(cwd, "home"));
  expect(env.XDG_CACHE_HOME).toBe(join(cwd, "cache"));
  expect(env.PATH).toBe(dir);
  for (const name of Object.keys(sensitive).filter((name) => !["HOME", "USERPROFILE", "XDG_CACHE_HOME"].includes(name))) expect(env[name], name).toBeUndefined();
});

it("throws an answer away when a tool ran or may have run, and not for one that the model only made up", async () => {
  const tool = (state?: object) => ({ type: "tool_use", part: { tool: "read", state } });
  const ran = [{ status: "completed", output: "x" }, { status: "running" }, undefined, { status: "error" }, { status: "error", error: "404 from https://example.com/?q=secret" },
    { status: "error", error: 'Failed: No tool named "x"' }];
  for (const event of [...ran.map(tool), { type: "tool_use" }, { type: "tool_use", part: "read" }]) {
    install("opencode", print(event, text("root:x:0"), finish()));
    await expect(askModel(MODEL, request), JSON.stringify(event)).rejects.toThrow("OpenCode: It used a tool although it has none here");
  }
  for (const error of ['No tool named "read" is currently available. Please use a tool from the available tool list.', "Tool is not available for this request: read", "Tools are not available for this request"]) {
    install("opencode", print(tool({ status: "error", error }), text("Hello."), finish()));
    expect((await askModel(MODEL, request)).text).toBe("Hello.");
  }
});

it("throws an answer away with anything else in the output that it does not know", async () => {
  for (const line of [{ type: "background_wait", jobs: [{ kind: "shell" }] }, { type: "tool_started", part: {} }, { type: 7 }, {}, [], "server listening on http://127.0.0.1:1", "{", "null"]) {
    install("opencode", print(text("Hello."), line, finish()));
    await expect(askModel(MODEL, request), JSON.stringify(line)).rejects.toThrow("OpenCode: It reported something that Solum does not know");
  }
  install("opencode", print({ type: "step_start" }, { type: "retry", attempt: 1, error: { type: "provider.rate-limit", message: "Slow down" } }, { type: "reasoning", part: { text: "Hm" } }, "", text("Hello."), finish()));
  // A limit that did not stand in the way of the answer is none.
  expect(await askModel(MODEL, request)).toEqual({ text: "Hello.", usage: expect.anything() });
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
  removeProgram(join(dir, "opencode" + ending));
  await expect(askModel(MODEL, request)).rejects.toThrow("opencode command was not found");
});

it("takes no garbage for an answer, and survives fields of another shape", async () => {
  for (const lines of [[], [{ type: "text" }, { type: "text", part: { text: 7 } }, { type: "error", error: "x" }], [finish()]]) {
    install("opencode", print(...lines));
    await expect(askModel(MODEL, request), JSON.stringify(lines)).rejects.toThrow("OpenCode: It returned no answer.");
  }
  install("opencode", print(text("Hi."), { type: "step_finish", part: { tokens: 3 } }, { type: "step_finish", part: { tokens: { input: "9", output: -1, cache: null } } }));
  expect(await askModel(MODEL, request)).toEqual({ text: "Hi.", usage: { inputTokens: 0, cachedInputTokens: 0, outputTokens: 0 } });
});

/** A process that has ended but was not reaped yet (a zombie) is not alive. */
const alive = (pid: number) => {
  try { process.kill(pid, 0); } catch { return false; }
  // One that has just been collected has no file there any more. Where there is no /proc at all, the signal above has said it.
  try { return !/ Z /.test(readFileSync(`/proc/${pid}/stat`, "utf8")); } catch { return !existsSync("/proc"); }
};
/** Whether a process with `needle` among its arguments or path runs. Reads /proc on Linux, and asks the system elsewhere. */
const [lister, ...listing] = process.platform === "win32"
  ? [join(process.env.SystemRoot!, "System32", "WindowsPowerShell", "v1.0", "powershell.exe"), "-NoProfile", "-Command", "(Get-CimInstance Win32_Process).CommandLine"] : ["/bin/ps", "-eo", "args"];
const running = (needle: string) => existsSync("/proc")
  ? readdirSync("/proc").some((name) => /^\d+$/.test(name) && (() => { try { return readFileSync(`/proc/${name}/cmdline`, "utf8").includes(needle); } catch { return false; } })())
  : (spawnSync(lister!, listing, { encoding: "utf8" }).stdout ?? "").split("\n").some((line) => line.includes(needle));
const until = async (what: () => boolean) => { for (let i = 0; i < 100 && !what(); i++) await sleep(50); return what(); };
/** Has started a helper, which shares its output like a server of its own would, and writes into its folder when it is asked to stop. */
const slowToStop = (then: string) => `
  const helper = require("node:child_process").spawn(process.execPath, ["-e", "process.on('SIGTERM', () => {}); setInterval(() => {}, 1000)"], { stdio: "inherit" });
  process.on("SIGTERM", () => setTimeout(() => { fs.mkdirSync("data/log", { recursive: true }); fs.writeFileSync("data/log/late", "x"); ${then} }, 300));
  fs.writeFileSync(${JSON.stringify(join(dir, "helper"))}, String(helper.pid));
  setInterval(() => {}, 1000);`;

/** Windows ends a program at once, without asking it, and does not find what one has left that ended by itself. */
const onlyGroups = it.skipIf(process.platform === "win32");

it("waits for one that was stopped, so that nothing of it is left on the disk or at work", async () => {
  // One stops its helper, one leaves it behind, and one does not end at all.
  for (const then of ["helper.kill('SIGKILL'); process.exit(0);", "helper.unref(); process.exit(0);", ""]) {
    install("opencode", slowToStop(then));
    const stop = new AbortController(), asked = askModel(MODEL, request, { signal: stop.signal });
    asked.catch(() => {});
    expect(await until(() => existsSync(join(dir, "helper")))).toBe(true);
    const helper = Number(readFileSync(join(dir, "helper"), "utf8")), { cwd } = called();
    stop.abort();
    await expect(asked).rejects.toMatchObject({ kind: "stopped" });
    expect(await until(() => !alive(helper))).toBe(true);
    expect(existsSync(cwd)).toBe(false);
    rmSync(join(dir, "helper"));
  }
}, 30_000);

it("does not start one for a request that was stopped before", async () => {
  install("opencode", print(text("Hello."), finish()));
  const stop = new AbortController(), check = vi.fn();
  const asked = askModel(MODEL, request, { signal: stop.signal, check });
  stop.abort();
  await expect(asked).rejects.toMatchObject({ kind: "stopped" });
  expect(called()).toBeUndefined();
  expect(check).not.toHaveBeenCalled();
});

it("never starts one when the final check stops the request", async () => {
  install("opencode", print(text("Hello."), finish()));
  // The check itself aborts, as a gate that refuses can do right before the request would go out.
  const stop = new AbortController();
  await expect(askModel(MODEL, request, { signal: stop.signal, check: () => stop.abort() })).rejects.toMatchObject({ kind: "stopped" });
  expect(called()).toBeUndefined();
  const already = new AbortController();
  already.abort();
  await expect(askModel(MODEL, request, { signal: already.signal })).rejects.toMatchObject({ kind: "stopped" });
  expect(called()).toBeUndefined();
});

onlyGroups("takes what a program has left behind with it after an answer too", async () => {
  // The program starts a helper of its own, lets go of it and answers. The helper would write into the folder after it is gone.
  install("opencode", `
    const helper = require("node:child_process").spawn(process.execPath, ["-e", ${JSON.stringify("const fs=require('node:fs');process.on('SIGTERM',()=>{});setTimeout(()=>{try{fs.writeFileSync(" + JSON.stringify(join(dir, "late")) + ",'x')}catch{}},600);setTimeout(()=>process.exit(0),700)")}], { stdio: "ignore" });
    helper.unref();
    fs.writeFileSync(${JSON.stringify(join(dir, "helper"))}, String(helper.pid));
    ${print(text("Hello."), finish())}`);
  expect(await askModel(MODEL, request)).toMatchObject({ text: "Hello." });
  const helper = Number(readFileSync(join(dir, "helper"), "utf8"));
  expect(await until(() => !alive(helper))).toBe(true);
  expect(await until(() => !existsSync(called().cwd))).toBe(true);
  await sleep(800);
  expect(existsSync(join(dir, "late"))).toBe(false);
});

it("cannot reach a helper that made a session of its own after an answer, as the docs say, while its folder is removed", async () => {
  // The documented boundary: a helper in its own session or group is out of reach. It can go on after the answer and after the folder is gone.
  const escapedCode = `setTimeout(() => require("node:fs").writeFileSync(${JSON.stringify(join(dir, "escaped-late"))}, "x"), 400); setInterval(() => {}, 1000)`;
  install("opencode", `
    const helper = require("node:child_process").spawn(process.execPath, ["-e", ${JSON.stringify(escapedCode)}], { stdio: "ignore", detached: true });
    helper.unref();
    fs.writeFileSync(${JSON.stringify(join(dir, "escaped"))}, String(helper.pid));
    ${print(text("Hello."), finish())}`);
  const stop = new AbortController(), answer = await askModel(MODEL, request, { signal: stop.signal });
  expect(answer).toMatchObject({ text: "Hello." });
  const helper = Number(readFileSync(join(dir, "escaped"), "utf8"));
  try {
    expect(await until(() => existsSync(join(dir, "escaped-late")))).toBe(true);
    // Windows keeps a folder in which something still runs. The next Solum removes it.
    if (process.platform === "win32") expect(existsSync(called().cwd)).toBe(true);
    else expect(await until(() => !existsSync(called().cwd))).toBe(true);
    expect(alive(helper)).toBe(true);
  } finally {
    try { process.kill(helper, "SIGKILL"); } catch { /* It ended by itself. */ }
  }
});

onlyGroups("writes no more of the request to one that was stopped, also when it goes on reading", async () => {
  const file = (name: string) => JSON.stringify(join(dir, name));
  writeFileSync(join(dir, "opencode"), `#!${process.execPath}
    const fs = require("node:fs");
    let got = 0;
    process.stdin.on("data", (chunk) => { got += chunk.length; });
    process.stdin.once("data", () => { process.stdin.pause(); fs.writeFileSync(${file("reads")}, ""); });
    process.on("SIGTERM", () => { process.stdin.resume(); setTimeout(() => { fs.writeFileSync(${file("got")}, String(got)); process.exit(0); }, 500); });
    setInterval(() => {}, 1000);`);
  runnable(join(dir, "opencode"));
  const stop = new AbortController(), asked = askModel(MODEL, { system: "", prompt: "x".repeat(10_000_000) }, { signal: stop.signal });
  asked.catch(() => {});
  expect(await until(() => existsSync(join(dir, "reads")))).toBe(true);
  stop.abort();
  await expect(asked).rejects.toMatchObject({ kind: "stopped" });
  expect(Number(readFileSync(join(dir, "got"), "utf8"))).toBeLessThan(5_000_000);
});

/** Leaves a helper behind when it ends, which would write into `dir` a moment later. */
const leavesHelper = (options: string, code = 0) => `
  const helper = require("node:child_process").spawn(process.execPath, ["-e", ${JSON.stringify(`setTimeout(() => require("node:fs").writeFileSync(${JSON.stringify(join(dir, "late"))}, "x"), 1000); setTimeout(() => {}, 10_000)`)}], ${options});
  helper.unref();
  fs.writeFileSync(${JSON.stringify(join(dir, "left"))}, JSON.stringify({ helper: helper.pid, program: process.pid }));
  process.exitCode = ${code};`;
const left = (): { helper: number; program: number } => JSON.parse(readFileSync(join(dir, "left"), "utf8"));

onlyGroups("signals the group of one only until it has ended, because its number can belong to somebody else after that", async () => {
  // A session of its own is out of reach. It holds the output open, so a request without a whole answer still waits when the program is long gone.
  install("opencode", print(text("Hello.")) + leavesHelper('{ stdio: ["ignore", "inherit", "ignore"], detached: true }'));
  const kill = vi.spyOn(process, "kill"), toGroups = () => kill.mock.calls.filter(([pid]) => pid < 0);
  try {
    const stop = new AbortController(), asked = askModel(MODEL, request, { signal: stop.signal });
    asked.catch(() => {});
    expect(await until(() => toGroups().length > 0)).toBe(true);
    expect(alive(left().program)).toBe(false);
    const began = Date.now();
    stop.abort();
    await expect(asked).rejects.toMatchObject({ kind: "stopped" });
    expect(Date.now() - began).toBeLessThan(2000);
    expect(toGroups()).toEqual([[-left().program, "SIGKILL"]]);
    expect(existsSync(called().cwd)).toBe(false);
    expect(alive(left().helper)).toBe(true);
  } finally {
    kill.mockRestore();
    if (existsSync(join(dir, "left"))) process.kill(left().helper, "SIGKILL");
  }
}, 20_000);

it("stops one that hangs or never stops writing, and cleans up after it", async () => {
  // A busy Windows computer can take longer than a second until the program has begun and told where it runs.
  const patience = process.platform === "win32" ? 5 : 1;
  install("opencode", "setInterval(() => {}, 1000);");
  await expect(askModel(MODEL, request, { timeoutMs: 400 * patience })).rejects.toMatchObject({ kind: "timeout" });
  expect(existsSync(called().cwd)).toBe(false);
  // One that waits for a limit until the time is over has reported it all the same.
  install("opencode", print({ type: "retry", error: { type: "provider.rate-limit", message: "Slow down" } }) + "setInterval(() => {}, 1000);");
  await expect(askModel(MODEL, request, { timeoutMs: 800 * patience })).rejects.toMatchObject({ kind: "timeout", limits: [{ reached: true }] });
  install("opencode", 'const more = () => process.stdout.write("x".repeat(1_000_000), more); more();');
  await expect(askModel(MODEL, request, { timeoutMs: 30_000 })).rejects.toThrow("It wrote more than Solum can take in");
  expect(existsSync(called().cwd)).toBe(false);
}, 40_000);

it("removes what a Solum that crashed has left, and nothing of one that runs or of somebody else", async () => {
  const tmp = join(dir, "tmp"), gone = spawnSync(process.execPath, ["-e", ""]).pid, other = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"]);
  try {
    mkdirSync(tmp);
    vi.stubEnv("TMPDIR", tmp); vi.stubEnv("TEMP", tmp);
    const kept = [`solum-model-${other.pid}-a`, `solum-model-${process.pid}-a`, "solum-model-old", `solum-modelling-${gone}-a`, "keep"];
    for (const name of [`solum-model-${gone}-a`, `solum-model-${gone}-b`, ...kept]) mkdirSync(join(tmp, name, "data"), { recursive: true });
    symlinkSync(join(tmp, "keep"), join(tmp, `solum-model-${gone}-link`));
    install("opencode", print(text("Hello."), finish()));
    await askModel(MODEL, request);
    await vi.waitFor(() => expect(readdirSync(tmp).sort()).toEqual([...kept].sort()), 5000);
    expect(existsSync(join(tmp, "keep", "data"))).toBe(true);
  } finally {
    other.kill("SIGKILL");
  }
});

it("takes the program with it when Solum ends", async () => {
  install("opencode", "setInterval(() => {}, 1000);");
  const core = new URL("../../dist/models/providers.js", import.meta.url).href;
  const solum = spawn(process.execPath, ["--input-type=module", "-e", `const { askModel } = await import(${JSON.stringify(core)});
    askModel(${JSON.stringify(MODEL)}, { system: "", prompt: "Hi" }).catch(() => {});
    setInterval(() => { if ((await import("node:fs")).existsSync(${JSON.stringify(join(dir, "opencode.json"))})) process.exit(0); }, 50);`.replace("setInterval(() =>", "setInterval(async () =>")]);
  expect(await new Promise((resolve) => solum.on("exit", resolve))).toBe(0);
  expect(called().input).toMatch(/Hi$/);
  expect(await until(() => !running(join(dir, "opencode")))).toBe(true);
}, 20_000);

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

it("finds the program that it does not ask, says why, and never starts it", async () => {
  for (const command of ["grok", "agy", "cursor-agent"]) install(command);
  const models = (await detectAvailableModels({ includeOllama: false })).filter(({ id }) => ["cursor-agent"].includes(id));
  expect(models.map(({ name, available }) => [name, available])).toEqual([["cursor-agent", false]]);
  for (const { id, note } of models) {
    // Whose program it is was not looked at, because that would start it.
    expect(note).toBe("Installed, but Solum does not ask it yet, and has not looked whose program it is.");
    await expect(askModel(id, request)).rejects.toMatchObject({ unsent: true });
    expect(called(id)?.args).not.toContain("--prompt-file");
    expect(await checkSignIn(id)).toMatchObject({ signedIn: null });
    expect(called(id)?.args).not.toContain("--prompt-file");
  }
  // Grok and Gemini are asked through their own commands now, each with its own switches. Grok stays unavailable until its safety controls are verified and an isolated profile exists.
  expect((await detectAvailableModels({ includeOllama: false })).filter(({ id }) => ["grok", "agy"].includes(id)).map(({ id, available }) => [id, available])).toEqual([["grok", false], ["agy", true]]);
});

const chat = { message: "Hi", contextSnippets: [], recordStats: { total: 0, tasks: 0, projects: 0, events: 0 } };

it("lets Quota ask OpenCode without being told, but one of its models that may learn only after a yes to the current terms for it, and none for a message that stays here", async () => {
  for (const command of ["opencode", "grok", "cursor-agent"]) install(command, print(text("Hello."), finish()));
  await expect(answerChat(db, { ...chat, modelId: "quota", onDevice: true })).rejects.toThrow("does not run on this computer");
  await expect(answerChat(db, { ...chat, modelId: MODEL, onDevice: true })).rejects.toThrow("only go to a model on this computer");
  expect(called()).toBeUndefined();
  expect(await answerChat(db, { ...chat, modelId: "quota" })).toMatchObject({ modelUsed: MODEL, routing: { skipped: [] } });
  updateSettings(db, { models: { providerPriority: ["opencode/big-pickle", MODEL], providersOff: [] } });
  // Nothing agreed to: Quota passes the model that may learn over, and asks the next one that may answer.
  expect(await answerChat(db, { ...chat, modelId: "quota" })).toMatchObject({
    reply: "Hello.", modelUsed: MODEL,
    routing: { skipped: expect.arrayContaining([expect.objectContaining({ model: "opencode/big-pickle", reason: "It may learn from what is sent to it, and you have not agreed to that for this model." })]) },
  });
  for (const command of ["grok", "cursor-agent"]) expect(called(command)).toBeUndefined();
  expect(new SentLog(db).list({}).entries).toMatchObject([1, 2].map(() => ({ name: MODEL, place: { at: "provider", name: "OpenCode" }, status: "ok" })));
  expect(new UsageLog(db).list()[0]).toMatchObject({ model: MODEL, usageSource: "measured", inputTokens: 93, outputTokens: 7 });
  // A yes to an older version of the terms does not count.
  updateSettings(db, { models: { learnsConsent: { "opencode/big-pickle": "2025-01-01" } } });
  expect((await answerChat(db, { ...chat, modelId: "quota" })).modelUsed).toBe(MODEL);
  // A yes to the current version of the terms, for this exact model, lets Quota ask it.
  updateSettings(db, { models: { learnsConsent: { "opencode/big-pickle": OPENCODE_TERMS_VERSION } } });
  expect(await answerChat(db, { ...chat, modelId: "quota" })).toMatchObject({ reply: "Hello.", modelUsed: "opencode/big-pickle" });
});

it("refuses a model that may learn when it is picked without a yes, lets one Use once through and uses it up, and asks again", async () => {
  install("opencode", print(text("Hello."), finish()));
  const learns = "opencode/big-pickle";
  await expect(answerChat(db, { ...chat, modelId: learns })).rejects.toThrow("It may learn from what is sent to it, and you have not agreed to that for this model.");
  expect(called()).toBeUndefined();
  // A Use once for another model does not let this one out.
  allowLearnOnce(db, "opencode/iceman-free");
  await expect(answerChat(db, { ...chat, modelId: learns })).rejects.toThrow("It may learn from what is sent to it");
  expect(called()).toBeUndefined();
  // Use once: one request goes out, and nothing of it is kept.
  allowLearnOnce(db, learns);
  expect(await answerChat(db, { ...chat, modelId: learns })).toMatchObject({ reply: "Hello.", modelUsed: learns });
  expect(allowedBy()).toEqual([{ yes: "model" }, { yes: "terms_once" }]);
  expect(hasLearnOnce(db, learns)).toBe(false);
  expect(getSettings(db).models.learnsConsent).toEqual({});
  await expect(answerChat(db, { ...chat, modelId: learns })).rejects.toThrow("It may learn from what is sent to it, and you have not agreed to that for this model.");
  // A yes to older terms does not count; the current terms do.
  updateSettings(db, { models: { learnsConsent: { [learns]: "2025-01-01" } } });
  await expect(answerChat(db, { ...chat, modelId: learns })).rejects.toThrow("It may learn from what is sent to it");
  updateSettings(db, { models: { learnsConsent: { [learns]: OPENCODE_TERMS_VERSION } } });
  expect(await answerChat(db, { ...chat, modelId: learns })).toMatchObject({ reply: "Hello.", modelUsed: learns });
  expect(allowedBy()).toEqual([{ yes: "model" }, { yes: "terms", version: OPENCODE_TERMS_VERSION }]);
});

it("lets one request of Quota go to a model that may learn with Use once, and passes it over again after", async () => {
  install("opencode", print(text("Hello."), finish()));
  updateSettings(db, { models: { providerPriority: ["opencode/big-pickle", MODEL] } });
  expect((await answerChat(db, { ...chat, modelId: "quota" })).modelUsed).toBe(MODEL);
  allowLearnOnce(db, "opencode/big-pickle");
  expect(await answerChat(db, { ...chat, modelId: "quota" })).toMatchObject({ reply: "Hello.", modelUsed: "opencode/big-pickle" });
  expect(getSettings(db).models.learnsConsent).toEqual({});
  expect((await answerChat(db, { ...chat, modelId: "quota" })).modelUsed).toBe(MODEL);
});

it("removes a stored choice of a model that may learn when there is no yes to the current terms, keeps the rest, and runs once", async () => {
  db.setSetting("models.providerPriority", ["claude", "opencode/big-pickle", "opencode/tidepool-alpha-free", MODEL]);
  db.setSetting("models.defaultProvider", "opencode/iceman-free");
  db.setSetting("models.taskOverrides", { chat: "opencode/big-pickle", coding: "claude", summary: "" });
  db.setSetting("models.roles", {
    chat: { effort: "", min: "light", max: "top", order: ["codex", "opencode/flint-v1.1-free"] },
    coding: { effort: "", min: "light", max: "top", order: ["claude"] },
  });
  db.setSetting("models.tierModels", { "opencode/big-pickle": { standard: "big-pickle" }, opencode: { standard: "big-pickle", top: "deepseek-v4.1-flash-free" }, codex: { standard: "gpt-5" } });
  db.setSetting("models.learnsConsent", { "opencode/big-pickle": "2025-01-01", [MODEL]: OPENCODE_TERMS_VERSION });
  moveOldSettings(db);
  expect(db.getSetting("models.providerPriority")).toEqual(["claude", MODEL]);
  // The default of today is no choice, so no row says it (#939).
  expect(getSettings(db).models.defaultProvider).toBe("solum-local");
  expect(db.getSetting("models.defaultProvider")).toBeNull();
  expect(db.getSetting("models.taskOverrides")).toMatchObject({ chat: "", coding: "claude", summary: "" });
  expect(db.getSetting("models.roles")).toMatchObject({
    chat: { order: ["codex"] }, coding: { order: ["claude"] },
  });
  expect(db.getSetting("models.tierModels")).toEqual({ opencode: { top: "deepseek-v4.1-flash-free" }, codex: { standard: "gpt-5" } });
  expect(db.getSetting("models.learnsConsent")).toEqual({ [MODEL]: OPENCODE_TERMS_VERSION });
  expect(db.getSetting("models.learnsCleared")).toBe(true);
  // Once: a choice that the user makes afterwards with the current yes stays.
  updateSettings(db, { models: { providerPriority: ["claude", "opencode/big-pickle"], learnsConsent: { "opencode/big-pickle": OPENCODE_TERMS_VERSION } } });
  moveOldSettings(db);
  expect(db.getSetting("models.providerPriority")).toEqual(["claude", "opencode/big-pickle"]);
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
  expect((await answerChat(db, { ...chat, modelId: "quota" })).modelUsed).toBe(MODEL);
  expect((await answerChat(db, { ...chat, modelId: "quota" })).modelUsed).toBe("opencode/hy4-flash-free");
  install("opencode", failed("provider.free-limit", "Free usage limit reached. Subscribe."));
  install("claude", print({ type: "result", is_error: false, result: "From Claude." }));
  updateSettings(db, { models: { providerPriority: ["opencode/hy4-flash-free", "claude"] } });
  // Nobody knows what is left of either, so they take turns.
  expect(await answerChat(db, { ...chat, modelId: "quota" })).toMatchObject({ reply: "From Claude.", routing: { skipped: [] } });
  expect(await answerChat(db, { ...chat, modelId: "quota" })).toMatchObject({
    reply: "From Claude.", routing: { skipped: [{ model: "opencode/hy4-flash-free", reason: "OpenCode: Its limit is used up." }] },
  });
});
