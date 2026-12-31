import { randomUUID } from "node:crypto";
import type { SQLInputValue } from "node:sqlite";
import { setTimeout } from "node:timers/promises";
import { excerptAround, matchesPrefix, queryTerms, rankPages, scorePages, shortWords, standingAlone } from "../memory/ranking.js";
import type { RecordType } from "../types.js";
import { isIncognito } from "../incognito/session.js";
import { SPOKEN_CAPTURE } from "../timeline/captureWindow.js";
import { toMillis, type OneDb } from "./oneDb.js";
import { catchUp, leftToIndex } from "./indexing.js";
import { headingOf, SEARCH_INDEX_SQL as INDEX, searchIndexNeedsBuild, writeSearchIndexVersion } from "./searchIndex.js";

const HISTORY_LIMIT = 200;
const TITLE_WEIGHT = 3;
/** As many of the newest matches are read and ranked when only some records may count. */
const CANDIDATES = 1000;
/** As long as somebody hardly notices. A few new records are indexed well within it. */
const PATIENCE_MS = 150;

const HISTORY = `
CREATE TABLE IF NOT EXISTS saved_searches (
  id TEXT PRIMARY KEY,
  query TEXT NOT NULL,
  filters TEXT NOT NULL,
  searched_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS saved_search_hits (
  search_id TEXT NOT NULL REFERENCES saved_searches(id) ON DELETE CASCADE,
  position INTEGER NOT NULL,
  -- A record can come back under the same id, such as after another import. By then this row is gone.
  record_id TEXT NOT NULL REFERENCES records(id) ON DELETE CASCADE,
  score REAL NOT NULL,
  PRIMARY KEY (search_id, position)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS saved_search_hits_record ON saved_search_hits(record_id);
`;

/** When something happened. */
export const HAPPENED = "COALESCE(r.start_at, r.due_at, r.created_at)";
/** The same in milliseconds. A date without a time is a local day, and a time without a zone is local too. */
export const HAPPENED_MS = `unixepoch(${HAPPENED}, CASE WHEN substr(${HAPPENED}, 11) GLOB '*[-+Zz]*' THEN '+0 days' ELSE 'utc' END, 'subsec') * 1000`;

export interface RecordSearchFilters {
  type?: RecordType;
  /** Restrict to actual saved meeting events, not arbitrary calendar events. */
  meeting?:true;
  /** False leaves out what was captured of the screen, which is usually most of all that is kept. */
  captures?: false;
  /** The app a capture came from. */
  app?: string;
  /** Only records still open, or only those done or archived, so that finished ones do not use up the sources of a question about what waits. */
  state?: "open" | "finished";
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
  /** Of a task that repeats. */
  repeats?: true;
  /** A capture of what was said. It has no picture, and stands below the timeline at its time. */
  spoken?: true;
  /** The part of the text that says most about the query, or its start when `inText` is false. */
  excerpt: string;
  /** False when the words are only in the title, the app or a tag. */
  inText: boolean;
  /** The line of the text that the excerpt is from, counted from 1. */
  line?: number;
  score: number;
}

export interface SavedSearch {
  id: string;
  query: string;
  filters: RecordSearchFilters;
  searchedAt: string;
  /** Without records that were deleted since. */
  hitCount: number;
}

/** Which of `records r` somebody may read, as SQL with the values that it names. */
export interface Readable { clause: string; values: Record<string, SQLInputValue> }

type Row = Record<string, unknown>;

const matching = (wanted: readonly string[]) => wanted.map((term) => `"${term}"${matchesPrefix(term) ? "*" : ""}`).join(" OR ");
const exactly = (words: readonly string[]) => words.flatMap(standingAlone).map((term) => `"${term}"`).join(" OR ");

const toSaved = (row: Row): SavedSearch => ({
  id: row.id as string,
  query: row.query as string,
  filters: JSON.parse(row.filters as string) as RecordSearchFilters,
  searchedAt: row.searched_at as string,
  hitCount: row.hit_count as number,
});

const SAVED = "SELECT s.*, (SELECT COUNT(*) FROM saved_search_hits h WHERE h.search_id = s.id) AS hit_count FROM saved_searches s";

function conditions({ type, captures, app, since, until, meeting, state }: RecordSearchFilters) {
  const clauses: string[] = [];
  const params: SQLInputValue[] = [];
  const filter = (clause: string, value: SQLInputValue | undefined) => {
    if (value === undefined) return;
    clauses.push(clause);
    params.push(value);
  };
  filter("r.type = ?", type);
  filter("json_extract(r.properties, '$.kind') = ?",meeting?"meeting":undefined);
  if (captures === false) clauses.push("r.type <> 'capture'");
  if (state) clauses.push(state === "open" ? "r.status NOT IN ('done', 'archived')" : "r.status IN ('done', 'archived')");
  // The system can give the name of an app in parts of letters, where a person or a model writes whole ones.
  if (app !== undefined) {
    clauses.push("lower(json_extract(r.properties, '$.appName')) IN (lower(?), lower(?))");
    params.push(app.normalize("NFC"), app.normalize("NFD"));
  }
  filter(`${HAPPENED_MS} >= ?`, since && toMillis(since));
  filter(`${HAPPENED_MS} <= ?`, until && toMillis(until, true));
  return { clauses, params };
}

/** Ranked search over One DB, such as imported screen captures, and the searches the user ran before. */
export class RecordSearch {
  constructor(private readonly db: OneDb) {
    db.sqlite.exec(HISTORY);
    if (!searchIndexNeedsBuild(db.sqlite)) return;
    db.transaction(() => {
      // Another process may have built it meanwhile.
      if (!searchIndexNeedsBuild(db.sqlite)) return;
      db.sqlite.exec(INDEX);
      writeSearchIndexVersion(db.sqlite);
    });
  }

  /** Best first. Records that were added or changed since the last search are indexed before it. */
  async search(query: string, options: RecordSearchFilters & { limit?: number } = {}): Promise<RecordSearchHit[]> {
    if (!queryTerms(query).length) return [];
    await this.catchUp();
    return this.ranked(query, options, false);
  }

  /**
   * The same for somebody who looks at the screen. After a large import it does not wait until all of it is indexed: it answers from
   * what is, and `indexing` says how many records were left out. The index goes on meanwhile.
   */
  async searchSoon(query: string, { patienceMs = PATIENCE_MS, ...options }: RecordSearchFilters & { limit?: number; patienceMs?: number } = {}): Promise<{ hits: RecordSearchHit[]; indexing?: number }> {
    if (!queryTerms(query).length) return { hits: [] };
    const waited = new AbortController();
    try {
      await Promise.race([this.catchUp(), setTimeout(patienceMs, undefined, { signal: waited.signal })]);
    } finally { waited.abort(); }
    // Counted right before the search, with nothing in between.
    const indexing = leftToIndex(this.db.sqlite);
    return { hits: this.ranked(query, options, indexing > 0), ...(indexing && { indexing }) };
  }

  /** `partly` leaves out the records that have changed since they were indexed. The index still has the words that they had before. */
  private ranked(query: string, { limit = 50, ...filters }: RecordSearchFilters & { limit?: number }, partly: boolean): RecordSearchHit[] {
    const short = shortWords(query), found = this.best(matching(queryTerms(query)), filters, limit, partly);
    return this.describe(query, found.length || !short.length ? found : this.best(exactly(short), filters, limit, partly, short));
  }

  /** With `short` only records that really have one of those words. The index cannot tell the "시" of "6시" from another one. */
  private best(match: string, filters: RecordSearchFilters, limit: number, partly: boolean, short?: readonly string[]) {
    const { clauses, params } = conditions(filters);
    // Asked once for all of them, because a common word can be in most of what is there.
    const changed = "f.rowid NOT IN (SELECT d.doc FROM search_pending p CROSS JOIN search_docs d ON d.record_id = p.record_id)";
    if (short) {
      clauses.push("has_word(?, r.title || char(10) || r.body || char(10) || r.tags || char(10) || COALESCE(json_extract(r.properties, '$.appName'), ''))");
      params.push(short.join(""));
    }
    const most = Math.max(0, Math.floor(limit));
    // A common word can be in nearly every record. Only those that score at least as well as the last one that fits are read and put in
    // the order of their time, because reading all of them takes longer than the search itself.
    const recordsOf = (doc: string) => `JOIN search_docs d ON d.doc = ${doc} JOIN records r ON r.id = d.record_id`;
    return this.db.sqlite
      .prepare(
        `WITH matched AS MATERIALIZED (
           SELECT f.rowid AS doc, -bm25(search_index, ${TITLE_WEIGHT}, 1) AS score FROM search_index f
           ${clauses.length ? recordsOf("f.rowid") : ""} WHERE ${["search_index MATCH ?", ...(partly ? [changed] : []), ...clauses].join(" AND ")})
         SELECT r.id, f.score FROM matched f ${recordsOf("f.doc")}
         WHERE f.score >= COALESCE((SELECT score FROM matched ORDER BY score DESC LIMIT 1 OFFSET ?), f.score)
         ORDER BY f.score DESC, ${HAPPENED_MS} DESC, r.id LIMIT ?`,
      )
      .all(match, ...params, most - 1, most)
      .map((row) => [row.id as string, row.score as number] as const);
  }

  /**
   * The same search over some of the records alone. The index weighs a word by all records that it holds, so its scores, and with them
   * the order, would tell of the others. Here the database leaves those out first, and only what is left is counted and ranked.
   * `held` are the ids that match and were left out. A `keep` that refuses a candidate leaves it out before anything is ranked, so it
   * cannot move the order of the others either; those candidates are neither in `hits` nor in `held`.
   */
  async searchAmong(query: string, readable: () => Readable, { limit = 50, keep, ...filters }: RecordSearchFilters & { limit?: number; keep?: (candidate: { recordId: string; tags: readonly string[] }) => boolean } = {}): Promise<{ hits: RecordSearchHit[]; held: string[] }> {
    const wanted = queryTerms(query);
    if (!wanted.length) return { hits: [], held: [] };
    await this.catchUp();
    // Asked for only now, so that it is of this moment.
    const { clause, values } = readable(), { clauses, params } = conditions(filters);
    const from = `FROM search_index JOIN search_docs d ON d.doc = search_index.rowid JOIN records r ON r.id = d.record_id WHERE ${["search_index MATCH ?", ...clauses].join(" AND ")}`;
    const held = this.db.sqlite.prepare(`SELECT r.id ${from} AND NOT (${clause})`).all(values, matching(wanted), ...params).map(({ id }) => id as string);
    const rows = this.db.sqlite.prepare(`SELECT r.id, r.title, r.body, r.tags, json_extract(r.properties, '$.appName') AS app ${from} AND ${clause} ORDER BY ${HAPPENED_MS} DESC, r.id LIMIT ${CANDIDATES}`)
      .all(values, matching(wanted), ...params);
    const candidates = keep ? rows.filter((row) => keep({ recordId: row.id as string, tags: JSON.parse(row.tags as string) as string[] })) : rows;
    const pages = candidates.map((row, place) => ({ id: row.id as string, place, path: "", title: headingOf(row), content: row.body as string }));
    const { ranked } = scorePages(query, pages);
    ranked.sort((a, b) => b.score - a.score || a.page.place - b.page.place);
    return { hits: this.describe(query, ranked.slice(0, Math.max(0, Math.floor(limit))).map(({ page, score }) => [page.id, score] as const)), held };
  }

  /** Records from a period without any words to look for, spread evenly over it, oldest first. */
  browse(filters: RecordSearchFilters, limit = 50): RecordSearchHit[] {
    const { clauses, params } = conditions(filters);
    const count = Math.max(1, Math.floor(limit));
    const found = this.db.sqlite
      .prepare(
        `SELECT id FROM (SELECT r.id, ${HAPPENED_MS} AS at, ROW_NUMBER() OVER (ORDER BY ${HAPPENED_MS}, r.id) - 1 AS place, COUNT(*) OVER () AS total
           FROM records r ${clauses.length ? `WHERE ${clauses.join(" AND ")}` : ""})
         WHERE place = 0 OR total <= ${count} OR place * ${count} / total > (place - 1) * ${count} / total ORDER BY place`,
      )
      .all(...params);
    return this.describe("", found.map((row) => [row.id as string, 0] as const));
  }

  /** Keeps a search for later. The same search again replaces the earlier one. Only which records it found is stored, not their text. Null while Solum is incognito. */
  save(query: string, filters: RecordSearchFilters, hits: RecordSearchHit[]): SavedSearch | null {
    const kept = JSON.stringify(Object.fromEntries((["type", "app", "since", "until", "meeting", "state"] as const).flatMap((key) =>
      filters[key] === undefined ? [] : [[key, filters[key]]])));
    return this.db.transaction(() => {
      if (isIncognito(this.db)) return null;
      const { sqlite } = this.db;
      sqlite.prepare("DELETE FROM saved_searches WHERE query = ? AND filters = ?").run(query, kept);
      const id = randomUUID();
      sqlite.prepare("INSERT INTO saved_searches (id, query, filters, searched_at) VALUES (?, ?, ?, ?)").run(id, query, kept, new Date().toISOString());
      // A record may have been deleted between the search and this.
      const add = sqlite.prepare("INSERT INTO saved_search_hits SELECT ?, ?, id, ? FROM records WHERE id = ?");
      for (const [position, { recordId, score }] of hits.entries()) add.run(id, position, score, recordId);
      sqlite
        .prepare("DELETE FROM saved_searches WHERE rowid NOT IN (SELECT rowid FROM saved_searches ORDER BY rowid DESC LIMIT ?)")
        .run(HISTORY_LIMIT);
      return toSaved(sqlite.prepare(`${SAVED} WHERE s.id = ?`).get(id)!);
    });
  }

  /** Newest first. */
  history(): SavedSearch[] {
    return this.db.sqlite.prepare(`${SAVED} ORDER BY s.rowid DESC`).all().map(toSaved);
  }

  /** What a saved search found then, without searching again. Records that were deleted since are left out. */
  reopen(id: string): { search: SavedSearch; hits: RecordSearchHit[] } | null {
    const row = this.db.sqlite.prepare(`${SAVED} WHERE s.id = ?`).get(id);
    if (!row) return null;
    const found = this.db.sqlite
      .prepare("SELECT record_id, score FROM saved_search_hits WHERE search_id = ? ORDER BY position")
      .all(id)
      .map((hit) => [hit.record_id as string, hit.score as number] as const);
    return { search: toSaved(row), hits: this.describe(row.query as string, found) };
  }

  /** Forgets one saved search, or all of them. Returns how many. */
  forget(id?: string): number {
    const { changes } = id === undefined
      ? this.db.sqlite.prepare("DELETE FROM saved_searches").run()
      : this.db.sqlite.prepare("DELETE FROM saved_searches WHERE id = ?").run(id);
    return Number(changes);
  }

  private describe(query: string, found: readonly (readonly [string, number])[]): RecordSearchHit[] {
    const select = this.db.sqlite.prepare(
      `SELECT r.id, r.type, r.title, r.body, ${HAPPENED} AS at, json_extract(r.properties, '$.appName') AS app, r.repeats,
         r.type = 'capture' AND ${SPOKEN_CAPTURE} AS spoken FROM records r WHERE r.id = ?`,
    );
    return found.flatMap(([id, score]) => {
      const row = select.get(id);
      if (!row) return [];
      const [best] = rankPages(query, [{ path: "", title: "", content: row.body as string }]);
      const text = (row.body as string).normalize("NFC").split(/\r?\n/)[best?.line ?? 0]!;
      return [{
        recordId: id,
        type: row.type as RecordType,
        title: row.title as string,
        at: row.at as string,
        ...(row.app !== null && { app: String(row.app) }),
        ...(row.repeats !== null && { repeats: true as const }),
        ...(row.spoken && { spoken: true as const }),
        excerpt: excerptAround(text, best?.at ?? 0),
        inText: best !== undefined,
        ...(best && { line: best.line + 1 }),
        score,
      }];
    });
  }

  /** Indexes what changed since the last time. It pauses between small steps, so a large import does not hold up everything else. */
  catchUp(signal?: AbortSignal): Promise<void> {
    return catchUp(this.db, { signal });
  }
}
