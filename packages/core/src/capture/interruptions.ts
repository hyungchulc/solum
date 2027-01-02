import type { OneDb } from "../db/oneDb.js";
import { getSettings } from "../settings/settings.js";
import type { SpacePause } from "../timeline/timeline.js";

type Reason = NonNullable<SpacePause["reason"]>;
type Interruption = SpacePause & { reason: Reason };
const CAPTURE_INTERRUPTION_KEY = "capture.interruptions";
const MAX = 256;

export function captureInterruptions(db: OneDb): Interruption[] {
  const rows = db.getSetting<unknown>(CAPTURE_INTERRUPTION_KEY);
  if (!Array.isArray(rows)) return [];
  const days = getSettings(db).advanced.dataRetentionDays;
  const oldest = days ? Date.now() - days * 86_400_000 : 0;
  return rows.slice(-MAX).flatMap((row): Interruption[] => {
    if (!row || typeof row.from !== "number" || !Number.isFinite(new Date(row.from).getTime()) ||
        !["permission", "paused", "incognito"].includes(row.reason)) return [];
    if (row.until !== undefined && (typeof row.until !== "number" || !Number.isFinite(new Date(row.until).getTime()) || row.until < oldest || row.until < row.from)) return [];
    return [{ reason: row.reason, from: row.from, ...(row.until !== undefined && { until: row.until }) }];
  });
}

/** Only the reason and the interval. No window, app, exclusion or activity is observed or retained. */
export function noteInterruption(db: OneDb, reason: Reason | undefined, at = Date.now()): Interruption | undefined {
  const rows = captureInterruptions(db), last = rows.at(-1);
  const open = last && last.until === undefined ? last : undefined;
  if (open?.reason === reason) return open;
  if (open) open.until = Math.max(open.from, at);
  const next = reason && { reason, from: at };
  if (next) rows.push(next);
  db.setSetting(CAPTURE_INTERRUPTION_KEY, rows.slice(-MAX));
  return next;
}

/** `failed`: the recording had begun or could begin, and macOS or the helper gives no picture. */
interface CaptureDelay { since: number; permission: boolean; revoked: boolean; failed?: boolean }
const delays = new WeakMap<OneDb, CaptureDelay>();
/** Only a live recorder can raise a notice, never a backup, an import or an unsupported system. */
export function captureDelay(db: OneDb, delay?: CaptureDelay): void {
  if (delay) delays.set(db, delay);
  else delays.delete(db);
}

export function delayedCapture(db: OneDb, now: Date) {
  const delay = delays.get(db);
  if (!delay || !delay.revoked && now.getTime() - delay.since < 120_000) return [];
  const at = new Date(delay.since).toISOString();
  return [{ kind: "capture_delayed" as const, id: "capture:" + at, at, permission: delay.permission, ...(delay.failed && { failed: true as const }) }];
}
