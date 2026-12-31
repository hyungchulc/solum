export interface DueItem { id: string; type: "task" | "event"; title: string; dueAt?: string; startAt?: string; overdue: boolean; lastRead?: string; /** When the phone is to tell it: a moment, or for a whole day a time on the clock. */ tell?: string }
/** The last list of the computer, and when this phone asked for it. */
export interface DueList { day: string; timeZone: string; items: DueItem[]; more: boolean; at: number; etag?: string }

/** Which day it is at a moment, `YYYY-MM-DD`, in the zone of the computer. It decides what is due today, wherever the phone is. */
export function dayIn(timeZone: string, at: number): string {
  try {
    const parts = Object.fromEntries(new Intl.DateTimeFormat("en-US", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(new Date(at)).map(({ type, value }) => [type, value]));
    return `${parts.year}-${parts.month}-${parts.day}`;
  } catch { return ""; }
}

/** A list of another day is never the one of today. */
export const isOfToday = (list: DueList, now: number) => dayIn(list.timeZone, now) === list.day;

/** Null when the computer says something that this app does not know. */
export function dueListOf(data: Record<string, unknown>, at: number, etag?: string): DueList | null {
  const { day, timeZone, items, more } = data;
  if (typeof day !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(day) || typeof timeZone !== "string" || !Array.isArray(items)) return null;
  const known = items.filter((item): item is DueItem => !!item && typeof item.id === "string" && typeof item.title === "string" && (item.type === "task" || item.type === "event"));
  return { day, timeZone, items: known, more: more === true || known.length < items.length, at, ...(etag && { etag }) };
}

/** When in the day it is, for a list of one day. A whole day has none, and `another` is a day before or after. */
export function timeOf({ dueAt, startAt }: DueItem, list: DueList): { at?: string; another?: string } {
  const when = startAt ?? dueAt;
  if (!when) return {};
  if (/^\d{4}-\d{2}-\d{2}$/.test(when)) return when === list.day ? {} : { another: when };
  const moment = Date.parse(when);
  if (Number.isNaN(moment)) return {};
  const day = dayIn(list.timeZone, moment);
  return { at: new Date(moment).toISOString(), ...(day !== list.day && { another: day }) };
}

export interface AheadItem { id: string; type: "task" | "event"; title: string; allDay: boolean; dueAt?: string; startAt?: string; endAt?: string; done: boolean; lastRead?: string; tell?: string }
/** The next two weeks. Nothing is said about what begins at `until` or later. */
export interface AheadList { until: string; items: AheadItem[]; more: boolean; at: number; etag?: string }

export function aheadListOf(data: Record<string, unknown>, at: number, etag?: string): AheadList | null {
  const { until, items, more } = data;
  if (typeof until !== "string" || Number.isNaN(Date.parse(until)) || !Array.isArray(items)) return null;
  const known = items.filter((item): item is AheadItem => !!item && typeof item.id === "string" && typeof item.title === "string" && typeof (item.dueAt ?? item.startAt) === "string" && (item.type === "task" || item.type === "event"));
  return { until, items: known, more: more === true || known.length < items.length, at, ...(etag && { etag }) };
}

const two = (part: number) => String(part).padStart(2, "0");
/** The day of a moment on the clock of this phone. A day alone is that day everywhere. */
export function dayOn(when: string): string {
  if (!when.includes("T")) return when.slice(0, 10);
  const at = new Date(when);
  return `${String(at.getFullYear()).padStart(4, "0")}-${two(at.getMonth() + 1)}-${two(at.getDate())}`;
}
/** Another day at the same time of the clock, when there was a time. */
export function moved(day: string, before?: string | null): string {
  if (!before?.includes("T")) return day;
  const [year, month, date] = day.split("-").map(Number), at = new Date(before);
  at.setFullYear(year!, month! - 1, date!);
  return at.toISOString();
}

const nextDay = (day: string) => new Date(Date.parse(`${day}T12:00:00Z`) + 86_400_000).toISOString().slice(0, 10);

/**
 * What comes after today, by the day on which it begins. A whole day is the same day everywhere, and a moment is in the zone of the
 * phone. What has begun before and still goes on tomorrow stands under tomorrow. What was done is left out.
 */
export function daysAhead({ items }: AheadList, timeZone: string, now: number): { day: string; items: (AheadItem & { at?: string })[] }[] {
  const tomorrow = nextDay(dayIn(timeZone, now)), days = new Map<string, (AheadItem & { at?: string })[]>();
  for (const item of items) {
    if (item.done) continue;
    const from = item.startAt && item.type === "event" ? item.startAt : item.dueAt ?? item.startAt!, dayOf = (when: string) => (item.allDay || !when.includes("T") ? when.slice(0, 10) : dayIn(timeZone, Date.parse(when)));
    const begins = dayOf(from), day = begins >= tomorrow ? begins : item.endAt && dayOf(item.endAt) >= tomorrow && !(!item.allDay && Date.parse(item.endAt) <= startOf(tomorrow, timeZone, now)) ? tomorrow : undefined;
    if (!day) continue;
    days.set(day, [...days.get(day) ?? [], { ...item, ...(!item.allDay && begins === day && { at: from }) }]);
  }
  return [...days].sort(([a], [b]) => (a < b ? -1 : 1)).map(([day, items]) => ({ day, items }));
}

/** The first moment of a day near now. In steps of a quarter of an hour, because no zone changes its clock by less. */
function startOf(day: string, timeZone: string, now: number): number {
  let at = Math.ceil(now / 900_000) * 900_000;
  while (dayIn(timeZone, at) < day) at += 900_000;
  return at;
}
