import { randomUUID } from "node:crypto";
import type { OneDb } from "@solum/core";

type Records = ReturnType<OneDb["recordsAtHand"]>;
type Mark = { workspaceKey: string; stamp: string; recordsRevision: string };
export type BootstrapRecords = (Records & { recordsRevision?: string }) | { recordsRevision: string; recordsUnchanged: true };

// One opaque revision per open database handle, never shared by a daemon
// restart or workspace restore. No record data is retained server-side.
const marks = new WeakMap<OneDb, Mark>();
function stamp(db: OneDb): string {
  // Same-connection writes (including raw SQL, bookmarks, links and triggers)
  // change total_changes; committed writes from another connection change
  // data_version. Unrelated writes may conservatively invalidate the mark.
  const local = db.sqlite.prepare("SELECT total_changes() AS n").get()!.n;
  const external = db.sqlite.prepare("PRAGMA data_version").get()!.data_version;
  return JSON.stringify([String(local), String(external)]);
}

export function bootstrapRecords(db: OneDb, workspaceKey: string, seen: unknown): BootstrapRecords {
  // Do not issue a reusable revision for data inside someone else's transaction,
  // or when SQLite cannot report whether a transaction is already open.
  if (db.sqlite.isTransaction !== false) return db.recordsAtHand();
  const before = stamp(db), previous = marks.get(db);
  if (previous?.workspaceKey === workspaceKey && previous.stamp === before && previous.recordsRevision === seen) {
    return { recordsRevision: previous.recordsRevision, recordsUnchanged: true };
  }

  // recordsAtHand hydrates links/bookmarks/etc and counts captures in separate
  // statements. Keep them in one read snapshot, and refuse to mint a mark
  // if another writer committed between the opening and closing stamps.
  db.sqlite.exec("BEGIN");
  let records: Records;
  try {
    records = db.recordsAtHand();
    db.sqlite.exec("COMMIT");
  } catch (error) {
    if (db.sqlite.isTransaction) db.sqlite.exec("ROLLBACK");
    throw error;
  }
  if (stamp(db) !== before) {
    marks.delete(db);
    return records;
  }
  const mark = previous?.workspaceKey === workspaceKey && previous.stamp === before
    ? previous : { workspaceKey, stamp: before, recordsRevision: randomUUID() };
  marks.set(db, mark);
  return { ...records, recordsRevision: mark.recordsRevision };
}
