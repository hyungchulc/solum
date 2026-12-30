import { randomUUID } from "node:crypto";
import type { OneDb, UpdateRecordInput } from "../db/oneDb.js";
import { RecordTrash } from "../db/recordTrash.js";
import { Credentials } from "../security/credentials.js";
import { evaluateIngestFilter } from "../security/ingestFilter.js";
import { textOf, told, type SolumText } from "../texts.js";
import type { ExclusionRules, OneDbRecord } from "../types.js";
import { CalDav, type Lookup } from "./caldav.js";
import { parseIcs, type IcsCalendar, type IcsEvent } from "./ics.js";
import { CalendarError, digest, IcsFeed, typedAddress, type CalendarProvider, type Change, type FoundCalendar } from "./provider.js";
import { occurrencesOf, type Occurrence } from "./recurrence.js";
import { TaskLists, type TaskListChange, type TaskListInfo } from "./taskLists.js";

const TABLES = `
CREATE TABLE IF NOT EXISTS calendar_accounts (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  name TEXT NOT NULL,
  -- Only the host. The address of a subscription is often its own key, so it is in the file with the password.
  host TEXT NOT NULL,
  username TEXT,
  secret_file TEXT NOT NULL,
  enabled INTEGER NOT NULL,
  created_at TEXT NOT NULL,
  last_ok TEXT,
  tries INTEGER NOT NULL DEFAULT 0,
  -- Null when only the user can go on, such as with another password.
  next_at TEXT,
  problem TEXT
);
CREATE TABLE IF NOT EXISTS calendars (
  id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES calendar_accounts(id) ON DELETE CASCADE,
  href TEXT NOT NULL,
  name TEXT NOT NULL,
  chosen INTEGER NOT NULL,
  -- Everything up to here is in.
  token TEXT,
  synced_at TEXT,
  UNIQUE (account_id, href)
);
-- A file of a calendar, with one event or a whole feed. None of its text is here.
CREATE TABLE IF NOT EXISTS calendar_files (
  calendar_id TEXT NOT NULL REFERENCES calendars(id) ON DELETE CASCADE,
  href TEXT NOT NULL,
  etag TEXT,
  -- When it is read again even if the server says that it is the same: the window has moved on by then, and an ETag can be wrong.
  again_at TEXT,
  unread INTEGER NOT NULL,
  withheld INTEGER NOT NULL,
  PRIMARY KEY (calendar_id, href)
) WITHOUT ROWID;
-- Which event became which record. It stays when the record goes, so that what the user has deleted does not come back.
CREATE TABLE IF NOT EXISTS calendar_events (
  calendar_id TEXT NOT NULL REFERENCES calendars(id) ON DELETE CASCADE,
  -- The UID, and the day for one of a row.
  uid TEXT NOT NULL,
  day TEXT NOT NULL,
  href TEXT NOT NULL,
  record_id TEXT NOT NULL,
  starts INTEGER NOT NULL,
  -- A digest of each field as it came last, to tell a change there from one here.
  seen TEXT NOT NULL,
  -- The calendar does not have it any more, and so Solum has put the record into the trash.
  gone INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (calendar_id, uid, day)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS idx_calendar_events_record ON calendar_events(record_id);
CREATE INDEX IF NOT EXISTS idx_calendar_events_file ON calendar_events(calendar_id, href);
`;

const DAY = 86_400_000;
/** What is over for longer is not taken in, and a row that repeats is taken in up to this far ahead. */
const BACK = 90 * DAY, AHEAD = 180 * DAY, AGAIN = 7 * DAY;
const EVERY_MS = 15 * 60_000, FIRST_WAIT_MS = 5 * 60_000, LONGEST_WAIT_MS = 6 * 3_600_000;
const MOST_RECORDS = 10_000;
/** Who it was, in the history and in the trash. */
export const CALENDAR_ACTOR = "calendar";

export type CalendarKind = "ics" | "caldav";
export interface NewCalendarAccount { kind: CalendarKind; address: string; name?: string; username?: string; password?: string }
export interface CalendarInfo {
  id: string; name: string; chosen: boolean; syncedAt?: string;
  /** Records that came from it and are there now. */
  events: number;
  /** Events that Solum could not read, or not all of them, and events or notes that the exclusion rules have kept out. */
  unread: number; withheld: number;
}
export interface CalendarAccountInfo {
  id: string; kind: CalendarKind; name: string; host: string; username?: string; enabled: boolean; lastOk?: string; nextAt?: string;
  problem?: { at: string; error: string; errorText?: SolumText; signIn?: boolean };
  running: boolean; calendars: CalendarInfo[];
  /** Its lists of tasks, which can be written to as well. */
  taskLists: TaskListInfo[];
}

/** `url` is what the user wrote, or where the domain led. */
interface Secret { url: string; password?: string; homes?: string[] }
type Row = Record<string, string | number | null>;
type Field = "title" | "body" | "startAt" | "endAt" | "calendar" | "calendarEvent" | "location" | "link" | "timeZone";
type Fields = Partial<Record<Field, string | null>>;
const COLUMNS: readonly Field[] = ["title", "body", "startAt", "endAt"];

/** What the user wrote as an address. One for mail stands for its domain. */
const placeOf = (address: string) => typedAddress(/^[^\s/@]+@([^\s/@]+)$/.exec(address.trim())?.[1] ?? address);
/** What of an address can be shown and written into the log. */
export const calendarHost = (address: string) => placeOf(address).host;

/** The user has switched it off, or it is not there any more. */
class Ended extends Error {}

/** The calendars that the user has connected. Events are only read. Tasks go both ways where the user has said so, see `TaskLists`. solumd has one of these, because it knows what is running. */
export class Calendars {
  private readonly credentials: Credentials;
  private readonly trash: RecordTrash;
  private readonly taskLists: TaskLists;
  private readonly running = new Map<string, { stop: AbortController; done: Promise<void> }>();
  private closed = false;

  constructor(private readonly db: OneDb, private readonly rules: () => ExclusionRules, private readonly options: { now?: () => Date; zone?: string; lookup?: Lookup } = {}) {
    db.sqlite.exec(TABLES);
    this.credentials = new Credentials(db.workspaceDir, "credentials-calendar");
    this.trash = new RecordTrash(db);
    this.taskLists = new TaskLists(db, this.trash, rules, { now: () => this.now(), zone: () => this.zone(), actor: CALENDAR_ACTOR });
  }

  private now() { return this.options.now?.() ?? new Date(); }
  private zone() { return this.options.zone ?? Intl.DateTimeFormat().resolvedOptions().timeZone; }
  private later(ms: number) { return new Date(this.now().getTime() + ms).toISOString(); }
  private row(id: string) { return this.db.sqlite.prepare("SELECT * FROM calendar_accounts WHERE id = ?").get(id) as Row | undefined; }

  list(): CalendarAccountInfo[] {
    const { sqlite } = this.db, calendars = sqlite.prepare(`SELECT c.*,
      (SELECT COUNT(*) FROM calendar_events e JOIN records r ON r.id = e.record_id WHERE e.calendar_id = c.id) AS events,
      (SELECT COALESCE(SUM(unread), 0) FROM calendar_files f WHERE f.calendar_id = c.id) AS unread,
      (SELECT COALESCE(SUM(withheld), 0) FROM calendar_files f WHERE f.calendar_id = c.id) AS withheld
      FROM calendars c WHERE account_id = ? ORDER BY name COLLATE NOCASE, id`);
    return (sqlite.prepare("SELECT * FROM calendar_accounts ORDER BY created_at, id").all() as Row[]).map((row) => ({
      id: row.id as string, kind: row.kind as CalendarKind, name: row.name as string, host: row.host as string, enabled: !!row.enabled, running: this.running.has(row.id as string),
      ...(row.username && { username: row.username as string }), ...(row.last_ok && { lastOk: row.last_ok as string }), ...(row.next_at && { nextAt: row.next_at as string }),
      ...(row.problem && { problem: JSON.parse(row.problem as string) as CalendarAccountInfo["problem"] }),
      calendars: (calendars.all(row.id!) as Row[]).map((one) => ({
        id: one.id as string, name: one.name as string, chosen: !!one.chosen, ...(one.synced_at && { syncedAt: one.synced_at as string }),
        events: one.events as number, unread: one.unread as number, withheld: one.withheld as number,
      })),
      taskLists: this.taskLists.of(row.id as string),
    }));
  }

  get(id: string): CalendarAccountInfo | null { return this.list().find((one) => one.id === id) ?? null; }

  /** Asks the address once. Nothing is saved when that fails. A subscription is one calendar. Of an account, the user chooses, and none is chosen at first. */
  async add(wanted: NewCalendarAccount, signal: AbortSignal): Promise<CalendarAccountInfo> {
    const username = wanted.username?.trim() || undefined, met = await this.meet(wanted.kind, wanted.address, username, wanted.password, signal), { host } = new URL(met.secret.url);
    const same = (this.db.sqlite.prepare("SELECT * FROM calendar_accounts WHERE kind = ?").all(wanted.kind) as Row[]).some((row) => {
      const known = this.secretOf(row);
      return row.kind === "ics" ? known?.url === met.secret.url : row.host === host && row.username === username;
    });
    if (same) throw told(TypeError, "This calendar is connected already.");
    const id = randomUUID(), file = `calendar-${randomUUID()}`;
    this.credentials.removeUnused((this.db.sqlite.prepare("SELECT secret_file FROM calendar_accounts").all() as Row[]).map((row) => row.secret_file as string));
    this.credentials.add(file, JSON.stringify(met.secret));
    try {
      this.db.transaction(() => {
        this.db.sqlite.prepare("INSERT INTO calendar_accounts (id, kind, name, host, username, secret_file, enabled, created_at, next_at) VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?)")
          .run(id, wanted.kind, wanted.name?.trim().slice(0, 80) || met.name || host, host, username ?? null, file, this.now().toISOString(), this.later(0));
        this.keepCalendars(id, met.calendars, wanted.kind === "ics");
      });
    } catch (error) {
      this.credentials.delete(file);
      throw error;
    }
    if (wanted.kind === "ics") void this.sync(id);
    return this.get(id)!;
  }

  /** The address, or its name and password, as the user gave them, and what is there. */
  private async meet(kind: CalendarKind, address: string, username: string | undefined, password: string | undefined, signal: AbortSignal): Promise<{ secret: Secret; name?: string; calendars: FoundCalendar[] }> {
    if (kind === "ics") {
      const url = typedAddress(address), { text } = (await new IcsFeed(url).read(signal))!, { name } = feedOf(text);
      return { secret: { url: url.href }, ...(name && { name: name.slice(0, 80) }), calendars: [{ href: "", name: name?.slice(0, 200) || url.host }] };
    }
    if (!username || !password) throw told(TypeError, "Write your name at the calendar server and its password.");
    if (/[\r\n\0]/.test(username + password) || username.includes(":")) throw told(TypeError, "Solum cannot use this name or password.");
    const server = new CalDav(placeOf(address), { username, password });
    await server.discover(!/^[a-z][a-z\d+.-]*:\/\/|[^/]\/[^/]/i.test(address.trim()), signal, this.options.lookup);
    return { secret: { url: server.typed.href, password, homes: server.homes }, calendars: await server.calendars(signal) };
  }

  /** What is not chosen and not there any more goes. What was chosen stays, with what came from it. */
  private keepCalendars(account: string, found: readonly FoundCalendar[], chosen = false) {
    const { sqlite } = this.db, events = found.filter(({ noEvents }) => !noEvents), save = sqlite.prepare("INSERT INTO calendars (id, account_id, href, name, chosen) VALUES (?, ?, ?, ?, ?) ON CONFLICT (account_id, href) DO UPDATE SET name = excluded.name");
    this.taskLists.keep(account, found);
    for (const { href, name } of events) save.run(randomUUID(), account, href, name, Number(chosen));
    for (const { id, href } of sqlite.prepare("SELECT id, href FROM calendars c WHERE account_id = ? AND chosen = 0 AND NOT EXISTS (SELECT 1 FROM calendar_events e WHERE e.calendar_id = c.id)").all(account) as Row[]) {
      if (!events.some((one) => one.href === href)) sqlite.prepare("DELETE FROM calendars WHERE id = ?").run(id!);
    }
  }

  private secretOf(row: Row): Secret | undefined {
    const text = this.credentials.get(row.secret_file as string);
    return text === undefined ? undefined : JSON.parse(text) as Secret;
  }

  private providerOf(row: Row): CalendarProvider {
    const secret = this.secretOf(row);
    if (!secret) {
      const error = told(CalendarError, row.kind === "ics" ? "The address of this calendar is not on this computer, such as after a backup was restored. Enter it again." : "The password of this calendar is not on this computer, such as after a backup was restored. Enter it again.");
      error.signIn = true;
      throw error;
    }
    return row.kind === "ics" ? new IcsFeed(new URL(secret.url)) : new CalDav(new URL(secret.url), { username: row.username as string, password: secret.password ?? "" }, secret.homes);
  }

  /** Another password, or for a subscription another address. What came in stays connected. */
  async renew(id: string, { address, password }: { address?: string; password?: string }, signal: AbortSignal): Promise<CalendarAccountInfo | null> {
    const row = this.row(id);
    if (!row) return null;
    const known = row.kind === "caldav" ? this.secretOf(row)?.url ?? `https://${row.host as string}` : address;
    if (!known) throw told(TypeError, "Write the address of the calendar, such as https://example.com/calendar.ics.");
    const met = await this.meet(row.kind as CalendarKind, known, row.username as string ?? undefined, password, signal), file = `calendar-${randomUUID()}`;
    this.credentials.add(file, JSON.stringify(met.secret));
    const saved = this.db.transaction(() => {
      const { changes } = this.db.sqlite.prepare("UPDATE calendar_accounts SET secret_file = ?, host = ?, tries = 0, problem = NULL, next_at = ? WHERE id = ? AND secret_file = ?").run(file, new URL(met.secret.url).host, this.later(0), id, row.secret_file!);
      if (changes) this.keepCalendars(id, met.calendars);
      return !!changes;
    });
    this.credentials.delete(saved ? row.secret_file as string : file);
    if (!saved) throw told(Error, "Stale choice: this calendar was changed elsewhere. Look at it again.");
    // What runs has begun with the old one.
    await this.halt(id);
    void this.sync(id);
    return this.get(id);
  }

  /** Looks which calendars the account has now. */
  async look(id: string, signal: AbortSignal): Promise<CalendarAccountInfo | null> {
    const row = this.row(id);
    if (!row) return null;
    if (row.kind === "caldav") {
      const found = await this.providerOf(row).calendars(signal);
      this.db.transaction(() => { if (this.row(id)?.secret_file === row.secret_file) this.keepCalendars(id, found); });
    }
    return this.get(id);
  }

  async setEnabled(id: string, enabled: boolean): Promise<CalendarAccountInfo | null> {
    this.db.sqlite.prepare("UPDATE calendar_accounts SET enabled = ?, tries = 0, next_at = ? WHERE id = ?").run(Number(enabled), this.later(0), id);
    if (enabled) void this.sync(id); else await this.halt(id);
    return this.get(id);
  }

  /** What came from a calendar that is not chosen any more stays as it is. */
  async choose(id: string, calendar: string, chosen: boolean): Promise<CalendarAccountInfo | null> {
    const { changes } = this.db.sqlite.prepare("UPDATE calendars SET chosen = ? WHERE id = ? AND account_id = ?").run(Number(chosen), calendar, id);
    if (!changes) return null;
    if (chosen) this.db.sqlite.prepare("UPDATE calendar_accounts SET next_at = ? WHERE id = ? AND next_at IS NOT NULL").run(this.later(0), id);
    await this.halt(id);
    if (chosen) void this.sync(id);
    return this.get(id);
  }

  /** What the user decides about a list of tasks. Null when it is not there. */
  async changeTasks(id: string, list: string, change: TaskListChange): Promise<CalendarAccountInfo | null> {
    // Written down first, so what is on its way stops at the next task. Then it ends, and begins anew with what counts now.
    if (!this.taskLists.change(id, list, change)) return null;
    await this.halt(id);
    this.db.sqlite.prepare("UPDATE calendar_accounts SET next_at = ? WHERE id = ? AND next_at IS NOT NULL").run(this.later(0), id);
    void this.sync(id);
    return this.get(id);
  }

  /** Forgets the account and its password. Its records stay, or go to the trash. At the other end nothing changes. */
  async remove(id: string, keep: boolean): Promise<boolean> {
    const row = this.row(id);
    if (!row) return false;
    this.db.sqlite.prepare("UPDATE calendar_accounts SET enabled = 0 WHERE id = ?").run(id);
    await this.halt(id);
    this.db.transaction(() => {
      const records = this.db.sqlite.prepare("SELECT DISTINCT record_id FROM calendar_events e JOIN calendars c ON c.id = e.calendar_id WHERE c.account_id = ?").all(id) as Row[];
      if (!keep) for (const record of [...records.map(({ record_id: event }) => event as string), ...this.taskLists.cameFrom(id)]) this.trash.put(record, "desktop_ui");
      this.db.sqlite.prepare("DELETE FROM calendar_accounts WHERE id = ?").run(id);
    });
    this.credentials.delete(row.secret_file as string);
    return true;
  }

  /** Those whose time has come. */
  runDue(): Promise<unknown> {
    const due = this.closed ? [] : this.db.sqlite.prepare("SELECT id FROM calendar_accounts WHERE enabled = 1 AND next_at <= ?").all(this.now().toISOString()) as Row[];
    return Promise.all(due.map(({ id }) => this.sync(id as string)));
  }

  /** Never fails: how it went is in the account. One that runs already is the one. */
  sync(id: string): Promise<void> {
    const now = this.running.get(id);
    if (now || this.closed) return now?.done ?? Promise.resolve();
    const stop = new AbortController(), done = this.run(id, stop.signal).catch((error: unknown) => console.error(`A calendar could not be read: ${(error as Error).message}`)).finally(() => { this.running.delete(id); });
    this.running.set(id, { stop, done });
    return done;
  }

  private async halt(id: string) {
    const now = this.running.get(id);
    now?.stop.abort();
    await now?.done;
  }

  async close(): Promise<void> {
    this.closed = true;
    await Promise.all([...this.running.keys()].map((id) => this.halt(id)));
  }

  private async run(id: string, signal: AbortSignal) {
    // The caller notes first that this runs.
    await Promise.resolve();
    const row = this.row(id), { sqlite } = this.db;
    if (!row?.enabled) return;
    const end = (tries: number, next: string | null, problem: object | null) => {
      sqlite.prepare("UPDATE calendar_accounts SET tries = ?, next_at = ?, problem = ?, last_ok = COALESCE(?, last_ok) WHERE id = ? AND secret_file = ?").run(tries, next, problem && JSON.stringify(problem), problem ? null : this.now().toISOString(), id, row.secret_file!);
    };
    let problem: unknown;
    try {
      const provider = this.providerOf(row);
      for (const calendar of sqlite.prepare("SELECT * FROM calendars WHERE account_id = ? AND chosen = 1 ORDER BY id").all(id) as Row[]) {
        // One calendar that is not there any more does not keep the others from being read.
        try { await this.read(provider, row, calendar, signal); } catch (error) {
          signal.throwIfAborted();
          if (error instanceof Ended || (error as CalendarError).signIn) throw error;
          problem ??= error;
        }
      }
      if (provider instanceof CalDav) for (const list of this.taskLists.chosen(id)) {
        try {
          await this.taskLists.sync(provider, list, row.host as string, () => {
            if (signal.aborted || !sqlite.prepare("SELECT 1 FROM calendar_accounts WHERE id = ? AND enabled AND secret_file = ?").get(id, row.secret_file!)) throw new Ended();
          }, signal);
        } catch (error) {
          signal.throwIfAborted();
          if (error instanceof Ended || (error as CalendarError).signIn) throw error;
          problem ??= error;
        }
      }
    } catch (error) {
      if (signal.aborted || error instanceof Ended) return;
      problem = error;
    }
    if (!problem) return end(0, this.later(EVERY_MS), null);
    const tries = Number(row.tries) + 1, { signIn, waitMs = 0 } = problem as CalendarError, error = (problem as Error).message, errorText = textOf(problem);
    end(tries, signIn ? null : this.later(Math.max(waitMs, Math.min(FIRST_WAIT_MS * 2 ** Math.min(tries - 1, 10), LONGEST_WAIT_MS))), { at: this.now().toISOString(), error, ...(errorText && { errorText }), ...(signIn && { signIn }) });
  }

  private async read(provider: CalendarProvider, account: Row, calendar: Row, signal: AbortSignal) {
    const { sqlite } = this.db, id = calendar.id as string, now = this.now().toISOString();
    const known = new Map((sqlite.prepare("SELECT href, etag, again_at FROM calendar_files WHERE calendar_id = ?").all(id) as Row[]).map((file) => [file.href as string, { etag: file.etag as string | null, stale: file.again_at !== null && String(file.again_at) <= now }]));
    const kept = this.unconnected();
    for await (const change of provider.changes({ href: calendar.href as string, token: calendar.token as string | null }, known, signal)) {
      // Each file is a step of its own, with what is known of it. After a stop, the ones that are in are not asked for again.
      this.db.transaction(() => {
        const still = sqlite.prepare("SELECT 1 FROM calendars c JOIN calendar_accounts a ON a.id = c.account_id WHERE c.id = ? AND c.chosen AND a.enabled AND a.secret_file = ?").get(id, account.secret_file!);
        if (!still || signal.aborted) throw new Ended();
        this.take(provider, { id, name: calendar.name as string, host: account.host as string }, change, kept);
      });
      // A long feed or a long list does not keep solumd from everything else.
      await new Promise(setImmediate);
    }
  }

  /** Records of a calendar that was removed while its records were kept. When the same event comes again, it is that record. */
  private unconnected(): Map<string, string> {
    return new Map((this.db.sqlite.prepare(`SELECT id, json_extract(properties, '$.calendarEvent') AS event FROM records
      WHERE type = 'event' AND provenance = 'web' AND json_extract(properties, '$.calendarEvent') IS NOT NULL AND id NOT IN (SELECT record_id FROM calendar_events)`).all() as Row[]).map((row) => [String(row.event), row.id as string]));
  }

  private take(provider: CalendarProvider, calendar: { id: string; name: string; host: string }, change: Change, kept: Map<string, string>) {
    const { sqlite } = this.db, { id } = calendar;
    if ("token" in change) {
      sqlite.prepare("UPDATE calendars SET token = ?, synced_at = ? WHERE id = ?").run(change.token, this.now().toISOString(), id);
      return;
    }
    const save = (etag: string | null, again: string | null, unread: number, withheld: number) => sqlite.prepare(`INSERT INTO calendar_files VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT DO UPDATE SET etag = excluded.etag, again_at = excluded.again_at, unread = excluded.unread, withheld = excluded.withheld`).run(id, change.href, etag, again, unread, withheld);
    const links = sqlite.prepare("SELECT * FROM calendar_events WHERE calendar_id = ? AND href = ? AND gone = 0").all(id, change.href) as Row[];
    if ("gone" in change) {
      for (const link of links) this.toTrash(link);
      sqlite.prepare("DELETE FROM calendar_files WHERE calendar_id = ? AND href = ?").run(id, change.href);
      return;
    }
    if ("missing" in change) { save(null, this.later(0), 1, 0); return; }
    let file: IcsCalendar;
    // A feed is all there is. One damaged event of a calendar is not, and it can be right again later.
    try { file = change.href === "" ? feedOf(change.text) : parseIcs(change.text); } catch (error) {
      if (change.href === "") throw error;
      save(change.etag, this.later(AGAIN), 1, 0);
      return;
    }
    const now = this.now().getTime(), window = { from: now - BACK, to: now + AHEAD }, groups = new Map<string, IcsEvent[]>(), unclear = new Set(file.skippedUids);
    // Some feeds leave the UID out. Such an event is another one when its time or its title changes.
    for (const event of file.events) { const uid = event.uid ?? `solum:${digest(event.start.value + event.summary)}`; groups.set(uid, [...groups.get(uid) ?? [], event]); }
    let unread = file.skippedEvents, withheld = 0, room = MOST_RECORDS - Number(sqlite.prepare("SELECT COUNT(*) AS count FROM calendar_events WHERE calendar_id = ?").get(id)!.count);
    const here = this.zone(), present = new Set<string>(), verdicts = new Map<IcsEvent, Fields | null>();
    let lasting = unread > 0;
    for (const [uid, events] of groups) {
      const { found, unclear: some } = occurrencesOf(events, window, here);
      if (some) { unclear.add(uid); unread++; }
      lasting ||= some || found.length > 0 || events.some(({ recurrence }) => recurrence);
      // It has begun to repeat. The record is the first one of the row now.
      if (found[0]?.day && !found.some(({ day }) => !day)) sqlite.prepare("UPDATE OR IGNORE calendar_events SET day = ? WHERE calendar_id = ? AND uid = ? AND day = ''").run(found[0].day, id, uid);
      for (const occurrence of found) {
        present.add(`${uid}\n${occurrence.day}`);
        let words = verdicts.get(occurrence.event);
        if (words === undefined) {
          words = this.wordsOf(occurrence.event, calendar);
          verdicts.set(occurrence.event, words);
          withheld += Number(!words || words.body === undefined);
        }
        if (!words) continue;
        const day = occurrence.day, fields: Fields = { ...words, startAt: occurrence.startAt, endAt: occurrence.endAt ?? null, timeZone: occurrence.zone ?? null, calendarEvent: `${uid} ${day}`.trim() };
        const made = this.put({ calendar: id, uid, day, href: change.href, starts: occurrence.starts }, fields, kept, room > 0);
        if (made === "new") room--; else if (made === "full") { unread++; break; }
      }
    }
    // What was not understood says nothing about what was deleted, and what is long over is not looked at any more.
    const over = provider.dropsPast ? now : window.from;
    for (const link of sqlite.prepare("SELECT * FROM calendar_events WHERE calendar_id = ? AND href = ? AND gone = 0").all(id, change.href) as Row[]) {
      if (!present.has(`${link.uid}\n${link.day}`) && !unclear.has(link.uid as string) && !unclear.has("") && Number(link.starts) >= over) this.toTrash(link);
    }
    save(change.etag, lasting ? this.later(AGAIN) : null, unread, withheld);
  }

  /** What the exclusion rules let in: null for none of it, and without `body` when only that stays out. */
  private wordsOf(event: IcsEvent, { name, host }: { name: string; host: string }): Fields | null {
    const allowed = (title: string, body = "") => evaluateIngestFilter({ kind: "notification", site: host, title, body }, this.rules()).allowed;
    if (!allowed(event.summary, event.location)) return null;
    const link = event.url && /^https?:\/\//i.test(event.url) && URL.canParse(event.url) ? event.url : null, body = event.description ?? "";
    return { title: event.summary.trim() || name, ...(allowed("", body) && { body }), calendar: name, location: event.location ?? null, link };
  }

  private toTrash({ calendar_id: calendar, uid, day, record_id: record }: Row) {
    // The user can have done that before, and then it stays theirs.
    if (this.trash.put(record as string, CALENDAR_ACTOR)) this.db.sqlite.prepare("UPDATE calendar_events SET gone = 1 WHERE calendar_id = ? AND uid = ? AND day = ?").run(calendar!, uid!, day!);
  }

  /** Makes the record or changes it, only where the calendar has something else than last time. So a change of the user stays until that very field changes there, and then the history has it. */
  private put(at: { calendar: string; uid: string; day: string; href: string; starts: number }, fields: Fields, kept: Map<string, string>, room: boolean): "new" | "full" | "known" {
    const { sqlite } = this.db, link = sqlite.prepare("SELECT * FROM calendar_events WHERE calendar_id = ? AND uid = ? AND day = ?").get(at.calendar, at.uid, at.day) as Row | undefined;
    const seen = link ? JSON.parse(link.seen as string) as Partial<Record<Field, string>> : {}, names = Object.keys(fields) as Field[];
    const note = (record: string) => sqlite.prepare(`INSERT INTO calendar_events (calendar_id, uid, day, href, record_id, starts, seen, gone) VALUES (?, ?, ?, ?, ?, ?, ?, 0)
      ON CONFLICT DO UPDATE SET href = excluded.href, record_id = excluded.record_id, starts = excluded.starts, seen = excluded.seen, gone = 0`)
      .run(at.calendar, at.uid, at.day, at.href, record, at.starts, JSON.stringify({ ...seen, ...Object.fromEntries(names.map((name) => [name, digest(fields[name])])) }));
    let record: OneDbRecord | null = link ? this.db.getRecord(link.record_id as string) : null;
    if (link && !record) {
      // The user has deleted it here. That is not told to the calendar, and it does not come back.
      if (!link.gone) return "known";
      const trashed = sqlite.prepare("SELECT id FROM trash WHERE json_extract(record, '$.id') = ? AND deleted_by = ?").get(link.record_id!, CALENDAR_ACTOR);
      record = trashed ? this.trash.restore(trashed.id as number, CALENDAR_ACTOR) : null;
    }
    if (!link && !record) {
      const before = kept.get(fields.calendarEvent!);
      kept.delete(fields.calendarEvent!);
      record = before ? this.db.getRecord(before) : null;
      if (!record && !room) return "full";
    }
    if (!record) {
      const properties = Object.fromEntries(names.filter((name) => !COLUMNS.includes(name) && fields[name] !== null).map((name) => [name, fields[name]]));
      note(this.db.createRecord({
        type: "event", status: "todo", provenance: "web", title: fields.title!, body: fields.body ?? "", startAt: fields.startAt!, ...(fields.endAt && { endAt: fields.endAt }), properties,
      }).id);
      return link ? "known" : "new";
    }
    const patch: UpdateRecordInput = {}, properties = { ...record.properties };
    for (const name of names.filter((one) => digest(fields[one]) !== seen[one])) {
      const value = fields[name]!;
      if (COLUMNS.includes(name)) { if ((record[name as "title"] ?? null) !== value) Object.assign(patch, { [name]: value }); }
      else if ((properties[name] ?? null) !== value) { if (value === null) delete properties[name]; else properties[name] = value; patch.properties = properties; }
    }
    if (Object.keys(patch).length) this.db.updateRecord(record.id, patch, CALENDAR_ACTOR);
    note(record.id);
    return link ? "known" : "new";
  }
}

/** A whole subscription. A page that asks for a sign-in is none. */
function feedOf(text: string): IcsCalendar {
  try { return parseIcs(text.replace(/^\ufeff/, "")); } catch { throw told(CalendarError, "What is at this address is not a calendar that Solum can read."); }
}

/** Looks each minute which calendar is due. */
export function startCalendars(calendars: Calendars, { intervalMs = 60_000 }: { intervalMs?: number } = {}): () => Promise<void> {
  const check = () => void calendars.runDue().catch(console.error);
  const timer = setInterval(check, intervalMs);
  timer.unref();
  check();
  return async () => {
    clearInterval(timer);
    await calendars.close();
  };
}
