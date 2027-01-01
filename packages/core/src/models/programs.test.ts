import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { detectOnboardingConnections } from "../onboarding/connections.js";
import { findCliOnPath } from "./cliPermissionProbe.js";
import { usePrograms } from "./programChoice.js";
import { lookAtPrograms, programProblem, recognizeProgram, shownPath } from "./programs.js";
import { askModel, checkSignIn, detectAvailableModels, findExecutable } from "./providers.js";
import { ending, removeProgram, runnable } from "../../../../scripts/testing/stand-in.mjs";

let root: string, one: string, two: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "solum-programs-")); [one, two] = [join(root, "one"), join(root, "two")];
  mkdirSync(one); mkdirSync(two);
  vi.stubEnv("PATH", [one, two].join(delimiter)); vi.stubEnv("OLLAMA_HOST", "127.0.0.1:1");
});
afterEach(() => { usePrograms(undefined); vi.unstubAllEnvs(); rmSync(root, { recursive: true, force: true, maxRetries: 10 }); });

/** A stand-in. It writes down each start, says `version`, and answers a message with the name of its folder. */
function put(folder: string, command: string, version: string) {
  const log = join(folder, `${command}.log`), path = runnable(join(folder, command), `#!${process.execPath}
const args = process.argv.slice(2), fs = require("node:fs");
fs.appendFileSync(${JSON.stringify(log)}, args[0] + "\\n");
if (args[0] === "--version") { console.log(${JSON.stringify(version)}); process.exit(0); }
if (args.join(" ") === "login status") process.exit(0);
fs.readFileSync(0);
for (const line of [{ type: "item.completed", item: { type: "agent_message", text: ${JSON.stringify(folder)} } }, { type: "turn.completed", usage: { input_tokens: 1, output_tokens: 1 } }]) console.log(JSON.stringify(line));`);
  return { path, starts: () => (existsSync(log) ? readFileSync(log, "utf8").trim().split("\n") : []) };
}
const request = { system: "Say something.", prompt: "Hello." };
const view = async (command: string) => (await lookAtPrograms()).find((program) => program.command === command)!;

describe("two programs with one name", () => {
  it("shows both, uses the first until another one is chosen, and then that one for everything", async () => {
    const [first, second] = [put(one, "codex", "codex-cli 0.150.0"), put(two, "codex", "codex-cli 0.163.0")];
    expect((await view("codex")).found).toEqual([
      { path: first.path, shown: first.path, version: "0.150.0", is: "codex", used: true }, { path: second.path, shown: second.path, version: "0.163.0", is: "codex", used: false },
    ]);
    expect((await askModel("codex", request)).text).toBe(one);
    usePrograms({ codex: second.path });
    expect(await view("codex")).toMatchObject({ chosen: second.path, found: [{ used: false }, { used: true }] });
    expect((await askModel("codex", request)).text).toBe(two);
    // The sign-in, the look at its permissions and the search of everybody else go to the same file.
    const before = first.starts().length;
    expect((await checkSignIn("codex"))?.signedIn).toBe(true);
    expect([first.starts().length, second.starts().at(-1)]).toEqual([before, "login"]);
    expect([await findExecutable("codex"), await findCliOnPath("codex", process.env)]).toEqual([second.path, second.path]);
  });

  it("counts two names of one file once", async () => {
    const { path } = put(one, "claude", "2.1.400 (Claude Code)");
    symlinkSync(path, join(two, "claude" + ending));
    expect((await view("claude")).found.map((found) => found.path)).toEqual([path]);
    // The second name can be the one that was chosen, such as before the first one was there.
    usePrograms({ claude: join(two, "claude" + ending) });
    expect((await view("claude")).found).toMatchObject([{ path: join(two, "claude" + ending), used: true }]);
  });

  it("says that a chosen one is gone, and takes no other one", async () => {
    const other = put(one, "codex", "codex-cli 0.150.0"), chosen = put(two, "codex", "codex-cli 0.163.0");
    usePrograms({ codex: chosen.path }); removeProgram(chosen.path);
    expect(await view("codex")).toMatchObject({ gone: chosen.path, found: [{ path: other.path, used: false }] });
    const before = other.starts().length;
    await expect(askModel("codex", request)).rejects.toMatchObject({ message: expect.stringMatching(/chose for Codex is not there any more: .*two[\\/]codex(\.exe)?\. Solum takes no other one/i), unsent: true });
    expect(await checkSignIn("codex")).toEqual({ signedIn: null, note: "The program that you chose for this is not there any more. Choose one in Settings → Models." });
    expect((await detectAvailableModels({ includeOllama: false })).find(({ id }) => id === "codex")).toMatchObject({ available: false, note: expect.stringContaining("not there any more") });
    expect(other.starts().length).toBe(before);
    // It is back, as after an update that takes a moment.
    put(two, "codex", "codex-cli 0.164.0");
    expect((await askModel("codex", request)).text).toBe(two);
  });

  it("passes over a stored choice that is no path of such a program", async () => {
    const { path } = put(one, "codex", "codex-cli 0.150.0"), other = put(two, "other", "x");
    for (const stored of [null, "x", [path], { codex: "codex" }, { codex: other.path }, { codex: 3 }, { other: other.path }]) { usePrograms(stored); expect(await findExecutable("codex"), JSON.stringify(stored)).toBe(path); }
  });
});

describe("whose program it is", () => {
  it.each([
    ["claude", "2.1.400 (Claude Code)", "claude", "2.1.400"], ["codex", "codex-cli 0.163.0-alpha.1", "codex", "0.163.0-alpha.1"], ["agy", "1.5.29", "agy", "1.5.29"],
    ["opencode", "opencode v2.6.7", "opencode", "2.6.7"], ["opencode", "1.19.4", "opencode", "1.19.4"], ["grok", "grok 1.0.0 (3cd0d0cbce) [stable]", "grok", "1.0.0"],
    ["grok", "grok 2.0.7 (11c359439e88, public 1.0.98) [unified]", "grok", "2.0.7"],
    // One name, two makers.
    ["cursor-agent", "2026.10.21-3f7a9c1", "cursor", "2026.10.21-3f7a9c1"], ["cursor-agent", "grok 2.0.7 (11c359439e88, public 1.0.98) [unified]", "grok", "2.0.7"],
    // Not taken for what the name says.
    ["cursor-agent", "2.0.13", "unknown", "2.0.13"], ["cursor-agent", "", "unknown", null], ["cursor-agent", "Welcome!\n2026.10.21-3f7a9c1", "unknown", null], ["codex", "0.163.0", "unknown", "0.163.0"], ["agy", "agent of somebody", "unknown", null],
    // And for what it says when that is another one.
    ["agy", "2026.10.21-3f7a9c1", "cursor", "2026.10.21-3f7a9c1"], ["codex", "2.1.400 (Claude Code)", "claude", "2.1.400"],
  ] as const)("%s that says %j is %s", (command, says, is, version) => expect(recognizeProgram(command, says)).toEqual({ is, version }));

  it("names a cursor-agent by what it says, and never by its name", async () => {
    const named = async () => { const { name, note, available } = (await detectAvailableModels({ includeOllama: false })).find(({ id }) => id === "cursor-agent")!; return { name, note, available }; };
    for (const [says, name, note] of [["2026.10.21-3f7a9c1", "Cursor CLI", "locked down"], ["grok 2.0.7 (11c359439e88)", "Grok Build", "cannot take its prompt from a file"], ["2.0.13", "cursor-agent", "does not say whose"]] as const) {
      const { path, starts } = put(one, "cursor-agent", says);
      expect(await named()).toMatchObject({ name: "cursor-agent", note: expect.stringContaining("has not looked"), available: false });
      // Setup asks when the user looks for their programs, and then the name stands everywhere.
      expect((await detectOnboardingConnections({ inboxOpen: false, checkSignIn: true })).clis.find(({ id }) => id === "cursor-agent")).toMatchObject({ name, note: expect.stringContaining(note), runnable: false });
      expect(await named()).toEqual({ name, note: expect.stringContaining(note), available: false });
      expect(starts()[0]).toBe("--version");
      expect(starts().every((one) => ["--version", "--help", "--no-auto-update"].includes(one))).toBe(true);
      removeProgram(path); rmSync(join(one, "cursor-agent.log"));
    }
  });

  it("sends nothing to a program that has said it is another one", async () => {
    const { starts, path } = put(one, "codex", "2.1.400 (Claude Code)");
    // A chosen one is asked before the first message, also when nobody has looked since the start.
    usePrograms({ codex: path });
    await expect(askModel("codex", request)).rejects.toMatchObject({ message: expect.stringContaining("is Claude Code, and not Codex"), unsent: true });
    usePrograms(undefined);
    await expect(askModel("codex", request)).rejects.toMatchObject({ unsent: true });
    expect((await detectAvailableModels({ includeOllama: false })).find(({ id }) => id === "codex")).toMatchObject({ installed: true, available: false });
    expect((await checkSignIn("codex"))?.signedIn).toBeNull();
    expect(starts()).toEqual(["--version"]);
    // Another file under the name is asked anew.
    put(one, "codex", "codex-cli 0.163.0"); usePrograms({ codex: path });
    expect(await programProblem("codex")).toBeUndefined();
  });

  it("does not wait long for one that says nothing", async () => {
    runnable(join(one, "grok"), `#!${process.execPath}\nsetTimeout(() => {}, 30_000);`);
    const began = Date.now(), [found] = (await view("grok")).found;
    expect(found).toMatchObject({ is: "unknown", version: null, used: true });
    expect(Date.now() - began).toBeGreaterThan(3_000);
    expect(Date.now() - began).toBeLessThan(10_000);
  }, 15_000);
});

it("shows the home folder without the name of its user", () => {
  expect(shownPath(join(homedir(), ".local/bin/codex"))).toBe(join("~", ".local/bin/codex"));
  for (const path of ["/opt/homebrew/bin/codex", "/Users/me-too/bin/codex"]) expect(shownPath(path, "/Users/me")).toBe(path);
  expect(shownPath("/Users/me/..x/codex", "/Users/me")).toBe(join("~", "..x/codex"));
});
