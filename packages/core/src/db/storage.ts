import { createHash } from "node:crypto";
import { lstat, readdir } from "node:fs/promises";
import { join } from "node:path";
import { setImmediate } from "node:timers/promises";
import { auditSound, type SoundAudit } from "../meetings/soundStorage.js";
import type { OneDb } from "./oneDb.js";
import { HAPPENED, HAPPENED_MS } from "./recordSearch.js";
import { told } from "../texts.js";

const BATCH = 500;
const DAY_MS = 86_400_000;

// Bookmarked captures stay, and so do those that the user has made part of their work by giving them another status.
const REMOVABLE = `r.type = 'capture' AND r.status IN ('inbox', 'archived') AND NOT EXISTS (SELECT 1 FROM bookmarks b WHERE b.record_id = r.id)`;
const TEXT_BYTES = "length(CAST(r.title AS BLOB)) + length(CAST(r.body AS BLOB))";
const IN_MEMORY = `(json_extract(r.properties, '$.memoryIndexed') = 1)`;

const CANDIDATE = `SELECT r.id, ${TEXT_BYTES} AS bytes, COALESCE(${IN_MEMORY}, 0) AS in_memory FROM records r`;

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

export interface CleanupResult extends CleanupPlan {
  /** What the database file is smaller by. */
  freedBytes: number;
  /** Files of removed records that could not be removed yet. Every later cleanup tries them again. */
  filesLeft: number;
  /** The user stopped removing old captures while this went on, so some are still there. */
  stopped: boolean;
}

/** Says what captures take, and removes old ones when the user wants that. */
export class CaptureStorage {
  constructor(private readonly db: OneDb) {}

  async audit(): Promise<StorageAudit> {
    const { sqlite, workspaceDir } = this.db;
    const total = sqlite.prepare(
      `SELECT COUNT(*) captures, SUM(${TEXT_BYTES}) bytes, MIN(${HAPPENED_MS}) oldest, MAX(${HAPPENED_MS}) newest,
         COUNT(b.record_id) bookmarked FROM records r LEFT JOIN bookmarks b ON b.record_id = r.id WHERE r.type = 'capture'`,
    ).get()!;
    const grouped = (key: string, order: string) => sqlite.prepare(
      `SELECT ${key} AS name, COUNT(*) captures, SUM(${TEXT_BYTES}) bytes FROM records r WHERE r.type = 'capture' GROUP BY name ORDER BY ${order}`,
    ).all();
    const trash = sqlite.prepare(
      `SELECT COUNT(*) records, COALESCE(SUM(length(CAST(record AS BLOB)) + length(CAST(changes AS BLOB))
         + (SELECT COALESCE(SUM(json_extract(value, '$.size_bytes')), 0) FROM json_each(trash.attachments))), 0) bytes FROM trash`,
    ).get()!;
    const history = sqlite.prepare("SELECT COALESCE(SUM(length(CAST(before AS BLOB))), 0) bytes FROM record_changes").get()!;
    const disk: StorageAudit["disk"] = [];
    for (const name of await readdir(workspaceDir)) disk.push({ name, bytes: await sizeOf(join(workspaceDir, name)) });
    return {
      ...amount(total),
      ...(total.oldest !== null && { oldest: new Date(total.oldest as number).toISOString(), newest: new Date(total.newest as number).toISOString() }),
      bookmarked: total.bookmarked as number,
      apps: grouped("COALESCE(json_extract(r.properties, '$.appName'), '')", "bytes DESC, name").map((row) => ({ app: String(row.name), ...amount(row) })),
      months: grouped(`strftime('%Y-%m', ${HAPPENED}, CASE length(${HAPPENED}) WHEN 10 THEN '+0 days' ELSE 'localtime' END)`, "name DESC")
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
         FROM records r WHERE r.type = 'capture' AND ${HAPPENED_MS} < ?)`,
    ).get(before)!;
    return {
      before: new Date(before).toISOString(), captures: (row.captures as number | null) ?? 0, textBytes: (row.bytes as number | null) ?? 0,
      kept: (row.kept as number | null) ?? 0, memoryPages: (row.pages as number | null) ?? 0, receipt: receiptOf(before, this.removable(before)),
    };
  }

  private removable(before: number): Row[] {
    return this.db.sqlite.prepare(`SELECT r.id, r.updated_at, ${TEXT_BYTES} AS bytes FROM records r WHERE ${REMOVABLE} AND ${HAPPENED_MS} < ? ORDER BY r.id`).all(before);
  }

  /**
   * Removes captures older than `days` for good, with their files. Each batch looks again at what may go, in the same step as
   * it removes it, so a capture that is bookmarked meanwhile stays. `current` is asked there too, for a cleanup that follows
   * a setting: it ends when that says 0, and goes by the longer time when that has changed.
   */
  async clean(days: number, now = new Date(), current = () => days): Promise<CleanupResult> {
    const next = this.db.sqlite.prepare(`${CANDIDATE} WHERE ${REMOVABLE} AND ${HAPPENED_MS} < ? LIMIT ${BATCH}`);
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
    const find = this.db.sqlite.prepare(`${CANDIDATE} WHERE r.id = ? AND r.updated_at = ? AND ${REMOVABLE} AND ${HAPPENED_MS} < ?`);
    let done = 0;
    return this.remove(plan, () => {
      const batch = planned.slice(done, done += BATCH);
      const rows = batch.map(({ id, updated_at }) => find.get(id as string, updated_at as string, limit)).filter((row) => row !== undefined);
      return { rows, more: done < planned.length };
    });
  }

  /** `next` runs in the same step as the removal of what it returns. */
  private async remove(plan: CleanupPlan, next: () => { rows: Row[]; more: boolean } | "stopped"): Promise<CleanupResult> {
    const result = { ...plan, captures: 0, textBytes: 0, memoryPages: 0, stopped: false };
    const remove = this.db.sqlite.prepare("DELETE FROM records WHERE id = ?");
    for (;;) {
      const more = this.db.transaction(() => {
        const batch = next();
        result.stopped = batch === "stopped";
        if (batch === "stopped") return false;
        for (const row of batch.rows) {
          remove.run(row.id as string);
          result.captures++;
          result.textBytes += row.bytes as number;
          result.memoryPages += row.in_memory as number;
        }
        return batch.more;
      });
      if (!more) break;
      // Everything else goes on between the batches.
      await setImmediate();
    }
    return { ...result, filesLeft: this.db.removeDeletedFiles(), freedBytes: result.captures ? this.shrink() : 0 };
  }

  private limit(days: number, now: Date) {
    // Zero would mean everything up to this moment, and stands for "never" in the settings.
    if (!Number.isInteger(days) || days < 1) throw new TypeError("The number of days must be a whole number of at least 1.");
    return now.getTime() - days * DAY_MS;
  }

  /** Gives the space of removed records back to the disk. SQLite keeps it for later otherwise, with the old text still in it. */
  private shrink(): number {
    const { sqlite } = this.db;
    const pages = (name: string) => Object.values(sqlite.prepare(`PRAGMA ${name}`).get()!)[0] as number;
    const before = pages("page_count");
    try {
      sqlite.exec("VACUUM; PRAGMA wal_checkpoint(TRUNCATE);");
    } catch (error) {
      // Another process is using the database. The next cleanup does it then.
      if (!/locked|busy/i.test((error as Error).message)) throw error;
    }
    return Math.max(0, before - pages("page_count")) * pages("page_size");
  }
}
