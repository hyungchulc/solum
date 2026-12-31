import type { IcsCalendar, IcsDateTime, IcsEvent } from "./ics.js";
import { parseIcs } from "./ics.js";
import { dayOf, momentOf, spanOf, startsFrom, wallIn } from "./recurrence.js";
import { alarmForm, sameFile, sameRule } from "./rows.js";

// An event that repeats is one file everywhere else in Solum. At Google it is several events: the row, and one for each time of it that is another than the
// row says or that is taken out. These work out what has to be asked for there, and ask nothing themselves.

const DAY = 86_400_000;

export interface When { date?: string; dateTime?: string; timeZone?: string }
export interface Reminder { method?: string; minutes?: number }
export interface Person { email?: string; displayName?: string; self?: boolean; responseStatus?: string }
export interface Event {
  id: string; etag?: string; status?: string; iCalUID?: string; summary?: string; description?: string; location?: string; hangoutLink?: string; start?: When; end?: When; endTimeUnspecified?: boolean; updated?: string;
  organizer?: Person; attendees?: Person[]; attendeesOmitted?: boolean; guestsCanModify?: boolean; locked?: boolean; eventType?: string;
  recurrence?: string[]; recurringEventId?: string; originalStartTime?: When; reminders?: { useDefault?: boolean; overrides?: Reminder[] };
}

/** What Solum never shows and can copy as it is into an event that takes the place of another. */
const COPIED = ["colorId", "eventLabelId", "attendees", "transparency", "visibility", "guestsCanInviteOthers", "guestsCanModify", "guestsCanSeeOtherGuests", "anyoneCanAddSelf", "extendedProperties", "source"] as const;
/** What each event has of its own, and what goes the way of the text. Anything else, such as a meeting link or a file, would be missing in a copy. */
const OWN = new Set(["kind", "etag", "id", "status", "htmlLink", "created", "updated", "creator", "organizer", "iCalUID", "sequence", "recurringEventId", "originalStartTime", "eventType", "summary", "description", "location", "start", "end", "endTimeUnspecified", "recurrence", "reminders"]);
const PERSON = ["email", "displayName", "optional", "resource", "additionalGuests", "comment", "responseStatus"];
type Raw = Record<string, unknown>;
const alike = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
const copied = (name: string, value: unknown) => (name === "attendees" && Array.isArray(value) ? (value as Raw[]).map((one) => Object.fromEntries(PERSON.filter((part) => one[part] !== undefined).map((part) => [part, one[part]]))) : value);

/** Everything of an event that is not in its text, for a new one that is to be the same otherwise. Undefined when something of it cannot be copied. */
export function copyOf(event: Event): Raw | undefined {
  const raw = event as unknown as Raw, names = Object.keys(raw).filter((name) => raw[name] !== undefined && raw[name] !== null);
  // What somebody else has made would be an event of the user from then on.
  if ((event.organizer && !event.organizer.self) || names.some((name) => !OWN.has(name) && !(COPIED as readonly string[]).includes(name))) return undefined;
  return Object.fromEntries(COPIED.filter((name) => names.includes(name)).map((name) => [name, copied(name, raw[name])]));
}
/** What one time of a row has of its own beside its text. Undefined when that cannot be copied. */
export function ownOf(event: Event, row: Event): Raw | undefined {
  const [raw, whole] = [event as unknown as Raw, row as unknown as Raw], names = [...new Set([...Object.keys(raw), ...Object.keys(whole)])].filter((name) => !OWN.has(name) && !alike(copied(name, raw[name]), copied(name, whole[name])));
  return names.some((name) => !(COPIED as readonly string[]).includes(name)) ? undefined : Object.fromEntries(names.map((name) => [name, copied(name, raw[name]) ?? null]));
}

/** One time of a row as the row alone says it, where `at` is when that begins. */
export function plainOne({ recurrence: _, etag: __, ...row }: Event, at: When): Event {
  const day = !!at.date, from = Date.parse(row.start?.date ?? row.start?.dateTime ?? ""), to = Date.parse(row.end?.date ?? row.end?.dateTime ?? ""), begin = Date.parse(at.date ?? at.dateTime ?? ""), end = begin + (to - from), zone = row.start?.timeZone && { timeZone: row.start.timeZone };
  const when = (value: number): When => (day ? { date: dayOf(value) } : { dateTime: new Date(value).toISOString(), ...zone });
  return { ...row, recurringEventId: row.id, originalStartTime: { ...at, ...(!day && zone) }, ...(Number.isFinite(end) && { start: when(begin), end: when(end) }) };
}

/** A row as a file has it: when it is, and what is taken out or another one. All times count on the wall of the row. */
export interface RowShape {
  master: IcsEvent; zone: string; wall: number; length: number;
  except: Map<number, IcsDateTime>; extra: Map<number, IcsDateTime>; others: Map<number, IcsEvent>;
}
export function shapeOf(file: IcsCalendar, here: string): RowShape | undefined {
  const masters = file.events.filter(({ recurrenceId }) => !recurrenceId), [master] = masters, base = master && spanOf(master, here);
  if (!master || !base || masters.length > 1 || file.skippedEvents) return undefined;
  const by = (dates: readonly IcsDateTime[] = []) => new Map(dates.map((date) => [wallIn(date, base.zone, here) ?? NaN, date])), others = new Map(file.events.filter((one) => one !== master).map((one) => [wallIn(one.recurrenceId!, base.zone, here) ?? NaN, one]));
  const shape = { master, ...base, except: by(master.exceptDates), extra: by(master.extraDates), others };
  return [...shape.except.keys(), ...shape.extra.keys(), ...others.keys()].some(Number.isNaN) ? undefined : shape;
}
/** Whether the row has a time that begins then, before anything is taken out. */
export function begins({ master, zone, wall, extra }: Omit<RowShape, "except" | "others">, at: number): boolean {
  if (at === wall || extra.has(at)) return true;
  if (!master.recurrence || at < wall) return false;
  for (const one of startsFrom(master.recurrence, wall, at, zone)) if (one === at) return true;
  return false;
}

/** The lines that Google wants for how a row repeats. */
export function recurrenceOf({ master, except, extra }: RowShape): string[] {
  const line = (name: string, { value, kind, utc, timeZone }: IcsDateTime) => (kind === "date" ? `${name};VALUE=DATE:${value.replaceAll("-", "")}` : `${name}${utc || timeZone === undefined ? "" : `;TZID=${timeZone}`}:${value.replace(/[-:]/g, "")}${utc ? "Z" : ""}`);
  return [...(master.recurrence ? [`RRULE:${master.recurrence}`] : []), ...[...extra.values()].map((date) => line("RDATE", date)), ...[...except.values()].map((date) => line("EXDATE", date))];
}
const keys = (dates: ReadonlyMap<number, unknown>) => [...dates.keys()].sort((a, b) => a - b).join();
/** The same rule, begin and length, whatever is taken out. */
export const sameRow = (a: RowShape, b: RowShape) => a.wall === b.wall && a.length === b.length && a.zone === b.zone && a.master.allDay === b.master.allDay && sameRule(a.master.recurrence, b.master.recurrence) && keys(a.extra) === keys(b.extra);

/** When one time of a row begins, for Google to find it. */
export const startAt = ({ master, zone }: Pick<RowShape, "master" | "zone">, wall: number): string => (master.allDay ? dayOf(wall) : new Date(momentOf(wall, zone)).toISOString());
export const windowOf = (shape: Pick<RowShape, "master" | "zone" | "length">, wall: number): { timeMin: string; timeMax: string } => {
  const at = shape.master.allDay ? wall : momentOf(wall, shape.zone), spare = shape.master.allDay ? DAY : 1000;
  return { timeMin: new Date(at - spare).toISOString(), timeMax: new Date(at + shape.length + spare).toISOString() };
};

const textsOf = ({ summary, description = "", location = "" }: IcsEvent) => [summary, description, location];
/**
 * Whether a row that was found is on its way from one to the other, because it took several requests and was cut off: the row itself is changed already, and
 * each other time of it has only what it had before or is to have. So nobody else has changed it, and Solum can go on. Without `before`, it was not there.
 */
export function isHalfway(found: string, before: string | undefined, after: string, here: string): boolean {
  let shapes: (RowShape | undefined)[];
  try { shapes = [found, before, after].map((text) => (text === undefined ? undefined : shapeOf(parseIcs(text), here))); } catch { return false; }
  const [is, was, next] = shapes;
  if (!is || (!was && before !== undefined) || !next || !(next.master.recurrence || next.extra.size) || sameFile(found, after)) return false;
  const same = (a: RowShape, b: RowShape) => sameRow(a, b) && alike(textsOf(a.master), textsOf(b.master)) && alarmForm(a.master.alarms) === alarmForm(b.master.alarms);
  if (!same(is, next) || (was && same(was, next))) return false;
  const sides = [was, next].filter((one) => one !== undefined), known = sides.flatMap(({ master, others }) => [master, ...others.values()]), texts = known.map(textsOf), whens = new Set(known.map(({ start, end }) => JSON.stringify([start, end])));
  return [...is.others].every(([wall, one]) => {
    const own = spanOf(one, here), plain = own?.wall === wall && sides.some(({ length }) => length === own.length);
    return textsOf(one).every((text, index) => texts.some((other) => other[index] === text)) && (plain || whens.has(JSON.stringify([one.start, one.end])));
  });
}

