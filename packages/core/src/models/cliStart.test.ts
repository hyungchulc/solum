import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { OneDb } from "../db/oneDb.js";
import { PermissionStore } from "../security/permissions.js";
import { updateSettings } from "../settings/settings.js";
import { bypassCapabilityFingerprint, CLI_BYPASS_TERMS_VERSION, CLI_PERMISSION_MAP, type CliPermissionCli } from "./cliPermissions.js";
import { probeCliCapabilities } from "./cliPermissionProbe.js";
import { CliPermissionStore } from "./cliPermissionStore.js";
import { cliPresetOffers, type CliTurn } from "./cliStart.js";
import { NO_TOOLS_RULE } from "./harness.js";
import { answerChat, type ChatRequest } from "./routing.js";
import { SentLog } from "./sentLog.js";
import { runnable } from "../../../../scripts/testing/stand-in.mjs";

let dir: string, db: OneDb, store: CliPermissionStore;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "solum-cli-start-"));
  vi.stubEnv("PATH", dir);
  vi.stubEnv("OLLAMA_HOST", "127.0.0.1:9");
  vi.stubEnv("SOLUM_SECRET_OF_SOLUMD", "x");
  db = new OneDb({ workspaceDir: dir });
  store = new CliPermissionStore(db);
});
afterEach(() => {
  db.close();
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true, maxRetries: 10 });
});

const HELP: Partial<Record<string, string>> = {
  claude: 'Options:\n  --permission-mode <mode>  Permission mode (choices: "acceptEdits", "auto", "bypassPermissions", "dontAsk", "plan")\n  --tools <tools...>  Tools\n',
  codex: "Options:\n      --approve-for-me\n          Reviews by itself\n      --dangerously-bypass-approvals-and-sandbox\n          No sandbox\n  -s, --sandbox <MODE>\n          Sandbox [possible values: read-only, workspace-write]\n",
  agy: "Usage of agy:\n  --dangerously-skip-permissions  Approve everything\n  --sandbox  Sandbox\n",
};
const VERSION: Partial<Record<string, (version: string) => string>> = { claude: (v) => `${v} (Claude Code)`, codex: (v) => `codex-cli ${v}`, agy: (v) => v };
const ANSWER: Partial<Record<string, unknown[]>> = {
  claude: [{ type: "result", is_error: false, result: "Done." }],
  codex: [{ type: "item.completed", item: { type: "agent_message", text: "Done." } }, { type: "turn.completed" }],
  agy: [{ event: "result", result: { status: "SUCCESS", response: "Done." } }],
};
const answering = (cli: string) => (ANSWER[cli] ?? []).map((line) => `console.log(${JSON.stringify(JSON.stringify(line))});`).join("");
const runsFile = () => join(dir, "runs.jsonl"), looksFile = () => join(dir, "looks.txt");

/** A stand-in that prints its version and help, and otherwise writes down its arguments and does `then`. It asks nobody anything. */
function install(cli: string, { version = "2.1.200", help = HELP[cli] ?? "", then = answering(cli) } = {}) {
  writeFileSync(join(dir, cli), `#!${process.execPath}
const fs = require("node:fs"), args = process.argv.slice(2);
if (args[0] === "--version") { fs.appendFileSync(${JSON.stringify(looksFile())}, "version\\n"); console.log(${JSON.stringify(VERSION[cli]!(version))}); process.exit(0); }
if (args.join(" ") === ${JSON.stringify(cli === "codex" ? "exec --help" : "--help")}) { fs.appendFileSync(${JSON.stringify(looksFile())}, "help\\n"); console.log(${JSON.stringify(help)}); process.exit(0); }
const input = fs.readFileSync(0, "utf8");
fs.appendFileSync(${JSON.stringify(runsFile())}, JSON.stringify({ args, input, system: fs.existsSync("instructions.txt") ? fs.readFileSync("instructions.txt", "utf8") : "", ours: Object.keys(process.env).filter((name) => name.startsWith("SOLUM_")) }) + "\\n");
${then}`);
  runnable(join(dir, cli));
}
const runs = () => existsSync(runsFile()) ? readFileSync(runsFile(), "utf8").trim().split("\n").map((line) => JSON.parse(line) as { args: string[]; input: string; system: string; ours: string[] }) : [];

const TURN: CliTurn = { picked: true, outside: false };
const ask = (modelId: string, turn: CliTurn | null = TURN, more: Partial<ChatRequest> = {}, signal?: AbortSignal) =>
  answerChat(db, { message: "List my folder.", modelId, contextSnippets: [], recordStats: { total: 0, tasks: 0, projects: 0, events: 0 }, ...more }, { ...(turn && { turn }), ...(signal && { signal }) });
/** Each choice of the app comes after a look at the program. */
const look = async (cli: CliPermissionCli) => { store.applyProbe(await probeCliCapabilities(cli)); };
const auto = async (cli: CliPermissionCli) => { await look(cli); store.setPreset(cli, "auto"); };
const bypass = async (cli: CliPermissionCli, version = "2.1.200") => {
  await look(cli);
  const mapping = CLI_PERMISSION_MAP[cli].bypass as { args: readonly string[] };
  expect(store.acceptBypass({ cli, cliVersion: version, capabilityFingerprint: bypassCapabilityFingerprint(cli, version, mapping.args), termsVersion: CLI_BYPASS_TERMS_VERSION, affirmative: true })).not.toBeNull();
};
const reason = async (...given: Parameters<typeof ask>) => (await ask(...given)).routing!.reason;

/** As they have been since before there was a choice. */
const LOCKED = {
  claude: ["-p", "--output-format", "stream-json", "--verbose", "--system-prompt-file", "instructions.txt", "--tools", "", "--strict-mcp-config", "--setting-sources", "", "--disable-slash-commands", "--permission-mode", "dontAsk", "--no-session-persistence"],
  codex: ["exec", "--json", "--ephemeral", "--skip-git-repo-check", "--ignore-user-config", "--ignore-rules", "--sandbox", "read-only", "-c", 'web_search="disabled"',
    ...["shell_tool", "unified_exec", "view_image", "apps", "plugins", "hooks", "multi_agent", "browser_use", "computer_use", "image_generation"].flatMap((name) => ["-c", `features.${name}=false`]), "-"],
};

it.skipIf(process.platform === "win32")("lets a program of Volta do what was allowed, which is a link to one file for all of its programs", async () => {
  install("claude");
  mkdirSync(join(dir, "tools"));
  renameSync(join(dir, "claude"), join(dir, "tools", "claude"));
  writeFileSync(join(dir, "volta-shim"), `#!/bin/sh\nname=\${0##*/}\n[ "$name" = volta-shim ] && exit 126\nexec "${dir}/tools/$name" "$@"\n`);
  chmodSync(join(dir, "volta-shim"), 0o755);
  symlinkSync("volta-shim", join(dir, "claude"));
  await auto("claude");
  expect((await ask("claude")).reply).toBe("Done.");
  expect(runs()[0]!.args.join(" ")).toContain("--permission-mode auto");
});

describe("how a program is started by the choice of the user (#525)", () => {
  it("starts exactly as before while nothing was chosen, and does not even look at the program", async () => {
    install("claude"); install("codex");
    expect(await reason("claude")).toBe("Chosen by you.");
    await ask("codex");
    expect(runs().map(({ args }) => args)).toEqual([LOCKED.claude, LOCKED.codex]);
    expect(runs()[0]!.system).toContain(NO_TOOLS_RULE);
    expect(existsSync(looksFile())).toBe(false);
  });

  it("keeps search off in both permission modes using the help already measured for each start", async () => {
    install("codex", { help: HELP.codex + "      --web-search <MODE>\n          [possible values: disabled, live]\n" });
    await auto("codex"); await ask("codex");
    await bypass("codex"); await ask("codex");
    expect(readFileSync(looksFile(), "utf8")).toBe("version\nhelp\n".repeat(4));
    const [automatic, unrestricted] = runs();
    expect(automatic.args).toContain("--approve-for-me");
    expect(unrestricted.args).toContain("--dangerously-bypass-approvals-and-sandbox");
    for (const { args } of runs()) {
      expect(args.join(" ")).toContain("--web-search disabled");
      expect(args.join(" ")).not.toContain("web_search=");
    }
  });

  it("puts the flags of the choice in place of those that lock it down, and leaves the rest", async () => {
    install("claude"); install("codex"); install("agy");
    await auto("claude"); await auto("codex");
    await ask("claude"); await ask("codex");
    await bypass("claude"); await bypass("codex"); await bypass("agy");
    await ask("claude"); await ask("codex"); await ask("agy");
    const claude = ["-p", "--output-format", "stream-json", "--verbose", "--system-prompt-file", "instructions.txt", "--strict-mcp-config", "--setting-sources", "", "--disable-slash-commands", "--no-session-persistence"];
    const codex = ["exec", "--json", "--ephemeral", "--skip-git-repo-check", "--ignore-user-config", "--ignore-rules", "-c", 'web_search="disabled"',
      ...["apps", "plugins", "hooks", "multi_agent", "browser_use", "computer_use", "image_generation"].flatMap((name) => ["-c", `features.${name}=false`])];
    expect(runs().map(({ args }) => args)).toEqual([
      [...claude, "--permission-mode", "auto"],
      [...codex, "--approve-for-me", "-"],
      [...claude, "--permission-mode", "bypassPermissions"],
      [...codex, "--dangerously-bypass-approvals-and-sandbox", "-"],
      ["--disable-slash-commands", "--no-server", "--input-format", "stream-json", "--output-format", "stream-json", "--dangerously-skip-permissions"],
    ]);
    // Its own setup of solumd stays out, and it is told that it has tools.
    expect(runs().every(({ ours }) => !ours.length)).toBe(true);
    expect(runs()[0]!.system).toContain("The user lets you use your own tools");
    expect(runs().some(({ system, input }) => (system + input).includes(NO_TOOLS_RULE) || input.includes("No tool works in this run"))).toBe(false);
  });

  it("says in the answer and in both logs that it could act, and what was really sent", async () => {
    install("claude");
    updateSettings(db, { privacy: { keepSentText: true } });
    await bypass("claude");
    const { routing } = await ask("claude");
    expect(routing!.why!.map(({ key }) => key)).toEqual(["Chosen by you.", "It could use its own tools without any question: Bypass permissions."]);
    const [sent] = new SentLog(db).list({}).entries;
    expect(sent!.reason).toContain("Bypass permissions");
    expect(new SentLog(db).text(sent!.id)).toMatchObject({ system: runs()[0]!.system });
    expect(new PermissionStore(db).history().entries.filter(({ event }) => event === "used").map(({ subject, name }) => [subject, name])).toEqual([["cli:claude", "Claude Code"]]);
    expect(store.listAudit().entries).toMatchObject([{ cli: "claude", cliVersion: "2.1.200", args: ["--permission-mode", "bypassPermissions"], path: "chat", outcome: "answered", exitCode: 0 }]);
    expect(JSON.stringify(store.listAudit())).not.toContain("List my folder");
    // A failed one is in the log too, and Auto writes no line of Bypass.
    install("claude", { then: 'console.error("broken"); process.exit(3);' });
    await expect(ask("claude")).rejects.toThrow("broken");
    expect(store.listAudit().entries[0]).toMatchObject({ outcome: "failed", exitCode: 3 });
    install("claude");
    await auto("claude");
    expect(await reason("claude")).toContain("Auto (approve for me)");
    expect(store.listAudit().entries).toHaveLength(2);
  });

  it("gives nothing to whatever is not a message of the user in the chat", async () => {
    install("claude");
    await bypass("claude");
    await ask("claude", null);
    await ask("claude", TURN, { usedFor: "channel" });
    await ask("claude", TURN, { usedFor: "answer_eval" });
    expect(runs().map(({ args }) => args)).toEqual([LOCKED.claude, LOCKED.claude, LOCKED.claude]);
    expect(store.getPreset("claude")).toBe("bypass");
    expect(store.listAudit().entries).toEqual([]);
  });

  it("keeps private mode, text from outside and a program that Auto has picked above the choice", async () => {
    install("claude");
    await bypass("claude");
    expect(await reason("claude", { picked: false, outside: false })).toContain("only when you choose the program yourself");
    expect(await reason("claude", { picked: true, outside: true })).toContain("uses the web or a tool");
    expect(await reason("claude", { picked: true, outside: "connected" })).toContain("uses a connected service or app");
    updateSettings(db, { privacy: { privateMode: true } });
    expect(await reason("claude")).toContain("private mode is on");
    expect(runs().map(({ args }) => args)).toEqual([LOCKED.claude, LOCKED.claude, LOCKED.claude, LOCKED.claude]);
    updateSettings(db, { privacy: { privateMode: false } });
    await auto("claude");
    expect(await reason("claude", { picked: false, outside: false })).toContain("Auto (approve for me)");
  });

  it("goes back to Manual when the program is another one than it was chosen for, and stays there", async () => {
    install("claude");
    await bypass("claude");
    await ask("claude");
    install("claude", { version: "2.1.201" });
    expect(await reason("claude")).toContain("does not fit the installed program now");
    expect(runs().at(-1)!.args).toEqual(LOCKED.claude);
    expect([store.getPreset("claude"), store.getConsent("claude")!.invalidatedReason]).toEqual(["manual", "version_changed"]);
    // The old version coming back is no new yes.
    install("claude");
    expect(await reason("claude")).toBe("Chosen by you.");
    expect(runs().at(-1)!.args).toEqual(LOCKED.claude);
  });

  it("does not take a choice that was made without a look at the program", async () => {
    install("claude");
    store.setPreset("claude", "auto");
    expect(await reason("claude")).toContain("does not fit the installed program now");
    expect(runs().map(({ args }) => args)).toEqual([LOCKED.claude]);
  });

  it("does not guess: a help without the option, or a program that does not say its version, runs in Manual", async () => {
    install("codex", { help: "Options:\n  -s, --sandbox <MODE>\n          Sandbox [possible values: read-only]\n" });
    await auto("codex");
    expect(await reason("codex")).toContain("does not fit the installed program now");
    install("claude", { version: "newest" });
    await auto("claude");
    expect(await reason("claude")).toContain("does not fit the installed program now");
    expect(runs().map(({ args }) => args)).toEqual([LOCKED.codex, LOCKED.claude]);
  });

  it("ends what is running as soon as it is taken back", async () => {
    install("claude", { then: `fs.writeFileSync(${JSON.stringify(join(dir, "up"))}, ""); setInterval(() => {}, 1000);` });
    await bypass("claude");
    const asked = ask("claude").catch((error: Error) => error);
    await vi.waitFor(() => expect(existsSync(join(dir, "up"))).toBe(true), { timeout: 15_000 });
    expect(store.revokeBypass("claude")).toBe(true);
    expect(await asked).toMatchObject({ kind: "stopped", message: expect.stringContaining("you took back what it may do") });
    expect(store.listAudit().entries).toMatchObject([{ outcome: "stopped" }]);
  });

  it("offers only what the help lists, and nothing for a program that Solum does not start or gives no tools", () => {
    const claude = { version: "2.1.200", flags: ["--permission-mode"], accepts: ["auto"] };
    expect(cliPresetOffers("claude", claude)).toMatchObject({ auto: { can: true, allows: { shell: true, prompts: "classifier" } }, bypass: { can: false, problem: { params: { names: "bypassPermissions" } } } });
    expect(cliPresetOffers("claude", { ...claude, accepts: ["bypassPermissions"] }).bypass).toMatchObject({ can: true, capabilityFingerprint: bypassCapabilityFingerprint("claude", "2.1.200", CLI_PERMISSION_MAP.claude.bypass.args) });
    for (const [cli, given] of [["claude", null], ["claude", { ...claude, version: null }], ["grok", { version: "1.0.0", flags: ["--sandbox", "--permission-mode"], accepts: ["workspace", "auto", "off", "bypassPermissions"] }], ["opencode", { version: "2.0.0", flags: ["--auto"], accepts: [] }]] as const) {
      expect(cliPresetOffers(cli, given), cli).toMatchObject({ auto: { can: false, problem: { key: expect.any(String) } }, bypass: { can: false } });
    }
  });
});
