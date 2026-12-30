import { existsSync, rmSync } from "node:fs";
import { constants } from "node:os";
import { dirname, isAbsolute, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { errorPlace, isoTime, LAST_ERROR_FILE, readTail, recoveryDir, writeAtomic, type ErrorPlace } from "./recovery.js";

/**
 * solumd's own errors, in `<workspace>/recovery/errors.jsonl` (#724). They go to the output of solumd too, but the app keeps nothing of
 * that. Of each error there is only the kind, the place in Solum's code and the version: never its message, because that can hold a
 * title, a path or a key. An error that comes again is counted and not written again.
 */
const ERROR_LOG_FILE = "errors.jsonl";
/** How many different errors are kept. The ones that came last stay. */
export const ERROR_LOG_LIMIT = 50;

export interface ErrorEntry extends ErrorPlace {
  /** The last time. */
  at: string;
  count: number;
  /** It came from the window of the app, not from solumd. */
  from?: "app";
  /** It ended solumd. */
  fatal?: true;
}

const errorFile = (workspaceDir: string) => join(recoveryDir(workspaceDir), ERROR_LOG_FILE);
/** The folder of this package, as it is in the repository and in the app. */
const CORE = join(dirname(fileURLToPath(import.meta.url)), "../..");

function parse(line: string): ErrorEntry | undefined {
  let value: Record<string, unknown> | null;
  try { value = JSON.parse(line) as Record<string, unknown> | null; } catch { return undefined; }
  const error = errorPlace(value), at = isoTime(value?.at), count = value?.count;
  if (!error || !at || typeof count !== "number" || !Number.isSafeInteger(count) || count < 1) return undefined;
  return { at, ...error, count, ...(value!.from === "app" && { from: "app" as const }), ...(value!.fatal === true && { fatal: true as const }) };
}

/** Oldest first. Damaged lines are skipped. */
export function readErrorLog(workspaceDir: string): ErrorEntry[] {
  return readTail(errorFile(workspaceDir)).flatMap((line) => {
    const entry = line.trim() ? parse(line) : undefined;
    return entry ? [entry] : [];
  }).slice(-ERROR_LOG_LIMIT);
}

export function clearErrorLog(workspaceDir: string): void {
  for (const file of [ERROR_LOG_FILE, LAST_ERROR_FILE]) rmSync(join(recoveryDir(workspaceDir), file), { force: true });
}

/** False when it is not of the fixed form, and then nothing is written. An error that ends solumd is also what the next start and the app look at. */
export function noteError(workspaceDir: string, error: ErrorPlace & Pick<ErrorEntry, "from" | "fatal">, { now = new Date(), times = 1 } = {}): boolean {
  const checked = errorPlace(error), at = now.toISOString();
  if (!checked) return false;
  const same = (entry: ErrorEntry) => entry.kind === checked.kind && entry.code === checked.code && entry.place === checked.place && entry.version === checked.version
    && entry.from === error.from && entry.fatal === error.fatal;
  const entries = readErrorLog(workspaceDir), before = entries.find(same);
  const entry: ErrorEntry = { at, ...checked, count: (before?.count ?? 0) + times, ...(error.from && { from: error.from }), ...(error.fatal && { fatal: error.fatal }) };
  if (error.fatal) writeAtomic(join(recoveryDir(workspaceDir), LAST_ERROR_FILE), JSON.stringify({ at, ...checked }) + "\n");
  writeAtomic(errorFile(workspaceDir), [...entries.filter((other) => other !== before), entry].slice(-ERROR_LOG_LIMIT).map((item) => JSON.stringify(item)).join("\n") + "\n");
  return true;
}

/** `file` as the name of a part of Solum with the way from there, and undefined for a file that is not Solum's. */
function inSolum(file: string, parts: Record<string, string>): string | undefined {
  for (const [name, dir] of Object.entries(parts)) {
    const way = relative(dir, file);
    if (way && !way.startsWith("..") && !isAbsolute(way) && existsSync(file)) return [name, ...way.split(sep)].join("/");
  }
  return undefined;
}

/**
 * Where an error comes from: the first line of its stack that is a file. The message stands above the stack and can look like a line of
 * it, so it is cut off first, only the lines at the end count, and a file has to be there.
 */
function placeOf(error: Error, parts: Record<string, string>): string {
  const stack = typeof error.stack === "string" ? error.stack : "", message = typeof error.message === "string" ? error.message : "";
  const from = message ? stack.indexOf(message) : -1;
  const lines = (from < 0 ? stack : stack.slice(from + message.length)).trimEnd().split("\n").reverse();
  const end = lines.findIndex((line) => !/^\s+at /.test(line)), frames = lines.slice(0, end < 0 ? lines.length : end).reverse();
  for (const frame of frames) {
    const [, file, line, column] = /[\s(]((?:file:\/\/)?(?:\/|[A-Za-z]:[\\/]).*):(\d+):(\d+)\)?$/.exec(frame) ?? [];
    // Such as node:fs, or a function without a place.
    if (!file) continue;
    let path = file;
    try { if (file.startsWith("file:")) path = fileURLToPath(file.replace(/\?.*$/, "")); } catch { return "outside"; }
    const own = inSolum(path, parts);
    return own ? `${own}:${line}:${column}` : "outside";
  }
  return frames.length ? "node" : "unknown";
}

/** What may be kept of an error. `parts` are the folders of Solum's own code beside this package, by their names. */
export function describeError(error: unknown, parts: Record<string, string> = {}): Omit<ErrorPlace, "version"> {
  if (!(error instanceof Error)) return { kind: "NotAnError", place: "unknown" };
  // The name of the class is from the code. `name` can be set to anything. A class of a plugin can have any name too, so there only the ones that JavaScript has count.
  const name = error.constructor?.name, code: unknown = (error as NodeJS.ErrnoException).code, place = placeOf(error, { core: CORE, ...parts });
  const known = typeof name === "string" && /^[A-Z][A-Za-z0-9]{0,59}$/.test(name) && (place !== "outside" || Object.hasOwn(globalThis, name));
  return {
    kind: known ? name : "Error",
    ...(typeof code === "string" && (Object.hasOwn(constants.errno, code) || /^ERR_[A-Z0-9_]{1,55}$/.test(code)) && { code }),
    place,
  };
}
