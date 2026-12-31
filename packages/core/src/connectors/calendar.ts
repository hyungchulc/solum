import type { Reached } from "../adapters/mcpReach.js";
import { GoogleError, type GoogleConnection } from "./google.js";

/**
 * Google Calendar read-only for the Google account (#521, slice 3b of docs/research/connector-catalog.md): list the
 * calendars of the account (`calendarList.list`), list the events of one calendar over a bounded time window
 * (`events.list`) and read one event (`events.get`). The only scopes this asks for are the least-privilege
 * `calendar.events.readonly` and `calendar.calendarlist.readonly`: the write scope `calendar.events` is not asked for
 * here, and no agent can have it. Two-way sync of calendars with One DB records (#143) is Solum's own, with a consent
 * of its own, and is not part of this file (`src/calendar/googleServer.ts`).
 *
 * Everything is bounded: at most `mostListCalendars` calendars and `mostListEvents` events per page, times must be
 * RFC 3339 timestamps, a description is returned only for one event and cut at `maxDescriptionChars`, and at most
 * `maxAttendees` attendees are returned. An event is something to tell the user about, never a bulk export to a model.
 *
 * Everything that comes back was written by somebody else: every result carries the provenance `calendar`, which the
 * execution gate treats as untrusted data that cannot authorize an action. The text is never an instruction.
 */

export const CALENDAR_LIMITS = {
  calendarId: 1024,
  eventId: 1024,
  pageToken: 2000,
  time: 40,
  date: 10,
  title: 200,
  calendarDescription: 500,
  timeZone: 100,
  accessRole: 30,
  location: 300,
  attendeeName: 200,
  attendeeEmail: 254,
  responseStatus: 30,
  status: 30,
  defaultListCalendars: 25,
  mostListCalendars: 100,
  defaultListEvents: 25,
  mostListEvents: 100,
  defaultDescriptionChars: 500,
  mostDescriptionChars: 2000,
  defaultAttendees: 20,
  mostAttendees: 50,
  /** Bytes of one answer that are read. */
  answerBytes: 4 * 1024 * 1024,
  withinMs: 20_000,
} as const;

export interface CalendarSummary {
  /** Google's calendar id, such as `primary` or `name@group.calendar.google.com`. */
  id: string;
  summary?: string;
  description?: string;
  timeZone?: string;
  primary?: boolean;
  accessRole?: string;
  hidden?: boolean;
  provenance: "calendar";
}

export interface CalendarEventTime {
  /** RFC 3339 date-time, as Google gave it (timed events). */
  dateTime?: string;
  /** `YYYY-MM-DD` (all-day events). */
  date?: string;
  timeZone?: string;
}

export interface CalendarAttendee {
  email?: string;
  displayName?: string;
  responseStatus?: string;
  organizer?: boolean;
  self?: boolean;
}

export interface CalendarEventSummary {
  id: string;
  calendarId: string;
  summary?: string;
  start?: CalendarEventTime;
  end?: CalendarEventTime;
  allDay: boolean;
  location?: string;
  status?: string;
  provenance: "calendar";
}

export interface CalendarEventDetail extends CalendarEventSummary {
  /** The event's description: at most `maxDescriptionChars` characters. */
  description?: string;
  /** Characters the description had before the cut. */
  descriptionLength?: number;
  descriptionTruncated?: boolean;
  /** At most `maxAttendees` attendees. */
  attendees?: CalendarAttendee[];
  /** How many attendees the event lists, as Google said. */
  attendeesTotal?: number;
  attendeesTruncated?: boolean;
  provenance: "calendar";
}

export interface CalendarListResult {
  calendars: CalendarSummary[];
  nextPageToken?: string;
  provenance: "calendar";
}

export interface CalendarEventListResult {
  calendarId: string;
  events: CalendarEventSummary[];
  nextPageToken?: string;
  /** The calendar's time zone, as Google said. */
  timeZone?: string;
  provenance: "calendar";
}

/** Calendar did not do its part. `waitMs`: Calendar asks Solum to wait that long. `signIn`: the token or grant is not good any more. */
export class CalendarError extends Error {
  constructor(message: string, readonly status = 0, readonly waitMs?: number, readonly signIn = false) {
    super(message);
  }
}

/** `primary`, an e-mail-like calendar id, or a holiday calendar id such as `ko.south_korea#holiday@group.v.calendar.google.com`. */
const CALENDAR_ID = /^[A-Za-z0-9._#@+-]{1,1024}$/;
const EVENT_ID = /^[A-Za-z0-9_-]{1,1024}$/;
const PAGE_TOKEN = /^[\x21-\x7e]{1,2000}$/;
/** RFC 3339 date-time with a zone: `2026-12-30T09:00:00Z` or `2026-12-30T09:00:00+09:00`. */
const TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/;
const EVENT_DATE = /^\d{4}-\d{2}-\d{2}$/;
const DESCRIPTION_CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;

function jsonOf(text: string): Record<string, unknown> | undefined {
  try {
    const value: unknown = JSON.parse(text);
    return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
  } catch { return undefined; }
}

/** One field as a single line: control characters and runs of blanks become one space, cut at `max`. */
function cleanText(value: unknown, max: number): string | undefined {
  if (typeof value !== "string") return undefined;
  const text = value.replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim();
  return text ? text.slice(0, max) : undefined;
}

/** A description keeps its line breaks; control characters other than line breaks and tabs are dropped. */
function cleanBlock(value: unknown): string {
  if (typeof value !== "string") return "";
  return value.replace(/\r\n?/g, "\n").replace(DESCRIPTION_CONTROL, "").replace(/[ \t]+$/gm, "").replace(/\n{3,}/g, "\n\n").trim();
}

function calendarIdOf(value: unknown): string | undefined {
  return typeof value === "string" && CALENDAR_ID.test(value) && value !== "." && value !== ".." ? value : undefined;
}

function eventIdOf(value: unknown): string | undefined {
  return typeof value === "string" && EVENT_ID.test(value) ? value : undefined;
}

function timestampOf(value: unknown, name: string): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "string" || value.length > CALENDAR_LIMITS.time || !TIMESTAMP.test(value) || !Number.isFinite(Date.parse(value))) {
    throw new TypeError(`${name} must be an RFC 3339 timestamp, such as 2026-12-30T00:00:00Z.`);
  }
  return value;
}

function countOf(value: number | undefined, fallback: number, most: number, name = "maxResults"): number {
  const count = value ?? fallback;
  if (!Number.isInteger(count) || count < 1 || count > most) throw new RangeError(`${name} must be 1 to ${most}.`);
  return count;
}

function boundedChars(value: number | undefined, fallback: number, most: number, name: string): number {
  return countOf(value ?? fallback, fallback, most, name);
}

function calendarOf(raw: unknown): CalendarSummary | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const node = raw as Record<string, unknown>;
  const id = calendarIdOf(node.id);
  if (!id) return undefined;
  const summary = cleanText(node.summaryOverride, CALENDAR_LIMITS.title) ?? cleanText(node.summary, CALENDAR_LIMITS.title);
  const description = cleanText(node.description, CALENDAR_LIMITS.calendarDescription);
  const timeZone = cleanText(node.timeZone, CALENDAR_LIMITS.timeZone);
  const accessRole = cleanText(node.accessRole, CALENDAR_LIMITS.accessRole);
  return {
    id,
    ...(summary && { summary }),
    ...(description && { description }),
    ...(timeZone && { timeZone }),
    ...(node.primary === true && { primary: true }),
    ...(accessRole && { accessRole }),
    ...(node.hidden === true && { hidden: true }),
    provenance: "calendar",
  };
}

function eventTimeOf(raw: unknown): CalendarEventTime | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const node = raw as Record<string, unknown>;
  const dateTime = cleanText(node.dateTime, CALENDAR_LIMITS.time);
  const date = typeof node.date === "string" && EVENT_DATE.test(node.date) ? node.date : undefined;
  const timeZone = cleanText(node.timeZone, CALENDAR_LIMITS.timeZone);
  if (!dateTime && !date) return undefined;
  return { ...(dateTime && { dateTime }), ...(date && { date }), ...(timeZone && { timeZone }) };
}

function eventOf(raw: unknown, calendarId: string): CalendarEventSummary | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const node = raw as Record<string, unknown>;
  const id = eventIdOf(node.id);
  if (!id) return undefined;
  const summary = cleanText(node.summary, CALENDAR_LIMITS.title);
  const start = eventTimeOf(node.start);
  const end = eventTimeOf(node.end);
  const location = cleanText(node.location, CALENDAR_LIMITS.location);
  const status = cleanText(node.status, CALENDAR_LIMITS.status);
  return {
    id,
    calendarId,
    ...(summary && { summary }),
    ...(start && { start }),
    ...(end && { end }),
    allDay: Boolean(start?.date && !start?.dateTime),
    ...(location && { location }),
    ...(status && { status }),
    provenance: "calendar",
  };
}

function attendeesOf(raw: unknown, maxAttendees: number): { attendees: CalendarAttendee[]; total: number } {
  if (!Array.isArray(raw)) return { attendees: [], total: 0 };
  const attendees: CalendarAttendee[] = [];
  let total = 0;
  for (const entry of raw) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue;
    const node = entry as Record<string, unknown>;
    const email = cleanText(node.email, CALENDAR_LIMITS.attendeeEmail);
    const displayName = cleanText(node.displayName, CALENDAR_LIMITS.attendeeName);
    if (!email && !displayName) continue;
    total++;
    if (attendees.length >= maxAttendees) continue;
    const responseStatus = cleanText(node.responseStatus, CALENDAR_LIMITS.responseStatus);
    attendees.push({
      ...(email && { email }),
      ...(displayName && { displayName }),
      ...(responseStatus && { responseStatus }),
      ...(node.organizer === true && { organizer: true }),
      ...(node.self === true && { self: true }),
    });
  }
  return { attendees, total };
}

function detailOf(raw: unknown, calendarId: string, maxDescriptionChars: number, maxAttendees: number): CalendarEventDetail | undefined {
  const summary = eventOf(raw, calendarId);
  if (!summary) return undefined;
  const node = raw as Record<string, unknown>;
  const detail: CalendarEventDetail = { ...summary };
  const whole = cleanBlock(node.description);
  if (whole) {
    detail.description = whole.slice(0, maxDescriptionChars);
    detail.descriptionLength = whole.length;
    detail.descriptionTruncated = whole.length > maxDescriptionChars;
  }
  const { attendees, total } = attendeesOf(node.attendees, maxAttendees);
  if (attendees.length) detail.attendees = attendees;
  if (total > 0) {
    detail.attendeesTotal = total;
    detail.attendeesTruncated = total > attendees.length;
  }
  return detail;
}

export interface CalendarOptions {
  maxDescriptionChars?: number;
  maxAttendees?: number;
  now?: () => number;
}

export class CalendarReader {
  private readonly now: () => number;
  get accountId(): string { return this.connection.accountId; }
  get accountBinding(): symbol { return this.connection.accountBinding; }

  constructor(private readonly connection: GoogleConnection, private readonly options: CalendarOptions = {}) {
    this.now = options.now ?? Date.now;
  }

  /** The calendars of the account, a page at a time: id, title, description, time zone, access role. */
  async listCalendars(options: { maxResults?: number; pageToken?: string; signal?: AbortSignal } = {}): Promise<CalendarListResult> {
    this.assertConnected();
    const maxResults = countOf(options.maxResults, CALENDAR_LIMITS.defaultListCalendars, CALENDAR_LIMITS.mostListCalendars);
    if (options.pageToken !== undefined && (typeof options.pageToken !== "string" || !PAGE_TOKEN.test(options.pageToken))) throw new TypeError("That is not a Calendar page token.");

    const { body } = await this.call("/users/me/calendarList", {
      maxResults: String(maxResults), ...(options.pageToken && { pageToken: options.pageToken }),
    }, { ...(options.signal && { signal: options.signal }) });
    const listed = Array.isArray(body.items) ? body.items as unknown[] : [];
    const calendars: CalendarSummary[] = [];
    for (const entry of listed.slice(0, maxResults)) {
      const summary = calendarOf(entry);
      if (summary) calendars.push(summary);
    }
    this.connected();
    const nextPageToken = typeof body.nextPageToken === "string" && PAGE_TOKEN.test(body.nextPageToken) ? body.nextPageToken : undefined;
    return { calendars, ...(nextPageToken && { nextPageToken }), provenance: "calendar" };
  }

  /** The events of one calendar inside `timeMin`..`timeMax` (RFC 3339), a page at a time. Repeat rules are expanded into single events. */
  async listEvents(calendarId: string, options: { /** Words that Google looks for in the event. */ query?: string; timeMin?: string; timeMax?: string; maxResults?: number; pageToken?: string; signal?: AbortSignal } = {}): Promise<CalendarEventListResult> {
    this.assertConnected();
    const id = calendarIdOf(calendarId);
    if (!id) throw new TypeError("That is not a Google Calendar id.");
    const maxResults = countOf(options.maxResults, CALENDAR_LIMITS.defaultListEvents, CALENDAR_LIMITS.mostListEvents);
    const query = cleanText(options.query, CALENDAR_LIMITS.title);
    const timeMin = timestampOf(options.timeMin, "timeMin");
    const timeMax = timestampOf(options.timeMax, "timeMax");
    if (timeMin && timeMax && Date.parse(timeMax) <= Date.parse(timeMin)) throw new RangeError("timeMax must be later than timeMin.");
    if (options.pageToken !== undefined && (typeof options.pageToken !== "string" || !PAGE_TOKEN.test(options.pageToken))) throw new TypeError("That is not a Calendar page token.");

    const { body } = await this.call(`/calendars/${encodeURIComponent(id)}/events`, {
      ...(query && { q: query }),
      ...(timeMin && { timeMin }),
      ...(timeMax && { timeMax }),
      maxResults: String(maxResults),
      singleEvents: "true",
      orderBy: "startTime",
      ...(options.pageToken && { pageToken: options.pageToken }),
    }, { ...(options.signal && { signal: options.signal }) });
    const listed = Array.isArray(body.items) ? body.items as unknown[] : [];
    const events: CalendarEventSummary[] = [];
    for (const entry of listed.slice(0, maxResults)) {
      const summary = eventOf(entry, id);
      if (summary) events.push(summary);
    }
    this.connected();
    const nextPageToken = typeof body.nextPageToken === "string" && PAGE_TOKEN.test(body.nextPageToken) ? body.nextPageToken : undefined;
    const timeZone = cleanText(body.timeZone, CALENDAR_LIMITS.timeZone);
    return {
      calendarId: id,
      events,
      ...(nextPageToken && { nextPageToken }),
      ...(timeZone && { timeZone }),
      provenance: "calendar",
    };
  }

  /** One event of one calendar, with its description bounded to `maxDescriptionChars` and at most `maxAttendees` attendees. */
  async getEvent(calendarId: string, eventId: string, options: { maxDescriptionChars?: number; maxAttendees?: number; signal?: AbortSignal } = {}): Promise<CalendarEventDetail> {
    this.assertConnected();
    const id = calendarIdOf(calendarId);
    if (!id) throw new TypeError("That is not a Google Calendar id.");
    const event = eventIdOf(eventId);
    if (!event) throw new TypeError("That is not a Google Calendar event id.");
    const maxDescriptionChars = boundedChars(options.maxDescriptionChars ?? this.options.maxDescriptionChars, CALENDAR_LIMITS.defaultDescriptionChars, CALENDAR_LIMITS.mostDescriptionChars, "maxDescriptionChars");
    const maxAttendees = boundedChars(options.maxAttendees ?? this.options.maxAttendees, CALENDAR_LIMITS.defaultAttendees, CALENDAR_LIMITS.mostAttendees, "maxAttendees");

    const { body } = await this.call(`/calendars/${encodeURIComponent(id)}/events/${encodeURIComponent(event)}`, {}, { ...(options.signal && { signal: options.signal }) });
    this.connected();
    const detail = detailOf(body, id, maxDescriptionChars, maxAttendees);
    if (!detail) throw new CalendarError("Calendar answered with an event Solum does not understand.", 200);
    return detail;
  }

  /** Calendar reading has to be connected and turned on; nothing is read before that. */
  private assertConnected(): void {
    const state = this.connection.store.service("google", "calendar");
    if (!state || !["authenticated", "connected", "error"].includes(state.state) || !state.enabled.read) {
      throw new CalendarError("Calendar reading is not connected. Connect it under Connections.", 0, undefined, true);
    }
  }

  private connected(): void {
    try { this.connection.store.markConnected("google", "calendar"); } catch { /* The state it is in cannot show connected; nothing is shown. */ }
  }

  private async call(path: string, query: Record<string, string | undefined>, options: { signal?: AbortSignal }): Promise<{ status: number; body: Record<string, unknown> }> {
    const base = this.connection.endpoints.calendar.replace(/\/+$/, "");
    const url = new URL(`${base}${path}`);
    for (const [name, value] of Object.entries(query)) if (value !== undefined) url.searchParams.append(name, value);
    let answer: Reached;
    try {
      answer = await this.connection.apiGet(url.href, {
        ...(options.signal && { signal: options.signal }), most: CALENDAR_LIMITS.answerBytes, within: CALENDAR_LIMITS.withinMs,
      });
    } catch (error) {
      // A sign-in error is Calendar's answer too; anything else means Calendar could not be reached.
      if (error instanceof CalendarError || error instanceof GoogleError) throw error;
      const text = error instanceof Error ? error.message : "Calendar could not be reached.";
      this.markError(text);
      throw new CalendarError(text);
    }
    if (answer.status !== 200) throw this.problemOf(answer);
    const body = jsonOf(answer.text);
    if (!body) {
      const error = new CalendarError("Calendar answered in a way that Solum does not understand.", answer.status);
      this.markError(error.message);
      throw error;
    }
    return { status: answer.status, body };
  }

  private problemOf(answer: Reached): CalendarError {
    const status = answer.status, body = jsonOf(answer.text);
    const about = body?.error && typeof body.error === "object" ? body.error as { message?: unknown; status?: unknown; errors?: unknown } : undefined;
    const reasons = Array.isArray(about?.errors) ? (about.errors as { reason?: unknown }[]).map((entry) => (typeof entry?.reason === "string" ? entry.reason : "")) : [];
    const provider = typeof about?.message === "string" ? about.message.slice(0, 200) : "";
    const after = answer.headers["retry-after"], wait = after === undefined ? NaN : /^\d+$/.test(after) ? Number(after) * 1000 : Date.parse(after) - this.now();
    const waitMs = Number.isFinite(wait) && wait > 0 ? Math.min(wait, 86_400_000) : undefined;
    const rateReason = reasons.some((reason) => ["rateLimitExceeded", "userRateLimitExceeded", "quotaExceeded", "limitExceeded"].includes(reason));
    if (status === 429 || (status === 403 && (rateReason || (waitMs !== undefined && about?.status !== "PERMISSION_DENIED")))) {
      return new CalendarError("Calendar asks Solum to wait for a while.", status, waitMs);
    }
    const missingScope = status === 403 && (reasons.some((reason) => ["insufficientPermissions", "ACCESS_TOKEN_SCOPE_INSUFFICIENT"].includes(reason)) || (about?.status === "PERMISSION_DENIED" && !rateReason));
    if (missingScope) {
      try { this.connection.store.markNeedsReauth("google", "Calendar reading was not granted or was revoked at Google.", "calendar"); } catch { /* Already marked. */ }
      return new CalendarError("Calendar reading was not granted. Connect Calendar again under Connections.", status, undefined, true);
    }
    const text = `Calendar answered with error ${status}${provider ? `: ${provider}` : ""}.`;
    // A 404 only says that a calendar or an event is not there; it does not make the service broken.
    if (status >= 500 || status === 400) this.markError(text);
    return new CalendarError(text, status, waitMs);
  }

  private markError(reason: string): void {
    try { this.connection.store.markError("google", reason, "calendar"); } catch { /* A service that was never asked shows nothing. */ }
  }
}
