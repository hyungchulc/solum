import type { DatabaseSync } from "node:sqlite";
import type { OneDbRecord } from "../types.js";
import type { OneDb } from "./oneDb.js";
import { told } from "../texts.js";

/**
 * One record is part of another, such as a task of a project. `trash_links` keeps this for a record in the trash. When both
 * records are there, only the one that was deleted first has it, and hands it over when it comes back before the other.
 * A link that leads to or from a moment is kept beside them in `moment_links` (#957).
 */
export const LINKS_SCHEMA = `
CREATE TABLE IF NOT EXISTS record_links (
  part_id TEXT NOT NULL REFERENCES records(id) ON DELETE CASCADE,
  whole_id TEXT NOT NULL REFERENCES records(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL,
  PRIMARY KEY (part_id, whole_id)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS idx_record_links_whole ON record_links(whole_id);
CREATE TABLE IF NOT EXISTS trash_links (
  trash_id INTEGER NOT NULL REFERENCES trash(id) ON DELETE CASCADE,
  part_id TEXT NOT NULL,
  whole_id TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (trash_id, part_id, whole_id)
) WITHOUT ROWID;
`;

/** Whether `id` names a moment rather than a record (#957). */
export function isMomentId(sqlite: DatabaseSync, id: string): boolean {
  return sqlite.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'moments'").get() !== undefined
    && sqlite.prepare("SELECT 1 FROM moments WHERE id = ?").get(id) !== undefined;
}

/** Whether a link between these two belongs with the moments. */
function usesMoments(sqlite: DatabaseSync, partId: string, wholeId: string): boolean {
  return isMomentId(sqlite, partId) || isMomentId(sqlite, wholeId);
}

/** Whether `partId` is `wholeId` or something that it is part of, however far up. Then the link would make a circle. */
function closesCircle(sqlite: DatabaseSync, partId: string, wholeId: string): boolean {
  return sqlite.prepare(
    `WITH RECURSIVE above(id) AS (SELECT ?1
       UNION SELECT whole_id FROM record_links JOIN above ON part_id = above.id
       UNION SELECT whole_id FROM moment_links JOIN above ON part_id = above.id)
     SELECT 1 FROM above WHERE id = ?2`,
  ).get(wholeId, partId) !== undefined;
}

/** Nothing happens when one of them is not there, or when it would close a circle. The caller holds the transaction. */
export function linkRecords(sqlite: DatabaseSync, partId: string, wholeId: string): void {
  if (partId === wholeId || closesCircle(sqlite, partId, wholeId)) return;
  if (usesMoments(sqlite, partId, wholeId)) {
    sqlite.prepare(`INSERT OR IGNORE INTO moment_links (part_id, whole_id, created_at)
      SELECT ?1, ?2, ?3
      WHERE (EXISTS (SELECT 1 FROM records WHERE id = ?1) OR EXISTS (SELECT 1 FROM moments WHERE id = ?1))
        AND (EXISTS (SELECT 1 FROM records WHERE id = ?2) OR EXISTS (SELECT 1 FROM moments WHERE id = ?2))`).run(partId, wholeId, new Date().toISOString());
    return;
  }
  sqlite.prepare("INSERT OR IGNORE INTO record_links (part_id, whole_id, created_at) SELECT ?1, id, ?3 FROM records WHERE id = ?2").run(partId, wholeId, new Date().toISOString());
}

/** Makes a record part of another one, or ends that. Null when one of them does not exist. */
export function setPartOf(db: OneDb, partId: string, wholeId: string, on: boolean): OneDbRecord | null {
  if (partId === wholeId) throw told(TypeError, "A record cannot be part of itself.");
  return db.transaction(() => {
    const part = db.getRecord(partId);
    if (!part || !db.getRecord(wholeId)) return null;
    if (on) {
      if (closesCircle(db.sqlite, partId, wholeId)) throw told(TypeError, "The other record is already part of this one, directly or through others. Remove that link first.");
      if (usesMoments(db.sqlite, partId, wholeId)) db.sqlite.prepare("INSERT OR IGNORE INTO moment_links (part_id, whole_id, created_at) VALUES (?, ?, ?)").run(partId, wholeId, new Date().toISOString());
      else db.sqlite.prepare("INSERT OR IGNORE INTO record_links (part_id, whole_id, created_at) VALUES (?, ?, ?)").run(partId, wholeId, new Date().toISOString());
    } else {
      db.sqlite.prepare("DELETE FROM record_links WHERE part_id = ? AND whole_id = ?").run(partId, wholeId);
      db.sqlite.prepare("DELETE FROM moment_links WHERE part_id = ? AND whole_id = ?").run(partId, wholeId);
    }
    return db.getRecord(partId);
  });
}

/** Before the record goes. The caller holds the transaction. */
export function keepLinks(sqlite: DatabaseSync, trashId: number | bigint, recordId: string): void {
  sqlite.prepare("INSERT INTO trash_links SELECT ?1, part_id, whole_id, created_at FROM record_links WHERE part_id = ?2 OR whole_id = ?2").run(trashId, recordId);
  // A link that leads to or from a moment stays here as well, and comes back with the record.
  if (sqlite.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'moment_links'").get()) {
    sqlite.prepare("INSERT INTO trash_links SELECT ?1, part_id, whole_id, created_at FROM moment_links WHERE part_id = ?2 OR whole_id = ?2").run(trashId, recordId);
  }
}

/** After the record is back, and before its row in the trash goes. The caller holds the transaction. */
export function bringLinksBack(sqlite: DatabaseSync, trashId: number, recordId: string): void {
  const exists = (id: string) => sqlite.prepare("SELECT 1 FROM records WHERE id = ?").get(id) !== undefined || isMomentId(sqlite, id);
  // The newest, because only that one can still have been there when this record was deleted.
  const inTrash = sqlite.prepare("SELECT MAX(id) AS id FROM trash WHERE json_extract(record, '$.id') = ? AND id <> ?");
  for (const { part_id: part, whole_id: whole, created_at: at } of sqlite.prepare("SELECT * FROM trash_links WHERE trash_id = ?").all(trashId)) {
    const other = (part === recordId ? whole : part) as string;
    if (exists(other)) {
      // The user may have linked the others the other way round meanwhile. What they did last stays.
      if (!closesCircle(sqlite, part as string, whole as string)) {
        if (usesMoments(sqlite, part as string, whole as string)) sqlite.prepare("INSERT OR IGNORE INTO moment_links VALUES (?, ?, ?)").run(part!, whole!, at!);
        else sqlite.prepare("INSERT OR IGNORE INTO record_links VALUES (?, ?, ?)").run(part!, whole!, at!);
      }
      continue;
    }
    const heir = inTrash.get(other, trashId)?.id;
    if (heir) sqlite.prepare("INSERT OR IGNORE INTO trash_links VALUES (?, ?, ?, ?)").run(heir, part!, whole!, at!);
  }
}
