import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { runnable } from "../../../../scripts/testing/stand-in.mjs";
import { detectOnboardingConnections } from "../onboarding/connections.js";
import { AiInstaller, grokLoginOffer } from "../onboarding/install.js";
import { namedChoice, namedModelRows, providerCatalog } from "./namedChoices.js";
import { askModel, checkSignIn, detectAvailableModels } from "./providers.js";

let home: string, bin: string, log: string;
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "solum-program-profiles-"));
  bin = join(home, ".local", "bin");
  log = join(home, "calls");
  mkdirSync(bin, { recursive: true });
  vi.stubEnv("PATH", bin);
  vi.stubEnv("HOME", home);
  vi.stubEnv("USERPROFILE", home);
  vi.stubEnv("GROK_HOME", "");
  vi.stubEnv("GROK_AUTH_PATH", "");
  vi.stubEnv("OLLAMA_HOST", "127.0.0.1:9");
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  rmSync(home, { recursive: true, force: true, maxRetries: 10 });
});

const request = { system: "Test.", prompt: "Test." };
const calls = () => readFileSync(log, "utf8").trim().split("\n").map(line => JSON.parse(line));

function program(path: string, build: boolean, compatible = true, oauth = true) {
  const version = build ? "grok 2.0.31 (abc1234, public 1.0.122) [unified]" : "grok 1.0.122 (abc1234) [stable]";
  const help = `Commands:
  login    Sign in
  models   List available models${build ? "\n  whoami   Show who is signed in" : ""}
Options:
      --model <MODEL>
      --effort <EFFORT>  [possible values: low, medium, high]
      --prompt-file <PATH>
      --output-format <FORMAT>
      --verbatim
      --tools <TOOLS>
      --disallowed-tools <TOOLS>
      ${compatible ? "--deny <RULE>" : ""}
      --no-plan
      --max-turns <N>
      --permission-mode <MODE>`;
  runnable(path, `#!${process.execPath}
const fs = require("node:fs"), args = process.argv.slice(2);
const { GROK_AUTH_PATH: auth, GROK_HOME: profile } = process.env;
fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify({ args, auth, profile, build: ${build} }) + "\\n");
if (args.includes("--version")) console.log(${JSON.stringify(version)});
else if (args[0] === "--help") console.log(${JSON.stringify(help)});
else if (args[0] === "login" && args[1] === "--help") console.log(${JSON.stringify(oauth ? "Options:\n  --oauth   Open a browser" : "Options:\n  --legacy")});
else if (args[0] === "login" && args[1] === "--oauth") fs.writeFileSync(auth + ".test-login", "ok");
else if (args[0] === "whoami") console.log(JSON.stringify({ isAuthenticated: fs.existsSync(auth + ".test-login") }));
else if (args[0] === "models") {
  if (${build}) console.log("Available models:\\n  - default\\n  * grok-4.7 (default)\\n  - grok-4.6\\n  - composer-2.5\\n  - gemini-4-neon");
  else if (fs.existsSync(auth + ".test-login")) console.log("You are logged in with a private name\\n\\nAvailable models:\\n  - grok-4.6\\n  * grok-4.7-build-fast (default)");
  else console.log("You are not authenticated. Run grok login.");
}
else if (args.includes("--prompt-file")) {
  console.log(JSON.stringify({ type: "text", data: "ok" }));
  console.log(JSON.stringify({ type: "end", stopReason: "end_turn" }));
} else process.exit(1);`);
}

function profiledBuild() {
  const folder = join(home, ".work-profile", "bin"), target = join(folder, "agent-host-2.0.31-macos-aarch64");
  mkdirSync(folder, { recursive: true });
  program(target, true);
  symlinkSync("agent-host-2.0.31-macos-aarch64", join(folder, "agent-host"));
  symlinkSync("agent-host", join(folder, "cursor-agent"));
  writeFileSync(join(bin, "cursor-agent"), '#!/bin/sh\n# Profile for this command\nexport GROK_HOME="$HOME/.work-profile"\nexec "$GROK_HOME/bin/${0##*/}" "$@"\n', { mode: 0o755 });
  return target;
}

// This is specifically the POSIX shell form of a profile launcher.
it.skipIf(process.platform === "win32")("resolves a profiled launcher, isolates sign-in and chat, and forgets evidence when the target changes", async () => {
  program(join(bin, "grok"), false);
  const target = profiledBuild();
  writeFileSync(join(home, ".work-profile", "auth.json.test-login"), "ok");
  expect((await detectOnboardingConnections({ inboxOpen: false })).clis.find(row => row.id === "cursor-agent")).toMatchObject({ installed: true, signedIn: null });
  expect(existsSync(log)).toBe(false);
  const { clis } = await detectOnboardingConnections({ inboxOpen: false, checkSignIn: true });
  expect(clis.find(row => row.id === "grok")).toMatchObject({ name: "Grok CLI", signedIn: false, runnable: true });
  expect(clis.find(row => row.id === "cursor-agent")).toMatchObject({ name: "Grok Build", signedIn: true, runnable: true, install: { product: "Grok Build", maker: "xAI" } });
  expect(await askModel("cursor-agent", request)).toMatchObject({ text: "ok" });
  for (const { args, profile, auth, build } of calls()) {
    expect(profile).not.toBe(join(home, ".work-profile"));
    if (args.includes("--version") || args[0] === "--help") expect(auth).toBeUndefined();
    else expect(auth).toBe(join(home, build ? ".work-profile" : ".grok", "auth.json"));
  }
  program(target, true, false);
  expect((await detectAvailableModels({ includeOllama: false })).find(row => row.id === "cursor-agent")).toMatchObject({ available: false });
  await expect(askModel("cursor-agent", request)).rejects.toMatchObject({ unsent: true });
  expect(calls().filter(call => call.args.includes("--prompt-file"))).toHaveLength(1);
});

it("offers the right maker's page for Build under either name, even on the first check", async () => {
  for (const command of ["grok", "cursor-agent"]) program(join(bin, command), true);
  const { clis } = await detectOnboardingConnections({ inboxOpen: false, checkSignIn: true });
  for (const id of ["grok", "cursor-agent"]) {
    const row = clis.find(item => item.id === id);
    expect(row).toMatchObject({ name: "Grok Build", installed: true, runnable: true, install: { product: "Grok Build", maker: "xAI", page: expect.stringMatching(/^https:\/\/docs\.x\.ai\//) } });
    expect(row?.install?.unasked).toBeUndefined();
    expect(row?.install?.from).toBeUndefined();
  }
});

it("leaves an unrecognised cursor-agent unnamed and avoids an unrelated maker's links", async () => {
  runnable(join(bin, "cursor-agent"), `#!${process.execPath}\nconsole.log('2.0.31');`);
  const { clis } = await detectOnboardingConnections({ inboxOpen: false, checkSignIn: true });
  const row = clis.find(item => item.id === "cursor-agent");
  expect(row).toMatchObject({ name: "cursor-agent", installed: true, runnable: false, signedIn: null });
  expect(row?.install).toBeUndefined();
});

it("does not give a Grok CLI 1.x under the cursor-agent name any account or chat input", async () => {
  program(join(bin, "cursor-agent"), false);
  expect(await checkSignIn("cursor-agent")).toMatchObject({ signedIn: null });
  await expect(askModel("cursor-agent", request)).rejects.toMatchObject({ unsent: true });
  expect(calls().every(({ auth }) => !auth)).toBe(true);
});

it("discovers only supported Grok models after Setup and keeps each program's choices and sends separate", async () => {
  for (const command of ["grok", "cursor-agent"]) program(join(bin, command), command === "cursor-agent");
  mkdirSync(join(home, ".grok"));
  writeFileSync(join(home, ".grok", "auth.json.test-login"), "ok");
  expect(await providerCatalog("grok", true)).toEqual([]);
  expect(await namedModelRows(await detectAvailableModels({ includeOllama: false }))).toEqual([]);
  expect(existsSync(log)).toBe(false);
  const models = await detectAvailableModels({ includeOllama: false, checkGrok: true });
  expect(await namedModelRows(models)).toEqual([]);
  expect(calls().every(call => !call.auth && call.args[0].startsWith("--"))).toBe(true);
  const choices = await namedModelRows(models, { includeCliCatalogs: true, includeAccountCatalogs: true });
  expect(choices.map(row => row.id).sort()).toEqual(["cursor-agent/grok-4.6", "cursor-agent/grok-4.7", "grok/grok-4.6", "grok/grok-4.7-build-fast"]);
  expect(JSON.stringify(choices)).not.toContain("private name");
  expect(namedChoice("cursor-agent/default")).toBeUndefined();
  expect(namedChoice("cursor-agent/gemini-4-neon")).toBeUndefined();
  await expect(askModel("cursor-agent/grok-4.7-build-fast", request)).rejects.toMatchObject({ unsent: true });
  await expect(askModel("grok", { ...request, model: "grok-4.7" })).rejects.toMatchObject({ unsent: true });
  expect(await askModel("cursor-agent/grok-4.7", { ...request, effort: "high" })).toMatchObject({ text: "ok" });
  expect(calls().filter(call => call.args.includes("--prompt-file"))).toEqual([
    expect.objectContaining({ build: true, args: expect.arrayContaining(["--model", "grok-4.7", "--effort", "high"]) }),
  ]);
  expect(calls().filter(call => call.args[0] === "models")).toHaveLength(2);
});

it("chooses by what it found out before, and looks at a program again only when its file is another one", async () => {
  program(join(bin, "grok"), false);
  const grok = async (checkGrok: boolean | "once") => (await detectAvailableModels({ includeOllama: false, checkGrok })).find(row => row.id === "grok");
  expect(await grok("once")).toMatchObject({ available: true });
  const looked = calls().length, later = performance.now() + 6 * 60_000;
  vi.spyOn(performance, "now").mockReturnValue(later);
  expect(await grok(false)).toMatchObject({ available: false });
  expect(await grok("once")).toMatchObject({ available: true });
  expect(calls()).toHaveLength(looked);
  program(join(bin, "grok"), false, false);
  expect(await grok("once")).toMatchObject({ available: false });
  expect(calls().length).toBeGreaterThan(looked);
});

it("starts browser sign-in only after an explicit request, the maker's signature and a current login declaration", async () => {
  const signed = runnable(join(home, "codesign"), `#!${process.execPath}
if (!process.argv.some(arg => arg.includes('identifier "xai-grok-pager"') && arg.includes('5Y6N3AJ54S'))) process.exit(1);`);
  const unsigned = runnable(join(home, "wrong-signature"), `#!${process.execPath}\nprocess.exit(1);`);
  const install = async (codesign: string) => {
    const installer = new AiInstaller({ home, platform: "darwin", codesign });
    installer.signIn("grok");
    await installer.settled();
    return installer.state();
  };
  program(join(bin, "grok"), false, true, false);
  mkdirSync(join(home, ".grok"));
  expect(await checkSignIn("grok")).toMatchObject({ signedIn: false });
  expect(await install(signed)).toMatchObject({ step: "failed" });
  program(join(bin, "grok"), false);
  expect(await checkSignIn("grok")).toMatchObject({ signedIn: false });
  expect(await grokLoginOffer("grok", "win32")).toBeUndefined();
  expect(await install(unsigned)).toMatchObject({ step: "failed" });
  const logins = () => calls().filter(call => call.args[0] === "login" && !call.args.includes("--help"));
  expect(logins()).toHaveLength(0);
  expect(await install(signed)).toMatchObject({ step: "done", installed: true });
  expect(await install(signed)).toMatchObject({ step: "done", installed: true });
  expect(logins()).toEqual([expect.objectContaining({ args: ["login", "--oauth"], auth: join(home, ".grok", "auth.json") })]);
}, 20_000);

it.skipIf(process.platform === "win32")("verifies the forwarded Build target and opens only its own browser login", async () => {
  const target = profiledBuild();
  const codesign = runnable(join(home, "codesign"), `#!${process.execPath}
const fs = require("node:fs");
if (process.argv.at(-1) !== fs.realpathSync(${JSON.stringify(target)}) ||
  !process.argv.some(arg => arg.includes('identifier "agent-host-2.0.31-macos-aarch64"') && arg.includes('5Y6N3AJ54S'))) process.exit(1);`);
  const installer = new AiInstaller({ home, platform: "darwin", codesign });
  const { clis } = await detectOnboardingConnections({ inboxOpen: false, checkSignIn: true });
  const row = clis.find(item => item.id === "cursor-agent");
  expect(row?.signedIn).toBe(false);
  expect(row?.install?.signIn).toBe(process.platform === "darwin" ? true : undefined);
  const offer = await grokLoginOffer("cursor-agent", "darwin");
  expect(offer?.installer.product).toBe("Grok Build");
  expect(calls().some(call => call.args[0] === "login")).toBe(false);
  installer.signIn("cursor-agent", undefined, undefined, undefined, offer!.identity.key);
  await installer.settled();
  expect(installer.state()).toMatchObject({ step: "done", installed: true });
  const logins = calls().filter(call => call.args[0] === "login" && !call.args.includes("--help"));
  expect(logins).toEqual([expect.objectContaining({ args: ["login", "--oauth"], auth: join(home, ".work-profile", "auth.json") })]);
  expect(existsSync(join(home, ".grok", "auth.json.test-login"))).toBe(false);
  program(target, true);
  installer.signIn("cursor-agent", undefined, undefined, undefined, offer!.identity.key);
  await installer.settled();
  expect(installer.state()).toMatchObject({ step: "failed" });
}, 20_000);

it.skipIf(process.platform === "win32")("declines a launcher that would undo isolation or run other shell instructions", async () => {
  profiledBuild();
  writeFileSync(join(bin, "cursor-agent"), '#!/bin/sh\nexport GROK_HOME="$HOME/.work-profile"\necho ran >> "$HOME/calls"\nexec "$GROK_HOME/bin/${0##*/}" "$@"\n');
  expect(await checkSignIn("cursor-agent")).toMatchObject({ signedIn: null });
  expect(await grokLoginOffer("cursor-agent", "darwin")).toBeUndefined();
  expect(existsSync(log)).toBe(false);
});
