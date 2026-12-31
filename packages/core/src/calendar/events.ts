import { alarmList, alarmsIn, moveAlarms, setAlarms } from "./alarms.js";
import type { IcsCalendar, IcsEvent } from "./ics.js";
import { atOf, clean, deadline, edit, escapeText, utc, writtenLike } from "./icsText.js";
import { lengthOf, momentOf } from "./recurrence.js";

/** As much as the parser takes. A text of that length may have been cut, so it is never written back. */
export const MOST = { title: 2000, notes: 20_000, location: 1000 };
const DAY = 86_400_000;

/** What Solum writes of an event. `when` is its start, or start and end with a slash between, so that the two of them change together. `alarms` are minutes before it, see `alarmText`. */
export interface EventFields { title: string; notes?: string; when: string; location?: string; alarms?: string }
export const EVENT_FIELDS = ["title", "notes", "when", "location", "alarms"] as const satisfies readonly (keyof EventFields)[];

/** Days or moments in one form, with an end only where it says something. Undefined when they are not the time of an event. */
export function whenOf(startAt: unknown, endAt: unknown): string | undefined {
  const start = typeof startAt === "string" ? deadline(startAt) : undefined, end = typeof endAt === "string" ? deadline(endAt) : undefined;
  if (!start || ((endAt ?? null) !== null && (!end || end.includes("T") !== start.includes("T") || end < start))) return undefined;
  return !end || end === start ? start : `${start}/${end}`;
}

/** An event in the one form in which both sides are compared. Undefined for one that has no such form, such as one without a date. */
export function eventFields(one: { title: string; body?: string | null; startAt?: string | null; endAt?: string | null; location?: unknown; alarms?: unknown }, calendar: string): EventFields | undefined {
  const when = whenOf(one.startAt, one.endAt), location = one.location ?? "", notes = clean(one.body ?? "", MOST.notes);
  if (!when || typeof location !== "string") return undefined;
  const place = clean(location, MOST.location), alarms = alarmList(one.alarms);
  return { title: clean(one.title, MOST.title) || calendar, ...(notes && { notes }), when, ...(place && { location: place }), ...(alarms && { alarms }) };
}

/** Which of them differ. */
export const eventChanges = (a: EventFields, b: EventFields) => EVENT_FIELDS.filter((name) => (a[name] ?? null) !== (b[name] ?? null));

/**
 * The one event of a file, when Solum may write it. Undefined for everything that it only reads: what repeats, what it does not understand in full,
 * and what has guests or an organizer, because then the server can send all of them a mail about each change.
 */
export function freeEvent(file: IcsCalendar, text: string): IcsEvent | undefined {
  const [event] = file.events, lines = text.replace(/\r\n?/g, "\n").replace(/\n[ \t]/g, "");
  if (!event?.uid || file.events.length > 1 || file.skippedEvents || file.todos.length || file.skippedTodos) return undefined;
  if (/^(?:ATTENDEE|ORGANIZER|METHOD|RRULE|RDATE|EXDATE|EXRULE|RECURRENCE-ID)[;:]/im.test(lines.replace(/^BEGIN:VTIMEZONE\s*$[^]*?^END:VTIMEZONE\s*$/gim, "")) || /^BEGIN:(?!(?:VCALENDAR|VTIMEZONE|STANDARD|DAYLIGHT|VEVENT|VALARM)\s*$)/im.test(lines)) return undefined;
  const status = event.status?.toUpperCase();
  if (status && status !== "CONFIRMED" && status !== "TENTATIVE") return undefined;
  return event.summary.length < MOST.title && (event.description?.length ?? 0) < MOST.notes && (event.location?.length ?? 0) < MOST.location ? event : undefined;
}

/** The lines for its time, in the form that the event has already. A length stays one as long as it is the same one. */
export function times({ start, end, duration }: Partial<Pick<IcsEvent, "start" | "end" | "duration">>, when: string, here: string): Record<string, string | null> {
  const [from = "", to] = when.split("/"), day = !from.includes("T"), first = writtenLike(start, from, here), DTSTART = first.line("DTSTART", first.wall);
  if (duration && start?.kind === (day ? "date" : "date-time") && lengthOf(duration) === (day ? Date.parse(to ?? from) + DAY : Date.parse(to ?? from)) - Date.parse(from)) return { DTSTART };
  // An end that is a day is the first day after it. One that is written nowhere is not needed.
  const until = day ? (to || end || !start ? new Date(Date.parse(to ?? from) + DAY).toISOString().slice(0, 10) : undefined) : to, last = until && writtenLike(end ?? start, until, here);
  return { DTSTART, DTEND: last ? last.line("DTEND", last.wall) : null, DURATION: null };
}

/** The moment at which it begins. A day begins when it does on this computer. */
const beginOf = (when: string, here: string) => { const [from = ""] = when.split("/"), at = Date.parse(from); return from.includes("T") ? at : momentOf(at, here); };

/**
 * The text of a file with this event in it: the one that the server has with only what differs changed, or a new one, without guests. `before` is what the server has.
 */
export function eventText(next: EventFields, old: { text: string; event: IcsEvent; before: EventFields } | { uid: string }, now: number, here: string): string {
  const event = "event" in old ? old.event : undefined, names = "event" in old ? eventChanges(next, old.before) : EVENT_FIELDS, line = (name: string, text = "") => (text ? `${name}:${escapeText(text)}` : null);
  const moved = "text" in old && names.includes("when") ? moveAlarms(old.text, "VEVENT", beginOf(old.before.when, here), beginOf(next.when, here) - beginOf(old.before.when, here)) : undefined;
  const text = moved ?? ("text" in old ? old.text : `BEGIN:VCALENDAR\nVERSION:2.0\nPRODID:-//Solum//Events//EN\nBEGIN:VEVENT\nUID:${old.uid}\nCREATED:${utc(now)}\nEND:VEVENT\nEND:VCALENDAR`);
  const done = edit(text, "VEVENT", {
    ...(names.includes("title") && { SUMMARY: line("SUMMARY", next.title) }), ...(names.includes("when") && times(event ?? {}, next.when, here)),
    ...(names.includes("location") && { LOCATION: line("LOCATION", next.location) }), ...(names.includes("notes") && { DESCRIPTION: line("DESCRIPTION", next.notes) }),
    "LAST-MODIFIED": `LAST-MODIFIED:${utc(now)}`, DTSTAMP: `DTSTAMP:${utc(now)}`,
    ...(event?.sequence !== undefined && { SEQUENCE: `SEQUENCE:${Math.min(event.sequence + 1, 2_147_483_647)}` }),
  });
  return names.includes("alarms") && (event || next.alarms) ? setAlarms(done, "VEVENT", alarmsIn(next.alarms), here) : done;
}

/** When it was changed last there. Undefined when the server does not say. */
export const changedAt = ({ modified }: IcsEvent) => modified && atOf(modified);
