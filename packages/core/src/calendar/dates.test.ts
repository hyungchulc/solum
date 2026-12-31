import { describe, expect, it } from "vitest";
import { ringsOf, setAlarms } from "./alarms.js";
import { eventText, whenOf } from "./events.js";
import { parseIcs } from "./ics.js";
import { momentOf, occurrencesOf, wallAt } from "./recurrence.js";
import { dueOfAt, nextOf } from "./repeat.js";
import type { CalendarServer } from "./provider.js";
import { changeFile, openFile } from "./rows.js";
import { CalDavTasks } from "./tasks.js";

// Dates worked out a second time in another way: day by day with nothing but the calendar, and moment by moment with the clock of the system. Whatever Solum's own code
// comes to has to be the same, for many made-up rows. The numbers are always the same ones, so a failure can be looked at again.

const DAY = 86_400_000, HOUR = 3_600_000, MINUTE = 60_000, WEEK = ["SU", "MO", "TU", "WE", "TH", "FR", "SA"];
/** Some with a change of half an hour, one at midnight, one that left out a whole day, and some without any. */
const ZONES = ["Europe/Berlin", "America/New_York", "Asia/Seoul", "Australia/Lord_Howe", "America/Sao_Paulo", "Asia/Beirut", "Pacific/Apia", "Africa/Casablanca", "Asia/Kathmandu", "America/St_Johns", "UTC"];

function random(seed: number) {
  const next = () => { seed = (seed + 0x6d2b79f5) | 0; let value = Math.imul(seed ^ (seed >>> 15), 1 | seed); value = (value + Math.imul(value ^ (value >>> 7), 61 | value)) ^ value; return ((value ^ (value >>> 14)) >>> 0) / 4_294_967_296; };
  const upTo = (most: number) => Math.floor(next() * most), one = <T>(list: readonly T[]) => list[upTo(list.length)]!;
  return { upTo, one, chance: (share: number) => next() < share, some: <T>(list: readonly T[], most: number) => [...new Set(Array.from({ length: 1 + upTo(most) }, () => one(list)))] };
}

const clocks = new Map<string, Intl.DateTimeFormat>();
/** What a clock on the wall shows, as text. */
function shows(at: number, zone: string): string {
  let clock = clocks.get(zone);
  if (!clock) clocks.set(zone, clock = new Intl.DateTimeFormat("sv-SE", { timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" }));
  return clock.format(at).replace(" ", "T");
}
const text = (wall: number) => new Date(wall).toISOString().slice(0, 19);
/** The first moment at which the clock shows this. When it never does, it is as long after the last moment before the gap as the clock was meant to go on. */
function momentBy(wall: number, zone: string): number {
  const wanted = text(wall);
  for (let at = wall - 15 * HOUR; at <= wall + 13 * HOUR; at += 15 * MINUTE) if (shows(at, zone) === wanted) return at;
  let last = wall - 15 * HOUR;
  for (let at = last; at <= wall + 13 * HOUR; at += MINUTE) if (shows(at, zone) < wanted) last = at; else break;
  return last + (wall - Date.parse(`${shows(last, zone)}Z`));
}

interface Rule { freq: "DAILY" | "WEEKLY" | "MONTHLY" | "YEARLY"; every: number; days: { nth: number; day: number }[]; monthDays: number[]; months: number[]; places: number[]; weekStart: number; count?: number; until?: string }
const written = ({ freq, every, days, monthDays, months, places, weekStart, count, until }: Rule) => [`FREQ=${freq}`, ...(every > 1 ? [`INTERVAL=${every}`] : []), ...(days.length ? [`BYDAY=${days.map(({ nth, day }) => `${nth || ""}${WEEK[day]}`).join()}`] : []), ...(monthDays.length ? [`BYMONTHDAY=${monthDays.join()}`] : []),
  ...(months.length ? [`BYMONTH=${months.join()}`] : []), ...(places.length ? [`BYSETPOS=${places.join()}`] : []), ...(weekStart !== 1 ? [`WKST=${WEEK[weekStart]}`] : []), ...(count ? [`COUNT=${count}`] : []), ...(until ? [`UNTIL=${until}`] : [])].join(";");

const partsOf = (day: number) => { const date = new Date(day); return { year: date.getUTCFullYear(), month: date.getUTCMonth(), date: date.getUTCDate(), weekday: date.getUTCDay(), last: new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 0)).getUTCDate() }; };
/** Looks at each day from the first one on, and asks the rule about it, as RFC 5545 says it. */
function daysBy(rule: Rule, first: number, last: number): number[] {
  const start = partsOf(first), { freq, every, days, monthDays, months, places, weekStart } = rule, found: number[] = [first], whole = freq === "YEARLY" ? Date.UTC(start.year, 0, 1) : freq === "MONTHLY" ? Date.UTC(start.year, start.month, 1) : freq === "WEEKLY" ? first - ((start.weekday - weekStart + 7) % 7) * DAY : first;
  const period = (day: number) => { const { year, month } = partsOf(day); return freq === "YEARLY" ? year - start.year : freq === "MONTHLY" ? (year - start.year) * 12 + month - start.month : Math.floor((day - whole) / DAY / (freq === "WEEKLY" ? 7 : 1)); };
  /** "The second Tuesday" counts in the month, or in the year where no month is named. */
  const nthOf = (day: number, back: boolean) => { const { year, month, date, last } = partsOf(day), inYear = freq === "YEARLY" && !months.length, at = inYear ? (day - Date.UTC(year, 0, 1)) / DAY : date - 1, length = inYear ? (Date.UTC(year + 1, 0, 1) - Date.UTC(year, 0, 1)) / DAY : last; return back ? -Math.ceil((length - at) / 7) : Math.floor(at / 7) + 1; };
  const named = (day: number) => {
    const { month, date, weekday, last } = partsOf(day);
    if (months.length ? !months.includes(month + 1) : freq === "YEARLY" && !days.length && !monthDays.length && month !== start.month) return false;
    if (monthDays.length && !monthDays.some((one) => (one > 0 ? one : last + 1 + one) === date)) return false;
    if (days.length) return days.some(({ nth, day: one }) => one === weekday && (!nth || nthOf(day, nth < 0) === nth));
    return monthDays.length || freq === "DAILY" ? true : freq === "WEEKLY" ? weekday === start.weekday : date === start.date;
  };
  let inPeriod: number[] = [], now = 0;
  const close = () => { const many = inPeriod.length; found.push(...inPeriod.filter((day, index) => day > first && (!places.length || places.includes(index + 1) || places.includes(index - many)))); inPeriod = []; };
  for (let day = whole; day <= last; day += DAY) {
    const at = period(day);
    if (at !== now) { close(); now = at; }
    if (at % every === 0 && named(day)) inPeriod.push(day);
  }
  // The last period can go on after that, and then nobody knows yet which one is the last of it.
  if (!places.length) close();
  return found;
}

const basic = (wall: number) => text(wall).replace(/[-:]/g, "");
/** A row that somebody could have made, with its end where it has one. */
function made(seed: number) {
  const { upTo, one, some, chance } = random(seed), zone = one(ZONES), allDay = chance(0.25), freq = one(["DAILY", "WEEKLY", "MONTHLY", "YEARLY"] as const), every = one([1, 1, 1, 2, 3, 5]);
  // Often at an edge: 28 to 31, New Year, 29 February, and the hours in which clocks change.
  const month = chance(0.3) ? one([0, 1, 2, 11]) : upTo(12), first = Date.UTC(one([2023, 2024, 2025, 2026, 2027]), month, Math.min(chance(0.4) ? one([1, 28, 29, 30, 31]) : 1 + upTo(28), month === 1 ? 29 : 30 + Number([0, 2, 4, 6, 7, 9, 11].includes(month)))), clock = allDay ? 0 : one([0, 30, 60, 90, 120, 150, 180, 540, 1110, 1425]) * MINUTE;
  const nth = freq === "MONTHLY" || (freq === "YEARLY" && chance(0.5)), monthDays = (freq === "MONTHLY" || freq === "YEARLY") && chance(0.4) ? some([1, 13, 28, 29, 30, 31, -1, -2], 3) : [];
  const rule: Rule = {
    freq, every, monthDays, months: freq === "YEARLY" && chance(0.5) ? some([1, 2, 3, 10, 12], 2) : freq !== "YEARLY" && chance(0.1) ? some([1, 2, 6, 11], 3) : [], days: chance(freq === "WEEKLY" ? 0.7 : 0.35) ? some([0, 1, 2, 3, 4, 5, 6], 3).map((day) => ({ day, nth: nth && !monthDays.length && chance(0.6) ? one([1, 2, 3, 4, 5, -1, -2]) : 0 })) : [], places: [], weekStart: chance(0.2) ? one([0, 6]) : 1,
  };
  if ((rule.days.length || rule.monthDays.length) && freq !== "DAILY" && chance(0.2)) rule.places = some([1, 2, -1, -2], 2);
  return { zone, allDay, wall: first + clock, first, clock, rule, length: allDay ? (1 + upTo(3)) * DAY : one([0, 15, 60, 1500]) * MINUTE, random: { upTo, one, some, chance } };
}
type Made = ReturnType<typeof made>;
const at = ({ zone, allDay }: Pick<Made, "zone" | "allDay">, name: string, wall: number) => (allDay ? `${name};VALUE=DATE:${basic(wall).slice(0, 8)}` : zone === "UTC" ? `${name}:${basic(wall)}Z` : `${name};TZID=${zone}:${basic(wall)}`);
const fileOf = (row: Made, ...more: string[]) => ["BEGIN:VCALENDAR", "VERSION:2.0", "BEGIN:VEVENT", "UID:a", "SUMMARY:x", at(row, "DTSTART", row.wall), ...(row.length ? [row.allDay ? at(row, "DTEND", row.wall + row.length) : `DURATION:PT${row.length / MINUTE}M`] : []), `RRULE:${written(row.rule)}`, ...more, "END:VEVENT", "END:VCALENDAR", ""].join("\r\n");
/** The walls of a row up to `last`, with its end as COUNT or UNTIL. */
function wallsBy(row: Made, last: number): number[] {
  const { rule, first, clock, zone, allDay } = row, all = daysBy(rule, first, last).map((day) => day + clock), { until } = rule;
  if (rule.count) return all.slice(0, rule.count);
  if (!until) return all;
  // An end in UTC is a moment, and an end that is a day is all of it.
  return until.length === 8 ? all.filter((wall) => basic(wall).slice(0, 8) <= until) : all.filter((wall) => (allDay ? basic(wall) <= until : momentBy(wall, zone) <= Date.parse(`${until.slice(0, 4)}-${until.slice(4, 6)}-${until.slice(6, 11)}:${until.slice(11, 13)}:${until.slice(13, 15)}Z`)));
}
const HERE = "Asia/Seoul", NOW = Date.UTC(2026, 0, 2);
/** Gives a row an end in one of the ways in which it can be written, at one of its own dates or right beside it. */
function ended(row: Made): Made {
  const { one, upTo, chance } = row.random, how = one(["none", "count", "day", "moment", "moment"] as const), all = wallsBy(row, Date.UTC(2029, 0, 1)), wall = all[Math.min(upTo(12), all.length - 1)]!;
  if (how === "count") row.rule.count = 1 + upTo(12);
  if (how === "day") row.rule.until = basic(wall).slice(0, 8);
  if (how === "moment" && !row.allDay) row.rule.until = `${basic(momentBy(wall, row.zone) + (chance(0.3) ? -1000 : 0))}Z`;
  return row;
}

describe("dates that were worked out in another way", () => {
  it.each(ZONES)("finds the moment of a time on the wall in %s, also in an hour that is missing or comes twice", (zone) => {
    const { upTo } = random(7), changes: number[] = [];
    for (let day = Date.UTC(2011, 11, 1), before = wallAt(day, zone) - day; day < Date.UTC(2028, 0, 1); day += DAY) { const now = wallAt(day, zone) - day; if (now !== before) changes.push(day); before = now; }
    const walls = [...changes.slice(0, 12), ...changes.slice(-6)].flatMap((day) => Array.from({ length: 6 }, () => day - 2 * DAY + upTo(4 * 24 * 4) * 15 * MINUTE)).concat(Array.from({ length: 30 }, () => Date.UTC(2020 + upTo(8), upTo(12), 1 + upTo(28), upTo(24), upTo(4) * 15)));
    for (const day of changes.slice(0, 4)) for (let quarter = 0; quarter < 48 * 4; quarter += 2) walls.push(day - DAY + quarter * 15 * MINUTE);
    for (const wall of walls) expect([text(wall), new Date(momentOf(wall, zone)).toISOString()]).toEqual([text(wall), new Date(momentBy(wall, zone)).toISOString()]);
  });

  it("finds exactly the dates of 600 made-up rows", () => {
    for (let seed = 1; seed <= 600; seed++) {
      const row = ended(made(seed)), from = Date.UTC(2025, seed % 12, 1), to = from + 400 * DAY, { found, unclear } = occurrencesOf(parseIcs(fileOf(row)).events, { from, to }, HERE);
      const wanted = wallsBy(row, to + 400 * DAY).filter((wall) => { const begins = row.allDay ? wall : momentBy(wall, row.zone); return begins + row.length >= from && begins < to; }).slice(0, 400).map((wall) => (row.allDay ? text(wall).slice(0, 10) : new Date(momentBy(wall, row.zone)).toISOString()));
      expect([seed, fileOf(row), unclear, found.map(({ startAt }) => startAt)]).toEqual([seed, fileOf(row), false, wanted]);
    }
  }, 120_000);

  it("changes and ends made-up rows for one time, those that follow or all, and every other date stays", () => {
    const came = { edit: { one: 0, following: 0, all: 0 }, delete: { one: 0, following: 0, all: 0 } }, open = (file: string) => openFile(parseIcs(file), file)!;
    /** Start and end of each of them, for years, so that a rule that was moved wrongly shows also where nobody has looked. */
    const spans = (file: string | undefined, to: number) => (file ? occurrencesOf(parseIcs(file).events, { from: 0, to }, HERE).found.map(({ startAt, endAt = startAt }) => `${startAt} ${endAt}`) : []);
    for (let seed = 1; seed <= 400; seed++) {
      const row = ended(made(seed)), { one, upTo, chance } = row.random, file = fileOf(row), to = row.wall + 1200 * DAY, walls = wallsBy(row, to + 400 * DAY).slice(0, 390), zoned = (wall: number) => (row.allDay ? wall : momentBy(wall, row.zone));
      const picked = Math.min(upTo(9), walls.length - 1), wall = walls[picked]!;
      if (wall === undefined) continue;
      const op = chance(0.7) ? "edit" as const : "delete" as const, scope = one(["one", "following", "all"] as const), length = chance(0.5) ? row.length : row.allDay ? DAY * (1 + upTo(4)) : one([0, 30, 90]) * MINUTE, delta = one([0, 0, 1, -1, 7, 30]) * DAY + (row.allDay ? 0 : one([0, 0, 30, -60, 180, 600]) * MINUTE);
      const span = (begin: number, long: number, from = zoned(begin)) => (row.allDay ? `${text(begin).slice(0, 10)} ${text(begin + long - DAY).slice(0, 10)}` : `${new Date(from).toISOString()} ${new Date(from + long).toISOString()}`), [start, end] = span(wall + delta, length).split(" ");
      const result = changeFile(open(file), { op, scope, day: text(wall).slice(0, 10), patch: op === "edit" ? { when: start === end ? start! : `${start}/${end}` } : {} }, NOW, HERE, "b");
      if (typeof result === "string") { if (result !== "same") expect([seed, result]).toEqual([seed, "cannot"]); continue; }
      came[op][scope]++;
      const mine = (index: number) => (scope === "one" ? index === picked : scope === "all" || index >= picked), wanted = walls.flatMap((each, index) => (!mine(index) ? [span(each, row.length)] : op === "delete" ? [] : [span(each + delta, length)]));
      const last = new Date(Math.min(to, walls.length < 390 ? to : walls.at(-1)! - 40 * DAY)).toISOString(), near = (all: string[]) => all.filter((each) => each < last).sort();
      expect([seed, op, scope, near([...spans(result.text, to + 40 * DAY), ...spans(result.made?.text, to + 40 * DAY)])]).toEqual([seed, op, scope, near(wanted)]);
    }
    for (const count of [...Object.values(came.edit), ...Object.values(came.delete)]) expect(count).toBeGreaterThan(15);
  }, 120_000);

  it("writes a time so that it is read back as the same one, whatever zone or form the event has there", () => {
    for (let seed = 1; seed <= 600; seed++) {
      const row = made(seed), { one, upTo, chance } = row.random, whole = chance(0.3), edge = one([Date.UTC(2026, 2, 29), Date.UTC(2026, 9, 25), Date.UTC(2026, 10, 1), Date.UTC(2027, 0, 1), Date.UTC(2028, 1, 29), Date.UTC(2026, 3, 5)]) + upTo(96) * 30 * MINUTE - DAY, long = one([0, 1, 2, 47]) * (whole ? DAY : 30 * MINUTE);
      const [startAt, endAt] = [edge, edge + long].map((value) => (whole ? text(value).slice(0, 10) : new Date(value).toISOString())), before = { title: "x", when: "2026-01-01" }, file = fileOf(row).replace(/RRULE.*\r\n/, "").replace("DTSTART:", chance(0.3) ? "DTSTART;TZID=Europe/Berlin:" : "DTSTART:").replace(/(DTSTART;TZID=[^:]*:\d{8}T\d{6})Z/, "$1"), [event] = parseIcs(file).events;
      const next = eventText({ title: "x", when: whenOf(startAt, endAt)! }, { text: file, event: event!, before }, NOW, HERE), [again] = occurrencesOf(parseIcs(next).events, { from: -Infinity, to: Infinity }, HERE).found;
      expect([seed, whenOf(again!.startAt, again!.endAt)]).toEqual([seed, whenOf(startAt, endAt)]);
      // An alarm that is set there comes back as the same one, also on a day on which the clocks change.
      const minutes = [...new Set([one([0, 10, 60]), one([1440, 900, -540])])].sort((a, b) => a - b), rung = occurrencesOf(parseIcs(setAlarms(next, "VEVENT", minutes, HERE)).events, { from: -Infinity, to: Infinity }, HERE).found[0]!;
      expect([seed, ringsOf(rung, HERE)]).toEqual([seed, minutes.join(", ")]);
    }
  });

  it("moves the date of a task in a list, whatever zone or form it has there, and an alarm goes along", async () => {
    for (let seed = 1; seed <= 400; seed++) {
      const { one, upTo, chance } = random(seed), zone = one(ZONES), whole = chance(0.3), wall = one([Date.UTC(2026, 2, 28), Date.UTC(2026, 9, 24), Date.UTC(2026, 11, 31), Date.UTC(2028, 1, 28)]) + upTo(96) * 30 * MINUTE;
      const row = { zone, allDay: whole }, utc = chance(0.2), line = (name: string, value: number) => (utc && !whole ? `${name}:${basic(value)}Z` : at(row, name, value)), start = one([undefined, 0, 2 * HOUR, 30 * HOUR]);
      let file = ["BEGIN:VCALENDAR", "VERSION:2.0", "BEGIN:VTODO", "UID:a", "SUMMARY:x", ...(start === undefined ? [] : [line("DTSTART", wall - start)]), line("DUE", wall), "END:VTODO", "END:VCALENDAR", ""].join("\r\n");
      const server = { tasks: async () => [{ href: "/a", etag: "1", text: file }], write: async (_: string, __: string, next: string) => { file = next; return "2"; } } as unknown as CalendarServer, tasks = () => new CalDavTasks(server, HERE, () => new Date(NOW)), { signal } = new AbortController(), first = tasks(), [had] = await first.listItems("/", signal);
      expect([seed, had!.dueAt]).toEqual([seed, whole ? text(wall).slice(0, 10) : new Date(utc ? wall : momentBy(wall, zone)).toISOString()]);
      const next = wall + (upTo(400) - 100) * HOUR, dueAt = chance(0.3) ? text(next).slice(0, 10) : new Date(next).toISOString(), alarms = one(["10", "0", "900", "60, 1440"]);
      await first.updateItem("/", "a", { title: "x", priority: "none", completed: false, dueAt, alarms }, { ifRevision: "1", signal });
      const [now] = await tasks().listItems("/", signal), todo = parseIcs(file).todos[0]!;
      expect([seed, now!.dueAt, now!.alarms, todo.start === undefined || todo.start.kind === todo.due!.kind]).toEqual([seed, dueAt, alarms, true]);
    }
  });

  it("gives a task that repeats its next date, over New Year, 29 February and a change of the clocks", () => {
    for (let seed = 1; seed <= 400; seed++) {
      const row = ended(made(seed)), { rule } = row;
      // An end in UTC is none that Solum writes for a task of its own.
      if (rule.until?.endsWith("Z")) rule.until = rule.until.slice(0, 8);
      const zone = row.zone, form = (wall: number) => text(wall).slice(0, row.allDay ? 10 : 16), [first] = wallsBy(row, row.wall);
      if (first === undefined) continue;
      const now = momentBy(first, zone) + row.random.upTo(90) * DAY + HOUR, today = Date.parse(`${shows(now, zone).slice(0, 10)}T00:00:00Z`), next = nextOf({ rule: written(rule), at: form(first) }, now, zone);
      // The next one to come. One that is due today counts as done with it, and one that comes later today does not (blueprint.md).
      const from = (years: number) => wallsBy(row, row.wall + years * 366 * DAY).slice(1).find((wall) => wall > now - 2 * DAY && (row.allDay ? wall > today : momentBy(wall, zone) > now)), coming = from(3) ?? from(40);
      expect([seed, written(rule), form(first), next?.at]).toEqual([seed, written(rule), form(first), coming === undefined ? undefined : form(coming)]);
      if (next && !row.allDay) expect(dueOfAt(next.at, zone)).toBe(new Date(momentBy(coming!, zone)).toISOString());
      // What is left of a COUNT gives the same rest.
      if (next) expect([seed, wallsBy({ ...row, wall: coming!, first: coming! - row.clock, rule: { ...rule, ...(rule.count && { count: Number(/COUNT=(\d+)/.exec(next.rule)![1]) }) } }, coming!).length]).toEqual([seed, 1]);
    }
  });
});
