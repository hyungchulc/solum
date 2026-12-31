import { randomUUID } from "node:crypto";
import { readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { readErrorLog } from "../recovery/errorLog.js";
import { isoTime, readCrashLog, readTail, writeAtomic } from "../recovery/recovery.js";
import {
  isTelemetryDay, TELEMETRY_MAX_CRASHES, TELEMETRY_MAX_CRASH_COUNT, TELEMETRY_MAX_HISTORY, TelemetryError, utcDay,
  validateTelemetryCrash, validateTelemetryPayload, type TelemetryCrashSummary, type TelemetryPayload,
} from "./schema.js";
import { scrubCrashLocation } from "./scrub.js";

// Local telemetry state of one workspace (#170, Slice 1):
//
//   <workspace>/telemetry/install.json   the random install ID and the day it was first seen (mode 600)
//   <workspace>/telemetry/crashes.jsonl  scrubbed crash summaries waiting locally, at most 20
//   <workspace>/telemetry/history.jsonl  payloads that actually left, with the time; at most 50
//
// None of it is a database table, so no export, sync or restore schema carries it, and nothing here leaves the
// computer. The install ID is a random UUID v4 made only after an explicit opt-in, never derived from a name, an
// account, a disk or the workspace path. Turning telemetry off removes all three files.

export const TELEMETRY_FOLDER = "telemetry";
const INSTALL_FILE = "install.json";
const CRASH_FILE = "crashes.jsonl";
const HISTORY_FILE = "history.jsonl";

export const telemetryDir = (workspaceDir: string): string => join(workspaceDir, TELEMETRY_FOLDER);
const installFile = (workspaceDir: string) => join(telemetryDir(workspaceDir), INSTALL_FILE);
const crashFile = (workspaceDir: string) => join(telemetryDir(workspaceDir), CRASH_FILE);
const historyFile = (workspaceDir: string) => join(telemetryDir(workspaceDir), HISTORY_FILE);

const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const INSTALL_KEYS = ["installId", "firstSeenDay", "createdAt"] as const;

export interface TelemetryInstall {
  /** A random UUID v4. */
  installId: string;
  /** UTC day (YYYY-MM-DD) the install was made. */
  firstSeenDay: string;
  createdAt: string;
}

/** Strict check of a stored or passed install record. Returns a clean copy, or throws. */
export function validateTelemetryInstall(input: unknown): TelemetryInstall {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new TelemetryError("The install record must be an object.");
  const record = input as Record<string, unknown>;
  const keys = Object.keys(record);
  if (keys.length !== INSTALL_KEYS.length || keys.some((key) => !(INSTALL_KEYS as readonly string[]).includes(key))) {
    throw new TelemetryError("The install record has fields it must not have.");
  }
  const { installId, firstSeenDay, createdAt } = record;
  if (typeof installId !== "string" || !UUID_V4.test(installId)) throw new TelemetryError("installId must be a random UUID v4.");
  if (!isTelemetryDay(firstSeenDay)) throw new TelemetryError("firstSeenDay must be a YYYY-MM-DD day.");
  const at = isoTime(createdAt);
  if (!at) throw new TelemetryError("createdAt must be an ISO time.");
  return { installId, firstSeenDay, createdAt: at };
}

export function readTelemetryInstall(workspaceDir: string): TelemetryInstall | null {
  try {
    return validateTelemetryInstall(JSON.parse(readFileSync(installFile(workspaceDir), "utf8")));
  } catch {
    return null;
  }
}

function newInstall(now: Date): TelemetryInstall {
  return { installId: randomUUID(), firstSeenDay: utcDay(now), createdAt: now.toISOString() };
}

/** The install record, made with a fresh random ID the first time. Only called after an explicit opt-in. */
export function ensureTelemetryInstall(workspaceDir: string, now = new Date()): TelemetryInstall {
  const existing = readTelemetryInstall(workspaceDir);
  if (existing) return existing;
  const install = newInstall(now);
  writeAtomic(installFile(workspaceDir), JSON.stringify(install) + "\n");
  return install;
}

/** A new random install ID in place of the old one. Callers check the consent gate first (`resetTelemetryInstallId`). */
export function replaceTelemetryInstall(workspaceDir: string, now = new Date()): TelemetryInstall {
  const install = newInstall(now);
  writeAtomic(installFile(workspaceDir), JSON.stringify(install) + "\n");
  return install;
}

/** Oldest first; damaged lines are skipped. */
export function readTelemetryCrashes(workspaceDir: string): TelemetryCrashSummary[] {
  return readTail(crashFile(workspaceDir)).flatMap((line) => {
    if (!line.trim()) return [];
    try {
      return [validateTelemetryCrash(JSON.parse(line))];
    } catch {
      return [];
    }
  }).slice(-TELEMETRY_MAX_CRASHES);
}

const sameCrash = (a: TelemetryCrashSummary, b: TelemetryCrashSummary) =>
  a.day === b.day && a.errorType === b.errorType && (a.code ?? "") === (b.code ?? "") && a.where === b.where && a.version === b.version && a.fatal === b.fatal;

/** Merges summaries that describe the same crash, adds their counts, and keeps the newest TELEMETRY_MAX_CRASHES. */
function mergeCrashes(existing: readonly TelemetryCrashSummary[], added: readonly TelemetryCrashSummary[]): TelemetryCrashSummary[] {
  const out: TelemetryCrashSummary[] = existing.map((item) => ({ ...item }));
  for (const item of added) {
    const found = out.find((other) => sameCrash(other, item));
    if (found) found.count = Math.min(TELEMETRY_MAX_CRASH_COUNT, found.count + item.count);
    else out.push({ ...item });
  }
  // Stable by day: the day is the first sort key and the order otherwise stays as it was added.
  return out.map((item, index) => [item, index] as const).sort(([a, ai], [b, bi]) => (a.day < b.day ? -1 : a.day > b.day ? 1 : ai - bi)).map(([item]) => item).slice(-TELEMETRY_MAX_CRASHES);
}

/**
 * Replaces the local crash summaries with exactly these, merged by what makes one crash the same; nothing that was
 * stored before stays on its own. Returns what the local store now holds. Harvesting reads the same recovery logs
 * again each time, so counting onto what is stored would count the same crash again for every opt-in (3 → 6 → 9);
 * the summaries are therefore the logs as they are now, never an addition to an earlier copy. An empty list removes
 * the file.
 */
export function storeTelemetryCrashes(workspaceDir: string, summaries: readonly TelemetryCrashSummary[]): TelemetryCrashSummary[] {
  const clean = summaries.map((item) => validateTelemetryCrash(item));
  const merged = mergeCrashes([], clean);
  if (!merged.length) {
    clearTelemetryCrashes(workspaceDir);
    return merged;
  }
  writeAtomic(crashFile(workspaceDir), merged.map((item) => JSON.stringify(item)).join("\n") + "\n");
  return merged;
}

/**
 * Takes the local crash log and error log of `recovery/` (which already hold only kinds, codes, scrubbed places and
 * versions — never an error message) and stores them as scrubbed crash summaries under `telemetry/crashes.jsonl`.
 * Nothing is sent: this is the local copy the preview shows before anything could leave.
 */
export function harvestLocalCrashes(workspaceDir: string, _now = new Date()): TelemetryCrashSummary[] {
  const crashes: TelemetryCrashSummary[] = [];
  for (const entry of readCrashLog(workspaceDir)) {
    const at = entry.stoppedAt ?? entry.at;
    const reason = entry.reason;
    try {
      crashes.push(validateTelemetryCrash({
        day: utcDay(new Date(at)),
        errorType: reason?.kind ?? "UncleanStop",
        ...(reason?.code && { code: reason.code }),
        where: scrubCrashLocation(reason?.place ?? "unknown"),
        count: 1,
        fatal: true,
        version: reason?.version ?? "unknown",
      }));
    } catch { /* A record that does not fit the allowlist is left out, never loosened. */ }
  }
  for (const entry of readErrorLog(workspaceDir)) {
    try {
      crashes.push(validateTelemetryCrash({
        day: utcDay(new Date(entry.at)),
        errorType: entry.kind,
        ...(entry.code && { code: entry.code }),
        where: scrubCrashLocation(entry.place),
        count: Math.min(TELEMETRY_MAX_CRASH_COUNT, entry.count),
        fatal: entry.fatal === true,
        version: entry.version,
      }));
    } catch { /* Same. */ }
  }
  return storeTelemetryCrashes(workspaceDir, crashes);
}

export function clearTelemetryCrashes(workspaceDir: string): void {
  rmSync(crashFile(workspaceDir), { force: true });
}

export interface TelemetryHistoryEntry {
  /** When the payload left. */
  at: string;
  /** Exactly what was sent, as it passed `validateTelemetryPayload`. */
  payload: TelemetryPayload;
}

/** Oldest first; damaged lines are skipped. */
export function readTelemetryHistory(workspaceDir: string): TelemetryHistoryEntry[] {
  return readTail(historyFile(workspaceDir)).flatMap((line) => {
    if (!line.trim()) return [];
    try {
      const value = JSON.parse(line) as unknown;
      if (!value || typeof value !== "object" || Array.isArray(value)) return [];
      const keys = Object.keys(value as object);
      if (keys.length !== 2 || !keys.includes("at") || !keys.includes("payload")) return [];
      const at = isoTime((value as Record<string, unknown>).at);
      if (!at) return [];
      return [{ at, payload: validateTelemetryPayload((value as Record<string, unknown>).payload) }];
    } catch {
      return [];
    }
  }).slice(-TELEMETRY_MAX_HISTORY);
}

/**
 * Adds one entry to the local send history. The transport would call this once a payload has actually left; nothing
 * in this build calls it, because there is no sender (#170 Slice 1, transport is #134).
 */
export function recordTelemetrySend(workspaceDir: string, payload: unknown, now = new Date()): TelemetryHistoryEntry {
  const entry: TelemetryHistoryEntry = { at: now.toISOString(), payload: validateTelemetryPayload(payload) };
  const entries = [...readTelemetryHistory(workspaceDir), entry].slice(-TELEMETRY_MAX_HISTORY);
  writeAtomic(historyFile(workspaceDir), entries.map((item) => JSON.stringify(item)).join("\n") + "\n");
  return entry;
}

export function clearTelemetryHistory(workspaceDir: string): void {
  rmSync(historyFile(workspaceDir), { force: true });
}

/** Removes the install ID, locally stored crash summaries and send history: everything telemetry kept on this disk. */
export function purgeTelemetryFiles(workspaceDir: string): void {
  rmSync(telemetryDir(workspaceDir), { recursive: true, force: true });
}
