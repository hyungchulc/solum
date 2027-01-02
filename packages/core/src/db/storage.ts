import { createHash } from "node:crypto";
import { lstat, readdir, stat } from "node:fs/promises";
import { join } from "node:path";
import { setImmediate } from "node:timers/promises";
import { auditSound, type SoundAudit } from "../meetings/soundStorage.js";
import { MEMORY_FOLDERS } from "../backup/backup.js";
import { getSettings } from "../settings/settings.js";
import { roomOn, type DiskRoom, type ReadRoom } from "./diskSpace.js";
import type { OneDb } from "./oneDb.js";
import { MOMENT_MS } from "./recordSearch.js";
import { told } from "../texts.js";

const BATCH = 500;
const DAY_MS = 86_400_000;

// A moment is kept in its own store (#957). A star stays at its moment, and so does one that a task or a note leads to.
const REMOVABLE = `m.bookmarked_at IS NULL AND NOT EXISTS (SELECT 1 FROM moment_links l WHERE l.part_id = m.id OR l.whole_id = m.id)`;
const TEXT_BYTES = "length(CAST(m.title AS BLOB)) + length(CAST(m.body AS BLOB))";
const IN_MEMORY = `(json_extract(m.properties, '$.memoryIndexed') = 1)`;

const CANDIDATE = `SELECT m.id, ${TEXT_BYTES} AS bytes, COALESCE(${IN_MEMORY}, 0) AS in_memory FROM moments m`;

// What a capture takes besides its text: the pictures and files kept with it.
const MEDIA_BYTES = `COALESCE((SELECT SUM(a.size_bytes) FROM attachments a WHERE a.moment_id = m.id), 0)`;
const STORED_BYTES = `${TEXT_BYTES} + ${MEDIA_BYTES}`;

type Row = Record<string, unknown>;

const receiptOf = (before: number, rows: Row[]) =>
  createHash("sha256").update(JSON.stringify([before, rows.map(({ id, updated_at, bytes }) => [id, updated_at, bytes])])).digest("hex");

export interface CaptureAmount {
  captures: number;
  /** Their text. The search index and the database's own bookkeeping take about as much again. */
  textBytes: number;
}

export interface StorageAudit extends CaptureAmount {
  oldest?: string;
  newest?: string;
  bookmarked: number;
  /** Most text first. */
  apps: (CaptureAmount & { app: string })[];
  /** Newest first, in local time. */
  months: (CaptureAmount & { month: string })[];
  /** What the workspace folder takes on disk, by the files and folders in it. Largest first. Folders it only links to do not count. */
  disk: { name: string; bytes: number }[];
  /** Recordings of meetings. */
  sound: SoundAudit;
  /** Deleted records of any type, with their text, history and files. */
  trash: { records: number; bytes: number };
  /** What records were like before each change. */
  historyBytes: number;
}

export interface CleanupPlan extends CaptureAmount {
  before: string;
  /** Older captures that stay, because they are bookmarked or in use. */
  kept: number;
  /** How many of the captures also have a page in memory. Those pages stay. */
  memoryPages: number;
  /** Stands for exactly these captures, as they are now. `cleanPlanned` takes it. */
  receipt: string;
}

const amount = (row: Record<string, unknown>): CaptureAmount => ({ captures: row.captures as number, textBytes: (row.bytes as number | null) ?? 0 });

/** What a file or a folder takes, with everything in it. */
export async function sizeOf(path: string): Promise<number> {
  // A link counts as itself. What it points to can be outside the workspace, or lead back into it.
  const info = await lstat(path).catch(() => null);
  if (!info?.isDirectory()) return info?.size ?? 0;
  let bytes = 0;
  for (const name of await readdir(path).catch(() => [])) bytes += await sizeOf(join(path, name));
  return bytes;
}

export const SPACE_KINDS = ["database", "pictures", "sound", "files", "memory", "earlier", "backups", "other"] as const;
export interface SpaceUse {
  /** What Solum has on the disk of the workspace, largest first. */
  uses: { kind: typeof SPACE_KINDS[number]; bytes: number }[];
  /** Null when the disk gives no number. */
  room: DiskRoom | null;
}

/** Reads the size of every file, so it is worked out only when somebody looks. Backups on another disk are left out: they take nothing here. */
export async function spaceUse(db: OneDb, read: ReadRoom = roomOn): Promise<SpaceUse> {
  const { workspaceDir, sqlite } = db, bytes = new Map<typeof SPACE_KINDS[number], number>();
  const add = (kind: typeof SPACE_KINDS[number], more: number) => bytes.set(kind, (bytes.get(kind) ?? 0) + more);
  for (const name of await readdir(workspaceDir)) {
    const kind = /^solum\.db/.test(name) ? "database" : name === "uploads" ? "files" : name === "recordings" ? "sound" : MEMORY_FOLDERS.includes(name) ? "memory" : /^(?:before-restore-.*|restore)$/.test(name) ? "earlier" : "other";
    add(kind, await sizeOf(join(workspaceDir, name)));
  }
  const pictures = sqlite.prepare("SELECT COALESCE(SUM(a.size_bytes), 0) AS n FROM attachments a JOIN moments m ON m.id = a.moment_id WHERE (a.kind = 'image' OR a.mime_type LIKE 'image/%')").get()!.n as number;
  const sound = auditSound(db).bytes;
  add("pictures", pictures);
  add("sound", sound);
  // A file that is listed and gone does not take anything.
  bytes.set("files", Math.max(0, (bytes.get("files") ?? 0) - pictures - sound));
  const folder = getSettings(db).advanced.backupDir;
  if (folder && await read(folder)) {
    const [here, there] = await Promise.all([workspaceDir, folder].map((dir) => stat(dir).catch(() => null)));
    if (here && there && here.dev === there.dev) for (const name of await readdir(folder).catch(() => [])) if (/^\.?solum-backup-/.test(name)) add("backups", await sizeOf(join(folder, name)));
  }
  return { uses: [...bytes].filter(([, size]) => size > 0).map(([kind, size]) => ({ kind, bytes: size })).sort((a, b) => b.bytes - a.bytes), room: await read(workspaceDir) };
}

export interface CleanupResult extends CleanupPlan {
  /** What the database file is smaller by. */
  freedBytes: number;
  /** Files of removed records that could not be removed yet. Every later cleanup tries them again. */
  filesLeft: number;
  /** The user stopped removing old captures while this went on, so some are still there. */
  stopped: boolean;
}

/**
 * A cap on how much captures may take, as Reprise kept one (`CaptureSettings.storageLimitGB = 10`, `MomentStore.prune(maxBytes:)`).
 * A pass removes the oldest captures until the rest fit, and never a starred one or one that a note or task leads to.
 */
export const CAPTURE_LIMIT = {
  /** A positive limit is kept between these, in GB of a thousand million bytes as Reprise wrote it. */
  minGb: 0.1, maxGb: 10_000, bytesPerGb: 1_000_000_000,
  /** Reprise's `prune` took the oldest in batches of 128. */
  batch: 128,
  /** Whatever the limit says, a capture taken this recently stays: its screen may still be being written or read. */
  keepRecentMinutes: 5,
  /** And this many of the newest captures stay, so the Timeline and the next question always have what just came in. */
  keepNewest: 20,
} as const;

/**
 * The cap in bytes for a limit given in GB, as Reprise's capture engine read its setting: a positive number is kept between
 * 0.1 and 10,000 GB. Zero, no value, or one that is not a finite positive number turns the limit off and gives 0.
 */
export function captureLimitBytes(gb: number | null | undefined): number {
  if (typeof gb !== "number" || !Number.isFinite(gb) || gb <= 0) return 0;
  return Math.round(Math.min(CAPTURE_LIMIT.maxGb, Math.max(CAPTURE_LIMIT.minGb, gb)) * CAPTURE_LIMIT.bytesPerGb);
}

export interface LimitCleanupOptions {
  now?: Date;
  /** Asked again while it works, as a setting is read: 0 or less stops the pass, and another positive number is the cap from then on. */
  currentMaxBytes?: () => number;
  /** How recent a capture must be to stay whatever the limit says. Defaults to `CAPTURE_LIMIT.keepRecentMinutes`. */
  keepRecentMinutes?: number;
  /** How many of the newest captures stay whatever the limit says. Defaults to `CAPTURE_LIMIT.keepNewest`. */
  keepNewest?: number;
}

export interface LimitCleanupResult extends CaptureAmount {
  /** The cap in bytes; 0 when the limit is off and nothing was looked at. */
  limitBytes: number;
  /** What all captures took, text and files, before the pass. */
  beforeBytes: number;
  /** What they take after it. */
  afterBytes: number;
  /** Older captures that stay because they are starred or linked to a note or task. */
  kept: number;
  /** Memory pages written from removed captures stay. */
  memoryPages: number;
  /** Files of removed captures that could not be removed yet. Every later cleanup tries them again. */
  filesLeft: number;
  /** What the database file is smaller by. */
  freedBytes: number;
  /** The limit was turned off while the pass was working, so some older captures are still there. */
  stopped: boolean;
}

/** Says what captures take, and removes old ones when the user wants that. */
export class CaptureStorage {
  constructor(private readonly db: OneDb) {}

  async audit(): Promise<StorageAudit> {
    const { sqlite, workspaceDir } = this.db;
    const total = sqlite.prepare(
      `SELECT COUNT(*) captures, SUM(${TEXT_BYTES}) bytes, MIN(${MOMENT_MS}) oldest, MAX(${MOMENT_MS}) newest,
         COUNT(m.bookmarked_at) bookmarked FROM moments m`,
    ).get()!;
    const grouped = (key: string, order: string) => sqlite.prepare(
      `SELECT ${key} AS name, COUNT(*) captures, SUM(${TEXT_BYTES}) bytes FROM moments m GROUP BY name ORDER BY ${order}`,
    ).all();
    const trash = sqlite.prepare(
      `SELECT COUNT(*) records, COALESCE(SUM(length(CAST(record AS BLOB)) + length(CAST(changes AS BLOB))
         + (SELECT COALESCE(SUM(json_extract(value, '$.size_bytes')), 0) FROM json_each(trash.attachments))), 0) bytes FROM trash`,
    ).get()!;
    const history = sqlite.prepare("SELECT COALESCE(SUM(length(CAST(before AS BLOB)) + COALESCE(length(CAST(receipt AS BLOB)), 0)), 0) bytes FROM record_changes").get()!;
    const disk: StorageAudit["disk"] = [];
    for (const name of await readdir(workspaceDir)) disk.push({ name, bytes: await sizeOf(join(workspaceDir, name)) });
    return {
      ...amount(total),
      ...(total.oldest !== null && { oldest: new Date(total.oldest as number).toISOString(), newest: new Date(total.newest as number).toISOString() }),
      bookmarked: total.bookmarked as number,
      apps: grouped("COALESCE(NULLIF(m.app_name, ''), json_extract(m.properties, '$.appName'), '')", "bytes DESC, name").map((row) => ({ app: String(row.name ?? ""), ...amount(row) })),
      months: grouped("strftime('%Y-%m', m.at, 'localtime')", "name DESC")
        .map((row) => ({ month: String(row.name ?? ""), ...amount(row) })),
      disk: disk.sort((a, b) => b.bytes - a.bytes),
      sound: auditSound(this.db),
      trash: { records: trash.records as number, bytes: trash.bytes as number },
      historyBytes: history.bytes as number,
    };
  }

  /** What `clean` would remove now. */
  plan(days: number, now = new Date()): CleanupPlan {
    return this.db.transaction(() => this.planBefore(this.limit(days, now)));
  }

  private planBefore(before: number): CleanupPlan {
    const row = this.db.sqlite.prepare(
      `SELECT SUM(removable) captures, SUM(bytes * removable) bytes, SUM(NOT removable) kept, SUM(in_memory AND removable) pages FROM (
         SELECT (${REMOVABLE}) AS removable, ${TEXT_BYTES} AS bytes, COALESCE(${IN_MEMORY}, 0) AS in_memory
         FROM moments m WHERE ${MOMENT_MS} < ?)`,
    ).get(before)!;
    return {
      before: new Date(before).toISOString(), captures: (row.captures as number | null) ?? 0, textBytes: (row.bytes as number | null) ?? 0,
      kept: (row.kept as number | null) ?? 0, memoryPages: (row.pages as number | null) ?? 0, receipt: receiptOf(before, this.removable(before)),
    };
  }

  private removable(before: number): Row[] {
    return this.db.sqlite.prepare(`SELECT m.id, m.updated_at, ${TEXT_BYTES} AS bytes FROM moments m WHERE ${REMOVABLE} AND ${MOMENT_MS} < ? ORDER BY m.id`).all(before);
  }

  /**
   * Removes captures older than `days` for good, with their files. Each batch looks again at what may go, in the same step as
   * it removes it, so a capture that is bookmarked meanwhile stays. `current` is asked there too, for a cleanup that follows
   * a setting: it ends when that says 0, and goes by the longer time when that has changed.
   */
  async clean(days: number, now = new Date(), current = () => days): Promise<CleanupResult> {
    const next = this.db.sqlite.prepare(`${CANDIDATE} WHERE ${REMOVABLE} AND ${MOMENT_MS} < ? LIMIT ${BATCH}`);
    return this.remove(this.plan(days, now), () => {
      const keep = current();
      if (keep === 0) return "stopped";
      const rows = next.all(this.limit(Math.max(days, keep), now));
      return { rows, more: rows.length === BATCH };
    });
  }

  /**
   * Removes the captures of a plan that the user has seen, and no others. Fails without removing anything when they are not
   * the same any more, such as after an import. One that is bookmarked, used or edited while this goes on stays.
   */
  async cleanPlanned(before: string, receipt: string, now = new Date()): Promise<CleanupResult> {
    const limit = Date.parse(before);
    if (!(limit <= this.limit(1, now))) throw new TypeError("The time of the plan is not valid.");
    const { plan, planned } = this.db.transaction(() => ({ plan: this.planBefore(limit), planned: this.removable(limit) }));
    if (plan.receipt !== receipt) throw told(Error, "Stale plan: the captures have changed since you checked. Nothing was removed. Check again.");
    const find = this.db.sqlite.prepare(`${CANDIDATE} WHERE m.id = ? AND m.updated_at = ? AND ${REMOVABLE} AND ${MOMENT_MS} < ?`);
    let done = 0;
    return this.remove(plan, () => {
      const batch = planned.slice(done, done += BATCH);
      const rows = batch.map(({ id, updated_at }) => find.get(id as string, updated_at as string, limit)).filter((row) => row !== undefined);
      return { rows, more: done < planned.length };
    });
  }

  /** What all captures take: their text and the files kept with them (pictures). */
  private storedBytes(): number {
    return this.db.sqlite.prepare(`SELECT COALESCE(SUM(${STORED_BYTES}), 0) AS n FROM moments m`).get()!.n as number;
  }

  /**
   * Keeps captures within `maxBytes`, as Reprise's `MomentStore.prune` did for a storage limit in GB: while they take more,
   * the oldest go first, in batches of 128, looking again at what may go in the same step as it removes it, so a capture
   * that is starred or linked meanwhile stays. A starred capture, or one that a note or task leads to, is never removed and
   * can keep the library above its limit. The recent ones and the newest stay too (`CAPTURE_LIMIT`), and so do memory pages
   * written from a removed capture. A limit of 0, less, or one that is not a finite number is off: nothing is looked at or
   * changed.
   */
  async cleanOverLimit(maxBytes: number, options: LimitCleanupOptions = {}): Promise<LimitCleanupResult> {
    const now = options.now ?? new Date();
    const recentMinutes = options.keepRecentMinutes ?? CAPTURE_LIMIT.keepRecentMinutes;
    const keepNewest = options.keepNewest ?? CAPTURE_LIMIT.keepNewest;
    if (!Number.isFinite(recentMinutes) || recentMinutes < 0) throw new TypeError("The recent minutes must be a number of at least 0.");
    if (!Number.isInteger(keepNewest) || keepNewest < 0) throw new TypeError("The number of newest captures to keep must be a whole number of at least 0.");
    const beforeBytes = this.storedBytes();
    // Captures past the recent window that stay because they are starred or linked: they can hold the library over the cap.
    const cutoff = now.getTime() - recentMinutes * 60_000;
    const kept = this.db.sqlite.prepare(`SELECT COUNT(*) AS n FROM moments m WHERE ${MOMENT_MS} <= ? AND NOT (${REMOVABLE})`).get(cutoff)!.n as number;
    const result: LimitCleanupResult = { limitBytes: 0, beforeBytes, afterBytes: beforeBytes, captures: 0, textBytes: 0, memoryPages: 0, kept, filesLeft: 0, freedBytes: 0, stopped: false };
    if (!Number.isFinite(maxBytes) || maxBytes <= 0) return result;
    result.limitBytes = Math.floor(maxBytes);
    let limitBytes = result.limitBytes;
    let bytes = beforeBytes;
    for (;;) {
      const more = this.db.transaction(() => {
        if (options.currentMaxBytes) {
          const current = options.currentMaxBytes();
          if (!Number.isFinite(current) || current <= 0) { result.stopped = true; return false; }
          limitBytes = Math.floor(current);
          result.limitBytes = limitBytes;
        }
        if (bytes <= limitBytes) return false;
        // The newest `keepNewest` removable captures stay: the rest are older than the last of them in time and id.
        const floor = keepNewest > 0
          ? this.db.sqlite.prepare(`SELECT ${MOMENT_MS} AS ms, m.id AS id FROM moments m WHERE ${REMOVABLE} ORDER BY ${MOMENT_MS} DESC, m.id DESC LIMIT 1 OFFSET ?`).get(keepNewest - 1) as { ms: number; id: string } | undefined
          : undefined;
        if (keepNewest > 0 && !floor) return false;
        const older = floor ? `AND (${MOMENT_MS} < ? OR (${MOMENT_MS} = ? AND m.id < ?))` : "";
        const rows = this.db.sqlite.prepare(
          `SELECT m.id, ${TEXT_BYTES} AS bytes, ${STORED_BYTES} AS stored, COALESCE(${IN_MEMORY}, 0) AS in_memory FROM moments m
           WHERE ${REMOVABLE} AND ${MOMENT_MS} <= ? ${older} ORDER BY ${MOMENT_MS}, m.id LIMIT ${CAPTURE_LIMIT.batch}`,
        ).all(...(floor ? [cutoff, floor.ms, floor.ms, floor.id] : [cutoff])) as Row[];
        // As in Reprise, a batch takes what it needs to come back under the limit and no more.
        const going: Row[] = [];
        let reclaimed = 0;
        for (const row of rows) {
          going.push(row);
          reclaimed += row.stored as number;
          if (bytes - reclaimed <= limitBytes) break;
        }
        if (!going.length) return false;
        for (const row of going) {
          // Its pictures, star and links go with it, in the same transaction; the files are noted for removal by the trigger.
          this.db.moments.remove(row.id as string, { mark: false });
          result.captures++;
          result.textBytes += row.bytes as number;
          result.memoryPages += row.in_memory as number;
        }
        // Marked in the same transaction as the deletes, so a crash right after the commit still scrubs.
        this.db.markScrubNeeded();
        bytes -= reclaimed;
        return true;
      });
      if (!more) break;
      // Everything else goes on between the batches.
      await setImmediate();
    }
    result.filesLeft = this.db.removeDeletedFiles({ scrub: false });
    // One scrub per pass, as for a cleanup by age: it clears the old WAL frames, cleans the search index and compacts the file.
    const scrub = await this.db.finishScrub();
    result.freedBytes = scrub.freedBytes ?? 0;
    result.afterBytes = this.storedBytes();
    return result;
  }

  /** `next` runs in the same step as the removal of what it returns. */
  private async remove(plan: CleanupPlan, next: () => { rows: Row[]; more: boolean } | "stopped"): Promise<CleanupResult> {
    const result = { ...plan, captures: 0, textBytes: 0, memoryPages: 0, stopped: false };
    for (;;) {
      const more = this.db.transaction(() => {
        const batch = next();
        result.stopped = batch === "stopped";
        if (batch === "stopped") return false;
        for (const row of batch.rows) {
          // Its pictures, star and links go with it, in the same transaction; the files are noted for removal by the trigger.
          this.db.moments.remove(row.id as string, { mark: false });
          result.captures++;
          result.textBytes += row.bytes as number;
          result.memoryPages += row.in_memory as number;
        }
        // Marked in the same transaction as the deletes, so a crash right after the commit still scrubs.
        if (batch.rows.length) this.db.markScrubNeeded();
        return batch.more;
      });
      if (!more) break;
      // Everything else goes on between the batches.
      await setImmediate();
    }
    const filesLeft = this.db.removeDeletedFiles({ scrub: false });
    // One scrub per cleanup: it clears the old WAL frames, cleans the search index and compacts the file; when the
    // database is busy it stays marked for the next time. It also retries a mark that an earlier cleanup left pending,
    // even when this one found no capture to remove.
    const scrub = await this.db.finishScrub();
    return { ...result, filesLeft, freedBytes: scrub.freedBytes ?? 0 };
  }

  private limit(days: number, now: Date) {
    // Zero would mean everything up to this moment, and stands for "never" in the settings.
    if (!Number.isInteger(days) || days < 1) throw new TypeError("The number of days must be a whole number of at least 1.");
    return now.getTime() - days * DAY_MS;
  }
}
