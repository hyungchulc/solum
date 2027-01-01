import type { DatabaseSync } from "node:sqlite";
import { terms } from "../memory/ranking.js";

/** Raise this when terms() changes, so that existing workspaces build their index again. */
export const INDEX_VERSION = 3;
export const VERSION_KEY = "search.indexVersion";

// Triggers note what changed, whichever process or module wrote it, and the next search indexes it. Deleted text leaves at
// once. The index holds terms only, so the text itself is not stored twice. terms() alone decides what counts as the same
// word, so SQLite must neither drop accents nor split at marks by itself.
//
// FTS5 keeps deleted rows as tombstones inside opaque segments and SQLite's secure_delete does not reach its shadow tables.
// So the scrub has FTS5 merge all segments into a new one (cleanSearchIndex), which is what actually removes the terms of a
// deleted record from the index and its shadow tables.
export const SEARCH_INDEX_SQL = `
DROP TRIGGER IF EXISTS search_record_added;
DROP TRIGGER IF EXISTS search_record_changed;
DROP TRIGGER IF EXISTS search_record_deleted;
DROP TRIGGER IF EXISTS search_moment_added;
DROP TRIGGER IF EXISTS search_moment_changed;
DROP TRIGGER IF EXISTS search_moment_deleted;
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
-- Moments are found by the search too, in a group of their own (#957); the same index holds both.
CREATE TRIGGER search_moment_added AFTER INSERT ON moments BEGIN
  INSERT OR IGNORE INTO search_pending VALUES (new.id);
END;
CREATE TRIGGER search_moment_changed AFTER UPDATE OF title, body, app_name, properties ON moments
WHEN old.title <> new.title OR old.body <> new.body OR old.app_name <> new.app_name
  OR json_extract(old.properties, '$.appName') IS NOT json_extract(new.properties, '$.appName') BEGIN
  INSERT OR IGNORE INTO search_pending VALUES (new.id);
END;
CREATE TRIGGER search_moment_deleted AFTER DELETE ON moments BEGIN
  DELETE FROM search_index WHERE rowid = (SELECT doc FROM search_docs WHERE record_id = old.id);
  DELETE FROM search_docs WHERE record_id = old.id;
  DELETE FROM search_pending WHERE record_id = old.id;
END;
INSERT INTO search_pending SELECT id FROM records UNION SELECT id FROM moments;
`;

/** What a built search index consists of, all or nothing. */
const INDEX_OBJECTS: readonly { name: string; type: "table" | "trigger" }[] = [
  { name: "search_index", type: "table" },
  { name: "search_docs", type: "table" },
  { name: "search_pending", type: "table" },
  { name: "search_record_added", type: "trigger" },
  { name: "search_record_changed", type: "trigger" },
  { name: "search_record_deleted", type: "trigger" },
  { name: "search_moment_added", type: "trigger" },
  { name: "search_moment_changed", type: "trigger" },
  { name: "search_moment_deleted", type: "trigger" },
];

/** What the index has of a record beside its text. */
export const headingOf = (row: Record<string, unknown>) => [row.title, row.app ?? "", ...(JSON.parse(row.tags as string) as string[])].join("\n");
export const indexed = (text: string) => [...terms(text)].map(({ term }) => term).join(" ");

/**
 * For a search by the letters as they are. The Finder keeps "한" and "é" in parts, and people type them as one letter, so both
 * sides are put together. `nfc` is of OneDb. It takes a while on long texts, and a query without such letters does not need it.
 */
export function holds(query: string) {
  const whole = /[^\x00-\x7f]/.test(query);
  return {
    pattern: `%${query.trim().normalize("NFC").replace(/[\\%_]/g, "\\$&")}%`,
    where: (column: string, pattern = "?") => `${whole ? `nfc(${column})` : column} LIKE ${pattern} ESCAPE '\\'`,
  };
}

/** The stored index version, read straight from the settings table. Undefined when it was never written or cannot be read. */
export function storedSearchIndexVersion(sqlite: DatabaseSync): number | undefined {
  try {
    const row = sqlite.prepare("SELECT value FROM settings WHERE key = ?").get(VERSION_KEY) as { value?: string } | undefined;
    if (typeof row?.value !== "string") return undefined;
    const parsed = JSON.parse(row.value) as unknown;
    return typeof parsed === "number" ? parsed : undefined;
  } catch {
    return undefined;
  }
}

/** Writes the index version of this build. Call it in the same transaction as the index tables it describes. */
export function writeSearchIndexVersion(sqlite: DatabaseSync): void {
  sqlite
    .prepare(
      `INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
    )
    .run(VERSION_KEY, JSON.stringify(INDEX_VERSION), new Date().toISOString());
}

/** True when the full-text index and every table and trigger that belongs to it exist. */
export function searchIndexIsComplete(sqlite: DatabaseSync): boolean {
  const rows = sqlite.prepare("SELECT name, type FROM sqlite_schema WHERE name IN ('search_index', 'search_docs', 'search_pending', 'search_record_added', 'search_record_changed', 'search_record_deleted', 'search_moment_added', 'search_moment_changed', 'search_moment_deleted')").all() as { name: string; type: string }[];
  const have = new Set(rows.map(({ name, type }) => `${type}:${name}`));
  return INDEX_OBJECTS.every(({ name, type }) => have.has(`${type}:${name}`));
}

/** Whether the index needs to be built again: never built at this version, or left incomplete by an interrupted build. */
export function searchIndexNeedsBuild(sqlite: DatabaseSync): boolean {
  return storedSearchIndexVersion(sqlite) !== INDEX_VERSION || !searchIndexIsComplete(sqlite);
}

/**
 * Drops the full-text index with all its shadow tables and builds it empty again, queueing every record that is still
 * there. Terms of deleted records that stayed in FTS5 segments are gone with the old tables. The whole rebuild runs in
 * one transaction together with the index version, so an interruption leaves either the old index or the new one, never
 * a missing table with a version that says it is built. A partial or missing index left by an earlier run is rebuilt
 * too. Returns false when the workspace never built a search index (nothing to erase or repair).
 */
export function resetSearchIndex(sqlite: DatabaseSync): boolean {
  if (!searchIndexIsComplete(sqlite) && storedSearchIndexVersion(sqlite) === undefined && !hasAnyIndexObject(sqlite)) return false;
  const rebuild = () => {
    sqlite.exec(SEARCH_INDEX_SQL);
    writeSearchIndexVersion(sqlite);
  };
  // The scrub runs outside a transaction; a direct caller inside one keeps it and gets the rebuild with its commit.
  if ((sqlite as { isTransaction?: boolean }).isTransaction === true) {
    rebuild();
    return true;
  }
  sqlite.exec("BEGIN IMMEDIATE");
  try {
    rebuild();
    sqlite.exec("COMMIT");
  } catch (error) {
    try { sqlite.exec("ROLLBACK"); } catch { /* Nothing was open to roll back. */ }
    throw error;
  }
  return true;
}

function hasAnyIndexObject(sqlite: DatabaseSync): boolean {
  return sqlite.prepare("SELECT 1 FROM sqlite_schema WHERE name IN ('search_index', 'search_docs', 'search_pending', 'search_record_added', 'search_record_changed', 'search_record_deleted', 'search_moment_added', 'search_moment_changed', 'search_moment_deleted') LIMIT 1").get() !== undefined;
}
