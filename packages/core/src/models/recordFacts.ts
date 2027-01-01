import { toMillis } from "../db/oneDb.js";
import type { OneDbRecord, RecordStatus } from "../types.js";

const DAY = 86_400_000;
const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;

/** The zone that the computer is in now. A person who has moved is in another one than when a record was saved. */
export function computerZone(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
}

function clockOf(timeZone: string): Intl.DateTimeFormat {
  return new Intl.DateTimeFormat("sv-SE", { timeZone, dateStyle: "short", timeStyle: "short", hourCycle: "h23" });
}

function dayOf(timeZone: string): Intl.DateTimeFormat {
  return new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" });
}

/** How far the clocks of a zone are ahead of UTC at a moment, in milliseconds. */
function ahead(at: number, timeZone: string): number {
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-US", { timeZone, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" }).formatToParts(at).map(({ type, value }) => [type, value]));
  return Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day), Number(parts.hour), Number(parts.minute), Number(parts.second)) - Math.floor(at / 1000) * 1000;
}

/** "UTC+01:00" for a moment in a zone, and "UTC" where the clocks are on UTC. */
function offsetText(at: number, timeZone: string): string {
  const minutes = Math.round(ahead(at, timeZone) / 60_000), part = (value: number) => String(Math.floor(Math.abs(value))).padStart(2, "0");
  return minutes === 0 ? "UTC" : `UTC${minutes < 0 ? "-" : "+"}${part(minutes / 60)}:${part(minutes % 60)}`;
}

/** The zone and its offset at a moment: "Europe/Berlin, UTC+01:00", or just "UTC". */
export function zoneWithOffset(at: number, timeZone = computerZone()): string {
  const offset = offsetText(at, timeZone);
  return offset === timeZone ? timeZone : `${timeZone}, ${offset}`;
}

/** A stored time as the computer's clock reads it in a zone, with the zone: "2027-01-05 15:00 (Europe/Berlin, UTC+01:00)". A day without a time stays that day. */
export function localTimeText(value: string, timeZone = computerZone()): string {
  if (DATE_ONLY.test(value)) return value;
  const at = toMillis(value);
  if (Number.isNaN(at)) return value;
  return `${clockOf(timeZone).format(at)} (${zoneWithOffset(at, timeZone)})`;
}

/** The day and the clock where the user is, with the zone: "Friday, 2027-01-01, 00:05 (Europe/Stockholm)". */
export function localNowText(now = new Date(), timeZone = computerZone()): string {
  const local = (options: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat("en-US", { ...options, timeZone });
  const { weekday, year, month, day } = Object.fromEntries(local({ weekday: "long", year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(now).map(({ type, value }) => [type, value]));
  const time = new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZone }).format(now);
  return `${weekday}, ${year}-${month}-${day}, ${time} (${timeZone})`;
}

/** The instant at which the clocks of a zone show this time on the wall, given as milliseconds counted as if UTC. A time that is skipped is read as late after the change as it was meant, and one that comes twice is its first. */
export function instantOfWall(wall: number, timeZone = computerZone()): number {
  if (timeZone === "UTC") return wall;
  const before = ahead(wall - DAY, timeZone), after = ahead(wall + DAY, timeZone);
  return ahead(wall - before, timeZone) !== before && ahead(wall - after, timeZone) === after ? wall - after : wall - before;
}

const STATUS_TEXT: Record<RecordStatus, string> = { inbox: "open", todo: "open", in_progress: "in progress", done: "done", archived: "archived" };

export interface RecordFactsWhen {
  /** The IANA zone to give the times in. The computer's zone now when left out. */
  timeZone?: string;
}

/** The place of a record as it is given to a model: one line, at most 200 characters. Empty when it has none. Also what the filter of a destination checks. */
export function recordPlaceText(record: Pick<OneDbRecord, "properties">): string {
  return typeof record.properties?.location === "string" ? record.properties.location.replace(/\s+/g, " ").trim().slice(0, 200) : "";
}

/**
 * What a model is told of a record, written once for Home, messengers and jobs: whether it is open, in progress, done or archived;
 * its start and end, or its due date, on the local clock with the zone; or when it was saved where it has no other date; and the place of an event.
 */
export function recordFacts(record: Pick<OneDbRecord, "type" | "status" | "startAt" | "endAt" | "dueAt" | "createdAt" | "properties">, when: RecordFactsWhen = {}): string {
  const timeZone = when.timeZone || computerZone(), facts = [`status: ${STATUS_TEXT[record.status] ?? record.status}`];
  if (record.startAt) facts.push(`${record.type === "capture" ? "captured" : "starts"} ${localTimeText(record.startAt, timeZone)}`);
  if (record.endAt) facts.push(`ends ${localTimeText(record.endAt, timeZone)}`);
  if (record.dueAt) facts.push(`due ${localTimeText(record.dueAt, timeZone)}`);
  const place = recordPlaceText(record);
  if (place) facts.push(`place: ${place}`);
  if (!record.startAt && !record.endAt && !record.dueAt) {
    const saved = toMillis(record.createdAt);
    facts.push(Number.isNaN(saved) ? `saved on ${record.createdAt}` : `saved on ${dayOf(timeZone).format(saved)} (${zoneWithOffset(saved, timeZone)})`);
  }
  return facts.join(", ");
}
