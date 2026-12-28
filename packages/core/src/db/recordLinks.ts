import type { DatabaseSync } from "node:sqlite";
import type { OneDbRecord } from "../types.js";
import type { OneDb } from "./oneDb.js";

/**
 * One record is part of another, such as a task of a project. `trash_links` keeps this for a record in the trash. When both
 * records are there, only the one that was deleted first has it, and hands it over when it comes back before the other.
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

/** Makes a record part of another one, or ends that. Null when one of them does not exist. */
export function setPartOf(db: OneDb, partId: string, wholeId: string, on: boolean): OneDbRecord | null {
  if (partId === wholeId) throw new TypeError("A record cannot be part of itself.");
  return db.transaction(() => {
    const part = db.getRecord(partId);
    if (!part || !db.getRecord(wholeId)) return null;
    if (on) {
      if (db.sqlite.prepare("SELECT 1 FROM record_links WHERE part_id = ? AND whole_id = ?").get(wholeId, partId)) {
        throw new TypeError("The other record is already part of this one. Remove that first.");
      }
      db.sqlite.prepare("INSERT OR IGNORE INTO record_links (part_id, whole_id, created_at) VALUES (?, ?, ?)").run(partId, wholeId, new Date().toISOString());
    } else db.sqlite.prepare("DELETE FROM record_links WHERE part_id = ? AND whole_id = ?").run(partId, wholeId);
    return db.getRecord(partId);
  });
}

/** Before the record goes. The caller holds the transaction. */
export function keepLinks(sqlite: DatabaseSync, trashId: number | bigint, recordId: string): void {
  sqlite.prepare("INSERT INTO trash_links SELECT ?1, part_id, whole_id, created_at FROM record_links WHERE part_id = ?2 OR whole_id = ?2").run(trashId, recordId);
}

/** After the record is back, and before its row in the trash goes. The caller holds the transaction. */
export function bringLinksBack(sqlite: DatabaseSync, trashId: number, recordId: string): void {
  const exists = sqlite.prepare("SELECT 1 FROM records WHERE id = ?");
  // The newest, because only that one can still have been there when this record was deleted.
  const inTrash = sqlite.prepare("SELECT MAX(id) AS id FROM trash WHERE json_extract(record, '$.id') = ? AND id <> ?");
  for (const { part_id: part, whole_id: whole, created_at: at } of sqlite.prepare("SELECT * FROM trash_links WHERE trash_id = ?").all(trashId)) {
    const other = (part === recordId ? whole : part) as string;
    if (exists.get(other)) {
      sqlite.prepare("INSERT OR IGNORE INTO record_links SELECT ?1, ?2, ?3 WHERE NOT EXISTS (SELECT 1 FROM record_links WHERE part_id = ?2 AND whole_id = ?1)").run(part!, whole!, at!);
      continue;
    }
    const heir = inTrash.get(other, trashId)?.id;
    if (heir) sqlite.prepare("INSERT OR IGNORE INTO trash_links VALUES (?, ?, ?, ?)").run(heir, part!, whole!, at!);
  }
}
