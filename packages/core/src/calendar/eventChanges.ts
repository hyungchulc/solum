import { randomUUID, createHash } from "node:crypto";
import { ChangeReceipts, type ChangeSource } from "../db/changeReceipts.js";
import { StaleRecordError, type OneDb, type UpdateRecordInput } from "../db/oneDb.js";
import { RecordTrash } from "../db/recordTrash.js";
import { isIncognito } from "../incognito/session.js";
import { told } from "../texts.js";
import type { OneDbRecord } from "../types.js";
import { changedAt, EVENT_FIELDS, eventChanges, eventFields, type EventFields } from "./events.js";
import type { CalendarPlace, Field, Fields } from "./eventWriting.js";
import { parseIcs, type IcsEvent } from "./ics.js";
import { notTaken, pathFor } from "./icsText.js";
import { digest, type CalendarError, type CalendarServer, type Change } from "./provider.js";
import { dayOf, momentOf, wallAt } from "./recurrence.js";
import { asNewer, changeFile, openFile, sameFile, type Guest, type OpenFile, type RowPatch, type RowScope } from "./rows.js";

// Changes of events that repeat or have guests (#143). `EventWriting` never sends one of those by itself. Each of these was made by a person
// who has said what it is for, or by an agent after a yes to exactly that, and goes to the calendar once.

export const EVENT_CHANGE_TABLES = `
-- What there is to know of an event before somebody changes it: how many guests its file names, and whether Solum could write it at all.
CREATE TABLE IF NOT EXISTS calendar_event_facts (
  calendar_id TEXT NOT NULL REFERENCES calendars(id) ON DELETE CASCADE,
  uid TEXT NOT NULL,
  guests INTEGER NOT NULL,
  open INTEGER NOT NULL,
  PRIMARY KEY (calendar_id, uid)
) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS calendar_changes (
  id TEXT PRIMARY KEY,
  calendar_id TEXT NOT NULL REFERENCES calendars(id) ON DELETE CASCADE,
  uid TEXT NOT NULL,
  day TEXT NOT NULL,
  record_id TEXT NOT NULL,
  title TEXT NOT NULL,
  at TEXT NOT NULL,
  -- What was done, to which of the row, and what the calendar had there as far as Solum knew: see Wanted.
  wanted TEXT NOT NULL,
  -- Stands for the guests that the user has seen before saying yes. Null when none were shown.
  guests TEXT,
  -- waiting -> sending -> done -> undoing -> (gone). failed: it did not get there, and problem says why.
  state TEXT NOT NULL,
  problem TEXT,
  -- What it has changed here, to take that back.
  touched TEXT NOT NULL,
  -- The file before and after, and which record was which of the row. It is there for a day, so that the change can be taken back at the server.
  sent TEXT
);
CREATE INDEX IF NOT EXISTS idx_calendar_changes_row ON calendar_changes(calendar_id, uid);
`;

/** So long a change can be taken back at the server, and its file is kept for that. */
const KEEP = 86_400_000;
/** So long the list has one that did not get there. */
const LISTED = 7 * KEEP;
/** A yes to a message to guests is for now, and not for whenever the server can be reached again. */
export const GUESTS_MS = 2 * 60_000;
const DAY = 86_400_000;

/** Why a change did not get to the calendar. `changed`: it is another one there by now. `guests`: others may get a message than the user has seen. `late`: the yes to that was too long ago. */
export type ChangeProblem = "gone" | "cannot" | "refused" | "changed" | "guests" | "late";
export interface CalendarChangeInfo {
  id: string; title: string; at: string; op: "edit" | "delete"; scope: RowScope; repeats: boolean;
  /** `waiting` is on its way. `done` is in the calendar. */
  state: "waiting" | "done" | "undoing" | "failed"; problem?: ChangeProblem;
  /** It can be taken back, and whether guests may get a message about that too. */
  undo: boolean; guests: boolean;
}
/** What the app has to know before an event of a calendar is changed. */
export interface CalendarEventFacts {
  calendar: string;
  /** Changes go there, when they are one that Solum can write. */
  writes: boolean; open: boolean;
  /** Google rings only before an event begins, and never after that. */
  google?: true;
  repeats: boolean; guests: number;
  /** The last change of it, as long as there is something to say about it. */
  change?: CalendarChangeInfo;
}
export interface WantedChange {
  op: "edit" | "delete"; scope: RowScope;
  /** For the record itself. What the calendar has no place for, such as a tag, stays with this one. */
  patch?: UpdateRecordInput;
  /** As the person has seen what is changed. */
  seen?: UpdateRecordInput;
  /** Stands for the guests that were shown before the yes, see `guestsNow`. */
  guests?: string;
}
interface Wanted { op: "edit" | "delete"; scope: RowScope; patch: RowPatch; /** Digests of what the calendar had. */ seen: Partial<Record<Field, string>>; etag: string | null }
interface Sent {
  href: string; before: string; after?: string; etag?: string;
  made?: { uid: string; href: string; text: string; etag?: string };
  /** Which record was which one of the row, and what each is from now on. */
  links: { record: string; uid: string; day: string; href: string }[]; next: { uid: string; day: string }[];
}
type Touched = { record: string; receipt?: string }[];
type Row = Record<string, string | number | null>;
type Place = CalendarPlace & { href: string };

const FIELDS_OF: Record<keyof EventFields, readonly Field[]> = { title: ["title"], notes: ["body"], when: ["startAt", "endAt"], location: ["location"], alarms: ["alarms"] };
const guestDigest = (guests: readonly Guest[]) => createHash("sha256").update(JSON.stringify(guests.map(({ address, organizer }) => [address.toLowerCase(), !!organizer]))).digest("base64url").slice(0, 24);
const formOf = (record: OneDbRecord, calendar: string) => eventFields({ ...record, location: record.properties.location, alarms: record.properties.alarms }, calendar);
/** The location or the alarms as One DB has them, among the properties. */
const placed = (properties: Record<string, unknown>, name: "location" | "alarms", value: unknown) => { const { [name]: _, ...others } = properties; return { ...others, ...(typeof value === "string" && value && { [name]: value }) }; };

/**
 * Where an event is, for a change that an agent asks for. It needs only the database, because an agent can ask through a program of its own. Undefined for one that is in no
 * calendar. `asks`: a change goes to the calendar only when somebody says for how much of the row. `guests` is -1 when nobody has looked yet.
 */
export function eventPlace({ sqlite }: OneDb, record: string): { calendar: string; writes: boolean; repeats: boolean; asks: boolean; guests: number } | undefined {
  if (!sqlite.prepare("SELECT 1 FROM sqlite_schema WHERE name = 'calendar_event_facts'").get()) return undefined;
  const rows = sqlite.prepare(`SELECT c.name, e.day, x.again_at, COALESCE(f.guests, 0) AS guests, COALESCE(f.open, 0) AS open, a.enabled AND c.chosen AND COALESCE(w.writes AND NOT w.readonly, 0) AS writes FROM calendar_events e JOIN calendars c ON c.id = e.calendar_id
    JOIN calendar_accounts a ON a.id = c.account_id LEFT JOIN calendar_event_facts f ON f.calendar_id = e.calendar_id AND f.uid = e.uid LEFT JOIN calendar_writes w ON w.calendar_id = c.id LEFT JOIN calendar_files x ON x.calendar_id = e.calendar_id AND x.href = e.href WHERE e.record_id = ? AND e.gone = 0`).all(record) as Row[];
  const [row] = rows;
  if (!row) return undefined;
  const writes = rows.some((one) => !!one.writes), repeats = row.day !== "";
  return { calendar: row.name as string, writes, repeats, asks: rows.length === 1 && writes && repeats && !!row.open, guests: rows.some(({ again_at: again }) => again === UNSEEN) ? -1 : Math.max(...rows.map(({ guests }) => Number(guests))) };
}
/** When a file is to be read again that was read before Solum looked at guests and alarms. */
const UNSEEN = new Date(0).toISOString();
/** The same for one that has changed while a change of Solum was on its way there. */
const HELD = new Date(1).toISOString();
const BUSY = "SELECT 1 FROM calendar_changes WHERE calendar_id = ?1 AND state IN ('sending', 'undoing') AND (json_extract(sent, '$.made.href') = ?2 OR json_extract(sent, '$.href') = ?2)";

export class EventChanges {
  private readonly receipts: ChangeReceipts;
  /** `allowed` says whether the exclusion rules let in all of an event, `on` whether the user lets Solum write there, and `take` brings a file into One DB. */
  constructor(private readonly db: OneDb, private readonly trash: RecordTrash, private readonly io: {
    on: (calendar: string) => boolean; allowed: (event: IcsEvent, calendar: CalendarPlace) => boolean;
    fieldsAt: (events: readonly IcsEvent[], day: string, calendar: CalendarPlace) => { fields: Fields; event: IcsEvent } | undefined;
    take: (calendar: CalendarPlace, change: Change) => void;
  }, private readonly options: { now: () => Date; zone: () => string }) {
    const { sqlite } = db, first = !sqlite.prepare("SELECT 1 FROM sqlite_schema WHERE name = 'calendar_event_facts'").get();
    sqlite.exec(EVENT_CHANGE_TABLES);
    // Guests and alarms of what was read before were not looked at then. All of it is read once more.
    if (first) {
      sqlite.prepare("UPDATE calendar_files SET again_at = ?").run(UNSEEN);
      sqlite.exec("UPDATE calendar_task_lists SET mark = NULL");
    }
    this.receipts = new ChangeReceipts(db);
  }

  private now() { return this.options.now().getTime(); }

  // What is known of an event, noted while it is read. The caller holds the transaction.

  note(calendar: string, uid: string, guests: number, open: boolean, repeats: boolean): void {
    if (!guests && !repeats) this.db.sqlite.prepare("DELETE FROM calendar_event_facts WHERE calendar_id = ? AND uid = ?").run(calendar, uid);
    else this.db.sqlite.prepare("INSERT INTO calendar_event_facts VALUES (?, ?, ?, ?) ON CONFLICT DO UPDATE SET guests = excluded.guests, open = excluded.open").run(calendar, uid, guests, Number(open));
  }
  /**
   * Whether a file is in the middle of a change that was cut off, or is the second half of a row that is being split. Until that is settled, nothing of it comes in, or the
   * times of the row would be there twice. It is read as soon as that is over.
   */
  holds(calendar: string, href: string): boolean {
    const { sqlite } = this.db, busy = this.io.on(calendar) && !!sqlite.prepare(BUSY).get(calendar, href);
    if (busy) sqlite.prepare("UPDATE calendar_files SET again_at = ? WHERE calendar_id = ? AND href = ?").run(HELD, calendar, href);
    return busy;
  }

  /** The one place where the event is, when there is only one. */
  private linkOf(record: string): Row | undefined {
    const links = this.db.sqlite.prepare(`SELECT e.*, c.name, c.account_id, c.chosen, a.enabled, a.kind, COALESCE(f.guests, 0) AS guests, COALESCE(f.open, 0) AS open FROM calendar_events e JOIN calendars c ON c.id = e.calendar_id JOIN calendar_accounts a ON a.id = c.account_id
      LEFT JOIN calendar_event_facts f ON f.calendar_id = e.calendar_id AND f.uid = e.uid WHERE e.record_id = ? AND e.gone = 0`).all(record) as Row[];
    return links.length === 1 ? links[0] : undefined;
  }
  accountOf(record: string): string | undefined { return this.linkOf(record)?.account_id as string | undefined; }

  facts(record: string): CalendarEventFacts | null {
    this.clean();
    const link = this.linkOf(record);
    if (!link) return null;
    const last = this.db.sqlite.prepare("SELECT * FROM calendar_changes WHERE calendar_id = ? AND uid = ? ORDER BY at DESC, rowid DESC LIMIT 1").get(link.calendar_id!, link.uid!) as Row | undefined;
    return { calendar: link.name as string, writes: !!link.enabled && !!link.chosen && this.io.on(link.calendar_id as string), open: !!link.open, repeats: link.day !== "", guests: link.guests as number, ...(link.kind === "google" && { google: true as const }), ...(last && { change: this.infoOf(last) }) };
  }

  private infoOf(row: Row): CalendarChangeInfo {
    const { op, scope } = JSON.parse(row.wanted as string) as Wanted, state = row.state === "sending" ? "waiting" : row.state as CalendarChangeInfo["state"];
    return { id: row.id as string, title: row.title as string, at: row.at as string, op, scope, repeats: row.day !== "", state, ...(row.problem && { problem: row.problem as ChangeProblem }), undo: row.state === "waiting" || ((row.state === "done" || row.state === "sending") && row.sent !== null) || (row.state === "failed" && op === "edit"), guests: row.guests !== null && (row.state === "done" || row.state === "sending") };
  }
  info(id: string): CalendarChangeInfo | undefined { const row = this.db.sqlite.prepare("SELECT * FROM calendar_changes WHERE id = ?").get(id) as Row | undefined; return row && this.infoOf(row); }
  /** What has not got there, and what can still be taken back. Newest first. */
  list(calendar: string): CalendarChangeInfo[] {
    this.clean();
    return (this.db.sqlite.prepare("SELECT * FROM calendar_changes WHERE calendar_id = ? ORDER BY at DESC, rowid DESC").all(calendar) as Row[]).map((row) => this.infoOf(row));
  }
  /** The change that a receipt in the history of a record belongs to. */
  ofReceipt(record: string, receipt: string): string | undefined {
    return this.db.sqlite.prepare("SELECT c.id FROM calendar_changes c, json_each(c.touched) t WHERE json_extract(t.value, '$.record') = ? AND json_extract(t.value, '$.receipt') = ?").get(record, receipt)?.id as string | undefined;
  }

  private clean(): void {
    const now = this.now(), { sqlite } = this.db;
    sqlite.prepare("DELETE FROM calendar_changes WHERE (state = 'done' AND at < ?) OR (state = 'failed' AND at < ?)").run(new Date(now - KEEP).toISOString(), new Date(now - LISTED).toISOString());
    // What the user has deleted for good is not to stay here either.
    sqlite.exec(`DELETE FROM calendar_changes WHERE state IN ('done', 'failed') AND NOT EXISTS (SELECT 1 FROM records WHERE id = calendar_changes.record_id) AND NOT EXISTS (SELECT 1 FROM trash WHERE json_extract(record, '$.id') = calendar_changes.record_id)`);
  }

  /** Who may get a message about a change of this event, as the server has it at this moment. */
  async guestsNow(server: CalendarServer, calendar: Place, record: string, signal: AbortSignal): Promise<{ guests: Guest[]; digest: string }> {
    const link = this.linkOf(record), file = link && (await server.files(calendar.href, [link.href as string], signal)).get(link.href as string);
    const open = file ? this.open(file.text) : undefined;
    if (!open) throw told(Error, "Stale choice: this event is not in the calendar any more, or Solum cannot read all of it. Read the calendar again.");
    return { guests: open.guests, digest: guestDigest(open.guests) };
  }
  /** Of a change that is to be taken back: also those that only the text of then names. */
  async guestsOf(server: CalendarServer, calendar: Place, change: string, signal: AbortSignal): Promise<{ guests: Guest[]; digest: string }> {
    const sent = this.sentOf(change), file = sent && (await server.files(calendar.href, [sent.href], signal)).get(sent.href), all = new Map<string, Guest>();
    for (const text of [sent?.before, file?.text]) for (const guest of (text && this.open(text)?.guests) || []) all.set(guest.address.toLowerCase(), guest);
    const guests = [...all.values()];
    return { guests, digest: guestDigest(guests) };
  }
  private open(text: string): OpenFile | undefined { try { return openFile(parseIcs(text), text); } catch { return undefined; } }
  private sentOf(change: string): Sent | undefined { const text = this.db.sqlite.prepare("SELECT sent FROM calendar_changes WHERE id = ?").get(change)?.sent; return text ? JSON.parse(text as string) as Sent : undefined; }
  calendarOf(change: string): { calendar: string; account: string } | undefined {
    const row = this.db.sqlite.prepare("SELECT c.id, c.account_id FROM calendar_changes x JOIN calendars c ON c.id = x.calendar_id WHERE x.id = ?").get(change) as Row | undefined;
    return row && { calendar: row.id as string, account: row.account_id as string };
  }

  // What a person does.

  /** Changes it here at once, for all that it is meant for, and notes what is to go to the calendar. Gives the id of the change, or null when the record is not there. */
  change(recordId: string, { op, scope, patch: { type: _, ...patch } = {}, seen: was, guests }: WantedChange, actor: string, from: ChangeSource): { id?: string; receipt?: string } | null {
    const { sqlite } = this.db, seen = was && Object.fromEntries(Object.entries(was).filter(([, value]) => value !== undefined));
    return this.db.transaction(() => {
      const record = this.db.getRecord(recordId), link = this.linkOf(recordId);
      if (!record) return null;
      if (!link || record.type !== "event" || !link.enabled || !link.chosen || !this.io.on(link.calendar_id as string)) throw told(TypeError, "Solum cannot write to this calendar. Either it is not chosen, or the server only lets you read it.");
      if (!link.open) throw told(TypeError, "Solum does not understand this event in full, so it changes nothing about it in the calendar.");
      if (link.guests && !guests) throw told(TypeError, "This event has guests, and the server may send them a message. Look at who that is before you change it.");
      if (link.guests && isIncognito(this.db)) throw told(TypeError, "Solum is incognito, so nothing goes to the calendar now.");
      if (sqlite.prepare("SELECT 1 FROM calendar_changes WHERE calendar_id = ? AND uid = ? AND state IN ('waiting', 'sending', 'undoing')").get(link.calendar_id!, link.uid!)) throw told(Error, "Stale choice: an earlier change of this event is still on its way to the calendar. Wait until it is there, or take it back.");
      if (seen && Object.entries(seen).some(([name, value]) => JSON.stringify(record[name as keyof OneDbRecord] ?? null) !== JSON.stringify(value))) throw new StaleRecordError(record);
      const name = link.name as string, day = link.day as string, at = this.options.now().toISOString(), touched: Touched = [], wide = day === "" ? "all" as const : scope;
      const links = wide === "one" ? [link] : (sqlite.prepare("SELECT * FROM calendar_events WHERE calendar_id = ? AND uid = ? AND gone = 0 AND day >= ? ORDER BY day").all(link.calendar_id!, link.uid!, wide === "following" ? day : "") as Row[]);
      let rowPatch: RowPatch = {}, receipt: string | undefined;
      if (op === "delete") for (const one of links) { if (this.trash.put(one.record_id as string, actor)) touched.push({ record: one.record_id as string }); }
      else {
        const before = formOf(record, name);
        const edit = (id: string, change: UpdateRecordInput) => { const made = this.receipts.edit(id, change, actor, from); if (made) touched.push({ record: id, receipt: made }); return made; };
        receipt = edit(recordId, patch);
        const now = this.db.getRecord(recordId)!, after = formOf(now, name);
        if (!before || !after) throw told(TypeError, "An event in a calendar needs a date, and an end that is not before it.");
        const names = eventChanges(before, after);
        rowPatch = Object.fromEntries(names.map((one) => [one, after[one] ?? ""]));
        // Only something that the calendar has no place for.
        if (!names.length) return { ...(receipt && { receipt }) };
        for (const one of links) if (one.record_id !== recordId) { const change = this.alike(record, now, this.db.getRecord(one.record_id as string), one.day as string, day, names); if (change) edit(one.record_id as string, change); }
      }
      const id = randomUUID(), etag = sqlite.prepare("SELECT etag FROM calendar_files WHERE calendar_id = ? AND href = ?").get(link.calendar_id!, link.href!)?.etag as string | null ?? null;
      const wanted: Wanted = { op, scope: wide, patch: rowPatch, seen: JSON.parse(link.seen as string) as Wanted["seen"], etag };
      sqlite.prepare("DELETE FROM calendar_changes WHERE calendar_id = ? AND uid = ? AND state = 'failed'").run(link.calendar_id!, link.uid!);
      sqlite.prepare("INSERT INTO calendar_changes (id, calendar_id, uid, day, record_id, title, at, wanted, guests, state, touched) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'waiting', ?)")
        .run(id, link.calendar_id!, link.uid!, day, recordId, record.title, at, JSON.stringify(wanted), link.guests ? guests! : null, JSON.stringify(touched));
      return { id, ...(receipt && { receipt }) };
    });
  }

  /** The same for another one of the row, as far as that had the same. What is right in the end comes with the file: this is only so that nobody has to wait for the server. */
  private alike(was: OneDbRecord, now: OneDbRecord, other: OneDbRecord | null, day: string, ownDay: string, names: readonly (keyof EventFields)[]): UpdateRecordInput | undefined {
    if (!other?.startAt || !was.startAt || !now.startAt) return undefined;
    const patch: UpdateRecordInput = {};
    if (names.includes("title") && other.title === was.title) patch.title = now.title;
    if (names.includes("notes") && other.body === was.body) patch.body = now.body;
    for (const name of ["location", "alarms"] as const) if (names.includes(name) && (other.properties[name] ?? null) === (was.properties[name] ?? null)) patch.properties = placed(patch.properties ?? other.properties, name, now.properties[name]);
    if (names.includes("when") && was.startAt.includes("T") === now.startAt.includes("T")) {
      const timed = was.startAt.includes("T"), zone = !timed ? "UTC" : typeof was.properties.timeZone === "string" ? was.properties.timeZone : this.options.zone(), wall = (value: string) => wallAt(Date.parse(value), zone), length = ({ startAt, endAt }: OneDbRecord) => (endAt ? Date.parse(endAt) - Date.parse(startAt!) : 0);
      const [from, mine] = [wall(was.startAt), wall(other.startAt)];
      if (dayOf(from) === ownDay && dayOf(mine) === day && from % DAY === mine % DAY && length(other) === length(was)) {
        const start = mine + wall(now.startAt) - from, at = timed ? momentOf(start, zone) : start, text = (value: number) => (timed ? new Date(value).toISOString() : dayOf(value));
        Object.assign(patch, { startAt: text(at), endAt: now.endAt ? text(at + length(now)) : null });
      }
    }
    return Object.keys(patch).length ? patch : undefined;
  }

  /** Takes back what it has changed here, as far as nobody has changed that since. The caller holds the transaction. */
  private back(touched: Touched, actor: string): void {
    const kept = this.db.sqlite.prepare("SELECT id FROM trash WHERE json_extract(record, '$.id') = ? ORDER BY id DESC LIMIT 1");
    for (const { record, receipt } of [...touched].reverse()) {
      if (receipt) this.receipts.undo(record, receipt, actor);
      else if (!this.db.getRecord(record)) { const item = kept.get(record)?.id as number | undefined; if (item !== undefined) this.trash.restore(item, actor); }
    }
  }

  /** Takes a change back: here at once, and at the server with the next pass. False when that cannot be done any more. */
  undo(id: string, actor: string, guests?: string): boolean {
    return this.db.transaction(() => {
      const row = this.db.sqlite.prepare("SELECT * FROM calendar_changes WHERE id = ?").get(id) as Row | undefined, info = row && this.infoOf(row);
      if (!row || !info?.undo) return false;
      const { op } = JSON.parse(row.wanted as string) as Wanted, touched = JSON.parse(row.touched as string) as Touched;
      // One that is being sent can be there already, in part or in whole, so it is taken back there too.
      if (row.state !== "done" && !(row.state === "sending" && row.sent !== null)) {
        this.back(touched, actor);
        this.db.sqlite.prepare("DELETE FROM calendar_changes WHERE id = ?").run(id);
        return true;
      }
      if (!this.io.on(row.calendar_id as string)) throw told(TypeError, "Solum cannot write to this calendar. Either it is not chosen, or the server only lets you read it.");
      if (row.guests !== null && !guests) throw told(TypeError, "This event has guests, and the server may send them a message. Look at who that is before you change it.");
      if (row.guests !== null && isIncognito(this.db)) throw told(TypeError, "Solum is incognito, so nothing goes to the calendar now.");
      if (this.db.sqlite.prepare("SELECT 1 FROM calendar_changes WHERE calendar_id = ? AND uid IN (?, ?) AND id <> ? AND (state IN ('waiting', 'sending', 'undoing') OR (state = 'done' AND at > ?))").get(row.calendar_id!, row.uid!, this.sentOf(id)?.made?.uid ?? row.uid!, id, row.at!)) throw told(Error, "Stale choice: this event was changed once more since then. Take that back first.");
      // Deleted ones come back at once. What an edit has changed comes back with the file, unless the file never had it.
      if (op === "delete" || row.state === "sending") this.back(touched, actor);
      this.db.sqlite.prepare("UPDATE calendar_changes SET state = 'undoing', problem = NULL, guests = ?, at = ? WHERE id = ?").run(row.guests === null ? null : guests!, this.options.now().toISOString(), id);
      return true;
    });
  }

  /** Nothing more goes to a calendar that Solum does not write to any more. What was changed here stays. */
  end(calendar: string): void { this.db.sqlite.prepare("DELETE FROM calendar_changes WHERE calendar_id = ? AND state = 'waiting'").run(calendar); }

  // At the server.

  /** Carries out what waits for a calendar that was just read. True when something has to be read once more first. */
  async push(server: CalendarServer, calendar: Place, check: () => void, signal: AbortSignal): Promise<boolean> {
    const { sqlite } = this.db;
    this.clean();
    const step = <T>(work: () => T): T | undefined => this.db.transaction(() => {
      check();
      if (isIncognito(this.db) || !this.io.on(calendar.id) || sqlite.prepare("SELECT missing FROM calendar_writes WHERE calendar_id = ?").get(calendar.id)?.missing || !sqlite.prepare("SELECT 1 FROM calendars WHERE id = ? AND chosen").get(calendar.id)) return undefined;
      return work();
    });
    const ids = step(() => (sqlite.prepare("SELECT id FROM calendar_changes WHERE calendar_id = ? AND state IN ('waiting', 'sending', 'undoing') ORDER BY at, rowid").all(calendar.id) as Row[]).map(({ id }) => id as string));
    let again = false;
    for (const id of ids ?? []) again = (await this.carryOut(server, calendar, id, step, signal)) || again;
    const held = (sqlite.prepare("SELECT href FROM calendar_files WHERE calendar_id = ? AND again_at = ?").all(calendar.id, HELD) as Row[]).some(({ href }) => !sqlite.prepare(BUSY).get(calendar.id, href!));
    return again || held;
  }

  private fail(id: string, problem: ChangeProblem): void {
    const row = this.db.sqlite.prepare("SELECT * FROM calendar_changes WHERE id = ?").get(id) as Row, { op } = JSON.parse(row.wanted as string) as Wanted;
    // It is there still, so it is here again.
    if (op === "delete") this.back(JSON.parse(row.touched as string) as Touched, "calendar");
    this.db.sqlite.prepare("UPDATE calendar_changes SET state = 'failed', problem = ?, sent = NULL WHERE id = ?").run(problem, id);
  }

  private async carryOut(server: CalendarServer, calendar: Place, id: string, step: <T>(work: () => T) => T | undefined, signal: AbortSignal): Promise<boolean> {
    const { sqlite } = this.db, now = this.now(), row = sqlite.prepare("SELECT * FROM calendar_changes WHERE id = ?").get(id) as Row | undefined;
    if (!row) return false;
    if (row.state === "undoing") return this.carryBack(server, calendar, row, step, signal);
    const link = sqlite.prepare("SELECT href FROM calendar_events WHERE calendar_id = ? AND uid = ? LIMIT 1").get(calendar.id, row.uid!) as Row | undefined, sent = this.sentOf(id), href = sent?.href ?? link?.href as string | undefined;
    if (!href) { step(() => this.fail(id, "gone")); return false; }
    const files = await server.files(calendar.href, [href, ...(sent?.made ? [sent.made.href] : [])], signal), file = files.get(href);
    // The server says nothing of it now. The next pass asks again.
    if (file === undefined) return false;
    const wanted = JSON.parse(row.wanted as string) as Wanted;
    if (row.state === "sending" && sent) {
      // It was cut off. When the file is what it was to become, it had arrived.
      if (sent.after === undefined ? file === null : !!file && sameFile(file.text, sent.after)) { this.finish(calendar, id, { ...sent, etag: file?.etag, ...(sent.made && { made: { ...sent.made, etag: files.get(sent.made.href)?.etag } }) }); return false; }
      // At a server where it takes several requests, it was begun. Nobody else has changed it since, so the rest follows, also when that is late: half of a change is what nobody has said yes to.
      if (file?.etag && sent.after !== undefined && server.halfway?.(file.text, sent.before, sent.after)) {
        const guests = this.open(file.text)?.guests ?? [];
        // Somebody was invited in the middle of it, whom the user has not seen.
        if (guests.length && guestDigest(guests) !== row.guests) { step(() => this.fail(id, "guests")); return false; }
        if (!step(() => true)) return false;
        return this.reach(server, calendar, id, sent, file.etag, files.get(sent.made?.href ?? "")?.etag, signal);
      }
      const half = sent.made && files.get(sent.made.href);
      if (half) await this.erase(server, calendar, sent.made!.href, half.etag, signal);
      if (!step(() => { sqlite.prepare("UPDATE calendar_changes SET state = 'waiting', sent = NULL WHERE id = ?").run(id); return true; })) return false;
    }
    if (row.guests !== null && now - Date.parse(row.at as string) > GUESTS_MS) { step(() => this.fail(id, "late")); return false; }
    if (file === null) {
      // Somebody else has deleted it.
      step(() => { if (wanted.op === "delete") sqlite.prepare("UPDATE calendar_changes SET state = 'done' WHERE id = ?").run(id); else this.fail(id, "gone"); });
      return true;
    }
    const known = sqlite.prepare("SELECT etag FROM calendar_files WHERE calendar_id = ? AND href = ?").get(calendar.id, href)?.etag as string | null | undefined;
    // Not what was read a moment ago. It is read first, and then this goes on.
    if (!file.etag || (known !== null && known !== file.etag)) return true;
    const ready = step((): Sent | "over" => {
      const open = this.open(file.text), over = (problem: ChangeProblem) => { this.fail(id, problem); return "over" as const; };
      if (!open || !open.events.every((event) => this.io.allowed(event, calendar))) return over("cannot");
      if (open.guests.length && guestDigest(open.guests) !== row.guests) return over("guests");
      // Deleting was said of what was there then.
      if (wanted.op === "delete" && wanted.etag !== null && wanted.etag !== file.etag) return over("changed");
      const current = this.io.fieldsAt(open.events, row.day as string, calendar), patch: RowPatch = { ...wanted.patch };
      if (!current) return over("gone");
      for (const name of EVENT_FIELDS) {
        const changed = FIELDS_OF[name].some((field) => digest(current.fields[field]) !== wanted.seen[field]), at = changedAt(current.event);
        // Both sides have changed it. The newer one counts, and without a time that is the calendar.
        if (patch[name] !== undefined && changed && !(at !== undefined && at < Date.parse(row.at as string))) delete patch[name];
      }
      const newUid = randomUUID(), result = changeFile(open, { op: wanted.op, scope: wanted.scope, day: row.day as string, patch }, now, this.options.zone(), newUid);
      if (result === "same") { sqlite.prepare("UPDATE calendar_changes SET state = 'done' WHERE id = ?").run(id); this.settle(calendar, id, wanted, file.text, file.etag!, href); return "over"; }
      if (typeof result === "string") return over(result);
      const links = (sqlite.prepare("SELECT record_id, uid, day, href FROM calendar_events WHERE calendar_id = ? AND uid = ?").all(calendar.id, row.uid!) as Row[]).map((one) => ({ record: one.record_id as string, uid: one.uid as string, day: one.day as string, href: one.href as string }));
      const next: Sent = { href, before: file.text, ...(result.text !== undefined && { after: result.text }), ...(result.made && { made: { ...result.made, href: pathFor(calendar.href, newUid) } }), links, next: links.map(({ day }) => result.moved(day)) };
      sqlite.prepare("UPDATE calendar_changes SET state = 'sending', sent = ? WHERE id = ?").run(JSON.stringify(next), id);
      return next;
    });
    if (!ready || ready === "over") return false;
    let halfEtag: string | undefined;
    if (ready.made) try {
      // First what is new, so that nothing is missing in between. When the rest does not follow, it goes again.
      halfEtag = await server.write(calendar.href, ready.made.href, ready.made.text, null, signal, href);
    } catch (error) {
      return this.refused(server, calendar, id, ready, server.halfway && {}, error as CalendarError, signal);
    }
    return this.reach(server, calendar, id, ready, file.etag, halfEtag, signal, !!ready.made);
  }

  /** Brings the file itself to what it is to become. */
  private async reach(server: CalendarServer, calendar: Place, id: string, ready: Sent, version: string, halfEtag: string | undefined, signal: AbortSignal, half = false): Promise<boolean> {
    try {
      const etag = ready.after === undefined ? (await server.erase(calendar.href, ready.href, version, signal), undefined) : await server.write(calendar.href, ready.href, ready.after, version, signal);
      this.finish(calendar, id, { ...ready, etag, ...(ready.made && { made: { ...ready.made, etag: halfEtag } }) });
      return false;
    } catch (error) {
      return this.refused(server, calendar, id, ready, half ? { ...(halfEtag && { etag: halfEtag }) } : undefined, error as CalendarError, signal);
    }
  }
  private async refused(server: CalendarServer, calendar: Place, id: string, ready: Sent, half: { etag?: string } | undefined, error: CalendarError, signal: AbortSignal): Promise<boolean> {
    const { sqlite } = this.db, { status = 0 } = error;
    if (ready.after === undefined && (status === 404 || status === 410)) { this.finish(calendar, id, ready); return false; }
    if (status !== 412 && !notTaken(status)) throw error;
    // It can have been begun there. The next pass looks how far it got.
    if (status === 412 && server.halfway) return true;
    if (half) await this.erase(server, calendar, ready.made!.href, half.etag, signal);
    this.db.transaction(() => { if (status === 412) sqlite.prepare("UPDATE calendar_changes SET state = 'waiting', sent = NULL WHERE id = ?").run(id); else this.fail(id, error.cannot ? "cannot" : "refused"); });
    return status === 412;
  }

  private async erase(server: CalendarServer, calendar: Place, href: string, etag: string | undefined, signal: AbortSignal): Promise<void> {
    const now = etag ?? (await server.files(calendar.href, [href], signal)).get(href)?.etag;
    if (now) await server.erase(calendar.href, href, now, signal).catch((error: CalendarError) => { if (![404, 410].includes(error.status ?? 0)) throw error; });
  }

  /** It has happened, so it is noted whatever the user has switched off meanwhile. */
  private finish(calendar: Place, id: string, sent: Sent): void {
    this.db.transaction(() => {
      const row = this.db.sqlite.prepare("SELECT * FROM calendar_changes WHERE id = ?").get(id) as Row | undefined;
      if (!row) return;
      // The user can have taken it back while it was on its way. Then the next pass does that.
      this.db.sqlite.prepare("UPDATE calendar_changes SET state = CASE state WHEN 'undoing' THEN state ELSE 'done' END, sent = ? WHERE id = ?").run(JSON.stringify(sent), id);
      this.relink(calendar.id, sent.links.map(({ record, href }, index) => ({ record, ...sent.next[index]!, href: sent.made && sent.next[index]!.uid === sent.made.uid ? sent.made.href : href })));
      this.settle(calendar, id, JSON.parse(row.wanted as string) as Wanted, sent.after, sent.etag ?? null, sent.href, sent.made);
    });
  }
  /** Brings what is there now into the records. What the change had put into them before is taken from there, so both are the same. */
  private settle(calendar: Place, id: string, { patch }: Wanted, text: string | undefined, etag: string | null, href: string, made?: Sent["made"]): void {
    const { sqlite } = this.db, touched = JSON.parse(sqlite.prepare("SELECT touched FROM calendar_changes WHERE id = ?").get(id)!.touched as string) as Touched, fields = EVENT_FIELDS.filter((name) => patch[name] !== undefined).flatMap((name) => FIELDS_OF[name]);
    for (const { record, receipt } of touched) if (receipt) for (const field of fields) sqlite.prepare("UPDATE calendar_events SET seen = json_remove(seen, ?) WHERE calendar_id = ? AND record_id = ?").run(`$.${field}`, calendar.id, record);
    this.io.take(calendar, text === undefined ? { href, gone: true } : { href, etag, text });
    if (made) this.io.take(calendar, { href: made.href, etag: made.etag ?? null, text: made.text });
  }
  private relink(calendar: string, links: Sent["links"]): void {
    const { sqlite } = this.db, rows = links.map(({ record }) => sqlite.prepare("SELECT * FROM calendar_events WHERE calendar_id = ? AND record_id = ?").get(calendar, record) as Row | undefined);
    for (const row of rows) if (row) sqlite.prepare("DELETE FROM calendar_events WHERE calendar_id = ? AND uid = ? AND day = ?").run(calendar, row.uid!, row.day!);
    for (const [index, { uid, day, href }] of links.entries()) {
      const row = rows[index];
      if (row) sqlite.prepare("INSERT OR REPLACE INTO calendar_events (calendar_id, uid, day, href, record_id, starts, seen, gone) VALUES (?, ?, ?, ?, ?, ?, ?, ?)").run(calendar, uid, day, href, row.record_id!, row.starts!, row.seen!, row.gone!);
    }
  }

  /** Puts the file back as it was before the change, only while it is what the change has made of it. */
  private async carryBack(server: CalendarServer, calendar: Place, row: Row, step: <T>(work: () => T) => T | undefined, signal: AbortSignal): Promise<boolean> {
    const { sqlite } = this.db, id = row.id as string, sent = this.sentOf(id), now = this.now();
    const over = (problem: ChangeProblem) => { this.db.transaction(() => sqlite.prepare("UPDATE calendar_changes SET state = 'done', problem = ?, sent = NULL WHERE id = ?").run(problem, id)); return false; };
    if (!sent) return over("changed");
    const files = await server.files(calendar.href, [sent.href, ...(sent.made ? [sent.made.href] : [])], signal), file = files.get(sent.href), half = sent.made && files.get(sent.made.href);
    if (file === undefined || (sent.made && half === undefined)) return false;
    const back = !!file && sameFile(file.text, sent.before), still = sent.after === undefined ? file === null : !!file && (file.etag === sent.etag || sameFile(file.text, sent.after));
    const begun = !back && !still && !!file && !!server.halfway && (server.halfway(file.text, sent.after, sent.before) || (sent.after !== undefined && server.halfway(file.text, sent.before, sent.after)));
    if (!back && ((!still && !begun) || (sent.made && (!half || !(half.etag === sent.made.etag || sameFile(half.text, sent.made.text)))))) return over("changed");
    if (!back && !begun && row.guests !== null && now - Date.parse(row.at as string) > GUESTS_MS) { this.db.transaction(() => sqlite.prepare("UPDATE calendar_changes SET state = 'done', problem = 'late' WHERE id = ?").run(id)); return false; }
    const guests = new Map([sent.before, file?.text].flatMap((text) => (text && this.open(text)?.guests) || []).map((guest) => [guest.address.toLowerCase(), guest]));
    if (guests.size && guestDigest([...guests.values()]) !== row.guests) return over("guests");
    if (!step(() => true)) return false;
    const text = back ? file!.text : asNewer(sent.before, file?.text, now);
    let etag = file?.etag;
    try {
      if (!back) etag = await server.write(calendar.href, sent.href, text, file?.etag ?? null, signal);
      if (half) await this.erase(server, calendar, sent.made!.href, half.etag, signal);
    } catch (error) {
      const { status = 0 } = error as CalendarError;
      if (status === 412) return true;
      if (notTaken(status)) return over((error as CalendarError).cannot ? "cannot" : "refused");
      throw error;
    }
    this.db.transaction(() => {
      this.relink(calendar.id, sent.links);
      if (sent.made) this.io.take(calendar, { href: sent.made.href, gone: true });
      this.io.take(calendar, { href: sent.href, etag: etag ?? null, text });
      for (const { record, receipt } of JSON.parse(row.touched as string) as Touched) if (receipt) this.receipts.undone(record, receipt);
      sqlite.prepare("DELETE FROM calendar_changes WHERE id = ?").run(id);
    });
    return false;
  }
}
