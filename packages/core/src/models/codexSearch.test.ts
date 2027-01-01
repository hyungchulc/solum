import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { runnable } from "../../../../scripts/testing/stand-in.mjs";
import { textOf } from "../texts.js";
import { accountHome, addAccount } from "./aiAccounts.js";
import { hasCodexSearchMode } from "./cliCapabilityProbe.js";
import { namedModelRows } from "./namedChoices.js";
import { askModel, nobodyGot } from "./providers.js";

const help = "Usage: codex exec [OPTIONS]\r\nOptions:\r\n      --web-search <MODE>\r\n          [possible values: disabled, cached, indexed, live]\r\n";
const warning = "Warning: -c/--config for web_search is deprecated. Use --web-search <MODE>.";
const login = "Error: Not logged in. Run codex login or set CODEX_API_KEY.";
const request = { system: "fixture", prompt: "private message" };
const models = [{ id: "codex", name: "Codex", kind: "cli" as const, takesModel: true, available: true, note: "" }];
const refresh = () => namedModelRows(models, { includeCliCatalogs: true });
let dir: string, log: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "solum-codex-")); log = join(dir, "calls");
  for (const key of ["PATH", "HOME", "USERPROFILE", "CODEX_HOME"]) vi.stubEnv(key, dir);
  for (const key of ["SOLUM_FIXTURE", "OPENAI_API_KEY", "CODEX_API_KEY"]) vi.stubEnv(key, "fake");
  vi.stubEnv("SOLUM_AI_ACCOUNTS_DIR", join(dir, "accounts"));
});
afterEach(() => {
  vi.restoreAllMocks(); vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true, maxRetries: 10 });
});

function install({ version = "codex-cli 0.180.0", usage = help, exit = 0, stderr = "", failed = "" } = {}) {
  runnable(join(dir, "codex"), `#!${process.execPath}
const fs = require("node:fs"), args = process.argv.slice(2), command = args.join(" ");
const probe = command === "--version" || command === "exec --help";
const privateEnv = ["SOLUM_FIXTURE", "CODEX_API_KEY", "OPENAI_API_KEY"].some(key => process.env[key]);
fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify({ args, privateEnv, home: process.env.CODEX_HOME })+"\\n");
if (command.endsWith("login status")) process.exit(0);
if (args.includes("app-server")) process.exit(1);
if (probe) {
  console.log(command === "--version" ? ${JSON.stringify(version)} : ${JSON.stringify(usage)});
  process.exitCode = command === "--version" ? 0 : ${exit};
} else {
  fs.readFileSync(0, "utf8");
  const stderr = ${JSON.stringify(stderr)}, failed = ${JSON.stringify(failed)};
  if (stderr) console.error(stderr);
  if (failed) console.log(JSON.stringify({ type: "turn.failed", error: { message: failed } }));
  if (stderr || failed) process.exitCode = 1;
  else {
    console.log(JSON.stringify({ type: "item.completed", item: { type: "agent_message", text: "OK" } }));
    console.log(JSON.stringify({ type: "turn.completed" }));
  }
}`);
}
const calls = () => existsSync(log) ? readFileSync(log, "utf8").trim().split("\n")
  .map((line) => JSON.parse(line) as { args: string[]; privateEnv: boolean; home: string }) : [];

it("requires a declaration and checks the values of the search option itself", () => {
  expect(hasCodexSearchMode(help)).toBe(true);
  expect(hasCodexSearchMode("Options:\n  --web-search <MODE>")).toBe(true);
  for (const other of ["Examples:\n  --web-search <MODE>", "Options:\n  --search  Use --web-search <MODE>",
    help.replace("<MODE>", ""), help.replace("live]", "other]\n  --other <MODE> [possible values: live]"),
    help + "  --web-search <MODE>", help.replace("disabled,", "")]) expect(hasCodexSearchMode(other)).toBe(false);
});

it("reads isolated metadata once after Setup and keeps tools, plain and named chats locked down", async () => {
  install();
  writeFileSync(join(dir, "models_cache.json"), JSON.stringify({ models: [{ slug: "fixture", visibility: "list", supported_reasoning_levels: [{ effort: "high" }] }] }));
  await namedModelRows(models, { includeCliCatalogs: false });
  await namedModelRows(models, { includeAccountCatalogs: true });
  expect(calls()).toHaveLength(0);
  await Promise.all([refresh(), refresh()]); await refresh();
  const metadata = calls();
  expect(metadata.map(({ args }) => args)).toEqual([["--version"], ["exec", "--help"]]);
  for (const call of metadata) {
    expect(call.privateEnv).toBe(false);
    expect(call.home).not.toBe(dir);
    expect(existsSync(call.home)).toBe(false);
  }
  const now = performance.now.bind(performance);
  vi.spyOn(performance, "now").mockImplementation(() => now() + 6 * 60_000);
  expect(await askModel("codex", request)).toMatchObject({ text: "OK" });
  await askModel("codex/fixture", { ...request, effort: "high" });
  await askModel("codex", { ...request, tools: { name: "fixture", names: ["one"], url: "http://127.0.0.1:1", token: "fixture" } });
  await askModel("codex", { ...request, web: true });
  const runs = calls().slice(2).map(({ args }) => args);
  expect(runs.map(args => args[args.indexOf("--web-search") + 1])).toEqual(["disabled", "disabled", "disabled", "live"]);
  for (const args of runs) {
    expect(args.join(" ")).not.toMatch(/web_search=|private message/);
    expect(args.join(" ")).toContain("--sandbox read-only");
    expect(args).toEqual(expect.arrayContaining(["--ignore-user-config", "--ignore-rules", "features.shell_tool=false", "features.plugins=false"]));
    expect(args.at(-1)).toBe("-");
  }
  expect(runs[1]).toContain("fixture");
  expect(runs[2].join(" ")).toContain("mcp_servers.fixture.");
  await refresh();
  expect(calls().slice(6).map(({ args }) => args)).toEqual([["--version"], ["exec", "--help"]]);
});

it("forgets changed executables and keeps both explicit modes when help is absent or failed", async () => {
  install(); await refresh();
  install({ usage: "Options:\n  --help" });
  await askModel("codex", request); await refresh(); await askModel("codex", { ...request, web: true });
  install({ exit: 1 }); await refresh(); await askModel("codex", request);
  const runs = calls().filter(call => call.args.includes("--json")).map(({ args }) => args.join(" "));
  expect(runs).toHaveLength(3);
  for (const [index, line] of runs.entries()) {
    expect(line).not.toContain("--web-search");
    expect(line).toContain(index === 1 ? '-c web_search="live"' : '-c web_search="disabled"');
  }
});

it("does not ask another program for Codex help or send it a prompt", async () => {
  install({ version: "2.1.100 (Claude Code)" }); await refresh();
  await expect(askModel("codex", request)).rejects.toMatchObject({ unsent: true });
  expect(calls().map(({ args }) => args)).toEqual([["--version"]]);
});

it("does not replay a prompt on a flag error and removes only the search warning", async () => {
  install({ stderr: warning + "\nerror: unexpected argument '--web-search'" }); await refresh();
  await expect(askModel("codex", request, { once: true })).rejects.toThrow("Codex: error: unexpected argument '--web-search'");
  expect(calls()).toHaveLength(3);
});

it("renders a single localized sign-in instruction for stderr and turn failures, without implying safe replay", async () => {
  for (const report of [{ stderr: warning + "\r\n\u001b[31m" + login + "\u001b[0m" }, { failed: "Not logged in" }]) {
    install(report);
    const failure = await askModel("codex", request, { once: true }).catch(error => error);
    expect(textOf(failure)).toEqual({ key: '{name} is not signed in. Run "{command}" in a terminal and sign in there.', params: { name: "Codex", command: "codex login" } });
    expect(failure.unsent).toBeUndefined();
    expect(nobodyGot(failure)).toBe(false);
  }
  expect(calls()).toHaveLength(2);
});

it("directs an added account back to Models when its login lapses after the status check", async () => {
  install({ stderr: login });
  const account = addAccount("codex", "Work");
  const failure = await askModel(account.id, request).catch(error => error);
  expect(textOf(failure)).toEqual({ key: "Nobody is signed in to the account “{name}”. Sign in to it in the settings, under Models.", params: { name: "Work" } });
  expect(calls().filter(call => call.args[0] === "exec").map(call => call.home)).toEqual([accountHome(account.id)]);
});

it("preserves reported usage limits even when stderr also suggests login", async () => {
  install({ stderr: warning + "\n" + login, failed: "You've hit your usage limit." });
  await expect(askModel("codex", request)).rejects.toMatchObject({ kind: "limit", limits: [{ reached: true }] });
});
