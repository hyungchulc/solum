import { randomUUID } from "node:crypto";
import { addColumn, type OneDb, type UpdateRecordInput } from "../db/oneDb.js";
import { RecordTrash } from "../db/recordTrash.js";
import { causeOf, Outages } from "../connectors/outages.js";
import { isIncognito } from "../incognito/session.js";
import { DueReminders } from "../reminders/due.js";
import { Credentials } from "../security/credentials.js";
import { lockedAs } from "../security/passwordGate.js";
import { evaluateIngestFilter } from "../security/ingestFilter.js";
import { textOf, told, type SolumText } from "../texts.js";
import type { ChangeSource } from "../db/changeReceipts.js";
import type { GoogleConnection } from "../connectors/google.js";
import type { ExclusionRules, OneDbRecord } from "../types.js";
import { ringsOf } from "./alarms.js";
import { CalDav, type Lookup } from "./caldav.js";
import { freeEvent } from "./events.js";
import { EventChanges, type CalendarChangeInfo, type CalendarEventFacts, type WantedChange } from "./eventChanges.js";
import { AGAIN, EventWriting, type CalendarPlace, type EventWritingChange, type EventWritingInfo, type Field, type Fields, type Written } from "./eventWriting.js";
import { IcsFeed, type Feed } from "./feed.js";
import { GOOGLE_TASK_TABLES, GoogleServer } from "./googleServer.js";
import { parseIcs, type IcsCalendar, type IcsEvent } from "./ics.js";
import { MAC_USER } from "./macRows.js";
import { MAC_HOST, MacServer, type MacProgram } from "./macServer.js";
import { CalendarError, digest, isServer, MOST_WAIT_MS, typedAddress, type CalendarProvider, type CalendarServer, type Change, type FoundCalendar, type MacCalendarAbout } from "./provider.js";
import { occurrencesOf, type Occurrence } from "./recurrence.js";
import { guestsIn, openFile, type Guest } from "./rows.js";
import { TaskLists, type CalendarTaskFacts, type TaskListChange, type TaskListInfo, type TaskPlace } from "./taskLists.js";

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
-- A file of a calendar, with one event or a whole feed. Of its text, only the titles of a few events that could not be read are here.
CREATE TABLE IF NOT EXISTS calendar_files (
  calendar_id TEXT NOT NULL REFERENCES calendars(id) ON DELETE CASCADE,
  href TEXT NOT NULL,
  etag TEXT,
  -- When it is read again even if the server says that it is the same: the window has moved on by then, and an ETag can be wrong.
  again_at TEXT,
  unread INTEGER NOT NULL,
  withheld INTEGER NOT NULL,
  -- Which ones of the unread, for the panel.
  unread_names TEXT,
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
const BACK = 90 * DAY, AHEAD = 180 * DAY;
/** For an event that does not repeat and that Solum may write: one that is over long ago can still be changed on both sides. */
const ALWAYS = { from: -Infinity, to: Infinity };
/** How long somebody waits to hear whether their change has reached the calendar. It goes on without them. */
const HEARD_MS = 20_000;
const EVERY_MS = 15 * 60_000, FIRST_WAIT_MS = 5 * 60_000, LONGEST_WAIT_MS = 6 * 3_600_000;
/** Of the events that the window has. Those that are over stay for good, and after years a busy calendar would take nothing new because of them. */
const MOST_RECORDS = 10_000;
/** How many of the events that could not be read are named. */
const NAMED = 5;
/** Who it was, in the history and in the trash. */
export const CALENDAR_ACTOR = "calendar";

/** "google" is an account that is signed in under Connections, and "mac" are the Calendar and Reminders apps of this Mac. They have no password of their own here. */
export type CalendarKind = "ics" | "caldav" | "google" | "mac";
export interface NewCalendarAccount { kind: Exclude<CalendarKind, "google" | "mac">; address: string; name?: string; username?: string; password?: string }
/** What is known of a calendar or list of this Mac beside its name. */
export interface MacCalendarInfo extends Pick<MacCalendarAbout, "source" | "special"> {
  /** Another connection that has, or seems to have, the same one. Then everything in it is here twice. `sure`: the same events or tasks have come from both. */
  twice?: { account: string; name: string; sure: boolean };
}
export interface CalendarInfo extends EventWritingInfo {
  mac?: MacCalendarInfo;
  id: string; name: string; chosen: boolean; syncedAt?: string;
  /** Records that came from it and are there now. */
  events: number;
  /** Events that Solum could not read, or not all of them, and events or notes that the exclusion rules have kept out. */
  unread: number; withheld: number;
  /** Solum tells before its events begin. */
  tells: boolean;
  /** Changes of events that repeat or have guests: what did not get there, and what can still be taken back. Newest first. */
  changes: CalendarChangeInfo[];
  /** The first few of the unread ones, as far as something of them could be read. */
  unreadNames: UnreadName[];
}
/** `date` is a day, `YYYY-MM-DD`. */
export interface UnreadName { title?: string; date?: string }
export interface CalendarAccountInfo {
  id: string; kind: CalendarKind; name: string; host: string; username?: string; enabled: boolean; lastOk?: string; nextAt?: string;
  /** `signIn`: only the user can go on, such as with another password. `locked`: the keychain did not give out the password. */
  problem?: { at: string; error: string; errorText?: SolumText; signIn?: boolean; locked?: boolean };
  running: boolean;
  /** Since when it has stopped, once that is told. What was read of it before can be out of date. */
  stopped?: string;
  /** Of an account at Google: which one it is under Connections, and what the user lets Solum change there. */
  google?: { accountId: string; events: boolean; tasks: boolean };
  /** Each is only read until the user allows more. */
  calendars: CalendarInfo[];
  /** Its lists of tasks, which can be written to as well. */
  taskLists: (TaskListInfo & { /** Solum tells when its tasks are due. */ tells: boolean; mac?: MacCalendarInfo })[];
}

/** The host that the exclusion rules see, and where the name of the file with the password is for others: which account it is. */
const GOOGLE_HOST = "calendar.google.com", GOOGLE_FILE = "google:";
/** There is one Mac, and so one of these. */
const MAC_FILE = "mac:";
const MAC_TABLES = ["calendars", "calendar_task_lists"] as const;
/** How many events or tasks are looked for to see whether a calendar is one that Solum knows. */
const COMPARED = 500;
/** A calendar or list of this Mac that has another id now. */
interface Moved { table: typeof MAC_TABLES[number]; id: string; from: string; to: string }

/** `url` is what the user wrote, or where the domain led. */
interface Secret { url: string; password?: string; homes?: string[] }
type Row = Record<string, string | number | null>;
const COLUMNS: readonly Field[] = ["title", "body", "startAt", "endAt"];

/** What the user wrote as an address. One for mail stands for its domain. */
const placeOf = (address: string) => typedAddress(/^[^\s/@]+@([^\s/@]+)$/.exec(address.trim())?.[1] ?? address);
/** What of an address can be shown and written into the log. */
export const calendarHost = (address: string) => placeOf(address).host;

/** Whether a calendar of this Mac can be from where another connection reads one with the same name. `from` is what macOS calls its account. */
function seemsSame({ kind, host, username }: Row, from: string, { special, served }: Partial<MacCalendarAbout>): boolean {
  if (kind === "ics") return special === "subscribed";
  if (!served || special) return false;
  const google = /google|gmail/.test(from), icloud = /(?:^|\.)icloud\.com(?::\d+)?$/.test(String(host));
  return from === String(username ?? "").toLowerCase() || (kind === "google" ? google : !google && icloud === from.includes("icloud"));
}
/** Which guest of an event the user is. */
const userOf = ({ kind, username }: Row) => (kind === "mac" ? { user: MAC_USER } : username ? { user: username as string } : {});

/** The user has switched it off, or it is not there any more. */
class Ended extends Error {}

/** The calendars that the user has connected. This reads the events. They go back, and tasks go both ways, where the user has said so, see `EventWriting` and `TaskLists`. solumd has one of these, because it knows what is running. */
export class Calendars {
  private readonly credentials: Credentials;
  private readonly trash: RecordTrash;
  private readonly taskLists: TaskLists;
  private readonly writing: EventWriting;
  private readonly changes: EventChanges;
  private readonly outages: Outages;
  private readonly due: DueReminders;
  private readonly running = new Map<string, { stop: AbortController; done: Promise<void> }>();
  private closed = false;
  /** One after the other, so that the same calendar is not connected twice while the keychain is asked. */
  private adding: Promise<unknown> = Promise.resolve();

  constructor(private readonly db: OneDb, private readonly rules: () => ExclusionRules, private readonly options: { now?: () => Date; zone?: string; lookup?: Lookup; /** The sign-in at Google under Connections. It fails when that is not there. */ google?: (accountId: string) => GoogleConnection; /** How the Calendar and Reminders apps are asked. */ mac?: MacProgram } = {}) {
    db.sqlite.exec(TABLES);
    db.sqlite.exec(GOOGLE_TASK_TABLES);
    addColumn(db, "calendar_files", "unread_names", "TEXT");
    // What a Mac says of a calendar: from which account it is, and whether macOS makes it by itself.
    addColumn(db, "calendars", "about", "TEXT");
    this.credentials = new Credentials(db.workspaceDir, "credentials-calendar");
    this.trash = new RecordTrash(db);
    this.outages = new Outages(db, () => this.now().getTime());
    const about = { now: () => this.now(), zone: () => this.zone(), actor: CALENDAR_ACTOR };
    this.due = new DueReminders(db);
    this.taskLists = new TaskLists(db, this.trash, rules, about);
    this.writing = new EventWriting(db, (text, etag, calendar, own) => this.written(text, etag, calendar, own), about);
    this.changes = new EventChanges(db, this.trash, {
      on: (calendar) => this.writing.on(calendar), allowed: (event, calendar) => this.wordsOf(event, calendar)?.body !== undefined, take: (calendar, change) => this.take({ dropsPast: false }, calendar, change, this.unconnected(), false, true),
      fieldsAt: (events, day, calendar) => {
        const around = day ? { from: Date.parse(day) - 40 * DAY, to: Date.parse(day) + 40 * DAY } : ALWAYS, one = occurrencesOf(events, around, this.zone()).found.find((each) => each.day === day), words = one && this.wordsOf(one.event, calendar);
        return one && words ? { fields: fieldsOf(words, one.event.uid ?? "", one, this.zone()), event: one.event } : undefined;
      },
    }, about);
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
      FROM calendars c WHERE account_id = ? ORDER BY name COLLATE NOCASE, id`), names = sqlite.prepare("SELECT unread_names FROM calendar_files WHERE calendar_id = ? AND unread_names IS NOT NULL ORDER BY href LIMIT ?");
    const macs = this.macs(), stopped = new Map(this.outages.list().filter(({ source }) => source === "calendar").map(({ account, since }) => [account, since]));
    return (sqlite.prepare("SELECT * FROM calendar_accounts ORDER BY created_at, id").all() as Row[]).map((row) => ({
      id: row.id as string, kind: row.kind as CalendarKind, name: row.name as string, host: row.host as string, enabled: !!row.enabled, running: this.running.has(row.id as string),
      ...(row.username && { username: row.username as string }), ...(row.last_ok && { lastOk: row.last_ok as string }), ...(row.next_at && { nextAt: row.next_at as string }),
      ...(stopped.has(row.id as string) && { stopped: stopped.get(row.id as string)! }),
      ...(row.kind === "google" && { google: this.googleOf(row) }),
      ...(row.problem && { problem: JSON.parse(row.problem as string) as CalendarAccountInfo["problem"] }),
      calendars: (calendars.all(row.id!) as Row[]).map((one) => ({
        id: one.id as string, name: one.name as string, chosen: !!one.chosen, ...(one.synced_at && { syncedAt: one.synced_at as string }),
        events: one.events as number, unread: one.unread as number, withheld: one.withheld as number,
        unreadNames: (names.all(one.id!, NAMED) as Row[]).flatMap((file) => JSON.parse(file.unread_names as string) as UnreadName[]).slice(0, NAMED), ...this.writing.info(one.id as string), tells: this.due.tells(one.id as string), changes: this.changes.list(one.id as string), ...(macs.has(one.id as string) && { mac: macs.get(one.id as string)! }),
      })),
      taskLists: this.taskLists.of(row.id as string).map((list) => ({ ...list, tells: this.due.tells(list.id), ...(macs.has(list.id) && { mac: macs.get(list.id)! }) })),
    }));
  }

  /** The calendars and lists of this Mac. macOS often has the very ones that Solum reads at Google or at a calendar server too. */
  private macs(): Map<string, MacCalendarInfo> {
    const { sqlite } = this.db, found = new Map<string, MacCalendarInfo>();
    for (const [table, items] of [["calendars", "calendar_events"], ["calendar_task_lists", "calendar_tasks"]] as const) {
      const all = sqlite.prepare(`SELECT c.id, c.name, c.about, c.chosen, a.kind, a.name AS account, a.host, a.username, a.enabled FROM ${table} c JOIN calendar_accounts a ON a.id = c.account_id ORDER BY a.created_at, c.name`).all() as Row[], mine = all.filter(({ kind }) => kind === "mac");
      if (!mine.length) continue;
      const others = all.filter(({ kind, chosen, enabled }) => kind !== "mac" && chosen && enabled), [key, same] = items === "calendar_events" ? ["calendar_id", "o.uid = e.uid AND o.day = e.day"] : ["list_id", "o.uid = e.uid"];
      const both = sqlite.prepare(`SELECT 1 FROM ${items} e JOIN ${items} o ON o.${key} = ? AND ${same} AND o.gone = 0 WHERE e.${key} = ? AND e.gone = 0 LIMIT 1`), plain = (text: unknown) => String(text ?? "").normalize("NFC").trim().toLowerCase();
      for (const one of mine) {
        const { source, special, served } = JSON.parse(one.about as string ?? "{}") as Partial<MacCalendarAbout>, from = plain(source);
        const sure = others.find((other) => both.get(other.id!, one.id!)), likely = sure ?? others.find((other) => plain(other.name) === plain(one.name) && seemsSame(other, from, { special, served }));
        found.set(one.id as string, { source: source ?? "", ...(special && { special }), ...(likely && { twice: { account: likely.account as string, name: likely.name as string, sure: !!sure } }) });
      }
    }
    return found;
  }

  /** What new tasks can be of, for the choice which list they go to. */
  taskPlaces(): TaskPlace[] { return this.taskLists.allPlaces(); }

  get(id: string): CalendarAccountInfo | null { return this.list().find((one) => one.id === id) ?? null; }

  /** Asks the address once. Nothing is saved when that fails. A subscription is one calendar. Of an account, the user chooses, and none is chosen at first. */
  async add(wanted: NewCalendarAccount, signal: AbortSignal): Promise<CalendarAccountInfo> {
    const username = wanted.username?.trim() || undefined, met = await this.meet(wanted.kind, wanted.address, username, wanted.password, signal), { host } = new URL(met.secret.url);
    const id = randomUUID(), file = `calendar-${randomUUID()}`;
    const mine = this.adding.then(async () => {
      for (const row of this.db.sqlite.prepare("SELECT * FROM calendar_accounts WHERE kind = ?").all(wanted.kind) as Row[]) {
        if (row.kind === "ics" ? (await this.secretOf(row, signal))?.url === met.secret.url : row.host === host && row.username === username) throw told(TypeError, "This calendar is connected already.");
      }
      await this.credentials.removeUnused((this.db.sqlite.prepare("SELECT secret_file FROM calendar_accounts").all() as Row[]).map((row) => row.secret_file as string));
      await this.credentials.add(file, JSON.stringify(met.secret));
      try {
        this.db.transaction(() => {
          this.db.sqlite.prepare("INSERT INTO calendar_accounts (id, kind, name, host, username, secret_file, enabled, created_at, next_at) VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?)")
            .run(id, wanted.kind, wanted.name?.trim().slice(0, 80) || met.name || host, host, username ?? null, file, this.now().toISOString(), this.later(0));
          this.keepCalendars(id, met.calendars, wanted.kind === "ics");
        });
      } catch (error) {
        await this.credentials.forget(file);
        throw error;
      }
    });
    this.adding = mine.catch(() => {});
    await mine;
    if (wanted.kind === "ics") void this.sync(id);
    return this.get(id)!;
  }

  /** The calendars and task lists of an account that is signed in under Connections. None is read before the user chooses it, and nothing is changed there before Google was asked for that too. */
  async addGoogle(accountId: string, signal: AbortSignal): Promise<CalendarAccountInfo> {
    const server = this.googleServer(accountId);
    await server.look(signal);
    const found = await server.calendars(signal), username = this.options.google!(accountId).store.account("google")?.account?.toLowerCase() ?? null, file = `${GOOGLE_FILE}${accountId}`;
    const same = (this.db.sqlite.prepare("SELECT * FROM calendar_accounts WHERE kind = 'google'").all() as Row[]).find((row) => row.secret_file === file || (username !== null && row.username === username));
    if (same?.secret_file === file && same.enabled) throw told(TypeError, "This calendar is connected already.");
    const id = same?.id as string ?? randomUUID();
    this.db.transaction(() => {
      // The same account, signed in once more, such as after a backup was restored. What came from it stays connected.
      if (same) this.db.sqlite.prepare("UPDATE calendar_accounts SET secret_file = ?, enabled = 1, tries = 0, problem = NULL, next_at = ? WHERE id = ?").run(file, this.later(0), id);
      else this.db.sqlite.prepare("INSERT INTO calendar_accounts (id, kind, name, host, username, secret_file, enabled, created_at, next_at) VALUES (?, 'google', 'Google', ?, ?, ?, 1, ?, ?)").run(id, GOOGLE_HOST, username, file, this.now().toISOString(), this.later(0));
      this.keepCalendars(id, found);
    });
    if (same) { await this.halt(id); void this.sync(id); }
    return this.get(id)!;
  }

  /** Only the Mac app can ask macOS. */
  get macSupported(): boolean { return MacServer.supported(this.options.mac ?? {}); }
  private macServer() { return new MacServer(this.options.mac ?? {}, { now: () => this.now(), window: { back: BACK, ahead: AHEAD } }); }
  /** The calendars and lists of this Mac that macOS lets Solum see. None is read before the user chooses it. A second time, it looks what is there now. */
  async addMac(signal: AbortSignal): Promise<CalendarAccountInfo> {
    const server = this.macServer(), found = await server.calendars(signal), row = () => this.db.sqlite.prepare("SELECT * FROM calendar_accounts WHERE kind = 'mac'").get() as Row | undefined, before = row(), id = before?.id as string ?? randomUUID(), moved = before ? await this.movedMac(id, server, found, signal) : [];
    this.db.transaction(() => {
      if (row()) this.db.sqlite.prepare("UPDATE calendar_accounts SET enabled = 1, tries = 0, problem = NULL, next_at = ? WHERE kind = 'mac'").run(this.later(0));
      else this.db.sqlite.prepare("INSERT INTO calendar_accounts (id, kind, name, host, secret_file, enabled, created_at, next_at) VALUES (?, 'mac', 'Apple Calendar', ?, ?, 1, ?, ?)").run(id, MAC_HOST, MAC_FILE, this.now().toISOString(), this.later(0));
      this.follow(row()!.id as string, moved);
      this.keepCalendars(row()!.id as string, found);
    });
    const { id: mine } = row()!;
    if (before) { await this.halt(mine as string); void this.sync(mine as string); }
    return this.get(mine as string)!;
  }

  private googleServer(accountId: string): GoogleServer {
    let google: GoogleConnection | undefined;
    try { google = this.options.google?.(accountId); } catch { /* It was taken away under Connections. */ }
    if (!google) throw told(CalendarError, "Google is not connected for this any more. Connect it again under Connections.");
    return new GoogleServer(this.db, google, { now: () => this.now(), zone: () => this.zone() });
  }
  private googleOf(row: Row): NonNullable<CalendarAccountInfo["google"]> {
    const accountId = String(row.secret_file).slice(GOOGLE_FILE.length);
    try { const server = this.googleServer(accountId); return { accountId, events: server.may("calendar", "write"), tasks: server.may("tasks", "write") }; } catch { return { accountId, events: false, tasks: false }; }
  }

  /** The address, or its name and password, as the user gave them, and what is there. */
  private async meet(kind: CalendarKind, address: string, username: string | undefined, password: string | undefined, signal: AbortSignal): Promise<{ secret: Secret; name?: string; calendars: FoundCalendar[] }> {
    if (kind === "ics") {
      const url = typedAddress(address), { feed: { name } } = (await this.feedAt(url).read(signal))!;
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
    const { sqlite } = this.db, events = found.filter(({ noEvents }) => !noEvents), save = sqlite.prepare("INSERT INTO calendars (id, account_id, href, name, chosen, about) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT (account_id, href) DO UPDATE SET name = excluded.name, about = excluded.about");
    this.taskLists.keep(account, found);
    for (const { href, name, readonly, about } of events) {
      save.run(randomUUID(), account, href, name, Number(chosen), about ? JSON.stringify(about) : null);
      this.writing.noteReadonly(sqlite.prepare("SELECT id FROM calendars WHERE account_id = ? AND href = ?").get(account, href)!.id as string, !!readonly);
    }
    for (const { id, href } of sqlite.prepare("SELECT id, href FROM calendars c WHERE account_id = ? AND chosen = 0 AND NOT EXISTS (SELECT 1 FROM calendar_events e WHERE e.calendar_id = c.id)").all(account) as Row[]) {
      if (!events.some((one) => one.href === href)) sqlite.prepare("DELETE FROM calendars WHERE id = ?").run(id!);
    }
  }

  /**
   * macOS can give a calendar another id, such as when it reads an account anew. Its name says nothing about whose it is: "Home" in "iCloud" is there for everybody. So a new one is
   * the old one only when at least half of what was known of the old one is in it, not counting what has guests, which can be in the calendar of each of them. Otherwise it is
   * a new one, which nobody has chosen. One that Solum has seen before and nobody has chosen can still be it: macOS may not have read its events yet at that time.
   */
  private async movedMac(account: string, server: MacServer, found: readonly FoundCalendar[], signal: AbortSignal): Promise<Moved[]> {
    const { sqlite } = this.db, moved: Moved[] = [];
    for (const table of MAC_TABLES) {
      const rows = sqlite.prepare(`SELECT id, href, name, about FROM ${table} WHERE account_id = ? AND about IS NOT NULL`).all(account) as Row[], places = found.filter(({ noEvents }) => !!noEvents === (table === "calendar_task_lists")), taken = new Set<string>();
      const known = sqlite.prepare(table === "calendars" ? `SELECT e.href FROM calendar_events e LEFT JOIN calendar_event_facts f ON f.calendar_id = e.calendar_id AND f.uid = e.uid WHERE e.calendar_id = ? AND e.gone = 0 AND COALESCE(f.guests, 0) = 0 GROUP BY e.href ORDER BY MAX(e.starts) DESC LIMIT ?`
        : "SELECT href FROM calendar_tasks WHERE list_id = ? AND gone = 0 ORDER BY uid LIMIT ?");
      for (const row of rows.filter(({ href }) => !places.some((one) => one.href === href))) {
        const open = places.filter(({ href, name, about }) => name === row.name && JSON.stringify(about) === row.about && !taken.has(href) && this.unusedMac(table, account, href)), paths = open.length ? (known.all(row.id!, COMPARED) as Row[]).map(({ href }) => href as string) : [];
        let best: { href: string; size: number } | undefined;
        if (paths.length) for (const { href } of open) { const { size } = await server.has(href, paths, signal); if (size * 2 >= paths.length && size > (best?.size ?? 0)) best = { href, size }; }
        if (best) { taken.add(best.href); moved.push({ table, id: row.id as string, from: row.href as string, to: best.href }); }
      }
    }
    return moved;
  }
  /** Nobody has chosen it, and nothing has come from it. */
  private unusedMac(table: Moved["table"], account: string, href: string): boolean {
    const [items, key] = table === "calendars" ? ["calendar_events", "calendar_id"] : ["calendar_tasks", "list_id"];
    return !this.db.sqlite.prepare(`SELECT 1 FROM ${table} c WHERE account_id = ? AND href = ? AND (chosen = 1 OR EXISTS (SELECT 1 FROM ${items} i WHERE i.${key} = c.id))`).get(account, href);
  }
  /** The caller holds the transaction. What has changed while macOS was asked is left alone. */
  private follow(account: string, moved: readonly Moved[]) {
    for (const { table, id, from, to } of moved) {
      if (!this.db.sqlite.prepare(`SELECT 1 FROM ${table} WHERE id = ? AND account_id = ? AND href = ?`).get(id, account, from) || !this.unusedMac(table, account, to)) continue;
      this.db.sqlite.prepare(`DELETE FROM ${table} WHERE account_id = ? AND href = ?`).run(account, to);
      this.db.sqlite.prepare(`UPDATE ${table} SET href = ? WHERE id = ?`).run(to, id);
    }
  }

  private feedAt(url: URL) { return new IcsFeed(url, () => this.now().getTime() - BACK); }

  private async secretOf(row: Row, signal?: AbortSignal): Promise<Secret | undefined> {
    const text = await this.credentials.get(row.secret_file as string, signal);
    return text === undefined ? undefined : JSON.parse(text) as Secret;
  }

  private async providerOf(row: Row, signal?: AbortSignal): Promise<CalendarProvider> {
    if (row.kind === "google") {
      const server = this.googleServer(String(row.secret_file).slice(GOOGLE_FILE.length));
      await server.look(signal);
      return server;
    }
    if (row.kind === "mac") return this.macServer();
    // Not one that wants the person: the password is there, and this goes on by itself when the keychain is open.
    const secret = await this.secretOf(row, signal).catch((error: unknown) => { throw lockedAs(error, (key) => Object.assign(told(CalendarError, key), { locked: true as const })); });
    if (!secret) {
      const error = told(CalendarError, row.kind === "ics" ? "The address of this calendar is not on this computer, such as after a backup was restored. Enter it again." : "The password of this calendar is not on this computer, such as after a backup was restored. Enter it again.");
      error.signIn = true;
      throw error;
    }
    return row.kind === "ics" ? this.feedAt(new URL(secret.url)) : new CalDav(new URL(secret.url), { username: row.username as string, password: secret.password ?? "" }, secret.homes);
  }

  /** Another password, or for a subscription another address. What came in stays connected. */
  async renew(id: string, { address, password }: { address?: string; password?: string }, signal: AbortSignal): Promise<CalendarAccountInfo | null> {
    const row = this.row(id);
    if (!row || row.kind === "google" || row.kind === "mac") return null;
    const known = row.kind === "caldav" ? (await this.secretOf(row, signal))?.url ?? `https://${row.host as string}` : address;
    if (!known) throw told(TypeError, "Write the address of the calendar, such as https://example.com/calendar.ics.");
    const met = await this.meet(row.kind as CalendarKind, known, row.username as string ?? undefined, password, signal), file = `calendar-${randomUUID()}`;
    await this.credentials.add(file, JSON.stringify(met.secret));
    const saved = this.db.transaction(() => {
      const { changes } = this.db.sqlite.prepare("UPDATE calendar_accounts SET secret_file = ?, host = ?, tries = 0, problem = NULL, next_at = ? WHERE id = ? AND secret_file = ?").run(file, new URL(met.secret.url).host, this.later(0), id, row.secret_file!);
      if (changes) { this.keepCalendars(id, met.calendars); this.outages.end("calendar", id); }
      return !!changes;
    });
    await this.credentials.forget(saved ? row.secret_file as string : file);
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
    if (row.kind !== "ics") {
      const provider = await this.providerOf(row, signal), found = await provider.calendars(signal), moved = provider instanceof MacServer ? await this.movedMac(id, provider, found, signal) : [];
      this.db.transaction(() => { if (this.row(id)?.secret_file === row.secret_file) { this.follow(id, moved); this.keepCalendars(id, found); } });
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
    if (!chosen) { this.writing.end(calendar); this.changes.end(calendar); this.due.setTells(calendar, false); }
    if (chosen) this.db.sqlite.prepare("UPDATE calendar_accounts SET next_at = ? WHERE id = ? AND next_at IS NOT NULL").run(this.later(0), id);
    await this.halt(id);
    if (chosen) void this.sync(id);
    return this.get(id);
  }

  /** What the user decides about a list of tasks. Null when it is not there. */
  async changeTasks(id: string, list: string, change: TaskListChange): Promise<CalendarAccountInfo | null> {
    if (("takesNew" in change && change.takesNew) || ("place" in change && change.on)) this.takesNone(id);
    if ("chosen" in change && !change.chosen) this.due.setTells(list, false);
    return this.taskLists.change(id, list, change) ? this.anew(id) : null;
  }

  /** Whether Solum tells of what is in this calendar or list. Only of one that it reads. Nothing is asked for at the server. */
  changeTells(id: string, place: string, on: boolean): CalendarAccountInfo | null {
    const account = this.get(id), one = [...account?.calendars ?? [], ...account?.taskLists ?? []].find((each) => each.id === place);
    if (!one || (on && !one.chosen)) return null;
    this.due.setTells(place, on, this.now());
    return this.get(id);
  }

  private takesNone(id: string) { if (this.row(id)?.kind === "mac") throw told(TypeError, "Solum changes what is there in Calendar and Reminders on this Mac, and makes nothing new there."); }

  /** The same for what goes to a calendar with events. */
  async changeEvents(id: string, calendar: string, change: EventWritingChange): Promise<CalendarAccountInfo | null> {
    if ("takesNew" in change && change.takesNew) this.takesNone(id);
    if (!this.writing.change(id, calendar, change)) return null;
    if ("writes" in change && !change.writes) this.changes.end(calendar);
    return this.anew(id);
  }

  /** What the app has to know before an event is changed. Null for a record that is in no calendar. */
  eventFacts(record: string): CalendarEventFacts | null { return this.changes.facts(record); }
  /** The same for a task. */
  taskFacts(record: string): CalendarTaskFacts | null { return this.taskLists.facts(record); }

  private async serverFor(calendar: string, signal: AbortSignal): Promise<{ server: CalendarServer; place: CalendarPlace & { href: string } }> {
    const row = this.db.sqlite.prepare("SELECT c.id AS calendar_id, c.name AS calendar_name, c.href, a.* FROM calendars c JOIN calendar_accounts a ON a.id = c.account_id WHERE c.id = ?").get(calendar) as Row | undefined, server = row && await this.providerOf(row, signal);
    if (!row || !server || !isServer(server)) throw told(TypeError, "Solum cannot write to this calendar. Either it is not chosen, or the server only lets you read it.");
    return { server, place: { id: calendar, name: row.calendar_name as string, host: row.host as string, href: row.href as string, ...userOf(row) } };
  }
  /** Who may get a message about a change of this event, asked at the server at this moment. */
  async eventGuests(record: string, signal: AbortSignal): Promise<{ guests: Guest[]; digest: string }> {
    const calendar = this.db.sqlite.prepare("SELECT calendar_id FROM calendar_events WHERE record_id = ? AND gone = 0").get(record)?.calendar_id as string | undefined;
    if (!calendar) throw told(Error, "Stale choice: this event is not in the calendar any more, or Solum cannot read all of it. Read the calendar again.");
    const { server, place } = await this.serverFor(calendar, signal);
    return this.changes.guestsNow(server, place, record, signal);
  }
  /** The same for taking a change back. */
  async changeGuests(change: string, signal: AbortSignal): Promise<{ guests: Guest[]; digest: string }> {
    const at = this.changes.calendarOf(change);
    if (!at) throw told(Error, "Stale choice: this calendar was changed elsewhere. Look at it again.");
    const { server, place } = await this.serverFor(at.calendar, signal);
    return this.changes.guestsOf(server, place, change, signal);
  }
  /** Changes an event of a calendar here, for one time or for more of a row, and notes what goes to the calendar. Nothing is asked at the server yet, see `heard`. */
  changeEvent(record: string, wanted: WantedChange, actor: string, from: ChangeSource): { id?: string; receipt?: string } | null { return this.changes.change(record, wanted, actor, from); }
  /** Takes back such a change. False when that cannot be done any more. */
  undoEvent(change: string, actor: string, guests?: string): { undone: boolean; account?: string } {
    const account = this.changes.calendarOf(change)?.account;
    return { undone: this.changes.undo(change, actor, guests), ...(account && { account }) };
  }
  /** What has become of a change. Undefined once it was taken back, or is over for long. */
  changeInfo(change: string): CalendarChangeInfo | undefined { return this.changes.info(change); }
  /** Which change a receipt in the history of a record belongs to. */
  changeOf(record: string, receipt: string): string | undefined { return this.changes.ofReceipt(record, receipt); }
  accountOfEvent(record: string): string | undefined { return this.changes.accountOf(record); }
  accountOfChange(change: string): string | undefined { return this.changes.calendarOf(change)?.account; }
  /** Sends what waits for an account now, and gives up waiting for the answer after a while. What has become of it is in `eventFacts`. */
  async heard(account: string): Promise<void> {
    await this.halt(account);
    this.db.sqlite.prepare("UPDATE calendar_accounts SET next_at = ? WHERE id = ? AND next_at IS NOT NULL").run(this.later(0), account);
    let timer: NodeJS.Timeout | undefined;
    await Promise.race([this.sync(account), new Promise<void>((resolve) => { timer = setTimeout(resolve, HEARD_MS); timer.unref(); })]);
    clearTimeout(timer);
  }

  /** A choice was written down, so what is on its way stops at the next task or event. Then it ends, and begins anew with what counts now. */
  private async anew(id: string): Promise<CalendarAccountInfo | null> {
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
      this.db.sqlite.prepare("DELETE FROM due_sources WHERE id IN (SELECT id FROM calendars WHERE account_id = ?1 UNION SELECT id FROM calendar_task_lists WHERE account_id = ?1)").run(id);
      // An event that was made here has the id of its record as its UID. It did not come from there, and stays.
      const records = this.db.sqlite.prepare("SELECT DISTINCT record_id FROM calendar_events e JOIN calendars c ON c.id = e.calendar_id WHERE c.account_id = ? AND e.uid <> e.record_id").all(id) as Row[];
      if (!keep) for (const record of [...records.map(({ record_id: event }) => event as string), ...this.taskLists.cameFrom(id)]) {
        // What another calendar still has stays, named after that one.
        if (!this.db.sqlite.prepare("SELECT 1 FROM calendar_events e JOIN calendars c ON c.id = e.calendar_id WHERE e.record_id = ? AND e.gone = 0 AND c.account_id <> ? LIMIT 1").get(record, id)) this.trash.put(record, "desktop_ui");
      }
      this.taskLists.releaseAccount(id);
      this.db.sqlite.prepare("DELETE FROM calendar_accounts WHERE id = ?").run(id);
      for (const { record_id: record } of records) this.nameCalendars(record as string);
    });
    // The sign-in at Google belongs to Connections and stays, and what macOS allows is asked for and taken back there.
    if (row.kind !== "google" && row.kind !== "mac") await this.credentials.forget(row.secret_file as string);
    return true;
  }

  /**
   * Those whose time has come. One that waits for longer than anything here does got its time from a clock that was wrong. In an incognito
   * session they wait, because Solum takes in nothing by itself then: only what the user reads by hand.
   */
  runDue(): Promise<unknown> {
    const due = this.closed || isIncognito(this.db) ? [] : this.db.sqlite.prepare("SELECT id FROM calendar_accounts WHERE enabled = 1 AND (next_at <= ? OR next_at > ?)").all(this.now().toISOString(), this.later(MOST_WAIT_MS)) as Row[];
    return Promise.all(due.map(({ id }) => this.sync(id as string)));
  }

  /** The keychain is open again. */
  unlocked(): Promise<unknown> {
    this.db.sqlite.prepare("UPDATE calendar_accounts SET next_at = ? WHERE enabled = 1 AND json_extract(problem, '$.locked')").run(this.later(0));
    return this.runDue();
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

  /** For the beginning of an incognito session. What is read already stays, and the rest is read after it, because its time has still come. */
  async rest(): Promise<void> {
    await Promise.all([...this.running.keys()].map((id) => this.halt(id)));
  }

  async close(): Promise<void> {
    this.closed = true;
    await this.rest();
  }

  private async run(id: string, signal: AbortSignal) {
    // The caller notes first that this runs.
    await Promise.resolve();
    const row = this.row(id), { sqlite } = this.db;
    if (!row?.enabled) return;
    const end = (tries: number, next: string | null, problem: object | null) => {
      sqlite.prepare("UPDATE calendar_accounts SET tries = ?, next_at = ?, problem = ?, last_ok = COALESCE(?, last_ok) WHERE id = ? AND secret_file = ?").run(tries, next, problem && JSON.stringify(problem), problem ? null : this.now().toISOString(), id, row.secret_file!);
    };
    let problem: unknown, again = false;
    try {
      const provider = await this.providerOf(row, signal), check = () => { if (signal.aborted || !sqlite.prepare("SELECT 1 FROM calendar_accounts WHERE id = ? AND enabled AND secret_file = ?").get(id, row.secret_file!)) throw new Ended(); };
      for (const calendar of sqlite.prepare("SELECT * FROM calendars WHERE account_id = ? AND chosen = 1 ORDER BY id").all(id) as Row[]) {
        // One calendar that is not there any more does not keep the others from being read.
        try {
          const whole = await this.read(provider, row, calendar, signal);
          if (!whole || !isServer(provider)) continue;
          const place = { id: calendar.id as string, name: calendar.name as string, host: row.host as string, href: calendar.href as string, ...userOf(row) };
          await this.writing.push(provider, place, check, signal);
          again = (await this.changes.push(provider, place, check, signal)) || again;
        } catch (error) {
          signal.throwIfAborted();
          if (error instanceof Ended || (error as CalendarError).signIn) throw error;
          problem ??= error;
        }
      }
      if (isServer(provider)) for (const list of this.taskLists.chosen(id)) {
        try {
          await this.taskLists.sync(provider, list, row.host as string, check, signal);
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
    if (!problem) { this.outages.works("calendar", id); return end(0, this.later(again ? 0 : EVERY_MS), null); }
    const { signIn, locked, waitMs = 0 } = problem as CalendarError, tries = Number(row.tries) + Number(!locked), error = (problem as Error).message, errorText = textOf(problem);
    const againMs = Math.max(waitMs, Math.min(FIRST_WAIT_MS * 2 ** Math.min(Math.max(tries - 1, 0), 10), LONGEST_WAIT_MS));
    // Nobody has asked the calendar, and the notice of the keychain says it already.
    if (!locked) this.outages.stopped("calendar", id, causeOf(problem), againMs);
    end(tries, signIn ? null : this.later(againMs), { at: this.now().toISOString(), error, ...(errorText && { errorText }), ...(signIn && { signIn }), ...(locked && { locked }) });
  }

  /** False when so much is missing at once that nothing goes on before the user has said what to do. */
  private async read(provider: CalendarProvider, account: Row, calendar: Row, signal: AbortSignal): Promise<boolean> {
    const { sqlite } = this.db, id = calendar.id as string, now = this.now().toISOString(), place = { id, name: calendar.name as string, host: account.host as string, ...userOf(account) };
    const known = new Map((sqlite.prepare("SELECT href, etag, again_at FROM calendar_files WHERE calendar_id = ?").all(id) as Row[]).map((file) => [file.href as string, { etag: file.etag as string | null, stale: file.again_at !== null && String(file.again_at) <= now }]));
    // macOS can have a calendar with nothing in it for a moment, such as while it reads the account anew. So one of this Mac is asked about also when it is only read.
    const kept = this.unconnected(), gone: string[] | undefined = account.kind === "mac" || this.writing.guards(id) ? [] : undefined;
    // Each file is a step of its own, with what is known of it. After a stop, the ones that are in are not asked for again.
    const step = <T>(work: () => T): T => this.db.transaction(() => {
      const still = sqlite.prepare("SELECT 1 FROM calendars c JOIN calendar_accounts a ON a.id = c.account_id WHERE c.id = ? AND c.chosen AND a.enabled AND a.secret_file = ?").get(id, account.secret_file!);
      if (!still || signal.aborted) throw new Ended();
      return work();
    });
    for await (const change of provider.changes({ href: calendar.href as string, token: calendar.token as string | null }, known, signal)) {
      if (gone && "gone" in change) { gone.push(change.href); continue; }
      if (gone && "token" in change) {
        const go = step(() => this.writing.missing(id, new Set(gone)));
        // Without the new token, the next pass is told of them again.
        if (go === "wait") return false;
        for (const href of gone) step(() => this.take(provider, place, { href, gone: true }, kept, go === "keep"));
        step(() => this.writing.found(id));
      }
      step(() => this.take(provider, place, change, kept));
      // A long feed or a long list does not keep solumd from everything else.
      await new Promise(setImmediate);
    }
    return true;
  }

  /** Records of a calendar that was removed while its records were kept. When the same event comes again, it is that record. */
  private unconnected(): Map<string, string> {
    return new Map((this.db.sqlite.prepare(`SELECT id, json_extract(properties, '$.calendarEvent') AS event FROM records
      WHERE type = 'event' AND provenance = 'web' AND json_extract(properties, '$.calendarEvent') IS NOT NULL AND id NOT IN (SELECT record_id FROM calendar_events)`).all() as Row[]).map((row) => [String(row.event), row.id as string]));
  }

  /** `keep`: what is gone there stays here, and is only here from now on. `settling`: a change that Solum has made there is over, and this is what it came to. */
  private take(provider: Pick<CalendarProvider, "dropsPast">, calendar: CalendarPlace, change: Change, kept: Map<string, string>, keep = false, settling = false) {
    const { sqlite } = this.db, { id } = calendar;
    if ("token" in change) {
      sqlite.prepare("UPDATE calendars SET token = ?, synced_at = ? WHERE id = ?").run(change.token, this.now().toISOString(), id);
      return;
    }
    if (!("gone" in change) && !settling && this.changes.holds(id, change.href)) return;
    const save = (etag: string | null, again: string | null, unread: number, withheld: number, names: UnreadName[] = []) => sqlite.prepare(`INSERT INTO calendar_files (calendar_id, href, etag, again_at, unread, withheld, unread_names) VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT DO UPDATE SET etag = excluded.etag, again_at = excluded.again_at, unread = excluded.unread, withheld = excluded.withheld, unread_names = excluded.unread_names`).run(id, change.href, etag, again, unread, withheld, names.length ? JSON.stringify(names) : null);
    const links = sqlite.prepare("SELECT * FROM calendar_events WHERE calendar_id = ? AND href = ? AND gone = 0").all(id, change.href) as Row[];
    if ("gone" in change) {
      for (const link of links) this.toTrash(link, keep);
      this.writing.lost(id, change.href);
      sqlite.prepare("DELETE FROM calendar_files WHERE calendar_id = ? AND href = ?").run(id, change.href);
      return;
    }
    if ("missing" in change) { save(null, this.later(0), 1, 0); return; }
    let file: Feed | IcsCalendar;
    // One damaged event of a calendar can be right again later. A feed that is damaged as a whole does not get here.
    try { file = "feed" in change ? change.feed : parseIcs(change.text); } catch {
      save(change.etag, this.later(AGAIN), 1, 0);
      return;
    }
    const now = this.now().getTime(), window = { from: now - BACK, to: now + AHEAD }, groups = new Map<string, IcsEvent[]>(), unclear = new Set(file.skipped?.map(({ uid }) => uid));
    // Some feeds leave the UID out. Such an event is another one when its time or its title changes.
    for (const event of file.events) { const uid = event.uid ?? `solum:${digest(event.start.value + event.summary)}`; groups.set(uid, [...groups.get(uid) ?? [], event]); }
    const names: UnreadName[] = [], name = (one: UnreadName) => { const named = names.length < NAMED && this.nameOf(one, calendar); if (named) names.push(named); };
    file.skipped?.forEach(name);
    let unread = file.skippedEvents, withheld = 0, room = MOST_RECORDS - Number(sqlite.prepare("SELECT COUNT(*) AS count FROM calendar_events WHERE calendar_id = ? AND starts >= ?").get(id, window.from)!.count);
    const here = this.zone(), present = new Set<string>(), verdicts = new Map<IcsEvent, Fields | null>();
    // What it takes to write its event, where the user lets Solum do that.
    const mine = "text" in change && this.writing.on(id) ? change.fixed ? { held: 1 as const } : this.writtenIn(file as IcsCalendar, change.text, change.etag, calendar) : undefined, single = mine && "event" in mine ? mine : undefined;
    const etag = mine && sqlite.prepare("SELECT etag FROM calendar_files WHERE calendar_id = ? AND href = ?").get(id, change.href)?.etag;
    const raw = "text" in change ? change : undefined, open = !!raw?.etag && !raw.fixed && !!openFile(file as IcsCalendar, raw.text), guests = raw ? guestsIn(raw.text).length : 0;
    let lasting = unread > 0;
    for (const [uid, events] of groups) {
      const { found, unclear: some } = occurrencesOf(events, single && sqlite.prepare("SELECT 1 FROM calendar_events WHERE calendar_id = ? AND uid = ? AND day = ''").get(id, uid) ? ALWAYS : window, here);
      const about = events.find(({ recurrenceId }) => !recurrenceId) ?? events[0]!, unreadOne = () => { unread++; name({ title: about.summary, date: about.start.value }); };
      if (some) { unclear.add(uid); unreadOne(); }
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
        const { day } = occurrence, fields = fieldsOf(words, uid, occurrence, here), back = single && this.writing.mine(calendar, uid, single);
        const made = this.put({ calendar: id, uid, day, href: change.href, starts: occurrence.starts }, fields, kept, room > 0);
        back?.();
        if (made === "new") room--; else if (made === "full") { unreadOne(); break; }
      }
      this.changes.note(id, uid, raw ? guests : Math.max(0, ...events.map((event) => new Set([event.organizer, ...event.attendees ?? []].filter(Boolean)).size)), open && !some && events.every((event) => (verdicts.has(event) ? verdicts.get(event) : this.wordsOf(event, calendar))?.body !== undefined), found.some(({ day }) => day !== ""));
      if (mine) this.writing.saw(calendar, uid, mine, change.etag !== null && etag === change.etag);
    }
    // What was not understood says nothing about what was deleted, and what is long over is not looked at any more.
    const over = provider.dropsPast ? now : window.from;
    for (const link of sqlite.prepare("SELECT * FROM calendar_events WHERE calendar_id = ? AND href = ? AND gone = 0").all(id, change.href) as Row[]) {
      if (!present.has(`${link.uid}\n${link.day}`) && !unclear.has(link.uid as string) && !unclear.has("") && Number(link.starts) >= over) this.toTrash(link);
    }
    save(change.etag, lasting ? this.later(AGAIN) : null, unread, withheld, names);
  }

  /** The event of a file as One DB has it, when Solum may write it. The server has to say which version this is, or one would be written over another. */
  private writtenIn(file: IcsCalendar, text: string, etag: string | null | undefined, calendar: CalendarPlace, own = false): Written {
    const event = etag ? freeEvent(file, text) : undefined, occurrence = event && occurrencesOf([event], ALWAYS, this.zone()).found[0], words = occurrence && this.wordsOf(event, calendar, own);
    if (!event || !occurrence) return { held: 1 };
    return words && words.body !== undefined ? { event, fields: fieldsOf(words, event.uid!, occurrence, this.zone()), starts: occurrence.starts } : { held: 2 };
  }

  private written(text: string, etag: string | null | undefined, calendar: CalendarPlace, own?: boolean): Written {
    try { return this.writtenIn(parseIcs(text), text, etag, calendar, own); } catch { return { held: 1 }; }
  }

  /** What is said of an event that could not be read. A title that the exclusion rules keep out is not shown here either. */
  private nameOf({ title = "", date }: UnreadName, { host }: CalendarPlace): UnreadName | undefined {
    const words = title.trim().slice(0, 100), shown = words && evaluateIngestFilter({ kind: "notification", site: host, title: words, body: "" }, this.rules()).allowed ? words : "";
    return shown || date ? { ...(shown && { title: shown }), ...(date && { date: date.slice(0, 10) }) } : undefined;
  }

  /** What the exclusion rules let in: null for none of it, and without `body` when only that stays out. */
  private wordsOf(event: IcsEvent, { name, host, user }: CalendarPlace, own = false): Fields | null {
    const allowed = (title: string, body = "") => own || evaluateIngestFilter({ kind: "notification", site: host, title, body }, this.rules()).allowed;
    if (!allowed(event.summary, event.location)) return null;
    const link = event.url && /^https?:\/\//i.test(event.url) && URL.canParse(event.url) ? event.url : null, body = event.description ?? "";
    return { title: event.summary.trim() || name, ...(allowed("", body) && { body }), calendar: name, location: event.location ?? null, link, answer: user && event.declinedBy?.includes(user.toLowerCase()) ? "declined" : null };
  }

  private toTrash({ calendar_id: calendar, uid, day, record_id: record }: Row, keep = false) {
    const { sqlite } = this.db, gone = () => sqlite.prepare("UPDATE calendar_events SET gone = 1 WHERE calendar_id = ? AND uid = ? AND day = ?").run(calendar!, uid!, day!);
    // Another calendar still has this appointment: it stays as one record, named after the calendars that still have it.
    const others = sqlite.prepare("SELECT 1 FROM calendar_events WHERE record_id = ? AND gone = 0 AND NOT (calendar_id = ? AND uid = ? AND day = ?) LIMIT 1").get(record, calendar, uid, day);
    if (others) { gone(); this.nameCalendars(record as string); return; }
    // The user can have done that before, and then it stays theirs.
    if (keep || this.trash.put(record as string, CALENDAR_ACTOR)) gone();
  }

  /** The names of the calendars that still have this record, comma separated in a stable order. `extra` is one about to be noted. Empty when none does. */
  private calendarNames(record: string, extra?: string | null): string {
    const rows = this.db.sqlite.prepare("SELECT c.name FROM calendar_events e JOIN calendars c ON c.id = e.calendar_id WHERE e.record_id = ? AND e.gone = 0").all(record) as Row[];
    const names = rows.map((row) => String(row.name));
    if (extra) names.push(extra);
    return [...new Set(names)].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)).join(", ");
  }

  /** Writes the calendars that still have the record into it. With none left, the name it had stays. */
  private nameCalendars(record: string) {
    const name = this.calendarNames(record), one = name ? this.db.getRecord(record) : null;
    if (!one || one.properties.calendar === name) return;
    this.db.updateOwnRecord(record, { properties: { ...one.properties, calendar: name } }, CALENDAR_ACTOR);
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
      // The same appointment in another calendar: the same event with the same UID and day is one record, named after both.
      const siblings = sqlite.prepare("SELECT record_id FROM calendar_events WHERE uid = ? AND day = ? AND gone = 0 ORDER BY record_id").all(at.uid, at.day) as Row[];
      const shared = siblings.find((row) => sqlite.prepare("SELECT 1 FROM records WHERE id = ?").get(row.record_id)) ?? siblings[0];
      // One that was made here has the id of its record there. It is known by that when its connection was forgotten, or when another device has put it there.
      const before = kept.get(fields.calendarEvent!) ?? (at.day ? undefined : sqlite.prepare("SELECT id FROM records WHERE id = ? AND type = 'event' AND id NOT IN (SELECT record_id FROM calendar_events)").get(at.uid)?.id as string | undefined) ?? shared?.record_id as string | undefined;
      kept.delete(fields.calendarEvent!);
      record = before ? this.db.getRecord(before) : null;
      // The user has deleted this appointment here, and it stays deleted although the other calendar still has it.
      if (before && !record && sqlite.prepare("SELECT 1 FROM trash WHERE json_extract(record, '$.id') = ?").get(before)) { note(before); return link ? "known" : "new"; }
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
    for (const name of names.filter((one) => one !== "calendar" && digest(fields[one]) !== seen[one])) {
      const value = fields[name]!;
      if (COLUMNS.includes(name)) { if ((record[name as "title"] ?? null) !== value) Object.assign(patch, { [name]: value }); }
      else if ((properties[name] ?? null) !== value) { if (value === null) delete properties[name]; else properties[name] = value; patch.properties = properties; }
    }
    // The record names every calendar that has it now, whichever one was read last. One that is the person's own stays theirs, without a name of a calendar.
    const label = typeof properties.calendar === "string" ? this.calendarNames(record.id, fields.calendar) : "";
    if (label && properties.calendar !== label) { properties.calendar = label; patch.properties = properties; }
    // From now on it has words that somebody else can have written, so it is not only the user's own any more. It never goes the other way.
    if (record.provenance !== "web" && (patch.title ?? patch.body ?? patch.properties) !== undefined) sqlite.prepare("UPDATE records SET provenance = 'web' WHERE id = ?").run(record.id);
    if (Object.keys(patch).length) this.db.updateOwnRecord(record.id, patch, CALENDAR_ACTOR);
    note(record.id);
    return link ? "known" : "new";
  }
}

function fieldsOf(words: Fields, uid: string, one: Occurrence, here: string): Fields {
  return { ...words, startAt: one.startAt, endAt: one.endAt ?? null, timeZone: one.zone ?? null, calendarEvent: `${uid} ${one.day}`.trim(), alarms: ringsOf(one, here) };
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
