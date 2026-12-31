import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { ChangeReceipts } from "../db/changeReceipts.js";
import { OneDb } from "../db/oneDb.js";
import { RecordTrash } from "../db/recordTrash.js";
import { beginIncognito, endIncognito } from "../incognito/session.js";
import { DEFAULT_EXCLUSION_RULES } from "../security/ingestFilter.js";
import { Calendars } from "./calendars.js";
import { FakeServer, PASSWORD } from "./caldav.testServer.js";
import type { WantedChange } from "./eventChanges.js";

const signal = new AbortController().signal, ME = { by: "user" } as const, DAY = 86_400_000;
/** A Monday in Berlin, at nine: far enough ahead that the clocks do not matter, and near enough that all of the row is read. */
const monday = (() => { const at = new Date(Date.now() + 14 * DAY); at.setUTCDate(at.getUTCDate() + (8 - at.getUTCDay()) % 7); return at.toISOString().slice(0, 10); })();
const day = (weeks: number, more = 0) => new Date(Date.parse(monday) + (weeks * 7 + more) * DAY).toISOString().slice(0, 10), basic = (text: string) => text.replaceAll("-", "");
const text = (uid: string, title: string, ...lines: string[]) => ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Phone//EN", "BEGIN:VEVENT", `UID:${uid}`, `SUMMARY:${title}`, ...lines, "END:VEVENT", "END:VCALENDAR", ""].join("\r\n");
const ROW = [`DTSTART:${basic(monday)}T090000Z`, `DTEND:${basic(monday)}T100000Z`, "RRULE:FREQ=WEEKLY;COUNT=5", "X-ONLY-THERE:kept"], GUESTS = ["ORGANIZER;CN=Ann:mailto:ann@example.com", "ATTENDEE;CN=Bo:mailto:bo@example.com"];

let dir: string, db: OneDb, fake: FakeServer, calendars: Calendars, account: string, clock: number;
beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "solum-rows-"));
  db = new OneDb({ workspaceDir: dir });
  fake = new FakeServer();
  clock = 0;
  await new Promise<void>((resolve) => { fake.server.listen(0, "127.0.0.1", resolve); });
  calendars = new Calendars(db, () => DEFAULT_EXCLUSION_RULES, { zone: "Asia/Seoul", now: () => new Date(Date.now() + clock), lookup: async () => [] });
});
afterEach(async () => {
  await calendars.close();
  db.close();
  fake.server.closeAllConnections();
  await new Promise((resolve) => { fake.server.close(resolve); });
  rmSync(dir, { recursive: true, force: true });
});
const cal = () => calendars.get(account)!.calendars.find(({ name }) => name === "Work")!;
async function connect(writes = true) {
  account = (await calendars.add({ kind: "caldav", address: fake.url, username: "ann", password: PASSWORD }, signal)).id;
  await calendars.choose(account, cal().id, true); await calendars.sync(account);
  if (writes) { await calendars.changeEvents(account, cal().id, { writes: true }); await calendars.sync(account); }
}
const events = () => db.listRecords({ type: "event" }).sort((a, b) => (a.startAt! < b.startAt! ? -1 : 1)), shown = () => events().map(({ startAt, title }) => `${startAt!.slice(0, 16)} ${title}`);
const on = (date: string) => events().find(({ startAt }) => startAt!.startsWith(date))!;
/** What the person does in the event, up to the moment when the calendar has heard of it. */
async function change(date: string, wanted: WantedChange) {
  const made = calendars.changeEvent(on(date).id, wanted, "desktop_ui", ME)!;
  await calendars.heard(account);
  return made;
}
const lines = (name: string) => (fake.text(name) ?? "").replace(/\r\n /g, "").split("\r\n").filter((line) => /^(UID|SUMMARY|DTSTART|DTEND|RRULE|EXDATE|RECURR|SEQ|X-)/.test(line));
const trashed = () => new RecordTrash(db).list().items.map(({ record, deletedBy }) => [record.title, deletedBy]);
const times = (...weeks: number[]) => weeks.map((week) => `${day(week)}T09:00`);

it("changes one time of a row in the calendar, only when a person says so, and takes it back there and here", async () => {
  fake.put("a", text("a", "Standup", ...ROW));
  await connect(false);
  expect(calendars.eventFacts(on(day(1)).id)).toEqual({ calendar: "Work", writes: false, open: true, repeats: true, guests: 0 });
  expect(() => calendars.changeEvent(on(day(1)).id, { op: "edit", scope: "one", patch: { title: "x" } }, "desktop_ui", ME)).toThrow("cannot write to this calendar");
  await calendars.changeEvents(account, cal().id, { writes: true }); await calendars.sync(account);
  // A change without a choice stays here, whatever is read.
  db.updateRecord(on(day(3)).id, { title: "Only here" }, "desktop_ui");
  await calendars.sync(account);
  expect(fake.writes).toEqual([]);
  const before = fake.text("a"), record = on(day(1));
  await change(day(1), { op: "edit", scope: "one", patch: { title: "Late", startAt: `${day(1)}T11:00:00.000Z`, endAt: `${day(1)}T12:00:00.000Z`, tags: ["mine"] }, seen: { title: "Standup", startAt: record.startAt, endAt: record.endAt, tags: [] } });
  expect(lines("a").slice(-6)).toEqual(["UID:a", "SUMMARY:Late", `DTSTART:${basic(day(1))}T110000Z`, `DTEND:${basic(day(1))}T120000Z`, "X-ONLY-THERE:kept", `RECURRENCE-ID:${basic(day(1))}T090000Z`]);
  expect(shown()).toEqual([`${times(0)[0]} Standup`, `${day(1)}T11:00 Late`, `${times(2)[0]} Standup`, `${times(3)[0]} Only here`, `${times(4)[0]} Standup`]);
  expect(on(day(1))).toMatchObject({ id: record.id, tags: ["mine"] });
  const facts = calendars.eventFacts(record.id)!;
  expect(facts.change).toMatchObject({ op: "edit", scope: "one", state: "done", undo: true, guests: false, title: "Standup" });
  await calendars.sync(account); await calendars.sync(account);
  expect(fake.writes.length).toBe(1);
  expect(calendars.undoEvent(facts.change!.id, "desktop_ui")).toEqual({ undone: true, account });
  await calendars.heard(account);
  expect([lines("a"), shown()[1], shown()[3], calendars.eventFacts(record.id)!.change, cal().changes]).toEqual([before!.split("\r\n").filter((line) => /^(UID|SUM|DTS|DTE|RRULE|X-)/.test(line)), `${times(1)[0]} Standup`, `${times(3)[0]} Only here`, undefined, []]);
});

it("takes one out, and it comes back everywhere when that is taken back", async () => {
  fake.put("a", text("a", "Standup", ...ROW));
  await connect();
  const { id } = on(day(2));
  await change(day(2), { op: "delete", scope: "one" });
  expect([lines("a").filter((line) => /^EXDATE/.test(line)), events().length, trashed()]).toEqual([[`EXDATE:${basic(day(2))}T090000Z`], 4, [["Standup", "desktop_ui"]]]);
  await calendars.sync(account);
  const [made] = cal().changes;
  expect(made).toMatchObject({ op: "delete", state: "done", undo: true });
  calendars.undoEvent(made!.id, "desktop_ui"); await calendars.heard(account);
  expect([lines("a").some((line) => /^EXDATE/.test(line)), on(day(2)).id, trashed(), cal().asks]).toEqual([false, id, [], []]);
});

it("changes all of a row to another day and hour, and each record stays the one of its week", async () => {
  fake.put("a", text("a", "Standup", ...ROW));
  await connect();
  const ids = events().map(({ id }) => id);
  await change(day(1), { op: "edit", scope: "all", patch: { title: "Sync", startAt: `${day(1, 1)}T13:00:00.000Z`, endAt: `${day(1, 1)}T13:30:00.000Z` } });
  expect(lines("a")).toEqual(["UID:a", "SUMMARY:Sync", `DTSTART:${basic(day(0, 1))}T130000Z`, `DTEND:${basic(day(0, 1))}T133000Z`, "RRULE:FREQ=WEEKLY;COUNT=5", "X-ONLY-THERE:kept"]);
  expect([shown(), events().map(({ id }) => id), events().map(({ properties }) => properties.calendarEvent)]).toEqual([[0, 1, 2, 3, 4].map((week) => `${day(week, 1)}T13:00 Sync`), ids, [0, 1, 2, 3, 4].map((week) => `a ${day(week, 1)}`)]);
  await calendars.sync(account);
  calendars.undoEvent(cal().changes[0]!.id, "desktop_ui"); await calendars.heard(account); await calendars.sync(account);
  expect([shown(), events().map(({ id }) => id), events()[0]!.properties.calendarEvent, trashed()]).toEqual([times(0, 1, 2, 3, 4).map((at) => `${at} Standup`), ids, `a ${day(0)}`, []]);
});

it("splits a row for this one and all that follow, also when the answer is lost in between, and puts it together again", async () => {
  fake.put("a", text("a", "Standup", ...ROW));
  await connect();
  const ids = events().map(({ id }) => id), files = () => [...fake.files.keys()];
  // The second half has arrived, and the answer about the first one is lost.
  let cut = true;
  fake.after = (key, res) => { if (cut && key === "PUT /c/work/a.ics") { cut = false; res.destroy(); return true; } return false; };
  await change(day(3), { op: "edit", scope: "following", patch: { title: "New" } });
  expect([calendars.get(account)!.problem !== undefined, files().length, calendars.eventFacts(ids[3]!)!.change!.state]).toEqual([true, 2, "waiting"]);
  await calendars.heard(account); await calendars.sync(account);
  const [, second] = files(), name = second!.slice("/c/work/".length, -4);
  expect([lines("a").find((line) => /^RRULE/.test(line)), lines(name).slice(0, 5)]).toEqual([`RRULE:FREQ=WEEKLY;UNTIL=${basic(day(3))}T085959Z`, [`UID:${name}`, "SUMMARY:New", `DTSTART:${basic(day(3))}T090000Z`, `DTEND:${basic(day(3))}T100000Z`, "RRULE:FREQ=WEEKLY;COUNT=2"]]);
  expect([shown(), events().map(({ id }) => id), trashed()]).toEqual([times(0, 1, 2, 3, 4).map((at, week) => `${at} ${week > 2 ? "New" : "Standup"}`), ids, []]);
  expect(calendars.undoEvent(cal().changes[0]!.id, "desktop_ui").undone).toBe(true);
  await calendars.heard(account); await calendars.sync(account);
  expect([files(), shown(), events().map(({ id }) => id), trashed()]).toEqual([["/c/work/a.ics"], times(0, 1, 2, 3, 4).map((at) => `${at} Standup`), ids, []]);
  // Cut off before the first half has changed: the second one goes again, and nothing is there twice.
  cut = true;
  fake.after = () => false;
  fake.before = (key, res) => { if (cut && key === "PUT /c/work/a.ics") { cut = false; res.destroy(); return true; } return false; };
  await change(day(3), { op: "delete", scope: "following" });
  expect(events().length).toBe(3);
  await change(day(1), { op: "edit", scope: "following", patch: { title: "x" } }).then(() => undefined, (error: Error) => expect(error.message).toContain("still on its way"));
  await calendars.heard(account);
  expect([files().length, shown(), lines("a").find((line) => /^RRULE/.test(line))]).toEqual([1, times(0, 1, 2).map((at) => `${at} Standup`), `RRULE:FREQ=WEEKLY;UNTIL=${basic(day(3))}T085959Z`]);
  await change(day(0), { op: "delete", scope: "all" });
  expect([files(), events()]).toEqual([[], []]);
  calendars.undoEvent(cal().changes[0]!.id, "desktop_ui"); await calendars.heard(account); await calendars.sync(account);
  expect([files().length, shown()]).toEqual([1, times(0, 1, 2).map((at) => `${at} Standup`)]);
});

it("puts a row together again when that is cut off in the middle, and no time of it is here twice", async () => {
  fake.put("a", text("a", "Standup", ...ROW));
  await connect();
  const ids = events().map(({ id }) => id).sort(), made = await change(day(2), { op: "edit", scope: "following", patch: { startAt: `${day(2, 1)}T11:00:00.000Z`, endAt: `${day(2, 1)}T12:00:00.000Z` } });
  let cut = true;
  fake.before = (key, res) => { if (cut && key.startsWith("DELETE")) { cut = false; res.destroy(); return true; } return false; };
  calendars.undoEvent(made.id!, "desktop_ui"); await calendars.heard(account);
  expect([cut, fake.files.size, events().length]).toEqual([false, 2, 5]);
  await calendars.sync(account); await calendars.sync(account);
  expect([fake.files.size, shown(), events().map(({ id }) => id).sort()]).toEqual([1, times(0, 1, 2, 3, 4).map((at) => `${at} Standup`), ids]);
  // What somebody changes there meanwhile is read once that is over.
  fake.put("a", text("a", "Phone", ...ROW)); await calendars.sync(account);
  expect(shown().every((one) => one.endsWith(" Phone"))).toBe(true);
});

it("goes by the newer one where both sides have changed the same, and never over something that it has not seen", async () => {
  fake.put("a", text("a", "Standup", ...ROW));
  await connect();
  const past = new Date(Date.now() - 60_000).toISOString().replace(/[-:]|\.\d+/g, ""), there = (title: string, stamp?: string) => fake.put("a", text("a", title, ...ROW, "LOCATION:There", ...(stamp ? [`LAST-MODIFIED:${stamp}`] : [])));
  there("Phone", past);
  await change(day(1), { op: "edit", scope: "all", patch: { title: "Here" } });
  expect([lines("a")[1], shown().every((one) => one.endsWith(" Here")), on(day(2)).properties.location]).toEqual(["SUMMARY:Here", true, "There"]);
  there("Phone", "20990101T000000Z");
  await change(day(1), { op: "edit", scope: "all", patch: { title: "Mine" } });
  expect([lines("a")[1], shown().every((one) => one.endsWith(" Phone"))]).toEqual(["SUMMARY:Phone", true]);
  // Changed between the reading and the writing.
  fake.before = (key) => { if (key.startsWith("PUT")) { fake.before = () => false; there("Phone", past); } return false; };
  await change(day(1), { op: "edit", scope: "one", patch: { title: "Once" } });
  expect([lines("a").length, calendars.eventFacts(on(day(1)).id)!.change!.state, calendars.get(account)!.nextAt! <= new Date().toISOString()]).toEqual([6, "waiting", true]);
  await calendars.heard(account);
  expect([lines("a").filter((line) => /^SUMMARY/.test(line)), shown()[1]]).toEqual([["SUMMARY:Phone", "SUMMARY:Once"], `${times(1)[0]} Once`]);
  // It was changed there since, so it cannot be taken back, and deleting it was said of something else.
  there("Again");
  const [last] = cal().changes;
  calendars.undoEvent(last!.id, "desktop_ui"); await calendars.heard(account);
  expect([calendars.eventFacts(on(day(1)).id)!.change, lines("a")[1]]).toMatchObject([{ state: "done", problem: "changed", undo: false }, "SUMMARY:Again"]);
  there("Once more");
  await change(day(1), { op: "delete", scope: "one" });
  expect([calendars.eventFacts(on(day(1)).id)!.change, events().length]).toMatchObject([{ state: "failed", problem: "changed", undo: false }, 5]);
});

it("waits for a server that cannot be reached, and what waits can be taken back here", async () => {
  fake.put("a", text("a", "Standup", ...ROW));
  await connect();
  fake.before = (_, res) => !!res.destroy();
  await change(day(1), { op: "edit", scope: "following", patch: { title: "Later", body: "b" } });
  expect([shown(), calendars.eventFacts(on(day(1)).id)!.change]).toMatchObject([times(0, 1, 2, 3, 4).map((at, week) => `${at} ${week ? "Later" : "Standup"}`), { state: "waiting", undo: true }]);
  expect(new ChangeReceipts(db).look(on(day(2)).id, new RecordTrash(db).history(on(day(2)).id)[0]!.receipt!.id).state).toBe("current");
  calendars.undoEvent(cal().changes[0]!.id, "desktop_ui");
  fake.before = () => false;
  await calendars.heard(account);
  expect([shown(), fake.writes]).toEqual([times(0, 1, 2, 3, 4).map((at) => `${at} Standup`), []]);
  // Nothing goes out while Solum is incognito, and what the server refuses stays here and is said.
  beginIncognito(db, false);
  await change(day(1), { op: "edit", scope: "one", patch: { title: "Quiet" } });
  expect(fake.writes).toEqual([]);
  endIncognito(db);
  fake.before = (key, res) => { if (!key.startsWith("PUT")) return false; res.writeHead(403); res.end(); return true; };
  await calendars.heard(account);
  expect([calendars.eventFacts(on(day(1)).id)!.change, shown()[1]]).toMatchObject([{ state: "failed", problem: "refused", undo: true }, `${times(1)[0]} Quiet`]);
  // Whoever switches the writing off has nothing more to send.
  fake.before = (_, res) => !!res.destroy();
  await change(day(2), { op: "edit", scope: "one", patch: { title: "Never" } });
  await calendars.changeEvents(account, cal().id, { writes: false });
  expect(cal().changes).toEqual([]);
});

it("changes an event with guests only for whoever has seen who they are, and not later than that", async () => {
  const single = [`DTSTART:${basic(monday)}T090000Z`, "SEQUENCE:3", ...GUESTS];
  fake.put("g", text("g", "Review", ...single));
  await connect();
  const { id } = on(day(0)), want = (guests?: string): WantedChange => ({ op: "edit", scope: "all", patch: { title: "Moved", startAt: `${day(0, 1)}T09:00:00.000Z` }, ...(guests && { guests }) });
  expect(calendars.eventFacts(id)).toMatchObject({ repeats: false, guests: 2, open: true });
  // Neither a pass, nor a change of the record, nor a change without a look at the guests.
  db.updateRecord(id, { body: "only here" }, "desktop_ui");
  await calendars.sync(account);
  expect(() => calendars.changeEvent(id, want(), "desktop_ui", ME)).toThrow("has guests");
  expect(fake.writes).toEqual([]);
  const seen = await calendars.eventGuests(id, signal);
  expect(seen.guests).toEqual([{ address: "ann@example.com", name: "Ann", organizer: true }, { address: "bo@example.com", name: "Bo" }]);
  // Somebody was invited meanwhile, whom the user has not seen.
  fake.put("g", text("g", "Review", ...single, "ATTENDEE:mailto:cy@example.com"));
  await change(day(0), want(seen.digest));
  expect([fake.writes, calendars.eventFacts(id)!.change]).toMatchObject([[], { state: "failed", problem: "guests", undo: true }]);
  calendars.undoEvent(calendars.eventFacts(id)!.change!.id, "desktop_ui");
  // The server cannot be reached until much later. Nobody gets a message then.
  const { digest } = await calendars.eventGuests(id, signal);
  fake.before = (_, res) => !!res.destroy();
  await change(day(0), want(digest));
  fake.before = () => false; clock = 5 * 60_000;
  await calendars.heard(account);
  expect([fake.writes, calendars.eventFacts(id)!.change]).toMatchObject([[], { state: "failed", problem: "late" }]);
  calendars.undoEvent(calendars.eventFacts(id)!.change!.id, "desktop_ui");
  await change(day(0), want(digest));
  expect([fake.writes.length, lines("g")]).toEqual([1, ["UID:g", "SUMMARY:Moved", `DTSTART:${basic(day(0, 1))}T090000Z`, "SEQUENCE:4"]]);
  const made = calendars.eventFacts(id)!.change!;
  expect(made).toMatchObject({ state: "done", undo: true, guests: true });
  expect(() => calendars.undoEvent(made.id, "desktop_ui")).toThrow("has guests");
  calendars.undoEvent(made.id, "desktop_ui", (await calendars.changeGuests(made.id, signal)).digest); await calendars.heard(account);
  expect([lines("g"), db.getRecord(id)]).toMatchObject([["UID:g", "SUMMARY:Review", `DTSTART:${basic(monday)}T090000Z`, "SEQUENCE:5"], { title: "Review", body: "only here" }]);
});

it("shows the alarms of an event, and keeps them where a row is changed or split", async () => {
  const alarm = ["BEGIN:VALARM", "ACTION:DISPLAY", "TRIGGER:-PT15M", "END:VALARM"];
  fake.put("a", text("a", "Standup", ...ROW, ...alarm)); fake.put("d", text("d", "Fair", `DTSTART;VALUE=DATE:${basic(day(0, 2))}`, "BEGIN:VALARM", "ACTION:DISPLAY", "TRIGGER:-PT15H", "END:VALARM"));
  await connect();
  expect(events().map(({ title, properties }) => `${title} ${properties.alarms as string}`)).toEqual(["Standup 15", "Fair 900", "Standup 15", "Standup 15", "Standup 15", "Standup 15"]);
  await change(day(2), { op: "edit", scope: "one", patch: { startAt: `${day(2)}T15:00:00.000Z`, endAt: `${day(2)}T16:00:00.000Z` } });
  expect([fake.text("a")!.match(/TRIGGER:-PT15M/g)!.length, on(day(2)).properties.alarms]).toEqual([2, "15"]);
  await change(day(3), { op: "edit", scope: "following", patch: { title: "New" } });
  expect([...fake.files.values()].map(({ text }) => text.match(/TRIGGER:-PT15M/g)?.length)).toEqual([2, undefined, 1]);
});

it("sets an alarm for one time of a row, for those that follow or for all, and takes that back", async () => {
  const own = ["BEGIN:VALARM", "ACTION:DISPLAY", "DESCRIPTION:Soon", "TRIGGER:-PT5M", "END:VALARM"];
  fake.put("a", text("a", "Standup", ...ROW, ...own)); await connect();
  const alarms = () => events().map((one) => one.properties.alarms ?? ""), rings = (date: string, value?: string) => { const { alarms: _, ...others } = on(date).properties; return { patch: { properties: { ...others, ...(value && { alarms: value }) } } }; };
  const one = await change(day(1), { op: "edit", scope: "one", ...rings(day(1), "60") });
  expect([alarms(), [...fake.text("a")!.matchAll(/TRIGGER.*[^\r\n]/g)].map(([line]) => line)]).toEqual([["5", "60", "5", "5", "5"], ["TRIGGER:-PT5M", "TRIGGER:-PT60M"]]);
  await change(day(0), { op: "edit", scope: "all", ...rings(day(0)) });
  // The one with an alarm of its own keeps it.
  expect(alarms()).toEqual(["", "60", "", "", ""]);
  await change(day(3), { op: "edit", scope: "following", ...rings(day(3), "10, 1440") });
  expect(alarms()).toEqual(["", "60", "", "10, 1440", "10, 1440"]);
  for (let left = 3; left > 0; left--) { calendars.undoEvent(cal().changes[0]!.id, "desktop_ui"); await calendars.heard(account); await calendars.sync(account); }
  expect([alarms(), calendars.changeInfo(one.id!), fake.files.size, fake.text("a")!.includes("TRIGGER:-PT60M")]).toEqual([["5", "5", "5", "5", "5"], undefined, 1, false]);
});
