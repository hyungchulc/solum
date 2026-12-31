import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createBackup } from "../backup/backup.js";
import { applyRestore, prepareRestore } from "../backup/restore.js";
import { OneDb } from "../db/oneDb.js";
import { RecordTrash } from "../db/recordTrash.js";
import { beginIncognito, endIncognito } from "../incognito/session.js";
import { DEFAULT_EXCLUSION_RULES } from "../security/ingestFilter.js";
import { FakeServer, PASSWORD } from "./caldav.testServer.js";
import { Calendars } from "./calendars.js";
import { parseIcs } from "./ics.js";
import { fakeMacProgram, type FakeMacWorld } from "./macProgram.testProgram.js";
import { macEventChange, macEventText, macRule, macTaskChange, macTaskText, type MacEvent, type MacTask } from "./macRows.js";
import type { MacProgram } from "./macServer.js";
import { occurrencesOf } from "./recurrence.js";

const signal = new AbortController().signal, HOUR = 3_600_000, DAY = 24 * HOUR, NOW = Date.UTC(2026, 2, 1, 3), ZONE = "Asia/Seoul";
/** Midnight in Seoul on a day of March 2026. */
const midnight = (day: number) => Date.UTC(2026, 2, day) - 9 * HOUR;
const event = (id: string, title: string, start = Date.UTC(2026, 2, 10, 1), more: Partial<MacEvent> = {}): MacEvent => ({ id: `local-${id}`, external: id, title, start, end: start + HOUR, occurrence: start, zone: ZONE, modified: NOW - DAY, ...more });
const task = (id: string, title: string, more: Partial<MacTask> = {}): MacTask => ({ id: `local-${id}`, external: id, title, modified: NOW - DAY, ...more });
const WORLD: FakeMacWorld = {
  zone: ZONE,
  calendars: [
    { id: "work", name: "Work", source: "iCloud", sourceType: 2, type: 1, writable: true }, { id: "days", name: "Birthdays", source: "Other", sourceType: 5, type: 4 }, { id: "free", name: "Holidays", source: "Subscribed", sourceType: 4, type: 3, subscribed: true, writable: false },
    { id: "list", name: "Errands", source: "iCloud", sourceType: 2, type: 1, writable: true, tasks: true },
  ],
  events: { work: [], days: [], free: [] }, tasks: { list: [] },
};

let dir: string, db: OneDb, calendars: Calendars, now: number, fake: ReturnType<typeof fakeMacProgram>;
const open = (mac: MacProgram = {}, rules = DEFAULT_EXCLUSION_RULES) => new Calendars(db, () => rules, { now: () => new Date(now), zone: ZONE, lookup: async () => [], mac: { program: fake.program, platform: "darwin", ...mac } });
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "solum-mac-calendar-"));
  now = NOW;
  db = new OneDb({ workspaceDir: dir });
  fake = fakeMacProgram(dir, structuredClone(WORLD));
  calendars = open();
});
afterEach(async () => { await calendars.close(); db.close(); rmSync(dir, { recursive: true, force: true }); });

const account = () => calendars.list().find(({ kind }) => kind === "mac")!;
const calendarOf = (name: string) => account().calendars.find((one) => one.name === name)!, listOf = (name: string) => account().taskLists.find((one) => one.name === name)!;
const events = () => db.listRecords({ type: "event" }).map(({ id }) => db.getRecord(id)!).sort((a, b) => (a.startAt! < b.startAt! ? -1 : 1)), tasks = () => db.listRecords({ type: "task" }).map(({ id }) => db.getRecord(id)!).sort((a, b) => (a.title < b.title ? -1 : 1));
const settle = () => calendars.sync(account().id);
async function connect(...names: string[]) {
  await calendars.addMac(signal);
  for (const name of names) {
    if (account().calendars.some((one) => one.name === name)) await calendars.choose(account().id, calendarOf(name).id, true); else await calendars.changeTasks(account().id, listOf(name).id, { chosen: true });
    await settle();
  }
}
const read = () => settle().then(() => account().problem?.error);

describe("what EventKit has, as a file", () => {
  it("keeps whole days on their day in every zone, and with either end that macOS gives them", () => {
    for (const zone of ["Asia/Seoul", "America/Los_Angeles", "Pacific/Kiritimati", "Pacific/Pago_Pago", "America/Sao_Paulo", "UTC"]) {
      const at = (day: number) => { const guess = Date.UTC(2026, 2, day), wall = new Intl.DateTimeFormat("sv-SE", { timeZone: zone, dateStyle: "short", timeStyle: "medium" }).format(guess); return guess - (Date.parse(`${wall.replace(" ", "T")}Z`) - guess); };
      for (const end of [at(12) - 1000, at(12)]) {
        const [one] = parseIcs(macEventText([event("a", "Trip", at(10), { end, allDay: true, zone: null })], zone)).events;
        expect([zone, one!.allDay, one!.start.value, one!.end!.value]).toEqual([zone, true, "2026-03-10", "2026-03-12"]);
      }
      expect(parseIcs(macEventText([event("a", "Day", at(10), { end: at(10), allDay: true, zone: null })], zone)).events[0]!.end!.value).toBe("2026-03-11");
    }
  });

  it("gives each time of a row its own day, wherever it was moved to and whatever its moved one is called", () => {
    const ten = (day: number) => Date.UTC(2026, 2, day, 14), row = (day: number, more: Partial<MacEvent> = {}) => event("row", "Standup", ten(day), { repeats: true, zone: "America/New_York", ...more });
    // The clocks change on 8 March, so the same time on the wall is an hour earlier from then on.
    const text = macEventText([row(9, { start: ten(9) - HOUR, occurrence: ten(9) - HOUR }), row(7), row(8, { start: ten(10), end: ten(10) + HOUR, occurrence: ten(8) - HOUR, repeats: false, detached: true, external: "row/RID=794000000", zone: "Europe/Paris" }), row(11, { status: 3 })], ZONE);
    const { found, unclear } = occurrencesOf(parseIcs(text).events, { from: 0, to: Infinity }, ZONE);
    expect(unclear).toBe(false);
    expect(found.map(({ day, startAt }) => [day, startAt])).toEqual([["2026-03-07", "2026-03-07T14:00:00.000Z"], ["2026-03-08", "2026-03-10T14:00:00.000Z"], ["2026-03-09", "2026-03-09T13:00:00.000Z"]]);
    expect(new Set(parseIcs(text).events.map(({ uid }) => uid))).toEqual(new Set(["row"]));
  });

  it("reads a zone that nobody here knows as a moment, and does not let words of an event become lines of the file", () => {
    const [one, more] = parseIcs(macEventText([event("a\r\nX:1", "Lunch\r\nEND:VEVENT\r\nBEGIN:VEVENT", NOW, { zone: "Mars/Base", notes: "one; two, three\\n\nfour", organizer: { name: "Ann\"\r\nEND:VEVENT", url: "mailto:ann@example.com\r\nEND:VEVENT" }, url: "javascript:alert(1)" })], ZONE)).events;
    expect(more).toBeUndefined();
    expect(one).toMatchObject({ start: { value: "2026-03-01T03:00:00", utc: true }, description: "one; two, three\\n\nfour" });
    expect(one!.url).toBeUndefined();
  });

  it("writes the rule of a task as calendars do", () => {
    expect(macRule({ frequency: 1, interval: 2, weekStart: 1, days: [{ day: 2, week: 0 }, { day: 6, week: 0 }] })).toBe("FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,FR;WKST=SU");
    expect(macRule({ frequency: 2, interval: 1, days: [{ day: 3, week: -1 }], count: 4 })).toBe("FREQ=MONTHLY;BYDAY=-1TU;COUNT=4");
    expect(macRule({ frequency: 3, interval: 1, months: [2], monthDays: [29], positions: [1], until: NOW })).toBe("FREQ=YEARLY;BYMONTH=2;BYMONTHDAY=29;BYSETPOS=1;UNTIL=20260301T030000Z");
    expect(macRule({ frequency: 9, interval: 1 })).toBeUndefined();
  });

  it("knows only what differs on the way back", () => {
    const mine = event("a", "Lunch", undefined, { alarms: [{ offset: -600 }] }), text = macEventText([mine], ZONE), [old] = parseIcs(text).events;
    expect(macEventChange(old!, old!, ZONE)).toEqual({});
    expect(macEventChange(parseIcs(text.replace("T100000", "T120000").replace("T110000", "T130000")).events[0]!, old!, ZONE)).toEqual({ when: { start: Date.UTC(2026, 2, 10, 3), end: Date.UTC(2026, 2, 10, 4), allDay: false, zone: ZONE } });
    const days = parseIcs(text.replace(/DTSTART[^\r]*/, "DTSTART;VALUE=DATE:20260312").replace(/DTEND[^\r]*/, "DTEND;VALUE=DATE:20260314")).events[0]!;
    expect(macEventChange(days, old!, ZONE)).toEqual({ when: { start: midnight(12), end: midnight(14) - 1000, allDay: true, zone: null } });
    const due = task("t", "Milk", { due: { y: 2026, m: 3, d: 10, h: 9, mi: 30, zone: null }, begins: { y: 2026, m: 3, d: 11 } }), before = parseIcs(macTaskText(due)).todos[0]!;
    // A start after the due date is no reason to lose the task.
    expect(before).toMatchObject({ summary: "Milk", due: { value: "2026-03-10T09:30:00", utc: false } });
    expect(before.start).toBeUndefined();
    expect(macTaskChange({ ...before, due: { kind: "date", utc: false, value: "2026-03-12" }, status: "COMPLETED" }, before)).toEqual({ completed: true, due: { y: 2026, m: 3, d: 12 } });
  });
});

describe("the calendars of this Mac", () => {
  it("chooses nothing by itself, says where each is from, and gives the program nothing of what solumd was started with", async () => {
    process.env.SOLUM_SECRET_FOR_TEST = "x";
    const made = await calendars.addMac(signal);
    delete process.env.SOLUM_SECRET_FOR_TEST;
    expect(made).toMatchObject({ kind: "mac", enabled: true, taskLists: [{ name: "Errands", chosen: false, writes: false, readonly: false, mac: { source: "iCloud" } }] });
    expect(made.calendars.map(({ name, chosen, writes, readonly, mac }) => [name, chosen, writes, readonly, mac])).toEqual([
      ["Birthdays", false, false, true, { source: "Other", special: "birthdays" }], ["Holidays", false, false, true, { source: "Subscribed", special: "subscribed" }], ["Work", false, false, false, { source: "iCloud" }]]);
    await settle();
    expect([events(), fake.asked().map(({ what }) => what)]).toEqual([[], ["calendars"]]);
    expect(fake.asked()[0]!.env.filter((name) => name.startsWith("SOLUM"))).toEqual([]);
    // A second time it is the same one.
    await calendars.addMac(signal);
    expect(calendars.list()).toHaveLength(1);
  });

  it("takes in the events of a chosen calendar once, follows what changes, and trashes only what is gone", async () => {
    fake.change(({ events: all }) => {
      all.work = [event("a", "Lunch", undefined, { notes: "Bring cake", location: "Seoul", alarms: [{ offset: -900 }], url: "https://example.com/a" }), event("trip", "Trip", midnight(12), { end: midnight(14) - 1000, allDay: true, zone: null }),
        event("far", "Next year", Date.UTC(2027, 5, 1)), ...[3, 4, 5].map((day) => event("row", "Standup", Date.UTC(2026, 2, day, 0), { repeats: true })), event("row", "Too far", Date.UTC(2027, 2, 6), { repeats: true })];
    });
    await connect("Work");
    expect(events().map(({ title, startAt, endAt, provenance, properties: { calendar, alarms, location, link } }) => [title, startAt, endAt, provenance, calendar, alarms, location, link])).toEqual([
      ...[3, 4, 5].map((day) => ["Standup", `2026-03-0${day}T00:00:00.000Z`, `2026-03-0${day}T01:00:00.000Z`, "web", "Work", undefined, undefined, undefined]),
      ["Lunch", "2026-03-10T01:00:00.000Z", "2026-03-10T02:00:00.000Z", "web", "Work", "15", "Seoul", "https://example.com/a"], ["Trip", "2026-03-12", "2026-03-13", "web", "Work", undefined, undefined, undefined],
      ["Next year", "2027-06-01T00:00:00.000Z", "2027-06-01T01:00:00.000Z", "web", "Work", undefined, undefined, undefined]]);
    const ids = events().map(({ id }) => id);
    // Nothing is new, also when iCloud has touched an event.
    fake.change(({ events: all }) => { all.work![0]!.modified = NOW; });
    await settle();
    expect(events().map(({ id }) => id)).toEqual(ids);
    fake.change(({ events: all }) => { all.work![0]!.title = "Dinner"; all.work!.splice(3, 1); });
    await settle();
    expect([events().map(({ title }) => title), new RecordTrash(db).list().items.map(({ record }) => record.title)]).toEqual([["Standup", "Standup", "Dinner", "Trip", "Next year"], ["Standup"]]);
    // Long over: EventKit does not name it in the window any more, and it is there all the same.
    now = NOW + 200 * DAY;
    expect(await read()).toBeUndefined();
    // The window has come to the one time of the row that was too far away before.
    expect(events().map(({ title }) => title)).toEqual(["Standup", "Standup", "Dinner", "Trip", "Too far", "Next year"]);
    fake.change(({ events: all }) => { all.work = all.work!.filter(({ external }) => external !== "a"); });
    await settle();
    expect(events().map(({ title }) => title)).not.toContain("Dinner");
  });

  it("knows an invitation that the user has declined, and changes nothing where there are guests", async () => {
    const guests = [{ name: "Ann", url: "mailto:ann@example.com", status: 2 }, { name: "Me", url: "mailto:me@example.com", status: 3, me: true }];
    fake.change(({ events: all }) => { all.work = [event("a", "Review", undefined, { organizer: guests[0]!, guests })]; });
    await connect("Work");
    expect(events()[0]!.properties.answer).toBe("declined");
    await calendars.changeEvents(account().id, calendarOf("Work").id, { writes: true });
    db.updateRecord(events()[0]!.id, { title: "Mine" }, "desktop_ui");
    await settle();
    expect([calendarOf("Work").onlyRead, fake.asked().some(({ what }) => what === "save")]).toEqual([1, false]);
  });

  it("writes a moved event there only after a yes for this calendar, and not over something newer", async () => {
    fake.change(({ events: all }) => { all.work = [event("a", "Lunch", undefined, { alarms: [{ offset: -600 }] })]; });
    await connect("Work");
    const { id } = events()[0]!, move = (hour: number) => db.updateRecord(id, { startAt: `2026-03-11T0${hour}:00:00.000Z`, endAt: `2026-03-11T0${hour + 1}:00:00.000Z` }, "desktop_ui");
    move(1);
    await settle();
    expect(fake.get().events.work![0]!.start).toBe(Date.UTC(2026, 2, 10, 1));
    await calendars.changeEvents(account().id, calendarOf("Work").id, { writes: true });
    await settle();
    expect(fake.get().events.work![0]).toMatchObject({ title: "Lunch", start: Date.UTC(2026, 2, 11, 1), end: Date.UTC(2026, 2, 11, 2), zone: ZONE, alarms: [{ offset: -600 }] });
    expect(fake.asked().filter(({ what }) => what === "save").map(({ change }) => Object.keys(change as object))).toEqual([["when"]]);
    // Somebody changes it there in between.
    move(5);
    fake.change((world) => { world.codes = { save: 5 }; });
    await settle();
    fake.change((world) => { delete world.codes; });
    expect(account().problem).toBeUndefined();
    await settle();
    expect(fake.get().events.work![0]!.start).toBe(Date.UTC(2026, 2, 11, 5));
  });

  it("asks before it deletes one there, and makes no new one there", async () => {
    fake.change(({ events: all }) => { all.work = [event("a", "Lunch")]; });
    await connect("Work");
    const work = calendarOf("Work").id;
    await calendars.changeEvents(account().id, work, { writes: true });
    await settle();
    await expect(calendars.changeEvents(account().id, work, { takesNew: true })).rejects.toThrow("makes nothing new there");
    await expect(calendars.changeTasks(account().id, listOf("Errands").id, { takesNew: true })).rejects.toThrow("makes nothing new there");
    const { id } = events()[0]!;
    new RecordTrash(db).put(id, "desktop_ui");
    await settle();
    expect([calendarOf("Work").asks, fake.get().events.work]).toMatchObject([[{ id, title: "Lunch" }], [{ external: "a" }]]);
    await calendars.changeEvents(account().id, work, { event: id, there: "delete" });
    await settle();
    expect(fake.get().events.work).toEqual([]);
  });

  it("does not write to birthdays and subscriptions", async () => {
    fake.change(({ events: all }) => { all.days = [event("b", "Ann’s birthday", midnight(9), { end: midnight(10) - 1000, allDay: true, zone: null, birthday: true, repeats: true })]; });
    await connect("Birthdays", "Holidays");
    expect(events().map(({ title, startAt }) => [title, startAt])).toEqual([["Ann’s birthday", "2026-03-09"]]);
    for (const name of ["Birthdays", "Holidays"]) await expect(calendars.changeEvents(account().id, calendarOf(name).id, { writes: true })).rejects.toThrow("cannot write to this calendar");
  });

  it("empties nothing when the calendar, the permission or the answer is missing", async () => {
    fake.change(({ events: all }) => { all.work = [event("a", "Lunch"), event("b", "Dinner")]; });
    await connect("Work");
    const good = fake.get(), wrong: [Partial<FakeMacWorld>, string][] = [
      [{ calendars: [] }, "does not have this calendar"], [{ codes: { "*": 1 } }, "macOS does not let Solum read this"], [{ codes: { "*": 2 } }, "has not asked for this yet"], [{ codes: { "*": 3 } }, "macOS does not let Solum read this"],
      [{ says: { "*": "not json" } }, "could not ask"], [{ says: { "*": "" } }, "could not ask"], [{ says: { "*": '{"answer":[]}' } }, "damaged"], [{ says: { events: '{"answer":{}}' } }, "damaged"], [{ says: { events: '{"answer":{"zone":"Asia/Seoul","events":[{"title":"no id"}]}}' } }, "damaged"],
      [{ events: { work: [] }, says: { there: '{"answer":{"there":"a"}}' } }, "damaged"],
    ];
    for (const [change, message] of wrong) {
      fake.set({ ...good, ...change });
      expect(await read()).toContain(message);
      expect(events()).toHaveLength(2);
    }
    // One event whose time cannot be read stays as it was, and the other one is followed.
    fake.set({ ...good, says: { events: JSON.stringify({ answer: { zone: ZONE, events: [{ ...event("a", "Lunch"), start: null }, event("b", "Supper")] } }) } });
    expect(await read()).toBeUndefined();
    expect([events().map(({ title }) => title).sort(), calendarOf("Work").unread]).toEqual([["Lunch", "Supper"], 1]);
    fake.set(good);
    await settle();
    expect([account().problem, calendarOf("Work").unread, events().map(({ title }) => title).sort()]).toEqual([undefined, 0, ["Dinner", "Lunch"]]);
  });

  it("ends a program that does not answer or says too much, and one that the user stops", async () => {
    await connect("Work");
    const good = fake.get();
    await calendars.close();
    calendars = open({ timeoutMs: 1500, maxBytes: 50_000 });
    fake.set({ ...good, hangs: true });
    expect(await read()).toBe("Calendar and Reminders on this Mac did not answer in time.");
    fake.set({ ...good, floods: 60_000 });
    expect(await read()).toBe("This calendar has more events than Solum can take in.");
    await calendars.close();
    calendars = open();
    fake.set({ ...good, hangs: true });
    const running = settle(), begun = Date.now();
    await new Promise((resolve) => setTimeout(resolve, 300));
    await calendars.setEnabled(account().id, false);
    await running;
    expect(Date.now() - begun).toBeLessThan(10_000);
  });

  it("is only there in the app on a Mac, and takes in nothing by itself while Solum is incognito", async () => {
    for (const mac of [{ platform: "linux" as const }, { platform: "win32" as const }, { program: undefined }]) {
      const other = open(mac);
      expect(other.macSupported).toBe(false);
      await expect(other.addMac(signal)).rejects.toThrow("Only the Solum app on a Mac");
      await other.close();
    }
    expect([calendars.macSupported, calendars.list(), fake.asked()]).toEqual([true, [], []]);
    fake.change(({ events: all }) => { all.work = [event("a", "Lunch")]; });
    await calendars.addMac(signal);
    beginIncognito(db, true);
    now += HOUR;
    const before = fake.asked().length;
    await calendars.runDue();
    expect(fake.asked()).toHaveLength(before);
    endIncognito(db);
  });

  it("follows a calendar to which macOS has given another id, and doubles nothing", async () => {
    fake.change(({ events: all, tasks: lists }) => { all.work = [event("a", "Lunch")]; lists.list = [task("t", "Milk")]; });
    await connect("Work", "Errands");
    const [record] = events();
    fake.change((world) => { world.calendars[0]!.id = "work-2"; world.calendars[3]!.id = "list-2"; world.events["work-2"] = world.events.work!; world.tasks["list-2"] = world.tasks.list!; });
    expect(await read()).toContain("Look for new calendars");
    await calendars.look(account().id, signal);
    expect(await read()).toBeUndefined();
    expect([account().calendars.filter(({ name }) => name === "Work").length, account().taskLists.length, events().map(({ id }) => id), tasks().length]).toEqual([1, 1, [record!.id], 1]);
  });

  /** Another Apple ID on this Mac, or another Mac: macOS calls the calendar and the list the same, and nothing in them is mine. */
  const somebodyElse = (world: FakeMacWorld, theirs: MacEvent[] = [event("x", "Their dinner"), event("y", "Their trip")]) => {
    Object.assign(world.calendars[0]!, { id: "their-work" }); Object.assign(world.calendars[3]!, { id: "their-list" });
    world.events = { "their-work": theirs, days: [], free: [] }; world.tasks = { "their-list": [task("z", "Their milk")] };
  };
  const mine = () => { fake.change(({ events: all, tasks: lists }) => { all.work = [event("a", "Lunch"), event("b", "Dinner")]; lists.list = [task("t", "Milk")]; }); };
  /** What is mine stays as it is, and theirs is new: not read, not written to. */
  const untouched = () => {
    const [mineOf, theirs] = [true, false].map((chosen) => [account().calendars, account().taskLists].map((all) => (all as { name: string; chosen: boolean; writes: boolean }[]).filter((one) => ["Work", "Errands"].includes(one.name) && one.chosen === chosen).map(({ writes }) => writes)));
    expect([mineOf!.map(({ length }) => length), theirs]).toEqual([[1, 1], [[false], [false]]]);
    expect([events().map(({ title }) => title).sort(), tasks().map(({ title }) => title), new RecordTrash(db).list().items]).toEqual([["Dinner", "Lunch"], ["Milk"], []]);
    expect(fake.asked().some(({ what, calendar }) => ["events", "tasks", "items", "save", "delete"].includes(what) && String(calendar).startsWith("their-"))).toBe(false);
  };

  it("does not take the calendar of another Apple ID for the one that was chosen, and writes nothing into it", async () => {
    mine();
    await connect("Work", "Errands");
    await calendars.changeEvents(account().id, calendarOf("Work").id, { writes: true });
    await calendars.changeTasks(account().id, listOf("Errands").id, { writes: true });
    await settle();
    fake.change((world) => { somebodyElse(world); });
    for (const again of [() => calendars.look(account().id, signal), () => calendars.addMac(signal), () => calendars.look(account().id, signal)]) {
      await again();
      expect(await read()).toContain("does not have this calendar or list any more");
      untouched();
    }
    db.updateRecord(events()[0]!.id, { title: "Moved" }, "desktop_ui");
    db.updateRecord(tasks()[0]!.id, { status: "done" }, "desktop_ui");
    await settle();
    expect([fake.get().events["their-work"]!.map(({ title }) => title), fake.get().tasks["their-list"]!.map(({ completed }) => completed), fake.asked().some(({ what }) => what === "save")]).toEqual([["Their dinner", "Their trip"], [undefined], false]);
  });

  it("does not take an invitation that both people have for a sign of the same calendar, and knows none by an empty one", async () => {
    const guests = [{ name: "Ann", url: "mailto:ann@example.com", status: 2 }], both = event("both", "Party", undefined, { organizer: guests[0]!, guests });
    fake.change(({ events: all }) => { all.work = [both, event("a", "Lunch")]; });
    await connect("Work", "Errands");
    fake.change((world) => { somebodyElse(world, [both, event("x", "Their dinner")]); });
    await calendars.look(account().id, signal);
    await settle();
    expect([account().calendars.filter(({ name }) => name === "Work").map(({ chosen }) => chosen).sort(), account().taskLists.map(({ chosen }) => chosen).sort(), events().map(({ title }) => title).sort()]).toEqual([[false, true], [false, true], ["Lunch", "Party"]]);
  });

  it("does not take the calendar of whoever uses the other Mac after a restore there, and finds its own again on a new Mac", async () => {
    const own = mkdtempSync(join(tmpdir(), "solum-mac-restore-")), folder = join(own, "backups"), machine = join(own, "mac");
    mkdirSync(machine);
    await calendars.close();
    fake = fakeMacProgram(machine, structuredClone(WORLD));
    calendars = open();
    mine();
    await connect("Work", "Errands");
    const ids = [...events(), ...tasks()].map(({ id }) => id), { name } = await createBackup(db, folder), before = fake.get();
    const restore = async () => {
      await prepareRestore(db, folder, name);
      await calendars.close();
      db.close();
      expect(await applyRestore(dir)).toMatchObject({ done: true });
      db = new OneDb({ workspaceDir: dir });
      calendars = open();
    };
    await restore();
    expect(account()).toMatchObject({ enabled: false });
    fake.change((world) => { somebodyElse(world); });
    await calendars.addMac(signal);
    await settle();
    untouched();
    // My own Mac, where macOS has given everything new ids.
    await restore();
    fake.set({ ...before, calendars: before.calendars.map((one) => ({ ...one, id: `new-${one.id}` })), events: { "new-work": before.events.work! }, tasks: { "new-list": before.tasks.list! } });
    await calendars.addMac(signal);
    expect(await read()).toBeUndefined();
    expect([account().calendars.filter(({ name: called }) => called === "Work"), account().taskLists]).toMatchObject([[{ chosen: true, writes: false }], [{ chosen: true, writes: false }]]);
    expect([...events(), ...tasks()].map(({ id }) => id)).toEqual(ids);
    rmSync(own, { recursive: true, force: true });
  });

  it("follows a calendar also when macOS had not read its events yet at the first look, and of two with one name the right one", async () => {
    mine();
    await connect("Work", "Errands");
    const world = fake.get(), ids = events().map(({ id }) => id), moved = { ...world, calendars: [...world.calendars.map((one) => (one.id === "work" ? { ...one, id: "work-2" } : one)), { ...world.calendars[0]!, id: "work-3" }] };
    fake.set({ ...moved, events: { "work-2": [], "work-3": [event("x", "Other")] } });
    await calendars.look(account().id, signal);
    expect(account().calendars.filter(({ name, chosen }) => name === "Work" && !chosen)).toHaveLength(2);
    fake.set({ ...moved, events: { "work-2": world.events.work!, "work-3": [event("x", "Other")] } });
    await calendars.look(account().id, signal);
    expect(await read()).toBeUndefined();
    expect([account().calendars.filter(({ name }) => name === "Work").map(({ chosen }) => chosen).sort(), events().map(({ id }) => id)]).toEqual([[false, true], ids]);
  });

  it("asks before it takes everything away when a calendar that is only read is empty all at once", async () => {
    const all = [event("a", "Lunch"), event("b", "Dinner"), event("c", "Trip")];
    fake.change((world) => { world.events.work = all; });
    await connect("Work");
    fake.change((world) => { world.events.work = []; });
    await settle();
    expect([calendarOf("Work"), events().length, new RecordTrash(db).list().items]).toMatchObject([{ missing: 3, writes: false }, 3, []]);
    fake.change((world) => { world.events.work = all; });
    await settle();
    expect([calendarOf("Work").missing, events().length]).toEqual([0, 3]);
    // This time they are really gone, and the user says so.
    fake.change((world) => { world.events.work = []; });
    await settle();
    await calendars.changeEvents(account().id, calendarOf("Work").id, { missing: "trash" });
    await settle();
    expect([calendarOf("Work").missing, events().length, new RecordTrash(db).list().items.length]).toEqual([0, 0, 3]);
  });

  it("says when a calendar comes in twice, first by its name and then by its events", async () => {
    const server = new FakeServer(), start = "DTSTART:20260310T010000Z\r\nDTEND:20260310T020000Z";
    await new Promise<void>((resolve) => { server.server.listen(0, "127.0.0.1", resolve); });
    try {
      server.put("a", `BEGIN:VCALENDAR\r\nVERSION:2.0\r\nBEGIN:VEVENT\r\nUID:a\r\nSUMMARY:Lunch\r\n${start}\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n`);
      fake.change((world) => { world.calendars[0]!.source = "Office"; world.events.work = [event("a", "Lunch")]; });
      await calendars.addMac(signal);
      expect(calendarOf("Work").mac?.twice).toBeUndefined();
      const other = await calendars.add({ kind: "caldav", address: server.url, username: "ann", password: PASSWORD }, signal), theirs = other.calendars.find(({ name }) => name === "Work")!;
      await calendars.choose(other.id, theirs.id, true);
      await calendars.sync(other.id);
      expect(calendarOf("Work").mac?.twice).toEqual({ account: other.name, name: "Work", sure: false });
      expect(calendarOf("Birthdays").mac?.twice).toBeUndefined();
      await calendars.choose(account().id, calendarOf("Work").id, true);
      await settle();
      expect(calendarOf("Work").mac?.twice).toEqual({ account: other.name, name: "Work", sure: true });
      await calendars.remove(other.id, false);
      expect([calendarOf("Work").mac?.twice, events().length]).toEqual([undefined, 1]);
    } finally { server.server.closeAllConnections(); await new Promise((resolve) => { server.server.close(resolve); }); }
  });

  it("leaves with what came from it, and forgets the choice", async () => {
    fake.change(({ events: all }) => { all.work = [event("a", "Lunch")]; });
    await connect("Work");
    expect(await calendars.remove(account().id, true)).toBe(true);
    expect([calendars.list(), events().length]).toEqual([[], 1]);
    // Connected again, the same event is the same record.
    await connect("Work");
    expect(events()).toHaveLength(1);
    await calendars.remove(account().id, false);
    expect([events(), fake.get().events.work!.length]).toEqual([[], 1]);
  });
});

describe("the reminder lists of this Mac", () => {
  const LIST = [
    task("milk", "Milk", { notes: "Two", priority: 1, due: { y: 2026, m: 3, d: 12 } }), task("call", "Call", { due: { y: 2026, m: 3, d: 10, h: 9, mi: 30, s: 0, zone: ZONE }, alarms: [{ at: Date.UTC(2026, 2, 10, 0, 30) }] }),
    task("plants", "Water plants", { due: { y: 2026, m: 3, d: 8 }, rules: [{ frequency: 1, interval: 1 }] }), task("done", "Old and done", { completed: true, done: NOW - 200 * DAY, modified: NOW - 200 * DAY }), task("paid", "Paid", { completed: true, done: NOW - DAY }),
  ];
  it("takes in title, notes, date, priority, repeat and what was done lately", async () => {
    fake.change((world) => { world.tasks.list = LIST; });
    await connect("Errands");
    expect(tasks().map(({ title, body, dueAt, priority, status, repeat, properties: { calendar, alarms } }) => [title, body, dueAt, priority, status, repeat?.rule, calendar, alarms])).toEqual([
      ["Call", "", "2026-03-10T00:30:00.000Z", "medium", "todo", undefined, "Errands", "0"], ["Milk", "Two", "2026-03-12", "high", "todo", undefined, "Errands", undefined], ["Paid", "", undefined, "medium", "done", undefined, "Errands", undefined],
      ["Water plants", "", "2026-03-08", "medium", "todo", "FREQ=WEEKLY", "Errands", undefined]]);
    fake.change((world) => { world.tasks.list!.find(({ external }) => external === "milk")!.completed = true; world.tasks.list!.splice(1, 1); });
    await settle();
    expect(tasks().map(({ title, status }) => [title, status])).toEqual([["Milk", "done"], ["Paid", "done"], ["Water plants", "todo"]]);
  });

  it("finishes and moves a task there only after a yes for this list, and its alarm goes along", async () => {
    // The clock of the records is the real one, and what was changed later counts.
    now = Date.now();
    fake.change((world) => { world.tasks.list = structuredClone(LIST); });
    await connect("Errands");
    const by = (title: string) => tasks().find((one) => one.title === title)!;
    db.updateRecord(by("Milk").id, { status: "done" }, "desktop_ui");
    db.updateRecord(by("Call").id, { dueAt: "2026-03-11T00:30:00.000Z" }, "desktop_ui");
    db.updateRecord(by("Water plants").id, { title: "Water all plants" }, "desktop_ui");
    await settle();
    expect(fake.asked().some(({ what }) => what === "save")).toBe(false);
    await calendars.changeTasks(account().id, listOf("Errands").id, { writes: true });
    await settle();
    const there = (uid: string) => fake.get().tasks.list!.find(({ external }) => external === uid)!;
    expect(there("milk")).toMatchObject({ completed: true, notes: "Two", priority: 1, due: { y: 2026, m: 3, d: 12 } });
    expect(there("call")).toMatchObject({ due: { y: 2026, m: 3, d: 11, h: 9, mi: 30, zone: ZONE }, alarms: [{ at: Date.UTC(2026, 2, 11, 0, 30) }] });
    // One that repeats is only read.
    expect(there("plants").title).toBe("Water plants");
    const saved = fake.asked().filter(({ what }) => what === "save").length;
    await settle();
    expect([account().problem, fake.asked().filter(({ what }) => what === "save").length]).toEqual([undefined, saved]);
  });

  it("empties nothing when a list cannot be read", async () => {
    fake.change((world) => { world.tasks.list = LIST; });
    await connect("Errands");
    const all = tasks().length, good = fake.get();
    for (const change of [{ codes: { tasks: 1 } }, { says: { tasks: '{"answer":{"tasks":null}}' } }, { says: { tasks: '{"answer":{"tasks":[null]}}' } }, { calendars: [] }]) {
      fake.set({ ...good, ...change });
      expect(await read()).toBeTruthy();
      expect(tasks()).toHaveLength(all);
    }
  });
});
