import { momentOf, startsFrom, wallAt } from "./recurrence.js";

// How a task repeats: the rule in words of a choice, the next dates, and what moves when the series moves. The days come from the one
// engine for rules in `recurrence.ts`. The desktop app imports this file too, so nothing here may need Node at run time.

/** What a task holds about its series. It is one field of the record, and goes wherever the record goes. */
export interface TaskRepeat {
  /** An RRULE (RFC 5545). Its COUNT is what is left, with this one. */
  rule: string;
  /** The day, or the day with the time on the wall, that the series means for this one. It stays when only this one is moved. */
  at: string;
  /** The next one counts from the day on which this one was done, and not from `at`. */
  fromDone?: true;
  /** The same for all of one series: the id of its first task. */
  series: string;
  /** What the series has where only this one was changed. */
  keep?: RepeatKept;
  /** When this one was done or skipped, and the task that came after it. */
  closed?: string;
  skipped?: true;
  next?: string;
  /** A list outside of Solum repeats it. Solum shows the rule, and never makes a next one or changes it. */
  elsewhere?: true;
}
export interface RepeatKept { title?: string; body?: string; priority?: "low" | "medium" | "high"; tags?: string[]; properties?: Record<string, unknown> }
/** How somebody says that a task repeats. The rest comes from the task. */
export interface RepeatInput { rule: string; fromDone?: boolean }
/** Whom a change of a repeating task is for: only this one, or this one and all that follow. */
export type RepeatScope = "one" | "series";

export const REPEAT_UNITS = ["day", "week", "month", "year"] as const;
/** The rules that Solum can say in words and change. Every other one stays as it is. */
export interface RepeatPlan {
  unit: typeof REPEAT_UNITS[number];
  every: number;
  /** Of a week. Sunday is 0. */
  days?: number[];
  /** Of a month: a day, the last day, or such as the second Tuesday. `nth` is -1 for the last one. */
  on?: { day: number } | "last" | { nth: number; weekday: number };
  /** Of a year. */
  month?: number; day?: number;
  /** The last day on which it can be, or how many there are with this one. Neither is for ever. */
  until?: string; count?: number;
}

const DAY = 86_400_000, MOST_EVERY = 999, MOST_COUNT = 9999;
const FREQ = { day: "DAILY", week: "WEEKLY", month: "MONTHLY", year: "YEARLY" } as const, WEEK = ["SU", "MO", "TU", "WE", "TH", "FR", "SA"];
const AT = /^(\d{4}-\d\d-\d\d)(T\d\d:\d\d)?$/;

/** A time on the wall, counted as if it was UTC. NaN when it is none. */
const wallOf = (at: string) => {
  const found = AT.exec(at), wall = found ? Date.parse(`${found[1]}${found[2] ?? "T00:00"}:00Z`) : NaN;
  return new Date(wall || 0).toISOString().startsWith(at.slice(0, 10)) ? wall : NaN;
};
const timed = (at: string) => at.length > 10;
const textOf = (wall: number, withTime: boolean) => new Date(wall).toISOString().slice(0, withTime ? 16 : 10);
const weekdayOf = (wall: number) => new Date(wall).getUTCDay();
const lastDayOf = (wall: number) => { const date = new Date(wall); return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 0)).getUTCDate(); };

/**
 * A day that not every month has. As RFC 5545 reads BYMONTHDAY=31, the rent of the 31st would not be due in April at all. Solum means
 * the last day of a shorter month then, and writes it so that every calendar program reads the same: the last of these days.
 */
const dayParts = (day: number) => day <= 28 ? [`BYMONTHDAY=${day}`] : [`BYMONTHDAY=${Array.from({ length: day - 27 }, (_, index) => 28 + index).join(",")}`, "BYSETPOS=-1"];

/** What the place of a date is in its month, when it is to stay such a weekday. The fifth one is the last one, because not every month has a fifth. */
export function weekdayPlace(at: string): { nth: number; weekday: number } {
  const wall = wallOf(at), day = new Date(wall).getUTCDate(), nth = Math.ceil(day / 7);
  return { nth: nth > 4 ? -1 : nth, weekday: weekdayOf(wall) };
}

/** The plan for a task that begins on this day, before the user has said more. */
export function planFrom(unit: RepeatPlan["unit"], at: string): RepeatPlan {
  const date = new Date(wallOf(at));
  return { unit, every: 1, ...(unit === "week" && { days: [date.getUTCDay()] }), ...(unit === "month" && { on: { day: date.getUTCDate() } }), ...(unit === "year" && { month: date.getUTCMonth() + 1, day: date.getUTCDate() }) };
}

/** Undefined for a plan that is none, such as one without a day. A plan that counts from when it was done has only its unit and how many. */
export function ruleOf(plan: RepeatPlan, fromDone = false): string | undefined {
  const { unit, every, days, on, month, day, until, count } = plan, whole = (value: number | undefined, most: number, least = 1) => Number.isInteger(value) && value! >= least && value! <= most;
  if (!REPEAT_UNITS.includes(unit) || !whole(every, MOST_EVERY) || (until !== undefined && (Number.isNaN(wallOf(until)) || timed(until))) || (count !== undefined && (until !== undefined || !whole(count, MOST_COUNT)))) return undefined;
  const parts = [`FREQ=${FREQ[unit]}`, ...(every > 1 ? [`INTERVAL=${every}`] : [])];
  if (!fromDone) {
    if (unit === "week") {
      if (!days?.length || !days.every((one) => whole(one, 6, 0))) return undefined;
      parts.push(`BYDAY=${[1, 2, 3, 4, 5, 6, 0].filter((one) => days.includes(one)).map((one) => WEEK[one]).join(",")}`);
    } else if (unit === "month") {
      if (on === "last") parts.push("BYMONTHDAY=-1");
      else if (on && "day" in on) { if (!whole(on.day, 31)) return undefined; parts.push(...dayParts(on.day)); }
      else if (on && whole(on.weekday, 6, 0) && (on.nth === -1 || whole(on.nth, 4))) parts.push(`BYDAY=${on.nth}${WEEK[on.weekday]}`);
      else return undefined;
    } else if (unit === "year") {
      if (!whole(month, 12) || !whole(day, new Date(Date.UTC(2024, month!, 0)).getUTCDate())) return undefined;
      // Only 29 February is not there each year.
      parts.push(`BYMONTH=${month}`, ...(month === 2 ? dayParts(day!) : [`BYMONTHDAY=${day}`]));
    }
  }
  if (until !== undefined) parts.push(`UNTIL=${until.replaceAll("-", "")}`);
  if (count !== undefined) parts.push(`COUNT=${count}`);
  return parts.join(";");
}

/** What a rule says, in words of the choice. Undefined for one that says more or something else. What it leaves out comes from its first day. */
export function planOf(rule: string, at: string, fromDone = false): RepeatPlan | undefined {
  const wall = wallOf(at), parts = new Map(rule.replace(/^RRULE:/i, "").toUpperCase().split(";").filter(Boolean).map((part) => [part.split("=")[0]!, part.split("=")[1] ?? ""])), take = (name: string) => { const value = parts.get(name); parts.delete(name); return value; };
  const freq = take("FREQ"), unit = REPEAT_UNITS.find((one) => FREQ[one] === freq);
  if (!unit || Number.isNaN(wall)) return undefined;
  const every = take("INTERVAL") ?? "1", end = take("UNTIL"), count = take("COUNT"), byDay = take("BYDAY"), byMonthDay = take("BYMONTHDAY"), byMonth = take("BYMONTH"), place = take("BYSETPOS");
  // With whole weeks between them, it matters on which day a week begins. Solum's weeks begin on Monday, as the ones of a rule that does not say it.
  const weekStart = take("WKST");
  if (parts.size || (weekStart !== undefined && weekStart !== "MO") || !/^\d{1,5}$/.test(every) || (count !== undefined && !/^\d{1,5}$/.test(count))) return undefined;
  // An end in UTC can be the evening before or the morning after, so which day it means is not guessed.
  const until = end === undefined ? undefined : /^(\d{4})(\d\d)(\d\d)(?:T\d{6})?$/.exec(end);
  if (until === null) return undefined;
  const from = planFrom(unit, at), plan: RepeatPlan = { unit, every: Number(every), ...(until && { until: until.slice(1, 4).join("-") }), ...(count !== undefined && { count: Number(count) }) };
  if (fromDone) return byDay || byMonthDay || byMonth || place || !ruleOf(plan, true) ? undefined : plan;
  // One day of a month, or the last of the days from the 28th on: see `dayParts`.
  const dayIn = () => {
    if (byMonthDay === undefined) return place === undefined ? new Date(wall).getUTCDate() : undefined;
    const day = Number(byMonthDay.split(",").at(-1)), [days, last] = dayParts(day);
    return Number.isInteger(day) && day > 0 && (byMonthDay === String(day) ? place === undefined : days === `BYMONTHDAY=${byMonthDay}` && last === `BYSETPOS=${place}`) ? day : undefined;
  };
  if (unit === "day") { if (byDay || byMonthDay || byMonth || place) return undefined; }
  else if (unit === "week") {
    if (byMonthDay || byMonth || place) return undefined;
    plan.days = byDay === undefined ? from.days! : byDay.split(",").map((day) => WEEK.indexOf(day)).sort((a, b) => a - b);
  } else if (unit === "month") {
    if (byMonth) return undefined;
    if (byDay !== undefined) {
      const found = /^([1-4]|-1)(SU|MO|TU|WE|TH|FR|SA)$/.exec(byDay.replace(/^\+/, ""));
      if (!found || byMonthDay || place) return undefined;
      plan.on = { nth: Number(found[1]), weekday: WEEK.indexOf(found[2]!) };
    } else if (byMonthDay === "-1" && place === undefined) plan.on = "last";
    else { const day = dayIn(); if (!day) return undefined; plan.on = { day }; }
  } else {
    const day = dayIn();
    if (byDay || !day || (byMonth !== undefined && !/^\d{1,2}$/.test(byMonth))) return undefined;
    Object.assign(plan, { month: byMonth === undefined ? from.month : Number(byMonth), day });
  }
  return ruleOf(plan) ? plan : undefined;
}

/** A rule as Solum keeps it, or undefined for one that it cannot say in words. */
export const ownRule = (rule: string, at: string, fromDone = false): string | undefined => { const plan = planOf(rule, at, fromDone); return plan && ruleOf(plan, fromDone); };

/** The deadline of a task as a day, or a day with the time on the wall of this zone. */
export function atOfDue(dueAt: string, zone: string): string {
  if (/^\d{4}-\d\d-\d\d$/.test(dueAt)) return dueAt;
  return textOf(wallAt(Date.parse(dueAt), zone), true);
}
/** The other way round. In spring, a time that is skipped is as late after the change as it was meant, and in autumn the first of two counts. */
export const dueOfAt = (at: string, zone: string): string => (timed(at) ? new Date(momentOf(wallOf(at), zone)).toISOString() : at);

export interface NextOne { at: string; rule: string }
type Series = Pick<TaskRepeat, "rule" | "at" | "fromDone">;

/**
 * What comes after this one, when it is over at `now`. Never one that has passed as well: a day counts until its end, and a time until it
 * comes. So whoever has missed three months has one task, and one more after it. Undefined when the series ends.
 */
export function nextOf({ rule, at, fromDone }: Series, now: number, zone: string): NextOne | undefined {
  const start = wallOf(at), withTime = timed(at), today = Math.floor(wallAt(now, zone) / DAY) * DAY;
  if (Number.isNaN(start)) return undefined;
  if (fromDone) {
    const plan = planOf(rule, at, true);
    if (!plan || plan.count === 1) return undefined;
    const { until, count, ...rest } = plan, base = textOf(today + (start - Math.floor(start / DAY) * DAY), withTime), from = wallOf(base);
    const steps = startsFrom(ruleOf({ ...planFrom(plan.unit, base), every: plan.every })!, from, from + (plan.every + 1) * 366 * DAY, zone);
    steps.next();
    const next = steps.next().value as number | undefined;
    if (next === undefined || (until && textOf(next, false) > until)) return undefined;
    return { at: textOf(next, withTime), rule: ruleOf({ ...rest, ...(until && { until }), ...(count && { count: count - 1 }) }, true)! };
  }
  const every = Number(/INTERVAL=(\d+)/i.exec(rule)?.[1] ?? 1);
  let index = 0;
  // Far enough for the next 29 February. A rule that never comes again has an end all the same.
  for (const wall of startsFrom(rule, start, Math.max(start, today) + (every + 1) * 8 * 366 * DAY, zone)) {
    if (index++ === 0 || (withTime ? momentOf(wall, zone) <= now : wall <= today)) continue;
    // Counted from there on, so that what is left of a number is what the next one says.
    return { at: textOf(wall, withTime), rule: rule.replace(/COUNT=(\d+)/i, (_, count: string) => `COUNT=${Number(count) - index + 1}`) };
  }
  return undefined;
}

/** The dates after this one, as they come when each is done on its day. An overdue one counts as done now. */
export function comingUp(series: Series, most: number, now: number, zone: string): string[] {
  const dates: string[] = [];
  for (let one: Series = series, at = now; dates.length < most;) {
    const due = momentOf(wallOf(one.at), zone), next = nextOf(one, at = Math.max(at, due), zone);
    if (!next) break;
    dates.push(next.at);
    one = { ...one, ...next };
  }
  return dates;
}

/** Whether another one of the series has passed since this one was due. Then it stands for all of them. */
export function hasMissed(repeat: Pick<TaskRepeat, "rule" | "at" | "fromDone" | "elsewhere">, now: number, zone: string): boolean {
  if (repeat.fromDone || repeat.elsewhere) return false;
  const due = momentOf(wallOf(repeat.at), zone), next = nextOf(repeat, due, zone);
  return !!next && momentOf(wallOf(next.at), zone) + (timed(next.at) ? 0 : DAY) <= now;
}

/** The series on another day from this one on. What the rule says about the old day, it says about the new one then. Undefined when the rule is not one of Solum's. */
export function movedSeries({ rule, at, fromDone }: Series, to: string): NextOne | undefined {
  const plan = planOf(rule, at, fromDone);
  if (!plan) return undefined;
  const wall = wallOf(to), date = new Date(wall), { on } = plan;
  if (!fromDone && to.slice(0, 10) !== at.slice(0, 10)) {
    if (plan.unit === "week") plan.days = [...new Set([...plan.days!.filter((day) => day !== weekdayOf(wallOf(at))), weekdayOf(wall)])];
    else if (plan.unit === "month") plan.on = on && on !== "last" && "nth" in on ? weekdayPlace(to) : on === "last" && date.getUTCDate() === lastDayOf(wall) ? "last" : { day: date.getUTCDate() };
    else if (plan.unit === "year") Object.assign(plan, { month: date.getUTCMonth() + 1, day: date.getUTCDate() });
  }
  return { at: to, rule: ruleOf(plan, fromDone)! };
}

/** What came in from a file or over the network, when it is the field of a repeating task. */
export function readRepeat(value: unknown): TaskRepeat | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  const { rule, at, fromDone, series, keep, closed, skipped, next, elsewhere } = value as Record<string, unknown>, text = (one: unknown, most: number): one is string => typeof one === "string" && !!one && one.length <= most;
  if (!text(rule, 4096) || !/^FREQ=/i.test(rule) || !text(at, 16) || Number.isNaN(wallOf(at)) || !text(series, 500)) return undefined;
  const { title, body, priority, tags, properties } = (typeof keep === "object" && keep !== null ? keep : {}) as Record<string, unknown>;
  const kept: RepeatKept = {
    ...(typeof title === "string" && title.trim() && { title }), ...(typeof body === "string" && { body }), ...((priority === "low" || priority === "medium" || priority === "high") && { priority }),
    ...(Array.isArray(tags) && tags.every((tag) => typeof tag === "string") && { tags: tags as string[] }), ...(typeof properties === "object" && properties !== null && !Array.isArray(properties) && { properties: properties as Record<string, unknown> }),
  };
  return {
    rule, at, ...(fromDone === true && { fromDone }), series, ...(Object.keys(kept).length && { keep: kept }),
    ...(text(closed, 40) && !Number.isNaN(Date.parse(closed)) && { closed }), ...(skipped === true && { skipped }), ...(text(next, 500) && { next }), ...(elsewhere === true && { elsewhere }),
  };
}
