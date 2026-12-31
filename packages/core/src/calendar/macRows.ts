import type { IcsAlarm, IcsDateTime, IcsEvent, IcsTodo } from "./ics.js";
import { atOf, clean, compact, escapeText, utc } from "./icsText.js";
import { dayOf, knownZone, lengthOf, momentOf, wallAt } from "./recurrence.js";

// What EventKit has, as the text that everything else here reads, and back. The program that asks EventKit (`apple_calendar.m`) decides nothing: it gives
// moments in milliseconds and the numbers of EventKit as they are, and what they mean is here, where it can be tested without a Mac.

const DAY = 86_400_000;

export interface MacAlarm { /** Seconds after the start of an event, or after the due date of a task. Below zero for before it. */ offset?: number; /** A moment. */ at?: number }
export interface MacPerson { name?: string | null; url?: string | null; /** EKParticipantStatus. */ status?: number; me?: boolean }
interface MacItem {
  id: string; /** The UID, as the server of the calendar has it. */ external?: string | null;
  title?: string | null; notes?: string | null; location?: string | null; url?: string | null; modified?: number | null;
  /** What rings at a time. One that rings at a place, or sends a mail, is not among them. */
  alarms?: MacAlarm[];
}
/** One time of an event. EventKit works out what repeats, so a row comes as each of its times in the window. */
export interface MacEvent extends MacItem {
  start: number; end: number; allDay?: boolean; /** Null for a time on the wall wherever one is. */ zone?: string | null;
  /** When the row has this one, however it was moved. */
  occurrence?: number | null; repeats?: boolean; detached?: boolean; /** EKEventStatus. */ status?: number;
  organizer?: MacPerson | null; guests?: MacPerson[]; birthday?: boolean;
}
export interface MacDate { y: number; m: number; d: number; h?: number | null; mi?: number | null; s?: number | null; zone?: string | null }
/** EKRecurrenceRule. */
export interface MacRule {
  frequency: number; interval: number; weekStart?: number; days?: { day: number; week: number }[]; monthDays?: number[]; yearDays?: number[]; weeks?: number[]; months?: number[]; positions?: number[];
  count?: number; until?: number | null;
}
export interface MacTask extends MacItem { due?: MacDate | null; begins?: MacDate | null; completed?: boolean; done?: number | null; priority?: number; rules?: MacRule[] }

/** A date that was moved can have its own ending behind the UID of its row. */
export const macUid = ({ external, id }: Pick<MacItem, "external" | "id">) => (external ?? "").replace(/\/RID=-?\d+$/, "").replace(/[\x00-\x1f\x7f]/g, "").trim().slice(0, 1000) || id;
/** For the zone that somebody lives in, as macOS names it. */
const zoneIn = (name: string | null | undefined) => (name === "GMT" ? "UTC" : name ? knownZone(name) : undefined);

const line = (name: string, value: string | null | undefined, most = 50_000) => { const text = clean(value ?? "", most); return text ? [`${name}:${escapeText(text)}`] : []; };
const wrapped = (lines: string[]) => `BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:-//Solum//Mac//EN\r\n${lines.join("\r\n")}\r\nEND:VCALENDAR\r\n`;
const link = (url: string | null | undefined) => (/^https?:\/\/[^\s\x00-\x1f]+$/i.test(url ?? "") ? [`URL:${url!}`] : []);
const day = (name: string, wall: number) => `${name};VALUE=DATE:${compact(wall).slice(0, 8)}`;

/** `row`: which one of a row it is counts by the time on the wall, also in the hour that comes twice in autumn. */
function time(name: string, at: number, zone: string | null | undefined, here: string, row = false): string {
  const second = Math.floor(at / 1000) * 1000, own = zone ? zoneIn(zone) : here;
  if (!own || own === "UTC") return `${name}:${compact(second)}`;
  const wall = wallAt(second, own);
  return !row && momentOf(wall, own) !== second ? `${name}:${compact(second)}` : `${name}${zone ? `;TZID=${own}` : ""}:${compact(wall).slice(0, -1)}`;
}

function alarmLines(alarms: readonly MacAlarm[] = [], of: "start" | "end"): string[] {
  return alarms.slice(0, 10).flatMap(({ offset, at }) => {
    const seconds = Math.round(offset ?? 0), trigger = at != null ? `TRIGGER;VALUE=DATE-TIME:${utc(at)}` : `TRIGGER${of === "end" ? ";RELATED=END" : ""}:${seconds < 0 ? "-" : ""}PT${Math.abs(seconds)}S`;
    return ["BEGIN:VALARM", "ACTION:DISPLAY", "DESCRIPTION:-", trigger, "END:VALARM"];
  });
}

/** What stands for the user among the guests, so that an invitation that they have declined is known as one. It is no address. */
export const MAC_USER = "me@this-mac.invalid";
const PARTS: Record<number, string> = { 2: "ACCEPTED", 3: "DECLINED", 4: "TENTATIVE", 5: "DELEGATED" };
function person(name: string, { name: called, url, status = 0, me }: MacPerson, about: string): string {
  const said = clean(called ?? "", 100).replace(/["\n]/g, " "), address = (url ?? "").replace(/^mailto:/i, "").replace(/[\s\x00-\x1f]/g, "") || "?";
  return `${name}${said ? `;CN="${said}"` : ""}${about ? `;PARTSTAT=${PARTS[status] ?? "NEEDS-ACTION"}` : ""}:mailto:${me && status === 3 ? MAC_USER : address}`;
}

/** Its days here. EventKit gives an event of whole days from midnight to the last second, on the clock of this Mac. */
const daysOf = ({ start, end }: MacEvent, here: string) => { const first = Date.parse(dayOf(wallAt(start, here))), last = Date.parse(dayOf(wallAt(Math.max(start, end - 1), here))); return { first, last }; };

/** All that there is of one UID in the window, as one file. `here` is the zone of this Mac. */
export function macEventText(events: readonly MacEvent[], here: string): string {
  const all = [...events].sort((a, b) => (a.occurrence ?? a.start) - (b.occurrence ?? b.start) || a.start - b.start), rowZone = all.find(({ detached }) => !detached)?.zone;
  return wrapped(all.flatMap((one) => {
    const { start, end, allDay, zone, occurrence, guests = [], organizer, status } = one, { first, last } = daysOf(one, here), at = occurrence ?? start;
    return ["BEGIN:VEVENT", `UID:${escapeText(macUid(one))}`,
      ...(isRow(one) ? [allDay ? day("RECURRENCE-ID", Date.parse(dayOf(wallAt(at, here)))) : time("RECURRENCE-ID", at, rowZone === undefined ? zone : rowZone, here, true)] : []),
      ...(allDay ? [day("DTSTART", first), day("DTEND", last + DAY)] : [time("DTSTART", start, zone, here), ...(end > start ? [time("DTEND", end, zone, here)] : [])]),
      ...line("SUMMARY", one.title), ...line("DESCRIPTION", one.notes), ...line("LOCATION", one.location), ...link(one.url),
      ...(status === 2 ? ["STATUS:TENTATIVE"] : status === 3 ? ["STATUS:CANCELLED"] : []), ...(one.modified != null ? [`LAST-MODIFIED:${utc(one.modified)}`] : []),
      ...(organizer ? [person("ORGANIZER", organizer, "")] : []), ...guests.map((guest) => person("ATTENDEE", guest, "said")), ...alarmLines(one.alarms, "start"), "END:VEVENT"];
  }));
}
export const isRow = ({ repeats, detached }: Pick<MacEvent, "repeats" | "detached">) => !!repeats || !!detached;
/** Solum only reads it: a row, one with guests, whose server may write to all of them, and what macOS makes by itself. */
export const isFixed = (event: MacEvent) => isRow(event) || !!event.guests?.length || !!event.organizer || !!event.birthday;

const WEEK = ["SU", "MO", "TU", "WE", "TH", "FR", "SA"];
/** The rule as RFC 5545 writes it. Undefined for a frequency that EventKit does not have today. */
export function macRule(rule: MacRule): string | undefined {
  const freq = ["DAILY", "WEEKLY", "MONTHLY", "YEARLY"][rule.frequency], list = (name: string, values: readonly (number | string)[] | undefined) => (values?.length ? [`${name}=${values.join(",")}`] : []);
  if (!freq) return undefined;
  return [`FREQ=${freq}`, ...(rule.interval > 1 ? [`INTERVAL=${rule.interval}`] : []), ...list("BYMONTH", rule.months), ...list("BYWEEKNO", rule.weeks), ...list("BYYEARDAY", rule.yearDays), ...list("BYMONTHDAY", rule.monthDays),
    ...list("BYDAY", rule.days?.map(({ day: number, week }) => `${week || ""}${WEEK[number - 1] ?? "?"}`)), ...list("BYSETPOS", rule.positions), ...(rule.weekStart ? [`WKST=${WEEK[rule.weekStart - 1] ?? "MO"}`] : []),
    ...(rule.count ? [`COUNT=${rule.count}`] : rule.until != null ? [`UNTIL=${utc(rule.until)}`] : [])].join(";");
}

/** A date of a task has no moment of its own: a day, or a day with a time on the wall, with or without a zone. */
function dateLine(name: string, { y, m, d, h, mi, s, zone }: MacDate): { line: string; wall: number; day: boolean } | undefined {
  const wall = Date.UTC(y, m - 1, d, h ?? 0, mi ?? 0, s ?? 0), own = zoneIn(zone);
  if (Number.isNaN(wall) || y < 1000 || y > 9999) return undefined;
  return h == null ? { line: day(name, wall), wall, day: true } : { line: `${name}${own && own !== "UTC" ? `;TZID=${own}` : ""}:${compact(wall).slice(0, own === "UTC" ? undefined : -1)}`, wall, day: false };
}

export function macTaskText(task: MacTask): string {
  const due = task.due && dateLine("DUE", task.due), start = task.begins && dateLine("DTSTART", task.begins), rule = task.rules?.[0] && macRule(task.rules[0]), priority = task.priority ?? 0;
  // A start that is later than the due date, or of another kind, would make the whole task one that cannot be read.
  const begins = start && (!due || (start.day === due.day && start.wall <= due.wall && start.line.slice(7).split(":")[0] === due.line.slice(3).split(":")[0])) ? [start.line] : [];
  return wrapped(["BEGIN:VTODO", `UID:${escapeText(macUid(task))}`, ...line("SUMMARY", task.title), ...line("DESCRIPTION", task.notes), ...line("LOCATION", task.location), ...link(task.url), ...begins, ...(due ? [due.line] : []),
    ...(rule ? [`RRULE:${rule}`] : []), ...(priority > 0 && priority < 10 ? [`PRIORITY:${priority}`] : []), `STATUS:${task.completed ? "COMPLETED" : "NEEDS-ACTION"}`, ...(task.completed && task.done != null ? [`COMPLETED:${utc(task.done)}`] : []),
    ...(task.modified != null ? [`LAST-MODIFIED:${utc(task.modified)}`] : []), ...alarmLines(task.alarms, "end"), "END:VTODO"]);
}

// The way back: only what differs, in the words of EventKit.

const alarmsOut = (alarms: readonly IcsAlarm[] = [], length = 0): MacAlarm[] => alarms.map((one) => ("at" in one ? { at: atOf(one.at) } : { offset: (one.after + (one.of === "end" ? length : 0)) / 1000 }));
const differs = (a: unknown, b: unknown) => JSON.stringify(a ?? null) !== JSON.stringify(b ?? null);

export interface MacEventChange { title?: string; notes?: string; location?: string; when?: { start: number; end: number; allDay: boolean; zone: string | null }; alarms?: MacAlarm[] }
function whenOf({ start, end, allDay, duration }: IcsEvent, here: string): NonNullable<MacEventChange["when"]> | undefined {
  // The last second of the last day, as EventKit gives it itself. Midnight after it could count as one day more.
  if (allDay) { const first = atOf(start), after = end ? atOf(end) : first + (duration ? lengthOf(duration) : DAY); return { start: momentOf(first, here), end: momentOf(after, here) - 1000, allDay, zone: null }; }
  const zone = start.utc ? "UTC" : start.timeZone === undefined ? here : knownZone(start.timeZone), last = end && (end.utc ? "UTC" : end.timeZone === undefined ? here : knownZone(end.timeZone));
  if (!zone || (end && !last)) return undefined;
  const at = momentOf(atOf(start), zone);
  return { start: at, end: end ? momentOf(atOf(end), last!) : at + lengthOf(duration), allDay, zone: start.utc ? "GMT" : start.timeZone === undefined ? null : zone };
}
/** Undefined when it is to have a time that nobody here can work out. */
export function macEventChange(next: IcsEvent, old: IcsEvent, here: string): MacEventChange | undefined {
  const when = whenOf(next, here), before = whenOf(old, here);
  if (!when) return undefined;
  const alarms = alarmsOut(next.alarms, when.end - when.start);
  return {
    ...(next.summary !== old.summary && { title: next.summary }), ...((next.description ?? "") !== (old.description ?? "") && { notes: next.description ?? "" }), ...((next.location ?? "") !== (old.location ?? "") && { location: next.location ?? "" }),
    ...(differs(when, before) && { when }), ...(differs(alarms, alarmsOut(old.alarms, before && before.end - before.start)) && { alarms }),
  };
}

export interface MacTaskChange { title?: string; notes?: string; priority?: number; completed?: boolean; due?: MacDate | null; begins?: MacDate | null; alarms?: MacAlarm[] }
function dateOut(date: IcsDateTime | undefined): MacDate | null {
  if (!date) return null;
  const [y, m, d, h, mi, s] = date.value.split(/\D/).map(Number);
  return { y: y!, m: m!, d: d!, ...(date.kind !== "date" && { h: h!, mi: mi!, s: s!, zone: date.utc ? "GMT" : date.timeZone ?? null }) };
}
export function macTaskChange(next: IcsTodo, old: IcsTodo): MacTaskChange {
  const done = ({ status, completed }: IcsTodo) => (status ? status.toUpperCase() === "COMPLETED" : !!completed), alarms = alarmsOut(next.alarms);
  return {
    ...(next.summary !== old.summary && { title: next.summary }), ...((next.description ?? "") !== (old.description ?? "") && { notes: next.description ?? "" }), ...((next.priority ?? 0) !== (old.priority ?? 0) && { priority: next.priority ?? 0 }),
    ...(done(next) !== done(old) && { completed: done(next) }), ...(differs(next.due, old.due) && { due: dateOut(next.due) }), ...(differs(next.start, old.start) && { begins: dateOut(next.start) }), ...(differs(alarms, alarmsOut(old.alarms)) && { alarms }),
  };
}
