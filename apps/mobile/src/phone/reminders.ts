import type { AheadItem, DueItem } from "./due";
import type { PhoneState } from "./phone";

/** What the phone tells by itself at a moment, also without a connection. */
export interface Reminder {
  /** The record. There is one for each at most, and a newer one takes the place of the older one. */
  id: string;
  type: "task" | "event";
  /** Whether the phone may check it off. */
  check: boolean;
  title: string;
  at: number;
  /** The same on the clock, for a whole day: it is at this time wherever the phone is then. */
  clock?: { year: number; month: number; day: number; hour: number; minute: number };
  /** When it is due or begins: a moment, or a day. */
  begins: string;
  /** When the computer has said so. It can have changed there since. */
  known: number;
}

/** iOS keeps the 64 that come first. */
const MOST = 60;

/**
 * The next ones, by what the computer has said last. It decides when each is told, by the times and the calendars that the user has chosen
 * there. What was done here is left out at once.
 */
export function remindersOf({ remind, due, ahead, checked, computer }: Pick<PhoneState, "remind" | "due" | "ahead" | "checked" | "computer">, now: number): Reminder[] {
  if (!remind) return [];
  const next = new Map<string, Reminder>();
  // The newer list last, so that its word counts.
  for (const list of [due, ahead].filter((one) => !!one).sort((a, b) => a.at - b.at)) for (const item of list.items as (DueItem | AheadItem)[]) {
    next.delete(item.id);
    const at = item.tell ? Date.parse(item.tell) : NaN;
    if (!(at > now) || (checked[item.id]?.done ?? ("done" in item && item.done))) continue;
    const parts = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(item.tell!)?.slice(1).map(Number), begins = (item.type === "event" ? item.startAt : item.dueAt) ?? item.startAt ?? item.dueAt;
    if (!begins) continue;
    next.set(item.id, {
      id: item.id, type: item.type, check: item.type === "task" && !!computer?.may.includes("done"), title: item.title, at, begins, known: list.at,
      ...(parts && { clock: { year: parts[0]!, month: parts[1]!, day: parts[2]!, hour: parts[3]!, minute: parts[4]! } }),
    });
  }
  return [...next.values()].sort((a, b) => a.at - b.at).slice(0, MOST);
}

/** Whether what was told about it can go: it was done, or the computer does not have it in its lists any more. */
export function isOver(id: string, { due, ahead, checked }: Pick<PhoneState, "due" | "ahead" | "checked">): boolean {
  if (checked[id]) return checked[id].done;
  const last = [due, ahead].filter((one) => !!one).flatMap(({ items }) => items as (DueItem | AheadItem)[]).filter((item) => item.id === id);
  return !last.length || last.some((item) => "done" in item && item.done);
}
