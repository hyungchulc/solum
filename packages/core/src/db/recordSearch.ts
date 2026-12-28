import { randomUUID } from "node:crypto";
import type { SQLInputValue } from "node:sqlite";
import { setImmediate } from "node:timers/promises";
import { matchesPrefix, queryTerms, rankPages, terms } from "../memory/ranking.js";
import type { RecordType } from "../types.js";
import { toMillis, type OneDb } from "./oneDb.js";

/** Raise this when terms() changes, so that existing workspaces build their index again. */
const INDEX_VERSION = 1;
const VERSION_KEY = "search.indexVersion";
const BATCH = 500;
const HISTORY_LIMIT = 200;
const TITLE_WEIGHT = 3;
const EXCERPT_LENGTH = 280;

// Triggers note what changed, whichever process or module wrote it, and the next search indexes it. Deleted text leaves at
// once. The index holds terms only, so the text itself is not stored twice.
const INDEX = `
DROP TRIGGER IF EXISTS search_record_added;
DROP TRIGGER IF EXISTS search_record_changed;
DROP TRIGGER IF EXISTS search_record_deleted;
DROP TABLE IF EXISTS search_index;
DROP TABLE IF EXISTS search_docs;
DROP TABLE IF EXISTS search_pending;
CREATE TABLE search_docs (doc INTEGER PRIMARY KEY, record_id TEXT NOT NULL UNIQUE);
CREATE TABLE search_pending (record_id TEXT PRIMARY KEY) WITHOUT ROWID;
CREATE VIRTUAL TABLE search_index USING fts5(title, body, content='', contentless_delete=1);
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

const HISTORY = `
CREATE TABLE IF NOT EXISTS search_history (
  id TEXT PRIMARY KEY,
  query TEXT NOT NULL,
  filters TEXT NOT NULL,
  hits TEXT NOT NULL,
  searched_at TEXT NOT NULL
);
`;

/** When something happened, in milliseconds. A date without a time is a local day. */
const HAPPENED = "COALESCE(r.start_at, r.due_at, r.created_at)";
const HAPPENED_MS = `unixepoch(${HAPPENED}, CASE length(${HAPPENED}) WHEN 10 THEN 'utc' ELSE 'subsec' END) * 1000`;

export interface RecordSearchFilters {
  type?: RecordType;
  /** The app a capture came from. */
  app?: string;
  since?: string;
  until?: string;
}

export interface RecordSearchHit {
  recordId: string;
  type: RecordType;
  title: string;
  /** When it happened: the start, else the due date, else when it was saved. */
  at: string;
  app?: string;
  /** The part of the text that says most about the query. */
  excerpt: string;
  score: number;
}

export interface SavedSearch {
  id: string;
  query: string;
  filters: RecordSearchFilters;
  searchedAt: string;
  hitCount: number;
}

type Row = Record<string, unknown>;

const toSaved = (row: Row): SavedSearch => ({
  id: row.id as string,
  query: row.query as string,
  filters: JSON.parse(row.filters as string) as RecordSearchFilters,
  searchedAt: row.searched_at as string,
  hitCount: (JSON.parse(row.hits as string) as unknown[]).length,
});

const indexed = (text: string) => [...terms(text)].map(({ term }) => term).join(" ");

/** Ranked search over One DB, such as imported screen captures, and the searches the user ran before. */
export class RecordSearch {
  constructor(private readonly db: OneDb) {
    db.sqlite.exec(HISTORY);
    if (db.getSetting(VERSION_KEY) === INDEX_VERSION) return;
    db.transaction(() => {
      if (db.getSetting(VERSION_KEY) === INDEX_VERSION) return;
      db.sqlite.exec(INDEX);
      db.setSetting(VERSION_KEY, INDEX_VERSION);
    });
  }

  /** Best first. Records that were added or changed since the last search are indexed before it. */
  async search(query: string, { type, app, since, until, limit = 50 }: RecordSearchFilters & { limit?: number } = {}): Promise<RecordSearchHit[]> {
    const wanted = queryTerms(query);
    if (!wanted.length) return [];
    await this.catchUp();

    const clauses = ["search_index MATCH ?"];
    const params: SQLInputValue[] = [wanted.map((term) => `"${term}"${matchesPrefix(term) ? "*" : ""}`).join(" OR ")];
    const filter = (clause: string, value: SQLInputValue | undefined) => {
      if (value === undefined) return;
      clauses.push(clause);
      params.push(value);
    };
    filter("r.type = ?", type);
    filter("lower(json_extract(r.properties, '$.appName')) = lower(?)", app);
    filter(`${HAPPENED_MS} >= ?`, since && toMillis(since));
    filter(`${HAPPENED_MS} <= ?`, until && toMillis(until, true));

    const found = this.db.sqlite
      .prepare(
        `SELECT r.id, -bm25(search_index, ${TITLE_WEIGHT}, 1) AS score
         FROM search_index JOIN search_docs d ON d.doc = search_index.rowid JOIN records r ON r.id = d.record_id
         WHERE ${clauses.join(" AND ")} ORDER BY score DESC, ${HAPPENED_MS} DESC, r.id LIMIT ?`,
      )
      .all(...params, Math.max(0, Math.floor(limit)))
      .map((row) => [row.id as string, row.score as number] as const);
    return this.describe(query, found);
  }

  /** Keeps a search for later. The same search again replaces the earlier one. Only which records it found is stored, not their text. */
  save(query: string, filters: RecordSearchFilters, hits: RecordSearchHit[]): SavedSearch {
    const kept = JSON.stringify(Object.fromEntries((["type", "app", "since", "until"] as const).flatMap((key) =>
      filters[key] === undefined ? [] : [[key, filters[key]]])));
    return this.db.transaction(() => {
      this.db.sqlite.prepare("DELETE FROM search_history WHERE query = ? AND filters = ?").run(query, kept);
      const row = this.db.sqlite
        .prepare("INSERT INTO search_history (id, query, filters, hits, searched_at) VALUES (?, ?, ?, ?, ?) RETURNING *")
        .get(randomUUID(), query, kept, JSON.stringify(hits.map(({ recordId, score }) => [recordId, score])), new Date().toISOString())!;
      this.db.sqlite
        .prepare("DELETE FROM search_history WHERE rowid NOT IN (SELECT rowid FROM search_history ORDER BY rowid DESC LIMIT ?)")
        .run(HISTORY_LIMIT);
      return toSaved(row);
    });
  }

  /** Newest first. */
  history(): SavedSearch[] {
    return this.db.sqlite.prepare("SELECT * FROM search_history ORDER BY rowid DESC").all().map(toSaved);
  }

  /** What a saved search found then, without searching again. Records that were deleted since are left out. */
  reopen(id: string): { search: SavedSearch; hits: RecordSearchHit[] } | null {
    const row = this.db.sqlite.prepare("SELECT * FROM search_history WHERE id = ?").get(id);
    if (!row) return null;
    return { search: toSaved(row), hits: this.describe(row.query as string, JSON.parse(row.hits as string) as [string, number][]) };
  }

  /** Forgets one saved search, or all of them. Returns how many. */
  forget(id?: string): number {
    const { changes } = id === undefined
      ? this.db.sqlite.prepare("DELETE FROM search_history").run()
      : this.db.sqlite.prepare("DELETE FROM search_history WHERE id = ?").run(id);
    return Number(changes);
  }

  private describe(query: string, found: readonly (readonly [string, number])[]): RecordSearchHit[] {
    const select = this.db.sqlite.prepare(
      `SELECT r.id, r.type, r.title, r.body, ${HAPPENED} AS at, json_extract(r.properties, '$.appName') AS app FROM records r WHERE r.id = ?`,
    );
    return found.flatMap(([id, score]) => {
      const row = select.get(id);
      if (!row) return [];
      const [best] = rankPages(query, [{ path: "", title: "", content: row.body as string }]);
      const text = (row.body as string).normalize("NFC").split(/\r?\n/)[best?.line ?? 0]!;
      const start = Math.max(0, (best?.at ?? 0) - 80);
      return [{
        recordId: id,
        type: row.type as RecordType,
        title: row.title as string,
        at: row.at as string,
        ...(row.app !== null && { app: String(row.app) }),
        excerpt: text.slice(start, start + EXCERPT_LENGTH).trim(),
        score,
      }];
    });
  }

  /** Indexes what changed since the last time. It pauses between batches, so a large import does not hold up everything else. */
  async catchUp(): Promise<void> {
    const { sqlite } = this.db;
    const batch = sqlite.prepare(
      `SELECT p.record_id AS id, d.doc, r.title, r.body, r.tags, json_extract(r.properties, '$.appName') AS app
       FROM search_pending p JOIN records r ON r.id = p.record_id LEFT JOIN search_docs d ON d.record_id = p.record_id LIMIT ${BATCH}`,
    );
    const addDoc = sqlite.prepare("INSERT INTO search_docs (record_id) VALUES (?)");
    const drop = sqlite.prepare("DELETE FROM search_index WHERE rowid = ?");
    const add = sqlite.prepare("INSERT INTO search_index (rowid, title, body) VALUES (?, ?, ?)");
    const done = sqlite.prepare("DELETE FROM search_pending WHERE record_id = ?");
    while (sqlite.prepare("SELECT 1 FROM search_pending LIMIT 1").get()) {
      this.db.transaction(() => {
        for (const row of batch.all()) {
          if (row.doc !== null) drop.run(row.doc as number);
          const doc = row.doc ?? addDoc.run(row.id as string).lastInsertRowid;
          const heading = [row.title, row.app ?? "", ...(JSON.parse(row.tags as string) as string[])].join("\n");
          add.run(doc as number, indexed(heading), indexed(row.body as string));
          done.run(row.id as string);
        }
      });
      await setImmediate();
    }
  }
}
