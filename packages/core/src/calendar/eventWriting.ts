import type { OneDb, UpdateRecordInput } from "../db/oneDb.js";
import { isIncognito } from "../incognito/session.js";
import { told } from "../texts.js";
import type { OneDbRecord } from "../types.js";
import { AT_ONCE } from "./caldav.js";
import { changedAt, eventChanges, eventFields, eventText, type EventFields } from "./events.js";
import type { IcsEvent } from "./ics.js";
import { nextMoment, notTaken, pathFor, tooMany } from "./icsText.js";
import { digest, type CalendarError, type CalendarServer } from "./provider.js";

export const EVENT_WRITING_TABLES = `
-- What the user lets Solum do in a calendar beyond reading it. One without a line here is only read.
CREATE TABLE IF NOT EXISTS calendar_writes (
  calendar_id TEXT PRIMARY KEY REFERENCES calendars(id) ON DELETE CASCADE,
  writes INTEGER NOT NULL DEFAULT 0,
  -- New events go there, from this time on.
  new_since TEXT,
  -- What the server says of this account.
  readonly INTEGER NOT NULL DEFAULT 0,
  -- So many events are missing at once that Solum waits for the user, and what the user has said to that.
  missing INTEGER NOT NULL DEFAULT 0,
  missing_go TEXT
) WITHOUT ROWID;
-- What there is to know about writing an event, beside its line in calendar_events. Only of calendars that may be written to, and only once Solum has looked at the event for that.
CREATE TABLE IF NOT EXISTS calendar_event_writes (
  calendar_id TEXT NOT NULL REFERENCES calendars(id) ON DELETE CASCADE,
  uid TEXT NOT NULL,
  -- When the record was changed last at the time both sides were the same. Null when it has something that the calendar does not have.
  record_at TEXT,
  -- It is on its way to the server for the first time, and nobody knows yet whether it got there.
  sent INTEGER NOT NULL DEFAULT 0,
  -- 1: it is only read, such as one that repeats or has guests. 2: the exclusion rules keep it or its notes out. 3: the last change could not be written, or the server has refused it.
  held INTEGER NOT NULL DEFAULT 0,
  -- What the user wants there for one that was deleted here: "delete" or "keep", and which item of the trash that was said of. Null is a question.
  wish TEXT,
  wish_item INTEGER,
  PRIMARY KEY (calendar_id, uid)
) WITHOUT ROWID;
`;

/** A file is read again after this long, whatever its ETag says. */
export const AGAIN = 7 * 86_400_000;

export type Field = "title" | "body" | "startAt" | "endAt" | "calendar" | "calendarEvent" | "location" | "link" | "timeZone" | "answer" | "alarms";
/** An event as One DB has it, field by field. */
export type Fields = Partial<Record<Field, string | null>>;
/** `user` is the name at the server. When it is a mail address, it says which guest the user is. */
export interface CalendarPlace { id: string; name: string; host: string; user?: string }
/** The one event of a file that Solum may write, or why it does not: see `held` above. */
export type Written = { event: IcsEvent; fields: Fields; starts: number } | { held: 1 | 2 };

export interface EventWritingInfo {
  /** Changes here go there. `readonly`: the server does not let this account change anything. */
  writes: boolean; readonly: boolean;
  /** New events go there. One calendar at most has that. */
  takesNew: boolean;
  /** Events that Solum only reads, and whose last change could not be written there. */
  onlyRead: number; refused: number;
  /** So many are missing at the server at once that nothing happens before the user has said what to do. */
  missing: number;
  /** Events that the user has deleted here and that are still there. */
  asks: { id: string; title: string }[];
}
export type EventWritingChange = { writes: boolean } | { takesNew: boolean } | { missing: "trash" | "keep" } | { event: string; there: "delete" | "keep" };

/** The user has answered. It counts for this time that the record was deleted, and not for one after it was taken out of the trash. */
const SAID = "(w.wish IS NOT NULL AND NOT EXISTS (SELECT 1 FROM trash t WHERE t.id > w.wish_item AND json_extract(t.record, '$.id') = e.record_id))";

type Row = Record<string, string | number | null>;
interface Errand { kind: "new" | "change" | "delete"; uid: string; record: string; at: string; href: string; etag: string | null }
type Step = <T>(work: (row: Row) => T) => T | undefined;

const PARTS: Record<keyof EventFields, readonly Field[]> = { title: ["title"], notes: ["body"], when: ["startAt", "endAt"], location: ["location"], alarms: ["alarms"] };
const rawOf = ({ title, body, startAt, endAt, properties }: OneDbRecord): Fields => ({ title, body, startAt: startAt ?? null, endAt: endAt ?? null, location: typeof properties.location === "string" ? properties.location : null, alarms: typeof properties.alarms === "string" ? properties.alarms : null });
/** The same after a write, when the calendar has it in the form in which both sides are compared. */
const formOf = ({ title, notes = "", when, location, alarms }: EventFields): Fields => { const [startAt, endAt] = when.split("/"); return { title, body: notes, startAt, endAt: endAt ?? null, location: location ?? null, alarms: alarms ?? null }; };
/** Whether the user has changed this since the calendar had it last. */
function touched(record: OneDbRecord, local: EventFields, seen: Fields, name: keyof EventFields): boolean {
  // One that was read before Solum looked at alarms: what the calendar has is news, and no change of the user.
  if (name === "alarms" && seen.alarms === undefined) return false;
  const raw = rawOf(record), form = formOf(local), other = (all: Fields) => PARTS[name].some((field) => digest(all[field]) !== seen[field]);
  return other(raw) && other(form);
}
const localOf = (record: OneDbRecord, calendar: string) => eventFields({ ...record, location: record.properties.location, alarms: record.properties.alarms }, calendar);
const remoteOf = (fields: Fields, calendar: string) => eventFields({ ...fields, title: fields.title! }, calendar);

/** What goes from One DB into the calendars of an account. `Calendars` reads them, and nothing here happens in one before the user has said so for that calendar. */
export class EventWriting {
  /** `read` says what is in a file. With `own` it is on its way out, so the exclusion rules, which are about what comes in, do not count. */
  constructor(private readonly db: OneDb, private readonly read: (text: string, etag: string | null | undefined, calendar: CalendarPlace, own?: boolean) => Written, private readonly options: { now: () => Date; zone: () => string; actor: string }) {
    db.sqlite.exec(EVENT_WRITING_TABLES);
  }

  private row(calendar: string) { return this.db.sqlite.prepare("SELECT * FROM calendar_writes WHERE calendar_id = ?").get(calendar) as Row | undefined; }
  private set(calendar: string, sql: string, ...values: (string | number | null)[]) {
    this.db.sqlite.prepare("INSERT OR IGNORE INTO calendar_writes (calendar_id) VALUES (?)").run(calendar);
    this.db.sqlite.prepare(`UPDATE calendar_writes SET ${sql} WHERE calendar_id = ?`).run(...values, calendar);
  }

  /** Whether changes here go to this calendar. */
  on(calendar: string): boolean { const row = this.row(calendar); return !!row?.writes && !row.readonly; }
  /** Whether it is asked first when much is missing at once. An answer that is still open is not lost when the user stops writing. */
  guards(calendar: string): boolean { const row = this.row(calendar); return !!row?.writes || !!row?.missing; }

  info(calendar: string): EventWritingInfo {
    const row = this.row(calendar), { read, refused } = this.db.sqlite.prepare(`SELECT COALESCE(SUM(held = 1), 0) AS read, COALESCE(SUM(held = 3), 0) AS refused FROM calendar_event_writes w WHERE calendar_id = ?
      AND EXISTS (SELECT 1 FROM calendar_events e JOIN records r ON r.id = e.record_id WHERE e.calendar_id = w.calendar_id AND e.uid = w.uid AND e.gone = 0)`).get(calendar) as { read: number; refused: number };
    return { writes: !!row?.writes, readonly: !!row?.readonly, takesNew: (row?.new_since ?? null) !== null, onlyRead: row?.writes ? read : 0, refused: row?.writes ? refused : 0, missing: Number(row?.missing ?? 0), asks: row?.writes && !row.readonly ? this.asks(calendar) : [] };
  }

  /** Deleted here, there still, and nothing said yet. One that is not even in the trash any more is not asked about, because nobody could see which one it is. */
  private asks(calendar: string): EventWritingInfo["asks"] {
    return (this.db.sqlite.prepare(`SELECT json_extract(record, '$.id') AS id, json_extract(record, '$.title') AS title FROM trash WHERE json_extract(record, '$.id') IN (SELECT record_id FROM calendar_event_writes w JOIN calendar_events e USING (calendar_id, uid)
      WHERE calendar_id = ? AND e.day = '' AND e.gone = 0 AND w.sent = 0 AND w.held IN (0, 3) AND NOT ${SAID} AND NOT EXISTS (SELECT 1 FROM records r WHERE r.id = e.record_id)) GROUP BY 1 ORDER BY MAX(id) DESC`).all(calendar) as Row[]).map(({ id, title }) => ({ id: id as string, title: String(title) }));
  }

  /** What the server said when Solum looked for calendars. */
  noteReadonly(calendar: string, readonly: boolean): void { if (readonly || this.row(calendar)) this.set(calendar, "readonly = ?", Number(readonly)); }

  /** Whoever does not read a calendar any more has not said that it may be written to when it is read again. */
  end(calendar: string): void {
    if (this.row(calendar)) this.set(calendar, "writes = 0, new_since = NULL, missing = 0, missing_go = NULL");
    this.db.sqlite.prepare("UPDATE calendar_event_writes SET wish = NULL WHERE calendar_id = ? AND wish = 'delete'").run(calendar);
  }

  /** What the user decides about a calendar. False when it is not there. */
  change(account: string, id: string, change: EventWritingChange): boolean {
    const { sqlite } = this.db;
    return this.db.transaction(() => {
      const calendar = sqlite.prepare("SELECT c.chosen, a.kind FROM calendars c JOIN calendar_accounts a ON a.id = c.account_id WHERE c.id = ? AND a.id = ?").get(id, account) as Row | undefined, row = this.row(id), now = this.options.now().toISOString();
      if (!calendar) return false;
      if ("missing" in change) { if (Number(row?.missing)) this.set(id, "missing_go = ?", change.missing); return true; }
      if ("event" in change) {
        // Only for one that is asked about now, so it is deleted here, and never for more than this one.
        if (!row?.writes || !this.asks(id).some((one) => one.id === change.event)) throw told(Error, "Stale choice: this calendar was changed elsewhere. Look at it again.");
        sqlite.prepare("UPDATE calendar_event_writes SET wish = ?, wish_item = (SELECT MAX(id) FROM trash) WHERE calendar_id = ? AND uid IN (SELECT uid FROM calendar_events WHERE calendar_id = ? AND record_id = ?)").run(change.there, id, id, change.event);
        return true;
      }
      const on = "writes" in change ? change.writes : change.takesNew;
      if (on && (calendar.kind === "ics" || !calendar.chosen || row?.readonly || (!("writes" in change) && !row?.writes))) throw told(TypeError, "Solum cannot write to this calendar. Either it is not chosen, or the server only lets you read it.");
      if ("writes" in change) {
        // A yes to delete something there ends with the yes to write there.
        if (!on) { this.set(id, "writes = 0, new_since = NULL"); sqlite.prepare("UPDATE calendar_event_writes SET wish = NULL WHERE calendar_id = ? AND wish = 'delete'").run(id); return true; }
        this.set(id, "writes = 1");
        // Until now, nobody has looked which of its events can be written and which were changed here. So all of them are read once more.
        sqlite.prepare("UPDATE calendar_files SET again_at = ? WHERE calendar_id = ?").run(now, id);
        return true;
      }
      // What waits for another calendar of the same account goes to this one now. In another account, only what is made from now on.
      const since = sqlite.prepare("SELECT new_since FROM calendar_writes w JOIN calendars c ON c.id = w.calendar_id WHERE c.account_id = ? AND new_since IS NOT NULL").get(account)?.new_since as string | undefined;
      if (on) sqlite.exec("UPDATE calendar_writes SET new_since = NULL");
      this.set(id, "new_since = ?", on ? since ?? now : null);
      return true;
    });
  }

  // While `Calendars` reads. It holds the transaction.

  /**
   * Called before what the calendar has comes into the record, which is what counts otherwise. Where both sides have changed the same thing and the
   * record is the newer one, the answer puts that back afterwards. So the history has what the calendar had.
   */
  mine({ id, name }: CalendarPlace, uid: string, { event, fields }: Exclude<Written, { held: number }>): (() => void) | undefined {
    const link = this.db.sqlite.prepare("SELECT record_id, seen FROM calendar_events WHERE calendar_id = ? AND uid = ? AND day = ''").get(id, uid) as Row | undefined, record = link && this.db.getRecord(link.record_id as string);
    const local = record && localOf(record, name), remote = remoteOf(fields, name), at = changedAt(event);
    // Without a time, the calendar counts.
    if (!record || !local || !remote || !this.on(id) || at === undefined || Date.parse(record.updatedAt) <= at) return undefined;
    const seen = JSON.parse(link.seen as string) as Fields, raw = rawOf(record), kept = eventChanges(local, remote).filter((name) => PARTS[name].some((field) => digest(fields[field]) !== seen[field]) && touched(record, local, seen, name));
    return !kept.length ? undefined : () => {
      const patch: UpdateRecordInput = {};
      for (const name of kept) {
        if (name === "title") patch.title = record.title; else if (name === "notes") patch.body = record.body; else if (name === "when") Object.assign(patch, { startAt: raw.startAt, endAt: raw.endAt });
        else { const { [name]: _, ...properties } = patch.properties ?? this.db.getRecord(record.id)!.properties; patch.properties = { ...properties, ...(raw[name] !== null && { [name]: raw[name] }) }; }
      }
      this.db.updateRecord(record.id, patch, this.options.actor);
    };
  }

  /** What came in is in the record. Notes whether something of the record is still to go there. `same`: the server says that the file is what it was. */
  saw({ id, name }: CalendarPlace, uid: string, one: Written, same: boolean): void {
    const { sqlite } = this.db, before = sqlite.prepare("SELECT * FROM calendar_event_writes WHERE calendar_id = ? AND uid = ?").get(id, uid) as Row | undefined;
    const link = sqlite.prepare("SELECT record_id FROM calendar_events WHERE calendar_id = ? AND uid = ? AND day = ''").get(id, uid) as Row | undefined, record = link && this.db.getRecord(link.record_id as string);
    let held: number = "held" in one ? one.held : 0, at: string | null = null;
    if (record && "fields" in one) {
      const local = localOf(record, name), remote = remoteOf(one.fields, name);
      if (local && remote && !eventChanges(local, remote).length) { at = record.updatedAt; nextMoment(Date.parse(at)); }
      // The server has refused exactly this already.
      else if (Number(before?.held) === 3 && same && before!.record_at === record.updatedAt) { held = 3; at = record.updatedAt; }
    }
    // It was changed there after a yes to delete it, so that yes was for something else. And one that is here again is not to be deleted.
    const wish = !record && (same || before?.wish === "keep") ? before?.wish ?? null : null;
    sqlite.prepare("INSERT INTO calendar_event_writes (calendar_id, uid, record_at, held, wish) VALUES (?, ?, ?, ?, ?) ON CONFLICT DO UPDATE SET record_at = excluded.record_at, sent = 0, held = excluded.held, wish = excluded.wish").run(id, uid, at, held, wish);
  }

  /** Nothing is asked about one that is not there any more. */
  lost(calendar: string, href: string): void {
    this.db.sqlite.prepare("DELETE FROM calendar_event_writes WHERE calendar_id = ? AND uid IN (SELECT uid FROM calendar_events WHERE calendar_id = ? AND href = ?)").run(calendar, calendar, href);
  }

  /** What happens to the records of files that are not there any more. A server that has lost everything, or shows another account, does not empty One DB. */
  missing(calendar: string, gone: ReadonlySet<string>): "wait" | "trash" | "keep" {
    const row = this.row(calendar), live = (this.db.sqlite.prepare(`SELECT DISTINCT e.href FROM calendar_events e JOIN calendar_files f ON f.calendar_id = e.calendar_id AND f.href = e.href JOIN records r ON r.id = e.record_id
      WHERE e.calendar_id = ? AND e.gone = 0`).all(calendar) as Row[]).map(({ href }) => href as string), { length } = live.filter((href) => gone.has(href));
    const go = length && length <= Number(row?.missing) ? row!.missing_go as "trash" | "keep" | null : null;
    if (go || !tooMany(length, live.length)) return go ?? "trash";
    this.set(calendar, "missing = ?, missing_go = NULL", length);
    return "wait";
  }
  found(calendar: string): void { if (this.row(calendar)?.missing) this.set(calendar, "missing = 0, missing_go = NULL"); }

  // Writing.

  /**
   * Everything that is to go to a calendar that was just read, one event at a time, each only over what was read. `check` throws when the user has
   * switched something off meanwhile.
   */
  async push(server: CalendarServer, calendar: CalendarPlace & { href: string }, check: () => void, signal: AbortSignal): Promise<void> {
    const step: Step = (work) => this.db.transaction(() => {
      check();
      const row = this.row(calendar.id);
      // Nothing goes out while Solum is incognito, or while it is not clear what has become of the calendar. The next pass catches up.
      if (!row?.writes || row.missing || isIncognito(this.db) || !this.db.sqlite.prepare("SELECT 1 FROM calendars WHERE id = ? AND chosen").get(calendar.id)) return undefined;
      const done = work(row);
      nextMoment();
      return done;
    });
    const errands = step((row) => this.waiting(calendar, row));
    if (!errands?.length) return;
    // Asked before each pass that writes: the owner of a shared calendar can have taken the right away, or given it.
    const { readonly = false } = await server.standing(calendar.href, signal);
    if (!step(() => { this.set(calendar.id, "readonly = ?", Number(readonly)); return !readonly; })) return;
    for (let index = 0; index < errands.length; index += AT_ONCE) {
      const some = errands.slice(index, index + AT_ONCE), known = some.filter(({ kind }) => kind !== "new").map(({ href }) => href), files = known.length ? await server.files(calendar.href, known, signal) : new Map<string, null>();
      for (const errand of some) if (!(await this.send(server, calendar, errand, files.get(errand.href) ?? undefined, step, signal))) return;
    }
  }

  private waiting({ id, href, name }: CalendarPlace & { href: string }, row: Row): Errand[] {
    const { sqlite } = this.db;
    // One that was deleted here before it got there. It is not there now, because what is there was just read.
    sqlite.prepare("DELETE FROM calendar_events WHERE calendar_id = ? AND uid IN (SELECT uid FROM calendar_event_writes WHERE calendar_id = ? AND sent) AND NOT EXISTS (SELECT 1 FROM records WHERE id = record_id)").run(id, id);
    sqlite.prepare("DELETE FROM calendar_event_writes AS w WHERE calendar_id = ? AND sent AND NOT EXISTS (SELECT 1 FROM calendar_events e WHERE e.calendar_id = w.calendar_id AND e.uid = w.uid)").run(id);
    const known = (sqlite.prepare(`SELECT w.uid, w.sent, e.href, e.record_id, f.etag, r.updated_at FROM calendar_event_writes w JOIN calendar_events e ON e.calendar_id = w.calendar_id AND e.uid = w.uid AND e.day = ''
      LEFT JOIN calendar_files f ON f.calendar_id = e.calendar_id AND f.href = e.href LEFT JOIN records r ON r.id = e.record_id
      WHERE w.calendar_id = ? AND e.gone = 0 AND w.held IN (0, 3) AND CASE WHEN r.id IS NULL THEN w.wish = 'delete' AND ${SAID} ELSE r.type = 'event' AND r.updated_at IS NOT w.record_at END ORDER BY w.uid`).all(id) as Row[])
      .map((one): Errand => ({ kind: one.updated_at === null ? "delete" : one.sent ? "new" : "change", uid: one.uid as string, record: one.record_id as string, at: one.updated_at as string, href: one.href as string, etag: one.etag as string | null }));
    // Made here after the user has said that new ones go to this calendar. Not what was read or imported from elsewhere, and not a meeting that was recorded: its record has what was said there.
    const fresh = row.new_since === null ? [] : (sqlite.prepare(`SELECT id FROM records WHERE type = 'event' AND start_at IS NOT NULL AND status <> 'archived' AND provenance NOT IN ('web', 'file', 'ocr') AND created_at >= ?
      AND NOT (json_extract(properties, '$.demo') IS 1 AND created_at = updated_at) AND json_extract(properties, '$.kind') IS NOT 'meeting' AND id NOT IN (SELECT record_id FROM calendar_events) ORDER BY created_at, id`).all(row.new_since!) as Row[])
      .flatMap(({ id: record }): Errand[] => { const one = this.db.getRecord(record as string)!; return localOf(one, name) ? [{ kind: "new", uid: one.id, record: one.id, at: one.updatedAt, href: pathFor(href, one.id), etag: null }] : []; });
    return [...known, ...fresh];
  }

  /** One request to the server. False ends the pass. */
  private async send(server: CalendarServer, calendar: CalendarPlace & { href: string }, { kind, uid, record: mine, at, href, etag }: Errand, file: { etag?: string; text: string } | undefined, step: Step, signal: AbortSignal): Promise<boolean> {
    const { sqlite } = this.db, { id, name } = calendar, now = this.options.now().getTime();
    const note = (sql: string, ...values: (string | number | null)[]) => sqlite.prepare(`UPDATE calendar_event_writes SET ${sql} WHERE calendar_id = ? AND uid = ?`).run(...values, id, uid);
    // Not what was read a moment ago, or not there any more. The next pass sees what it is now.
    if (kind !== "new" && (!file || file.etag !== etag)) return true;
    // Asked again right before each one: the user can have switched it off or changed the event while the one before was on its way.
    const ready = step((row): { text?: string; after?: Exclude<Written, { held: number }> } | "skip" => {
      const old = file && this.read(file.text, file.etag, calendar);
      if (old && "held" in old) { note("held = ?, wish = NULL", old.held); return "skip"; }
      if (kind === "delete") return sqlite.prepare(`SELECT 1 FROM calendar_event_writes w JOIN calendar_events e USING (calendar_id, uid) WHERE calendar_id = ? AND uid = ? AND w.wish = 'delete' AND ${SAID} AND NOT EXISTS (SELECT 1 FROM records WHERE id = e.record_id)`).get(id, uid) ? {} : "skip";
      const record = this.db.getRecord(mine);
      if (record?.updatedAt !== at) return "skip";
      // A new one goes to one calendar only, and only while this is the calendar for new ones.
      const known = sqlite.prepare("SELECT calendar_id, uid, day, seen FROM calendar_events WHERE record_id = ?").all(mine) as Row[];
      if (kind === "new" && (known.length ? !known.every((one) => one.calendar_id === id && one.uid === uid) : row.new_since === null)) return "skip";
      const next = localOf(record, name), before = old && remoteOf(old.fields, name);
      if (next && before) {
        const names = eventChanges(next, before), seen = JSON.parse(known.find((one) => one.calendar_id === id && one.uid === uid && one.day === "")?.seen as string ?? "{}") as Fields;
        if (!names.length) { note("record_at = ?, held = 0", at); return "skip"; }
        // The user has not changed this, so the same text means something else by now, such as a time without a zone on a computer that has travelled. It is read once more first.
        if (names.some((name) => !touched(record, next, seen, name))) { sqlite.prepare("UPDATE calendar_files SET again_at = ? WHERE calendar_id = ? AND href = ?").run(new Date(now).toISOString(), id, href); return "skip"; }
      }
      const text = next && (!old || before) ? eventText(next, old ? { text: file!.text, event: old.event, before: before! } : { uid }, now, this.options.zone()) : undefined;
      // Read back before it goes out: what Solum would not understand itself, it does not leave at a server.
      const after = text === undefined ? undefined : this.read(text, "-", calendar, true), again = after && "fields" in after && after.event.uid === uid ? remoteOf(after.fields, name) : undefined;
      // An alarm that counts from the end is at another time before the start when the event takes longer. Nobody has asked for that, and it is no mistake.
      const rings = !before || next?.alarms !== before.alarms;
      if (!text || !after || "held" in after || !again || eventChanges(next!, again).some((name) => name !== "alarms" || rings)) {
        if (!known.length) this.start(id, uid, href, mine, { fields: {}, starts: 0 });
        note("held = 3, record_at = ?", at);
        return "skip";
      }
      // Noted before it goes out, so one whose answer is lost is known when it is seen there.
      if (kind === "new") this.start(id, uid, href, mine, after);
      return { text, after };
    });
    if (!ready || ready === "skip") return !!ready;
    let next: string | undefined;
    try {
      if (kind === "delete") await server.erase(calendar.href, href, etag!, signal); else next = await server.write(calendar.href, href, ready.text!, kind === "new" ? null : etag, signal);
    } catch (error) {
      const { status = 0 } = error as CalendarError;
      if (kind === "delete" && (status === 404 || status === 410)) { /* Somebody else has done it already. */ }
      // Changed there in between. The next pass reads what it is now.
      else if (status === 412) return true;
      else if (notTaken(status)) { this.db.transaction(() => note("held = 3, wish = NULL, record_at = ?", at)); return true; }
      else throw error;
    }
    // It has happened, so it is noted whatever the user has switched off meanwhile.
    this.db.transaction(() => {
      if (!sqlite.prepare("SELECT 1 FROM calendars WHERE id = ?").get(id)) return;
      if (kind === "delete") {
        for (const table of ["calendar_event_writes", "calendar_events"]) sqlite.prepare(`DELETE FROM ${table} WHERE calendar_id = ? AND uid = ?`).run(id, uid);
        sqlite.prepare("DELETE FROM calendar_files WHERE calendar_id = ? AND href = ?").run(id, href);
        return;
      }
      this.link(id, uid, href, mine, ready.after!);
      const record = this.db.getRecord(mine), { alarms: rung, ...properties } = record?.properties ?? {}, rings = ready.after!.fields.alarms ?? undefined;
      const same = record?.updatedAt === at && rung !== rings ? this.db.updateRecord(mine, { properties: { ...properties, ...(rings && { alarms: rings }) } }, this.options.actor)!.updatedAt : at;
      if (same !== at) nextMoment(Date.parse(same));
      note("record_at = ?, held = 0, sent = 0, wish = NULL", same);
      // Without an ETag, the server may have made something else of it, and it is read once more.
      sqlite.prepare("INSERT INTO calendar_files (calendar_id, href, etag, again_at, unread, withheld) VALUES (?, ?, ?, ?, 0, 0) ON CONFLICT DO UPDATE SET etag = excluded.etag").run(id, href, next ?? null, new Date(now + AGAIN).toISOString());
    });
    return true;
  }

  /** One that was made here is on its way, or cannot go. */
  private start(calendar: string, uid: string, href: string, record: string, one: { fields: Fields; starts: number }) {
    this.link(calendar, uid, href, record, one);
    this.db.sqlite.prepare("INSERT INTO calendar_event_writes (calendar_id, uid, sent) VALUES (?, ?, 1) ON CONFLICT DO UPDATE SET sent = 1, held = 0, record_at = NULL").run(calendar, uid);
  }

  /** From now on, this is what the calendar has as far as Solum knows. */
  private link(calendar: string, uid: string, href: string, record: string, { fields, starts }: { fields: Fields; starts: number }) {
    this.db.sqlite.prepare(`INSERT INTO calendar_events (calendar_id, uid, day, href, record_id, starts, seen) VALUES (?, ?, '', ?, ?, ?, ?)
      ON CONFLICT DO UPDATE SET href = excluded.href, starts = excluded.starts, seen = excluded.seen`).run(calendar, uid, href, record, starts, JSON.stringify(Object.fromEntries(Object.entries(fields).map(([name, value]) => [name, digest(value)]))));
  }
}
