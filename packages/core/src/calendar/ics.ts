// ICS calendar texts — RFC 5545 parsing (#143, first slice; VTODO from #144).
//
// This file only turns an ICS text into events and tasks (VTODO). `parseIcs` is for the files of an account, and `feed.ts` reads a subscription with the same rules for each event. It does not fetch anything, write records, expand
// recurring events or turn a TZID into an UTC offset (no VTIMEZONE arithmetic); the date-time of an event with a
// TZID is kept as the local wall time it was written with, together with the zone id. `calendars.ts` reads events into
// One DB and `eventWriting.ts` writes them back (#143), and `taskLists.ts` and `tasks.ts` sync tasks both ways (#144).

export interface IcsDateTime {
  /** `YYYY-MM-DD` for a date, `YYYY-MM-DDTHH:MM:SS` for a date-time, as written (without `Z`). */
  value: string;
  kind: "date" | "date-time";
  /** True when the date-time ended with `Z` (UTC). */
  utc: boolean;
  /** The TZID parameter when present. The value is that zone's wall time; this module computes no offset. */
  timeZone?: string;
}

/** When an alarm rings: so long after the start or the end, less than zero for before it, or at a moment. */
export type IcsAlarm = { after: number; of: "start" | "end" } | { at: IcsDateTime };

export interface IcsEvent {
  /** UID as written (never shortened). Some feeds leave it out; the event is kept then. */
  uid?: string;
  summary: string;
  description?: string;
  location?: string;
  url?: string;
  start: IcsDateTime;
  end?: IcsDateTime;
  allDay: boolean;
  /** DURATION as written when the event has one instead of DTEND. */
  duration?: string;
  /** RRULE as written. Occurrences are not expanded here. */
  recurrence?: string;
  /** RECURRENCE-ID as written when this event overrides one occurrence of a recurring event. */
  recurrenceId?: IcsDateTime;
  /** The RANGE parameter of RECURRENCE-ID (`THISANDFUTURE`) as written. Occurrences are not expanded here, so it is recorded, not applied. */
  recurrenceRange?: string;
  /** EXDATE: occurrences that are taken out. */
  exceptDates?: IcsDateTime[];
  /** RDATE: occurrences that are added. */
  extraDates?: IcsDateTime[];
  /** An EXDATE or RDATE that is no list of dates, such as a PERIOD. Which occurrences there are is not known then. */
  unreadDates?: boolean;
  status?: string;
  sequence?: number;
  organizer?: string;
  attendees?: string[];
  /** The mail addresses of guests who have said no (PARTSTAT=DECLINED), in small letters. */
  declinedBy?: string[];
  /** TRANSP as written (OPAQUE / TRANSPARENT). */
  transparency?: string;
  /** LAST-MODIFIED, when it is a UTC date-time. A damaged one is left out and does not cost the event. */
  modified?: IcsDateTime;
  /** Those that ring or show something. One that sends a mail is not among them. */
  alarms?: IcsAlarm[];
}

/**
 * A read-only task from a `VTODO` (#144 first slice). This is a narrow structural parse of RFC 5545 task fields: dates are
 * kept as written (no TZID conversion, see `IcsDateTime`), RRULE is checked for a known shape but not expanded or applied,
 * and `url` is untrusted text from the feed — do not open or render it without checking the scheme (for example only
 * http/https) in the UI.
 */
export interface IcsTodo {
  /** UID as written (never shortened). Some feeds leave it out; the task is kept then. */
  uid?: string;
  summary: string;
  description?: string;
  /** URL as written. Untrusted text: a UI must check the scheme before opening or rendering it. */
  url?: string;
  /** DTSTART: when the work starts. A VTODO does not need one. */
  start?: IcsDateTime;
  /** DUE: the deadline. Never together with DURATION; must be the same value type as DTSTART and not before it. */
  due?: IcsDateTime;
  /** DURATION as written when the task has one instead of DUE; it is measured from DTSTART, so it requires one. */
  duration?: string;
  /** COMPLETED: when the task was finished. A UTC date-time (RFC 5545 §3.8.2.1), never a date or a local time. */
  completed?: IcsDateTime;
  /** LAST-MODIFIED, when it is a UTC date-time. A damaged one is left out and does not cost the task. */
  modified?: IcsDateTime;
  /** STATUS as written: one of NEEDS-ACTION, IN-PROCESS, COMPLETED, CANCELLED. */
  status?: string;
  /** PRIORITY as written: 0 (undefined) to 9 (lowest). */
  priority?: number;
  /** PERCENT-COMPLETE as written, 0 to 100. */
  percentComplete?: number;
  /** RRULE as written. Its parts have a known RFC 5545 shape; occurrences are not expanded here. */
  recurrence?: string;
  /** RECURRENCE-ID as written when this task overrides one occurrence of a recurring task. */
  recurrenceId?: IcsDateTime;
  /** The RANGE parameter of RECURRENCE-ID (`THISANDFUTURE`) as written; occurrences are not expanded, so it is recorded, not applied. */
  recurrenceRange?: string;
  sequence?: number;
  alarms?: IcsAlarm[];
}

/** What there is to know of an event that could not be used. */
export interface SkippedEvent {
  /** As written, and empty for an event that has none. */
  uid: string;
  /** On one line, and shortened. It is there only to say which event it is. */
  title?: string;
  /** The day that it starts on, `YYYY-MM-DD`, when that could be read. */
  date?: string;
}

export interface IcsCalendar {
  /** X-WR-CALNAME when the feed names itself. */
  name?: string;
  events: IcsEvent[];
  /** VEVENT blocks that could not be used (malformed event fields), counted rather than failing the whole feed. */
  skippedEvents: number;
  /** Which ones those are. Missing when nothing was skipped. */
  skipped?: SkippedEvent[];
  /** VTODO blocks (#144 first slice), in feed order. */
  todos: IcsTodo[];
  /** VTODO blocks that could not be used (malformed task fields), counted rather than failing the whole feed. */
  skippedTodos: number;
}

export class IcsParseError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "IcsParseError";
  }
}

const MAX_INPUT_BYTES = 5 * 1024 * 1024;
const MAX_EVENTS = 5000;
const MAX_TODOS = 5000;
const MAX_UID = 1000;
const MAX_TZID = 200;
const MAX_RRULE = 4096;
const LIMITS = { summary: 2000, description: 20_000, location: 1000, url: 2000, text: 1000 } as const;

/** Event properties that may appear at most once in a VEVENT. */
const SINGLETONS = ["UID", "SUMMARY", "DESCRIPTION", "LOCATION", "URL", "DTSTART", "DTEND", "DURATION", "RRULE", "RECURRENCE-ID", "SEQUENCE", "STATUS", "ORGANIZER", "TRANSP"] as const;
/** Task properties that may appear at most once in a VTODO. */
const TODO_SINGLETONS = ["UID", "SUMMARY", "DESCRIPTION", "URL", "DTSTART", "DUE", "DURATION", "COMPLETED", "STATUS", "PRIORITY", "PERCENT-COMPLETE", "RRULE", "RECURRENCE-ID", "SEQUENCE"] as const;

/** One line, taken apart. */
export interface Prop {
  name: string;
  params: Record<string, string>;
  value: string;
  /** Set when the property's parameters are malformed (a bare parameter, an empty value or a duplicated name). */
  invalid?: boolean;
}

/** Replaces `\n`, `\,`, `\;` and `\\` in a TEXT value. */
export function unescapeText(value: string): string {
  return value.replace(/\\([\\,;nN])/g, (_, ch: string) => (ch === "n" || ch === "N" ? "\n" : ch));
}

export function limitText(value: string, max: number): string {
  return value.length > max ? value.slice(0, max) : value;
}

/** Splits a content line at the first colon that is not inside a quoted parameter value. */
function splitContentLine(line: string): { left: string; value: string } | undefined {
  let quoted = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i]!;
    if (ch === '"') quoted = !quoted;
    else if (ch === ":" && !quoted) return { left: line.slice(0, i), value: line.slice(i + 1) };
  }
  return undefined;
}

/** Splits on `separator`, ignoring separators inside double quotes. */
function splitOutsideQuotes(text: string, separator: string): string[] {
  const parts: string[] = [];
  let current = "", quoted = false;
  for (const ch of text) {
    if (ch === '"') { quoted = !quoted; current += ch; }
    else if (ch === separator && !quoted) { parts.push(current); current = ""; }
    else current += ch;
  }
  parts.push(current);
  return parts;
}

function unquote(value: string): string {
  const trimmed = value.trim();
  return trimmed.length >= 2 && trimmed.startsWith('"') && trimmed.endsWith('"') ? trimmed.slice(1, -1) : trimmed;
}

export function parseProperty(line: string): Prop | undefined {
  const split = splitContentLine(line);
  if (!split) return undefined;
  const [name, ...rawParams] = splitOutsideQuotes(split.left, ";");
  if (!name) return undefined;
  const params: Record<string, string> = Object.create(null);
  let invalid = false;
  for (const raw of rawParams) {
    const eq = raw.indexOf("=");
    if (eq <= 0) { invalid = true; continue; }
    const key = raw.slice(0, eq).trim().toUpperCase();
    if (!key || Object.hasOwn(params, key)) { invalid = true; continue; }
    const value = unquote(raw.slice(eq + 1));
    if (value === "") { invalid = true; continue; }
    params[key] = value;
  }
  return { name: name.trim().toUpperCase(), params, value: split.value, ...(invalid && { invalid: true }) };
}

/** RFC 5545 §3.1: a CRLF (or LF) followed by one space or tab continues the previous line. */
function unfoldLines(text: string): string[] {
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  const unfolded: string[] = [];
  for (const line of lines) {
    if ((line.startsWith(" ") || line.startsWith("\t")) && unfolded.length > 0) {
      unfolded[unfolded.length - 1] += line.slice(1);
    } else {
      unfolded.push(line);
    }
  }
  return unfolded;
}

const DATE_VALUE = /^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})(Z)?)?$/;

/** RFC 5545 dur-value: a positive number of weeks, or of days with optional whole hours, minutes and seconds. Zero and malformed values are refused. */
function isPositiveDuration(value: string): boolean {
  if (/^P[+-]/.test(value) || value.startsWith("-") || value.startsWith("+")) return false;
  const weeks = /^P(\d+)W$/.exec(value);
  if (weeks) return Number(weeks[1]) > 0;
  const match = /^P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/.exec(value);
  if (!match) return false;
  const [, days, hours, minutes, seconds] = match;
  if (days === undefined && hours === undefined && minutes === undefined && seconds === undefined) return false;
  if (value.includes("T") && hours === undefined && minutes === undefined && seconds === undefined) return false;
  return [days, hours, minutes, seconds].some((part) => part !== undefined && Number(part) > 0);
}

function hasTimePart(duration: string): boolean {
  return duration.includes("T");
}

function isLeapYear(year: number): boolean {
  return year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
}

function daysInMonth(year: number, month: number): number {
  return [31, isLeapYear(year) ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month - 1]!;
}

/**
 * Parses a DATE or DATE-TIME property strictly: the date must exist on the calendar, `VALUE` must agree with the
 * written value (`VALUE=DATE` is date-only, `VALUE=DATE-TIME` has a time; another VALUE is refused), a `TZID` is
 * refused on a date or on a UTC value, and a TZID longer than 200 characters is refused (not shortened).
 */
export function parseDateTime(prop: Prop): IcsDateTime | undefined {
  const raw = prop.value.trim();
  const match = DATE_VALUE.exec(raw);
  if (!match) return undefined;
  const [, year, month, day, hour, minute, second, z] = match;
  const y = Number(year), m = Number(month), d = Number(day);
  if (m < 1 || m > 12 || d < 1 || d > daysInMonth(y, m)) return undefined;
  const valueKind = prop.params.VALUE?.toUpperCase();
  if (valueKind !== undefined && valueKind !== "DATE" && valueKind !== "DATE-TIME") return undefined;
  if (prop.params.TZID !== undefined && prop.params.TZID.length === 0) return undefined;
  if (prop.params.TZID !== undefined && prop.params.TZID.length > MAX_TZID) return undefined;
  if (hour === undefined) {
    if (valueKind === "DATE-TIME") return undefined;
    // TZID does not apply to a DATE value (RFC 5545 §3.2.19).
    if (prop.params.TZID !== undefined) return undefined;
    return { value: `${year}-${month}-${day}`, kind: "date", utc: false };
  }
  if (valueKind === "DATE") return undefined;
  const hh = Number(hour), mm = Number(minute), ss = Number(second);
  // Second 60 is the RFC 5545 leap second.
  if (hh > 23 || mm > 59 || ss > 60) return undefined;
  // TZID must not be applied when the value is UTC (RFC 5545 §3.2.19).
  if (z && prop.params.TZID !== undefined) return undefined;
  const timeZone = prop.params.TZID;
  return {
    value: `${year}-${month}-${day}T${hour}:${minute}:${second}`,
    kind: "date-time",
    utc: Boolean(z),
    ...(timeZone !== undefined && { timeZone }),
  };
}

function sameComparableZone(a: IcsDateTime, b: IcsDateTime): boolean {
  return a.kind === b.kind && a.utc === b.utc && (a.timeZone ?? "") === (b.timeZone ?? "");
}

/**
 * Parses one VEVENT's properties into an event, or returns `undefined` when the event is malformed. A malformed event
 * is skipped and counted; it never becomes a master event without its identity or a half-filled event.
 */
export function buildEvent(props: Record<string, Prop[]>): IcsEvent | undefined {
  for (const name of SINGLETONS) {
    if ((props[name]?.length ?? 0) > 1) return undefined;
  }
  // A property with a bare, empty or duplicated parameter makes the event malformed; it is never silently dropped.
  if (Object.values(props).some((list) => list.some((prop) => prop.invalid))) return undefined;
  const first = (name: string) => props[name]?.[0];
  const textOf = (name: string, max: number) => {
    const prop = first(name);
    return prop ? limitText(unescapeText(prop.value.trim()), max) : undefined;
  };

  const dstart = first("DTSTART");
  if (!dstart) return undefined;
  const start = parseDateTime(dstart);
  if (!start) return undefined;

  let uid: string | undefined;
  if (first("UID")) {
    // UID is kept exactly as written (no trim, no shortening): leading or trailing spaces are part of the identity.
    const rawUid = unescapeText(first("UID")!.value);
    if (!rawUid.trim() || rawUid.length > MAX_UID || /[\x00-\x1f\x7f]/.test(rawUid)) return undefined;
    uid = rawUid;
  }

  const dtend = first("DTEND"), durationProp = first("DURATION");
  // DTEND and DURATION must not both be present (RFC 5545 §3.6.1).
  if (dtend && durationProp) return undefined;
  const end = dtend ? parseDateTime(dtend) : undefined;
  if (dtend && !end) return undefined;
  if (end) {
    if (end.kind !== start.kind) return undefined;
    // An explicit end must be later than the start in a comparable zone (equal is not a span).
    if (sameComparableZone(start, end) && end.value <= start.value) return undefined;
  }
  let duration: string | undefined;
  if (durationProp) {
    const value = durationProp.value.trim();
    if (!isPositiveDuration(value)) return undefined;
    // A DATE start (all-day) takes a day or week duration only, never hours or minutes.
    if (start.kind === "date" && hasTimePart(value)) return undefined;
    duration = value;
  }

  const repeated = first("RECURRENCE-ID");
  const recurrenceId = repeated ? parseDateTime(repeated) : undefined;
  if (repeated) {
    if (!recurrenceId || recurrenceId.kind !== start.kind) return undefined;
    // An override belongs to a recurring master by UID; without a UID it cannot be attached to anything.
    if (uid === undefined) return undefined;
  }
  let recurrenceRange: string | undefined;
  if (recurrenceId && repeated?.params.RANGE !== undefined) {
    const range = repeated.params.RANGE.toUpperCase();
    if (range !== "THISANDFUTURE") return undefined;
    recurrenceRange = range;
  }

  const sequenceProp = first("SEQUENCE");
  let sequence: number | undefined;
  if (sequenceProp) {
    const text = sequenceProp.value.trim();
    if (!/^\d{1,10}$/.test(text) || Number(text) > 2_147_483_647) return undefined;
    sequence = Number(text);
  }

  const summary = textOf("SUMMARY", LIMITS.summary) ?? "";
  const description = textOf("DESCRIPTION", LIMITS.description);
  const location = textOf("LOCATION", LIMITS.location);
  const url = first("URL") ? limitText(first("URL")!.value.trim(), LIMITS.url) : undefined;
  // RRULE is a semantic recurrence rule, not display text: it is kept whole (up to 4096 characters) or the event is
  // refused — never shortened into a different rule.
  let recurrence: string | undefined;
  if (first("RRULE")) {
    const raw = unescapeText(first("RRULE")!.value.trim());
    if (!raw || raw.length > MAX_RRULE || /[\r\n]/.test(raw) || !/^FREQ=[A-Z]+(?:;|$)/.test(raw)) return undefined;
    recurrence = raw;
  }
  const datesOf = (name: string) => (props[name] ?? []).flatMap((prop) => prop.value.split(",").map((value) => parseDateTime({ ...prop, value })));
  const except = datesOf("EXDATE"), extra = datesOf("RDATE");
  const exceptDates = except.filter((date) => date !== undefined), extraDates = extra.filter((date) => date !== undefined);
  const status = textOf("STATUS", LIMITS.text);
  const organizer = textOf("ORGANIZER", LIMITS.text);
  const transparency = textOf("TRANSP", LIMITS.text);
  const changed = first("LAST-MODIFIED") && parseDateTime(first("LAST-MODIFIED")!), modified = changed?.utc ? changed : undefined;
  const attendees = (props.ATTENDEE ?? []).map((prop) => limitText(prop.value.trim(), LIMITS.text)).filter(Boolean);
  const declinedBy = (props.ATTENDEE ?? []).filter(({ params }) => params.PARTSTAT?.toUpperCase() === "DECLINED").map(({ value }) => limitText(value.trim(), LIMITS.text).replace(/^mailto:/i, "").toLowerCase()).filter(Boolean);

  return {
    ...(uid !== undefined && { uid }),
    summary,
    ...(description && { description }),
    ...(location && { location }),
    ...(url && { url }),
    start,
    ...(end && { end }),
    allDay: start.kind === "date",
    ...(duration !== undefined && { duration }),
    ...(recurrence && { recurrence }),
    ...(recurrenceId && { recurrenceId }),
    ...(recurrenceRange && { recurrenceRange }),
    ...(exceptDates.length > 0 && { exceptDates }),
    ...(extraDates.length > 0 && { extraDates }),
    ...(exceptDates.length + extraDates.length < except.length + extra.length && { unreadDates: true }),
    ...(status && { status }),
    ...(sequence !== undefined && { sequence }),
    ...(organizer && { organizer }),
    ...(attendees.length > 0 && { attendees }),
    ...(declinedBy.length > 0 && { declinedBy }),
    ...(transparency && { transparency }),
    ...(modified && { modified }),
  };
}

/** Of one event or task. More than that nobody has set by hand. */
export const MOST_ALARMS = 10;
/**
 * Undefined for one that does not ring at a time: a mail, one that was switched off, one of a place, or one that is damaged. That costs nothing but the alarm.
 */
export function buildAlarm(props: Record<string, Prop[]>): IcsAlarm | undefined {
  const [trigger] = props.TRIGGER ?? [], action = props.ACTION?.[0]?.value.trim().toUpperCase();
  if (!trigger || trigger.invalid || props["X-APPLE-PROXIMITY"] || (action !== "DISPLAY" && action !== "AUDIO")) return undefined;
  if (trigger.params.VALUE?.toUpperCase() === "DATE-TIME") { const at = parseDateTime(trigger); return at?.utc ? { at } : undefined; }
  const [, sign, length] = /^([+-])?(P.+)$/.exec(trigger.value.trim().toUpperCase()) ?? [], found = /^P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/.exec(length ?? "");
  if (!found) return undefined;
  const [weeks = 0, days = 0, hours = 0, minutes = 0, seconds = 0] = found.slice(1).map((part) => Number(part ?? 0)), ms = ((((weeks * 7 + days) * 24 + hours) * 60 + minutes) * 60 + seconds) * 1000;
  return Number.isSafeInteger(ms) ? { after: sign === "-" && ms ? -ms : ms, of: trigger.params.RELATED?.toUpperCase() === "END" ? "end" : "start" } : undefined;
}

const SKIPPED_TITLE = 100;
/** Says which event it is that could not be read, as far as its lines tell. */
export function skippedOf(props: Record<string, Prop[]>): SkippedEvent {
  const [start] = props.DTSTART ?? [], date = start && parseDateTime(start)?.value.slice(0, 10);
  const title = limitText(limitText(unescapeText(props.SUMMARY?.[0]?.value ?? ""), LIMITS.summary).replace(/[\s\x00-\x1f\x7f]+/g, " ").trim(), SKIPPED_TITLE);
  return { uid: unescapeText(props.UID?.[0]?.value ?? "").slice(0, MAX_UID), ...(title && { title }), ...(date && { date }) };
}

/** Disallowed raw control characters in a VTODO property value (C0 controls except tab; CR/LF cannot appear in one line). */
const CONTROL_CHARS = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/;
const TODO_STATUS = new Set(["NEEDS-ACTION", "IN-PROCESS", "COMPLETED", "CANCELLED"]);
const RRULE_FREQ = new Set(["SECONDLY", "MINUTELY", "HOURLY", "DAILY", "WEEKLY", "MONTHLY", "YEARLY"]);
const RRULE_WEEKDAYS = new Set(["MO", "TU", "WE", "TH", "FR", "SA", "SU"]);

function listInRange(value: string, min: number, max: number, skipZero = false): boolean {
  return value.split(",").every((part) => {
    if (!/^[+-]?\d{1,4}$/.test(part)) return false;
    const n = Number(part);
    return n >= min && n <= max && !(skipZero && n === 0);
  });
}

function byDayToken(token: string): boolean {
  const match = /^([+-]?\d{1,2})?(MO|TU|WE|TH|FR|SA|SU)$/.exec(token.toUpperCase());
  if (!match) return false;
  if (match[1] === undefined) return true;
  const n = Number(match[1]);
  return n !== 0 && Math.abs(n) <= 53;
}

/** UNTIL is a compact DATE (YYYYMMDD) or DATE-TIME (YYYYMMDDTHHMMSS with optional Z); its date and time must exist. */
function validUntil(value: string): boolean {
  const match = /^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})Z?)?$/.exec(value);
  if (!match) return false;
  const year = Number(match[1]), month = Number(match[2]), day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1 || day > daysInMonth(year, month)) return false;
  if (match[4] !== undefined && (Number(match[4]) > 23 || Number(match[5]) > 59 || Number(match[6]) > 60)) return false;
  return true;
}

/**
 * RRULE is kept as written and not expanded, but its parts must have a known RFC 5545 shape: one FREQ, no repeated part
 * name (X- parts are allowed), COUNT and UNTIL not both, and every value in range.
 */
function validRecurrenceRule(raw: string): boolean {
  let freq = false, count = false, until = false;
  const seen = new Set<string>();
  for (const part of raw.split(";")) {
    const eq = part.indexOf("=");
    if (eq <= 0 || eq === part.length - 1) return false;
    const name = part.slice(0, eq).toUpperCase(), value = part.slice(eq + 1);
    if (!name.startsWith("X-")) {
      if (seen.has(name)) return false;
      seen.add(name);
    }
    switch (name) {
      case "FREQ":
        if (!RRULE_FREQ.has(value.toUpperCase())) return false;
        freq = true;
        break;
      case "UNTIL":
        if (!validUntil(value)) return false;
        until = true;
        break;
      case "COUNT":
        if (!/^\d{1,10}$/.test(value) || Number(value) < 1) return false;
        count = true;
        break;
      case "INTERVAL":
        if (!/^\d{1,10}$/.test(value) || Number(value) < 1) return false;
        break;
      case "BYSECOND":
        if (!listInRange(value, 0, 60)) return false;
        break;
      case "BYMINUTE":
        if (!listInRange(value, 0, 59)) return false;
        break;
      case "BYHOUR":
        if (!listInRange(value, 0, 23)) return false;
        break;
      case "BYMONTHDAY":
        if (!listInRange(value, -31, 31, true)) return false;
        break;
      case "BYYEARDAY":
        if (!listInRange(value, -366, 366, true)) return false;
        break;
      case "BYWEEKNO":
        if (!listInRange(value, -53, 53, true)) return false;
        break;
      case "BYMONTH":
        if (!listInRange(value, 1, 12)) return false;
        break;
      case "BYSETPOS":
        if (!listInRange(value, -366, 366, true)) return false;
        break;
      case "BYDAY":
        if (!value.split(",").every(byDayToken)) return false;
        break;
      case "WKST":
        if (!RRULE_WEEKDAYS.has(value.toUpperCase())) return false;
        break;
      default:
        if (!/^X-[A-Z0-9-]+$/.test(name)) return false;
    }
  }
  return freq && !(count && until);
}

/**
 * Parses one VTODO's properties into a task, or returns `undefined` when the task is malformed. Like a VEVENT, a
 * malformed VTODO is skipped and counted; it never becomes a half-filled task. A task needs no DTSTART, only fields
 * that are present are checked strictly.
 */
function buildTodo(props: Record<string, Prop[]>): IcsTodo | undefined {
  for (const name of TODO_SINGLETONS) {
    if ((props[name]?.length ?? 0) > 1) return undefined;
  }
  // A property with a bare, empty or duplicated parameter, or a raw control character in a value or a parameter, makes
  // the task malformed.
  if (Object.values(props).some((list) => list.some((prop) => prop.invalid || CONTROL_CHARS.test(prop.value) ||
      Object.entries(prop.params).some(([key, value]) => CONTROL_CHARS.test(key) || CONTROL_CHARS.test(value))))) return undefined;
  const first = (name: string) => props[name]?.[0];
  const textOf = (name: string, max: number) => {
    const prop = first(name);
    return prop ? limitText(unescapeText(prop.value.trim()), max) : undefined;
  };

  let uid: string | undefined;
  if (first("UID")) {
    // UID is kept exactly as written (no trim, no shortening): leading or trailing spaces are part of the identity.
    const rawUid = unescapeText(first("UID")!.value);
    if (!rawUid.trim() || rawUid.length > MAX_UID || /[\x00-\x1f\x7f]/.test(rawUid)) return undefined;
    uid = rawUid;
  }

  const startProp = first("DTSTART"), dueProp = first("DUE"), completedProp = first("COMPLETED");
  const start = startProp ? parseDateTime(startProp) : undefined;
  if (startProp && !start) return undefined;
  const due = dueProp ? parseDateTime(dueProp) : undefined;
  if (dueProp && !due) return undefined;
  const completed = completedProp ? parseDateTime(completedProp) : undefined;
  if (completedProp && !completed) return undefined;
  // COMPLETED is a UTC date-time (RFC 5545 §3.8.2.1): never a date-only value, a local time or a zoned time.
  if (completed && (completed.kind !== "date-time" || !completed.utc)) return undefined;

  const changed = first("LAST-MODIFIED") && parseDateTime(first("LAST-MODIFIED")!), modified = changed?.utc ? changed : undefined;

  // DUE and DURATION must not both be present (RFC 5545 §3.6.2).
  const durationProp = first("DURATION");
  if (dueProp && durationProp) return undefined;
  let duration: string | undefined;
  if (durationProp) {
    // A DURATION is measured from DTSTART, so it needs one.
    if (!start) return undefined;
    const value = durationProp.value.trim();
    if (!isPositiveDuration(value)) return undefined;
    // A DATE start (all-day) takes a day or week duration only, never hours or minutes.
    if (start.kind === "date" && hasTimePart(value)) return undefined;
    duration = value;
  }
  if (start && due) {
    // DUE has the same value type and time form as DTSTART (a floating time a floating deadline, a UTC time a UTC one,
    // the same TZID) and must not be before it. The RFC wants it later (§3.8.2.3), but Reminders of Apple writes the same
    // time into both, and leaving those out would leave out most tasks with a date.
    if (!sameComparableZone(start, due) || due.value < start.value) return undefined;
  }

  const integerOf = (name: string, max: number, digits: RegExp) => {
    const prop = first(name);
    if (!prop) return { present: false as const };
    const valueKind = prop.params.VALUE?.toUpperCase();
    if (valueKind !== undefined && valueKind !== "INTEGER") return { present: true as const, valid: false as const };
    const text = prop.value.trim();
    if (!digits.test(text) || Number(text) > max) return { present: true as const, valid: false as const };
    return { present: true as const, valid: true as const, value: Number(text) };
  };
  const sequenceValue = integerOf("SEQUENCE", 2_147_483_647, /^\d{1,10}$/);
  if (sequenceValue.present && !sequenceValue.valid) return undefined;
  const priorityValue = integerOf("PRIORITY", 9, /^\d{1,2}$/);
  if (priorityValue.present && !priorityValue.valid) return undefined;
  const percentValue = integerOf("PERCENT-COMPLETE", 100, /^\d{1,3}$/);
  if (percentValue.present && !percentValue.valid) return undefined;

  const summary = textOf("SUMMARY", LIMITS.summary) ?? "";
  const description = textOf("DESCRIPTION", LIMITS.description);
  const url = first("URL") ? limitText(first("URL")!.value.trim(), LIMITS.url) : undefined;
  // RRULE is a semantic recurrence rule, not display text: it is kept whole (up to 4096 characters), its parts must have
  // a known RFC 5545 shape, or the task is refused — never shortened into a different rule.
  let recurrence: string | undefined;
  if (first("RRULE")) {
    const raw = unescapeText(first("RRULE")!.value.trim());
    if (!raw || raw.length > MAX_RRULE || /[\r\n]/.test(raw) || !validRecurrenceRule(raw)) return undefined;
    recurrence = raw;
  }
  const statusProp = first("STATUS");
  let status: string | undefined;
  if (statusProp) {
    const text = statusProp.value.trim();
    if (!TODO_STATUS.has(text.toUpperCase()) || text.length > LIMITS.text) return undefined;
    status = text;
  }

  const repeated = first("RECURRENCE-ID");
  const recurrenceId = repeated ? parseDateTime(repeated) : undefined;
  if (repeated) {
    if (!recurrenceId) return undefined;
    // An override belongs to a recurring master by UID; without one it cannot be attached to anything.
    if (uid === undefined) return undefined;
    if (start && recurrenceId.kind !== start.kind) return undefined;
  }
  let recurrenceRange: string | undefined;
  if (recurrenceId && repeated?.params.RANGE !== undefined) {
    const range = repeated.params.RANGE.toUpperCase();
    if (range !== "THISANDFUTURE") return undefined;
    recurrenceRange = range;
  }

  return {
    ...(uid !== undefined && { uid }),
    summary,
    ...(description && { description }),
    ...(url && { url }),
    ...(start && { start }),
    ...(due && { due }),
    ...(duration !== undefined && { duration }),
    ...(completed && { completed }),
    ...(modified && { modified }),
    ...(status && { status }),
    ...(priorityValue.present && priorityValue.valid && { priority: priorityValue.value }),
    ...(percentValue.present && percentValue.valid && { percentComplete: percentValue.value }),
    ...(recurrence && { recurrence }),
    ...(recurrenceId && { recurrenceId }),
    ...(recurrenceRange && { recurrenceRange }),
    ...(sequenceValue.present && sequenceValue.valid && { sequence: sequenceValue.value }),
  };
}

/**
 * Parses an ICS calendar text (`BEGIN:VCALENDAR` … `END:VCALENDAR`) into its VEVENTs and VTODOs.
 *
 * Throws `IcsParseError` when the text is not a single well-formed calendar (missing or mismatched BEGIN/END, a VEVENT
 * outside VCALENDAR, a component inside VEVENT other than VALARM, a property outside a component, a second calendar),
 * is larger than 5 MB, or has more than 5000 VEVENT or 5000 VTODO starts. A VEVENT with malformed fields (bad or missing DTSTART,
 * impossible date, inconsistent VALUE/TZID, duplicate single property, DTEND with DURATION, DTEND before DTSTART,
 * unreadable RECURRENCE-ID, negative SEQUENCE, overlong UID, …) is skipped and counted in `skippedEvents`. A VTODO with
 * malformed fields (bad date, DUE with DURATION, DURATION without DTSTART, DUE of another value type or time form or
 * before DTSTART, a COMPLETED that is not a UTC date-time, STATUS outside NEEDS-ACTION/IN-PROCESS/COMPLETED/CANCELLED,
 * PRIORITY over 9, PERCENT-COMPLETE over 100 or a non-INTEGER VALUE, an RRULE part outside RFC 5545 (repeated part,
 * COUNT with UNTIL, impossible UNTIL), a RECURRENCE-ID without UID, a raw control character in a value or parameter,
 * duplicate single property, overlong UID, …) is skipped and counted in `skippedTodos`.
 */
export function parseIcs(text: string): IcsCalendar {
  if (typeof text !== "string") throw new IcsParseError("The calendar must be text.");
  if (Buffer.byteLength(text, "utf8") > MAX_INPUT_BYTES) throw new IcsParseError("The calendar is larger than 5 MB.");
  const source = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  const lines = unfoldLines(source);

  let calendarName: string | undefined;
  let sawCalendar = false;
  let closedCalendar = false;
  const events: IcsEvent[] = [];
  let skippedEvents = 0;
  const skipped: SkippedEvent[] = [];
  const todos: IcsTodo[] = [];
  let skippedTodos = 0;
  const stack: string[] = [];
  let current: Record<string, Prop[]> | undefined;
  let currentTodo: Record<string, Prop[]> | undefined;
  let alarm: Record<string, Prop[]> | undefined;
  let alarms: IcsAlarm[] = [];

  for (const line of lines) {
    if (!line.trim()) continue;
    const prop = parseProperty(line);
    if (!prop) throw new IcsParseError("A content line has no name:value form.");
    const top = stack[stack.length - 1];

    if (prop.name === "BEGIN") {
      const component = prop.value.trim().toUpperCase();
      if (!component) throw new IcsParseError("BEGIN has no component name.");
      if (component === "VCALENDAR") {
        if (stack.length > 0 || sawCalendar) throw new IcsParseError("The text must hold exactly one VCALENDAR.");
        sawCalendar = true;
      } else if (component === "VEVENT") {
        // Count every VEVENT start (even an invalidly nested one) against the cap.
        if (events.length + skippedEvents >= MAX_EVENTS) throw new IcsParseError(`The calendar has more than ${MAX_EVENTS} events.`);
        if (top !== "VCALENDAR") throw new IcsParseError("A VEVENT must be directly inside VCALENDAR.");
        if (current) throw new IcsParseError("A VEVENT cannot be nested in another VEVENT.");
        current = {};
        alarms = [];
      } else if (component === "VTODO") {
        // Count every VTODO start (even an invalidly nested one) against the cap.
        if (todos.length + skippedTodos >= MAX_TODOS) throw new IcsParseError(`The calendar has more than ${MAX_TODOS} tasks.`);
        if (top !== "VCALENDAR") throw new IcsParseError("A VTODO must be directly inside VCALENDAR.");
        if (current || currentTodo) throw new IcsParseError("A VTODO cannot be nested in another component.");
        currentTodo = {};
        alarms = [];
      } else if (component === "VALARM") {
        if (top !== "VEVENT" && top !== "VTODO") throw new IcsParseError("A VALARM must be inside a VEVENT or VTODO.");
        alarm = {};
      } else if (top === "VEVENT" || top === "VTODO") {
        throw new IcsParseError(`${component} is not allowed inside a ${top}.`);
      } else if (top === undefined) {
        throw new IcsParseError(`${component} appears outside VCALENDAR.`);
      }
      stack.push(component);
      continue;
    }

    if (prop.name === "END") {
      const component = prop.value.trim().toUpperCase();
      if (stack.length === 0) throw new IcsParseError(`END:${component} has no matching BEGIN.`);
      if (top !== component) throw new IcsParseError(`END:${component} does not match BEGIN:${top}.`);
      stack.pop();
      if (component === "VALARM" && alarm) {
        const one = buildAlarm(alarm);
        if (one && alarms.length < MOST_ALARMS) alarms.push(one);
        alarm = undefined;
      }
      if (component === "VEVENT" && current) {
        const event = buildEvent(current);
        if (event) events.push({ ...event, ...(alarms.length > 0 && { alarms }) });
        else {
          skippedEvents += 1;
          skipped.push(skippedOf(current));
        }
        current = undefined;
      }
      if (component === "VTODO" && currentTodo) {
        const todo = buildTodo(currentTodo);
        currentTodo = undefined;
        if (todo) todos.push({ ...todo, ...(alarms.length > 0 && { alarms }) });
        else skippedTodos += 1;
      }
      if (component === "VCALENDAR") closedCalendar = true;
      continue;
    }

    if (top === undefined) throw new IcsParseError("A property appears outside a component.");
    if (top === "VCALENDAR") {
      if (prop.name === "X-WR-CALNAME" && calendarName === undefined) {
        calendarName = limitText(unescapeText(prop.value.trim()), LIMITS.text) || undefined;
      }
      continue;
    }
    if (top === "VEVENT" && current) {
      // Only the VEVENT's own properties; a nested VALARM's DESCRIPTION or SUMMARY is not the event's.
      (current[prop.name] ??= []).push(prop);
      continue;
    }
    if (top === "VTODO" && currentTodo) {
      // Only the VTODO's own properties; a nested VALARM's DESCRIPTION or SUMMARY is not the task's.
      (currentTodo[prop.name] ??= []).push(prop);
      continue;
    }
    if (top === "VALARM" && alarm) (alarm[prop.name] ??= []).push(prop);
    // Properties of VTIMEZONE and other components are ignored.
  }

  if (stack.length > 0) throw new IcsParseError(`Missing END:${stack[stack.length - 1]}.`);
  if (!sawCalendar) throw new IcsParseError("The text is not an ICS calendar (no BEGIN:VCALENDAR).");
  if (!closedCalendar) throw new IcsParseError("Missing END:VCALENDAR.");
  return { ...(calendarName !== undefined && { name: calendarName }), events, skippedEvents, ...(skipped.length > 0 && { skipped }), todos, skippedTodos };
}
