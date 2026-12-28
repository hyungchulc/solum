import { existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { OneDb } from "./oneDb.js";
import { RecordSearch } from "./recordSearch.js";
import { RecordTrash } from "./recordTrash.js";
import { CaptureStorage } from "./storage.js";

let dir: string, db: OneDb, trash: RecordTrash;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "solum-trash-"));
  db = new OneDb({ workspaceDir: dir });
  trash = new RecordTrash(db);
});
afterEach(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});
const add = (id: string, more: Partial<Parameters<OneDb["createRecord"]>[0]> = {}) =>
  db.createRecord({ id, type: "note", title: `Title ${id}`, body: `words of ${id}`, provenance: "web", ...more });
const attach = (recordId: string) => db.addAttachment({ name: "a.txt", bytes: Buffer.from("x"), recordId });
const files = () => (existsSync(join(dir, "uploads")) ? readdirSync(join(dir, "uploads")).length : 0);

describe("the trash", () => {
  it("takes a record out of every view, and brings it back whole", async () => {
    add("a", { tags: ["t"], properties: { n: { deep: 1 } }, dueAt: "2030-01-02" });
    attach("a");
    db.setBookmark("a", true, "me");
    db.updateRecord("a", { title: "Newer" }, "me");
    const before = db.getRecord("a");
    const search = new RecordSearch(db);
    expect(await search.search("words", {})).toHaveLength(1);

    expect(trash.put("a", "me")).toBe(true);
    expect(trash.put("a", "me")).toBe(false);
    expect([db.getRecord("a"), db.listRecords(), db.listRecords({ bookmarked: true }), db.listAttachments()]).toEqual([null, [], [], []]);
    expect(await search.search("words", {})).toEqual([]);
    // A cleanup of other files leaves the ones in the trash.
    expect([db.removeDeletedFiles(), files()]).toEqual([0, 1]);
    expect(trash.list()).toMatchObject({ total: 1, items: [{ recordId: "a", deletedBy: "me", record: { title: "Newer", tags: ["t"] }, attachments: [{ name: "a.txt", sizeBytes: 1 }] }] });

    expect(trash.restore(trash.list().items[0]!.id, "me")).toEqual(before);
    expect(trash.list()).toEqual({ items: [], total: 0, through: 0 });
    expect(await search.search("words", {})).toHaveLength(1);
    expect(trash.history("a").map((change) => change.action)).toEqual(["restore", "trash", "edit", "bookmark"]);
    expect(trash.restore(99, "me")).toBeNull();
  });

  it("removes a record for good with its files, and only what the user has seen", () => {
    for (const id of ["a", "b", "c"]) { add(id); attach(id); trash.put(id, "me"); }
    const [c] = trash.list().items;
    expect(trash.purge(c!.id)).toEqual({ removed: 1, filesLeft: 0 });
    expect(trash.purge(c!.id)).toEqual({ removed: 0, filesLeft: 0 });
    expect(files()).toBe(2);
    const { through } = trash.list();
    add("late");
    attach("late");
    trash.put("late", "me");
    expect(trash.empty(through).removed).toBe(2);
    expect([files(), trash.list().items.map((item) => item.recordId)]).toEqual([1, ["late"]]);
    expect(db.sqlite.prepare("SELECT COUNT(*) AS n FROM record_changes").get()!.n).toBe(0);
  });

  it("keeps two records apart that had the same id", () => {
    add("a", { title: "First" });
    trash.put("a", "me");
    add("a", { title: "Second" });
    const [first] = trash.list().items;
    expect(() => trash.restore(first!.id, "me")).toThrow(/^Stale/);
    expect(trash.history("a")).toEqual([]);
    trash.put("a", "me");
    expect(trash.restore(first!.id, "me")).toMatchObject({ title: "First" });
    expect(trash.list().items.map((item) => item.record.title)).toEqual(["Second"]);
  });

  it("goes for good after the days that the user has set", () => {
    add("note");
    add("shot", { type: "capture" });
    trash.put("note", "me");
    trash.put("shot", "me");
    const later = new Date(Date.now() + 31 * 86_400_000);
    expect(() => trash.purgeOld(0)).toThrow(TypeError);
    expect(trash.purgeOld(30).removed).toBe(0);
    expect(trash.purgeOld(30, { capturesOnly: true, now: later }).removed).toBe(1);
    expect(trash.list().items.map((item) => item.recordId)).toEqual(["note"]);
    expect(trash.purgeOld(30, { now: later }).removed).toBe(1);
  });

  it("stays out of the counts and the cleanup of captures", async () => {
    add("old", { type: "capture", startAt: "2001-01-01T00:00:00Z" });
    trash.put("old", "me");
    const storage = new CaptureStorage(db);
    expect([(await storage.audit()).captures, storage.plan(1).captures]).toEqual([0, 0]);
    expect(trash.list().total).toBe(1);
  });

  it("opens a database from before the trash without losing a record", () => {
    add("a", { body: "kept" });
    db.close();
    const raw = new DatabaseSync(join(dir, "solum.db"));
    raw.exec("DROP TABLE record_changes; DROP TABLE trash;");
    raw.close();
    db = new OneDb({ workspaceDir: dir });
    trash = new RecordTrash(db);
    expect([db.getRecord("a")?.body, trash.history("a"), trash.put("a", "me")]).toEqual(["kept", [], true]);
  });
});

describe("the history of a record", () => {
  it("goes back to the fields from before any change, which is a change too", () => {
    add("a", { title: "One", dueAt: "2030-01-02" });
    db.updateRecord("a", { title: "Two", body: "words of a" }, "me");
    db.updateRecord("a", { title: "Two" }, "me");
    db.updateRecord("a", { status: "done", dueAt: null, tags: ["x"] }, "me");
    const [second, first] = trash.history("a");
    expect([first, second]).toMatchObject([
      { action: "edit", actor: "me", before: { title: "One" } }, { before: { status: "inbox", dueAt: "2030-01-02", tags: [] } },
    ]);
    expect(first!.before).not.toHaveProperty("body");
    expect(trash.revert("a", second!.id, "me")).toMatchObject({ title: "Two", status: "inbox", dueAt: "2030-01-02", tags: [] });
    expect(trash.revert("a", first!.id, "me")).toMatchObject({ title: "One", status: "inbox" });
    // Undoing that brings the later version back.
    expect(trash.revert("a", trash.history("a")[0]!.id, "me")).toMatchObject({ title: "Two" });
    expect(trash.history("a")).toHaveLength(5);
  });

  it("takes only a change of that record", () => {
    add("a");
    add("b");
    db.updateRecord("a", { title: "x" }, "me");
    db.updateRecord("b", { title: "y" }, "me");
    expect(trash.revert("a", trash.history("b")[0]!.id, "me")).toBeNull();
    expect(trash.revert("missing", 1, "me")).toBeNull();
  });

  it("leaves out Solum's own upkeep, forgets the oldest changes, and goes with the record", () => {
    add("a");
    db.updateRecord("a", { properties: { memoryIndexed: true } });
    expect(trash.history("a")).toEqual([]);
    for (let i = 0; i < 205; i++) db.updateRecord("a", { title: `v${i}` }, "me");
    expect(trash.history("a")).toHaveLength(200);
    expect(trash.history("a").at(-1)!.before).toEqual({ title: "v4" });
    db.deleteRecord("a");
    expect(trash.history("a")).toEqual([]);
  });
});
