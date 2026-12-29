// Read-only ICS calendar feeds — RFC 5545 parsing (#143, first slice).
//
// This file only turns an ICS subscription text into events. It does not fetch anything, write records, expand
// recurring events or turn a TZID into an UTC offset (no VTIMEZONE arithmetic); the date-time of an event with a
// TZID is kept as the local wall time it was written with, together with the zone id. Syncing, the conflict rule and
// the Settings screen come in later slices of #143.

export interface IcsDateTime {
  /** `YYYY-MM-DD` for a date, `YYYY-MM-DDTHH:MM:SS` for a date-time, as written (without `Z`). */
  value: string;
  kind: "date" | "date-time";
  /** True when the date-time ended with `Z` (UTC). */
  utc: boolean;
  /** The TZID parameter when present. The value is that zone's wall time; this module computes no offset. */
  timeZone?: string;
}

export interface IcsEvent {
  /** UID as written. Some feeds leave it out; the event is kept then. */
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
  status?: string;
  sequence?: number;
  organizer?: string;
  attendees?: string[];
  /** TRANSP as written (OPAQUE / TRANSPARENT). */
  transparency?: string;
}

export interface IcsCalendar {
  /** X-WR-CALNAME when the feed names itself. */
  name?: string;
  events: IcsEvent[];
  /** VEVENT blocks that could not be used (no usable DTSTART), counted rather than failing the whole feed. */
  skippedEvents: number;
}

export class IcsParseError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "IcsParseError";
  }
}

const MAX_INPUT_BYTES = 5 * 1024 * 1024;
const MAX_EVENTS = 5000;
const LIMITS = { summary: 2000, description: 20_000, location: 1000, url: 2000, text: 1000 } as const;

interface Prop {
  name: string;
  params: Record<string, string>;
  value: string;
}

/** Replaces `\n`, `\,`, `\;` and `\\` in a TEXT value. */
function unescapeText(value: string): string {
  return value.replace(/\\([\\,;nN])/g, (_, ch: string) => (ch === "n" || ch === "N" ? "\n" : ch));
}

function limitText(value: string, max: number): string {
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

function parseProperty(line: string): Prop | undefined {
  const split = splitContentLine(line);
  if (!split) return undefined;
  const [name, ...rawParams] = splitOutsideQuotes(split.left, ";");
  if (!name) return undefined;
  const params: Record<string, string> = {};
  for (const raw of rawParams) {
    const eq = raw.indexOf("=");
    if (eq <= 0) continue;
    params[raw.slice(0, eq).trim().toUpperCase()] = unquote(raw.slice(eq + 1));
  }
  return { name: name.trim().toUpperCase(), params, value: split.value };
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

function parseDateTime(prop: Prop): IcsDateTime | undefined {
  const raw = prop.value.trim();
  const match = DATE_VALUE.exec(raw);
  if (!match) return undefined;
  const [, year, month, day, hour, minute, second, z] = match;
  const m = Number(month), d = Number(day);
  if (m < 1 || m > 12 || d < 1 || d > 31) return undefined;
  if (hour === undefined) {
    if (prop.params.VALUE === "DATE-TIME") return undefined;
    return { value: `${year}-${month}-${day}`, kind: "date", utc: false };
  }
  const hh = Number(hour), mm = Number(minute), ss = Number(second);
  if (hh > 23 || mm > 59 || ss > 60) return undefined;
  const timeZone = prop.params.TZID ? limitText(prop.params.TZID, 200) : undefined;
  return {
    value: `${year}-${month}-${day}T${hour}:${minute}:${second}`,
    kind: "date-time",
    utc: Boolean(z),
    ...(timeZone !== undefined && !z && { timeZone }),
  };
}

/**
 * Parses an ICS calendar text (`BEGIN:VCALENDAR` … `END:VCALENDAR`) into its VEVENTs.
 * Throws `IcsParseError` when the text is not a calendar, is larger than 5 MB, or has more than 5000 events.
 * A VEVENT without a usable DTSTART is skipped and counted; the rest of the feed is still returned.
 */
export function parseIcs(text: string): IcsCalendar {
  if (typeof text !== "string") throw new IcsParseError("The calendar must be text.");
  if (Buffer.byteLength(text, "utf8") > MAX_INPUT_BYTES) throw new IcsParseError("The calendar is larger than 5 MB.");
  const lines = unfoldLines(text);

  let calendarName: string | undefined;
  let sawCalendar = false;
  let events: IcsEvent[] = [];
  let skippedEvents = 0;
  const stack: string[] = [];
  let current: Record<string, Prop[]> | undefined;
  let currentHasStart = false;

  const finishEvent = () => {
    if (!current) return;
    if (!currentHasStart) { skippedEvents += 1; current = undefined; return; }
    const first = (name: string) => current?.[name]?.[0];
    const dstart = first("DTSTART");
    const start = dstart ? parseDateTime(dstart) : undefined;
    if (!start) { skippedEvents += 1; current = undefined; return; }
    const textOf = (name: string, max: number = LIMITS.text) => {
      const prop = first(name);
      return prop ? limitText(unescapeText(prop.value.trim()), max) : undefined;
    };
    const dtend = first("DTEND");
    const end = dtend ? parseDateTime(dtend) : undefined;
    const repeated = first("RECURRENCE-ID");
    const sequence = first("SEQUENCE");
    const attendees = (current.ATTENDEE ?? []).map((prop) => limitText(prop.value.trim(), LIMITS.text)).filter(Boolean);
    const event: IcsEvent = {
      ...(textOf("UID") && { uid: textOf("UID") }),
      summary: textOf("SUMMARY", LIMITS.summary) ?? "",
      ...(textOf("DESCRIPTION", LIMITS.description) && { description: textOf("DESCRIPTION", LIMITS.description) }),
      ...(textOf("LOCATION", LIMITS.location) && { location: textOf("LOCATION", LIMITS.location) }),
      ...(first("URL") && { url: limitText(first("URL")!.value.trim(), LIMITS.url) }),
      start,
      ...(end && { end }),
      allDay: start.kind === "date",
      ...(first("DURATION") && { duration: limitText(first("DURATION")!.value.trim(), LIMITS.text) }),
      ...(textOf("RRULE") && { recurrence: textOf("RRULE") }),
      ...(repeated && parseDateTime(repeated) && { recurrenceId: parseDateTime(repeated)! }),
      ...(textOf("STATUS") && { status: textOf("STATUS") }),
      ...(sequence && Number.isInteger(Number(sequence.value.trim())) && { sequence: Number(sequence.value.trim()) }),
      ...(textOf("ORGANIZER") && { organizer: textOf("ORGANIZER") }),
      ...(attendees.length > 0 && { attendees }),
      ...(textOf("TRANSP") && { transparency: textOf("TRANSP") }),
    };
    events.push(event);
    current = undefined;
  };

  for (const line of lines) {
    if (!line.trim()) continue;
    const prop = parseProperty(line);
    if (!prop) continue;
    if (prop.name === "BEGIN") {
      const component = prop.value.trim().toUpperCase();
      stack.push(component);
      if (component === "VCALENDAR") sawCalendar = true;
      if (component === "VEVENT") {
        if (events.length + skippedEvents >= MAX_EVENTS) throw new IcsParseError(`The calendar has more than ${MAX_EVENTS} events.`);
        current = {};
        currentHasStart = false;
      }
      continue;
    }
    if (prop.name === "END") {
      const component = prop.value.trim().toUpperCase();
      if (stack[stack.length - 1] === component) {
        stack.pop();
        if (component === "VEVENT") finishEvent();
      }
      continue;
    }
    if (stack[stack.length - 1] === "VCALENDAR") {
      if (prop.name === "X-WR-CALNAME" && calendarName === undefined) {
        calendarName = limitText(unescapeText(prop.value.trim()), LIMITS.text) || undefined;
      }
      continue;
    }
    if (stack[stack.length - 1] === "VEVENT" && current) {
      // Only the VEVENT's own properties; a nested VALARM's DESCRIPTION or SUMMARY is not the event's.
      if (prop.name === "DTSTART") currentHasStart = true;
      (current[prop.name] ??= []).push(prop);
    }
  }
  if (!sawCalendar) throw new IcsParseError("The text is not an ICS calendar (no BEGIN:VCALENDAR).");
  if (current) finishEvent();
  return { ...(calendarName !== undefined && { name: calendarName }), events, skippedEvents };
}
