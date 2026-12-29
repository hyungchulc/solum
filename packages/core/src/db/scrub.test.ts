import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { OneDb } from "./oneDb.js";
import { RecordTrash } from "./recordTrash.js";
import { SCRUB_PENDING_FILE } from "./scrub.js";

const DAY = 86_400_000;
let dir: string, db: OneDb, trash: RecordTrash;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "solum-scrub-"));
  db = new OneDb({ workspaceDir: dir });
  trash = new RecordTrash(db);
});
afterEach(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

const pending = () => join(dir, SCRUB_PENDING_FILE);
/** Whether the raw database or its write-ahead log still holds this text. */
const inRawBytes = (marker: string) => {
  const files = [join(dir, "solum.db"), join(dir, "solum.db-wal")];
  return files.some((file) => existsSync(file) && readFileSync(file).includes(marker));
};
const add = (id: string, marker: string, more: Partial<Parameters<OneDb["createRecord"]>[0]> = {}) =>
  db.createRecord({ id, type: "note", title: `Title ${id}`, body: `a private note ${marker}`, provenance: "user_direct", ...more });

describe("secure delete and scrub", () => {
  it("turns secure_delete on for every OneDb connection", () => {
    const pragma = (handle: OneDb) => handle.sqlite.prepare("PRAGMA secure_delete").get();
    expect(pragma(db)).toEqual({ secure_delete: 1 });
    const other = new OneDb({ workspaceDir: dir });
    expect(pragma(other)).toEqual({ secure_delete: 1 });
    other.close();
    db.close();
    db = new OneDb({ workspaceDir: dir });
    expect(pragma(db)).toEqual({ secure_delete: 1 });
    const memory = new OneDb({ workspaceDir: dir, dbPath: ":memory:" });
    expect(pragma(memory)).toEqual({ secure_delete: 1 });
    memory.close();
  });

  it("removes the text and attachment path of a record purged from the trash from solum.db and solum.db-wal", () => {
    const marker = "SYNTHETIC_SECRET_MARKER_9f3a7c";
    add("a", marker);
    db.addAttachment({ name: `${marker}.txt`, bytes: Buffer.from("attachment"), recordId: "a" });
    trash.put("a", "me");
    expect(inRawBytes(marker)).toBe(true);
    const [{ id }] = trash.list().items;
    expect(trash.purge(id!)).toEqual({ removed: 1, filesLeft: 0 });
    expect(inRawBytes(marker)).toBe(false);
    expect(existsSync(pending())).toBe(false);
    expect(db.hasPendingScrub).toBe(false);
  });

  it("scrubs when the whole trash is emptied", () => {
    const markers = ["SYNTHETIC_EMPTY_MARKER_one", "SYNTHETIC_EMPTY_MARKER_two"];
    markers.forEach((marker, i) => { add(`r${i}`, marker); trash.put(`r${i}`, "me"); });
    expect(markers.some(inRawBytes)).toBe(true);
    const { through } = trash.list();
    expect(trash.empty(through).removed).toBe(2);
    expect(markers.some(inRawBytes)).toBe(false);
  });

  it("scrubs on the retention purges of notes and old captures", () => {
    const note = "SYNTHETIC_RETENTION_NOTE_41c2";
    add("old-note", note);
    trash.put("old-note", "me");
    const deletedAt = Date.parse(trash.list({ query: "old-note" }).items[0]!.deletedAt);
    expect(trash.purgeOld(30, new Date(deletedAt + 30 * DAY + 1)).removed).toBe(1);
    expect(inRawBytes(note)).toBe(false);

    const capture = "SYNTHETIC_RETENTION_CAPTURE_77bd";
    const now = new Date("2030-02-01T00:00:00.000Z");
    add("old-capture", capture, { type: "capture", startAt: new Date(now.getTime() - 31 * DAY).toISOString() });
    trash.put("old-capture", "me");
    expect(trash.purgeOldCaptures(30, now)).toEqual({ removed: 1, filesLeft: 0 });
    expect(inRawBytes(capture)).toBe(false);
  });

  it("scrubs after a record is deleted for good and after deleted attachment paths are cleaned up", () => {
    const marker = "SYNTHETIC_DELETE_RECORD_5be1";
    add("direct", marker);
    db.addAttachment({ name: `${marker}.txt`, bytes: Buffer.from("x"), recordId: "direct" });
    expect(inRawBytes(marker)).toBe(true);
    expect(db.deleteRecord("direct")).toBe(true);
    expect(inRawBytes(marker)).toBe(false);

    const pathMarker = "SYNTHETIC_DELETED_FILE_2d90";
    db.sqlite.prepare("INSERT INTO deleted_files (relative_path) VALUES (?)").run(`uploads/${pathMarker}`);
    expect(inRawBytes(pathMarker)).toBe(true);
    expect(db.removeDeletedFiles()).toBe(0);
    expect(db.sqlite.prepare("SELECT COUNT(*) AS n FROM deleted_files").get()!.n).toBe(0);
    expect(inRawBytes(pathMarker)).toBe(false);
  });

  it("never runs VACUUM inside an open transaction and finishes after the commit", () => {
    const marker = "SYNTHETIC_TRANSACTION_MARKER_c0de";
    add("tx", marker);
    const result = db.transaction(() => {
      db.sqlite.prepare("DELETE FROM records WHERE id = ?").run("tx");
      db.markScrubNeeded();
      return db.scrubDeletedData();
    });
    expect(result).toEqual({ scrubbed: false, deferred: "transaction" });
    expect(db.hasPendingScrub).toBe(true);
    expect(existsSync(pending())).toBe(true);
    expect(inRawBytes(marker)).toBe(true);
    expect(db.flushScrub()).toEqual({ scrubbed: true });
    expect(inRawBytes(marker)).toBe(false);
    expect(existsSync(pending())).toBe(false);
  });

  it("stays pending when another connection makes the checkpoint or VACUUM busy, and retries later", () => {
    const marker = "SYNTHETIC_BUSY_MARKER_a7a7";
    add("busy", marker);
    db.sqlite.exec("PRAGMA busy_timeout = 50");
    const reader = new DatabaseSync(join(dir, "solum.db"));
    reader.exec("PRAGMA busy_timeout = 50; BEGIN");
    reader.prepare("SELECT COUNT(*) AS n FROM records").get();
    trash.put("busy", "me");
    const [{ id: trashId }] = trash.list().items;
    expect(trash.purge(trashId!)).toEqual({ removed: 1, filesLeft: 0 });
    expect(db.hasPendingScrub).toBe(true);
    expect(existsSync(pending())).toBe(true);
    expect(inRawBytes(marker)).toBe(true);
    reader.exec("COMMIT");
    reader.close();
    expect(db.flushScrub()).toEqual({ scrubbed: true });
    expect(inRawBytes(marker)).toBe(false);
    expect(existsSync(pending())).toBe(false);

    // A writer that holds the database makes VACUUM itself fail with SQLITE_BUSY.
    const writer = new DatabaseSync(join(dir, "solum.db"));
    writer.exec("PRAGMA busy_timeout = 50; BEGIN IMMEDIATE");
    db.markScrubNeeded();
    expect(db.flushScrub()).toEqual({ scrubbed: false, deferred: "busy" });
    writer.exec("ROLLBACK");
    writer.close();
    expect(db.flushScrub()).toEqual({ scrubbed: true });
  });

  it("retries a pending scrub when the workspace is opened again", () => {
    const marker = "SYNTHETIC_RESTART_MARKER_31e8";
    add("later", marker);
    trash.put("later", "me");
    // The same deletion as a purge, but the scrub cannot run inside the transaction. The process then stops without closing
    // the database, so the WAL still holds the old page image when the next start opens the workspace.
    db.transaction(() => {
      db.sqlite.prepare("DELETE FROM trash").run();
      expect(db.scrubDeletedData()).toEqual({ scrubbed: false, deferred: "transaction" });
    });
    expect(existsSync(pending())).toBe(true);
    const crashed = mkdtempSync(join(tmpdir(), "solum-scrub-restart-"));
    try {
      for (const name of ["solum.db", "solum.db-wal", SCRUB_PENDING_FILE]) copyFileSync(join(dir, name), join(crashed, name));
      expect(inRawBytes(marker)).toBe(true);
      const reopened = new OneDb({ workspaceDir: crashed });
      try {
        const raw = ["solum.db", "solum.db-wal"].some((name) => existsSync(join(crashed, name)) && readFileSync(join(crashed, name)).includes(marker));
        expect(raw).toBe(false);
        expect(existsSync(join(crashed, SCRUB_PENDING_FILE))).toBe(false);
        expect(reopened.hasPendingScrub).toBe(false);
      } finally {
        reopened.close();
      }
    } finally {
      rmSync(crashed, { recursive: true, force: true });
    }
  });
});
