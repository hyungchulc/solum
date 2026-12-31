import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { OneDbRecord } from "../types.js";
import { OneDb, type CreateRecordInput } from "./oneDb.js";
import { setPartOf } from "./recordLinks.js";
import { RecordTrash } from "./recordTrash.js";
import { skipRepeat } from "./repeats.js";

let dir: string, db: OneDb;
/** Noon of a day on the clock of this computer, whichever zone it is in. */
const now = (day: string, time = "12:00") => vi.setSystemTime(new Date(`${day}T${time}:00`));
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  now("2026-01-01");
  dir = mkdtempSync(join(tmpdir(), "solum-repeats-"));
  db = new OneDb({ workspaceDir: dir });
});
afterEach(() => {
  vi.useRealTimers();
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

const MONTHLY = "FREQ=MONTHLY;BYMONTHDAY=5";
const make = (more: Partial<CreateRecordInput> = {}) => db.createRecord({ type: "task", title: "Pay the rent", provenance: "user_direct", dueAt: "2026-01-05", repeat: { rule: MONTHLY }, ...more });
const isOpen = ({ status }: OneDbRecord) => status !== "done" && status !== "archived";
const all = () => db.listRecords({ type: "task" }).sort((a, b) => (a.dueAt ?? "").localeCompare(b.dueAt ?? ""));
const open = () => all().filter(isOpen), only = () => { expect(open()).toHaveLength(1); return open()[0]!; };
const set = (id: string, patch: Parameters<OneDb["updateRecord"]>[1], scope?: "one" | "series") => db.updateRecord(id, patch, "desktop_ui", scope)!;
const done = (id = only().id) => set(id, { status: "done" });

it("closes one time only, and the next is there at once with its own date and everything of the task", () => {
  const project = db.createRecord({ type: "project", title: "Home", provenance: "user_direct" });
  const first = make({ body: "- [x] Bank\n- [ ] Note\n1. [X] Rest", priority: "high", tags: ["home"], properties: { Amount: 900, taskAdmissionId: "x" } });
  setPartOf(db, first.id, project.id, true);
  db.setBookmark(first.id, true);
  expect(first.repeat).toEqual({ rule: MONTHLY, at: "2026-01-05", series: first.id });
  now("2026-01-05");
  const closed = done();
  const next = only();
  expect(next).toMatchObject({ title: "Pay the rent", status: "todo", dueAt: "2026-02-05", priority: "high", tags: ["home"], properties: { Amount: 900 }, partOf: [project.id], body: "- [ ] Bank\n- [ ] Note\n1. [ ] Rest", repeat: { rule: MONTHLY, at: "2026-02-05", series: first.id } });
  expect([next.properties.taskAdmissionId, next.bookmarkedAt]).toEqual([undefined, undefined]);
  expect(closed).toMatchObject({ status: "done", dueAt: "2026-01-05", repeat: { closed: new Date().toISOString(), next: next.id } });
  now("2026-02-05");
  done();
  // The history: each one with when it was done.
  expect(all().map(({ dueAt, status, repeat }) => [dueAt, status, repeat!.closed?.slice(0, 7)])).toEqual([["2026-01-05", "done", "2026-01"], ["2026-02-05", "done", "2026-02"], ["2026-03-05", "todo", undefined]]);
});

it("is one open task when three months were missed", () => {
  make();
  now("2026-04-02");
  expect(only().dueAt).toBe("2026-01-05");
  done();
  expect(only().dueAt).toBe("2026-04-05");
});

it("takes the next one back when this one is opened again, but not one that somebody has touched", () => {
  const { id } = make();
  done();
  const next = only();
  const again = set(id, { status: "todo" });
  expect([open().map((one) => one.id), again.repeat]).toEqual([[id], { rule: MONTHLY, at: "2026-01-05", series: id }]);
  // Done once more, the very same comes back.
  done();
  expect([only().id, new RecordTrash(db).list().total]).toEqual([next.id, 0]);
  now("2026-01-02");
  set(next.id, { body: "Ask the bank" });
  set(id, { status: "todo" });
  expect(open().map((one) => one.id)).toEqual([id, next.id]);
  done(id);
  expect(only()).toMatchObject({ id: next.id, body: "Ask the bank" });
  // Going back in the history is the same as opening it again.
  done();
  const [change] = new RecordTrash(db).history(next.id);
  new RecordTrash(db).revert(next.id, change!.id, "desktop_ui");
  expect(only().id).toBe(next.id);
});

it("skips one time, ends, and moves only this one", () => {
  const { id } = make();
  const { record, next } = skipRepeat(db, id, "desktop_ui")!;
  expect([record, next]).toMatchObject([{ status: "archived", repeat: { skipped: true, next: next!.id } }, { dueAt: "2026-02-05" }]);
  expect(() => skipRepeat(db, id, "desktop_ui")).toThrow("Only an open task");
  expect(skipRepeat(db, "none", "desktop_ui")).toBeNull();
  // Another day for this one leaves the series where it was.
  set(next!.id, { dueAt: "2026-02-20" });
  now("2026-02-20");
  done();
  expect(only().dueAt).toBe("2026-03-05");
  // Without the rule it is a task like every other one, and the ones before it stay.
  const last = set(only().id, { repeat: null });
  expect(last.repeat).toBeUndefined();
  done();
  expect([open(), all().length]).toEqual([[], 3]);
});

it("keeps for the next ones what was changed only here, and takes along what was changed from here on", () => {
  make({ body: "To the old account" });
  set(only().id, { title: "Pay the rent and the repair", body: "Two transfers", dueAt: "2026-01-07" }, "one");
  set(only().id, { title: "Rent, repair, key" }, "one");
  done();
  expect(only()).toMatchObject({ title: "Pay the rent", body: "To the old account", dueAt: "2026-02-05" });
  set(only().id, { body: "To the new account", dueAt: "2026-02-07" }, "series");
  now("2026-02-07");
  done();
  expect(only()).toMatchObject({ title: "Pay the rent", body: "To the new account", dueAt: "2026-03-07", repeat: { rule: "FREQ=MONTHLY;BYMONTHDAY=7" } });
  // Another rule counts from this one on as well.
  set(only().id, { repeat: { rule: "FREQ=WEEKLY;INTERVAL=6", fromDone: true } });
  now("2026-03-10");
  done();
  expect(only()).toMatchObject({ dueAt: "2026-04-21", repeat: { fromDone: true, series: all()[0]!.id } });
});

it("keeps the hour of the wall clock", () => {
  make({ dueAt: new Date("2026-03-01T09:30:00").toISOString(), repeat: { rule: "FREQ=MONTHLY" } });
  expect(only().repeat!.at).toBe("2026-03-01T09:30");
  for (const month of ["04", "05", "11"]) {
    now(month === "11" ? "2026-10-20" : `2026-${month}-01`, "08:00");
    done();
    expect(new Date(only().dueAt!).toString()).toBe(new Date(`2026-${month}-01T09:30:00`).toString());
  }
});

it("is over with its number, asks for a due date and for a rule that it knows, and is nothing for other kinds", () => {
  make({ repeat: { rule: `${MONTHLY};COUNT=2` } });
  done();
  done();
  expect(open()).toEqual([]);
  expect(() => make({ dueAt: undefined })).toThrow("needs a due date");
  expect(() => make({ repeat: { rule: "FREQ=HOURLY" } })).toThrow("does not know this way");
  expect(make({ type: "note" }).repeat).toBeUndefined();
  const task = make();
  expect(set(task.id, { type: "note" }).repeat).toBeUndefined();
  // Put into the archive or deleted, it makes no next one.
  const other = make();
  set(other.id, { status: "archived" });
  new RecordTrash(db).put(make().id, "desktop_ui");
  expect(open()).toEqual([]);
  // Out of the archive, it goes on.
  set(other.id, { status: "done" });
  expect(only().repeat!.series).toBe(other.id);
});

it("compares the rule too before it saves a form, and gives it back from the trash and from the history", () => {
  const task = make(), seen = { title: task.title, repeat: task.repeat! };
  db.updateRecordIf(task.id, seen, { title: "Rent", repeat: { rule: "FREQ=DAILY" } }, "desktop_ui");
  expect(() => db.updateRecordIf(task.id, { title: "Rent", repeat: task.repeat! }, { title: "R" }, "desktop_ui")).toThrow("Stale record");
  const { before } = new RecordTrash(db).history(task.id)[0]!;
  expect(before).toEqual({ title: "Pay the rent", repeat: task.repeat });
  const trash = new RecordTrash(db);
  trash.put(task.id, "desktop_ui");
  expect(trash.restore(trash.list().items[0]!.id, "desktop_ui")!.repeat).toMatchObject({ rule: "FREQ=DAILY" });
});

it("adds the column to a database of an earlier version, and has the lists of tasks read once more", () => {
  const task = make({ repeat: undefined });
  db.close();
  const old = new DatabaseSync(join(dir, "solum.db"));
  old.exec("ALTER TABLE records DROP COLUMN repeats; CREATE TABLE calendar_task_lists (id TEXT, mark TEXT); INSERT INTO calendar_task_lists VALUES ('a', '5')");
  old.close();
  db = new OneDb({ workspaceDir: dir });
  expect([db.getRecord(task.id)!.repeat, db.sqlite.prepare("SELECT mark FROM calendar_task_lists").get()!.mark]).toEqual([undefined, null]);
  set(task.id, { repeat: { rule: MONTHLY } });
  db.sqlite.exec("UPDATE calendar_task_lists SET mark = '6'");
  db.close();
  db = new OneDb({ workspaceDir: dir });
  expect([db.getRecord(task.id)!.repeat!.rule, db.sqlite.prepare("SELECT mark FROM calendar_task_lists").get()!.mark]).toEqual([MONTHLY, "6"]);
});
