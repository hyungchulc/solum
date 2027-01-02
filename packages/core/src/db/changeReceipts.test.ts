import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, expect, it } from "vitest";
import { ChangeReceipts, type ChangeState } from "./changeReceipts.js";
import { OneDb } from "./oneDb.js";
import { setPartOf } from "./recordLinks.js";
import { RecordTrash } from "./recordTrash.js";

let dir: string, db: OneDb, receipts: ChangeReceipts;
const open = () => { db = new OneDb({ workspaceDir: dir }); receipts = new ChangeReceipts(db); };
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "solum-receipts-")); open(); });
afterEach(() => { db.close(); rmSync(dir, { recursive: true, force: true }); });

const task = (title = "Send the report", id?: string) => db.createRecord({ ...(id && { id }), type: "task", title, status: "todo", provenance: "user_direct" }).id;
const made = (title = "Buy milk", id?: string) => db.transaction(() => { const record = task(title, id); return [record, receipts.created(record, "assistant", { by: "home" })] as const; });
const edited = (record: string, patch: Parameters<ChangeReceipts["edit"]>[1]) => receipts.edit(record, patch, "assistant", { by: "home" })!;
const state = ([record, receipt]: readonly [string, string]): ChangeState => receipts.look(record, receipt);
const undo = ([record, receipt]: readonly [string, string]): ChangeState => receipts.undo(record, receipt, "desktop_ui");

it("takes back exactly one change, once, also after a restart, and leaves what others have put on the record", () => {
  const record = task(), whole = db.createRecord({ type: "project", title: "Work", provenance: "user_direct" }).id;
  const receipt = edited(record, { status: "done", dueAt: "2027-01-05" });
  setPartOf(db, record, whole, true); db.setBookmark(record, true);
  db.close(); open();
  expect(state([record, receipt])).toEqual({ state: "current", made: "edit", title: "Send the report", type: "task", before: { status: "todo", dueAt: null }, after: { status: "done", dueAt: "2027-01-05" } });
  expect(undo([record, receipt]).state).toBe("undone");
  const now = db.getRecord(record)!;
  expect(now).toMatchObject({ status: "todo", bookmarkedAt: expect.any(String), partOf: [whole] }); expect(now.dueAt).toBeUndefined();
  // The answer can have been lost, so it is asked again. The user has changed it since, and that stays.
  db.updateRecord(record, { status: "in_progress" }, "desktop_ui");
  expect(undo([record, receipt]).state).toBe("undone"); expect(db.getRecord(record)!.status).toBe("in_progress");
  expect(new RecordTrash(db).history(record).map(({ action, actor, receipt: one }) => [action, actor, one?.id])).toEqual([
    ["edit", "desktop_ui", undefined], ["revert", "desktop_ui", undefined], ["bookmark", "solum", undefined], ["edit", "assistant", receipt]]);
});

it("refuses once the record was edited, and says what differs. Another field counts too", () => {
  const record = task(), receipt = edited(record, { status: "done" });
  db.updateRecord(record, { title: "Send both reports", body: "To Ann" }, "desktop_ui");
  expect(undo([record, receipt])).toMatchObject({ state: "changed", differs: [{ field: "title", left: "Send the report", now: "Send both reports" }, { field: "body", left: "", now: "To Ann" }] });
  expect(db.getRecord(record)).toMatchObject({ status: "done", title: "Send both reports" });
  // A write that the history does not know of, as an import that goes on.
  const other = task("Other"), mine = edited(other, { status: "done" }); db.updateRecord(other, { body: "x" });
  expect(undo([other, mine])).toMatchObject({ state: "changed", differs: [] });
});

it("takes several back from the newest to the oldest, and not the older one first", () => {
  const record = task(), first = edited(record, { status: "in_progress" }), second = edited(record, { status: "done" });
  expect(undo([record, first])).toMatchObject({ state: "changed", differs: [{ field: "status", left: "in_progress", now: "done" }] });
  expect([undo([record, second]).state, undo([record, first]).state, db.getRecord(record)!.status]).toEqual(["undone", "undone", "todo"]);
});

it("moves what was made to the trash, and not when a file, a bookmark or a link hangs on it, or the user brought it back", () => {
  const kept = made("Kept"), whole = task("Whole");
  db.setBookmark(kept[0], true);
  expect(undo(kept)).toMatchObject({ state: "changed", differs: [] });
  db.setBookmark(kept[0], false); setPartOf(db, kept[0], whole, true); expect(undo(kept).state).toBe("changed");
  setPartOf(db, kept[0], whole, false);
  expect([undo(kept), undo(kept)]).toEqual([{ state: "trash", title: "Kept" }, { state: "trash", title: "Kept" }]);
  const trash = new RecordTrash(db); trash.restore(trash.list().items[0]!.id, "desktop_ui");
  expect(undo(kept).state).toBe("changed"); expect(db.getRecord(kept[0])).not.toBeNull();
});

it("never takes another record under the same id for this one", () => {
  const one = made("Milk", "milk"), changed = edited("milk", { status: "done" }), trash = new RecordTrash(db);
  trash.put("milk", "desktop_ui");
  expect([state(one).state, state(["milk", changed]).state]).toEqual(["trash", "trash"]);
  // Such as another import of the same file.
  db.createRecord({ id: "milk", type: "task", title: "Milk", status: "done", provenance: "file" });
  expect([undo(one), undo(["milk", changed])]).toEqual([{ state: "unverified" }, { state: "unverified" }]);
  expect(db.getRecord("milk")!.provenance).toBe("file");
  db.deleteRecord("milk"); trash.purge(trash.list().items[0]!.id);
  expect(undo(one)).toEqual({ state: "missing" });
  expect(state([task("Unrelated"), one[1]])).toEqual({ state: "unverified" });
});

it("writes the receipt with the change or neither, and nothing when nothing changes", () => {
  const record = task();
  expect(receipts.edit(record, { status: "todo" }, "assistant", { by: "home" })).toBeUndefined();
  expect(() => receipts.created(record, "assistant", { by: "home" })).toThrow("with its change");
  db.sqlite.exec("CREATE TRIGGER no_receipt BEFORE UPDATE OF receipt ON record_changes BEGIN SELECT RAISE(ABORT, 'full'); END");
  expect(() => edited(record, { status: "done" })).toThrow("full");
  expect([db.getRecord(record)!.status, new RecordTrash(db).history(record)]).toEqual(["todo", []]);
});

it("opens a workspace from before there were receipts", () => {
  const record = task(); db.updateRecord(record, { status: "done" }, "desktop_ui"); db.close();
  const old = new DatabaseSync(join(dir, "solum.db")); old.exec("ALTER TABLE record_changes DROP COLUMN receipt"); old.close();
  open();
  expect(new RecordTrash(db).history(record)).toMatchObject([{ action: "edit", before: { status: "todo" } }]);
  expect(undo([record, edited(record, { status: "todo" })]).state).toBe("undone");
});
