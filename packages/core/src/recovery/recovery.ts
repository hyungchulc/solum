import { randomBytes } from "node:crypto";
import { chmodSync, closeSync, fstatSync, mkdirSync, openSync, readSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { replaceFileSync } from "../replaceFile.js";

/**
 * Crash recovery for the daemon of one workspace (#190).
 *
 * - Safe mode: while `<workspace>/recovery/safe-mode.json` exists or `SOLUM_SAFE_MODE` is set to a true value, the next
 *   start and the running daemon leave out memory plugins and scheduled jobs. Nothing is deleted or turned off for good:
 *   clearing the file (or the variable) brings both back.
 * - Unclean stop: a running daemon keeps `<workspace>/recovery/run.json` with its process id, when it started, whether it
 *   was in safe mode, and whether the run before it had ended badly. A clean exit (exit code 0) removes the marker. If
 *   the process is killed, crashes or exits with any other code, the marker stays; the next run records an
 *   `unclean_stop` entry in the local crash log and says so (`uncleanShutdown`).
 *   A run that was asked to end and did not manage in time (`noteQuit`) is no unclean stop.
 * - Local crash log: `<workspace>/recovery/crashes.jsonl`, at most the last 20 entries, each with a time, the kind, the
 *   process id and start time of the run that did not end, and the error that ended it when solumd could still note one
 *   (`errorLog.ts`): its kind and place in the code. It holds nothing the user wrote or named, no path of this computer
 *   and no error text, so the user can read it and choose to send it (#170).
 * - Two unclean stops within a few minutes (#724): the next run holds back what safe mode leaves out until the user has
 *   chosen, so that a plugin or a job that ends Solum at every start cannot do it again before the question is seen.
 *
 * Files are written atomically with mode 600 where the drive has modes. Reading never throws for a damaged file: a
 * damaged marker still counts as an unclean stop, and a damaged safe-mode file still keeps safe mode on.
 */

export const RECOVERY_FOLDER = "recovery";
export const SAFE_MODE_ENV = "SOLUM_SAFE_MODE";
/** How many entries the local crash log keeps. The oldest go first. */
export const CRASH_LOG_LIMIT = 20;
/** Two unclean stops this close to each other: the next start asks about safe mode before it loads anything. */
export const CRASH_LOOP_MS = 10 * 60_000;

const SAFE_MODE_FILE = "safe-mode.json";
const RUN_FILE = "run.json";
const CRASH_LOG_FILE = "crashes.jsonl";
/** The error that ended the run before. The app shows it when solumd could not start, and the next run takes it into the crash log. */
export const LAST_ERROR_FILE = "last-error.json";
/** A marker or safe-mode file is a few dozen bytes; anything larger is damaged and is not read into memory. */
const MAX_JSON_BYTES = 16 * 1024;
/** The crash log keeps 20 short lines; a larger file is read from its end only. */
const MAX_CRASH_LOG_BYTES = 64 * 1024;
/** A time this code writes (`Date#toISOString`); anything else in a marker or crash entry is not kept. */
const ISO_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/;

export const isoTime = (value: unknown): string | undefined =>
  typeof value === "string" && value.length <= 24 && ISO_TIME.test(value) && !Number.isNaN(Date.parse(value)) ? value : undefined;

/** What is kept of an error: never its message. See `errorLog.ts`. */
export interface ErrorPlace {
  /** The name of its class, such as TypeError. */
  kind: string;
  /** A fixed code of Node.js or the system, such as ENOENT. */
  code?: string;
  /** The file in Solum with its line and column, or `outside` for code that is not Solum's, such as a plugin. */
  place: string;
  version: string;
}

/** One daemon run that did not shut down cleanly. */
export interface CrashEntry {
  /** When the next start found it. */
  at: string;
  kind: "unclean_stop";
  pid?: number;
  startedAt?: string;
  /** The last moment at which that run is known to have been there. */
  stoppedAt?: string;
  safeMode?: boolean;
  /** Missing after a kill or a power cut, which leave no time to note anything. */
  reason?: ErrorPlace;
}

/** The marker of the daemon run that owns the workspace now, or of the last one that did not clean up. */
export interface RunRecord {
  pid: number;
  startedAt: string;
  safeMode: boolean;
  /** The run before this one did not shut down cleanly. */
  uncleanShutdown: boolean;
  /** Safe mode is on until the user has chosen, because of two unclean stops in a short time. */
  asking?: true;
  /** It was asked to end. */
  quit?: true;
  /** The run before was asked to end and did not manage in time, so something can have been cut off. */
  afterQuit?: true;
}

export interface RunStart {
  /** A previous run left its marker behind, so it did not shut down cleanly. */
  uncleanShutdown: boolean;
  safeMode: boolean;
  /** What the run before this one left behind, when its marker could be read. */
  previous?: { pid?: number; startedAt?: string; safeMode?: boolean };
}

export interface SafeModeStatus {
  on: boolean;
  /** `question`: until the user has chosen, see `CRASH_LOOP_MS`. */
  source?: "environment" | "file" | "question";
  /** When the file asked for safe mode, if it says. */
  requestedAt?: string;
}

export interface RecoveryStatus {
  safeMode: SafeModeStatus;
  /** The daemon that owns this workspace is running now. */
  running: boolean;
  /** The last run did not shut down cleanly: its marker is still there, or the current run began after such a run. */
  uncleanShutdown: boolean;
  crashes: CrashEntry[];
}

export const recoveryDir = (workspaceDir: string) => join(workspaceDir, RECOVERY_FOLDER);
const safeModeFile = (workspaceDir: string) => join(recoveryDir(workspaceDir), SAFE_MODE_FILE);
const runFile = (workspaceDir: string) => join(recoveryDir(workspaceDir), RUN_FILE);
const crashFile = (workspaceDir: string) => join(recoveryDir(workspaceDir), CRASH_LOG_FILE);

// One listener for the whole process, however many workspaces it has opened.
const activeRuns = new Map<string, number>();
let exitHookInstalled = false;

/** In one step, so a crash leaves the old file or the new one, never half of one. */
export function writeAtomic(path: string, text: string) {
  const directory = dirname(path);
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const temporary = join(directory, `.${basename(path)}.${process.pid}.${randomBytes(4).toString("hex")}.new`);
  try {
    writeFileSync(temporary, text, { mode: 0o600, flag: "w" });
    try { chmodSync(temporary, 0o600); } catch { /* Checked by the mode above where the drive has modes. */ }
    replaceFileSync(temporary, path);
  } finally {
    rmSync(temporary, { force: true });
  }
}

/** `exists` is true for a file that is there but cannot be read, is too large, or holds something else than JSON. */
export function readJsonObject(path: string): { exists: false } | { exists: true; value?: Record<string, unknown> } {
  let handle: number;
  try {
    handle = openSync(path, "r");
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ENOENT" ? { exists: false } : { exists: true };
  }
  let text: string;
  try {
    // One byte more than allowed tells a larger file apart without reading the whole of it.
    const buffer = Buffer.alloc(MAX_JSON_BYTES + 1);
    let size = 0, read = 0;
    while (size < buffer.length && (read = readSync(handle, buffer, size, buffer.length - size, null)) > 0) size += read;
    if (size > MAX_JSON_BYTES) return { exists: true };
    text = buffer.subarray(0, size).toString("utf8");
  } catch {
    return { exists: true };
  } finally {
    closeSync(handle);
  }
  try {
    const value = JSON.parse(text) as unknown;
    return typeof value === "object" && value !== null && !Array.isArray(value)
      ? { exists: true, value: value as Record<string, unknown> }
      : { exists: true };
  } catch {
    return { exists: true };
  }
}

function envSafeMode(env: NodeJS.ProcessEnv): boolean {
  const value = env[SAFE_MODE_ENV]?.trim().toLowerCase();
  return value === "1" || value === "true" || value === "yes" || value === "on";
}

/** Whether safe mode is on for this workspace, and why. `SOLUM_SAFE_MODE` wins over the file. */
export function safeModeStatus(workspaceDir: string, env: NodeJS.ProcessEnv = process.env): SafeModeStatus {
  const file = readJsonObject(safeModeFile(workspaceDir));
  const requestedAt = file.exists ? isoTime(file.value?.requestedAt) : undefined;
  if (envSafeMode(env)) return { on: true, source: "environment", ...(requestedAt && { requestedAt }) };
  // A file that is there counts also when its text is damaged: it was put there to keep the next start in safe mode.
  if (file.exists) return { on: true, source: "file", ...(requestedAt && { requestedAt }) };
  const run = readRunFile(workspaceDir);
  if (run.exists && run.value?.asking) return { on: true, source: "question" };
  return { on: false };
}

/** Whether plugins and scheduled jobs are left out now. Cheap enough to ask before every check. */
export function isSafeMode(workspaceDir: string, env: NodeJS.ProcessEnv = process.env): boolean {
  return safeModeStatus(workspaceDir, env).on;
}

/** Turns safe mode on for the next start and the running one (`safe-mode.json`), or takes the request back. Both answer the question. */
export function setSafeMode(workspaceDir: string, on: boolean, now = new Date()): SafeModeStatus {
  if (on) writeAtomic(safeModeFile(workspaceDir), JSON.stringify({ requestedAt: now.toISOString() }) + "\n");
  else rmSync(safeModeFile(workspaceDir), { force: true });
  const run = readRunFile(workspaceDir);
  if (run.exists && run.value?.asking) {
    const { asking: _, ...rest } = run.value;
    writeAtomic(runFile(workspaceDir), JSON.stringify({ ...rest, safeMode: on }) + "\n");
  }
  return safeModeStatus(workspaceDir);
}

function readRunFile(workspaceDir: string): { exists: false } | { exists: true; value?: RunRecord } {
  const read = readJsonObject(runFile(workspaceDir));
  if (!read.exists) return { exists: false };
  const value = read.value;
  const startedAt = isoTime(value?.startedAt);
  if (!value || typeof value.pid !== "number" || !Number.isInteger(value.pid) || value.pid <= 0
    || !startedAt || typeof value.safeMode !== "boolean" || typeof value.uncleanShutdown !== "boolean") {
    // A marker with a missing or made-up start time is damaged: nothing from it is copied into the crash log.
    return { exists: true };
  }
  return {
    exists: true,
    value: {
      pid: value.pid, startedAt, safeMode: value.safeMode, uncleanShutdown: value.uncleanShutdown,
      ...(value.asking === true && { asking: true as const }), ...(value.quit === true && { quit: true as const }), ...(value.afterQuit === true && { afterQuit: true as const }),
    },
  };
}

/** The marker of this process, when it is the daemon of the workspace. */
export function thisRun(workspaceDir: string): RunRecord | undefined {
  const run = readRunFile(workspaceDir);
  return run.exists && run.value?.pid === process.pid ? run.value : undefined;
}

/** Says that this run is still there, by the time of its marker, so that the next start knows about when it stopped. */
export function keepAlive(workspaceDir: string, now = new Date()): void {
  try { utimesSync(runFile(workspaceDir), now, now); } catch { /* Only the time is less exact then. */ }
}

/** This run was asked to end, by the app or the system. If it is ended by force because that takes long, nothing has crashed. */
export function noteQuit(workspaceDir: string): void {
  const run = thisRun(workspaceDir);
  if (run && !run.quit) writeAtomic(runFile(workspaceDir), JSON.stringify({ ...run, quit: true }) + "\n");
}

const KIND = /^[A-Z][A-Za-z0-9]{0,59}$/, CODE = /^[A-Z][A-Z0-9_]{1,59}$/, VERSION = /^\d+\.\d+\.\d+(?:-[\w.]{1,30})?$/;
/** A file in Solum with its line and column, or the name of a part. Never an absolute path, and nothing with a space in it. */
const PLACE = /^(?!.*\.\.)[A-Za-z0-9_$][\w$./-]{0,119}(?::\d{1,7}){0,2}$/;

/** Only these fields, each of a fixed form, whatever a file or a caller holds. */
export function errorPlace(value: unknown): ErrorPlace | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const { kind, code, place, version } = value as Record<string, unknown>;
  if (typeof kind !== "string" || !KIND.test(kind) || typeof place !== "string" || !PLACE.test(place) || typeof version !== "string" || !VERSION.test(version)) return undefined;
  return { kind, ...(typeof code === "string" && CODE.test(code) && { code }), place, version };
}

function isAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // Someone else's process still exists; only being gone means the daemon is gone.
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

function parseCrash(line: string): CrashEntry | undefined {
  let value: unknown;
  try { value = JSON.parse(line); } catch { return undefined; }
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  const entry = value as Record<string, unknown>;
  const at = isoTime(entry.at), startedAt = isoTime(entry.startedAt), stoppedAt = isoTime(entry.stoppedAt), reason = errorPlace(entry.reason);
  if (!at || entry.kind !== "unclean_stop") return undefined;
  const pid = typeof entry.pid === "number" && Number.isInteger(entry.pid) && entry.pid > 0 ? entry.pid : undefined;
  return {
    at,
    kind: "unclean_stop",
    ...(pid !== undefined && { pid }),
    ...(startedAt !== undefined && { startedAt }),
    ...(stoppedAt !== undefined && { stoppedAt }),
    ...(typeof entry.safeMode === "boolean" && { safeMode: entry.safeMode }),
    ...(reason && { reason }),
  };
}

/** The lines at the end of a log, at most `MAX_CRASH_LOG_BYTES`, so a huge file is never read into memory. */
export function readTail(path: string): string[] {
  let handle: number;
  try {
    handle = openSync(path, "r");
  } catch {
    return [];
  }
  try {
    const size = fstatSync(handle).size;
    const length = Math.min(size, MAX_CRASH_LOG_BYTES);
    const start = size - length;
    const buffer = Buffer.alloc(length);
    let offset = 0;
    while (offset < length) {
      const read = readSync(handle, buffer, offset, length - offset, start + offset);
      if (read <= 0) break;
      offset += read;
    }
    const lines = buffer.subarray(0, offset).toString("utf8").split("\n");
    // When only the end was read, its first line may begin in the middle of an entry.
    if (start > 0) lines.shift();
    return lines;
  } catch {
    return [];
  } finally {
    closeSync(handle);
  }
}

/** The entries of the local crash log, oldest first. Damaged lines are skipped. */
export function readCrashLog(workspaceDir: string): CrashEntry[] {
  return readTail(crashFile(workspaceDir)).flatMap((line) => {
    const entry = line.trim() ? parseCrash(line) : undefined;
    return entry ? [entry] : [];
  }).slice(-CRASH_LOG_LIMIT);
}

function appendCrash(workspaceDir: string, entry: CrashEntry) {
  const entries = [...readCrashLog(workspaceDir), entry].slice(-CRASH_LOG_LIMIT);
  writeAtomic(crashFile(workspaceDir), entries.map((item) => JSON.stringify(item)).join("\n") + "\n");
}

/** The error that ended a run, from the file that the run has left. */
function lastError(workspaceDir: string): (ErrorPlace & { at: string }) | undefined {
  const read = readJsonObject(join(recoveryDir(workspaceDir), LAST_ERROR_FILE)), error = read.exists ? errorPlace(read.value) : undefined;
  const at = read.exists ? isoTime(read.value?.at) : undefined;
  return error && at ? { ...error, at } : undefined;
}

/** Windows can give a file a time that its clock only says a moment later. */
const CLOCK_MS = 1000;

/** When a run was there last. The time of a marker that came from somewhere else says nothing. */
function lastSeen(workspaceDir: string, startedAt: string | undefined, now: Date): string | undefined {
  try {
    const at = statSync(runFile(workspaceDir)).mtime.getTime(), seen = new Date(Math.min(at, now.getTime())).toISOString();
    return startedAt && seen >= startedAt && at <= now.getTime() + CLOCK_MS ? seen : undefined;
  } catch {
    return undefined;
  }
}

/** Whether these two stops are so close to each other that the same thing may be at work. */
function isLoop(before: CrashEntry | undefined, entry: CrashEntry): boolean {
  const at = ({ stoppedAt, at }: CrashEntry) => Date.parse(stoppedAt ?? at);
  return !!before && Math.abs(at(entry) - at(before)) <= CRASH_LOOP_MS;
}

/** Removes the local crash log. */
export function clearCrashLog(workspaceDir: string): void {
  rmSync(crashFile(workspaceDir), { force: true });
}

function trackActiveRun(workspaceDir: string, pid: number) {
  activeRuns.set(workspaceDir, pid);
  if (exitHookInstalled) return;
  exitHookInstalled = true;
  // A clean exit (code 0) takes the marker away. A kill, a crash or a failed start leaves it for the next start to see.
  process.once("exit", (code) => {
    if (code !== 0) return;
    for (const [dir, runPid] of activeRuns) {
      try { endRun(dir, runPid); } catch { /* The next start reports the run that was not cleaned. */ }
    }
  });
}

/**
 * Marks the workspace as owned by a running daemon. When a marker from an earlier run is still there, that run did not
 * shut down cleanly: a crash entry is added to the local log and the returned status says so. Call it only after the
 * workspace is owned (the daemon's single-owner lock), and `endRun` or a clean process exit takes the marker away.
 */
export function beginRun(workspaceDir: string, options: { pid?: number; now?: Date; safeMode?: boolean } = {}): RunStart {
  const { pid = process.pid, now = new Date() } = options;
  const previous = readRunFile(workspaceDir), afterQuit = previous.exists && previous.value?.quit === true, error = lastError(workspaceDir);
  // The question of the run before is over with it. Whether it is asked again is decided below.
  const asked = safeModeStatus(workspaceDir), safeMode = options.safeMode ?? (asked.on && asked.source !== "question");
  let uncleanShutdown = false, asking = false;
  let previousRun: RunStart["previous"];
  if (previous.exists && !afterQuit) {
    uncleanShutdown = true;
    const entry: CrashEntry = { at: now.toISOString(), kind: "unclean_stop" };
    if (previous.value) {
      previousRun = { pid: previous.value.pid, startedAt: previous.value.startedAt, safeMode: previous.value.safeMode };
      const reason = error && error.at >= previous.value.startedAt ? error : undefined;
      const stoppedAt = reason?.at ?? lastSeen(workspaceDir, previous.value.startedAt, now);
      Object.assign(entry, previousRun, stoppedAt && { stoppedAt }, reason && { reason: errorPlace(reason) });
    }
    asking = !safeMode && isLoop(readCrashLog(workspaceDir).at(-1), entry);
    appendCrash(workspaceDir, entry);
  }
  rmSync(join(recoveryDir(workspaceDir), LAST_ERROR_FILE), { force: true });
  const record: RunRecord = { pid, startedAt: now.toISOString(), safeMode: safeMode || asking, uncleanShutdown, ...(asking && { asking }), ...(afterQuit && { afterQuit }) };
  writeAtomic(runFile(workspaceDir), JSON.stringify(record) + "\n");
  trackActiveRun(workspaceDir, pid);
  return { uncleanShutdown, safeMode: record.safeMode, ...(previousRun && { previous: previousRun }) };
}

/**
 * Takes the run marker away when it belongs to `pid`. Another process's marker is left alone, and so is this
 * process's clean-exit tracking: a no-op for a pid that is not the marker's must not stop the marker being removed
 * when this process exits cleanly.
 */
export function endRun(workspaceDir: string, pid: number = process.pid): boolean {
  const current = readRunFile(workspaceDir);
  if (!current.exists || !current.value || current.value.pid !== pid) return false;
  rmSync(runFile(workspaceDir), { force: true });
  if (activeRuns.get(workspaceDir) === pid) activeRuns.delete(workspaceDir);
  return true;
}

/** What the recovery screen and the doctor need to know: safe mode, an unclean stop, and the local crash log. */
export function recoveryStatus(workspaceDir: string, env: NodeJS.ProcessEnv = process.env): RecoveryStatus {
  const run = readRunFile(workspaceDir);
  const running = Boolean(run.exists && run.value && isAlive(run.value.pid));
  const uncleanShutdown = run.exists ? (running ? Boolean(run.value!.uncleanShutdown) : !run.value?.quit) : false;
  return { safeMode: safeModeStatus(workspaceDir, env), running, uncleanShutdown, crashes: readCrashLog(workspaceDir) };
}
