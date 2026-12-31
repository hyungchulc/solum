import type { OneDb } from "../db/oneDb.js";
import type { Reached } from "../adapters/mcpReach.js";
import { GoogleError, GoogleLocked, GoogleSignInNeeded, type GoogleConnection } from "../connectors/google.js";
import { scopeStringsFor, type ConnectorCapability } from "../connectors/registry.js";
import { textOf, told } from "../texts.js";
import { alarmText, ringsOfTask } from "./alarms.js";
import { alarmsIn } from "./alarmTimes.js";
import { begins, copyOf, isHalfway, ownOf, plainOne, recurrenceOf, sameRow, shapeOf, startAt, windowOf, type Event, type Reminder, type RowShape, type When } from "./googleRows.js";
import { parseIcs, type IcsCalendar, type IcsDateTime, type IcsEvent } from "./ics.js";
import { atOf, clean, compact, escapeText, notTaken, pathFor, zoneOf } from "./icsText.js";
import { CalendarError, digest, type CalendarServer, type Change, type FoundCalendar, type KnownFiles } from "./provider.js";
import { dayOf, knownZone, momentOf, wallAt } from "./recurrence.js";
import { alarmForm, guestsIn, sameFile } from "./rows.js";

/** What Google's own ids of tasks are here, and what Google has no field for. Google gives a new task its id itself, so one that was made here is known by this. */
export const GOOGLE_TASK_TABLES = `
CREATE TABLE IF NOT EXISTS calendar_google_tasks (
  -- The address of the Google account, so that a list that is connected again is the same one.
  account TEXT NOT NULL,
  list TEXT NOT NULL,
  uid TEXT NOT NULL,
  -- Null while a new one is on its way and nobody knows its id. "sent" is then a digest of what it was sent with.
  task TEXT,
  sent TEXT,
  at INTEGER NOT NULL,
  -- The time of day, the priority and the alarms. Google Tasks keeps none of them, so they are only here.
  extra TEXT,
  PRIMARY KEY (account, list, uid)
) WITHOUT ROWID;
`;

/** The addresses of the documented API. They are names here, also in a test with a stand-in server. */
const CALENDARS = "https://www.googleapis.com/calendar/v3/calendars/", LISTS = "https://tasks.googleapis.com/tasks/v1/lists/";
const DAY = 86_400_000, WITHIN_MS = 60_000, MOST_ANSWER = 48 * 1024 * 1024, MOST = 20_000, MOST_PAGES = 400;
/** So many files are asked for one at a time. For more of them, the whole calendar is one question. */
const ALONE = 20;
/** A clock at Google can be behind the one here by this much. */
const CLOCK_MS = 5 * 60_000;

type Service = "calendar" | "tasks";
interface Task { id: string; etag?: string; title?: string; notes?: string; status?: string; due?: string; completed?: string; updated?: string; deleted?: boolean; links?: { link?: string }[] }
interface Extra { due?: { day: string; line: string }; priority?: number; /** For this day, in minutes before the date. */ alarms?: { day: string; minutes: string } }
interface TaskBody { title: string; notes: string; due: string | null; status: "needsAction" | "completed" }
type Row = Record<string, string | number | null>;

const failure = (status: number) => Object.assign(told(CalendarError, "{host} answered with the error {status}.", { host: "Google", status }), { status });
/** What is wrong with the sign-in, in the words of a calendar. A keychain that is locked needs the person there, and nothing at Google. */
function said(error: unknown): unknown {
  if (error instanceof GoogleLocked) return Object.assign(told(CalendarError, textOf(error)!.key), { locked: true as const });
  if (error instanceof GoogleSignInNeeded) return told(CalendarError, "Google is not connected for this any more. Connect it again under Connections.");
  return error instanceof GoogleError ? new CalendarError(error.message) : error;
}
const damaged = () => told(CalendarError, "The server's answer is damaged, so Solum has not used it.");
const text = (value: unknown) => (typeof value === "string" ? value : "");
/** Only what Google writes into an id. Anything else could be another address. */
const isId = (value: unknown): value is string => typeof value === "string" && /^[\w-]{1,1024}$/.test(value);
const lastOf = (path: string) => decodeURIComponent(path.replace(/\/+$/, "").split("/").at(-1) ?? "");
const line = (name: string, value: string) => (value ? [`${name}:${escapeText(clean(value, 50_000))}`] : []);
const stamp = (name: string, value: string | undefined) => (value && !Number.isNaN(Date.parse(value)) ? [`${name}:${compact(Math.floor(Date.parse(value) / 1000) * 1000)}`] : []);
const wrapped = (lines: string[]) => `BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:-//Solum//Google//EN\r\n${lines.join("\r\n")}\r\nEND:VCALENDAR\r\n`;

/** An event that was made here has the id of its record there, without the lines between, because Google takes no others. */
const plainId = (uid: string) => (/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(uid) ? uid.replaceAll("-", "") : uid);
const ownUid = (id: string) => (/^[0-9a-f]{32}$/.test(id) ? id.replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, "$1-$2-$3-$4-$5") : undefined);
const uidOf = ({ id, iCalUID }: Event) => (iCalUID === `${id}@google.com` ? ownUid(id) : undefined) ?? (clean(text(iCalUID), 1000) || id);

/** A time in the zone that Google names. In the hour that comes twice in autumn, only UTC says which one it is. */
function when(name: string, time: When | undefined, row: boolean, whole = false): string[] {
  if (time?.date && /^\d{4}-\d{2}-\d{2}$/.test(time.date)) return [`${name};VALUE=DATE:${time.date.replaceAll("-", "")}`];
  const at = Date.parse(text(time?.dateTime)), zone = text(time?.timeZone).replace(/[^\w/+:-]/g, ""), own = zone ? knownZone(zone) : undefined;
  if (Number.isNaN(at)) return [];
  // A row in a zone that nobody here knows would move with the wrong clock, so it is said to be one that cannot be read.
  if (zone && !own && row) return [`${name};TZID="${zone}":${compact(at).slice(0, -1)}`];
  const wall = own && own !== "UTC" ? wallAt(at, own) : undefined;
  // A row goes on by the time on the wall, whichever of the two hours its first time was in.
  return [wall !== undefined && (whole || momentOf(wall, own!) === at) ? `${name};TZID=${own}:${compact(wall).slice(0, -1)}` : `${name}:${compact(at)}`];
}

/** Only read there: what Google makes by itself, such as a birthday, and an event of somebody else that guests may not change. */
const isFixed = ({ eventType = "default", locked, attendeesOmitted, organizer, guestsCanModify }: Event) =>
  eventType !== "default" || !!locked || !!attendeesOmitted || (!!organizer && !organizer.self && !guestsCanModify);

/** Google's event as the text that everything else here reads. Google has an organizer for each, who matters only when there are guests. */
function eventLines(event: Event, defaults: readonly Reminder[], uid: string, row: boolean, taken: readonly Event[] = []): string[] {
  const { attendees = [], organizer, reminders } = event, whole = !!event.recurrence?.length, first = when("DTSTART", event.start, row, whole), last = event.endTimeUnspecified ? [] : when("DTEND", event.end, row, whole);
  const person = (name: string, { email, displayName }: { email?: string; displayName?: string }, more = "") => (text(email) ? [`${name}${text(displayName) ? `;CN="${clean(displayName!, 100).replace(/["\n]/g, " ")}"` : ""}${more}:mailto:${email!.replace(/[\s\x00-\x1f]/g, "")}`] : []);
  const said: Record<string, string> = { declined: "DECLINED", accepted: "ACCEPTED", tentative: "TENTATIVE" };
  // A reminder that sends a mail is Google's own business.
  const rings = ((reminders?.useDefault ? defaults : reminders?.overrides) ?? []).filter(({ method, minutes }) => method === "popup" && Number.isInteger(minutes) && minutes! >= 0);
  return ["BEGIN:VEVENT", ...line("UID", uid), ...(event.recurringEventId ? when("RECURRENCE-ID", event.originalStartTime, row) : []), ...first,
    // Google wants an end for each. One that is the start says nothing.
    ...(last[0]?.replace("DTEND", "") === first[0]?.replace("DTSTART", "") ? [] : last),
    ...line("SUMMARY", text(event.summary)), ...line("DESCRIPTION", text(event.description)), ...line("LOCATION", text(event.location)), ...(/^https:\/\/\S+$/.test(text(event.hangoutLink)) ? [`URL:${event.hangoutLink}`] : []),
    ...(event.status === "tentative" ? ["STATUS:TENTATIVE"] : []), ...stamp("LAST-MODIFIED", event.updated),
    ...(attendees.length ? [...person("ORGANIZER", organizer ?? {}), ...attendees.flatMap((one) => person("ATTENDEE", one, `;PARTSTAT=${said[text(one.responseStatus)] ?? "NEEDS-ACTION"}`))] : []),
    ...(event.recurrence ?? []).filter((one) => /^(?:RRULE|EXRULE|RDATE|EXDATE)[;:][^\r\n]+$/i.test(text(one))), ...taken.flatMap((one) => when("EXDATE", one.originalStartTime, row)),
    ...rings.slice(0, 10).flatMap(({ minutes }) => ["BEGIN:VALARM", "ACTION:DISPLAY", "DESCRIPTION:-", `TRIGGER:-PT${minutes}M`, "END:VALARM"]), "END:VEVENT"];
}

interface GoogleFile { href: string; etag: string; text: string; fixed?: true; guests: boolean }
/** An event as Google has it: the row, each time of it that is another one or taken out, and the reminders of the calendar. */
interface Found { file: GoogleFile; master: Event; others: readonly Event[]; defaults: readonly Reminder[] }
/** Google's own form of a change would lose something, so it was not begun. */
const cannot = () => Object.assign(failure(403), { cannot: true as const });
/** The most minutes before an event, and the most reminders of one, that Google takes. */
const MOST_MINUTES = 40_320, MOST_REMINDERS = 5;

/**
 * Google Calendar and Google Tasks of one connected Google account (#143, #144), dressed as the calendar server that everything else here knows. So
 * they have the same questions before a change, the same guard against writing over something newer, and the same Undo. It uses the sign-in under
 * Connections: reading needs the read access there, and writing an access that the user gives for this alone. A change sends only the fields that differ, so what
 * Solum does not know stays. An event that repeats is one file here and several events there, so a change of it can take several requests. They come in an order in
 * which a pass that was cut off can be told and finished, see `halfway`.
 */
export class GoogleServer implements CalendarServer {
  readonly dropsPast = false;
  private readonly account: string;
  private readonly entries = new Map<string, Promise<{ accessRole?: string; defaultReminders?: Reminder[] }>>();

  constructor(private readonly db: OneDb, private readonly google: GoogleConnection, private readonly options: { now: () => Date; zone: () => string }) {
    db.sqlite.exec(GOOGLE_TASK_TABLES);
    this.account = google.store.account("google")?.account?.toLowerCase() || google.accountId;
  }

  /** Reads the sign-in anew, so that `may` goes by what is there now. */
  async look(signal?: AbortSignal): Promise<void> { try { await this.google.look(signal); } catch (error) { throw said(error); } }

  /** Whether the user lets Solum itself do this there, and Google has said yes to it. */
  may(service: Service, capability: ConnectorCapability): boolean {
    const now = this.google.currentService(service);
    return !!now && ["authenticated", "connected", "error"].includes(now.state) && now.enabled[capability] && scopeStringsFor("google", service, capability).every((scope) => now.scopes.includes(scope));
  }

  private async ask(service: Service, path: string, signal: AbortSignal, send?: { method: "POST" | "PATCH" | "DELETE"; json?: object; etag?: string }): Promise<Reached> {
    // Asked before each one: the user can have taken it back meanwhile.
    if (!this.may(service, send ? "write" : "read")) throw told(CalendarError, "Google is not connected for this any more. Connect it again under Connections.");
    const address = `${this.google.endpoints[service]}${path}`, options = { signal, most: MOST_ANSWER, within: WITHIN_MS };
    try {
      const answer = send ? await this.google.apiSend(send.method, address, { ...options, ...(send.json && { json: send.json }), ...(send.etag && { headers: { "If-Match": send.etag } }) }) : await this.google.apiGet(address, options);
      if (answer.status >= 200 && answer.status < 300) return answer;
      const error = failure(answer.status), wait = Number(answer.headers["retry-after"]);
      if (wait > 0) error.waitMs = Math.min(wait * 1000, DAY);
      // Too many questions at once, or an access that is missing, has the same number as an event that may not be changed. It is not about this one event.
      if (answer.status === 403 && /"(?:rateLimitExceeded|userRateLimitExceeded|quotaExceeded|dailyLimitExceeded|RATE_LIMIT_EXCEEDED|ACCESS_TOKEN_SCOPE_INSUFFICIENT|insufficientPermissions|accessNotConfigured|SERVICE_DISABLED)"/.test(answer.text)) error.status = 429;
      throw error;
    } catch (error) {
      throw said(error);
    }
  }
  private json<T>(answer: Reached): T {
    try { const value: unknown = JSON.parse(answer.text); if (value && typeof value === "object" && !Array.isArray(value)) return value as T; } catch { /* It is damaged. */ }
    throw damaged();
  }
  /** Every page of a list. A page that is cut off is an error, because what is missing would look deleted. */
  private async pages<T>(service: Service, path: string, query: Record<string, string>, signal: AbortSignal, take?: (page: { nextSyncToken?: string }) => void): Promise<T[]> {
    const items: T[] = [];
    for (let page = "", turn = 0; turn < MOST_PAGES; turn++) {
      const answer = this.json<{ items?: T[]; nextPageToken?: string; nextSyncToken?: string }>(await this.ask(service, `${path}?${new URLSearchParams({ ...query, ...(page && { pageToken: page }) })}`, signal));
      if (answer.items !== undefined && !Array.isArray(answer.items)) throw damaged();
      for (const one of answer.items ?? []) items.push(one);
      if (items.length > MOST) break;
      if (!answer.nextPageToken) { take?.(answer); return items; }
      page = answer.nextPageToken;
    }
    throw told(CalendarError, "This calendar has more events than Solum can take in.");
  }
  private async oneOf<T>(service: Service, path: string, signal: AbortSignal): Promise<T | undefined> {
    try { return this.json<T>(await this.ask(service, path, signal)); } catch (error) { if ([404, 410].includes((error as CalendarError).status ?? 0)) return undefined; throw error; }
  }

  async calendars(signal: AbortSignal): Promise<FoundCalendar[]> {
    if (!this.may("calendar", "read") && !this.may("tasks", "read")) throw told(CalendarError, "Google is not connected for this any more. Connect it again under Connections.");
    const found: FoundCalendar[] = [], name = (value: unknown, id: string) => clean(text(value), 200) || id;
    // One that shows only when somebody is busy has no events to read.
    if (this.may("calendar", "read")) for (const one of await this.pages<{ id?: string; summary?: string; summaryOverride?: string; accessRole?: string; deleted?: boolean }>("calendar", "/users/me/calendarList", { maxResults: "250" }, signal)) {
      if (text(one.id) && !one.deleted && one.accessRole !== "freeBusyReader") found.push({ href: `${CALENDARS}${encodeURIComponent(one.id!)}`, name: name(one.summaryOverride ?? one.summary, one.id!), readonly: this.closed(one.accessRole) });
    }
    if (this.may("tasks", "read")) for (const one of await this.pages<{ id?: string; title?: string }>("tasks", "/users/@me/lists", { maxResults: "100" }, signal)) {
      if (isId(one.id)) found.push({ href: `${LISTS}${one.id}`, name: name(one.title, one.id), noEvents: true, tasks: { readonly: !this.may("tasks", "write") } });
    }
    return found;
  }
  private closed(role: string | undefined) { return !["owner", "writer"].includes(role ?? "") || !this.may("calendar", "write"); }

  private entry(id: string, signal: AbortSignal) {
    let known = this.entries.get(id);
    if (!known) this.entries.set(id, known = this.ask("calendar", `/users/me/calendarList/${encodeURIComponent(id)}`, signal).then((answer) => this.json(answer)));
    return known;
  }
  async standing(calendar: string, signal: AbortSignal): Promise<{ mark?: string; readonly?: boolean }> {
    return { readonly: calendar.startsWith(LISTS) ? !this.may("tasks", "write") : this.closed((await this.entry(lastOf(calendar), signal)).accessRole) };
  }

  // Events.

  private hrefOf(calendar: string, id: string) { return ownUid(id) ? pathFor(calendar, ownUid(id)!) : `${new URL(calendar).pathname}/${id}`; }
  private idOf(path: string) { const id = plainId(lastOf(path).replace(/\.ics$/, "")); if (!isId(id)) throw damaged(); return id; }

  /** One event, with all that replaces single times of it. What says no more than the row does is left out, and so is a time that was taken out and that the row does not have any more. */
  private fileOf(calendar: string, master: Event, others: readonly Event[], defaults: readonly Reminder[]): GoogleFile {
    const row = !!master.recurrence?.length || !!master.recurringEventId, uid = uidOf(master), all = [master, ...others], one = (event: Event) => eventLines(event, defaults, uid, row).filter((line) => !line.startsWith("LAST-MODIFIED")).join("\n");
    const shape = others.length ? this.shape(wrapped(eventLines(master, defaults, uid, row))) : undefined, wall = (event: Event) => shape && this.wallOf(event, shape);
    const live = others.filter((event) => event.status !== "cancelled" && !(shape && event.originalStartTime && begins(shape, wall(event)!) && one(event) === one(plainOne(master, event.originalStartTime)) && Object.keys(ownOf(event, master) ?? { other: 1 }).length === 0));
    const taken = others.filter((event) => event.status === "cancelled" && (!shape || (begins(shape, wall(event)!) && !shape.except.has(wall(event)!))));
    const lines = [...eventLines(master, defaults, uid, row, taken), ...live.flatMap((event) => eventLines(event, defaults, uid, row))];
    return { href: this.hrefOf(calendar, master.id), etag: others.length ? digest(all.map(({ id, etag }) => `${id} ${etag}`).sort().join("\n")) : text(master.etag), text: wrapped(lines), guests: all.some(({ attendees }) => !!attendees?.length), ...((all.some(isFixed) || master.recurringEventId) && { fixed: true as const }) };
  }
  private shape(from: string): RowShape | undefined { try { return shapeOf(parseIcs(from), this.options.zone()); } catch { return undefined; } }
  /** Which time of the row one is, on the wall of the row. */
  private wallOf({ originalStartTime: at }: Pick<Event, "originalStartTime">, { zone }: RowShape): number {
    return at?.date ? Date.parse(at.date) : wallAt(Date.parse(text(at?.dateTime)), zone);
  }
  /** Null when it is not there any more. */
  private async found(calendar: string, id: string, signal: AbortSignal): Promise<Found | null> {
    const own = this.eventsOf(calendar), { defaultReminders: defaults = [] } = await this.entry(lastOf(calendar), signal), event = await this.oneOf<Event>("calendar", `${own}/${id}`, signal);
    if (!event || event.status === "cancelled") return null;
    const master = { ...event, id }, others = master.recurrence?.length ? (await this.pages<Event>("calendar", own, { iCalUID: text(master.iCalUID), maxResults: "2500" }, signal)).filter((one) => isId(one.id) && one.recurringEventId === id) : [];
    return { file: this.fileOf(calendar, master, others, defaults), master, others, defaults };
  }
  private async file(calendar: string, id: string, signal: AbortSignal): Promise<GoogleFile | null> { return (await this.found(calendar, id, signal))?.file ?? null; }
  private eventsOf(calendar: string) { return `/calendars/${encodeURIComponent(lastOf(calendar))}/events`; }

  async *changes({ href, token }: { href: string; token: string | null }, known: KnownFiles, signal: AbortSignal): AsyncGenerator<Change> {
    const own = `/calendars/${encodeURIComponent(lastOf(href))}/events`, { defaultReminders = [] } = await this.entry(lastOf(href), signal), stale = [...known].filter(([, one]) => one.stale).map(([path]) => path);
    let next: string | null = null;
    const list = (query: Record<string, string>) => this.pages<Event>("calendar", own, { maxResults: "2500", ...query }, signal, ({ nextSyncToken }) => { next = nextSyncToken ?? null; });
    // Google forgets such a token after a while. Then everything is read once more.
    const news = token && stale.length <= ALONE ? await list({ syncToken: token }).catch((error: CalendarError) => { if (error.status === 410 || error.status === 400) return undefined; throw error; }) : undefined;
    const items = (news ?? await list({})).filter((one) => isId(one.id) && (!one.recurringEventId || isId(one.recurringEventId))), byId = new Map(items.map((one) => [one.id, one]));
    const seen = new Set<string>(), single = (file: GoogleFile): Change[] => {
      seen.add(file.href);
      const before = known.get(file.href);
      return before && !before.stale && before.etag === file.etag ? [] : [{ href: file.href, etag: file.etag || null, text: file.text, ...(file.fixed && { fixed: true as const }) }];
    };
    const gone = (path: string): Change[] => { seen.add(path); return [{ href: path, gone: true }]; };
    if (news) {
      const rows = new Set(items.map(({ id, recurringEventId, recurrence }) => recurringEventId ?? (recurrence?.length ? id : undefined)).filter((id) => id !== undefined)), alone = new Set<string>();
      for (const id of rows) {
        const file = await this.file(href, id, signal);
        if (file) { yield* single(file); continue; }
        // Whoever is a guest of one time only has that one, and never the row.
        alone.add(id);
        if (known.has(this.hrefOf(href, id))) yield* gone(this.hrefOf(href, id));
      }
      for (const one of items) {
        if (rows.has(one.recurringEventId ?? one.id) && !(one.recurringEventId && alone.has(one.recurringEventId))) continue;
        const path = this.hrefOf(href, one.id);
        if (one.status !== "cancelled") yield* single(this.fileOf(href, one, [], defaultReminders)); else if (known.has(path)) yield* gone(path);
      }
      for (const path of stale) if (!seen.has(path)) { const file = await this.file(href, this.idOf(path), signal); yield* file ? single(file) : gone(path); }
    } else {
      const parts = new Map<string, Event[]>();
      for (const one of items) if (one.recurringEventId && byId.has(one.recurringEventId)) parts.set(one.recurringEventId, [...parts.get(one.recurringEventId) ?? [], one]);
      for (const one of items) if (one.status !== "cancelled" && !(one.recurringEventId && byId.has(one.recurringEventId))) yield* single(this.fileOf(href, one, parts.get(one.id) ?? [], defaultReminders));
      for (const path of known.keys()) if (!seen.has(path)) yield* gone(path);
    }
    yield { token: next };
  }

  async files(calendar: string, asked: readonly string[], signal: AbortSignal): Promise<Map<string, { etag?: string; text: string } | null>> {
    const found = new Map<string, { etag?: string; text: string } | null>();
    for (const path of asked) { const file = await this.file(calendar, this.idOf(path), signal); found.set(path, file && { text: file.text, ...(file.etag && { etag: file.etag }) }); }
    return found;
  }

  /** What differs from what is there, as Google wants it. */
  private bodyOfEvent(event: IcsEvent, old?: IcsEvent, there?: Pick<Event, "reminders">, defaults: readonly Reminder[] = []): Record<string, unknown> {
    const row = !!(event.recurrence || event.extraDates || event.recurrenceId);
    const time = ({ kind, value, utc, timeZone }: IcsDateTime) => ({ ...(kind === "date" ? { date: value } : { dateTime: utc ? `${value}Z` : value, ...(utc ? row && { timeZone: "UTC" } : { timeZone: timeZone ?? this.options.zone() }) }), ...(old && (kind === "date" ? { dateTime: null, timeZone: null } : { date: null })) });
    const times = ({ start, end }: IcsEvent) => ({ start: time(start), end: time(end ?? (start.kind === "date" ? { ...start, value: dayOf(atOf(start) + DAY) } : start)) });
    const span = times(event), same = old && JSON.stringify(span) === JSON.stringify(times(old)), rings = alarmForm(event.alarms) !== alarmForm(old?.alarms);
    return { ...(event.summary !== old?.summary && { summary: event.summary }), ...((event.description ?? "") !== (old?.description ?? "") && { description: event.description ?? "" }), ...((event.location ?? "") !== (old?.location ?? "") && { location: event.location ?? "" }), ...(!same && span), ...(rings && { reminders: this.remindersOf(event, there, defaults) }) };
  }
  /** Those that ring as the text says, beside the ones that Google sends by mail. From then on the event has its own, and not those of the calendar. */
  private remindersOf(event: IcsEvent, there: Pick<Event, "reminders"> | undefined, defaults: readonly Reminder[]): NonNullable<Event["reminders"]> {
    const wanted = alarmsIn(alarmText(event.alarms, { date: 0, start: 0, end: 0 })), has = there ? (there.reminders?.useDefault ? defaults : there.reminders?.overrides) ?? [] : [];
    const kept = has.filter(({ method, minutes }) => method !== "popup" || wanted.includes(minutes!)), overrides = [...kept, ...wanted.filter((minutes) => !kept.some((one) => one.method === "popup" && one.minutes === minutes)).map((minutes) => ({ method: "popup", minutes }))];
    if (overrides.length > MOST_REMINDERS || wanted.some((minutes) => minutes < 0 || minutes > MOST_MINUTES)) throw cannot();
    return { useDefault: false, overrides };
  }
  private parsed(from: string): IcsCalendar { const file = parseIcs(from); if (!file.events.length || file.skippedEvents) throw failure(403); return file; }

  /** Google asks each time whether the guests get a mail. They get one, because who may get one was shown before the yes. Without such a yes, one with guests never comes here. */
  private async send(method: "POST" | "PATCH", to: string, json: object, guests: boolean, signal: AbortSignal, match?: string): Promise<Event> {
    return this.json<Event>(await this.ask("calendar", `${to}?${new URLSearchParams({ sendUpdates: guests ? "all" : "none" })}`, signal, { method, json, ...(match && { etag: match }) }));
  }

  async write(calendar: string, path: string, next: string, etag: string | null, signal: AbortSignal, from?: string): Promise<string | undefined> {
    if (calendar.startsWith(LISTS)) return this.writeTask(calendar, path, next, etag, signal);
    const own = this.eventsOf(calendar), id = this.idOf(path);
    if (etag === null) return this.make(calendar, id, next, signal, from);
    const now = await this.found(calendar, id, signal);
    if (now?.file.etag !== etag) throw failure(412);
    if (now.file.fixed) throw failure(403);
    if (now.master.recurrence?.length) return this.writeRow(calendar, id, now, next, signal);
    const [event] = this.parsed(next).events, body = this.bodyOfEvent(event!, this.parsed(now.file.text).events[0], now.master, now.defaults);
    if (Object.keys(body).length) await this.send("PATCH", `${own}/${id}`, body, now.file.guests, signal, etag).then((answer) => { etag = text(answer.etag) || null; });
    return etag ?? undefined;
  }

  /** A new event, the second half of a row, or one that was deleted and comes back. */
  private async make(calendar: string, id: string, next: string, signal: AbortSignal, from?: string): Promise<string | undefined> {
    const own = this.eventsOf(calendar), there = await this.oneOf<Event>("calendar", `${own}/${id}`, signal), file = this.parsed(next), row = this.shape(next), master = row?.master;
    if (there && there.status !== "cancelled") throw failure(412);
    if (!row || !master) throw failure(403);
    const repeats = !!(master.recurrence || master.extraDates || file.events.length > 1), body: Record<string, unknown> = { ...this.bodyOfEvent(master), ...(repeats && { recurrence: recurrenceOf(row) }) }, guests = guestsIn(next).length > 0;
    // Google keeps what was deleted for a while, and gives its id to nobody else. So Undo brings that one back, with its guests.
    if (there) {
      const { reminders: _, ...known } = body, back = await this.send("PATCH", `${own}/${id}`, { status: "confirmed", ...known }, guests, signal, there.etag);
      return repeats ? this.settleRow(calendar, id, next, signal, [], undefined, back) : text(back.etag) || undefined;
    }
    let extra: Record<string, unknown> = {}, sources: readonly Event[] = [];
    if (from !== undefined) {
      const source = await this.found(calendar, this.idOf(from), signal), old = source && this.shape(source.file.text);
      if (!source || !old) throw failure(412);
      const copy = copyOf(source.master);
      if (!copy) throw cannot();
      // The times that go into the new half with something of their own are the last ones of the row, in the same order.
      sources = this.liveOf(source, old).slice(-row.others.size || Infinity).map(({ event }) => event);
      if (sources.length !== row.others.size || sources.some((event) => !ownOf(event, source.master))) throw cannot();
      extra = { ...copy, reminders: alarmForm(master.alarms) === alarmForm(old.master.alarms) ? source.master.reminders : this.remindersOf(master, source.master, source.defaults) };
    } else if (guests) throw failure(403);
    if (!/^[a-v0-9]{5,1024}$/.test(id)) throw failure(403);
    let made: Event;
    try { made = await this.send("POST", own, { id, ...body, ...extra }, guests, signal); } catch (error) { if ((error as CalendarError).status === 409) throw failure(412); throw error; }
    if (repeats) return this.settleRow(calendar, id, next, signal, sources, undefined, made);
    // Without reminders of its own, it has those of the calendar now, which nobody here knows of yet.
    return made.reminders?.useDefault && !body.reminders ? undefined : text(made.etag) || undefined;
  }

  // Events that repeat.

  /** The times of a row that are other ones there, in the order of the row. */
  private liveOf({ others, file }: Pick<Found, "others" | "file">, shape: RowShape): { wall: number; event: Event }[] {
    const shown = this.shape(file.text)!.others;
    return others.filter(({ status }) => status !== "cancelled").map((event) => ({ wall: this.wallOf(event, shape), event })).filter(({ wall }) => shown.has(wall)).sort((a, b) => a.wall - b.wall);
  }

  /** Whether an earlier pass was cut off in the middle of this change. */
  halfway(found: string, before: string | undefined, after: string): boolean { return isHalfway(found, before, after, this.options.zone()); }

  /** First the row itself, and then each time of it that is not as it should be. What Google refuses in the middle is put back as far as Google lets it. */
  private async writeRow(calendar: string, id: string, now: Found, next: string, signal: AbortSignal): Promise<string | undefined> {
    const is = this.shape(now.file.text), to = this.shape(next), own = `${this.eventsOf(calendar)}/${id}`;
    if (!is || !to) throw failure(403);
    const same = sameRow(is, to), raw = new Set(this.shape(wrapped(eventLines(now.master, now.defaults, "-", true)))!.except.keys()), live = this.liveOf(now, is);
    // A time that is taken out is an event of its own there. Only where the row changes, or has it in its own list already, it goes with the row.
    const lists = !same || [...raw].some((wall) => !to.except.has(wall)), body = { ...this.bodyOfEvent(to.master, is.master, now.master, now.defaults), ...(lists && { recurrence: recurrenceOf(to) }) };
    // Google does not say what becomes of such a time when the row moves. So Solum has to be able to make each of them once more.
    if (!same && live.some(({ event }) => !ownOf(event, now.master))) throw cannot();
    if (!Object.keys(body).length) return this.settleRow(calendar, id, next, signal, [], now);
    const answer = await this.send("PATCH", own, body, now.file.guests, signal, now.master.etag);
    try {
      return await this.settleRow(calendar, id, next, signal, to.others.size === live.length ? live.map(({ event }) => event) : [], undefined, answer);
    } catch (error) {
      const { status = 0 } = error as CalendarError;
      if (status !== 412 && notTaken(status)) {
        const half = await this.found(calendar, id, signal).catch(() => null), before = this.shape(now.file.text)!;
        // What was refused is told all the same. The next pass reads what is there then.
        if (half) await this.send("PATCH", own, { ...this.bodyOfEvent(before.master, this.shape(half.file.text)?.master, half.master, now.defaults), recurrence: now.master.recurrence, reminders: now.master.reminders ?? { useDefault: true } }, now.file.guests, signal, half.master.etag).then(() => this.settleRow(calendar, id, now.file.text, signal, live.map(({ event }) => event))).catch(() => {});
      }
      throw error;
    }
  }

  /**
   * Brings each time of a row to what the text says, one request for each that is not so already, and gives the version of all of it. `sources` are the ones of before,
   * in the order of the text, for what only Google knows of them. `made` is what Google has answered when the row itself was changed right before.
   */
  private async settleRow(calendar: string, id: string, next: string, signal: AbortSignal, sources: readonly Event[] = [], known?: Found, made?: Event): Promise<string | undefined> {
    const now = known ?? await this.found(calendar, id, signal), is = now && this.shape(now.file.text), to = this.shape(next), own = this.eventsOf(calendar);
    const took = made && this.shape(wrapped(eventLines(made, [], "-", true)));
    // Google has made another row of it than was asked for. Asking again would only do the same.
    if (made && (!took || !to || !sameRow(took, to))) throw failure(403);
    // Somebody was faster. What is there is looked at once more, and then this goes on or begins anew.
    if (!now || !is || !to || !sameRow(is, to)) throw failure(412);
    const there = new Map(now.others.map((event) => [this.wallOf(event, is), event])), wanted = [...to.others].sort(([a], [b]) => a - b), uid = to.master.uid!;
    const lines = (event: Event) => parseIcs(wrapped(eventLines(event, now.defaults, uid, true))).events[0]!, taken = new Set(this.shape(wrapped(eventLines(now.master, now.defaults, uid, true)))!.except.keys());
    const change = async (event: Event, body: Record<string, unknown>) => { if (Object.keys(body).length) await this.send("PATCH", `${own}/${event.id}`, body, now.file.guests || !!event.attendees?.length, signal, event.etag); };
    const bring = async (event: Event, wall: number, one: IcsEvent, extra: Record<string, unknown> = {}) => change(event, { ...(event.status === "cancelled" && { status: "confirmed" }), ...this.bodyOfEvent(one, event.status === "cancelled" ? undefined : lines(event), event, now.defaults), ...extra });
    const plain = (event: Event) => lines(plainOne(now.master, event.originalStartTime!));
    for (const [index, [wall, one]] of wanted.entries()) {
      const found = there.get(wall), source = sources[index], extra = source && ownOf(source, now.master);
      await bring(found ?? await this.instance(calendar, id, is, wall, signal), wall, one, found && found.status !== "cancelled" ? {} : extra);
    }
    for (const [wall, event] of there) {
      if (to.others.has(wall)) continue;
      const cancelled = event.status === "cancelled", stays = begins(to, wall) && !to.except.has(wall);
      if (!stays) { if (!cancelled) await change(event, { status: "cancelled" }); } else if (!taken.has(wall)) await bring(event, wall, plain(event), ownOf(now.master, event));
    }
    for (const wall of to.except.keys()) if (!taken.has(wall) && !there.has(wall) && !to.others.has(wall) && begins(to, wall)) await change(await this.instance(calendar, id, is, wall, signal), { status: "cancelled" });
    // Read once more, because each of these has a version of its own. When it is not what was meant, the next pass takes in what it is.
    const end = await this.file(calendar, id, signal);
    return end && sameFile(end.text, next) ? end.etag || undefined : undefined;
  }

  /** One time of a row that is as the row says. It has an id already, which only Google knows. */
  private async instance(calendar: string, id: string, shape: RowShape, wall: number, signal: AbortSignal): Promise<Event> {
    const own = `${this.eventsOf(calendar)}/${id}/instances`, mine = (all: readonly Event[]) => all.find((one) => isId(one.id) && one.recurringEventId === id && this.wallOf(one, shape) === wall);
    const one = mine(await this.pages<Event>("calendar", own, { originalStart: startAt(shape, wall), showDeleted: "true" }, signal)) ?? mine(await this.pages<Event>("calendar", own, { ...windowOf(shape, wall), showDeleted: "true" }, signal));
    if (!one) throw failure(404);
    return one;
  }

  async erase(calendar: string, path: string, etag: string, signal: AbortSignal): Promise<void> {
    if (calendar.startsWith(LISTS)) return this.eraseTask(calendar, path, etag, signal);
    const id = this.idOf(path), now = await this.found(calendar, id, signal);
    if (!now) throw failure(404);
    if (now.file.etag !== etag) throw failure(412);
    if (now.file.fixed) throw failure(403);
    await this.ask("calendar", `${this.eventsOf(calendar)}/${id}?${new URLSearchParams({ sendUpdates: now.file.guests ? "all" : "none" })}`, signal, { method: "DELETE", ...(now.master.etag && { etag: now.master.etag }) });
  }

  // Tasks.

  private rows(list: string) { return this.db.sqlite.prepare("SELECT * FROM calendar_google_tasks WHERE account = ? AND list = ?").all(this.account, list) as Row[]; }
  private save(list: string, uid: string, row: { task: string | null; sent?: string; extra?: Extra }) {
    this.db.sqlite.prepare("INSERT INTO calendar_google_tasks (account, list, uid, task, sent, at, extra) VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT DO UPDATE SET task = excluded.task, sent = excluded.sent, at = excluded.at, extra = excluded.extra")
      .run(this.account, list, uid, row.task, row.sent ?? null, this.options.now().getTime(), row.extra && Object.keys(row.extra).length ? JSON.stringify(row.extra) : null);
  }
  private bodyOf(task: Task): TaskBody { return { title: clean(text(task.title), 50_000), notes: clean(text(task.notes), 50_000), due: /^\d{4}-\d{2}-\d{2}T/.test(text(task.due)) ? task.due!.slice(0, 10) : null, status: task.status === "completed" ? "completed" : "needsAction" }; }

  /** There is no mark that says that nothing in a list has changed, so each pass reads all of it. */
  async tasks(list: string, signal: AbortSignal): Promise<{ href: string; etag?: string; text?: string }[]> {
    const tasks = (await this.pages<Task>("tasks", `/lists/${lastOf(list)}/tasks`, { maxResults: "100", showCompleted: "true", showHidden: "true" }, signal)).filter(({ id, deleted }) => isId(id) && !deleted);
    const rows = new Map<string, Row>(), open: Row[] = [];
    for (const row of this.rows(list)) if (row.task === null) open.push(row); else rows.set(row.task as string, row);
    // Sent, and the answer was lost. When one with the same words has come up since, it is that one. Otherwise it never got there.
    for (const row of open) {
      const made = tasks.find((one) => !rows.has(one.id) && digest(JSON.stringify(this.bodyOf(one))) === row.sent && Date.parse(text(one.updated)) >= Number(row.at) - CLOCK_MS);
      if (made) { rows.set(made.id, { ...row, task: made.id }); this.save(list, row.uid as string, { task: made.id, extra: row.extra ? JSON.parse(row.extra as string) as Extra : {} }); }
      else this.db.sqlite.prepare("DELETE FROM calendar_google_tasks WHERE account = ? AND list = ? AND uid = ?").run(this.account, list, row.uid!);
    }
    return tasks.map((one) => {
      const row = rows.get(one.id), uid = row?.uid as string ?? one.id, extra = row?.extra ? JSON.parse(row.extra as string) as Extra : {}, body = this.bodyOf(one);
      // The time counts as long as the day is still the one that it was for.
      const due = body.due && (extra.due?.day === body.due ? extra.due.line : `DUE;VALUE=DATE:${body.due.replaceAll("-", "")}`), link = text(one.links?.[0]?.link);
      return { href: pathFor(list, uid), ...(text(one.etag) && { etag: one.etag! }), text: wrapped(["BEGIN:VTODO", ...line("UID", uid), ...line("SUMMARY", body.title), ...line("DESCRIPTION", body.notes), ...(due ? [due] : []), ...(extra.priority ? [`PRIORITY:${extra.priority}`] : []),
        `STATUS:${body.status === "completed" ? "COMPLETED" : "NEEDS-ACTION"}`, ...(body.status === "completed" ? stamp("COMPLETED", one.completed) : []), ...stamp("LAST-MODIFIED", one.updated), ...(/^https:\/\/\S+$/.test(link) ? [`URL:${link}`] : []),
        ...(body.due && extra.alarms?.day === body.due ? alarmsIn(extra.alarms.minutes).flatMap((minutes) => ["BEGIN:VALARM", "ACTION:DISPLAY", "DESCRIPTION:-", `TRIGGER;RELATED=END:${minutes > 0 ? "-" : ""}PT${Math.abs(minutes)}M`, "END:VALARM"]) : []), "END:VTODO"]) };
    });
  }

  private async writeTask(list: string, path: string, next: string, etag: string | null, signal: AbortSignal): Promise<string | undefined> {
    const { todos: [todo] } = parseIcs(next), own = `/lists/${lastOf(list)}/tasks`, uid = lastOf(path).replace(/\.ics$/, "");
    if (!todo) throw failure(403);
    const zone = todo.due && zoneOf(todo.due, this.options.zone()), day = !todo.due ? null : todo.due.kind === "date" ? todo.due.value : dayOf(wallAt(momentOf(atOf(todo.due), zone ?? "UTC"), this.options.zone()));
    const wanted: TaskBody = { title: clean(todo.summary, 50_000), notes: clean(todo.description ?? "", 50_000), due: day, status: todo.status?.toUpperCase() === "COMPLETED" ? "completed" : "needsAction" };
    const rings = ringsOfTask(todo, this.options.zone()), extra: Extra = { ...(day && todo.due!.kind !== "date" && { due: { day, line: /^DUE[^\n]*/m.exec(next.replace(/\r\n?/g, "\n").replace(/\n[ \t]/g, ""))![0] } }), ...(todo.priority && { priority: todo.priority }), ...(rings && { alarms: { day: day!, minutes: rings } }) };
    const row = this.rows(list).find((one) => one.uid === uid), id = row ? row.task as string | null : etag === null ? null : uid, there = isId(id) ? await this.oneOf<Task>("tasks", `${own}/${id}`, signal) : undefined, now = there && !there.deleted ? there : undefined;
    // Asked right before, because the documents of Google Tasks do not say that it looks at the version by itself.
    if (etag === null ? now : now?.etag !== etag) throw failure(412);
    const sent = (names: readonly (keyof TaskBody)[]) => Object.fromEntries(names.flatMap((name): [string, string | null][] => (name === "due" ? [["due", wanted.due && `${wanted.due}T00:00:00.000Z`]] : name === "status" ? [["status", wanted.status], ...(wanted.status === "needsAction" ? [["completed", null] as [string, null]] : [])] : [[name, wanted[name]]])));
    let answer: Task;
    if (now) {
      const is = this.bodyOf(now), names = (Object.keys(wanted) as (keyof TaskBody)[]).filter((name) => wanted[name] !== is[name]);
      answer = names.length ? this.json<Task>(await this.ask("tasks", `${own}/${id}`, signal, { method: "PATCH", json: sent(names), etag: etag! })) : now;
    } else {
      // Noted before it goes out. Google gives it an id that nobody knows when the answer is lost.
      this.save(list, uid, { task: null, sent: digest(JSON.stringify(wanted)), extra });
      const forget = () => this.db.sqlite.prepare("DELETE FROM calendar_google_tasks WHERE account = ? AND list = ? AND uid = ? AND task IS NULL").run(this.account, list, uid);
      try { answer = this.json<Task>(await this.ask("tasks", own, signal, { method: "POST", json: Object.fromEntries(Object.entries(sent(["title", "notes", "due", "status"])).filter(([, value]) => value !== null)) })); } catch (error) { if (notTaken((error as CalendarError).status)) forget(); throw error; }
      if (!isId(answer.id)) throw damaged();
    }
    if (now || isId(answer.id)) this.save(list, uid, { task: answer.id, extra });
    // Google can have made something else of it. Then it is read once more.
    return JSON.stringify(this.bodyOf(answer)) === JSON.stringify(wanted) ? text(answer.etag) || undefined : undefined;
  }

  private async eraseTask(list: string, path: string, etag: string, signal: AbortSignal): Promise<void> {
    const uid = lastOf(path).replace(/\.ics$/, ""), row = this.rows(list).find((one) => one.uid === uid), id = row?.task ?? uid, own = `/lists/${lastOf(list)}/tasks/${id}`, now = isId(id) ? await this.oneOf<Task>("tasks", own, signal) : undefined;
    if (!now || now.deleted) throw failure(404);
    if (now.etag !== etag) throw failure(412);
    await this.ask("tasks", own, signal, { method: "DELETE", etag });
    this.db.sqlite.prepare("DELETE FROM calendar_google_tasks WHERE account = ? AND list = ? AND uid = ?").run(this.account, list, uid);
  }
}
