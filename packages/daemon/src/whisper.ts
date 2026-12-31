import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { closeSync, lstatSync, readFileSync, readSync, realpathSync } from "node:fs";
import { lstat, realpath } from "node:fs/promises";
import { constants, setPriority, userInfo } from "node:os";
import { posix, win32 } from "node:path";
import { endTree, inGroup, openPlain, openPlainSync, READ_NOW } from "@solum/core";

/**
 * whisper.cpp, where the system has no speech recognition that Solum can use. Solum brings no copy of it: it looks for the program that
 * somebody has installed, and only reads files for that. Nothing of it is started before the user has seen the whole path and said yes to that
 * file. The program gets one sound file and one model, and writes what it heard into a file
 * beside them. https://github.com/ggml-org/whisper.cpp/tree/master/examples/cli
 */
export interface WhereWhisper { platform: NodeJS.Platform; home: string; env: NodeJS.ProcessEnv }

/** Older versions call it `main`, which anything can be called. */
const NAMES = ["whisper-cli", "main"] as const;

/** Where Solum asks people to put it who take the program from its makers. */
export function whisperFolder({ platform, home, env }: WhereWhisper): string {
  if (platform !== "win32") return posix.join(home, ".local", "share", "whisper.cpp");
  const local = env.LOCALAPPDATA;
  return win32.join(local && win32.isAbsolute(local) ? local : win32.join(home, "AppData", "Local"), "Programs", "whisper.cpp");
}

/** Every file that could be it, the best first: `whisper-cli` in each place, and the old name only after all of these. `unpacked` are the folders in the folder above, since an archive often brings one of its own. */
export function whisperPlaces(where: WhereWhisper, unpacked: readonly string[] = []): string[] {
  const { platform, home, env } = where, windows = platform === "win32", { join, isAbsolute, delimiter } = windows ? win32 : posix;
  const path = (env.PATH ?? env.Path ?? "").split(delimiter).map((folder) => windows ? folder.trim().replace(/^"(.*)"$/, "$1") : folder).filter(isAbsolute);
  // As the archive of the makers and a build from the source lay it out.
  const built = (folder: string) => [folder, ...(windows ? [join(folder, "Release"), join(folder, "build", "bin", "Release")] : []), join(folder, "bin"), join(folder, "build", "bin")];
  const programs = [env.ProgramFiles, env["ProgramFiles(x86)"]].filter((folder) => folder !== undefined && isAbsolute(folder)) as string[];
  const usual = windows
    ? [whisperFolder(where), ...unpacked.map((name) => join(whisperFolder(where), name)), ...programs.map((folder) => join(folder, "whisper.cpp")), join(home, "whisper.cpp")].flatMap(built)
    : [join(home, ".local", "bin"), "/opt/homebrew/bin", "/home/linuxbrew/.linuxbrew/bin", "/usr/local/bin", "/usr/bin", ...[whisperFolder(where), ...unpacked.map((name) => join(whisperFolder(where), name)), "/opt/whisper.cpp", join(home, "whisper.cpp")].flatMap(built)];
  return [...new Set(NAMES.flatMap((name) => [...path, ...usual].map((folder) => join(folder, windows ? `${name}.exe` : name))))];
}

/** Only what the program needs to run: no key, no token, no proxy and nothing of Solum. */
export function whisperEnvironment({ platform, env }: Pick<WhereWhisper, "platform" | "env">): NodeJS.ProcessEnv {
  const names = platform === "win32" ? ["SystemRoot", "SystemDrive", "windir", "TEMP", "TMP", "ProgramData", "NUMBER_OF_PROCESSORS", "PROCESSOR_ARCHITECTURE"] : ["TMPDIR", "LD_LIBRARY_PATH", "LANG", "LC_ALL"];
  // The libraries of a graphics card are found by the PATH on Windows.
  const path = env.PATH ?? env.Path ?? (platform === "win32" ? undefined : "/usr/bin:/bin");
  return Object.fromEntries([...names.map((name) => [name, env[name]]), ["PATH", path]].filter(([, value]) => value !== undefined));
}

/** A file that could be it, and what it was when it was read. `digest` is the SHA-256 of all of it, and `key` tells without reading it again that it is still the same. */
export interface FoundWhisper { path: string; key: string; digest: string }
/** One that the user has said yes to. */
export interface WhisperProgram extends FoundWhisper { /** Newer versions can leave out "[music]" and work without the graphics card. */ quiet: boolean; noGpu: boolean }
const keyOf = ({ dev, ino, size, mtimeNs, ctimeNs, mode }: { [K in "dev" | "ino" | "size" | "mtimeNs" | "ctimeNs" | "mode"]: bigint }) => [dev, ino, size, mtimeNs, ctimeNs, mode].join(":");
export function sameFile(path: string, key: string): boolean {
  try { return realpathSync(path) === path && keyOf(lstatSync(path, { bigint: true })) === key; } catch { return false; }
}
export async function keyOfFile(path: string): Promise<string> { return keyOf(await lstat(path, { bigint: true })); }

/** A file or folder on the way to a program that somebody else could change. `unsure`: nobody can say who can. */
export interface OpenPlace { open: string; unsure?: true }
/** Whether a group is only this user, as Linux makes one for each user with the same name, and lets it write by default. */
export function isOwnGroup(gid: number, me: { uid: number; name: string }, groups: string, users: string): boolean {
  const all = groups.split("\n").map((line) => line.split(":")).filter((of) => Number(of[2]) === gid && of.length > 3);
  return !!all.length && all.every(([name, , , members]) => name === me.name && members!.split(",").every((one) => !one || one === me.name))
    && users.split("\n").map((line) => line.split(":")).every((of) => of.length < 4 || Number(of[3]) !== gid || Number(of[2]) === me.uid);
}
/** Members of this group of macOS can become root, and Homebrew lets it write into its folders. */
const MAC_ADMINS = 80;
function mayWriteToo(gid: number, platform: NodeJS.Platform, uid: number): boolean {
  if (platform === "darwin") return gid === MAC_ADMINS;
  try { return isOwnGroup(gid, { uid, name: userInfo().username }, readFileSync("/etc/group", "utf8"), readFileSync("/etc/passwd", "utf8")); } catch { return false; }
}
/**
 * The nearest file or folder on the way to `path`, a real path, that somebody else could change, and with it what would be started. Only the
 * system and this user may own any of it. A shared folder such as /tmp, where everybody may only touch what is theirs, counts as open when
 * the program is right in it, but not further up. Windows has no such bits, and Node does not say who has which rights there. By default
 * only this user and administrators can write to the folder of the user and to those for programs. Of every other place nobody knows.
 */
export function openPlace(path: string, { platform, home, env }: WhereWhisper, uid = process.getuid?.() ?? -1): OpenPlace | undefined {
  if (platform === "win32") {
    const own = [home, env.ProgramFiles, env["ProgramFiles(x86)"]].filter((folder) => folder !== undefined && win32.isAbsolute(folder)).map((folder) => { try { return realpathSync.native(folder!); } catch { return folder!; } });
    const inside = (folder: string) => { const rest = win32.relative(folder, path); return !!rest && !win32.isAbsolute(rest) && !/^\.\.(?:\\|$)/.test(rest); };
    return own.some(inside) ? undefined : { open: win32.dirname(path), unsure: true };
  }
  try {
    for (let at = path, up = 0; ; at = posix.dirname(at), up++) {
      const { uid: owner, gid, mode } = lstatSync(at), shared = up > 1 && !!(mode & 0o1000);
      if (owner !== 0 && owner !== uid || !shared && (mode & 0o002 || mode & 0o020 && !mayWriteToo(gid, platform, uid))) return { open: at };
      if (at === posix.dirname(at)) return undefined;
    }
  } catch { return { open: path, unsure: true }; }
}

/** All of it, read once. Undefined when it changes meanwhile, or is no file that could be it. */
export async function readProgram(path: string, { platform }: Pick<WhereWhisper, "platform">, known?: FoundWhisper): Promise<FoundWhisper | undefined> {
  try {
    const info = await lstat(path, { bigint: true }), key = keyOf(info);
    if (await realpath(path) !== path || !info.isFile() || info.size > MOST_PROGRAM || platform !== "win32" && !(info.mode & 0o111n)) return undefined;
    if (known?.path === path && known.key === key) return known;
    const file = await openPlain(path, READ_NOW), hash = createHash("sha256"), buffer = Buffer.alloc(CHUNK);
    try { for (let at = 0; ;) { const { bytesRead } = await file.read(buffer, 0, CHUNK, at); if (!bytesRead) break; hash.update(buffer.subarray(0, bytesRead)); at += bytesRead; } } finally { await file.close(); }
    return sameFile(path, key) ? { path, key, digest: hash.digest("hex") } : undefined;
  } catch { return undefined; }
}

const MARKS = ["--output-json", "ggml-base.en.bin"], CHUNK = 1024 * 1024, MOST_PROGRAM = 512 * 1024 * 1024;
/** Whether the words of whisper.cpp's own help are in the file. Without them, a program that is only called `main` is no news. */
export function readsLikeWhisper(path: string): boolean {
  const file = openPlainSync(path, READ_NOW), left = new Set(MARKS), buffer = Buffer.alloc(CHUNK + 64);
  try {
    for (let at = 0, kept = 0; at < MOST_PROGRAM && left.size;) {
      const read = readSync(file, buffer, kept, CHUNK, at);
      if (!read) break;
      const now = buffer.subarray(0, kept + read);
      for (const mark of left) if (now.includes(mark)) left.delete(mark);
      at += read; kept = Math.min(64, now.length);
      buffer.copy(buffer, 0, now.length - kept, now.length);
    }
    return !left.size;
  } finally { closeSync(file); }
}

/** The only way in which it is started, also for its help. Whoever calls this has the user's yes to this very file. */
const start = ({ path }: FoundWhisper, args: readonly string[], where: WhereWhisper, cwd: string, stdio: "ignore" | ["ignore", "pipe", "pipe"]) =>
  spawn(path, args, { cwd, env: whisperEnvironment(where), stdio, windowsHide: true, detached: inGroup() });

const HELP_MS = 15_000, HELP_BYTES = 64 * 1024;
/** What it says of itself with `-h`. It gets no file and no model. */
function helpOf(program: FoundWhisper, where: WhereWhisper, cwd: string): Promise<string> {
  return new Promise((resolve) => {
    let said = "";
    try {
      const child = start(program, ["-h"], where, cwd, ["ignore", "pipe", "pipe"]);
      const end = () => endTree(child), last = () => endTree(child, { atExit: true }), timer = setTimeout(end, HELP_MS), done = (what: string) => { clearTimeout(timer); process.removeListener("exit", last); resolve(what); };
      process.once("exit", last);
      // Which of the two it is depends on the version.
      for (const stream of [child.stdout!, child.stderr!]) stream.setEncoding("utf8").on("data", (part: string) => { said += part; if (said.length > HELP_BYTES) { said = ""; end(); } });
      child.once("error", () => done(""));
      child.once("close", () => done(said));
    } catch { resolve(""); }
  });
}
const NEEDED = ["--output-json", "--output-file", "--no-prints", "--language", "--model", "--file"];
export function fromHelp(said: string): Pick<WhisperProgram, "quiet" | "noGpu"> | undefined {
  const has = (option: string) => new RegExp(`(?:^|[\\s,])${option}(?![\\w-])`, "m").test(said);
  return NEEDED.every(has) ? { quiet: has("--suppress-nst"), noGpu: has("--no-gpu") } : undefined;
}

/** What it can do, or nothing when it is not whisper.cpp or too old. Starts it, so only after the yes. */
export async function askWhisper(program: FoundWhisper, where: WhereWhisper, cwd: string): Promise<WhisperProgram | undefined> {
  if (!sameFile(program.path, program.key) || openPlace(program.path, where)) return undefined;
  const can = fromHelp(await helpOf(program, where, cwd));
  return can && sameFile(program.path, program.key) ? { ...program, ...can } : undefined;
}

/** What is at the places, by its files alone. Starts nothing. `found` is the first one that could be used, and the two others only when there is none. */
export interface WhisperLook { found?: FoundWhisper; /** It was started after a yes, and was no use. */ unusable?: string; refused?: { path: string } & OpenPlace }
export async function findWhisper(where: WhereWhisper, places = whisperPlaces(where), { known, useless }: { known?: FoundWhisper; useless?: ReadonlyMap<string, string> } = {}): Promise<WhisperLook> {
  const look: WhisperLook = {}, seen = new Set<string>();
  for (const place of places) {
    try {
      const path = await realpath(place), info = await lstat(path, { bigint: true });
      if (seen.has(path) || !info.isFile() || where.platform !== "win32" && !(info.mode & 0o111n)) continue;
      seen.add(path);
      if (/[\\/]main(?:\.exe)?$/i.test(place) && !readsLikeWhisper(path)) continue;
      const open = openPlace(path, where);
      if (open) { look.refused ??= { path, ...open }; continue; }
      if (useless?.get(path) === keyOf(info)) { look.unusable ??= path; continue; }
      const found = await readProgram(path, where, known);
      if (found) return { found };
    } catch { /* Not there, or not for us. */ }
  }
  return look;
}

/** What whisper.cpp calls the languages that it knows. */
const LANGUAGES = new Set("en zh de es ru ko fr ja pt tr pl ca nl ar sv it id hi fi vi he uk el ms cs ro da hu ta no th ur hr bg lt la mi ml cy sk te fa lv bn sr az sl kn et mk br eu is hy ne mn bs kk sq sw gl mr pa si km sn yo so af oc ka be tg sd gu am yi lo uz fo ht ps tk nn mt sa lb my bo tl mg as tt haw ln ha ba jw su yue".split(" "));
const CALLED: Record<string, string> = { nb: "no", fil: "tl", iw: "he", jv: "jw", cmn: "zh" };
/** "ko-KR" is "ko" there. Nothing for one that it does not know. */
export function whisperLanguage(tag: string): string | undefined {
  if (tag === "auto") return tag;
  const [first = ""] = tag.toLowerCase().split("-"), name = CALLED[first] ?? first;
  return LANGUAGES.has(name) ? name : undefined;
}

/** What the file with the words is called. whisper.cpp adds the ending itself. */
export const WORDS_FILE = "words.json";
/**
 * The names of the files are given as they are seen from the folder in which it is started. On Windows whisper.cpp gets its arguments in the
 * old code page of the system, where a name in Hangul may not exist, and these have none: the folders of Solum are all in ASCII from there.
 * Undefined for a name that would not arrive.
 */
export function whisperArguments({ platform, cwd, sound, model, language, program, slow }: { platform: NodeJS.Platform; cwd: string; sound: string; model: string; language: string; program: Pick<WhisperProgram, "quiet" | "noGpu">; /** Without the graphics card. */ slow?: boolean }): string[] | undefined {
  const { relative } = platform === "win32" ? win32 : posix, files = [relative(cwd, sound), relative(cwd, model)] as const;
  if (files.some((file) => !file || file.startsWith("-") || platform === "win32" && !/^[\x20-\x7e]+$/.test(file))) return undefined;
  return ["-m", files[1], "-f", files[0], "-l", language, "-oj", "-of", WORDS_FILE.replace(/\.json$/, ""), "-np", ...(program.quiet ? ["-sns"] : []), ...(slow && program.noGpu ? ["-ng"] : [])];
}

export interface HeardPart { from: number; text: string }
/** Only a mark of the model for something that is no speech, such as [BLANK_AUDIO], (음악) or ♪. */
const NO_SPEECH = /^(?:[\s♪♫*.…-]|\[[^\]]*\]|\([^)]*\)|（[^）]*）|【[^】]*】)*$/u;
/**
 * The JSON of `-oj`: `transcription` has a part for each piece of speech, with `offsets` in milliseconds and `text`. whisper.cpp writes line
 * breaks into its texts as they are, which JSON does not allow, and can cut a letter of several bytes in two at the end of a part.
 */
export function heardParts(raw: Buffer): HeardPart[] | undefined {
  try {
    const text = new TextDecoder("utf-8").decode(raw).replace(/[\x00-\x1f]/g, " "), parts = (JSON.parse(text) as { transcription?: unknown } | null)?.transcription;
    if (!Array.isArray(parts)) return undefined;
    return parts.flatMap((part: { offsets?: { from?: unknown }; text?: unknown }) => {
      const from = part.offsets?.from;
      if (typeof part.text !== "string" || typeof from !== "number" || !Number.isSafeInteger(from) || from < 0) throw new Error("part");
      const words = part.text.replace(/\ufffd/g, "").replace(/\s+/gu, " ").trim();
      return NO_SPEECH.test(words) ? [] : [{ from, text: words }];
    });
  } catch { return undefined; }
}

/** A line begins at least this long after the one before. */
const LINE_MS = 3000;
/** Lines with the time in the whole recording. Each is later than the one before and inside its piece, and what is said too close to another goes into its line. */
export function linesOf(parts: readonly HeardPart[], start: number, length: number, apart = LINE_MS): { ms: number; text: string }[] {
  const lines: { ms: number; text: string }[] = [];
  for (const { from, text } of parts) {
    const ms = start + Math.min(from, Math.max(0, length - 1)), last = lines.at(-1);
    if (last && ms < last.ms + apart) last.text += ` ${text}`;
    else lines.push({ ms, text });
  }
  return lines;
}

/** How long one piece of at most a minute may take on a slow computer. */
export const WHISPER_PIECE_MS = 10 * 60_000;
export interface WhisperRun {
  program: WhisperProgram; where: WhereWhisper; cwd: string; args: readonly string[]; timeoutMs: number;
  /** Asked again and again. False ends it. */
  ready: () => boolean; abort: AbortSignal;
  /** Before it can have read anything of the sound for long. Throwing ends it. */
  told?: (pid: number) => void;
}
/** Runs it, and ends it with everything that it has started. `over` comes only after it is gone. It keeps nothing of what it prints: that can hold words and paths. */
export function runWhisper({ program, where, cwd, args, timeoutMs, ready, abort, told }: WhisperRun): { over: Promise<{ how: "ended"; code: number | null } | { how: "stopped" | "timedOut" | "unstartable" }>; stop: () => void } {
  let stop = () => {};
  const over = new Promise<Awaited<ReturnType<typeof runWhisper>["over"]>>((resolve) => {
    if (abort.aborted || !ready()) { resolve({ how: "stopped" }); return; }
    const child = (() => { try { return start(program, args, where, cwd, "ignore"); } catch { return undefined; } })();
    if (!child) { resolve({ how: "unstartable" }); return; }
    let ended: "stopped" | "timedOut" | undefined;
    const end = (how: "stopped" | "timedOut") => { ended ??= how; if (child.exitCode === null && child.signalCode === null) endTree(child); };
    stop = () => end("stopped");
    const last = () => endTree(child, { atExit: true }), aborted = () => end("stopped");
    const timer = setTimeout(() => end("timedOut"), timeoutMs), poll = setInterval(() => { if (!ready()) end("stopped"); }, 250);
    abort.addEventListener("abort", aborted, { once: true }); process.once("exit", last);
    const done = () => { clearTimeout(timer); clearInterval(poll); abort.removeEventListener("abort", aborted); process.removeListener("exit", last); };
    child.once("error", () => { if (child.pid === undefined) { done(); resolve({ how: "unstartable" }); } });
    child.once("close", (code) => { done(); resolve(ended ? { how: ended } : { how: "ended", code }); });
    if (child.pid === undefined) return;
    try { told?.(child.pid); } catch { end("stopped"); }
    // It takes all that it gets for minutes, and somebody works here.
    try { setPriority(child.pid, constants.priority.PRIORITY_BELOW_NORMAL); } catch { /* It is over already, or may not. */ }
  });
  return { over, stop: () => stop() };
}
