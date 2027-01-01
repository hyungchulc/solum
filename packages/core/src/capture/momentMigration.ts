import type { OneDb } from "../db/oneDb.js";
import { momentFieldsOfRecord, MOMENTS_SCHEMA } from "./momentStore.js";

/**
 * Links that lead to a moment, or from one to a record that was made of it. They live beside `record_links` because
 * that table names only `records` in its foreign keys, and a moment is no record (#957).
 */
export const MOMENT_LINKS_SCHEMA = `
CREATE TABLE IF NOT EXISTS moment_links (
  part_id TEXT NOT NULL,
  whole_id TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (part_id, whole_id)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS idx_moment_links_whole ON moment_links(whole_id);
`;

/** What a migrated capture was before it became a moment. Kept in the workspace after the move, as the backup of it. */
export const MOMENTS_BACKUP_SCHEMA = `
CREATE TABLE IF NOT EXISTS moments_migration_backup (
  record_id TEXT PRIMARY KEY,
  record TEXT NOT NULL,
  attachments TEXT NOT NULL,
  bookmarked_at TEXT,
  backed_up_at TEXT NOT NULL
) WITHOUT ROWID;
`;

/** The history of a search keeps the moments that it found, beside the records (`saved_search_hits`). */
export const SAVED_MOMENT_HITS_SCHEMA = `
CREATE TABLE IF NOT EXISTS saved_moment_hits (
  search_id TEXT NOT NULL REFERENCES saved_searches(id) ON DELETE CASCADE,
  position INTEGER NOT NULL,
  moment_id TEXT NOT NULL REFERENCES moments(id) ON DELETE CASCADE,
  score REAL NOT NULL,
  PRIMARY KEY (search_id, position)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS saved_moment_hits_moment ON saved_moment_hits(moment_id);
`;

export const MOMENTS_STATE_KEY = "moments.migration";
export const MOMENTS_BACKUP_TABLE = "moments_migration_backup";

export interface MomentsMigrationState {
  state: "pending" | "done";
  backup: string;
  startedAt: string;
  doneAt?: string;
  moved: number;
  notes: number;
}

export interface MomentsMigrationReport {
  state: "pending" | "done";
  moved: number;
  notes: number;
  remaining: number;
}

/** The moment store tables and the backup of what was migrated: every workspace has them, also one from before moments. */
export const MOMENTS_MIGRATION_SCHEMA = MOMENTS_SCHEMA + MOMENT_LINKS_SCHEMA + MOMENTS_BACKUP_SCHEMA;

const nowIso = () => new Date().toISOString();
type Row = Record<string, unknown>;

function hasCaptureRecords(db: OneDb): boolean {
  return db.sqlite.prepare("SELECT 1 FROM records WHERE type = 'capture' LIMIT 1").get() !== undefined;
}

function countCaptureRecords(db: OneDb): number {
  return db.sqlite.prepare("SELECT COUNT(*) AS n FROM records WHERE type = 'capture'").get()!.n as number;
}

function readState(db: OneDb): Partial<MomentsMigrationState> | undefined {
  const row = db.sqlite.prepare("SELECT value FROM settings WHERE key = ?").get(MOMENTS_STATE_KEY) as { value?: string } | undefined;
  if (!row?.value) return undefined;
  try { return JSON.parse(row.value) as Partial<MomentsMigrationState>; } catch { return undefined; }
}

function writeState(db: OneDb, state: MomentsMigrationState): void {
  db.sqlite.prepare(
    `INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
  ).run(MOMENTS_STATE_KEY, JSON.stringify(state), nowIso());
}

/** The note that takes the place of a capture that somebody had given another status than inbox or archived. */
function noteForCaptured(db: OneDb, row: Row, momentId: string): void {
  const noteId = `moment-note-${momentId}`;
  if (db.sqlite.prepare("SELECT 1 FROM records WHERE id = ?").get(noteId)) return;
  let properties: Record<string, unknown> = {};
  try { properties = JSON.parse(row.properties as string) as Record<string, unknown>; } catch { properties = {}; }
  let tags: string[] = [];
  try { const parsed = JSON.parse(row.tags as string) as unknown; if (Array.isArray(parsed)) tags = parsed.filter((tag): tag is string => typeof tag === "string"); } catch { tags = []; }
  db.createRecord({
    id: noteId,
    type: "note",
    title: row.title as string,
    body: row.body as string,
    status: row.status as "inbox" | "todo" | "in_progress" | "done" | "archived",
    priority: row.priority as "low" | "medium" | "high",
    provenance: row.provenance as "ocr",
    tags,
    properties: { ...properties, fromMoment: momentId, ...(row.start_at ? { momentAt: row.start_at as string } : {}) },
  });
  db.sqlite.prepare("INSERT OR IGNORE INTO moment_links (part_id, whole_id, created_at) VALUES (?, ?, ?)").run(noteId, momentId, nowIso());
}

/**
 * Moves one capture out of `records` into `moments`: its pictures, its star, its links and the hits of saved searches
 * go with it. Nothing is removed before the copy is written, and the old row is kept whole in the backup table.
 * A row that is already a moment (an earlier run that stopped before this one finished) only finishes what is left.
 */
function moveOne(db: OneDb, row: Row, backedUpAt: string): { note: boolean } {
  const { sqlite } = db;
  const id = row.id as string;
  const attachments = sqlite.prepare("SELECT * FROM attachments WHERE record_id = ? ORDER BY rowid").all(id);
  const bookmark = sqlite.prepare("SELECT created_at FROM bookmarks WHERE record_id = ?").get(id) as { created_at?: string } | undefined;
  sqlite.prepare(
    "INSERT OR IGNORE INTO moments_migration_backup (record_id, record, attachments, bookmarked_at, backed_up_at) VALUES (?, ?, ?, ?, ?)",
  ).run(id, JSON.stringify(row), JSON.stringify(attachments), bookmark?.created_at ?? null, backedUpAt);

  // A meeting was never a moment: an earlier import that brought it as a capture is an event, as Reprise imports it today.
  try {
    if ((JSON.parse(row.properties as string) as Record<string, unknown>).kind === "meeting") {
      sqlite.prepare("UPDATE records SET type = 'event' WHERE id = ? AND type = 'capture'").run(id);
      return { note: false };
    }
  } catch { /* Properties that cannot be read stay a capture. */ }

  if (!sqlite.prepare("SELECT 1 FROM moments WHERE id = ?").get(id)) {
    const fields = momentFieldsOfRecord({
      id, title: row.title as string, body: row.body as string, start_at: row.start_at, end_at: row.end_at,
      provenance: row.provenance as string, properties: row.properties as string,
      created_at: row.created_at as string, updated_at: row.updated_at as string,
    });
    const properties = { ...(fields.properties ?? {}) };
    // The old tags described where the capture came from (its source says the same); they are not kept as tags of a moment.
    delete (properties as Record<string, unknown>)["tags"];
    db.moments.create({ ...fields, properties, ...(bookmark?.created_at ? { bookmarkedAt: bookmark.created_at } : {}) });
  }
  // A second run after an interruption finds the moment there, and still finishes the rest of the move.
  const moment = db.moments.get(id)!;
  if (bookmark?.created_at && moment.bookmarkedAt !== bookmark.created_at) db.moments.update(id, { bookmarkedAt: bookmark.created_at });
  for (const attachment of attachments) {
    sqlite.prepare("UPDATE attachments SET moment_id = ?, record_id = NULL WHERE id = ? AND record_id = ?").run(id, attachment.id, id);
  }
  // Links to and from the capture keep leading to the moment.
  for (const link of sqlite.prepare("SELECT * FROM record_links WHERE part_id = ? OR whole_id = ?").all(id, id) as { part_id: string; whole_id: string; created_at: string }[]) {
    sqlite.prepare("INSERT OR IGNORE INTO moment_links (part_id, whole_id, created_at) VALUES (?, ?, ?)").run(link.part_id, link.whole_id, link.created_at);
    sqlite.prepare("DELETE FROM record_links WHERE part_id = ? AND whole_id = ?").run(link.part_id, link.whole_id);
  }
  // A search that found the capture keeps finding the moment.
  for (const hit of sqlite.prepare("SELECT search_id, position, score FROM saved_search_hits WHERE record_id = ?").all(id) as { search_id: string; position: number; score: number }[]) {
    sqlite.prepare("INSERT OR IGNORE INTO saved_moment_hits (search_id, position, moment_id, score) VALUES (?, ?, ?, ?)").run(hit.search_id, hit.position, id, hit.score);
  }
  sqlite.prepare("DELETE FROM saved_search_hits WHERE record_id = ?").run(id);
  sqlite.prepare("DELETE FROM bookmarks WHERE record_id = ?").run(id);

  let wroteNote = false;
  const status = row.status as string;
  if (status !== "inbox" && status !== "archived") {
    const existed = sqlite.prepare("SELECT 1 FROM records WHERE id = ?").get(`moment-note-${id}`) !== undefined;
    noteForCaptured(db, row, id);
    wroteNote = !existed;
  }
  // Deleting the old row must not take the pictures with it: they are the moment's by now (`record_id` is NULL).
  sqlite.prepare("DELETE FROM records WHERE id = ?").run(id);
  return { note: wroteNote };
}

/**
 * One-time, resumable move of every `records(type='capture')` into `moments` (#957). Each batch is a transaction of
 * its own: a stop between two of them keeps what was moved and the next call goes on. Running it again over a
 * workspace that is done changes nothing. The old rows stay whole in `moments_migration_backup`.
 *
 * `mostBatches` lets a run do only some of the work (a test stops in the middle); without it all is moved.
 */
export function migrateCapturesToMoments(db: OneDb, { batch = 200, mostBatches = Infinity }: { batch?: number; mostBatches?: number } = {}): MomentsMigrationReport {
  db.sqlite.exec(MOMENTS_MIGRATION_SCHEMA);
  // Saved searches live in this workspace too; a hit of a moment is kept beside the hits of records.
  if (db.sqlite.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'saved_searches'").get()) db.sqlite.exec(SAVED_MOMENT_HITS_SCHEMA);
  const previous = readState(db);
  // A workspace that never held a capture has nothing to move and no note to keep about it (no row in the settings).
  if (!hasCaptureRecords(db) && !previous) return { state: "done", moved: 0, notes: 0, remaining: 0 };
  const startedAt = previous?.startedAt ?? nowIso();
  let moved = previous?.moved ?? 0, notes = previous?.notes ?? 0;
  if (hasCaptureRecords(db)) {
    writeState(db, { state: "pending", backup: MOMENTS_BACKUP_TABLE, startedAt, moved, notes });
    let batches = 0;
    while (batches < mostBatches && hasCaptureRecords(db)) {
      const at = nowIso();
      const size = Math.max(1, Math.floor(batch));
      const done = db.transaction(() => {
        const rows = db.sqlite.prepare("SELECT * FROM records WHERE type = 'capture' ORDER BY rowid LIMIT ?").all(size) as Row[];
        let wroteNotes = 0;
        for (const row of rows) if (moveOne(db, row, at).note) wroteNotes++;
        moved += rows.length; notes += wroteNotes;
        writeState(db, { state: "pending", backup: MOMENTS_BACKUP_TABLE, startedAt, moved, notes });
        return rows.length;
      });
      batches++;
      if (done === 0) break;
    }
  }
  const remaining = countCaptureRecords(db);
  if (remaining === 0) {
    if (previous?.state !== "done" || previous.moved !== moved || previous.notes !== notes) {
      writeState(db, { state: "done", backup: MOMENTS_BACKUP_TABLE, startedAt, moved, notes, doneAt: nowIso() });
    }
    return { state: "done", moved, notes, remaining: 0 };
  }
  return { state: "pending", moved, notes, remaining };
}

/** Whether a workspace still has captures in `records` waiting for the move. */
export const momentsMigrationPending = (db: OneDb): boolean => hasCaptureRecords(db);
