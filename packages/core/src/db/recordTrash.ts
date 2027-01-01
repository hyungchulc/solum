import { createHash } from "node:crypto";
import type { DatabaseSync, SQLInputValue } from "node:sqlite";
import type { AttachmentMeta, OneDbRecord } from "../types.js";
import type { OneDb } from "./oneDb.js";
import type { ChangeSource, ChangeState } from "./changeReceipts.js";
import { bringLinksBack, isMomentId, keepLinks } from "./recordLinks.js";
import { momentFieldsOfRecord } from "../capture/momentStore.js";
import { HAPPENED_MS } from "./recordSearch.js";
import { followRepeat } from "./repeats.js";
import { holds } from "./searchIndex.js";
import { told } from "../texts.js";

const DAY_MS = 86_400_000;
/** An older change of the same record is forgotten. */
const CHANGES_KEPT = 200;

/** Which column holds which field. */
export const RECORD_COLUMNS = {
  type: "type", title: "title", body: "body", status: "status", priority: "priority", dueAt: "due_at", startAt: "start_at",
  endAt: "end_at", repeat: "repeats", tags: "tags", properties: "properties",
} as const;
export type RecordField = keyof typeof RECORD_COLUMNS;
const FIELDS = Object.keys(RECORD_COLUMNS) as RecordField[];

export type RecordAction = "create" | "edit" | "revert" | "bookmark" | "unbookmark" | "trash" | "restore";

/**
 * `trash` holds everything of a deleted record in one row, so no list, search, dashboard or cleanup has to leave it out.
 * A record can come back under the same id, such as after another import, so a row has its own id.
 */
export const TRASH_SCHEMA = `
CREATE TABLE IF NOT EXISTS record_changes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  record_id TEXT NOT NULL REFERENCES records(id) ON DELETE CASCADE,
  at TEXT NOT NULL,
  actor TEXT NOT NULL,
  action TEXT NOT NULL,
  -- The changed columns, as they were before.
  before TEXT NOT NULL,
  -- Of a change by an assistant or an agent, see changeReceipts.ts.
  receipt TEXT
);
CREATE INDEX IF NOT EXISTS idx_record_changes_record ON record_changes(record_id, id);
CREATE TABLE IF NOT EXISTS trash (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  record TEXT NOT NULL,
  attachments TEXT NOT NULL,
  changes TEXT NOT NULL,
  bookmarked_at TEXT,
  deleted_at TEXT NOT NULL,
  deleted_by TEXT NOT NULL
);
-- Immutable receipt identity follows only the original record incarnation.
CREATE TABLE IF NOT EXISTS chat_note_origins (
  receipt_id TEXT PRIMARY KEY,
  turn_id INTEGER NOT NULL UNIQUE,
  original_id TEXT NOT NULL,
  record_id TEXT UNIQUE REFERENCES records(id) ON DELETE SET NULL,
  trash_id INTEGER UNIQUE REFERENCES trash(id) ON DELETE SET NULL,
  digest TEXT NOT NULL
);
`;

type Row = Record<string, SQLInputValue>;

export interface RecordChange {
  id: number;
  at: string;
  /** Who did it, as in the audit log. */
  actor: string;
  action: RecordAction;
  /** The fields it changed, as they were before. Null stands for no date. */
  before: Partial<Record<RecordField, unknown>>;
  /** Of a change by an assistant or an agent. It can be taken back as one, see `ChangeReceipts`. */
  receipt?: { id: string; from: ChangeSource; /** As it is now, where somebody has looked. */ state?: ChangeState["state"] };
}

export interface TrashItem {
  id: number;
  recordId: string;
  record: Pick<OneDbRecord, "title" | "type" | "body" | "tags" | "createdAt">;
  attachments: Pick<AttachmentMeta, "name" | "sizeBytes">[];
  deletedAt: string;
  deletedBy: string;
}

export interface UntouchedRecord {
  state: "new" | "changed" | "trash" | "missing";
  title?: string;
}

export interface TrashList {
  /** Newest first. */
  items: TrashItem[];
  /** How many fit the search, on every page. */
  found: number;
  total: number;
  /** Everything in the trash now has an id up to this. `purge` takes it, so nothing that comes in later goes with it. */
  through: number;
}

export interface PurgeResult {
  removed: number;
  /** Files that could not be removed yet. A later cleanup tries them again. */
  filesLeft: number;
}

function limitOf(days: number, now: Date): number {
  // Zero would mean everything, and stands for "never" in the settings.
  if (!Number.isInteger(days) || days < 1) throw new TypeError("The number of days must be a whole number of at least 1.");
  return now.getTime() - days * DAY_MS;
}

/** The caller holds the transaction. */
export function noteChange(sqlite: DatabaseSync, recordId: string, actor: string, action: RecordAction, before: Row = {}): void {
  sqlite.prepare("INSERT INTO record_changes (record_id, at, actor, action, before) VALUES (?, ?, ?, ?, ?)")
    .run(recordId, new Date().toISOString(), actor, action, JSON.stringify(before));
  sqlite.prepare(
    "DELETE FROM record_changes WHERE record_id = ?1 AND id <= (SELECT id FROM record_changes WHERE record_id = ?1 ORDER BY id DESC LIMIT 1 OFFSET ?2)",
  ).run(recordId, CHANGES_KEPT);
}

function insert(sqlite: DatabaseSync, table: string, row: Row): void {
  const names = Object.keys(row);
  sqlite.prepare(`INSERT INTO ${table} (${names.join(", ")}) VALUES (${names.map(() => "?").join(", ")})`).run(...Object.values(row));
}

/** The fields that these columns hold. */
export function fieldsOf(row: Row): Partial<Record<RecordField, unknown>> {
  return Object.fromEntries(FIELDS.filter((field) => RECORD_COLUMNS[field] in row).map((field) => {
    const value = row[RECORD_COLUMNS[field]]!;
    return [field, value !== null && (field === "tags" || field === "properties" || field === "repeat") ? JSON.parse(value as string) : value];
  }));
}

/** What others can have put on a record. */
export const HANGS_ON = ["SELECT 1 FROM attachments WHERE record_id=?1", "SELECT 1 FROM bookmarks WHERE record_id=?1",
  "SELECT 1 FROM record_links WHERE part_id=?1 OR whole_id=?1", "SELECT 1 FROM imported_notes WHERE record_id=?1"];

/** The caller holds the transaction. Notes nothing when the values are the ones that the record already has. */
export function noteEdit(sqlite: DatabaseSync, recordId: string, actor: string, next: readonly (readonly [string, SQLInputValue])[], action: "edit" | "revert" = "edit"): boolean {
  const row = sqlite.prepare("SELECT * FROM records WHERE id = ?").get(recordId) as Row | undefined;
  if (!row) return false;
  const before = Object.fromEntries(next.filter(([name, value]) => name !== "updated_at" && row[name] !== value).map(([name]) => [name, row[name]!]));
  if (Object.keys(before).length === 0) return false;
  noteChange(sqlite, recordId, actor, action, before);
  return true;
}

export function noteBookmark(sqlite: DatabaseSync, recordId: string, actor: string, on: boolean): void {
  noteChange(sqlite, recordId, actor, on ? "bookmark" : "unbookmark");
}

/** Captures in the trash that the capture cleanup would remove: by when they were taken, not when they were deleted. Put together
 * only when it is needed, because `recordSearch.ts` may not be loaded yet here. */
const oldCapturesWhere = () => {
  const column = (name: string) => `json_extract(record, '$.${name}') AS ${name}`;
  return `id IN (SELECT r.id FROM (SELECT id, bookmarked_at, ${["type", "status", "start_at", "due_at", "created_at"].map(column).join(", ")} FROM trash) r
         WHERE r.type = 'capture' AND r.status IN ('inbox', 'archived') AND r.bookmarked_at IS NULL AND ${HAPPENED_MS} < ?)`;
};

/** Deleted records that can come back, and what a record was like before each change. */
export class RecordTrash {
  constructor(private readonly db: OneDb) {}

  /** Takes a record out of One DB, with its attachments, bookmark, links and history. Its files stay until it is purged. */
  put(recordId: string, actor: string): boolean {
    return this.db.transaction(() => this.move(recordId, actor));
  }

  /** The caller holds the transaction. */
  private move(recordId: string, actor: string): boolean {
    const { sqlite } = this.db;
    // A moment goes to the trash too (#957): its snapshot is shaped like the capture record that it was, so it comes back as a moment.
    if (!sqlite.prepare("SELECT 1 FROM records WHERE id = ?").get(recordId) && this.db.moments.has(recordId)) return this.moveMoment(recordId, actor);
    const record = sqlite.prepare("SELECT * FROM records WHERE id = ?").get(recordId);
    if (!record) return false;
    if (sqlite.prepare("SELECT 1 FROM recordings WHERE record_id = ?").get(recordId)) throw told(Error, "Stale choice: this meeting is being recorded. End the recording first.");
    noteChange(sqlite, recordId, actor, "trash");
    const attachments = sqlite.prepare("SELECT * FROM attachments WHERE record_id = ? ORDER BY rowid").all(recordId);
    const changes = sqlite.prepare("SELECT * FROM record_changes WHERE record_id = ? ORDER BY id").all(recordId);
    const bookmark = sqlite.prepare("SELECT created_at FROM bookmarks WHERE record_id = ?").get(recordId);
    const imported = sqlite.prepare("SELECT * FROM imported_notes WHERE record_id = ?").get(recordId);
    const { lastInsertRowid } = sqlite.prepare("INSERT INTO trash (record, attachments, changes, bookmarked_at, deleted_at, deleted_by, imported) VALUES (?, ?, ?, ?, ?, ?, ?)").run(
      JSON.stringify(record), JSON.stringify(attachments), JSON.stringify(changes),
      (bookmark?.created_at as string | undefined) ?? null, new Date().toISOString(), actor, imported ? JSON.stringify(imported) : null,
    );
    keepLinks(sqlite, lastInsertRowid, recordId);
    sqlite.prepare("UPDATE chat_note_origins SET trash_id=? WHERE record_id=?").run(lastInsertRowid,recordId);
    sqlite.prepare("DELETE FROM moment_links WHERE part_id = ? OR whole_id = ?").run(recordId, recordId);
    sqlite.prepare("DELETE FROM records WHERE id = ?").run(recordId);
    // Removing the attachments has noted their files for removal. These stay.
    const keep = sqlite.prepare("DELETE FROM deleted_files WHERE relative_path = ?");
    for (const { relative_path: path } of attachments) keep.run(path as string);
    return true;
  }

  /** A moment into the trash, in the shape of the capture record that it took the place of. Its files stay until it is purged. */
  private moveMoment(recordId: string, actor: string): boolean {
    const { sqlite } = this.db;
    const moment = this.db.getRecord(recordId)!;
    const attachments = sqlite.prepare("SELECT * FROM attachments WHERE moment_id = ? ORDER BY rowid").all(recordId);
    // Shaped as an old capture record: the cleanup of captures and a restore know what to do with both.
    // A moment that a task or note leads to is kept as one that is in use (the old status), so the cleanup leaves it too.
    const linked = sqlite.prepare("SELECT 1 FROM moment_links WHERE part_id = ? OR whole_id = ? LIMIT 1").get(recordId, recordId) !== undefined
      || sqlite.prepare("SELECT 1 FROM trash_links WHERE part_id = ? OR whole_id = ? LIMIT 1").get(recordId, recordId) !== undefined;
    const record = {
      id: moment.id, type: "capture", title: moment.title, body: moment.body, status: linked ? "todo" : "inbox", priority: "medium",
      due_at: null, start_at: moment.startAt ?? null, end_at: moment.endAt ?? null, repeats: null, tags: "[]",
      properties: JSON.stringify(moment.properties), provenance: moment.provenance, created_at: moment.createdAt, updated_at: moment.updatedAt,
    };
    const { lastInsertRowid } = sqlite.prepare("INSERT INTO trash (record, attachments, changes, bookmarked_at, deleted_at, deleted_by, imported) VALUES (?, ?, ?, ?, ?, ?, ?)").run(
      JSON.stringify(record), JSON.stringify(attachments), JSON.stringify([]),
      moment.bookmarkedAt ?? null, new Date().toISOString(), actor, null,
    );
    keepLinks(sqlite, lastInsertRowid, recordId);
    sqlite.prepare("DELETE FROM moment_links WHERE part_id = ? OR whole_id = ?").run(recordId, recordId);
    if (sqlite.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'saved_moment_hits'").get()) {
      sqlite.prepare("DELETE FROM saved_moment_hits WHERE moment_id = ?").run(recordId);
    }
    sqlite.prepare("DELETE FROM attachments WHERE moment_id = ?").run(recordId);
    // Removing the attachments has noted their files for removal. These stay.
    const keep = sqlite.prepare("DELETE FROM deleted_files WHERE relative_path = ?");
    for (const { relative_path: path } of attachments) keep.run(path as string);
    sqlite.prepare("DELETE FROM moments WHERE id = ?").run(recordId);
    this.db.markScrubNeeded();
    return true;
  }

  /** Register the original note incarnation and its exact canonical receipt, in the caller's transaction. */
  registerSavedNote(recordId:string, receiptId:string, conversationId:string):void {
    const {sqlite}=this.db;
    if(!sqlite.isTransaction)throw new Error("Saved note receipt requires its transaction.");
    const record=sqlite.prepare("SELECT * FROM records WHERE id=? AND type='note' AND provenance='user_direct'").get(recordId);
    const turn=sqlite.prepare("SELECT id FROM conversation_turns WHERE conversation_id=? AND imported=0 ORDER BY id DESC LIMIT 1").get(conversationId);
    if(!record||!turn||!this.hasReceipt(Number(turn.id),recordId,receiptId))throw new Error("Saved note receipt is unavailable.");
    sqlite.prepare("INSERT INTO chat_note_origins(receipt_id,turn_id,original_id,record_id,digest) VALUES(?,?,?,?,?)")
      .run(receiptId,turn.id!,recordId,recordId,createHash("sha256").update(JSON.stringify(record)).digest("hex"));
  }
  private hasReceipt(turnId:number,recordId:string,receiptId:string):boolean {
    const {sqlite}=this.db;
    if(!sqlite.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='home_conversation'").get())return false;
    return !!sqlite.prepare(`SELECT 1 FROM conversation_turns t JOIN home_conversation h ON h.conversation_id=t.conversation_id,
      json_each(t.tools) step WHERE t.id=? AND t.imported=0
      AND json_extract(step.value,'$.savedNote.recordId')=? AND json_extract(step.value,'$.savedNote.receiptId')=?
      AND json_extract(step.value,'$.server')='Solum' AND json_extract(step.value,'$.tool')='save_note'`).get(turnId,recordId,receiptId);
  }
  /** No generic untouched record qualifies: the durable canonical receipt and original incarnation must match. */
  untouched(recordId:string,receiptId:string):UntouchedRecord {
    const {sqlite}=this.db,origin=sqlite.prepare("SELECT * FROM chat_note_origins WHERE receipt_id=? AND original_id=?").get(receiptId,recordId);
    if(!origin||!this.hasReceipt(Number(origin.turn_id),recordId,receiptId))return {state:"missing"};
    if(origin.record_id===recordId){
      const record=this.db.getRecord(recordId),row=sqlite.prepare("SELECT * FROM records WHERE id=?").get(recordId);
      if(!record||!row)return {state:"missing"};
      const more=["SELECT 1 FROM record_changes WHERE record_id=?1",...HANGS_ON].some(sql=>sqlite.prepare(`${sql} LIMIT 1`).get(recordId));
      const same=createHash("sha256").update(JSON.stringify(row)).digest("hex")===origin.digest;
      return {state:more||!same?"changed":"new",title:record.title};
    }
    if(origin.trash_id!==null){
      const kept=sqlite.prepare("SELECT json_extract(record, '$.title') AS title FROM trash WHERE id=?").get(origin.trash_id!);
      if(kept)return {state:"trash",title:kept.title as string};
    }
    return {state:"missing"};
  }
  putUntouched(recordId:string,receiptId:string,actor:string):UntouchedRecord {
    return this.db.transaction(()=>{
      if(this.untouched(recordId,receiptId).state==="new")this.move(recordId,actor);
      return this.untouched(recordId,receiptId);
    });
  }

  /** Pages go by id, so what comes in or goes out meanwhile does not shift them. `before` is the last id of the page before. */
  list({ query = "", before = Number.MAX_SAFE_INTEGER, limit = 100 }: { query?: string; before?: number; limit?: number } = {}): TrashList {
    const { sqlite } = this.db;
    return this.db.transaction(() => {
      const { total, through } = sqlite.prepare("SELECT COUNT(*) AS total, COALESCE(MAX(id), 0) AS through FROM trash").get()!;
      const { pattern, where } = holds(query);
      const fits = ["title", "body", "tags"].map((name) => where(`json_extract(record, '$.${name}')`, "?1")).join(" OR ");
      const { found } = sqlite.prepare(`SELECT COUNT(*) AS found FROM trash WHERE ${fits}`).get(pattern)!;
      const rows = sqlite.prepare(`SELECT id, record, attachments, deleted_at, deleted_by FROM trash WHERE (${fits}) AND id < ?2 ORDER BY id DESC LIMIT ?3`);
      const items = rows.all(pattern, before, limit).map((row) => {
        const record = JSON.parse(row.record as string) as Record<string, string>;
        return {
          id: row.id as number,
          recordId: record.id!,
          record: {
            title: record.title!, type: record.type as OneDbRecord["type"], body: record.body!,
            tags: JSON.parse(record.tags!) as string[], createdAt: record.created_at!,
          },
          attachments: (JSON.parse(row.attachments as string) as Row[]).map((file) => ({ name: file.name as string, sizeBytes: file.size_bytes as number })),
          deletedAt: row.deleted_at as string,
          deletedBy: row.deleted_by as string,
        };
      });
      return { items, found: found as number, total: total as number, through: through as number };
    });
  }

  /** Null when it is not in the trash any more. */
  restore(id: number, actor: string): OneDbRecord | null {
    const { sqlite } = this.db;
    return this.db.transaction(() => {
      const row = sqlite.prepare("SELECT * FROM trash WHERE id = ?").get(id);
      if (!row) return null;
      const record = JSON.parse(row.record as string) as Row;
      const recordId = record.id as string;
      if (this.db.getRecord(recordId)) throw told(Error, "Stale item: this record is in One DB again, such as after another import. Nothing was restored.");
      if (record.type === "capture") {
        // A capture of the screen comes back as a moment, in the moments store (#957).
        const fields = momentFieldsOfRecord({
          id: recordId, title: record.title as string, body: record.body as string, start_at: record.start_at, end_at: record.end_at,
          provenance: record.provenance as string, properties: record.properties as string,
          created_at: record.created_at as string, updated_at: record.updated_at as string,
        });
        const properties = { ...(fields.properties ?? {}) };
        delete (properties as Record<string, unknown>)["tags"];
        this.db.moments.create({
          ...fields, properties, ...(row.bookmarked_at !== null ? { bookmarkedAt: row.bookmarked_at as string } : {}),
        });
        for (const item of JSON.parse(row.attachments as string) as Row[]) {
          const { id: attachmentId, name, mime_type, size_bytes, relative_path, kind, uploaded_at } = item;
          insert(sqlite, "attachments", {
            id: attachmentId, record_id: null, moment_id: recordId, name, mime_type, size_bytes, relative_path, kind, uploaded_at,
          });
        }
      } else {
        insert(sqlite, "records", record);
        for (const table of ["attachments", "changes"] as const) {
          for (const item of JSON.parse(row[table] as string) as Row[]) insert(sqlite, table === "changes" ? "record_changes" : table, item);
        }
        if (row.bookmarked_at !== null) insert(sqlite, "bookmarks", { record_id: recordId, created_at: row.bookmarked_at! });
        if (row.imported !== null) insert(sqlite, "imported_notes", JSON.parse(row.imported as string) as Row);
        noteChange(sqlite, recordId, actor, "restore");
        sqlite.prepare("UPDATE chat_note_origins SET record_id=?,trash_id=NULL WHERE trash_id=?").run(recordId,id);
      }
      bringLinksBack(sqlite, id, recordId);
      sqlite.prepare("DELETE FROM trash WHERE id = ?").run(id);
      return this.db.getRecord(recordId);
    });
  }

  /** Removes one record in the trash for good, with its files. */
  purge(id: number): PurgeResult {
    return this.remove("id = ?", id);
  }

  /** Removes everything that was in the trash when `list` answered with this `through`. */
  empty(through: number): PurgeResult {
    return this.remove("id <= ?", through);
  }

  /** Removes what has been in the trash for longer than this. */
  purgeOld(days: number, now = new Date()): PurgeResult {
    return this.remove("deleted_at < ?", new Date(limitOf(days, now)).toISOString());
  }

  /**
   * Removes the captures in the trash that the cleanup of captures would remove, by when they were taken and not by when they
   * were deleted. One that was bookmarked or in use would have stayed there too, so only `purgeOld` ends its time.
   */
  purgeOldCaptures(days: number, now = new Date()): PurgeResult {
    return this.remove(oldCapturesWhere(), limitOf(days, now));
  }

  /**
   * What the nightly retention takes from the trash: records deleted more than `trashDays` ago, and captures in the trash
   * older than `captureDays` by when they were taken (0 leaves both out). One scrub runs at the end, not one per delete.
   */
  purgeOldRetention(trashDays: number, captureDays: number, now = new Date()): PurgeResult {
    const byDeleted = trashDays > 0 ? this.remove("deleted_at < ?", new Date(limitOf(trashDays, now)).toISOString(), false) : null;
    const byCaptured = captureDays > 0 ? this.remove(oldCapturesWhere(), limitOf(captureDays, now), false) : null;
    const removed = (byDeleted?.removed ?? 0) + (byCaptured?.removed ?? 0);
    // The second call already counted every file that is still there, including any the first could not remove.
    const filesLeft = byCaptured?.filesLeft ?? byDeleted?.filesLeft ?? 0;
    // Also retry a scrub mark that an earlier run left pending when this run removed nothing.
    this.db.flushScrub();
    return { removed, filesLeft };
  }

  private remove(where: string, value: SQLInputValue, scrub = true): PurgeResult {
    const removed = this.db.transaction(() => this.drop(where, value));
    // The text of a purged record was in the trash row and its history. secure_delete overwrites the changed pages; the scrub
    // also clears the old WAL frames, cleans the search index and compacts the file. If the database is busy it stays
    // marked and is tried again later.
    const filesLeft = this.db.removeDeletedFiles({ scrub: false });
    // A busy database or a scrub mark left pending earlier is tried again here, also when this call removed nothing.
    if (scrub) this.db.flushScrub();
    return { removed, filesLeft };
  }

  private drop(where: string, value: SQLInputValue): number {
    const { sqlite } = this.db;
    sqlite.prepare(
      `INSERT OR IGNORE INTO deleted_files SELECT json_extract(a.value, '$.relative_path')
       FROM (SELECT attachments FROM trash WHERE ${where}) t, json_each(t.attachments) a`,
    ).run(value);
    // What the user has set for a project goes with the project.
    if (sqlite.prepare("SELECT 1 FROM sqlite_schema WHERE name = 'project_profiles'").get())
      sqlite.prepare(`DELETE FROM project_profiles WHERE id IN (SELECT json_extract(record, '$.id') FROM trash WHERE ${where})`).run(value);
    const count = Number(sqlite.prepare(`DELETE FROM trash WHERE ${where}`).run(value).changes);
    // The mark commits with the delete: a crash after this point still finds it and scrubs at the next start.
    if (count > 0) this.db.markScrubNeeded();
    return count;
  }

  /** A record that is gone for good on another device. The caller holds the transaction, and removes the files and scrubs after it. */
  forget(recordId: string): void {
    this.drop("json_extract(record, '$.id') = ?", recordId);
  }

  /** Newest first. */
  history(recordId: string): RecordChange[] {
    return this.db.sqlite.prepare("SELECT * FROM record_changes WHERE record_id = ? ORDER BY id DESC").all(recordId).map((row) => {
      const receipt = row.receipt === null ? undefined : JSON.parse(row.receipt as string) as NonNullable<RecordChange["receipt"]>;
      return {
        id: row.id as number,
        at: row.at as string,
        actor: row.actor as string,
        action: row.action as RecordAction,
        before: fieldsOf(JSON.parse(row.before as string) as Row),
        ...(receipt && { receipt: { id: receipt.id, from: receipt.from } }),
      };
    });
  }

  /** Gives a record the fields it had before this change. That is a change of its own. Null when there is no such change. */
  revert(recordId: string, changeId: number, actor: string): OneDbRecord | null {
    const { sqlite } = this.db;
    return this.db.transaction(() => {
      const rows = sqlite.prepare("SELECT id, before FROM record_changes WHERE record_id = ? AND id >= ? ORDER BY id DESC").all(recordId, changeId);
      if (rows.at(-1)?.id !== changeId) return null;
      const next = Object.entries(Object.assign({}, ...rows.map((row) => JSON.parse(row.before as string) as Row)) as Row);
      const before = sqlite.prepare("SELECT status, repeats FROM records WHERE id = ?").get(recordId) as { status: string; repeats: string | null };
      if (noteEdit(sqlite, recordId, actor, next, "revert")) {
        sqlite.prepare(`UPDATE records SET ${next.map(([name]) => `${name} = ?`).join(", ")}, updated_at = ? WHERE id = ?`)
          .run(...next.map(([, value]) => value), new Date().toISOString(), recordId);
        if (next.some(([name]) => name === "status")) followRepeat(this.db, recordId, before, actor);
      }
      return this.db.getRecord(recordId);
    });
  }
}
