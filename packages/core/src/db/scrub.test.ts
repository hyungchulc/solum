import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { OneDb } from "./oneDb.js";
import { RecordSearch } from "./recordSearch.js";
import { RecordTrash } from "./recordTrash.js";
import { CaptureStorage } from "./storage.js";
import type { ScrubResult } from "./scrub.js";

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

/** Whether the raw database file or its write-ahead log still holds this text. */
const inRawBytes = (marker: string, folder = dir) => {
  const files = [join(folder, "solum.db"), join(folder, "solum.db-wal")];
  return files.some((file) => existsSync(file) && readFileSync(file).includes(marker));
};
const pendingRow = () => db.sqlite.prepare("SELECT generation FROM scrub_state WHERE id = 1").get() as { generation: number } | undefined;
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
    expect(pendingRow()).toBeUndefined();
    expect(db.hasPendingScrub).toBe(false);
  });

  it("scrubs when the whole trash is emptied", () => {
    const markers = ["SYNTHETIC_EMPTY_MARKER_one", "SYNTHETIC_EMPTY_MARKER_two"];
    markers.forEach((marker, i) => { add(`r${i}`, marker); trash.put(`r${i}`, "me"); });
    expect(markers.some((marker) => inRawBytes(marker))).toBe(true);
    const { through } = trash.list();
    expect(trash.empty(through).removed).toBe(2);
    expect(markers.some((marker) => inRawBytes(marker))).toBe(false);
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

  it("marks the scrub after a record is deleted for good and scrubs after deleted attachment paths are cleaned up", () => {
    const marker = "SYNTHETIC_DELETE_RECORD_5be1";
    add("direct", marker);
    db.addAttachment({ name: `${marker}.txt`, bytes: Buffer.from("x"), recordId: "direct" });
    expect(inRawBytes(marker)).toBe(true);
    expect(db.deleteRecord("direct")).toBe(true);
    // deleteRecord is called in loops and inside transactions, so it only marks; the next flush scrubs.
    expect(db.hasPendingScrub).toBe(true);
    expect(inRawBytes(marker)).toBe(true);
    expect(db.flushScrub()).toMatchObject({ scrubbed: true });
    expect(inRawBytes(marker)).toBe(false);
    expect(db.hasPendingScrub).toBe(false);

    const pathMarker = "SYNTHETIC_DELETED_FILE_2d90";
    db.sqlite.prepare("INSERT INTO deleted_files (relative_path) VALUES (?)").run(`uploads/${pathMarker}`);
    expect(inRawBytes(pathMarker)).toBe(true);
    expect(db.removeDeletedFiles()).toBe(0);
    expect(db.sqlite.prepare("SELECT COUNT(*) AS n FROM deleted_files").get()!.n).toBe(0);
    expect(inRawBytes(pathMarker)).toBe(false);
  });

  it("runs one scrub for a cleanup that deletes many rows, not one per row or per retention step", async () => {
    const now = new Date("2030-02-01T00:00:00.000Z");
    // Two old captures cleaned at once: one scrub.
    for (const [id, marker] of [["c1", "SYNTHETIC_BATCH_CAPTURE_1"], ["c2", "SYNTHETIC_BATCH_CAPTURE_2"]]) {
      add(id!, marker, { type: "capture", startAt: new Date(now.getTime() - 31 * DAY).toISOString() });
    }
    const flush = vi.spyOn(db, "flushScrub");
    const cleaned = await new CaptureStorage(db).clean(30, now);
    expect(cleaned.captures).toBe(2);
    expect(flush).toHaveBeenCalledTimes(1);
    expect(inRawBytes("SYNTHETIC_BATCH_CAPTURE_1")).toBe(false);
    expect(inRawBytes("SYNTHETIC_BATCH_CAPTURE_2")).toBe(false);

    // The nightly trash retention (old trash rows and old captures in the trash) scrubs once, not once per query.
    const note = "SYNTHETIC_RETENTION_BATCH_NOTE";
    add("old-note", note);
    trash.put("old-note", "me");
    const deletedAt = Date.parse(trash.list({ query: "old-note" }).items[0]!.deletedAt);
    const capture = "SYNTHETIC_RETENTION_BATCH_CAPTURE";
    add("old-in-trash", capture, { type: "capture", startAt: new Date(now.getTime() - 31 * DAY).toISOString() });
    trash.put("old-in-trash", "me");
    flush.mockClear();
    const removed = trash.purgeOldRetention(30, 30, new Date(Math.max(now.getTime(), deletedAt + 30 * DAY + 1)));
    expect(removed.removed).toBe(2);
    expect(flush).toHaveBeenCalledTimes(1);
    flush.mockRestore();
    expect(inRawBytes(note)).toBe(false);
    expect(inRawBytes(capture)).toBe(false);
  });

  it("removes the terms of a deleted record from the full-text index and its shadow tables", async () => {
    const term = "zebraquartzmarker";
    add("indexed", `A private note with ${term} in it`);
    add("stays", "A note that stays");
    const search = new RecordSearch(db);
    expect((await search.search(term)).map(({ recordId }) => recordId)).toEqual(["indexed"]);
    // The term lives in the FTS5 shadow tables now, in the database file itself.
    expect(inRawBytes(term)).toBe(true);

    trash.put("indexed", "me");
    const [{ id }] = trash.list().items;
    expect(trash.purge(id!)).toEqual({ removed: 1, filesLeft: 0 });
    // The scrub rebuilt the index: no raw bytes of the file, WAL or FTS shadow tables hold the term and the index is empty.
    expect(inRawBytes(term)).toBe(false);
    expect(db.sqlite.prepare("SELECT COUNT(*) AS n FROM search_index").get()).toEqual({ n: 0 });
    // The remaining record is indexed again on the next search and still found.
    expect((await search.search(term)).map(({ recordId }) => recordId)).toEqual([]);
    expect((await search.search("stays")).map(({ recordId }) => recordId)).toEqual(["stays"]);
  });

  it("never runs VACUUM inside an open transaction and finishes after the commit", () => {
    const marker = "SYNTHETIC_TRANSACTION_MARKER_c0de";
    add("tx", marker);
    const result = db.transaction(() => {
      db.sqlite.prepare("DELETE FROM records WHERE id = ?").run("tx");
      db.markScrubNeeded();
      return db.flushScrub();
    });
    expect(result).toEqual({ scrubbed: false, deferred: "transaction" });
    expect(db.hasPendingScrub).toBe(true);
    expect(pendingRow()).toEqual({ generation: 1 });
    expect(inRawBytes(marker)).toBe(true);
    expect(db.flushScrub()).toMatchObject({ scrubbed: true });
    expect(inRawBytes(marker)).toBe(false);
    expect(pendingRow()).toBeUndefined();
  });

  it("keeps the pending mark when another connection makes the scrub busy, and retries later", () => {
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
    expect(pendingRow()).toEqual({ generation: 1 });
    expect(inRawBytes(marker)).toBe(true);
    reader.exec("COMMIT");
    reader.close();
    expect(db.flushScrub()).toMatchObject({ scrubbed: true });
    expect(inRawBytes(marker)).toBe(false);
    expect(pendingRow()).toBeUndefined();

    // A writer that holds the database makes VACUUM itself fail with SQLITE_BUSY; the mark stays.
    db.markScrubNeeded();
    const writer = new DatabaseSync(join(dir, "solum.db"));
    writer.exec("PRAGMA busy_timeout = 50; BEGIN IMMEDIATE");
    expect(db.flushScrub()).toEqual({ scrubbed: false, deferred: "busy" });
    expect(db.hasPendingScrub).toBe(true);
    writer.exec("ROLLBACK");
    writer.close();
    expect(db.flushScrub()).toMatchObject({ scrubbed: true });
    expect(db.hasPendingScrub).toBe(false);
  });

  it("scrubs with a held reader when a text-only capture is cleaned, and keeps the retry mark", async () => {
    const marker = "SYNTHETIC_TEXT_ONLY_CAPTURE_b3d1";
    const now = new Date("2030-02-01T00:00:00.000Z");
    add("old-capture", marker, { type: "capture", startAt: new Date(now.getTime() - 31 * DAY).toISOString() });
    db.sqlite.exec("PRAGMA busy_timeout = 50");
    const reader = new DatabaseSync(join(dir, "solum.db"));
    reader.exec("PRAGMA busy_timeout = 50; BEGIN");
    reader.prepare("SELECT COUNT(*) AS n FROM records").get();
    const cleaned = await new CaptureStorage(db).clean(30, now);
    expect(cleaned).toMatchObject({ captures: 1, stopped: false });
    // The mark was written with the delete, so a cleanup that could not finish the scrub stays pending.
    expect(db.hasPendingScrub).toBe(true);
    expect(pendingRow()).toEqual({ generation: 1 });
    expect(inRawBytes(marker)).toBe(true);
    reader.exec("COMMIT");
    reader.close();
    expect(db.flushScrub()).toMatchObject({ scrubbed: true });
    expect(inRawBytes(marker)).toBe(false);
    expect(pendingRow()).toBeUndefined();
  });

  it("does not lose the retry mark when the process stops right after the delete commits", () => {
    const marker = "SYNTHETIC_CRASH_WINDOW_66a2";
    add("crash", marker);
    trash.put("crash", "me");
    const [{ id }] = trash.list().items;
    // Exactly what the purge does up to COMMIT; no scrub runs, as if the process died here.
    db.transaction(() => {
      db.sqlite.prepare("DELETE FROM trash WHERE id = ?").run(id!);
      db.markScrubNeeded();
    });
    expect(inRawBytes(marker)).toBe(true);
    const crashed = mkdtempSync(join(tmpdir(), "solum-scrub-restart-"));
    try {
      for (const name of ["solum.db", "solum.db-wal"]) copyFileSync(join(dir, name), join(crashed, name));
      expect(inRawBytes(marker, crashed)).toBe(true);
      const reopened = new OneDb({ workspaceDir: crashed });
      try {
        expect(inRawBytes(marker, crashed)).toBe(false);
        expect(reopened.hasPendingScrub).toBe(false);
        expect(reopened.sqlite.prepare("SELECT generation FROM scrub_state WHERE id = 1").get()).toBeUndefined();
      } finally {
        reopened.close();
      }
    } finally {
      rmSync(crashed, { recursive: true, force: true });
    }
  });

  it("does not clear a newer pending generation marked while an older scrub was running", () => {
    const first = "SYNTHETIC_GENERATION_ONE_1f0a";
    // Opened before anything is pending, so its own start does not scrub for this connection.
    const other = new OneDb({ workspaceDir: dir });
    add("one", first);
    trash.put("one", "me");
    const [{ id }] = trash.list().items;
    // The scrub is deferred (a reader is held), so the mark stays at generation 1.
    db.sqlite.exec("PRAGMA busy_timeout = 50");
    const reader = new DatabaseSync(join(dir, "solum.db"));
    reader.exec("PRAGMA busy_timeout = 50; BEGIN");
    reader.prepare("SELECT COUNT(*) AS n FROM records").get();
    trash.purge(id!);
    reader.exec("COMMIT");
    reader.close();
    expect(pendingRow()).toEqual({ generation: 1 });

    // While this scrub runs, another connection marks a newer generation.
    add("two", "SYNTHETIC_GENERATION_TWO_2b0c");
    const seam = db as unknown as { runScrub: () => ScrubResult };
    const originalRun = seam.runScrub.bind(db);
    let bumpOnce = true;
    const spy = vi.spyOn(seam, "runScrub").mockImplementation(() => {
      if (bumpOnce) {
        bumpOnce = false;
        other.transaction(() => other.markScrubNeeded());
      }
      return originalRun();
    });
    const result = db.flushScrub();
    spy.mockRestore();
    other.close();
    expect(bumpOnce).toBe(false);
    expect(result).toMatchObject({ scrubbed: true, deferred: "newer" });
    expect(pendingRow()).toEqual({ generation: 2 });
    expect(db.hasPendingScrub).toBe(true);

    // The next flush reads the newer generation, scrubs, and clears exactly that one.
    expect(db.flushScrub()).toMatchObject({ scrubbed: true });
    expect(pendingRow()).toBeUndefined();
    expect(db.hasPendingScrub).toBe(false);
    expect(inRawBytes(first)).toBe(false);
  });
});
