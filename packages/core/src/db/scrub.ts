import type { DatabaseSync } from "node:sqlite";
import { resetSearchIndex } from "./searchIndex.js";

export interface ScrubResult {
  /** The database file, its WAL and the full-text index hold no old copies of deleted rows any more. */
  scrubbed: boolean;
  /** Why it waits: a transaction is open, another connection holds the database, or a newer deletion was marked meanwhile. */
  deferred?: "transaction" | "busy" | "newer";
  /** Bytes the database file is smaller by, when the scrub ran. */
  freedBytes?: number;
}

/** SQLite reports a lock that outwaited busy_timeout as SQLITE_BUSY (5) or SQLITE_LOCKED (6). */
export function isBusyError(error: unknown): boolean {
  const failure = error as { errcode?: number; code?: string; message?: string } | null;
  const primary = typeof failure?.errcode === "number" ? failure.errcode & 0xff : undefined;
  return primary === 5 || primary === 6 || /locked|busy/i.test(failure?.message ?? "");
}

/**
 * `PRAGMA secure_delete = ON` zeroes freed cells inside b-tree pages, but the pages that a DELETE changed are written to the
 * WAL, and the old image stays in earlier WAL frames until a checkpoint truncates it. It also does not reach the shadow
 * tables of the FTS5 full-text index, which keeps deleted rows as tombstones inside its segments.
 *
 * So a scrub: rebuilds the full-text index from the records that remain (old segments and shadow tables are dropped),
 * rebuilds the database without free pages (`VACUUM`), and copies the new pages into solum.db and cuts the WAL to zero
 * bytes (`wal_checkpoint(TRUNCATE)`).
 *
 * Never call this inside an open transaction: SQLite refuses VACUUM there.
 */
export function scrubDatabase(sqlite: DatabaseSync): ScrubResult {
  try {
    resetSearchIndex(sqlite);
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
