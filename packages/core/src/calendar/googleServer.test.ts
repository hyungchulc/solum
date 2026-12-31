import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { CLIENT_ID } from "../connectors/google.testServer.js";
import { openGoogleConnection, type GoogleConnection } from "../connectors/google.js";
import { OneDb } from "../db/oneDb.js";
import { RecordTrash } from "../db/recordTrash.js";
import { beginIncognito, endIncognito } from "../incognito/session.js";
import { DEFAULT_EXCLUSION_RULES } from "../security/ingestFilter.js";
import { Calendars } from "./calendars.js";
import { FakeWorkspace } from "./googleWorkspace.testServer.js";

const signal = new AbortController().signal, ME = { by: "user" } as const, DAY = 86_400_000;
const day = (more: number) => new Date(Date.now() + more * DAY).toISOString().slice(0, 10);
const timed = (date: string, from: string, to: string) => ({ start: { dateTime: `${date}T${from}:00+09:00`, timeZone: "Asia/Seoul" }, end: { dateTime: `${date}T${to}:00+09:00`, timeZone: "Asia/Seoul" } });

let dir: string, db: OneDb, fake: FakeWorkspace, google: GoogleConnection, calendars: Calendars, account: string, clock: number;
beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "solum-google-"));
  db = new OneDb({ workspaceDir: dir });
  fake = new FakeWorkspace();
  clock = 0;
  fake.now = () => new Date(Date.now() + clock);
  await fake.listen();
  google = openGoogleConnection(db, { endpoints: fake.google.endpoints });
  calendars = new Calendars(db, () => DEFAULT_EXCLUSION_RULES, { zone: "Asia/Seoul", now: fake.now, google: () => google });
});
afterEach(async () => {
  await calendars.close();
  await google.close();
  db.close();
  await fake.close();
  rmSync(dir, { recursive: true, force: true });
});
const cal = () => calendars.get(account)!.calendars[0]!, list = () => calendars.get(account)!.taskLists[0]!;
const pass = async () => { await calendars.sync(account); expect(calendars.get(account)!.problem).toBeUndefined(); };
const events = () => db.listRecords({ type: "event" }).sort((a, b) => (a.startAt! < b.startAt! ? -1 : 1)), tasks = () => db.listRecords({ type: "task" });
const edit = (id: string, patch: Parameters<OneDb["updateRecord"]>[1]) => db.updateRecord(id, patch, "desktop_ui")!;
async function connect(what: "calendar" | "tasks", writes: boolean) {
  await fake.allow(google, what, "read");
  account = (await calendars.addGoogle(google.accountId, signal)).id;
  const read = () => (what === "calendar" ? calendars.choose(account, cal().id, true) : calendars.changeTasks(account, list().id, { chosen: true }));
  await read(); await pass();
  if (!writes) return;
  await fake.allow(google, what, "write");
  await calendars.look(account, signal);
  if (what === "calendar") await calendars.changeEvents(account, cal().id, { writes: true }); else await calendars.changeTasks(account, list().id, { writes: true });
  await pass();
}

it("asks for an access of its own before anything is written, and with the user's own client", async () => {
  expect(await fake.allow(google, "calendar", "read")).toEqual(expect.arrayContaining(["https://www.googleapis.com/auth/calendar.events.readonly"]));
  const made = await calendars.addGoogle(google.accountId, signal);
  account = made.id;
  // Only the service that was connected, and nothing of it is read before it is chosen. One that shows only when somebody is busy is left out.
  expect(made).toMatchObject({ kind: "google", host: "calendar.google.com", username: "owner@example.com", google: { accountId: google.accountId, events: false, tasks: false }, calendars: [{ name: "Mine", chosen: false, readonly: true, writes: false }], taskLists: [] });
  await expect(calendars.addGoogle(google.accountId, signal)).rejects.toThrow("connected already");
  await calendars.choose(account, cal().id, true); await pass();
  await expect(calendars.changeEvents(account, cal().id, { writes: true })).rejects.toThrow("cannot write to this calendar");
  const scopes = await fake.allow(google, "calendar", "write");
  expect(scopes.filter((scope) => /calendar\.events$|tasks/.test(scope))).toEqual(["https://www.googleapis.com/auth/calendar.events"]);
  expect(fake.google.requests.filter(({ url }) => url.pathname === "/token").at(-1)!.form.get("client_id")).toBe(CLIENT_ID);
  await calendars.look(account, signal);
  expect(calendars.get(account)).toMatchObject({ google: { events: true, tasks: false }, calendars: [{ readonly: false, writes: false }] });
  // Taken back under Connections: from then on nothing goes there, whatever was chosen here.
  fake.event({ id: "one", summary: "Lunch", ...timed(day(3), "12:00", "13:00") });
  await calendars.changeEvents(account, cal().id, { writes: true }); await pass();
  google.store.setEnabled("google", "calendar", "write", false);
  edit(events()[0]!.id, { title: "Dinner" });
  await pass();
  expect(cal().readonly).toBe(true);
  expect(fake.writes()).toEqual([]);
});

it("reads events, rows with their exceptions and reminders, page by page, and then only what is new", async () => {
  fake.event({ id: "one", summary: "Dentist; second floor", description: "Bring\nthe card", location: "Main, 5", hangoutLink: "https://meet.example.com/x", ...timed(day(3), "10:00", "11:00") });
  fake.event({ id: "whole", summary: "Holiday", start: { date: day(5) }, end: { date: day(7) }, reminders: { useDefault: false, overrides: [{ method: "popup", minutes: 1440 }] } });
  fake.event({ id: "row", summary: "Standup", ...timed(day(2), "09:00", "09:15"), recurrence: ["RRULE:FREQ=DAILY;COUNT=4"] });
  fake.event({ id: "row_2", iCalUID: "row@google.com", recurringEventId: "row", originalStartTime: timed(day(3), "09:00", "09:15").start, summary: "Standup, late", ...timed(day(3), "09:30", "09:45") });
  fake.event({ id: "row_3", iCalUID: "row@google.com", recurringEventId: "row", status: "cancelled", originalStartTime: timed(day(4), "09:00", "09:15").start });
  fake.event({ id: "guest_9", iCalUID: "theirs@google.com", recurringEventId: "guest", originalStartTime: timed(day(9), "15:00", "16:00").start, organizer: { email: "ann@example.com" }, attendees: [{ email: "ann@example.com" }, { email: "owner@example.com", responseStatus: "declined" }], summary: "Only this once", ...timed(day(9), "15:00", "16:00") });
  await connect("calendar", true);
  expect(events().map(({ title, startAt }) => `${startAt!.slice(0, 16)} ${title}`)).toEqual([
    `${day(2)}T00:00 Standup`, `${day(3)}T00:30 Standup, late`, `${day(3)}T01:00 Dentist; second floor`, `${day(5)} Holiday`, `${day(5)}T00:00 Standup`, `${day(9)}T06:00 Only this once`]);
  expect(events()[2]).toMatchObject({ body: "Bring\nthe card", properties: { location: "Main, 5", link: "https://meet.example.com/x", timeZone: "Asia/Seoul", alarms: "30" } });
  expect(events()[3]).toMatchObject({ endAt: day(6), properties: { alarms: "1440" } });
  expect(events()[5]!.properties.answer).toBe("declined");
  // A row at Google is only read, and so is what belongs to somebody else.
  expect(calendars.eventFacts(events()[0]!.id)).toMatchObject({ repeats: true, open: false });
  expect(cal().onlyRead).toBe(2);
  fake.google.requests.length = 0;
  await pass();
  const asked = () => fake.google.requests.map(({ url }) => url.pathname.split("/").at(-1));
  expect(asked().filter((path) => path === "events").length).toBe(1);
  fake.event({ ...fake.events.get("row_2")!, summary: "Standup, later" });
  fake.event({ ...fake.events.get("one")!, status: "cancelled" });
  await pass();
  expect(events().map(({ title }) => title)).toEqual(["Standup", "Standup, later", "Holiday", "Standup", "Only this once"]);
  // It has forgotten what was read: everything once more, and nothing is lost or doubled.
  fake.forgetsTokens = true;
  await pass();
  expect(events().length).toBe(5);
  expect(fake.writes()).toEqual([]);
});

it("changes an event with only what differs, over nothing newer, and makes and deletes one", async () => {
  fake.event({ id: "one", summary: "Lunch", description: "x", colorId: "5", ...timed(day(3), "12:00", "13:00") });
  await connect("calendar", true);
  const id = events()[0]!.id;
  edit(id, { title: "Dinner" }); await pass();
  expect(fake.writes()).toEqual([{ method: "PATCH", path: "/calendar/v3/calendars/owner%40example.com/events/one", body: { summary: "Dinner" }, updates: "none", match: '"1"' }]);
  edit(id, { startAt: `${day(4)}T09:00:00.000Z`, endAt: `${day(4)}T10:00:00.000Z` }); await pass();
  expect(fake.writes().map(({ body }) => body)).toEqual([{ start: { dateTime: `${day(4)}T18:00:00`, timeZone: "Asia/Seoul", date: null }, end: { dateTime: `${day(4)}T19:00:00`, timeZone: "Asia/Seoul", date: null } }]);
  edit(id, { startAt: day(5), endAt: null }); await pass();
  expect(fake.events.get("one")).toMatchObject({ start: { date: day(5) }, end: { date: day(6) }, colorId: "5", description: "x" });
  await pass(); await pass();
  fake.writes();
  // Both have changed the title. The one there is newer.
  edit(id, { title: "Mine" });
  clock += 5000;
  fake.event({ ...fake.events.get("one")!, summary: "Theirs", updated: fake.now().toISOString() });
  await pass();
  expect([events()[0]!.title, fake.writes()]).toEqual(["Theirs", []]);
  // Changed there between the look and the write: it is not written over.
  edit(id, { title: "Mine again" });
  fake.meanwhile = () => fake.event({ ...fake.events.get("one")!, location: "Room 2" });
  await pass();
  expect(fake.writes()).toEqual([]);
  await pass();
  expect(fake.events.get("one")).toMatchObject({ location: "Room 2", summary: "Mine again" });
  expect(fake.writes().map(({ body }) => body)).toEqual([{ summary: "Mine again" }]);
  // A new one has the id of its record, so a lost answer does not make two.
  clock = 0;
  await calendars.changeEvents(account, cal().id, { takesNew: true }); await pass();
  const made = db.createRecord({ type: "event", provenance: "user_direct", title: "New", startAt: `${day(6)}T01:00:00.000Z`, endAt: `${day(6)}T02:00:00.000Z` });
  fake.loseAnswer = true;
  await calendars.sync(account);
  expect(calendars.get(account)!.problem?.error).toContain("503");
  await pass(); await pass();
  expect(fake.writes().map(({ method, body }) => [method, body.id])).toEqual([["POST", made.id.replaceAll("-", "")]]);
  expect(events().map(({ title }) => title)).toEqual(["Mine again", "New"]);
  // Deleted here: it stays there until the person says so.
  new RecordTrash(db).put(made.id, "desktop_ui"); await pass();
  expect(cal().asks).toEqual([{ id: made.id, title: "New" }]);
  await calendars.changeEvents(account, cal().id, { event: made.id, there: "delete" }); await pass();
  expect(fake.writes()).toMatchObject([{ method: "DELETE", updates: "none" }]);
  expect(fake.events.get(made.id.replaceAll("-", ""))!.status).toBe("cancelled");
});

it("changes an event with guests only after they were shown, tells them, and takes it back", async () => {
  fake.event({ id: "team", summary: "Team", attendees: [{ email: "bo@example.com", displayName: "Bo" }], ...timed(day(3), "12:00", "13:00") });
  await connect("calendar", true);
  const { id } = events()[0]!;
  db.updateRecord(id, { body: "only here" }, "desktop_ui"); await pass();
  expect(fake.writes()).toEqual([]);
  expect(() => calendars.changeEvent(id, { op: "edit", scope: "all", patch: { title: "Moved" } }, "desktop_ui", ME)).toThrow("has guests");
  const { guests, digest } = await calendars.eventGuests(id, signal);
  expect(guests.map(({ address, organizer }) => [address, !!organizer])).toEqual([["owner@example.com", true], ["bo@example.com", false]]);
  clock += 1000;
  const made = calendars.changeEvent(id, { op: "edit", scope: "all", patch: { title: "Moved" }, guests: digest }, "desktop_ui", ME)!;
  await calendars.heard(account);
  expect(calendars.changeInfo(made.id!)).toMatchObject({ state: "done", guests: true });
  expect(fake.writes()).toMatchObject([{ method: "PATCH", body: { summary: "Moved" }, updates: "all" }]);
  clock += 1000;
  calendars.undoEvent(made.id!, "desktop_ui", (await calendars.changeGuests(made.id!, signal)).digest); await calendars.heard(account);
  expect(fake.writes()).toMatchObject([{ body: { summary: "Team" }, updates: "all" }]);
  expect(fake.events.get("team")!.attendees).toEqual([{ email: "bo@example.com", displayName: "Bo" }]);
  // Deleted, and brought back as the one that it was.
  clock += 1000;
  const gone = calendars.changeEvent(id, { op: "delete", scope: "all", guests: (await calendars.eventGuests(id, signal)).digest }, "desktop_ui", ME)!;
  await calendars.heard(account);
  expect([fake.events.get("team")!.status, events().length]).toEqual(["cancelled", 0]);
  clock += 1000;
  calendars.undoEvent(gone.id!, "desktop_ui", (await calendars.changeGuests(gone.id!, signal)).digest); await calendars.heard(account); await pass();
  expect([fake.events.get("team")!.status, events().map((one) => one.id)]).toEqual(["confirmed", [id]]);
  expect(fake.writes().map(({ method, updates }) => [method, updates])).toEqual([["DELETE", "all"], ["PATCH", "all"]]);
});

it("keeps tasks the same on both sides, with the time and the priority that Google has no place for", async () => {
  fake.task({ id: "abc", title: "Buy milk", notes: "two", due: `${day(2)}T00:00:00.000Z`, position: "0001" });
  fake.task({ id: "sub", title: "Oat", parent: "abc" });
  fake.task({ id: "done", title: "Old one", status: "completed", completed: new Date().toISOString(), hidden: true });
  await connect("tasks", true);
  expect(tasks().map(({ title, status, dueAt }) => [title, status, dueAt ?? null]).sort()).toEqual([["Buy milk", "todo", day(2)], ["Oat", "todo", null], ["Old one", "done", null]]);
  const milk = tasks().find(({ title }) => title === "Buy milk")!;
  edit(milk.id, { status: "done" }); await pass();
  expect(fake.writes()).toEqual([{ method: "PATCH", path: "/tasks/v1/lists/L1/tasks/abc", body: { status: "completed" }, updates: null, match: '"t1"' }]);
  edit(milk.id, { status: "todo", title: "Buy oat milk" }); await pass();
  expect(fake.writes().map(({ body }) => body)).toEqual([{ title: "Buy oat milk", status: "needsAction", completed: null }]);
  // Only here: nothing goes out, and nothing of it is lost with the next passes.
  edit(milk.id, { priority: "high", dueAt: `${day(2)}T06:00:00.000Z` }); await pass(); await pass(); await pass();
  expect(fake.writes()).toEqual([]);
  expect(db.getRecord(milk.id)).toMatchObject({ priority: "high", dueAt: `${day(2)}T06:00:00.000Z` });
  // Another day there: the time was for the old one.
  clock += 5000;
  fake.task({ ...fake.tasks.get("abc")!, due: `${day(4)}T00:00:00.000Z` });
  await pass();
  expect(db.getRecord(milk.id)).toMatchObject({ priority: "high", dueAt: day(4) });
  // Changed there between the look and the write: it is not written over, and the next pass has both.
  fake.writes();
  edit(milk.id, { title: "Milk" });
  fake.meanwhile = () => fake.task({ ...fake.tasks.get("abc")!, notes: "three" });
  await pass();
  expect([fake.writes(), fake.tasks.get("abc")!.title]).toEqual([[], "Buy oat milk"]);
  await pass();
  expect([fake.writes().map(({ body }) => body), db.getRecord(milk.id)!.body]).toEqual([[{ title: "Milk" }], "three"]);
  fake.tasks.delete("sub"); await pass();
  expect(tasks().map(({ title }) => title).sort()).toEqual(["Milk", "Old one"]);
  expect(fake.tasks.get("abc")).toMatchObject({ position: "0001", notes: "three" });
});

it("makes one task there for one here, also when the answer is lost, and knows it again after the account was connected anew", async () => {
  await connect("tasks", true);
  await calendars.changeTasks(account, list().id, { takesNew: true }); await pass();
  const made = db.createRecord({ type: "task", provenance: "user_direct", title: "Call Bo", dueAt: `${day(3)}T20:00:00.000Z`, priority: "low" });
  fake.loseAnswer = true;
  await calendars.sync(account);
  expect(calendars.get(account)!.problem?.error).toContain("503");
  await pass(); await pass();
  // Eight in the evening in UTC is the next day in Seoul, and Google has only the day.
  expect(fake.writes()).toMatchObject([{ method: "POST", body: { title: "Call Bo", due: `${day(4)}T00:00:00.000Z`, status: "needsAction" } }]);
  expect(tasks().map(({ id, dueAt, priority }) => [id, dueAt, priority])).toEqual([[made.id, `${day(3)}T20:00:00.000Z`, "low"]]);
  // One that did not get there at all is sent once more, and only then.
  const second = db.createRecord({ type: "task", provenance: "user_direct", title: "Second" });
  const { task } = fake; fake.task = () => { throw new Error("away"); };
  await calendars.sync(account); fake.task = task; await pass(); await pass();
  expect([...fake.tasks.values()].map(({ title }) => title)).toEqual(["Call Bo", "Second"]);
  await calendars.remove(account, true);
  account = (await calendars.addGoogle(google.accountId, signal)).id;
  await calendars.changeTasks(account, list().id, { chosen: true }); await pass();
  expect(tasks().map(({ id }) => id).sort()).toEqual([made.id, second.id].sort());
  fake.writes();
  await calendars.changeTasks(account, list().id, { writes: true }); await pass();
  new RecordTrash(db).put(second.id, "desktop_ui"); await pass();
  expect(fake.writes()).toEqual([]);
  await calendars.changeTasks(account, list().id, { task: second.id, there: "delete" }); await pass();
  expect([...fake.tasks.values()].filter(({ deleted }) => !deleted).map(({ title }) => title)).toEqual(["Call Bo"]);
});

it("does nothing at Google while Solum is incognito or signed out there, and goes on afterwards", async () => {
  fake.task({ id: "abc", title: "Milk" });
  await connect("tasks", true);
  beginIncognito(db, false);
  edit(tasks()[0]!.id, { title: "Oat" });
  await calendars.runDue(); await calendars.sync(account);
  expect(fake.writes()).toEqual([]);
  endIncognito(db);
  await google.disconnect();
  await calendars.sync(account);
  expect(calendars.get(account)!.problem?.error).toBe("Google is not connected for this any more. Connect it again under Connections.");
  expect([calendars.get(account)!.google, calendars.get(account)!.nextAt !== undefined]).toEqual([{ accountId: google.accountId, events: false, tasks: false }, true]);
  await fake.allow(google, "tasks", "read"); await fake.allow(google, "tasks", "write");
  await pass();
  expect(fake.writes().map(({ body }) => body)).toEqual([{ title: "Oat" }]);
});
