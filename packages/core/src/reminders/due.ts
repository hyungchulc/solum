import { alarmsIn } from "../calendar/alarms.js";
import { dueOfAt } from "../calendar/repeat.js";
import { localZone } from "../db/repeats.js";
import { toMillis, type OneDb } from "../db/oneDb.js";
import { isIncognito } from "../incognito/session.js";
import { getSettings } from "../settings/settings.js";
import type { SolumSettings } from "../types.js";

// When Solum tells that a task is due or an event begins. Nothing waits for a clock here: whoever looks for notices asks what has come due
// by now, and what was told is written down. So it is the same after a restart, after sleep and in another time zone, and it needs neither
// a model nor the scheduler.

export const DUE_TABLES = `
-- What was told. It goes with the record. Another date of the same record is another thing to tell.
CREATE TABLE IF NOT EXISTS due_told (
  record_id TEXT NOT NULL REFERENCES records(id) ON DELETE CASCADE,
  due TEXT NOT NULL,
  -- What was told in one message, when, and which kind of message it was: see DueKind.
  batch TEXT NOT NULL,
  told_at TEXT NOT NULL,
  kind TEXT NOT NULL,
  -- A window has shown it as it came, or no window had to.
  announced INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (record_id, due)
) WITHOUT ROWID;
-- Of what Solum tells, and from when on: 'solum' for everything of its own, and the calendars and lists that the user has switched on.
CREATE TABLE IF NOT EXISTS due_sources (id TEXT PRIMARY KEY, since TEXT NOT NULL) WITHOUT ROWID;
`;

const MINUTE = 60_000, DAY = 86_400_000, OWN = "solum";
/** Whoever looks does so each minute, or as soon as the next one is due. What is found later than this was missed. */
const LATE = 5 * MINUTE;
/** So long a message stays behind the bell, as long as something in it is still open. */
const LISTED = 7 * DAY;
/** The longest time that somebody can be told ahead is a day, or four weeks for one with an alarm of its own, and the furthest zones are a day apart. */
const AROUND = 3 * DAY, ALARMED = 30 * DAY;

/** `ahead`: it begins or is due soon. `now`: its time or its day has come. `late`: it came while nobody could tell. */
export type DueKind = "ahead" | "now" | "late";
export interface DueCandidate {
  id: string;
  type: "task" | "event";
  /** When it is due or begins: a day, or a moment. */
  due: string;
  ends?: string;
  /** The alarms that it has in its calendar or list, or that the user has given it here, in minutes before that date, the last one first. */
  alarms?: number[];
  /** When the date, or whether it is open, was changed last. Whoever does that knows of it. */
  changedAt: number;
  /** Nothing from before this is told. */
  since: number;
}
export type DueSettings = Pick<SolumSettings["general"], "dueDayHour" | "dueTaskLeadMin" | "dueEventLeadMin">;
export interface DueMessage { kind: DueKind; items: DueCandidate[] }

const isDay = (value: string) => value.length === 10;

/** When it begins or is due. A day begins at midnight. */
const beginOf = (due: string, zone: string) => Date.parse(isDay(due) ? dueOfAt(`${due}T00:00`, zone) : due);
/**
 * The moments at which one could be told, the best one first. When that has passed before the date was made, its own time is left. An alarm of its own
 * goes before the settings. It is told once all the same, so of several alarms it is the last one, which is when somebody has to go.
 */
function momentsOf({ type, due, alarms = [] }: DueCandidate, { dueDayHour, dueTaskLeadMin, dueEventLeadMin }: DueSettings, zone: string): number[] {
  const own = alarms.map((before) => beginOf(due, zone) - before * MINUTE);
  if (isDay(due)) return [...own, Date.parse(dueOfAt(`${due}T${String(dueDayHour).padStart(2, "0")}:00`, zone))];
  const at = Date.parse(due);
  if (own.length) return [...own, at];
  return [at - (type === "event" ? dueEventLeadMin : dueTaskLeadMin) * MINUTE, at];
}
/** What a clock in this zone shows at that moment, to the minute. */
function clockIn(at: number, timeZone: string): string {
  const { year, month, day, hour, minute } = Object.fromEntries(new Intl.DateTimeFormat("en-US", { timeZone, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" }).formatToParts(at).map(({ type, value }) => [type, value]));
  return `${year}-${month}-${day}T${hour}:${minute}`;
}
/** An event that is over is not told any more. A task waits. */
function isOver({ type, due, ends }: DueCandidate, now: number, zone: string): boolean {
  if (type === "task") return false;
  const last = ends ?? due;
  return (isDay(last) ? Date.parse(dueOfAt(`${last}T00:00`, zone)) + DAY : Math.max(Date.parse(last), Date.parse(due) + LATE)) <= now;
}

/**
 * What is to be told now, of what was not told yet, and when the next one comes. What comes together is one message, and so is everything that
 * was missed. An event that is still ahead is a message of its own beside that, because it can still be reached.
 */
export function planDue(items: readonly DueCandidate[], settings: DueSettings, now: number, zone: string): { messages: DueMessage[]; nextAt?: number } {
  const ahead: DueCandidate[] = [], come: DueCandidate[] = [];
  let late = false, nextAt: number | undefined;
  for (const item of items) {
    const moment = momentsOf(item, settings, zone).find((at) => at > Math.max(item.changedAt, item.since));
    // It was past already when somebody gave it this date, or when Solum began to tell.
    if (moment === undefined || Number.isNaN(moment) || isOver(item, now, zone)) continue;
    if (moment > now) { nextAt = Math.min(nextAt ?? moment, moment); continue; }
    if (beginOf(item.due, zone) > now) { ahead.push(item); continue; }
    come.push(item);
    late ||= now - moment > LATE;
  }
  return { messages: [...(come.length ? [{ kind: late ? "late" as const : "now" as const, items: come }] : []), ...(ahead.length ? [{ kind: "ahead" as const, items: ahead }] : [])], ...(nextAt !== undefined && { nextAt }) };
}

export interface DueNotice {
  id: string;
  at: string;
  when: DueKind;
  /** Those that are still open and still have that date. Without a title while Solum is incognito. */
  records: { id: string; type: "task" | "event"; due: string; title?: string }[];
}
type Row = Record<string, string | number | null>;
const FIRST = "CASE type WHEN 'task' THEN due_at ELSE start_at END";
const OPEN = "status NOT IN ('done', 'archived')";

/** Which tasks and events are told, and what was. */
export class DueReminders {
  constructor(private readonly db: OneDb, private readonly zone: () => string = localZone) {
    db.sqlite.exec(DUE_TABLES);
    // solumd makes one of these when it starts, so this is there before a session of incognito, which leaves no trace of a first look.
    if (!isIncognito(db) && getSettings(db).general.dueReminders && !this.tells(OWN)) this.setTells(OWN, true);
  }

  /** Whether Solum tells what comes from this calendar or list. It is off until the user says so, because most of them ring by themselves. */
  tells(source: string): boolean { return !!this.db.sqlite.prepare("SELECT 1 FROM due_sources WHERE id = ?").get(source); }
  setTells(source: string, on: boolean, now = new Date()): void {
    if (on) this.db.sqlite.prepare("INSERT OR IGNORE INTO due_sources VALUES (?, ?)").run(source, now.toISOString());
    else this.db.sqlite.prepare("DELETE FROM due_sources WHERE id = ?").run(source);
  }

  /** Writes down what has come due by now, and gives what is behind the bell. Off, nothing is told, and nothing is made up for later. */
  look(now = new Date()): { notices: DueNotice[]; nextAt?: string } {
    const { sqlite } = this.db, { general } = getSettings(this.db);
    if (!general.dueReminders) {
      if (this.tells(OWN)) this.setTells(OWN, false);
      return { notices: [] };
    }
    if (!this.tells(OWN)) this.setTells(OWN, true, now);
    const { messages, nextAt } = planDue(this.waiting(now), general, now.getTime(), this.zone());
    if (messages.length) this.db.transaction(() => {
      const note = sqlite.prepare("INSERT OR IGNORE INTO due_told (record_id, due, batch, told_at, kind) VALUES (?, ?, ?, ?, ?)");
      for (const { kind, items } of messages) for (const { id, due } of items) note.run(id, due, `${kind}:${now.toISOString()}`, now.toISOString(), kind);
    });
    return { notices: this.told(now), ...(nextAt !== undefined && { nextAt: new Date(nextAt).toISOString() }) };
  }

  /** Open tasks and events near now or since Solum tells, that were not told with this date. */
  private waiting(now: Date): DueCandidate[] {
    const sources = this.sources();
    const day = (at: number) => new Date(at).toISOString().slice(0, 10), from = Math.min(...sources.values(), now.getTime());
    return this.candidates(sources, `substr(${FIRST}, 1, 10) BETWEEN ?1 AND CASE WHEN json_extract(properties, '$.alarms') IS NULL THEN ?2 ELSE ?3 END
        AND NOT EXISTS (SELECT 1 FROM due_told t WHERE t.record_id = r.id AND t.due = ${FIRST})`, day(from - AROUND), day(now.getTime() + AROUND), day(now.getTime() + ALARMED));
  }

  /**
   * When each of these is to be told, for a device that tells it by itself, without what has passed or is not told at all. A moment is in UTC.
   * For a whole day it is the time on the clock, `YYYY-MM-DDTHH:MM`, wherever the device is. Whether the computer tells it too is another choice.
   */
  moments(ids: readonly string[], now = new Date()): Map<string, string> {
    const { general } = getSettings(this.db), zone = this.zone(), sources = this.sources();
    if (!sources.has(OWN)) sources.set(OWN, 0);
    return new Map(this.candidates(sources, "r.id IN (SELECT value FROM json_each(?1))", JSON.stringify(ids)).flatMap((item): [string, string][] => {
      const moment = momentsOf(item, general, zone).find((at) => at > Math.max(item.changedAt, item.since));
      return moment === undefined || !(moment > now.getTime()) ? [] : [[item.id, isDay(item.due) ? clockIn(moment, zone) : new Date(moment).toISOString()]];
    }));
  }

  private sources() { return new Map((this.db.sqlite.prepare("SELECT id, since FROM due_sources").all() as Row[]).map(({ id, since }) => [id as string, Date.parse(since as string)])); }

  private candidates(sources: Map<string, number>, which: string, ...values: string[]): DueCandidate[] {
    const rows = this.db.sqlite.prepare(`SELECT id, type, ${FIRST} AS due, end_at, created_at, provenance, json_extract(properties, '$.answer') AS answer, json_extract(properties, '$.alarms') AS alarms,
        COALESCE(json_extract(properties, '$.calendarTask'), json_extract(properties, '$.calendarEvent')) AS outside,
        (SELECT MAX(at) FROM record_changes c WHERE c.record_id = r.id AND (c.action = 'restore' OR json_type(c.before, CASE r.type WHEN 'task' THEN '$.due_at' ELSE '$.start_at' END) IS NOT NULL OR json_type(c.before, '$.status') IS NOT NULL)) AS changed_at
      FROM records r WHERE type IN ('task', 'event') AND ${OPEN} AND NOT (json_extract(r.properties, '$.demo') IS 1 AND r.created_at = r.updated_at) AND ${which}`).all(...values) as Row[];
    const placeOf = this.places();
    return rows.flatMap((row): DueCandidate[] => {
      const id = row.id as string, places = placeOf(row.type as DueCandidate["type"], id);
      // One from a calendar that is not connected any more is left to that calendar.
      const since = places.length ? places.flatMap((place) => sources.get(place) ?? []) : row.provenance === "web" && row.outside !== null ? [] : [sources.get(OWN)!];
      if (!since.length || row.answer === "declined" || Number.isNaN(toMillis(row.due as string))) return [];
      const alarms = alarmsIn(row.alarms);
      return [{ id, type: row.type as DueCandidate["type"], ...(alarms.length && { alarms }), due: row.due as string, ...(row.end_at && { ends: row.end_at as string }), changedAt: Math.max(Date.parse(row.created_at as string), row.changed_at ? Date.parse(row.changed_at as string) : 0), since: Math.min(...since) }];
    });
  }

  /** The calendars or lists that a record came from. One that was made here and only went there has its own id there, and stays Solum's own. */
  private places(): (type: DueCandidate["type"], id: string) => string[] {
    const { sqlite } = this.db, known = (table: string) => sqlite.prepare("SELECT 1 FROM sqlite_schema WHERE name = ?").get(table);
    const tasks = known("calendar_tasks") && sqlite.prepare("SELECT list_id AS place FROM calendar_tasks WHERE record_id = ? AND uid <> record_id"), events = known("calendar_events") && sqlite.prepare("SELECT calendar_id AS place FROM calendar_events WHERE record_id = ? AND uid <> record_id");
    return (type, id) => { const from = type === "task" ? tasks : events; return from ? (from.all(id) as Row[]).map(({ place }) => place as string) : []; };
  }

  private told(now: Date): DueNotice[] {
    const quiet = isIncognito(this.db), notices = new Map<string, DueNotice>();
    const rows = this.db.sqlite.prepare(`SELECT t.batch, t.told_at, t.kind, r.id, r.type, r.title, t.due, r.end_at FROM due_told t JOIN records r ON r.id = t.record_id AND ${FIRST} = t.due AND r.type IN ('task', 'event')
      WHERE t.told_at >= ? AND ${OPEN} ORDER BY ${FIRST}, r.rowid`).all(new Date(now.getTime() - LISTED).toISOString()) as Row[];
    for (const { batch, told_at: at, kind, id, type, title, due, end_at: ends } of rows) {
      const item = { id: id as string, type: type as DueCandidate["type"], due: due as string };
      if (isOver({ ...item, ...(ends && { ends: ends as string }), changedAt: 0, since: 0 }, now.getTime(), this.zone())) continue;
      const notice = notices.get(batch as string) ?? { id: `due:${batch}`, at: at as string, when: kind as DueKind, records: [] };
      notice.records.push({ ...item, ...(!quiet && { title: title as string }) });
      notices.set(batch as string, notice);
    }
    return [...notices.values()];
  }

  /** For the window that shows a message as it comes. True once for each, also after a restart, so what was missed is shown and nothing is shown twice. */
  claim(id: string): boolean {
    return this.db.sqlite.prepare("UPDATE due_told SET announced = 1 WHERE batch = ? AND announced = 0").run(id.replace(/^due:/, "")).changes > 0;
  }
}
