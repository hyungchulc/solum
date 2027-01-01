import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { Conversations, OneDb, RecordTrash, type ToolStep } from "@solum/core";
import { makeChange, plannedChange, type HomeChange } from "./homeChanges.js";
import { HttpError } from "./refuse.js";

// #903 slice 2: Home looks for what is there already before it writes a new task or event. A record that looks like the
// new one is only noted beside it (`similar`) — never merged, never dropped. The same outside thing is the same record,
// so it is not written twice.

let dir: string, db: OneDb;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "solum-home-duplicates-")); db = new OneDb({ workspaceDir: join(dir, "workspace") }); });
afterEach(() => { db.close(); rmSync(dir, { recursive: true, force: true, maxRetries: 10 }); });

const task = (title: string, more: object = {}) =>
  db.createRecord({ type: "task", title, status: "todo", provenance: "user_direct", ...more });

/** The change Home planned for a message, written in the transaction that finishChat holds. */
function homeCreate(message: string, reply: object): NonNullable<ReturnType<typeof makeChange>> {
  const planned = plannedChange(db, message, JSON.stringify(reply));
  if ("refused" in planned) throw new Error(`Home refused: ${planned.refused}`);
  if (planned.made === "preference") throw new Error("Home made a preference, not a record change");
  return db.transaction(() => makeChange(db, planned));
}

it("notes the record that may be the same beside the new one, and leaves both as they are", () => {
  const existing = task("Renew the passport", { dueAt: "2027-02-20" });
  const before = db.getRecord(existing.id)!;
  const change = homeCreate("Remind me to renew the passport on 20 February 2027", { tool: "create_task", title: "renew the passport", when: "2027-02-20" });

  expect(change).toMatchObject({ title: "renew the passport", made: "create", type: "task" });
  // The one that was there is only named by its id and why: nothing is merged into it and nothing about it is changed.
  expect(change.similar?.candidates[0]).toEqual({ recordId: existing.id, reasons: expect.arrayContaining(["same-title", "same-day"]) });
  // No title, date or word of the other record is kept in the step.
  expect(JSON.stringify(change.similar)).not.toContain("passport");
  expect(JSON.stringify(change.similar)).not.toContain("2027-02-20");
  expect(db.getRecord(existing.id)).toEqual(before);
  // The new one is still written: nothing that came in is dropped, and words alone merge nothing.
  expect(change.recordId).not.toBe(existing.id);
  expect(db.getRecord(change.recordId)).toMatchObject({ title: "renew the passport", dueAt: "2027-02-20", status: "inbox" });
  expect(db.listRecords({ type: "task" })).toHaveLength(2);
});

it("writes the record with no note when nothing looks like it", () => {
  task("Buy milk");
  const change = homeCreate("Call the dentist", { tool: "create_task", title: "Call the dentist", when: "2027-02-20" });
  expect(change).toMatchObject({ title: "Call the dentist", made: "create" });
  expect(change).not.toHaveProperty("similar");
  expect(db.getRecord(change.recordId)).toMatchObject({ type: "task", title: "Call the dentist", dueAt: "2027-02-20" });
});

it("names a finished record that came again with nothing new, and it stays finished", () => {
  const done = task("Renew the passport", { dueAt: "2027-02-20" });
  db.updateRecord(done.id, { status: "done" });
  const change = homeCreate("Remind me to renew the passport on 20 February 2027", { tool: "create_task", title: "renew the passport", when: "2027-02-20" });
  expect(change.similar?.staysFinished).toEqual([{ recordId: done.id, reasons: expect.arrayContaining(["same-title"]) }]);
  expect(change.similar?.candidates).toEqual([]);
  // Nothing is reopened or merged: the finished one stays done and the new one is written beside it.
  expect(db.getRecord(done.id)).toMatchObject({ status: "done" });
  expect(change.recordId).not.toBe(done.id);
});

it("never writes the same outside thing twice: a record from the same source is there already", () => {
  const there = task("Weather in Seoul", { provenance: "tool_output", properties: { plugin: "weather", pluginKey: "seoul-2027-02-20" } });
  const change: HomeChange = {
    made: "create",
    record: { type: "task", title: "Weather in Seoul", status: "inbox", tags: [], provenance: "user_direct", properties: { plugin: "weather", pluginKey: "seoul-2027-02-20" } },
  };
  let thrown: unknown;
  try { db.transaction(() => makeChange(db, change)); } catch (error) { thrown = error; }
  expect(thrown).toBeInstanceOf(HttpError);
  expect(thrown).toMatchObject({ status: 409, message: "It is there already." });
  expect(db.listRecords({ type: "task" }).map(({ id }) => id)).toEqual([there.id]);
});

it("counts a record of another kind or an example as neither a source match nor a candidate", () => {
  // A note with the same words is another kind of thing: Home only looks among what it is about to make.
  db.createRecord({ type: "note", title: "Renew the passport", body: "", provenance: "user_direct" });
  // An example record is never the same record as a real one.
  task("Renew the passport", { properties: { demo: true, plugin: "weather", pluginKey: "seoul-2027-02-20" } });
  const change = homeCreate("Remind me to renew the passport on 20 February 2027", { tool: "create_task", title: "renew the passport", when: "2027-02-20" });
  expect(change).not.toHaveProperty("similar");
});

it("does not note a record that only shares the day or a near day", () => {
  task("Clinic for the test result", { dueAt: "2027-02-20" });
  const sameDay = homeCreate("Buy milk on 20 February 2027", { tool: "create_task", title: "Buy milk", when: "2027-02-20" });
  expect(sameDay).not.toHaveProperty("similar");
  const nearDay = homeCreate("Call the bank on 22 February 2027", { tool: "create_task", title: "Call the bank", when: "2027-02-22" });
  expect(nearDay).not.toHaveProperty("similar");
});

it("leaves no word of a record that is removed for good in the chat", () => {
  const existing = task("Dentist for Mira", { dueAt: "2027-02-20" });
  const change = homeCreate("Book the Dentist appointment", { tool: "create_task", title: "Dentist appointment", when: "2027-02-22" });
  // It shares a word with the new task, so it is noted; the step keeps only its id and the reasons.
  expect(change.similar?.candidates).toEqual([{ recordId: existing.id, reasons: expect.arrayContaining(["title-words"]) }]);
  expect(JSON.stringify(change.similar)).not.toContain("Mira");
  // The turn of Home is stored with that step, as finishChat does.
  const step: ToolStep = { server: "Solum", tool: "change_record", input: { title: change.title }, outcome: "answered", text: "", change };
  new Conversations(db).add(undefined, {
    message: "Book the Dentist appointment", reply: "Added it to your tasks.", modelUsed: "test", onDevice: false, context: [], files: [], tools: [step],
  });
  // The old record goes to the trash and is removed for good: the trash is empty and the record is gone from One DB.
  const trash = new RecordTrash(db);
  expect(trash.put(existing.id, "user")).toBe(true);
  trash.purge(trash.list().through);
  expect(db.getRecord(existing.id)).toBeNull();
  expect(trash.list().items).toEqual([]);
  // The turn still names the record by id, and not one word of its title is left anywhere in conversation_turns.
  const turns = db.sqlite.prepare("SELECT message, reply, tools, context, files, memory_context, record_context FROM conversation_turns").all();
  expect(JSON.stringify(turns)).toContain(existing.id);
  expect(JSON.stringify(turns).toLowerCase()).not.toContain("mira");
});
