import { createHash } from "node:crypto";
import { toMillis, type OneDb } from "../db/oneDb.js";
import { HAPPENED_MS } from "../db/recordSearch.js";
import { summaryOf } from "../meetings/transcript.js";
import { isPluginKind, type MemoryHub } from "../memory/memoryHub.js";
import { getSettings } from "../settings/settings.js";
import type { PageMark } from "../types.js";
import { nextSlot } from "./cron.js";

// What can start a job of the user in place of a time. Nothing waits for a signal here: the scheduler looks, and compares with what it has
// dealt with. What has a time of its own goes by the cursor that times go by too, and the others by what the job has seen. Both are set
// anew when the job or the schedule is switched on, so nothing from before that starts a run, and a restart, sleep or sync repeats none.
// Nothing that such a job can write is an event: it makes notes, messages and Tasks without a date, and no page of the memory.

/** In place of a cron schedule. */
export const OWN_EVENTS = ["@event-begins", "@event-ended", "@task-due", "@meeting-summary", "@page-changed"] as const;
export type OwnEvent = typeof OWN_EVENTS[number];
export const isOwnEvent = (schedule: string): schedule is OwnEvent => (OWN_EVENTS as readonly string[]).includes(schedule);
type TimedEvent = Extract<OwnEvent, "@event-begins" | "@event-ended" | "@task-due">;
const isTimed = (event: OwnEvent): event is TimedEvent => event !== "@meeting-summary" && event !== "@page-changed";

const MINUTE = 60_000, DAY = 86_400_000;
export const DAY_MINUTES = DAY / MINUTE;
/** What happened longer ago than this before the next run could have been, while Solum was not there, is not made up for. */
export const LOOK_BACK_MS = DAY;
/** How far ahead the next ones are looked for. */
const LOOK_AHEAD_MS = 31 * DAY;
/** An older meeting that gets a summary now, such as one of an import, is no news. */
const MEETING_DAYS = 7;
/** A page counts once nobody has changed it for so long, so that a text that is being written is one event and not ten. */
const QUIET_MS = 2 * MINUTE;
/** Pages that Solum itself fills from what is on the screen. They change all day. */
const CAPTURED = /(^|\/)reprise\/reprise-[0-9a-f]{32}\.md$/;

/** One thing that has happened. `id` is that of a record, or the path of a page. */
export interface Happened { kind: "record" | "page"; id: string; title: string }

const COLUMN = { "@event-begins": "start_at", "@event-ended": "end_at", "@task-due": "due_at" } as const satisfies Record<TimedEvent, string>;
const simple = (text: string) => text.normalize("NFC").toLowerCase();
const fits = (title: string, about: string) => simple(title).includes(simple(about));

/**
 * Those whose moment is after `from` and up to `to`, in their order. Events of a whole day have no moment, and a task for a day is due at
 * the hour at which Solum tells of it. One that was put there, moved or opened again only after its moment had passed is left out: whoever
 * did that knows of it, and a calendar that is connected today starts nothing for this morning.
 */
function timed({ sqlite }: OneDb, event: TimedEvent, about: string, from: number, to: number, timeZone: string, hour: number): (Happened & { at: number })[] {
  const column = COLUMN[event], day = (at: number) => new Date(at).toISOString().slice(0, 10);
  const rows = sqlite.prepare(`SELECT id, title, ${column} AS moment, created_at, (SELECT MAX(at) FROM record_changes c WHERE c.record_id = r.id
        AND (c.action = 'restore' OR json_type(c.before, '$.${column}') IS NOT NULL OR json_type(c.before, '$.status') IS NOT NULL)) AS changed_at
      FROM records r WHERE type = ? AND status NOT IN ('done', 'archived') AND substr(${column}, 1, 10) BETWEEN ? AND ?
        AND NOT (json_extract(r.properties, '$.demo') IS 1 AND r.created_at = r.updated_at) AND COALESCE(json_extract(r.properties, '$.answer'), '') <> 'declined'`)
    .all(event === "@task-due" ? "task" : "event", day(from - 2 * DAY), day(to + 2 * DAY)) as Record<string, string | null>[];
  return rows.flatMap((row) => {
    const moment = row.moment!, whole = moment.length === 10;
    if (whole && event !== "@task-due" || !fits(row.title!, about)) return [];
    const at = whole ? nextSlot(`@once ${moment}T${String(hour).padStart(2, "0")}:00`, new Date(0), timeZone)!.getTime() : toMillis(moment);
    const known = Math.max(Date.parse(row.created_at!), row.changed_at ? Date.parse(row.changed_at) : 0);
    return at > from && at <= to && at > known ? [{ kind: "record" as const, id: row.id!, title: row.title!, at }] : [];
  }).sort((a, b) => a.at - b.at);
}

/** The next moments that are known now. None for what nobody knows ahead. */
export function comingUp(db: OneDb, event: OwnEvent, about: string, now: Date, timeZone: string, count: number, end?: Date): string[] {
  if (!isTimed(event)) return [];
  const to = Math.min(now.getTime() + LOOK_AHEAD_MS, end?.getTime() ?? Infinity), found = timed(db, event, about, now.getTime(), to, timeZone, getSettings(db).general.dueDayHour);
  return [...new Set(found.map(({ at }) => new Date(at).toISOString()))].slice(0, count);
}

/** What a job has seen, by hashes: the meetings with a summary, or the pages of one memory with the time and text that they had. */
export interface Seen { of: string; items: Record<string, [at: string, hash: string]> }
export interface Looked { happened: Happened[]; /** Missing when it is what it was. */ seen?: Seen }

const keyOf = (text: string) => createHash("sha256").update(text).digest("base64url").slice(0, 16);

/** Whether Solum can tell when a page of this memory changes. It asks no program of somebody else again and again. */
export const seesPages = (hub: MemoryHub) => !isPluginKind(hub.activeKind) && !!hub.active.outlines && !!hub.active.markOf;

/** Null while the memory is out of reach. The first look, also at another memory, only notes where the pages stand. */
export async function lookAtPages(hub: MemoryHub, about: string, seen: Seen | undefined, now: Date): Promise<Looked | null> {
  if (hub.unavailableDir() || !seesPages(hub)) return null;
  const { active } = hub, of = `${active.kind} ${keyOf(active.rootDir)}`, before = seen?.of === of ? seen.items : undefined;
  const happened: Happened[] = [], items = { ...before };
  let news = !before;
  for (const { path, title, updatedAt = "" } of await active.outlines!()) {
    if (CAPTURED.test(path)) continue;
    const key = keyOf(path), old = before?.[key];
    if (updatedAt && old?.[0] === updatedAt) continue;
    const age = now.getTime() - Date.parse(updatedAt);
    if (before && age >= 0 && age < QUIET_MS) continue;
    const mark: PageMark | null = await active.markOf!(path);
    if (!mark) continue;
    items[key] = [updatedAt, mark.hash.slice(0, 16)];
    news = true;
    if (before && old?.[1] !== items[key][1] && fits(`${title}\n${path}`, about)) happened.push({ kind: "page", id: path, title });
  }
  // One that is not in the list now can be out of reach for a moment, so it stays known.
  return hub.active === active ? { happened, ...(news && { seen: { of, items } }) } : null;
}

function lookAtMeetings(db: OneDb, about: string, seen: Seen | undefined, now: Date): Looked {
  const rows = db.sqlite.prepare(`SELECT id, title, body FROM records r WHERE type = 'event' AND json_extract(properties, '$.kind') = 'meeting' AND ${HAPPENED_MS} >= ? ORDER BY start_at`).all(now.getTime() - MEETING_DAYS * DAY) as Record<string, string>[];
  const items: Seen["items"] = {}, happened: Happened[] = [];
  let news = !seen;
  for (const { id, title, body } of rows) {
    const key = keyOf(id!), old = seen?.items[key];
    // Also when the summary was taken out since. A new one of the same meeting is not told again.
    if (!old && !summaryOf(body!)) continue;
    items[key] = old ?? [now.toISOString(), ""];
    if (old) continue;
    news = true;
    if (seen && fits(title!, about)) happened.push({ kind: "record", id: id!, title: title! });
  }
  return { happened, ...(news && { seen: { of: "meetings", items } }) };
}

/** What has happened after `handled` and up to `now`. The caller holds the transaction, and has looked at the pages before it. */
export function lookFor(db: OneDb, event: OwnEvent, about: string, { handled, now, timeZone, seen, pages }: { handled: Date; now: Date; timeZone: string; seen?: Seen; pages?: Looked }): Looked {
  if (event === "@page-changed") return pages ?? { happened: [] };
  if (event === "@meeting-summary") return lookAtMeetings(db, about, seen, now);
  return { happened: timed(db, event, about, handled.getTime(), now.getTime(), timeZone, getSettings(db).general.dueDayHour) };
}
