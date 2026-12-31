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
  rmSync(dir, { recursive: true, force: true, maxRetries: 10 });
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
  // No pass writes to a row by itself. The person can change it, but not what belongs to somebody else.
  expect(calendars.eventFacts(events()[0]!.id)).toMatchObject({ repeats: true, open: true });
  expect(calendars.eventFacts(events()[5]!.id)).toMatchObject({ repeats: true, open: false });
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

// Events that repeat. A row of five Mondays or so, at nine in Seoul, with one that was moved and one that was taken out.
const ROW = { summary: "Standup", description: "x", colorId: "5", recurrence: ["RRULE:FREQ=DAILY;COUNT=6"] };
const shown = () => events().map(({ startAt, title }) => `${Math.round((Date.parse(startAt!.slice(0, 10)) - Date.parse(day(0))) / DAY)} ${startAt!.slice(11, 16)} ${title}`);
/** What Google itself would show, worked out by the stand-in from what it has. */
const there = () => [...fake.events.values()].filter((one) => one.recurrence && one.status !== "cancelled").flatMap(({ id }) => fake.instances(id)).filter(({ status }) => status !== "cancelled")
  .map((one) => ({ at: new Date(Date.parse(Object.values(one.start as Record<string, string>)[0]!)).toISOString(), title: one.summary as string })).sort((a, b) => (a.at < b.at ? -1 : 1)).map(({ at, title }) => `${Math.round((Date.parse(at.slice(0, 10)) - Date.parse(day(0))) / DAY)} ${at.slice(11, 16)} ${title}`);
const at = (days: number) => events().find(({ startAt }) => startAt!.startsWith(day(days)))!;
const instance = (days: number) => `row_${day(days).replaceAll("-", "")}T000000Z`;
function row(more: object = {}, ownColor = false) {
  fake.event({ id: "row", ...ROW, ...timed(day(2), "09:00", "09:15"), ...more });
  fake.event({ ...ROW, recurrence: undefined, ...more, id: instance(4), iCalUID: "row@google.com", recurringEventId: "row", originalStartTime: timed(day(4), "09:00", "09:15").start, summary: "Late", ...(ownColor && { colorId: "7" }), ...timed(day(4), "11:00", "11:30") });
  fake.event({ id: instance(5), iCalUID: "row@google.com", recurringEventId: "row", status: "cancelled", originalStartTime: timed(day(5), "09:00", "09:15").start });
}
async function change(days: number, op: "edit" | "delete", scope: "one" | "following" | "all", patch?: Parameters<OneDb["updateRecord"]>[1]) {
  const { id } = at(days), { guests } = calendars.eventFacts(id)!;
  clock += 1000;
  const made = calendars.changeEvent(id, { op, scope, ...(patch && { patch }), ...(guests && { guests: (await calendars.eventGuests(id, signal)).digest }) }, "desktop_ui", ME)!;
  await calendars.heard(account); expect(calendars.get(account)!.problem).toBeUndefined();
  return made.id!;
}
async function undo(id: string) { clock += 1000; calendars.undoEvent(id, "desktop_ui", calendars.changeInfo(id)!.guests ? (await calendars.changeGuests(id, signal)).digest : undefined); await calendars.heard(account); expect(calendars.get(account)!.problem).toBeUndefined(); }
const START = ["2 00:00 Standup", "3 00:00 Standup", "4 02:00 Late", "6 00:00 Standup", "7 00:00 Standup"];
const both = (expected: readonly string[]) => { expect(shown()).toEqual(expected); expect(there()).toEqual(expected); };

it("changes and takes out one time of a row at Google, and nothing else of it", async () => {
  row();
  await connect("calendar", true); both(START);
  const moved = await change(3, "edit", "one", { startAt: `${day(3)}T05:00:00.000Z`, endAt: `${day(3)}T05:15:00.000Z`, title: "Once" });
  expect(calendars.changeInfo(moved)).toMatchObject({ state: "done" });
  expect(fake.writes()).toEqual([{ method: "PATCH", path: `/calendar/v3/calendars/owner%40example.com/events/${instance(3)}`, updates: "none", match: expect.stringMatching(/^"i\d+"$/),
    body: { summary: "Once", start: { dateTime: `${day(3)}T14:00:00`, timeZone: "Asia/Seoul", date: null }, end: { dateTime: `${day(3)}T14:15:00`, timeZone: "Asia/Seoul", date: null } } }]);
  const once = ["2 00:00 Standup", "3 05:00 Once", ...START.slice(2)];
  both(once); await pass(); both(once);
  await undo(moved); both(START); await pass(); both(START);
  fake.writes();
  const gone = await change(6, "delete", "one");
  expect(fake.writes()).toMatchObject([{ method: "PATCH", body: { status: "cancelled" } }]);
  both(START.filter((one) => !one.startsWith("6")));
  await pass(); await undo(gone); both(START); await pass(); both(START);
  // The one that was another before is still the same event, with what only Google knows of it.
  await change(4, "edit", "one", { title: "Later" }); fake.writes();
  expect(fake.events.get(instance(4))).toMatchObject({ summary: "Later", colorId: "5" });
  expect(calendars.get(account)!.calendars[0]!.changes.filter(({ state }) => state !== "done")).toEqual([]);
});

for (const whenRowMoves of ["keep", "drop"] as const) {
  it(`changes a whole row at Google, whatever becomes of its other times there (${whenRowMoves})`, async () => {
    fake.whenRowMoves = whenRowMoves;
    row({ attendees: [{ email: "bo@example.com" }], reminders: { useDefault: false, overrides: [{ method: "email", minutes: 60 }] } }, true);
    await connect("calendar", true); both(START);
    const words = await change(2, "edit", "all", { title: "Sync" });
    expect(fake.writes()).toMatchObject([{ body: { summary: "Sync" }, updates: "all" }]);
    both(START.map((one) => one.replace("Standup", "Sync")));
    await undo(words); both(START);
    // An hour later, each of them. The one with a time of its own stays where it is, and the one that was taken out stays out.
    fake.writes();
    const moved = await change(6, "edit", "all", { startAt: `${day(6)}T01:00:00.000Z`, endAt: `${day(6)}T01:15:00.000Z` });
    const later = START.map((one) => one.replace("00:00", "01:00"));
    expect(calendars.changeInfo(moved)).toMatchObject({ state: "done", undo: true });
    expect(fake.writes()[0]).toMatchObject({ path: expect.stringMatching(/\/row$/), body: { recurrence: ["RRULE:FREQ=DAILY;COUNT=6", `EXDATE;TZID=Asia/Seoul:${day(5).replaceAll("-", "")}T100000`] } });
    both(later); await pass(); both(later);
    expect([...fake.events.values()].filter((one) => one.recurringEventId && one.status !== "cancelled")).toMatchObject([{ summary: "Late", colorId: "7" }]);
    await undo(moved); both(START); await pass(); both(START);
    expect([...fake.events.values()].filter((one) => one.recurringEventId && one.status !== "cancelled")).toMatchObject([{ summary: "Late", colorId: "7", attendees: [{ email: "bo@example.com" }] }]);
    const gone = await change(3, "delete", "all");
    both([]); await undo(gone); both(START); await pass(); both(START);
  });

  it(`splits a row at Google in two, with everything that only Google knows, and puts it together again (${whenRowMoves})`, async () => {
    fake.whenRowMoves = whenRowMoves;
    row({ attendees: [{ email: "bo@example.com" }], transparency: "transparent" }, true);
    await connect("calendar", true); fake.writes();
    const split = await change(3, "edit", "following", { startAt: `${day(3)}T01:00:00.000Z`, endAt: `${day(3)}T01:30:00.000Z`, title: "New" });
    const now = ["2 00:00 Standup", "3 01:00 New", "4 02:00 Late", "6 01:00 New", "7 01:00 New"];
    both(now);
    const sent = fake.writes(), made = fake.events.get(sent[0]!.body.id as string)!;
    expect(sent[0]).toMatchObject({ method: "POST", updates: "all", body: { summary: "New", colorId: "5", transparency: "transparent", attendees: [{ email: "bo@example.com" }], recurrence: ["RRULE:FREQ=DAILY;COUNT=5", expect.stringMatching(/^EXDATE;TZID=Asia\/Seoul:/)], start: { timeZone: "Asia/Seoul" } } });
    expect(fake.events.get("row")!.recurrence).toEqual([expect.stringMatching(/^RRULE:FREQ=DAILY;UNTIL=\d{8}T\d{6}Z$/)]);
    expect([...fake.events.values()].find((one) => one.recurringEventId === made.id)).toMatchObject({ summary: "Late", colorId: "7" });
    await pass(); await pass(); both(now);
    await undo(split); both(START); await pass(); both(START);
    expect(fake.events.get(made.id)!.status).toBe("cancelled");
    const ended = await change(6, "delete", "following");
    both(START.slice(0, 3)); await pass(); both(START.slice(0, 3)); await undo(ended); both(START);
  });
}

it("ends a change of a row that was cut off anywhere one way or the other, and never leaves half of it", async () => {
  fake.whenRowMoves = "keep";
  row({}, true);
  await connect("calendar", true);
  const all = START.map((one) => one.replace("00:00 Standup", "01:00 New")), following = ["2 00:00 Standup", "3 01:00 New", "4 02:00 Late", "6 01:00 New", "7 01:00 New"], records = events().map(({ id }) => id).sort();
  // An hour later, or the next day.
  const ways = [["all", 3, all], ["following", 3, following], ["all", 4, ["3 01:00 New", "4 01:00 New", "4 02:00 Late", "7 01:00 New", "8 01:00 New"]], ["following", 4, ["2 00:00 Standup", "4 01:00 New", "4 02:00 Late", "7 01:00 New", "8 01:00 New"]]] as const;
  for (const [scope, to, after] of ways) for (let cut = 0; cut < 6; cut++) for (const lost of [false, true]) {
    clock += 1000;
    const made = calendars.changeEvent(at(3).id, { op: "edit", scope, patch: { title: "New", startAt: `${day(to)}T01:00:00.000Z`, endAt: `${day(to)}T01:15:00.000Z` } }, "desktop_ui", ME)!.id!;
    fake.breaksAfter = cut;
    // Done there, and its answer is lost.
    if (lost && !cut) { fake.breaksAfter = undefined; fake.loseAnswer = true; }
    await calendars.sync(account); fake.breaksAfter = undefined; fake.loseAnswer = false;
    await calendars.sync(account); await pass();
    expect([scope, cut, calendars.changeInfo(made)?.state]).toEqual([scope, cut, "done"]);
    both(after);
    clock += 1000; calendars.undoEvent(made, "desktop_ui");
    fake.breaksAfter = cut; await calendars.sync(account); fake.breaksAfter = undefined;
    await calendars.sync(account); await pass();
    expect([scope, cut, calendars.changeInfo(made)]).toEqual([scope, cut, undefined]);
    both(START);
    // Taken back while nobody knows how far it got there.
    if (lost) continue;
    clock += 1000; const again = calendars.changeEvent(at(3).id, { op: "edit", scope, patch: { title: "Newer", startAt: `${day(to)}T01:00:00.000Z`, endAt: `${day(to)}T01:15:00.000Z` } }, "desktop_ui", ME)!.id!;
    fake.breaksAfter = cut; await calendars.sync(account); fake.breaksAfter = undefined; clock += 1000;
    calendars.undoEvent(again, "desktop_ui"); await calendars.sync(account); await pass();
    expect([scope, cut, calendars.changeInfo(again)]).toEqual([scope, cut, undefined]); both(START); expect(events().map(({ id }) => id).sort()).toEqual(records);
  }
}, 60_000);

it("begins nothing at Google that it cannot do in full, says so, and writes over nothing newer", async () => {
  row({ hangoutLink: "https://meet.google.com/abc", conferenceData: { conferenceId: "abc" } });
  await connect("calendar", true); fake.writes();
  // A meeting link cannot go along into a new row.
  const split = await change(3, "edit", "following", { title: "New" });
  expect([calendars.changeInfo(split), fake.writes()]).toMatchObject([{ state: "failed", problem: "cannot" }, []]);
  calendars.undoEvent(split, "desktop_ui"); both(START);
  // All of it can be changed, and Google refuses the second request: the first one is taken back.
  fake.refuses = (_, body) => body.summary === "Late two";
  const { id } = at(4); clock += 1000;
  const made = calendars.changeEvent(id, { op: "edit", scope: "all", patch: { title: "Late two", startAt: `${day(4)}T03:00:00.000Z`, endAt: `${day(4)}T03:30:00.000Z` } }, "desktop_ui", ME)!.id!;
  await calendars.heard(account);
  expect(calendars.changeInfo(made)).toMatchObject({ state: "failed", problem: "refused" });
  expect(there()).toEqual(START);
  fake.refuses = undefined; calendars.undoEvent(made, "desktop_ui"); await pass(); both(START);
  // Somebody changes the row between the look and the write.
  clock += 1000; calendars.changeEvent(at(3).id, { op: "edit", scope: "all", patch: { title: "Mine" } }, "desktop_ui", ME);
  fake.meanwhile = () => { clock += 1; fake.event({ ...fake.events.get("row")!, location: "Room 2", updated: fake.now().toISOString() }); };
  await calendars.heard(account); await pass();
  expect(fake.events.get("row")).toMatchObject({ location: "Room 2", summary: "Mine" });
  // A row that Google keeps in the hands of somebody else.
  fake.event({ ...fake.events.get("row")!, organizer: { email: "ann@example.com" } }); await pass();
  expect(calendars.eventFacts(at(3).id)).toMatchObject({ open: false });
});

it("finishes a change of a row with guests that was cut off, also later, but tells nobody whom the user has not seen", async () => {
  row({ attendees: [{ email: "bo@example.com" }] }, true);
  await connect("calendar", true);
  const begin = async (title: string) => { clock += 1000; const id = calendars.changeEvent(at(4).id, { op: "edit", scope: "all", patch: { title }, guests: (await calendars.eventGuests(at(4).id, signal)).digest }, "desktop_ui", ME)!.id!; fake.breaksAfter = 1; await calendars.sync(account); fake.breaksAfter = undefined; return id; };
  const first = await begin("Both"); expect(fake.events.get("row")!.summary).toBe("Both"); expect(fake.events.get(instance(4))!.summary).toBe("Late");
  clock += 10 * 60_000; await pass();
  expect([calendars.changeInfo(first)!.state, fake.events.get(instance(4))!.summary]).toEqual(["done", "Both"]);
  const second = await begin("Again");
  fake.event({ ...fake.events.get("row")!, attendees: [{ email: "bo@example.com" }, { email: "new@example.com" }] }); fake.writes(); await pass();
  expect([calendars.changeInfo(second), fake.writes()]).toMatchObject([{ state: "failed", problem: "guests" }, []]);
});

it("sets reminders at Google beside those by mail, for single events and rows, and keeps the alarm of a task here", async () => {
  fake.event({ id: "one", summary: "Lunch", ...timed(day(3), "12:00", "13:00") });
  row({ reminders: { useDefault: false, overrides: [{ method: "email", minutes: 60 }, { method: "popup", minutes: 5 }] } });
  await connect("calendar", true); fake.writes();
  const lunch = () => events().find(({ title }) => title === "Lunch")!, rings = (id: string, alarms?: string) => { const { alarms: _, ...others } = db.getRecord(id)!.properties; return { properties: { ...others, ...(alarms && { alarms }) } }; };
  expect(lunch().properties.alarms).toBe("30");
  edit(lunch().id, rings(lunch().id, "10")); await pass(); await pass();
  // Until then it had those of the calendar, one of them by mail.
  expect(fake.writes().map(({ body }) => body)).toEqual([{ reminders: { useDefault: false, overrides: [{ method: "email", minutes: 60 }, { method: "popup", minutes: 10 }] } }]);
  edit(lunch().id, rings(lunch().id)); await pass();
  expect(fake.writes().map(({ body }) => body)).toEqual([{ reminders: { useDefault: false, overrides: [{ method: "email", minutes: 60 }] } }]);
  // Google rings before an event and not after it has begun.
  edit(lunch().id, rings(lunch().id, "-540")); await pass();
  expect([fake.writes(), cal().refused, lunch().properties.alarms]).toEqual([[], 1, "-540"]);
  const uid = lunch().properties.calendarEvent, all = await change(2, "edit", "all", rings(at(2).id, "60"));
  expect(events().filter(({ properties }) => properties.calendarEvent !== uid).map(({ properties }) => properties.alarms)).toEqual(["60", "60", "60", "60", "60"]);
  await undo(all);
  expect(fake.events.get("row")!.reminders).toEqual({ useDefault: false, overrides: [{ method: "email", minutes: 60 }, { method: "popup", minutes: 5 }] });
});

it("keeps the alarm of a task of Google in Solum, for as long as it is the same day there", async () => {
  fake.task({ id: "abc", title: "Milk", due: `${day(2)}T00:00:00.000Z` });
  await connect("tasks", true);
  const { id } = tasks()[0]!;
  expect(calendars.taskFacts(id)).toEqual({ list: "My tasks", writes: true, google: true });
  edit(id, { properties: { ...db.getRecord(id)!.properties, alarms: "900" } }); await pass(); await pass();
  expect([fake.writes(), db.getRecord(id)!.properties.alarms]).toEqual([[], "900"]);
  fake.task({ ...fake.tasks.get("abc")!, title: "Oat milk" }); await pass();
  expect(db.getRecord(id)).toMatchObject({ title: "Oat milk", properties: { alarms: "900" } });
  fake.task({ ...fake.tasks.get("abc")!, due: `${day(4)}T00:00:00.000Z` }); await pass(); await pass();
  expect([fake.writes(), db.getRecord(id)!.dueAt, db.getRecord(id)!.properties.alarms]).toEqual([[], day(4), undefined]);
});

it("comes to the same dates at Google, here and worked out by hand, for made-up rows in many zones, over changes of the clocks and with whole days", async () => {
  // Around the last Sundays of March and October, and the end of February. All of it within the time that Solum reads ahead.
  const zones = ["Europe/Berlin", "America/New_York", "Asia/Seoul", "Australia/Lord_Howe", "UTC"], rules = ["FREQ=DAILY;COUNT=9", "FREQ=DAILY;INTERVAL=2;COUNT=7", "FREQ=WEEKLY;COUNT=5", "FREQ=WEEKLY;BYDAY=MO,TH;COUNT=8", "FREQ=MONTHLY;COUNT=4"], HOUR = 3_600_000;
  const shown = (at: number, zone: string) => new Date(at).toLocaleString("sv-SE", { timeZone: zone }).replace(" ", "T"), moment = (wall: number, zone: string) => { for (let time = wall - 15 * HOUR; ; time += HOUR / 2) if (shown(time, zone) === new Date(wall).toISOString().slice(0, 19)) return time; };
  fake.now = () => new Date(clock); clock = Date.parse("2027-02-01T00:00:00Z");
  await calendars.close(); calendars = new Calendars(db, () => DEFAULT_EXCLUSION_RULES, { zone: "Asia/Seoul", now: () => new Date(clock), google: () => google });
  await connect("calendar", true);
  let seed = 5, changed = 0; const upTo = (most: number) => (seed = (seed * 48_271) % 2_147_483_647) % most, one = <T>(list: readonly T[]) => list[upTo(list.length)]!;
  const mine = () => events().map(({ startAt, endAt = startAt }) => `${startAt} ${endAt}`).sort(), theirs = () => [...fake.events.values()].filter((event) => event.recurrence && event.status !== "cancelled").flatMap(({ id }) => fake.instances(id)).filter(({ status }) => status !== "cancelled").map((event) => {
    const [from, to] = [event.start, event.end].map((time) => Object.values(time as Record<string, string>)[0]!) as [string, string];
    return from.length === 10 ? `${from} ${new Date(Date.parse(to) - DAY).toISOString().slice(0, 10)}` : `${new Date(from).toISOString()} ${new Date(to).toISOString()}`;
  }).sort();
  for (let round = 0; round < 24; round++) {
    fake.events.clear(); clock += 1000; fake.forgetsTokens = true;
    const zone = one(zones), whole = upTo(4) === 0, first = Date.parse(one(["2027-02-27", "2027-03-10", "2027-03-25", "2027-04-01"])) + (whole ? 0 : (6 + upTo(16)) * HOUR), long = whole ? (1 + upTo(2)) * DAY : HOUR, time = (wall: number) => (whole ? { date: new Date(wall).toISOString().slice(0, 10) } : { dateTime: new Date(moment(wall, zone)).toISOString(), timeZone: zone });
    fake.whenRowMoves = one(["keep", "drop"]); fake.event({ id: "row", summary: "x", start: time(first), end: time(first + long), recurrence: [`RRULE:${one(rules)}`] });
    await pass(); fake.forgetsTokens = false; await pass();
    const before = mine(); expect([round, before]).toEqual([round, theirs()]);
    const at = upTo(before.length), record = events().sort((a, b) => (a.startAt! < b.startAt! ? -1 : 1))[at]!, scope = one(["one", "following", "all"] as const), step = one([0, 1, 7]) * DAY + (whole ? 0 : one([0, 1, -2]) * HOUR);
    const wall = (value: string) => (whole ? Date.parse(value) : Date.parse(`${shown(Date.parse(value), zone)}Z`)), later = (value: string, by: number) => (whole ? new Date(wall(value) + by).toISOString().slice(0, 10) : new Date(moment(wall(value) + by, zone)).toISOString()), moved = (span: string) => { const [from, to] = span.split(" ") as [string, string]; return whole ? `${later(from, step)} ${later(to, step)}` : `${later(from, step)} ${new Date(Date.parse(later(from, step)) + long).toISOString()}`; };
    const [startAt, endAt] = moved(`${record.startAt} ${record.endAt ?? record.startAt}`).split(" ") as [string, string];
    clock += 1000;
    const made = calendars.changeEvent(record.id, { op: "edit", scope, patch: { title: "y", startAt, endAt: endAt === startAt ? null : endAt } }, "desktop_ui", ME)!.id!;
    await calendars.heard(account); await pass();
    // A row with two days in a week cannot be moved to another day as a whole. Then nothing has changed there.
    if (calendars.changeInfo(made)!.state === "failed") { expect([calendars.changeInfo(made)!.problem, theirs()]).toEqual(["cannot", before]); calendars.undoEvent(made, "desktop_ui"); await pass(); expect(mine()).toEqual(before); continue; }
    const wanted = before.map((span, index) => ((scope === "one" ? index === at : scope === "all" || index >= at) ? moved(span) : span)).sort(); changed++;
    expect([round, scope, mine(), theirs()]).toEqual([round, scope, wanted, wanted]);
    clock += 1000; calendars.undoEvent(made, "desktop_ui"); await calendars.heard(account); await pass();
    expect([round, mine(), theirs()]).toEqual([round, before, before]);
  }
  expect(changed).toBeGreaterThan(12);
}, 60_000);
