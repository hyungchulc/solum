import { randomBytes } from "node:crypto";
import { chmodSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";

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
 * - Local crash log: `<workspace>/recovery/crashes.jsonl`, at most the last 20 entries, each with a time, the kind, and
 *   the process id and start time of the run that did not end. It holds nothing the user wrote or named, no file path
 *   and no error text, so the user can read it and choose to send it (#170).
 *
 * Files are written atomically with mode 600 where the drive has modes. Reading never throws for a damaged file: a
 * damaged marker still counts as an unclean stop, and a damaged safe-mode file still keeps safe mode on.
 */

export const RECOVERY_FOLDER = "recovery";
export const SAFE_MODE_ENV = "SOLUM_SAFE_MODE";
/** How many entries the local crash log keeps. The oldest go first. */
export const CRASH_LOG_LIMIT = 20;

const SAFE_MODE_FILE = "safe-mode.json";
const RUN_FILE = "run.json";
const CRASH_LOG_FILE = "crashes.jsonl";

/** One daemon run that did not shut down cleanly. */
export interface CrashEntry {
  at: string;
  kind: "unclean_stop";
  pid?: number;
  startedAt?: string;
  safeMode?: boolean;
}

/** The marker of the daemon run that owns the workspace now, or of the last one that did not clean up. */
export interface RunRecord {
  pid: number;
  startedAt: string;
  safeMode: boolean;
  /** The run before this one did not shut down cleanly. */
  uncleanShutdown: boolean;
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
  source?: "environment" | "file";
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

const recoveryDir = (workspaceDir: string) => join(workspaceDir, RECOVERY_FOLDER);
const safeModeFile = (workspaceDir: string) => join(recoveryDir(workspaceDir), SAFE_MODE_FILE);
const runFile = (workspaceDir: string) => join(recoveryDir(workspaceDir), RUN_FILE);
const crashFile = (workspaceDir: string) => join(recoveryDir(workspaceDir), CRASH_LOG_FILE);

// One listener for the whole process, however many workspaces it has opened.
const activeRuns = new Map<string, number>();
let exitHookInstalled = false;

/** In one step, so a crash leaves the old file or the new one, never half of one. */
function writeAtomic(path: string, text: string) {
  const directory = dirname(path);
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const temporary = join(directory, `.${basename(path)}.${process.pid}.${randomBytes(4).toString("hex")}.new`);
  try {
    writeFileSync(temporary, text, { mode: 0o600, flag: "w" });
    try { chmodSync(temporary, 0o600); } catch { /* Checked by the mode above where the drive has modes. */ }
    renameSync(temporary, path);
  } finally {
    rmSync(temporary, { force: true });
  }
}

/** `exists` is true for a file that is there but cannot be read or holds something else than JSON. */
function readJsonObject(path: string): { exists: false } | { exists: true; value?: Record<string, unknown> } {
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ENOENT" ? { exists: false } : { exists: true };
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
  const requestedAt = file.exists && typeof file.value?.requestedAt === "string" ? file.value.requestedAt : undefined;
  if (envSafeMode(env)) return { on: true, source: "environment", ...(requestedAt && { requestedAt }) };
  // A file that is there counts also when its text is damaged: it was put there to keep the next start in safe mode.
  if (file.exists) return { on: true, source: "file", ...(requestedAt && { requestedAt }) };
  return { on: false };
}

/** Whether plugins and scheduled jobs are left out now. Cheap enough to ask before every check. */
export function isSafeMode(workspaceDir: string, env: NodeJS.ProcessEnv = process.env): boolean {
  return safeModeStatus(workspaceDir, env).on;
}

/** Turns safe mode on for the next start and the running one (`safe-mode.json`), or takes the request back. */
export function setSafeMode(workspaceDir: string, on: boolean, now = new Date()): SafeModeStatus {
  if (on) writeAtomic(safeModeFile(workspaceDir), JSON.stringify({ requestedAt: now.toISOString() }) + "\n");
  else rmSync(safeModeFile(workspaceDir), { force: true });
  return safeModeStatus(workspaceDir);
}

function readRunFile(workspaceDir: string): { exists: false } | { exists: true; value?: RunRecord } {
  const read = readJsonObject(runFile(workspaceDir));
  if (!read.exists) return { exists: false };
  const value = read.value;
  if (!value || typeof value.pid !== "number" || !Number.isInteger(value.pid) || value.pid <= 0
    || typeof value.startedAt !== "string" || typeof value.safeMode !== "boolean" || typeof value.uncleanShutdown !== "boolean") {
    return { exists: true };
  }
  return { exists: true, value: { pid: value.pid, startedAt: value.startedAt, safeMode: value.safeMode, uncleanShutdown: value.uncleanShutdown } };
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
  if (typeof entry.at !== "string" || entry.kind !== "unclean_stop") return undefined;
  const pid = typeof entry.pid === "number" && Number.isInteger(entry.pid) && entry.pid > 0 ? entry.pid : undefined;
  return {
    at: entry.at,
    kind: "unclean_stop",
    ...(pid !== undefined && { pid }),
    ...(typeof entry.startedAt === "string" && { startedAt: entry.startedAt }),
    ...(typeof entry.safeMode === "boolean" && { safeMode: entry.safeMode }),
  };
}

/** The entries of the local crash log, oldest first. Damaged lines are skipped. */
export function readCrashLog(workspaceDir: string): CrashEntry[] {
  let text: string;
  try {
    text = readFileSync(crashFile(workspaceDir), "utf8");
  } catch {
    return [];
  }
  return text.split("\n").flatMap((line) => {
    const entry = line.trim() ? parseCrash(line) : undefined;
    return entry ? [entry] : [];
  }).slice(-CRASH_LOG_LIMIT);
}

function appendCrash(workspaceDir: string, entry: CrashEntry) {
  const entries = [...readCrashLog(workspaceDir), entry].slice(-CRASH_LOG_LIMIT);
  writeAtomic(crashFile(workspaceDir), entries.map((item) => JSON.stringify(item)).join("\n") + "\n");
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
  const { pid = process.pid, now = new Date(), safeMode = isSafeMode(workspaceDir) } = options;
  const previous = readRunFile(workspaceDir);
  let uncleanShutdown = false;
  let previousRun: RunStart["previous"];
  if (previous.exists) {
    uncleanShutdown = true;
    const entry: CrashEntry = { at: now.toISOString(), kind: "unclean_stop" };
    if (previous.value) {
      previousRun = { pid: previous.value.pid, startedAt: previous.value.startedAt, safeMode: previous.value.safeMode };
      Object.assign(entry, previousRun);
    }
    appendCrash(workspaceDir, entry);
  }
  const record: RunRecord = { pid, startedAt: now.toISOString(), safeMode, uncleanShutdown };
  writeAtomic(runFile(workspaceDir), JSON.stringify(record) + "\n");
  trackActiveRun(workspaceDir, pid);
  return { uncleanShutdown, safeMode, ...(previousRun && { previous: previousRun }) };
}

/** Takes the run marker away when it belongs to `pid`. Another process's marker is left alone. */
export function endRun(workspaceDir: string, pid: number = process.pid): boolean {
  activeRuns.delete(workspaceDir);
  const current = readRunFile(workspaceDir);
  if (!current.exists || !current.value || current.value.pid !== pid) return false;
  rmSync(runFile(workspaceDir), { force: true });
  return true;
}

/** What the recovery screen and the doctor need to know: safe mode, an unclean stop, and the local crash log. */
export function recoveryStatus(workspaceDir: string, env: NodeJS.ProcessEnv = process.env): RecoveryStatus {
  const run = readRunFile(workspaceDir);
  const running = Boolean(run.exists && run.value && isAlive(run.value.pid));
  const uncleanShutdown = run.exists ? (running ? Boolean(run.value!.uncleanShutdown) : true) : false;
  return { safeMode: safeModeStatus(workspaceDir, env), running, uncleanShutdown, crashes: readCrashLog(workspaceDir) };
}
