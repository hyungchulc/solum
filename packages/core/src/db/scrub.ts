import type { DatabaseSync } from "node:sqlite";
import { Worker } from "node:worker_threads";
import { resetSearchIndex, searchIndexNeedsBuild } from "./searchIndex.js";

export interface ScrubResult {
  /** The database file, its WAL and the full-text index hold no old copies of deleted rows any more. */
  scrubbed: boolean;
  /** Why it waits: a transaction is open, another connection holds the database, a newer deletion was marked meanwhile, or it runs soon in the background. */
  deferred?: "transaction" | "busy" | "newer" | "later";
  /** Bytes the database file is smaller by, when the scrub ran. */
  freedBytes?: number;
}

/** SQLite reports a lock that outwaited busy_timeout as SQLITE_BUSY (5) or SQLITE_LOCKED (6). */
export function isBusyError(error: unknown): boolean {
  const failure = error as { errcode?: number; code?: string; message?: string } | null;
  const primary = typeof failure?.errcode === "number" ? failure.errcode & 0xff : undefined;
  return primary === 5 || primary === 6 || /locked|busy/i.test(failure?.message ?? "");
}

const SQLITE_CORRUPT = 11;
const OPTIMIZE = "INSERT INTO search_index(search_index) VALUES ('optimize')";

/**
 * Takes the terms of deleted records out of the segments of the full-text index. FTS5 merges all of them into a new one, without
 * the deleted rows, and drops the old ones. It does nothing when there is one segment and nothing in it was deleted. The records
 * that remain are not read, because to index a few hundred thousand again takes more than a minute, which the next search would wait.
 * Only an index that cannot be used as it is gets built from the records again.
 */
function cleanSearchIndex(sqlite: DatabaseSync): void {
  if (!searchIndexNeedsBuild(sqlite)) {
    try {
      sqlite.exec(OPTIMIZE);
      return;
    } catch (error) {
      if (((error as { errcode?: number }).errcode ?? 0) % 256 !== SQLITE_CORRUPT) throw error;
    }
  }
  resetSearchIndex(sqlite);
}

/**
 * `PRAGMA secure_delete = ON` zeroes freed cells inside b-tree pages, but the pages that a DELETE changed are written to the
 * WAL, and the old image stays in earlier WAL frames until a checkpoint truncates it. It also does not reach the shadow
 * tables of the FTS5 full-text index, which keeps deleted rows as tombstones inside its segments.
 *
 * So a scrub: writes the full-text index again without what was deleted (see `cleanSearchIndex`), rebuilds the database without
 * free pages (`VACUUM`), and copies the new pages into solum.db and cuts the WAL to zero bytes (`wal_checkpoint(TRUNCATE)`).
 *
 * Never call this inside an open transaction: SQLite refuses VACUUM there.
 */
export function scrubDatabase(sqlite: DatabaseSync): ScrubResult {
  try {
    cleanSearchIndex(sqlite);
    const pragma = (name: "page_count" | "page_size") => Object.values(sqlite.prepare(`PRAGMA ${name}`).get()!)[0] as number;
    const before = pragma("page_count");
    sqlite.exec("VACUUM");
    const checkpoint = sqlite.prepare("PRAGMA wal_checkpoint(TRUNCATE)").get() as { busy?: number | bigint } | undefined;
    if (Number(checkpoint?.busy ?? 0) !== 0) return { scrubbed: false, deferred: "busy" };
    return { scrubbed: true, freedBytes: Math.max(0, before - pragma("page_count")) * pragma("page_size") };
  } catch (error) {
    if (isBusyError(error)) return { scrubbed: false, deferred: "busy" };
    // SQLite refuses VACUUM inside a transaction even when the caller opened it without OneDb.transaction.
    if (/within a transaction/i.test((error as Error).message)) return { scrubbed: false, deferred: "transaction" };
    throw error;
  }
}

// Plain text and not a file, because it must run the same from the sources, from dist and from the packaged app. It decides nothing.
const THREAD = `
const { DatabaseSync } = require("node:sqlite"), { parentPort, workerData: { path, steps } } = require("node:worker_threads");
let db;
try {
  db = new DatabaseSync(path);
  // The log is copied after the VACUUM, in a step that keeps nobody from writing. The other side tries again when it is busy.
  db.exec("PRAGMA busy_timeout = 1000; PRAGMA secure_delete = ON; PRAGMA synchronous = NORMAL; PRAGMA wal_autocheckpoint = 0");
  parentPort.postMessage({ rows: steps.map((sql) => ({ ...db.prepare(sql).get() })) });
} catch ({ message, errcode }) {
  parentPort.postMessage({ failed: { message, errcode } });
} finally {
  db?.close();
}`;

/** Runs SQL on a connection of its own in a thread of its own. The answer holds the first row of each. */
function inThread(path: string, steps: string[]): Promise<Record<string, unknown>[]> {
  return new Promise((resolve, reject) => {
    const thread = new Worker(THREAD, { eval: true, env: {}, workerData: { path, steps }, execArgv: ["--disable-warning=ExperimentalWarning"] });
    // It must not keep a process alive that is done. A VACUUM that is cut off leaves the database as it was, and the mark stays.
    thread.unref();
    thread.once("message", ({ rows, failed }: { rows: Record<string, unknown>[]; failed?: { message: string; errcode?: number } }) =>
      failed ? reject(Object.assign(new Error(failed.message), { errcode: failed.errcode })) : resolve(rows));
    thread.once("error", reject);
    thread.once("exit", (code) => reject(new Error(`The thread of the database ended without an answer (${code}).`)));
  });
}

/**
 * Copies the log into the database in a thread of its own, as far as nobody still reads from it. That waits for the disk, and this
 * thread does not. When it fails, SQLite does it later.
 */
export async function copyLogInThread(path: string): Promise<void> {
  await inThread(path, ["PRAGMA wal_checkpoint(PASSIVE)"]).catch(() => {});
}

/**
 * The same as `scrubDatabase` while this thread goes on. Reading works all the time. Another connection can write again as soon as
 * the VACUUM has committed, so what writes should wait for it without holding up the thread (`OneDb.scrubbing`).
 */
export async function scrubInThread(sqlite: DatabaseSync, path: string): Promise<ScrubResult> {
  try {
    let optimize = !searchIndexNeedsBuild(sqlite);
    if (!optimize) resetSearchIndex(sqlite);
    for (;;) {
      try {
        const rows = await inThread(path, [
          "PRAGMA page_size", "PRAGMA page_count", ...(optimize ? [OPTIMIZE] : []), "VACUUM", "PRAGMA page_count", "PRAGMA wal_checkpoint(PASSIVE)", "PRAGMA wal_checkpoint(TRUNCATE)",
        ]);
        const cut = rows.at(-1)!;
        if (cut.busy !== 0) return { scrubbed: false, deferred: "busy" };
        const pages = (row: Record<string, unknown>) => row.page_count as number;
        return { scrubbed: true, freedBytes: Math.max(0, pages(rows[1]!) - pages(rows.at(-3)!)) * (rows[0]!.page_size as number) };
      } catch (error) {
        if (!optimize || ((error as { errcode?: number }).errcode ?? 0) % 256 !== SQLITE_CORRUPT) throw error;
        // Only the index can be asked to be built again. When it was the database, the VACUUM says so.
        resetSearchIndex(sqlite);
        optimize = false;
      }
    }
  } catch (error) {
    if (isBusyError(error)) return { scrubbed: false, deferred: "busy" };
    throw error;
  }
}

export const SCRUB_WAITS = { quietMs: 2_000, mostMs: 60_000, againMs: 60_000 };

/** Decides when a scrub in the background runs: once nobody has written for a moment, so that several deletions in a row need one. */
export class ScrubLater {
  private timer: NodeJS.Timeout | undefined;
  private asked = 0;

  constructor(private readonly run: () => Promise<unknown>, private readonly quietFor: () => number, private readonly waits: typeof SCRUB_WAITS) {}

  ask(): void {
    if (this.timer) return;
    this.asked = Date.now();
    this.look(this.waits.quietMs);
  }

  /** What is not done yet is tried again. */
  ended({ deferred }: ScrubResult): void {
    if (deferred === "newer") this.ask();
    else if (deferred && !this.timer) this.look(this.waits.againMs);
  }

  stop(): void {
    clearTimeout(this.timer);
    this.timer = undefined;
  }

  private look(inMs: number): void {
    this.timer = setTimeout(() => {
      // Somebody who writes all the time must not keep deleted text in the database.
      if (this.quietFor() < this.waits.quietMs && Date.now() - this.asked < this.waits.mostMs) return this.look(this.waits.quietMs / 4);
      this.timer = undefined;
      this.run().catch((error: Error) => console.error(`Deleted data could not be scrubbed from the database yet: ${error.message}`));
    }, inMs).unref();
  }
}
