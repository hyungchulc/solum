import type { DatabaseSync } from "node:sqlite";
import { terms } from "../memory/ranking.js";

/** Raise this when terms() changes, so that existing workspaces build their index again. */
export const INDEX_VERSION = 2;
export const VERSION_KEY = "search.indexVersion";

// Triggers note what changed, whichever process or module wrote it, and the next search indexes it. Deleted text leaves at
// once. The index holds terms only, so the text itself is not stored twice. terms() alone decides what counts as the same
// word, so SQLite must neither drop accents nor split at marks by itself.
//
// FTS5 keeps deleted rows as tombstones inside opaque segments and SQLite's secure_delete does not reach its shadow tables.
// So a rebuild from the records that remain (resetSearchIndex, run by the scrub) is what actually removes the terms of a
// deleted record from the index and its shadow tables.
export const SEARCH_INDEX_SQL = `
DROP TRIGGER IF EXISTS search_record_added;
DROP TRIGGER IF EXISTS search_record_changed;
DROP TRIGGER IF EXISTS search_record_deleted;
DROP TABLE IF EXISTS search_index;
DROP TABLE IF EXISTS search_docs;
DROP TABLE IF EXISTS search_pending;
CREATE TABLE search_docs (doc INTEGER PRIMARY KEY, record_id TEXT NOT NULL UNIQUE);
CREATE TABLE search_pending (record_id TEXT PRIMARY KEY) WITHOUT ROWID;
CREATE VIRTUAL TABLE search_index USING fts5(title, body, content='', contentless_delete=1,
  tokenize="unicode61 remove_diacritics 0 categories 'L* N* M* Co'");
CREATE TRIGGER search_record_added AFTER INSERT ON records BEGIN
  INSERT OR IGNORE INTO search_pending VALUES (new.id);
END;
CREATE TRIGGER search_record_changed AFTER UPDATE OF title, body, tags, properties ON records
WHEN old.title <> new.title OR old.body <> new.body OR old.tags <> new.tags
  OR json_extract(old.properties, '$.appName') IS NOT json_extract(new.properties, '$.appName') BEGIN
  INSERT OR IGNORE INTO search_pending VALUES (new.id);
END;
CREATE TRIGGER search_record_deleted AFTER DELETE ON records BEGIN
  DELETE FROM search_index WHERE rowid = (SELECT doc FROM search_docs WHERE record_id = old.id);
  DELETE FROM search_docs WHERE record_id = old.id;
  DELETE FROM search_pending WHERE record_id = old.id;
END;
INSERT INTO search_pending SELECT id FROM records;
`;

export const indexed = (text: string) => [...terms(text)].map(({ term }) => term).join(" ");

/**
 * Drops the full-text index with all its shadow tables and builds it empty again, queueing every record that is still
 * there. Terms of deleted records that stayed in FTS5 segments are gone with the old tables. Returns false when the
 * workspace has no search index yet (nothing to erase).
 */
export function resetSearchIndex(sqlite: DatabaseSync): boolean {
  const exists = sqlite.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'search_index'").get();
  if (!exists) return false;
  sqlite.exec(SEARCH_INDEX_SQL);
  return true;
}
