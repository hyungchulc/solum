import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { dueOfAt } from "../calendar/repeat.js";
import { OneDb, type CreateRecordInput } from "../db/oneDb.js";
import { RecordTrash } from "../db/recordTrash.js";
import { beginIncognito, endIncognito } from "../incognito/session.js";
import { updateSettings } from "../settings/settings.js";
import { DueReminders, planDue, type DueCandidate } from "./due.js";

let dir: string, db: OneDb, zone: string, due: DueReminders;
/** What the clock on the wall says, in the zone of the test. */
const at = (time: string) => new Date(dueOfAt(time, zone));
const go = (time: string) => vi.setSystemTime(at(time));
beforeEach(() => {
  zone = "Europe/Berlin";
  vi.useFakeTimers({ toFake: ["Date"] });
  go("2026-03-02T08:00");
  dir = mkdtempSync(join(tmpdir(), "solum-due-"));
  db = new OneDb({ workspaceDir: dir });
  due = new DueReminders(db, () => zone);
});
afterEach(() => {
  vi.useRealTimers();
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

const add = (title: string, more: Partial<CreateRecordInput> = {}) => db.createRecord({ type: "task", title, provenance: "user_direct", ...more });
const task = (title: string, when: string) => add(title, { dueAt: when.length > 10 ? at(when).toISOString() : when });
const event = (title: string, from: string, to?: string) => add(title, { type: "event", startAt: from.length > 10 ? at(from).toISOString() : from, ...(to && { endAt: to.length > 10 ? at(to).toISOString() : to }) });
const look = () => due.look(new Date()).notices.map(({ when, records }) => [when, ...records.map(({ title }) => title)]);
/** What a window shows as it comes: each message once. */
const shown = () => due.look(new Date()).notices.filter(({ id }) => due.claim(id)).map(({ when, records }) => [when, ...records.map(({ title }) => title)]);
const passes = (time: string) => { go(time); return shown(); };

it("tells a task once at its time and a day once at the hour that was set, and neither again after a restart", () => {
  task("Dentist", "2026-03-02T15:00"); task("Tax", "2026-03-03");
  expect([passes("2026-03-02T14:59"), due.look(new Date()).nextAt]).toEqual([[], at("2026-03-02T15:00").toISOString()]);
  expect([passes("2026-03-02T15:00"), passes("2026-03-02T15:01")]).toEqual([[["now", "Dentist"]], []]);
  expect([passes("2026-03-03T00:00"), passes("2026-03-03T08:59"), passes("2026-03-03T09:00")]).toEqual([[], [], [["now", "Tax"]]]);
  db.close();
  db = new OneDb({ workspaceDir: dir });
  due = new DueReminders(db, () => zone);
  expect([passes("2026-03-03T09:01"), passes("2026-03-05T12:00")]).toEqual([[], []]);
  // Both stay behind the bell, because both are open.
  expect(look()).toEqual([["now", "Dentist"], ["now", "Tax"]]);
  expect(passes("2026-03-12T12:00")).toEqual([]);
  expect(look()).toEqual([]);
});

it("tells ahead by as much as was chosen, and at another hour of the day", () => {
  updateSettings(db, { general: { dueTaskLeadMin: 30, dueDayHour: 7, dueEventLeadMin: 0 } });
  task("Dentist", "2026-03-02T15:00"); event("Talk", "2026-03-02T16:00"); task("Tax", "2026-03-03"); event("Fair", "2026-03-03", "2026-03-04");
  expect([passes("2026-03-02T14:30"), passes("2026-03-02T15:00"), passes("2026-03-02T16:00"), passes("2026-03-03T07:00")]).toEqual([[["ahead", "Dentist"]], [], [["now", "Talk"]], [["now", "Tax", "Fair"]]]);
  // When there is less time than that, it is told at its own time.
  go("2026-03-03T10:00"); task("Call", "2026-03-03T10:10");
  expect([passes("2026-03-03T10:01"), passes("2026-03-03T10:10")]).toEqual([[], [["now", "Call"]]]);
});

it("puts what was missed into one message, and not the meetings that are over", () => {
  task("Two", "2026-03-02T14:30"); task("Three", "2026-03-02T15:00"); task("Six", "2026-03-02T17:59"); event("Over", "2026-03-02T15:00", "2026-03-02T16:00"); event("On", "2026-03-02T17:30", "2026-03-02T19:00"); event("Next", "2026-03-02T18:05");
  expect(passes("2026-03-02T14:00")).toEqual([]);
  // The computer sleeps until six. A meeting that can still be reached is told for itself.
  expect(passes("2026-03-02T18:00")).toEqual([["late", "Two", "Three", "On", "Six"], ["ahead", "Next"]]);
  expect(passes("2026-03-02T18:06")).toEqual([]);
  // Solum was off for days.
  for (const day of ["04", "05", "06"]) task(`Day ${day}`, `2026-03-${day}`);
  expect(passes("2026-03-09T08:00")).toEqual([["late", "Day 04", "Day 05", "Day 06"]]);
  // Ten for one morning are one message, too.
  for (let index = 0; index < 10; index++) task(`T${index}`, "2026-03-10");
  expect(passes("2026-03-10T09:00")).toMatchObject([{ length: 11 }]);
});

it("moves nothing when the clocks change or the computer travels", () => {
  task("Sunday", "2026-03-29"); task("Monday", "2026-03-30T15:00"); task("Autumn", "2026-10-25"); event("Flight", "2026-10-25T12:00");
  expect([passes("2026-03-29T08:59"), passes("2026-03-29T09:00"), passes("2026-03-30T14:59"), passes("2026-03-30T15:00")]).toEqual([[], [["now", "Sunday"]], [], [["now", "Monday"]]]);
  expect([passes("2026-10-25T08:59"), passes("2026-10-25T09:00"), passes("2026-10-25T11:49"), passes("2026-10-25T11:50")]).toEqual([[], [["now", "Autumn"]], [], [["ahead", "Flight"]]]);
  // A day is told in the morning of where somebody is, a time at that very moment, and nothing twice.
  go("2026-11-02T08:00"); task("There", "2026-11-03"); task("Call home", "2026-11-03T15:00");
  zone = "America/New_York";
  expect([passes("2026-11-03T08:59"), passes("2026-11-03T09:00")]).toEqual([[], [["now", "There", "Call home"]]]);
  zone = "Asia/Seoul";
  expect(passes("2026-11-04T09:00")).toEqual([]);
});

it("is silent about what was done, moved, declined or deleted before, and what somebody has just written", () => {
  const done = task("Done", "2026-03-02T15:00"), moved = task("Moved", "2026-03-02T15:00"), gone = task("Gone", "2026-03-02T15:00"), away = task("Archived", "2026-03-02T15:00");
  const call = event("Call", "2026-03-02T15:10"); add("Declined", { type: "event", startAt: at("2026-03-02T15:10").toISOString(), properties: { answer: "declined" } }); add("Sample", { dueAt: at("2026-03-02T15:00").toISOString(), properties: { demo: true } });
  go("2026-03-02T14:00");
  db.updateRecord(done.id, { status: "done" }, "desktop_ui"); db.updateRecord(moved.id, { dueAt: at("2026-03-02T16:00").toISOString() }, "desktop_ui"); db.updateRecord(away.id, { status: "archived" }, "desktop_ui"); db.updateRecord(call.id, { startAt: at("2026-03-02T17:00").toISOString() }, "calendar");
  new RecordTrash(db).put(gone.id, "desktop_ui");
  expect([passes("2026-03-02T15:00"), passes("2026-03-02T16:00"), passes("2026-03-02T16:50")]).toEqual([[], [["now", "Moved"]], [["ahead", "Call"]]]);
  // Told and done then: it leaves the bell. Moved: it is told again at the new time.
  db.updateRecord(moved.id, { dueAt: "2026-03-03" }, "desktop_ui");
  expect([look(), passes("2026-03-03T09:00")]).toEqual([[["ahead", "Call"]], [["now", "Moved"]]]);
  // Out of the trash, for a day that has begun, opened again, or written down late: whoever did it knows.
  go("2026-03-03T10:00");
  new RecordTrash(db).restore(new RecordTrash(db).list().items[0]!.id, "desktop_ui");
  task("Today", "2026-03-03"); task("Yesterday", "2026-03-02"); db.updateRecord(done.id, { status: "todo" }, "desktop_ui");
  expect(passes("2026-03-03T10:01")).toEqual([]);
});

it("begins to tell when it is switched on, and never makes up for before", () => {
  updateSettings(db, { general: { dueReminders: false } });
  task("Off", "2026-03-02T15:00"); task("Later", "2026-03-03T15:00");
  expect([passes("2026-03-02T15:00"), due.look(new Date()).nextAt]).toEqual([[], undefined]);
  go("2026-03-03T08:00");
  updateSettings(db, { general: { dueReminders: true } });
  expect([shown(), passes("2026-03-03T15:00")]).toEqual([[], [["now", "Later"]]]);
});

it("begins when Solum starts, and not while Solum is incognito", () => {
  const rows = () => ["due_sources", "due_told"].map((table) => db.sqlite.prepare(`SELECT * FROM ${table}`).all().length);
  expect(rows()).toEqual([1, 0]);
  db.sqlite.exec("DELETE FROM due_sources");
  beginIncognito(db, false);
  due = new DueReminders(db, () => zone);
  expect(rows()).toEqual([0, 0]);
  endIncognito(db);
  due = new DueReminders(db, () => zone);
  expect([look(), rows()]).toEqual([[], [1, 0]]);
});

it("names nothing while Solum is incognito, and tells all the same", () => {
  task("Secret", "2026-03-02T15:00");
  beginIncognito(db, false);
  go("2026-03-02T15:00");
  const { notices } = due.look(new Date());
  expect([notices.length, JSON.stringify(notices).includes("Secret")]).toEqual([1, false]);
  endIncognito(db);
  expect(look()).toEqual([["now", "Secret"]]);
});

it("tells the next one of a task that repeats", () => {
  add("Rent", { dueAt: "2026-03-05", repeat: { rule: "FREQ=MONTHLY" } });
  expect(passes("2026-03-05T09:00")).toEqual([["now", "Rent"]]);
  db.updateRecord(db.listRecords({ search: "Rent" })[0]!.id, { status: "done" }, "desktop_ui");
  expect([look(), passes("2026-04-05T08:59"), passes("2026-04-05T09:00")]).toEqual([[], [], [["now", "Rent"]]]);
});

it("says when a phone is to tell each one by itself, by the same rules and also while the computer tells nothing", () => {
  const dentist = task("Dentist", "2026-03-02T15:00"), tax = task("Tax", "2026-03-30"), standup = event("Standup", "2026-03-02T10:00"), party = event("Party", "2026-03-04T19:00");
  const gone = task("Gone", "2026-03-02T09:00"), done = task("Done", "2026-03-05T09:00");
  db.updateRecord(done.id, { status: "done" }, "user");
  db.updateRecord(party.id, { properties: { ...party.properties, alarms: "60, 1440" } }, "user");
  db.updateRecord(standup.id, { properties: { ...standup.properties, answer: "declined" } }, "user");
  go("2026-03-02T09:30");
  const moments = () => Object.fromEntries([...due.moments([dentist, tax, standup, party, gone, done].map(({ id }) => id))].map(([id, moment]) => [db.getRecord(id)!.title, moment]));
  const all = { Dentist: at("2026-03-02T15:00").toISOString(), Tax: "2026-03-30T09:00", Party: at("2026-03-04T18:00").toISOString() };
  expect(moments()).toEqual(all);
  updateSettings(db, { general: { dueReminders: false } }); look();
  expect(moments()).toEqual(all);
  // It says nothing about when the computer has begun to tell.
  expect(due.tells("solum")).toBe(false);
  updateSettings(db, { general: { dueTaskLeadMin: 30, dueDayHour: 7 } });
  expect(moments()).toEqual({ ...all, Dentist: at("2026-03-02T14:30").toISOString(), Tax: "2026-03-30T07:00" });
  // Told once: after the moment before, it does not ring again when it begins.
  go("2026-03-02T14:45");
  expect(moments()).not.toHaveProperty("Dentist");
});

describe("the plan", () => {
  const one = (more: Partial<DueCandidate>): DueCandidate => ({ id: "a", type: "task", due: "2026-03-02", changedAt: 0, since: 0, ...more }), settings = { dueDayHour: 9, dueTaskLeadMin: 0, dueEventLeadMin: 10 };
  const of = (items: DueCandidate[], now: string) => planDue(items, settings, at(now).getTime(), zone);
  it("takes an event of several days as over after its last one", () => {
    const fair = one({ type: "event", ends: "2026-03-04" });
    expect([of([fair], "2026-03-04T23:59").messages[0]?.kind, of([fair], "2026-03-05T00:00")]).toEqual(["late", { messages: [] }]);
  });
  it("leaves out a date that is none, and is silent without anything", () => {
    expect([of([one({ due: "soon enough" })], "2026-03-04T10:00"), of([], "2026-03-04T10:00")]).toEqual([{ messages: [] }, { messages: [] }]);
  });
});

it("goes by the alarm that an event or a task has in its calendar, and tells it once all the same", () => {
  const from = (title: string, alarms: string, more: Partial<CreateRecordInput>) => add(title, { provenance: "web", properties: { [more.startAt ? "calendarEvent" : "calendarTask"]: title, alarms }, ...more }), records = [
    from("Flight", "45, 1440", { type: "event", startAt: at("2026-03-04T12:00").toISOString() }), from("Fair", "900", { type: "event", startAt: "2026-03-05" }), from("Rent", "-540", { dueAt: "2026-03-06" }),
    from("Late", "10080", { dueAt: at("2026-03-20T12:00").toISOString() }), from("Odd", "at noon", { type: "event", startAt: at("2026-03-07T12:00").toISOString() }),
  ];
  // They came from a calendar of which Solum tells.
  db.sqlite.exec("CREATE TABLE calendar_events (calendar_id TEXT, uid TEXT, record_id TEXT); CREATE TABLE calendar_tasks (list_id TEXT, uid TEXT, record_id TEXT)");
  for (const { id, type } of records) db.sqlite.exec(`INSERT INTO calendar_${type}s VALUES ('c', 'u', '${id}')`);
  due.setTells("c", true, new Date());
  // One of Solum's own goes by the alarm that the user has chosen for it, and by the settings without one, or with a property of that name that is none.
  add("Plain", { type: "event", startAt: at("2026-03-04T12:00").toISOString(), properties: { alarms: "loud" } });
  add("Own", { type: "event", startAt: at("2026-03-04T12:00").toISOString(), properties: { alarms: "45" } });
  expect([passes("2026-03-03T12:01"), passes("2026-03-04T11:14"), passes("2026-03-04T11:15")]).toEqual([[], [["ahead", "Fair"]], [["ahead", "Flight", "Own"]]]);
  expect([passes("2026-03-04T11:50"), passes("2026-03-04T12:00"), passes("2026-03-05T09:00")]).toEqual([[["ahead", "Plain"]], [], []]);
  expect([passes("2026-03-06T08:59"), passes("2026-03-06T09:00"), passes("2026-03-07T11:49"), passes("2026-03-07T11:50"), passes("2026-03-13T12:00")]).toEqual([[], [["now", "Rent"]], [], [["ahead", "Odd"]], [["ahead", "Late"]]]);
});
