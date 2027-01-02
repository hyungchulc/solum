import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, delimiter, dirname, join, relative } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { runnable } from "../../../scripts/testing/stand-in.mjs";
import { openMcp } from "./adapters/mcpSession.js";
import { findExecutable } from "./models/catalogProcess.js";
import { endTree, inGroup } from "./processTree.js";
import { askInstalled, quoteForPrompt, readShim, startOf, startProgram, type Disk } from "./startProgram.js";

/** What npm writes beside each other for a script of Node, by the ending of the file. `to` is its place from there, with `/`. */
function npmShims(to: string): Record<"" | ".cmd" | ".ps1", string> {
  return {
    "": `#!/bin/sh
basedir=$(dirname "$(echo "$0" | sed -e 's,\\\\,/,g')")

case \`uname\` in
    *CYGWIN*|*MINGW*|*MSYS*)
        if command -v cygpath > /dev/null 2>&1; then
            basedir=\`cygpath -w "$basedir"\`
        fi
    ;;
esac

if [ -x "$basedir/node" ]; then
  exec "$basedir/node"  "$basedir/${to}" "$@"
else 
  exec node  "$basedir/${to}" "$@"
fi
`,
    ".cmd": `@ECHO off
GOTO start
:find_dp0
SET dp0=%~dp0
EXIT /b
:start
SETLOCAL
CALL :find_dp0

IF EXIST "%dp0%\\node.exe" (
  SET "_prog=%dp0%\\node.exe"
) ELSE (
  SET "_prog=node"
  SET PATHEXT=%PATHEXT:;.JS;=;%
)

endLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\\${to.replaceAll("/", "\\")}" %*
`.replaceAll("\n", "\r\n"),
    ".ps1": `#!/usr/bin/env pwsh
$basedir=Split-Path $MyInvocation.MyCommand.Definition -Parent

$exe=""
if ($PSVersionTable.PSVersion -lt "6.0" -or $IsWindows) {
  # Fix case when both the Windows and Linux builds of Node
  # are installed in the same directory
  $exe=".exe"
}
$ret=0
if (Test-Path "$basedir/node$exe") {
  # Support pipeline input
  if ($MyInvocation.ExpectingInput) {
    $input | & "$basedir/node$exe"  "$basedir/${to}" $args
  } else {
    & "$basedir/node$exe"  "$basedir/${to}" $args
  }
  $ret=$LASTEXITCODE
} else {
  # Support pipeline input
  if ($MyInvocation.ExpectingInput) {
    $input | & "node$exe"  "$basedir/${to}" $args
  } else {
    & "node$exe"  "$basedir/${to}" $args
  }
  $ret=$LASTEXITCODE
}
exit $ret
`,
  };
}

/** Installs a program of JavaScript as npm does it: one file with `#!` on macOS and Linux, and on Windows three small ones that lead to it. */
function install(path: string, script: string): void {
  if (process.platform !== "win32") return void runnable(path, `#!${process.execPath}\n${script}`);
  const place = join(dirname(path), "node_modules", basename(path));
  mkdirSync(place, { recursive: true }); writeFileSync(join(place, "cli.js"), `#!/usr/bin/env node\n${script}`);
  for (const [ending, text] of Object.entries(npmShims(`node_modules/${basename(path)}/cli.js`))) writeFileSync(path + ending, text);
}

const shim = (to: string) => npmShims(to)[".cmd"], NPM = "C:\\Users\\민수\\AppData\\Roaming\\npm", NODE = "C:\\Program Files\\nodejs";
/** What npm and pnpm wrote before, and Corepack still does. */
const OLDER = `@IF EXIST "%~dp0\\node.exe" (\r\n  "%~dp0\\node.exe"  "%~dp0\\..\\dist\\pnpm.js" %*\r\n) ELSE (\r\n  @SETLOCAL\r\n  @SET PATHEXT=%PATHEXT:;.JS;=;%\r\n  node  "%~dp0\\..\\dist\\pnpm.js" %*\r\n)`;
/** The file that comes with Node. */
const NPX = `:: Created by npm, please don't edit manually.
@ECHO OFF

SETLOCAL

SET "NODE_EXE=%~dp0\\node.exe"
IF NOT EXIST "%NODE_EXE%" (
  SET "NODE_EXE=node"
)

SET "NPM_PREFIX_JS=%~dp0\\node_modules\\npm\\bin\\npm-prefix.js"
SET "NPX_CLI_JS=%~dp0\\node_modules\\npm\\bin\\npx-cli.js"
FOR /F "delims=" %%F IN ('CALL "%NODE_EXE%" "%NPM_PREFIX_JS%"') DO (
  SET "NPM_PREFIX_NPX_CLI_JS=%%F\\node_modules\\npm\\bin\\npx-cli.js"
)
IF EXIST "%NPM_PREFIX_NPX_CLI_JS%" (
  SET "NPX_CLI_JS=%NPM_PREFIX_NPX_CLI_JS%"
)

"%NODE_EXE%" "%NPX_CLI_JS%" %*
`.replaceAll("\n", "\r\n");
/** Some people write their own. */
const OWN = '@echo off\r\nset PATH=D:\\python;%PATH%\r\npython "%~dp0\\tool.py" %*\r\n';

describe("a .cmd of npm", () => {
  it("says what it starts", () => {
    expect(readShim(shim("node_modules/@openai/codex/bin/codex.js"))).toEqual({ to: "node_modules\\@openai\\codex\\bin\\codex.js", node: true, flags: [] });
    expect(readShim(OLDER)).toEqual({ to: "..\\dist\\pnpm.js", node: true, flags: [] });
    expect(readShim(NPX)).toEqual({ to: "node_modules\\npm\\bin\\npx-cli.js", node: true, flags: [] });
    // From a first line like `#!/usr/bin/env -S node --no-warnings`.
    expect(readShim(shim("a.js").replace('"%_prog%"  ', '"%_prog%" --no-warnings --max-old-space-size=4096 '))).toEqual({ to: "a.js", node: true, flags: ["--no-warnings", "--max-old-space-size=4096"] });
    // A program, not a script.
    const lines = shim("x").split("\r\n"), program = [...lines.slice(0, 8), '"%dp0%\\node_modules\\claude\\claude.exe"   %*', ""].join("\r\n");
    expect(readShim(program)).toEqual({ to: "node_modules\\claude\\claude.exe", node: false, flags: [] });
    expect(readShim(program.replace("claude.exe", "claude.py"))).toBeUndefined();
  });

  it("is not taken for one when a single line of it is another", () => {
    const text = shim("a.js");
    for (const other of ["", OWN, text.replaceAll("node", "bash"), text.replace("SETLOCAL\r\n", "SETLOCAL\r\nSET NODE_OPTIONS=--require evil.js\r\n"), text.replace("SETLOCAL\r\n", "SETLOCAL\r\n@SET A=1\r\n"), text + "del x\r\n", text.replace(" %*", " extra %*"),
      text.replace(" %*", ""), text + text.split("\r\n").at(-2)!.replace("a.js", "b.js"), text.replace("a.js", "%APPDATA%\\a.js"), text.replace(" %*", " %* & calc"), NPX.replaceAll('"%NODE_EXE%" "%NPX_CLI_JS%" %*', "calc"), NPX.replace('SET "NPX_CLI_JS=%~dp0', 'SET "NPX_CLI_JS=C:')])
      expect(readShim(other), other).toBeUndefined();
  });
});

/** A made-up disk of Windows. */
const disk = (files: Record<string, string>): Disk => ({ isFile: (path) => path in files, read: (path) => files[path]! });
const env = { Path: `C:\\Windows\\System32;${NODE};"${NPM}";relative;.`, PATHEXT: ".COM;.EXE;.BAT;.CMD;.JS" };
const start = (command: string, files: Record<string, string>, args: string[] = [], more = {}) => startOf(command, args, { platform: "win32", env, disk: disk(files), own: "D:\\Solum\\node.exe", ...more });
const TOLD = ['& | ^ % " !', "one\ntwo", "한국어 %PATH%", '{"tools":{"exclude":["*"]}}', "", "C:\\dir\\", "--flag=$(x) `y`"];

describe("on Windows", () => {
  it("starts what a .cmd of npm names, with every argument as it is, and never the prompt", () => {
    const cmd = `${NPM}\\codex.CMD`, script = `${NPM}\\node_modules\\codex\\cli.js`, files = { [cmd]: shim("node_modules/codex/cli.js") };
    expect(start("codex", { ...files, [`${NODE}\\node.exe`]: "" }, TOLD)).toEqual({ file: `${NODE}\\node.exe`, args: [script, ...TOLD] });
    // Also by its whole path, which is how one that was looked up before is started.
    expect(start(cmd, { ...files, [`${NODE}\\node.exe`]: "" })).toEqual({ file: `${NODE}\\node.exe`, args: [script] });
    // As in the file itself: first the Node beside it. Without any, the one that runs Solum.
    expect(start("codex", { ...files, [`${NODE}\\node.exe`]: "", [`${NPM}\\node.exe`]: "" }).file).toBe(`${NPM}\\node.exe`);
    expect(start("codex", files).file).toBe("D:\\Solum\\node.exe");
  });

  it("preserves Codex metadata, modern and legacy search modes through the npm launcher", () => {
    const cmd = NPM + "\\codex.CMD", script = NPM + "\\node_modules\\@openai\\codex\\bin\\codex.js";
    const files = { [cmd]: shim("node_modules/@openai/codex/bin/codex.js"), [NODE + "\\node.exe"]: "" };
    for (const args of [["--version"], ["exec", "--help"], ...["disabled", "live"].flatMap((mode) => [
      ["exec", "--sandbox", "read-only", "--web-search", mode, "-"],
      ["exec", "--sandbox", "read-only", "-c", 'web_search="' + mode + '"', "-"],
    ])]) expect(start(cmd, files, args)).toEqual({ file: NODE + "\\node.exe", args: [script, ...args] });
  });

  it("finds npx, which a tool server is mostly given with, beside Node", () => {
    const files = { [`${NODE}\\npx.CMD`]: NPX, [`${NODE}\\npx.cmd`]: NPX, [`${NODE}\\node.exe`]: "" }, script = `${NODE}\\node_modules\\npm\\bin\\npx-cli.js`;
    for (const name of ["npx", "npx.cmd"]) expect(start(name, files, ["-y", "a-server"])).toEqual({ file: `${NODE}\\node.exe`, args: [script, "-y", "a-server"] });
  });

  it("takes a program before a script, and none from the folder where it is to run", () => {
    expect(start("codex", { [`C:\\Windows\\System32\\codex.CMD`]: OWN, [`${NPM}\\codex.EXE`]: "" }, ["x"])).toEqual({ file: `${NPM}\\codex.EXE`, args: ["x"] });
    expect(start("codex", { "codex.EXE": "", "relative\\codex.EXE": "", ".\\codex.EXE": "" }, ["x"])).toEqual({ file: "codex", args: ["x"] });
    expect(start("C:\\tools\\it", { "C:\\tools\\it.EXE": "" })).toEqual({ file: "C:\\tools\\it.EXE", args: [] });
  });

  it("gives any other script to the prompt with every argument in quotes, and nothing that it could not hand on", () => {
    const files = { [`${NPM}\\own.CMD`]: OWN };
    expect(start("own", files, ["--about", 'a "b" & c', "50%"])).toMatchObject({
      args: ["/e:on", "/v:off", "/d", "/s", "/c", `""${NPM}\\own.CMD" "--about" "a ""b"" & c" "50%%cd:~,%""`], windowsVerbatimArguments: true,
    });
    for (const text of ["one\ntwo", "one\rtwo", "one\0two"]) expect(() => start("own", files, [text])).toThrow(/only the command prompt can start/);
    // What the user has written goes there in no case.
    expect(() => start("own", files, ["harmless"], { texts: true })).toThrow(/does not hand your text to that/);
    expect(start("own", { [`${NPM}\\own.CMD`]: shim("own.js") }, ["harmless"], { texts: true }).args).toEqual([`${NPM}\\own.js`, "harmless"]);
  });

  it("puts a word in quotes so that none of its own ends them", () => {
    expect(["", "a b", 'say "hi"', "C:\\x\\", 'x\\"y', "%PATH%", "a&b|c<d>e^f!g"].map(quoteForPrompt)).toEqual(['""', '"a b"', '"say ""hi"""', '"C:\\x\\\\"', '"x\\\\""y"', '"%%cd:~,%PATH%%cd:~,%"', '"a&b|c<d>e^f!g"']);
  });
});

it("changes nothing on macOS and Linux", () => {
  for (const platform of ["darwin", "linux"] as const) expect(startOf("codex", TOLD, { platform, disk: disk({}), texts: true })).toEqual({ file: "codex", args: TOLD });
});

describe("a stand-in that is installed as npm does it", () => {
  let dir: string;
  beforeEach(() => { dir = realpathSync(mkdtempSync(join(tmpdir(), "solum-start-"))); });
  afterEach(() => { rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); });
  const place = () => ({ ...process.env, PATH: [dir, process.env.PATH].join(delimiter) });
  const ask = (args: string[], options: Parameters<typeof askInstalled>[2] = {}) => new Promise<{ error: Error | null; stdout: string }>((done) => askInstalled("made-up", args, { env: place(), ...options }, (error, stdout) => done({ error, stdout })));

  it("is found, answers, and gets every argument unchanged", async () => {
    install(join(dir, "made-up"), "console.log(JSON.stringify(process.argv.slice(2)))");
    const { error, stdout } = await ask(TOLD);
    expect(error).toBeNull(); expect(JSON.parse(stdout)).toEqual(TOLD);
    const path = await findExecutable("made-up", place()), child = startProgram(path!, TOLD, { stdio: ["ignore", "pipe", "ignore"] });
    let said = ""; child.stdout.setEncoding("utf8").on("data", (part: string) => { said += part; });
    await new Promise((over) => child.once("close", over));
    expect(JSON.parse(said)).toEqual(TOLD);
  });

  /** It starts a second program that says for as long as it lives that it does. */
  const BUSY = () => `const fs = require("node:fs"); require("node:child_process").spawn(process.execPath, ["-e", ${JSON.stringify(`const fs = require("node:fs"); setInterval(() => fs.writeFileSync(${JSON.stringify(join(dir, "alive"))}, String(Date.now())), 50); setTimeout(() => process.exit(), 30_000)`)}], { stdio: "ignore" }); setInterval(() => {}, 1000);`;
  const until = async (is: () => boolean) => { for (const end = Date.now() + 10_000; !is();) { if (Date.now() > end) throw Error("It took too long."); await new Promise((next) => setTimeout(next, 25)); } };
  const isQuiet = async () => { const last = readFileSync(join(dir, "alive"), "utf8"); await new Promise((next) => setTimeout(next, 600)); return readFileSync(join(dir, "alive"), "utf8") === last; };

  it("ends within five seconds together with what it has started", async () => {
    install(join(dir, "made-up"), BUSY());
    const child = startProgram("made-up", [], { env: place(), detached: inGroup(), stdio: "ignore" }), over = new Promise((done) => child.once("close", done));
    await until(() => existsSync(join(dir, "alive")));
    const began = Date.now(); endTree(child); await over;
    expect(Date.now() - began).toBeLessThan(5000); expect(await isQuiet()).toBe(true);
  });

  // On macOS and Linux a short question ends alone, as it always did: `execFile` makes no group.
  it.runIf(process.platform === "win32").each(["its time is over", "it is called off"])("ends with it on Windows when %s", async (why) => {
    install(join(dir, "made-up"), BUSY());
    const off = new AbortController(), asked = ask([], why === "it is called off" ? { signal: off.signal } : { timeout: 3000 });
    await until(() => existsSync(join(dir, "alive"))); off.abort();
    expect((await asked).error).toBeTruthy(); expect(await isQuiet()).toBe(true);
  });

  /** The least that a tool server says. Its one tool has the name that it was started with. */
  const SERVER = `require("node:readline").createInterface({ input: process.stdin }).on("line", (line) => {
    const { id, method } = JSON.parse(line), say = (more) => console.log(JSON.stringify({ jsonrpc: "2.0", id, ...more }));
    if (method === "initialize") say({ result: { protocolVersion: "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "made-up", version: "1" } } });
    else if (method === "tools/list") say({ result: { tools: [{ name: process.argv[2], inputSchema: { type: "object" } }] } });
    else if (id !== undefined) say({ error: { code: -32601, message: "Method not found" } });
  });`;
  const tools = async (command: string[], env: Record<string, string>) => {
    const session = await openMcp({ command, env }, AbortSignal.timeout(25_000));
    try { return session.tools.map(({ name }) => name); } finally { session.close(); }
  };

  it("connects as a tool server, by its name and through npx", async () => {
    install(join(dir, "made-up"), SERVER);
    expect(await tools(["made-up", "look"], { PATH: place().PATH })).toEqual(["look"]);
    // The npx that is here, with a package of this folder. It has nothing to fetch, and may not.
    const pack = join(dir, "package"); mkdirSync(pack);
    writeFileSync(join(pack, "package.json"), JSON.stringify({ name: "made-up-server", version: "1.0.0", bin: "cli.js" })); writeFileSync(join(pack, "cli.js"), `#!/usr/bin/env node\n${SERVER}`);
    expect(await tools(["npx", "-y", "--offline", pack, "look"], { npm_config_cache: join(dir, "cache"), npm_config_update_notifier: "false" })).toEqual(["look"]);
  });
});

it("is how every program of the user is started", () => {
  const root = join(import.meta.dirname, "../../.."), files = ["packages/core/src", "packages/daemon/src"].flatMap((folder) => readdirSync(join(root, folder), { recursive: true, encoding: "utf8" }).map((name) => join(root, folder, name)))
    .filter((path) => path.endsWith(".ts") && !/\.test\.ts$|\.testPrograms?\.ts$/.test(path));
  const direct = files.filter((path) => /["'](?:node:)?child_process["']/.test(readFileSync(path, "utf8"))).map((path) => relative(root, path).replaceAll("\\", "/")).sort();
  // Each of these starts something with its whole path, or the Node that runs Solum, and nothing that the user has installed.
  expect(direct).toEqual([
    // Tailscale, inside the small program that outlives solumd. It has the whole path, and on Windows it is never a script.
    "packages/core/src/adapters/funnel.ts", "packages/core/src/adapters/portKeeper.ts",
    // The Node that runs Solum, for plugins.
    "packages/core/src/appPlugins/enforcement.ts", "packages/core/src/appPlugins/process.ts",
    // A program that a developer names for a measurement. It does not run on Windows.
    "packages/core/src/benchmarks/answerAdapter.ts",
    // Programs of macOS, Linux and Windows themselves. And Apple's model, which a helper of the Mac app asks.
    "packages/core/src/connectors/automation.ts", "packages/core/src/db/workspaceFilesystem.ts", "packages/core/src/models/appleModel.ts", "packages/core/src/onboarding/windowsPath.ts", "packages/core/src/processTree.ts",
    "packages/core/src/scheduler/keepAwake.ts", "packages/core/src/scheduler/windowsZone.ts", "packages/core/src/security/passwordGate.ts",
    "packages/core/src/security/windowsAcl.ts", "packages/core/src/security/windowsSignature.ts", "packages/core/src/startProgram.ts", "packages/core/src/timeline/pictureStorage.ts", "packages/daemon/src/devicesAwake.ts",
    // Helpers that come with the Mac app, and between them a program of the system again.
    "packages/daemon/src/helperRun.ts", "packages/daemon/src/homeNetwork.ts", "packages/daemon/src/nativeCaptureOwner.ts", "packages/daemon/src/nativeMeetingOwner.ts", "packages/daemon/src/nativeSpeechOwner.ts",
    // afconvert of macOS.
    "packages/daemon/src/spokenNotes.ts",
  ]);
});
