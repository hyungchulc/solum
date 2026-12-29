import type { DatabaseSync } from "node:sqlite";

/** Left in the database folder while deleted pages may still be in the file or its WAL. */
export const SCRUB_PENDING_FILE = ".scrub-pending";

export interface ScrubResult {
  /** The database file and its WAL hold no old copies of deleted rows any more. */
  scrubbed: boolean;
  /** Why it waits: a transaction is open, or another connection holds the database. */
  deferred?: "transaction" | "busy";
}

/** SQLite reports a lock that outwaited busy_timeout as SQLITE_BUSY (5) or SQLITE_LOCKED (6). */
export function isBusyError(error: unknown): boolean {
  const failure = error as { errcode?: number; code?: string; message?: string } | null;
  const primary = typeof failure?.errcode === "number" ? failure.errcode & 0xff : undefined;
  return primary === 5 || primary === 6 || /locked|busy/i.test(failure?.message ?? "");
}

/**
 * `PRAGMA secure_delete = ON` zeroes freed cells inside b-tree pages, but the pages that a DELETE changed are written to the
 * WAL, and the old image stays in earlier WAL frames until a checkpoint truncates it. VACUUM rebuilds the database without
 * free pages, and the checkpoint after it copies the new pages into solum.db and cuts the WAL to zero bytes.
 *
 * Never call this inside an open transaction: SQLite refuses VACUUM there.
 */
export function scrubDatabase(sqlite: DatabaseSync): ScrubResult {
  try {
    sqlite.exec("VACUUM");
    const checkpoint = sqlite.prepare("PRAGMA wal_checkpoint(TRUNCATE)").get() as { busy?: number | bigint } | undefined;
    if (Number(checkpoint?.busy ?? 0) !== 0) return { scrubbed: false, deferred: "busy" };
    return { scrubbed: true };
  } catch (error) {
    if (isBusyError(error)) return { scrubbed: false, deferred: "busy" };
    // SQLite refuses VACUUM inside a transaction even when the caller opened it without OneDb.transaction.
    if (/within a transaction/i.test((error as Error).message)) return { scrubbed: false, deferred: "transaction" };
    throw error;
  }
}
