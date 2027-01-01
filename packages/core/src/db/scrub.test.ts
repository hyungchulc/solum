import { copyFileSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createBackup } from "../backup/backup.js";
import { applyRestore, prepareRestore } from "../backup/restore.js";
import { FOREST_AGENT_KEY } from "../memory/forestAgent.js";
import { Conversations } from "./conversations.js";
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
const pendingRow = () => db.sqlite.prepare("SELECT generation FROM scrub_state WHERE id = 1 AND pending = 1").get() as { generation: number } | undefined;
/** The one scrub_state row, kept after a scrub with `pending = 0` so its generation is never reused. */
const scrubRow = () => db.sqlite.prepare("SELECT generation, pending FROM scrub_state WHERE id = 1").get() as { generation: number; pending: number } | undefined;
/** Damages the index the way a broken file on disk looks. Node 24's sqlite keeps defensive mode on, which refuses any write into a virtual table's shadow tables, so it is off for this one statement. */
const damageSearchIndex = () => {
  const sqlite = db.sqlite as unknown as { enableDefensive?: (on: boolean) => void };
  sqlite.enableDefensive?.(false);
  try {
    db.sqlite.exec("UPDATE search_index_data SET block = x'0000' WHERE id > 10");
  } finally {
    sqlite.enableDefensive?.(true);
  }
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

  it("is on wherever Solum opens a database to write into it", () => {
    // Files of their own that are only locks, with no data of the user. Add a file here only when that is true of it.
    const locks: Record<string, number> = {
      "core/src/backup/restore.ts": 1, "core/src/backup/cutOff.ts": 2, "core/src/benchmarks/benchmarkHistory.ts": 1, "core/src/scheduler/jobLock.ts": 1,
      "core/src/security/keychain.ts": 1, "core/src/security/secretService.ts": 2, "core/src/security/windowsCredentialManager.ts": 1, "daemon/src/daemonOwnership.ts": 1, "daemon/src/speechCopies.ts": 2,
    };
    const packages = join(import.meta.dirname, "../../.."), found: Record<string, number> = {};
    for (const root of ["core/src", "daemon/src"]) {
      for (const name of readdirSync(join(packages, root), { recursive: true, encoding: "utf8" })) {
        if (!name.endsWith(".ts") || /\.test\.ts$|testVault\.ts$/.test(name)) continue;
        const [, ...openings] = readFileSync(join(packages, root, name), "utf8").split("new DatabaseSync(");
        // Read only, or turned on within the next lines.
        const open = openings.filter((after) => !/^[^;]*?readOnly: true/.test(after) && !after.split("\n").slice(0, 8).join("\n").includes("PRAGMA secure_delete = ON"));
        if (open.length) found[`${root}/${name.replaceAll("\\", "/")}`] = open.length;
      }
    }
    // Another one here opens a database without it. When that is solum.db, turn it on first.
    expect(found).toEqual(locks);
  });

  it("leaves nothing in the file of what a restore takes out of the settings", async () => {
    const marker = "SYNTHETIC_FOREST_MARKER_51be2d", base = mkdtempSync(join(tmpdir(), "solum-scrub-restore-"));
    try {
      db.setSetting(FOREST_AGENT_KEY, { root: `/private/${marker}`.repeat(40) });
      const { name } = await createBackup(db, join(base, "backups"));
      expect(readFileSync(join(base, "backups", name, "solum.db")).includes(marker)).toBe(true);
      await prepareRestore(db, join(base, "backups"), name);
      db.close();
      expect(await applyRestore(dir)).toMatchObject({ done: true });
      expect(inRawBytes(marker)).toBe(false);
    } finally {
      rmSync(base, { recursive: true, force: true });
      db = new OneDb({ workspaceDir: dir });
    }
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
    // Two marks (the trash row and the attachment path it freed) share one pending flag; the generation only grows.
    expect(scrubRow()).toEqual({ generation: 2, pending: 0 });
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
    expect(pendingRow()).toBeUndefined();
    expect(scrubRow()).toEqual({ generation: 2, pending: 0 });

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
    // No raw bytes of the file, WAL or FTS shadow tables hold the term, and the index has only the record that remains.
    expect(inRawBytes(term)).toBe(false);
    expect(db.sqlite.prepare("SELECT COUNT(*) AS n FROM search_index").get()).toEqual({ n: 1 });
    expect((await search.search(term)).map(({ recordId }) => recordId)).toEqual([]);
    expect((await search.search("stays")).map(({ recordId }) => recordId)).toEqual(["stays"]);
  });

  /** Every term that the index holds, also those of rows that a search would leave out. */
  const indexedBytes = () => Buffer.concat(db.sqlite.prepare("SELECT block FROM search_index_data").all().map(({ block }) => Buffer.from(block as Uint8Array)));

  it("reads no other record again after something was deleted for good, so the next search does not wait for that", async () => {
    const search = new RecordSearch(db), chats = new Conversations(db);
    // Keep each fixture batch in one indexing transaction. If indexing yields partway through a batch,
    // its background WAL checkpoint can still hold the checkpoint lock when the synchronous scrub starts.
    const clock = vi.spyOn(performance, "now").mockReturnValue(0);
    try {
      for (let i = 0; i < 60; i++) {
        add(`r${i}`, `common word${i} ${i === 31 ? "zebraquartzmarker" : ""}`);
        if (i % 6 === 5) await search.search("common");
      }
    } finally {
      clock.mockRestore();
    }
    const waiting = () => db.sqlite.prepare("SELECT record_id FROM search_pending ORDER BY record_id").all().map(({ record_id }) => record_id);
    expect(waiting()).toEqual([]);

    // Nothing of a chat is in the index.
    const chat = chats.add(undefined, { message: "hello", reply: "hi", modelUsed: "solum-local", onDevice: false, context: [], files: [] })!;
    expect(chats.delete(chat.id)).toBe(true);
    expect(db.hasPendingScrub).toBe(false);
    expect(waiting()).toEqual([]);

    add("new", "common brandnewword");
    for (const id of ["r7", "r31"]) trash.put(id, "me");
    expect(indexedBytes().includes("zebraquartzmarker")).toBe(true);
    trash.empty(trash.list().through);
    expect(db.hasPendingScrub).toBe(false);
    // Only what nobody has searched since it was written.
    expect(waiting()).toEqual(["new"]);
    expect(indexedBytes().includes("zebraquartzmarker")).toBe(false);
    expect(db.sqlite.prepare("SELECT COUNT(*) AS n FROM search_index").get()).toEqual({ n: 58 });
    expect((await search.search("common", { limit: 100 })).length).toBe(59);
    expect((await search.search("word30")).map(({ recordId }) => recordId)).toEqual(["r30"]);
    expect(await search.search("zebraquartzmarker")).toEqual([]);
  });

  it("builds the index again when it is damaged", async () => {
    add("gone", "a zebraquartzmarker");
    add("stays", "a note that stays");
    const search = new RecordSearch(db);
    await search.search("note");
    trash.put("gone", "me");
    damageSearchIndex();
    trash.empty(trash.list().through);
    expect(db.hasPendingScrub).toBe(false);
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
    expect(scrubRow()).toEqual({ generation: 1, pending: 0 });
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

  it("retries a purge when a concurrent WAL checkpoint defers the scrub", async () => {
    const marker = "zebraquartzcheckpoint";
    const search = new RecordSearch(db);
    add("busy", marker);
    expect((await search.search(marker)).map(({ recordId }) => recordId)).toEqual(["busy"]);
    trash.put("busy", "me");

    const truncate = "PRAGMA wal_checkpoint(TRUNCATE)";
    const prepare = db.sqlite.prepare.bind(db.sqlite);
    const checkpoint = prepare(truncate);
    // A competing checkpoint returns BUSY before SQLite can report the WAL frame counts.
    const get = vi.spyOn(checkpoint, "get").mockReturnValueOnce({ busy: 1, log: -1, checkpointed: -1 });
    const statement = vi.spyOn(db.sqlite, "prepare").mockImplementation((sql) => sql === truncate ? checkpoint : prepare(sql));
    try {
      expect(trash.empty(trash.list().through)).toEqual({ removed: 1, filesLeft: 0 });
      expect(get).toHaveBeenCalledTimes(1);
      expect(pendingRow()).toEqual({ generation: 1 });
      expect(inRawBytes(marker)).toBe(true);
      expect(await search.search(marker)).toEqual([]);

      expect(trash.empty(trash.list().through)).toEqual({ removed: 0, filesLeft: 0 });
      expect(get).toHaveBeenCalledTimes(2);
      expect(scrubRow()).toEqual({ generation: 1, pending: 0 });
      expect(inRawBytes(marker)).toBe(false);
    } finally {
      statement.mockRestore();
      get.mockRestore();
    }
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
        expect(reopened.sqlite.prepare("SELECT generation, pending FROM scrub_state WHERE id = 1").get()).toEqual({ generation: 1, pending: 0 });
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
    expect(scrubRow()).toEqual({ generation: 2, pending: 0 });
    expect(db.hasPendingScrub).toBe(false);
    expect(inRawBytes(first)).toBe(false);
  });

  it("never clears a newer pending mark after an earlier generation was cleared and the workspace was marked again", () => {
    add("one", "SYNTHETIC_ABA_ONE_4a11");
    add("two", "SYNTHETIC_ABA_TWO_4a22");
    const other = new OneDb({ workspaceDir: dir });
    db.markScrubNeeded(); // generation 1, pending
    expect(pendingRow()).toEqual({ generation: 1 });
    const seam = db as unknown as { runScrub: () => ScrubResult };
    const originalRun = seam.runScrub.bind(db);
    let interleaved = false;
    const spy = vi.spyOn(seam, "runScrub").mockImplementation(() => {
      if (!interleaved) {
        interleaved = true;
        // Another connection finishes a full scrub of generation 1 (the pending flag is cleared, the generation stays) ...
        expect(other.flushScrub()).toMatchObject({ scrubbed: true });
        expect(scrubRow()).toEqual({ generation: 1, pending: 0 });
        // ... and a new delete marks the workspace again. Under a reused generation this would be number 1 once more.
        other.transaction(() => other.markScrubNeeded());
        expect(pendingRow()).toEqual({ generation: 2 });
      }
      return originalRun();
    });
    // This scrub read generation 1 before the interleaving. It finishes after generation 2 was marked, so it must not
    // clear that newer mark.
    const result = db.flushScrub();
    spy.mockRestore();
    other.close();
    expect(interleaved).toBe(true);
    expect(result).toMatchObject({ scrubbed: true, deferred: "newer" });
    expect(pendingRow()).toEqual({ generation: 2 });
    expect(db.hasPendingScrub).toBe(true);
    expect(db.flushScrub()).toMatchObject({ scrubbed: true });
    expect(scrubRow()).toEqual({ generation: 2, pending: 0 });
  });

  it("rebuilds the full-text index atomically and repairs one left incomplete before clearing the pending mark", async () => {
    const term = "zebraquartzmarker";
    add("indexed", `A private note with ${term} in it`);
    add("stays", "A note that stays");
    const search = new RecordSearch(db);
    expect((await search.search(term)).map(({ recordId }) => recordId)).toEqual(["indexed"]);

    // The delete commits with its mark, as if the process stopped right after it (no scrub ran yet).
    db.transaction(() => {
      db.sqlite.prepare("DELETE FROM records WHERE id = ?").run("indexed");
      db.markScrubNeeded();
    });
    // A rebuild that stops right after dropping search_index (as an interrupted untransactional rebuild once could): the
    // table is gone, the version setting still says the index is built, and a scrub is pending.
    db.sqlite.exec("DROP TABLE search_index");
    expect(db.sqlite.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'search_index'").get()).toBeUndefined();
    expect(db.getSetting("search.indexVersion")).toBe(3);

    // The next scrub repairs the index instead of clearing the pending mark over a missing table.
    expect(db.flushScrub()).toMatchObject({ scrubbed: true });
    expect(db.sqlite.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'search_index'").get()).toBeDefined();
    expect(pendingRow()).toBeUndefined();
    expect(inRawBytes(term)).toBe(false);
    expect((await search.search(term)).map(({ recordId }) => recordId)).toEqual([]);
    expect((await search.search("stays")).map(({ recordId }) => recordId)).toEqual(["stays"]);

    // A search after an interrupted rebuild recovers the version/table mismatch itself too.
    db.sqlite.exec("DROP TABLE search_index");
    const recovered = new RecordSearch(db);
    expect((await recovered.search("stays")).map(({ recordId }) => recordId)).toEqual(["stays"]);
    expect(db.sqlite.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'search_pending'").get()).toBeDefined();
  });

  it("rolls back an interrupted index rebuild and leaves the pending mark and old index in place", () => {
    const term = "zebraquartzmarker";
    add("indexed", `A private note with ${term} in it`);
    const search = new RecordSearch(db);
    expect(search).toBeInstanceOf(RecordSearch);
    db.transaction(() => {
      db.sqlite.prepare("DELETE FROM records WHERE id = ?").run("indexed");
      db.markScrubNeeded();
    });
    // Make the rebuild fail partway: DROP TABLE search_docs refuses a view of that name, after search_index was dropped.
    db.sqlite.exec("DROP TABLE search_docs; CREATE VIEW search_docs AS SELECT 1 AS doc");
    expect(() => db.flushScrub()).toThrow(/DROP VIEW/);
    expect(pendingRow()).toEqual({ generation: 1 });
    // The rollback put back what the failed rebuild had already dropped: the index table and its triggers.
    expect(db.sqlite.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'search_index'").get()).toBeDefined();
    expect(db.sqlite.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'trigger' AND name = 'search_record_added'").get()).toBeDefined();
    expect(db.getSetting("search.indexVersion")).toBe(3);

    // Once the obstacle is gone the same mark scrubs and rebuilds.
    db.sqlite.exec("DROP VIEW search_docs");
    expect(db.flushScrub()).toMatchObject({ scrubbed: true });
    expect(pendingRow()).toBeUndefined();
    expect(inRawBytes(term)).toBe(false);
    expect(db.sqlite.prepare("SELECT COUNT(*) AS n FROM search_index").get()).toEqual({ n: 0 });
  });

  it("returns deferred busy instead of throwing when the final clear meets another writer after the scrub finished", () => {
    const marker = "SYNTHETIC_FINAL_CAS_b7c2";
    add("one", marker);
    db.transaction(() => {
      db.sqlite.prepare("DELETE FROM records WHERE id = ?").run("one");
      db.markScrubNeeded();
    });
    db.sqlite.exec("PRAGMA busy_timeout = 50");
    const other = new DatabaseSync(join(dir, "solum.db"));
    other.exec("PRAGMA busy_timeout = 50");
    const seam = db as unknown as { runScrub: () => ScrubResult };
    const originalRun = seam.runScrub.bind(db);
    let tookLock = false;
    const spy = vi.spyOn(seam, "runScrub").mockImplementation(() => {
      const result = originalRun();
      // The scrub and checkpoint finished; before the pending flag is cleared, a real connection takes the write lock.
      other.exec("BEGIN IMMEDIATE");
      tookLock = true;
      return result;
    });
    const result = db.flushScrub();
    spy.mockRestore();
    expect(tookLock).toBe(true);
    expect(result).toEqual({ scrubbed: false, deferred: "busy" });
    expect(pendingRow()).toEqual({ generation: 1 });
    expect(db.hasPendingScrub).toBe(true);
    other.exec("ROLLBACK");
    other.close();

    // The retry scrubs and clears the mark that stayed pending.
    expect(db.flushScrub()).toMatchObject({ scrubbed: true });
    expect(pendingRow()).toBeUndefined();
    expect(db.hasPendingScrub).toBe(false);
    expect(inRawBytes(marker)).toBe(false);
  });

  it("retries a pending scrub when a later cleanup finds nothing new to delete", async () => {
    const marker = "SYNTHETIC_ZERO_CAPTURE_a5e0";
    const now = new Date("2030-02-01T00:00:00.000Z");
    add("old-capture", marker, { type: "capture", startAt: new Date(now.getTime() - 31 * DAY).toISOString() });
    db.sqlite.exec("PRAGMA busy_timeout = 50");
    const reader = new DatabaseSync(join(dir, "solum.db"));
    reader.exec("PRAGMA busy_timeout = 50; BEGIN");
    reader.prepare("SELECT COUNT(*) AS n FROM records").get();
    const storage = new CaptureStorage(db);
    expect((await storage.clean(30, now)).captures).toBe(1);
    expect(db.hasPendingScrub).toBe(true);
    reader.exec("COMMIT");
    reader.close();

    // No capture is old enough any more, so this cleanup deletes nothing: the earlier pending mark is still retried.
    expect((await storage.clean(30, now)).captures).toBe(0);
    expect(db.hasPendingScrub).toBe(false);
    expect(inRawBytes(marker)).toBe(false);

    // The same for the nightly trash retention when it finds nothing to remove.
    expect(db.flushScrub()).toMatchObject({ scrubbed: true });
    db.markScrubNeeded();
    expect(db.hasPendingScrub).toBe(true);
    expect(trash.purgeOldRetention(30, 30, new Date("2030-03-05T00:00:00.000Z"))).toEqual({ removed: 0, filesLeft: 0 });
    expect(db.hasPendingScrub).toBe(false);
  });
});

describe("a scrub in the background", () => {
  /** A VACUUM raises the number of the schema by one, and nothing else here does. */
  const vacuums = () => db.sqlite.prepare("PRAGMA schema_version").get()!.schema_version as number;
  const start = (waits = { quietMs: 20, mostMs: 60_000, againMs: 20 }) => {
    db.close();
    db = new OneDb({ workspaceDir: dir, scrubLater: waits });
    trash = new RecordTrash(db);
    return new Conversations(db);
  };
  /** Somebody writes until this is called. */
  const write = () => {
    let stop!: () => void;
    const until = new Promise<void>((resolve) => { stop = resolve; });
    void db.writing(() => until);
    return stop;
  };
  const talk = (chats: Conversations, message: string) => chats.add(undefined, { message, reply: "hi", modelUsed: "solum-local", onDevice: false, context: [], files: [] })!.id;
  const done = () => vi.waitFor(() => expect(db.hasPendingScrub).toBe(false), 10_000);

  it("leaves the VACUUM out of a deletion, and runs one for several of them once nobody writes any more", async () => {
    const chats = start(), stop = write(), ids = ["one", "two", "three"].map((n) => talk(chats, `SYNTHETIC_LATER_${n}`)), before = vacuums();
    for (const id of ids) {
      expect(chats.delete(id)).toBe(true);
      // What stands in the way of an answer is only the short copy of the log, which held the text as it was.
      expect(inRawBytes(`SYNTHETIC_LATER_${["one", "two", "three"][ids.indexOf(id)]}`)).toBe(false);
    }
    expect(vacuums()).toBe(before);
    expect(db.hasPendingScrub).toBe(true);
    stop();
    await done();
    expect(vacuums()).toBe(before + 1);
    expect(inRawBytes("SYNTHETIC_LATER_")).toBe(false);
  });

  it("does not wait for ever when somebody writes all the time", async () => {
    const chats = start({ quietMs: 20, mostMs: 60, againMs: 20 });
    write();
    chats.delete(talk(chats, "hello"));
    await done();
  });

  it("goes on with everything else and reads the database while it runs", async () => {
    const chats = start({ quietMs: 60_000, mostMs: 60_000, againMs: 60_000 });
    db.transaction(() => { for (let i = 0; i < 4000; i++) add(`r${i}`, `word${i}end `.repeat(500)); });
    const search = new RecordSearch(db);
    for (const id of ["r1", "r2", "r3"]) trash.put(id, "me");
    const id = talk(chats, "hello");
    expect(await search.search("word77end")).toHaveLength(1);
    trash.empty(trash.list().through);
    const here = vi.spyOn(db.sqlite, "exec");
    let over = false, turns = 0;
    const scrub = db.finishScrub().finally(() => { over = true; });
    while (!over) {
      await new Promise((resolve) => setImmediate(resolve));
      expect(chats.turns(id)).toHaveLength(1);
      if (db.scrubbing) turns++;
    }
    expect(await scrub).toEqual({ scrubbed: true, freedBytes: expect.any(Number) });
    expect(turns).toBeGreaterThan(5);
    expect(here.mock.calls.flat().filter((sql) => /VACUUM|optimize/.test(sql))).toEqual([]);
    expect(db.scrubbing).toBeUndefined();
    expect(db.sqlite.prepare("PRAGMA busy_timeout").get()).toEqual({ timeout: 5000 });
    // The connection here goes on with the database and the index as they are now.
    expect(await search.search("word77end")).toHaveLength(1);
    expect(await search.search("word2end")).toEqual([]);
    expect(db.sqlite.prepare("SELECT COUNT(*) AS n FROM records").get()).toEqual({ n: 3997 });
  }, 20_000);

  it("takes what is deleted while it runs in another round", async () => {
    const chats = start(), first = talk(chats, "SYNTHETIC_ROUND_1"), second = talk(chats, "SYNTHETIC_ROUND_2"), before = vacuums();
    chats.delete(first);
    await vi.waitFor(() => expect(db.scrubbing).toBeDefined(), { timeout: 5000, interval: 1 });
    chats.delete(second);
    expect(pendingRow()).toEqual({ generation: 2 });
    await done();
    expect(vacuums()).toBe(before + 2);
    expect(inRawBytes("SYNTHETIC_ROUND_")).toBe(false);
  });

  it("tries again when a program reads or writes at the moment", async () => {
    const chats = start(), other = new DatabaseSync(join(dir, "solum.db")), search = new RecordSearch(db);
    add("a", "zebraquartzmarker");
    expect(await search.search("zebraquartzmarker")).toHaveLength(1);
    other.exec("BEGIN");
    other.prepare("SELECT COUNT(*) AS n FROM records").get();
    trash.put("a", "me");
    trash.empty(trash.list().through);
    expect(await db.finishScrub()).toEqual({ scrubbed: false, deferred: "busy" });
    expect(db.hasPendingScrub).toBe(true);
    other.exec("COMMIT");
    await done();
    expect(inRawBytes("zebraquartzmarker")).toBe(false);

    const id = talk(chats, "hello");
    chats.delete(id);
    other.exec("BEGIN IMMEDIATE");
    expect(await db.finishScrub()).toEqual({ scrubbed: false, deferred: "busy" });
    other.exec("ROLLBACK");
    other.close();
    await done();
  }, 20_000);

  it("is done at the next start when the database was closed in the middle", async () => {
    const chats = start();
    chats.delete(talk(chats, "hello"));
    const scrub = db.finishScrub();
    db.close();
    expect(await scrub).toEqual({ scrubbed: false, deferred: "busy" });
    // This one does it in the background too, so opening does not wait for it.
    db = new OneDb({ workspaceDir: dir, scrubLater: { quietMs: 20, mostMs: 60_000, againMs: 20 } });
    expect(db.hasPendingScrub).toBe(true);
    await done();
  });

  it("is over before a backup is copied, so no word of what was deleted gets into it", async () => {
    start({ quietMs: 60_000, mostMs: 60_000, againMs: 60_000 });
    const folder = mkdtempSync(join(tmpdir(), "solum-scrub-backup-"));
    try {
      add("a", "zebraquartzmarker");
      expect(await new RecordSearch(db).search("zebraquartzmarker")).toHaveLength(1);
      trash.put("a", "me");
      trash.empty(trash.list().through);
      expect(db.hasPendingScrub).toBe(true);
      const { name } = await createBackup(db, folder);
      expect(db.hasPendingScrub).toBe(false);
      expect(inRawBytes("zebraquartzmarker", join(folder, name))).toBe(false);
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  });

  it("builds a damaged index again", async () => {
    start();
    add("gone", "a zebraquartzmarker");
    add("stays", "a note that stays");
    const search = new RecordSearch(db);
    await search.search("note");
    trash.put("gone", "me");
    damageSearchIndex();
    trash.empty(trash.list().through);
    await done();
    expect((await search.search("stays")).map(({ recordId }) => recordId)).toEqual(["stays"]);
  });
});
