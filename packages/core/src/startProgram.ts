import { execFile, spawn, type ChildProcess, type ExecFileException, type ExecFileOptionsWithStringEncoding, type SpawnOptions } from "node:child_process";
import { readFileSync, statSync } from "node:fs";
import { win32 } from "node:path";
import { isWindowsScript, programNames } from "./models/commandFiles.js";
import { endTree, systemTool } from "./processTree.js";
import { told } from "./texts.js";

/**
 * The one way in which Solum starts a program that the user has installed: an AI, a tool server, `forest`, `tailscale`. On macOS and Linux
 * it is `spawn` and `execFile`. On Windows npm installs a `.cmd` file for a command, which Node refuses to start (CVE-2024-27980). All that
 * npm writes have one form and say which script Node has to run, so Solum reads that and starts Node itself, and no command prompt ever
 * sees an argument. Only another `.cmd` goes through the prompt (#758).
 */
export interface Start { file: string; args: string[]; windowsVerbatimArguments?: true }

/** What is looked at on the disk. Tests give their own, because Linux has no such paths. */
export interface Disk { isFile(path: string): boolean; read(path: string): string }
const LONGEST = 16 * 1024;
const DISK: Disk = {
  isFile: (path) => { try { return statSync(path).isFile(); } catch { return false; } },
  // One that is longer was written by somebody else.
  read: (path) => statSync(path).size < LONGEST ? readFileSync(path, "utf8") : "",
};

/** Windows does not tell `Path` from `PATH`, and a copy of the environment does. */
const valueOf = (env: NodeJS.ProcessEnv, name: string) => env[name] ?? Object.entries(env).find(([key, value]) => value !== undefined && key.toUpperCase() === name)?.[1];

/** The file behind a name. Never one in the folder where the program is to run, although Windows itself would look there first. */
function findOnWindows(command: string, env: NodeJS.ProcessEnv, disk: Disk): string | undefined {
  const rounds = /\.(?:exe|com|cmd|bat)$/i.test(command) ? [[command]] : programNames(command, "win32", valueOf(env, "PATHEXT"));
  const folders = /[\\/:]/.test(command) ? [""] : (valueOf(env, "PATH") ?? "").split(win32.delimiter).map((folder) => folder.replace(/^"(.*)"$/, "$1")).filter((folder) => win32.isAbsolute(folder));
  for (const names of rounds) for (const folder of folders) for (const name of names) {
    const path = folder ? win32.join(folder, name) : name;
    if (disk.isFile(path)) return path;
  }
}

/** The lines of npm's form around the one that starts something, in small letters and without the `@` of older versions. */
const AROUND = new Set([
  "", "echo off", "goto start", ":find_dp0", "set dp0=%dp0%", "exit /b", ":start", "setlocal", "call :find_dp0", 'if exist "%dp0%\\node.exe" (', 'set "_prog=%dp0%\\node.exe"', ") else (",
  'set "_prog=node"', "set pathext=%pathext:;.js;=;%", ")",
]);
const STARTS = /^(?:endlocal & goto #_undefined_# 2>nul \|\| title %comspec% & )?("%_prog%"|"%dp0%\\node\.exe"|node)?((?:\s+--?[a-z][\w=.:,-]*)*)\s*"%dp0%\\([^"%*?<>|]+)"\s+%\*$/i;

export interface Shim { /** From the folder of the file. */ to: string; /** Whether Node runs it, and with what in front. */ node: boolean; flags: string[] }

/** What a `.cmd` of npm starts. Undefined as soon as one line is another one than npm writes, because it could do anything. */
export function readShim(text: string): Shim | undefined {
  const lines = text.split(/\r?\n/).map((line) => line.trim().replace(/^@/, "").replaceAll(/%~dp0/gi, "%dp0%"));
  // The two that come with Node, npm and npx, are written by hand. A newer npm that they would look for is left out: this one works too.
  if (/^:: Created by npm\b/.test(lines[0]!)) {
    const name = lines.map((line) => /^"%NODE_EXE%" "%(\w+)%" %\*$/.exec(line)?.[1]).find(Boolean);
    const to = name && lines.map((line) => /^SET "(\w+)=%dp0%\\([^"%]+\.js)"$/.exec(line)).find((set) => set?.[1] === name)?.[2];
    return to ? { to, node: true, flags: [] } : undefined;
  }
  let shim: Shim | undefined;
  for (const line of lines) {
    if (AROUND.has(line.toLowerCase())) continue;
    const [, node, flags = "", to] = STARTS.exec(line) ?? [];
    if (!to || !node && !/\.(?:exe|com)$/i.test(to)) return undefined;
    const next = { to, node: !!node, flags: flags.trim().split(/\s+/).filter(Boolean) };
    if (shim && JSON.stringify(shim) !== JSON.stringify(next)) return undefined;
    shim = next;
  }
  return shim;
}

/**
 * One word for the command prompt and for the program behind it, as the standard library of Rust does it since CVE-2024-24576. Everything
 * stands in quotes, where `& | < > ^` mean nothing, and a quote is written twice, so that it closes nothing. A `%` gets an empty variable
 * behind it, so that no name between two of them is ever put in.
 */
export function quoteForPrompt(word: string): string {
  return `"${word.replace(/(\\*)("|$)/g, (_, slashes: string, end: string) => slashes + slashes + (end && '""')).replaceAll("%", "%%cd:~,%")}"`;
}

/** What is really started for a program and its arguments. `texts` says that one of them can be the user's own text. */
export function startOf(command: string, args: readonly string[], { env = process.env, platform = process.platform, disk = DISK, own = process.execPath, texts = false }: {
  env?: NodeJS.ProcessEnv; platform?: NodeJS.Platform; disk?: Disk; own?: string; texts?: boolean;
} = {}): Start {
  if (platform !== "win32") return { file: command, args: [...args] };
  const file = findOnWindows(command, env, disk);
  // Then it is not there, and the start says so itself.
  if (!file || !isWindowsScript(file, platform)) return { file: file ?? command, args: [...args] };
  const folder = win32.dirname(file), shim = readShim(disk.read(file));
  if (shim) {
    const to = win32.join(folder, shim.to);
    if (!shim.node) return { file: to, args: [...args] };
    // In the order of the file itself. Where a terminal would find no Node, the one that runs Solum does it.
    const beside = win32.join(folder, "node.exe"), node = disk.isFile(beside) ? beside : findOnWindows("node.exe", env, disk) ?? own;
    return { file: node, args: [...shim.flags, to, ...args] };
  }
  // The prompt ends at a line break, and there is no way to write one.
  if (texts || [file, ...args].some((word) => /[\r\n\0]/.test(word))) throw told(Error, "On Windows, {program} is a script that only the command prompt can start, and Solum does not hand your text to that. Install the program itself from its maker.", { program: win32.basename(file) });
  // `/v:off` keeps the prompt from reading `!`, and `/d` from running what the user has set up for every prompt.
  return { file: systemTool("cmd.exe") ?? "cmd.exe", args: ["/e:on", "/v:off", "/d", "/s", "/c", `"${[file, ...args].map(quoteForPrompt).join(" ")}"`], windowsVerbatimArguments: true };
}

const stoppedBy = (signal: AbortSignal) => Object.assign(new Error("The operation was aborted"), { name: "AbortError", code: "ABORT_ERR", cause: signal.reason });

/**
 * `spawn`, for a program of the user. Whoever ends it early takes `endTree`, not `kill`, so that nothing it has started goes on. On Windows
 * it throws at once when the file is no program, where the other systems report an `error` a moment later.
 */
export const startProgram = ((command: string, args: readonly string[], options: SpawnOptions = {}): ChildProcess => {
  const { file, args: words, ...how } = startOf(command, args, { env: options.env });
  return spawn(file, words, { ...options, ...how });
}) as typeof spawn;

type Asked = (error: ExecFileException | null, stdout: string, stderr: string) => void;
/** `execFile`, for a short question to a program of the user. On Windows it ends with all that it has started, also after its time. */
export function askInstalled(command: string, args: readonly string[], { texts, ...options }: Partial<ExecFileOptionsWithStringEncoding> & { texts?: boolean }, answer: Asked): void {
  let start: Start;
  try { start = startOf(command, args, { env: options.env, texts }); } catch (error) { return void process.nextTick(answer, error, "", ""); }
  const { file, args: words, ...how } = start;
  if (process.platform !== "win32") return void execFile(file, words, { ...options, encoding: "utf8" }, answer);
  const { timeout, signal, killSignal: _, ...rest } = options;
  if (signal?.aborted) return void process.nextTick(answer, stoppedBy(signal), "", "");
  let why: Error | undefined, child: ChildProcess;
  // Windows throws at once when the file is no program, and the other systems say it in the answer.
  try {
    child = execFile(file, words, { ...rest, ...how, encoding: "utf8" }, (error, stdout, stderr) => {
      clearTimeout(late); signal?.removeEventListener("abort", stop);
      answer(why ?? error, stdout, stderr);
    });
  } catch (error) { return void process.nextTick(answer, error, "", ""); }
  const end = (reason: Error) => { why ??= reason; endTree(child); };
  const stop = () => end(stoppedBy(signal!)), late = timeout ? setTimeout(() => end(Object.assign(new Error(`Command failed: ${file}`), { killed: true, signal: "SIGTERM" as const })), timeout) : undefined;
  signal?.addEventListener("abort", stop, { once: true });
}
