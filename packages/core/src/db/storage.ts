import { lstat, readdir } from "node:fs/promises";
import { join } from "node:path";
import { setImmediate } from "node:timers/promises";
import type { OneDb } from "./oneDb.js";
import { HAPPENED, HAPPENED_MS } from "./recordSearch.js";

const BATCH = 500;
const DAY_MS = 86_400_000;

// Bookmarked captures stay, and so do those that the user has made part of their work by giving them another status.
const REMOVABLE = `r.type = 'capture' AND r.status IN ('inbox', 'archived') AND NOT EXISTS (SELECT 1 FROM bookmarks b WHERE b.record_id = r.id)`;
const TEXT_BYTES = "length(CAST(r.title AS BLOB)) + length(CAST(r.body AS BLOB))";
const IN_MEMORY = `(json_extract(r.properties, '$.memoryIndexed') = 1)`;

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
}

export interface CleanupPlan extends CaptureAmount {
  before: string;
  /** Older captures that stay, because they are bookmarked or in use. */
  kept: number;
  /** How many of the captures also have a page in memory. Those pages stay. */
  memoryPages: number;
}

const amount = (row: Record<string, unknown>): CaptureAmount => ({ captures: row.captures as number, textBytes: (row.bytes as number | null) ?? 0 });

async function sizeOf(path: string): Promise<number> {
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
    };
  }

  /** What `clean` would remove now. */
  plan(days: number, now = new Date()): CleanupPlan {
    const before = this.limit(days, now);
    const row = this.db.sqlite.prepare(
      `SELECT SUM(removable) captures, SUM(bytes * removable) bytes, SUM(NOT removable) kept, SUM(in_memory AND removable) pages FROM (
         SELECT (${REMOVABLE}) AS removable, ${TEXT_BYTES} AS bytes, COALESCE(${IN_MEMORY}, 0) AS in_memory
         FROM records r WHERE r.type = 'capture' AND ${HAPPENED_MS} < ?)`,
    ).get(before)!;
    return {
      before: new Date(before).toISOString(), captures: (row.captures as number | null) ?? 0, textBytes: (row.bytes as number | null) ?? 0,
      kept: (row.kept as number | null) ?? 0, memoryPages: (row.pages as number | null) ?? 0,
    };
  }

  /**
   * Removes captures older than `days` for good, with their files. Each batch looks again at what may go, in the same step as
   * it removes it, so a capture that is bookmarked meanwhile stays. `current` is asked there too, for a cleanup that follows
   * a setting: it ends when that says 0, and goes by the longer time when that has changed.
   */
  async clean(days: number, now = new Date(), current = () => days): Promise<CleanupResult> {
    const { sqlite } = this.db;
    const result = { ...this.plan(days, now), captures: 0, textBytes: 0, memoryPages: 0, stopped: false };
    const next = sqlite.prepare(
      `SELECT r.id, ${TEXT_BYTES} AS bytes, COALESCE(${IN_MEMORY}, 0) AS in_memory FROM records r
       WHERE ${REMOVABLE} AND ${HAPPENED_MS} < ? LIMIT ${BATCH}`,
    );
    const remove = sqlite.prepare("DELETE FROM records WHERE id = ?");
    for (;;) {
      const removed = this.db.transaction(() => {
        const keep = current();
        result.stopped = keep === 0;
        if (result.stopped) return 0;
        const rows = next.all(this.limit(Math.max(days, keep), now));
        for (const row of rows) {
          remove.run(row.id!);
          result.captures++;
          result.textBytes += row.bytes as number;
          result.memoryPages += row.in_memory as number;
        }
        return rows.length;
      });
      if (removed < BATCH) break;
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
