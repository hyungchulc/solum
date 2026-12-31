export interface DueItem { id: string; type: "task" | "event"; title: string; dueAt?: string; startAt?: string; overdue: boolean; lastRead?: string }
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
