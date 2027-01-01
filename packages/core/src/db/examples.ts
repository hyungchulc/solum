import { randomUUID } from "node:crypto";
import type { SQLInputValue } from "node:sqlite";
import type { OneDb } from "./oneDb.js";
import { EXAMPLE_DASHBOARD_ID, EXAMPLE_SETTING, EXAMPLE_SQL, SAMPLE_DASHBOARD } from "./exampleRecord.js";

export * from "./exampleRecord.js";

type Row = Record<string, SQLInputValue>;

export interface ExamplesState {
  /** Examples that nobody has changed and that can be removed together. */
  count: number;
  /** Whether the line should ask once whether the examples can go. */
  ask: boolean;
}

export interface RemovedExamples {
  removed: number;
  /** Used to undo this removal while Solum runs. Null when nothing was removed. */
  undo: string | null;
}

interface Snapshot {
  records: Row[];
  dashboards: Row[];
}

// The last removal of each open database can be undone. It is only held while Solum runs.
const UNDO = new WeakMap<OneDb, Map<string, Snapshot>>();
const UNDO_KEPT = 4;

const insertRow = (sqlite: OneDb["sqlite"], table: string, row: Row) => {
  const names = Object.keys(row);
  sqlite.prepare(`INSERT INTO ${table} (${names.join(", ")}) VALUES (${names.map(() => "?").join(", ")})`).run(...Object.values(row));
};

/** How many untouched examples are in this workspace. */
export function exampleCount(db: OneDb): number {
  return (db.sqlite.prepare(`SELECT COUNT(*) AS n FROM records WHERE ${EXAMPLE_SQL}`).get() as { n: number }).n;
}

/** Whether the person has any record of their own beside the examples. */
export function hasOwnRecord(db: OneDb): boolean {
  return !!db.sqlite.prepare(`SELECT 1 FROM records WHERE NOT ${EXAMPLE_SQL} LIMIT 1`).get();
}

/** What the banner and the first-own-record question need to know. */
export function examplesState(db: OneDb): ExamplesState {
  const count = exampleCount(db);
  return { count, ask: count > 0 && hasOwnRecord(db) && db.getSetting(EXAMPLE_SETTING) !== true };
}

/** Puts examples in a workspace that has no record at all. Returns whether they were put in. */
export function seedExamples(db: OneDb, now: Date = new Date()): boolean {
  if (!db.seedDemoDataIfEmpty(now)) return false;
  db.sqlite.prepare("DELETE FROM settings WHERE key = ?").run(EXAMPLE_SETTING);
  return true;
}

/** The person has answered the question about the examples with "Keep". It is not asked again. */
export function keepExamples(db: OneDb): void {
  db.setSetting("examples.prompt", true);
}

/**
 * Removes every untouched example and the example dashboard for good, not into the trash. A changed example stays.
 * The removal can be undone while Solum runs, with the token that this answers.
 */
export function removeExamples(db: OneDb): RemovedExamples {
  const { sqlite } = db;
  const snapshot = db.transaction((): Snapshot => {
    const records = sqlite.prepare(`SELECT * FROM records WHERE ${EXAMPLE_SQL} ORDER BY rowid`).all() as Row[];
    const dashboards = sqlite.prepare(
      `SELECT * FROM dashboards WHERE version IS NULL AND created_at = updated_at
       AND (id = ? OR (title = ? AND description = ? AND prompt = ?))`,
    ).all(EXAMPLE_DASHBOARD_ID, SAMPLE_DASHBOARD.title, SAMPLE_DASHBOARD.description, SAMPLE_DASHBOARD.prompt) as Row[];
    if (records.length) {
      const ids = JSON.stringify(records.map((row) => row.id));
      sqlite.prepare("DELETE FROM records WHERE id IN (SELECT value FROM json_each(?))").run(ids);
    }
    for (const row of dashboards) sqlite.prepare("DELETE FROM dashboards WHERE id = ?").run(row.id!);
    sqlite.prepare("DELETE FROM settings WHERE key = ?").run(EXAMPLE_SETTING);
    if (records.length || dashboards.length) db.markScrubNeeded();
    return { records, dashboards };
  });
  if (!snapshot.records.length && !snapshot.dashboards.length) return { removed: 0, undo: null };
  // The text of a deleted example must not stay in the database file, its WAL or the search index.
  db.removeDeletedFiles({ scrub: false });
  db.flushScrub();
  const token = randomUUID();
  let kept = UNDO.get(db);
  if (!kept) UNDO.set(db, kept = new Map());
  while (kept.size >= UNDO_KEPT) kept.delete(kept.keys().next().value!);
  kept.set(token, snapshot);
  return { removed: snapshot.records.length, undo: token };
}

/** Puts back what one removal took, with the same ids and times. Null when there is no such removal to undo. */
export function undoRemoveExamples(db: OneDb, token: string): number | null {
  const kept = UNDO.get(db), snapshot = kept?.get(token);
  if (!kept || !snapshot) return null;
  const { sqlite } = db;
  const restored = db.transaction(() => {
    let count = 0;
    for (const row of snapshot.records) {
      if (sqlite.prepare("SELECT 1 FROM records WHERE id = ?").get(row.id)) continue;
      insertRow(sqlite, "records", row);
      count++;
    }
    for (const row of snapshot.dashboards) {
      if (sqlite.prepare("SELECT 1 FROM dashboards WHERE id = ?").get(row.id)) continue;
      insertRow(sqlite, "dashboards", row);
    }
    return count;
  });
  kept.delete(token);
  return restored;
}
