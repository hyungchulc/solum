import { createHash } from "node:crypto";
import { mkdirSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { OneDb } from "../db/oneDb.js";

const SQLITE_BUSY = 5;

/** Beside the database. It is in no backup, and a restore leaves it as it is. */
export function locksFolder({ dbPath, workspaceDir }: Pick<OneDb, "dbPath" | "workspaceDir">): string {
  return join(dbPath === ":memory:" ? workspaceDir : dirname(dbPath), "locks");
}

/**
 * Holds one job for this caller, across processes, until the returned function is called. Null when it is taken.
 *
 * The lock is an open SQLite write transaction on a file of its own. The operating system drops it when the process
 * ends, however it ends, so there is no timeout that a slow run or a sleeping computer could outlast.
 */
export function lockJob(db: Pick<OneDb, "dbPath" | "workspaceDir">, jobId: string): (() => void) | null {
  const file = db.dbPath === ":memory:" ? "memory" : basename(db.dbPath), dir = locksFolder(db);
  mkdirSync(dir, { recursive: true });
  const id = createHash("sha256").update(jobId).digest("hex").slice(0, 16);
  const lock = new DatabaseSync(join(dir, `${file}-${id}`));
  try {
    lock.exec("PRAGMA busy_timeout = 0; BEGIN IMMEDIATE");
  } catch (error) {
    lock.close();
    if ((error as { errcode?: number }).errcode === SQLITE_BUSY) return null;
    throw error;
  }
  return () => lock.close();
}
