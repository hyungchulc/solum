import type { IcsDateTime, IcsEvent } from "./ics.js";

const DAY = 86_400_000;
/** Of one repeating event at a time. A daily one has fewer in the whole window. */
const MOST = 400;

/** What Outlook and Exchange call their zones, for the ones that many people live in. An event in another one is not guessed. */
const WINDOWS: Record<string, string> = {
  "Pacific Standard Time": "America/Los_Angeles", "Mountain Standard Time": "America/Denver", "US Mountain Standard Time": "America/Phoenix", "Central Standard Time": "America/Chicago",
  "Eastern Standard Time": "America/New_York", "Atlantic Standard Time": "America/Halifax", "E. South America Standard Time": "America/Sao_Paulo", "Argentina Standard Time": "America/Argentina/Buenos_Aires",
  "GMT Standard Time": "Europe/London", "Greenwich Standard Time": "Atlantic/Reykjavik", "W. Europe Standard Time": "Europe/Berlin", "Romance Standard Time": "Europe/Paris",
  "Central Europe Standard Time": "Europe/Budapest", "Central European Standard Time": "Europe/Warsaw", "E. Europe Standard Time": "Europe/Chisinau", "FLE Standard Time": "Europe/Kiev",
  "GTB Standard Time": "Europe/Bucharest", "Russian Standard Time": "Europe/Moscow", "Turkey Standard Time": "Europe/Istanbul", "Israel Standard Time": "Asia/Jerusalem", "Arabian Standard Time": "Asia/Dubai",
  "India Standard Time": "Asia/Kolkata", "SE Asia Standard Time": "Asia/Bangkok", "China Standard Time": "Asia/Shanghai", "Singapore Standard Time": "Asia/Singapore", "Taipei Standard Time": "Asia/Taipei",
  "Korea Standard Time": "Asia/Seoul", "Tokyo Standard Time": "Asia/Tokyo", "AUS Eastern Standard Time": "Australia/Sydney", "New Zealand Standard Time": "Pacific/Auckland",
};

const clocks = new Map<string, Intl.DateTimeFormat | null>();
function clockOf(zone: string): Intl.DateTimeFormat | null {
  let clock = clocks.get(zone);
  if (clock === undefined) {
    try {
      clock = new Intl.DateTimeFormat("en-US", { timeZone: zone, hourCycle: "h23", era: "short", year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric", second: "numeric" });
    } catch { clock = null; }
    // Names come from outside, so they are not kept without end.
    if (clocks.size > 500) clocks.clear();
    clocks.set(zone, clock);
  }
  return clock;
}

/** The zone that a TZID means, also when a program has put its own name in front, such as `/mozilla.org/20050126_1/Europe/Berlin`. */
export function knownZone(name: string): string | undefined {
  const parts = name.split("/").filter(Boolean);
  return [name, WINDOWS[name], parts.slice(-3).join("/"), parts.slice(-2).join("/")].find((zone) => zone && clockOf(zone));
}

/** How far the clocks of a zone are ahead of UTC at a moment. */
function ahead(zone: string, at: number): number {
  const parts = Object.fromEntries(clockOf(zone)!.formatToParts(at).map(({ type, value }) => [type, value]));
  return Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day), Number(parts.hour), Number(parts.minute), Number(parts.second)) - Math.floor(at / 1000) * 1000;
}

/** The time on the wall at a moment, counted as if it was UTC. */
export const wallAt = (at: number, zone: string): number => at + ahead(zone, at);

/** The moment of a time on the wall, which is counted as if it was UTC. One that comes twice is the first, and one that is skipped is as late after the change as it was meant (RFC 5545, 3.3.5). */
export function momentOf(wall: number, zone: string): number {
  if (zone === "UTC") return wall;
  const before = ahead(zone, wall - DAY), after = ahead(zone, wall + DAY);
  return ahead(zone, wall - before) !== before && ahead(zone, wall - after) === after ? wall - after : wall - before;
}

export const wallOf = ({ value, kind }: IcsDateTime) => Date.parse(kind === "date" ? `${value}T00:00:00Z` : `${value.replace(/:60$/, ":59")}Z`);
export const dayOf = (wall: number) => new Date(wall).toISOString().slice(0, 10);
const WEEK = ["SU", "MO", "TU", "WE", "TH", "FR", "SA"];

interface Rule {
  freq: "DAILY" | "WEEKLY" | "MONTHLY" | "YEARLY"; every: number; count: number; until?: { at: number; utc: boolean };
  days: { nth: number; day: number }[]; monthDays: number[]; months: number[]; places: number[]; weekStart: number;
}

/** Undefined for a rule with a part that Solum does not know. A part that is left out would give wrong days. */
function readRule(text: string): Rule | undefined {
  const parts = new Map<string, string>();
  for (const part of text.toUpperCase().split(";").filter(Boolean)) {
    const [name, value, more] = part.split("=");
    if (!value || more !== undefined || parts.has(name!)) return undefined;
    parts.set(name!, value);
  }
  const take = (name: string) => { const value = parts.get(name); parts.delete(name); return value; };
  const numbers = (name: string, most: number, least = 1) => (take(name)?.split(",") ?? []).map((value) => (/^[+-]?\d{1,3}$/.test(value) && Math.abs(Number(value)) >= least && Math.abs(Number(value)) <= most ? Number(value) : NaN));
  const freq = take("FREQ") as Rule["freq"], every = Number(take("INTERVAL") ?? 1), counted = take("COUNT"), count = counted === undefined ? Infinity : Number(counted), end = take("UNTIL");
  const until = end === undefined ? undefined : /^(\d{4})(\d\d)(\d\d)(?:T(\d\d)(\d\d)(\d\d)(Z)?)?$/.exec(end);
  const days = (take("BYDAY")?.split(",") ?? []).map((value) => { const found = /^([+-]?\d{1,2})?(SU|MO|TU|WE|TH|FR|SA)$/.exec(value); return { nth: found ? Number(found[1] ?? 0) : NaN, day: WEEK.indexOf(found?.[2] ?? "") }; });
  const monthDays = numbers("BYMONTHDAY", 31), months = numbers("BYMONTH", 12), places = numbers("BYSETPOS", 366), weekStart = WEEK.indexOf(take("WKST") ?? "MO");
  if (parts.size || !["DAILY", "WEEKLY", "MONTHLY", "YEARLY"].includes(freq) || !(Number.isInteger(every) && every > 0 && every <= 10_000) || !(count === Infinity || (Number.isInteger(count) && count > 0)) || until === null || weekStart < 0) return undefined;
  if ([...monthDays, ...months, ...places, ...days.map(({ nth }) => nth)].some(Number.isNaN) || months.some((month) => month < 0)) return undefined;
  if (days.some(({ nth }) => nth) && (freq === "DAILY" || freq === "WEEKLY" || (freq === "YEARLY" && monthDays.length))) return undefined;
  if (freq === "WEEKLY" && monthDays.length) return undefined;
  const at = until && Date.UTC(Number(until[1]), Number(until[2]) - 1, Number(until[3]), Number(until[4] ?? 23), Number(until[5] ?? 59), Number(until[6] ?? 59));
  return { freq, every, count, days, monthDays, months, places, weekStart, ...(at !== undefined && { until: { at, utc: !!until![7] } }) };
}

/** The days of one period of the rule, in order. `start` is the day of the first one, and `turn` counts the periods from there. */
function daysOf({ freq, every, days, monthDays, months, places, weekStart }: Rule, start: number, turn: number): number[] {
  const first = new Date(start), year = first.getUTCFullYear(), month = first.getUTCMonth(), weekday = (day: number) => new Date(day).getUTCDay();
  const inMonths = (day: number) => !months.length || months.includes(new Date(day).getUTCMonth() + 1);
  /** The days from `from` up to `to` that the rule names, with "the second Tuesday" counted in there. */
  const among = (from: number, to: number) => {
    const all: number[] = [], length = (to - from) / DAY;
    for (let index = 0; index < length; index++) {
      const day = from + index * DAY, date = new Date(day), last = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 0)).getUTCDate();
      if (monthDays.length && !monthDays.some((wanted) => date.getUTCDate() === (wanted > 0 ? wanted : last + 1 + wanted))) continue;
      if (days.length && !days.some(({ nth, day: wanted }) => wanted === date.getUTCDay() && (!nth || (nth > 0 ? Math.floor(index / 7) + 1 === nth : Math.floor((length - 1 - index) / 7) + 1 === -nth)))) continue;
      if (!days.length && !monthDays.length && date.getUTCDate() !== first.getUTCDate()) continue;
      all.push(day);
    }
    return all;
  };
  const monthAt = (y: number, m: number) => among(Date.UTC(y, m, 1), Date.UTC(y, m + 1, 1));
  let found: number[];
  if (freq === "DAILY") {
    const day = start + turn * every * DAY;
    found = !days.length && !monthDays.length ? [day] : among(day, day + DAY);
  } else if (freq === "WEEKLY") {
    const week = start - ((weekday(start) - weekStart + 7) % 7) * DAY + turn * every * 7 * DAY, wanted = days.length ? days.map(({ day }) => day) : [weekday(start)];
    found = Array.from({ length: 7 }, (_, index) => week + index * DAY).filter((day) => wanted.includes(weekday(day)));
  } else if (freq === "MONTHLY") found = monthAt(year, month + turn * every);
  else {
    const y = year + turn * every, all = months.length ? [...new Set(months)].sort((a, b) => a - b).map((one) => one - 1) : monthDays.length ? [...Array(12).keys()] : [month];
    found = days.length && !months.length && !monthDays.length ? among(Date.UTC(y, 0, 1), Date.UTC(y + 1, 0, 1)) : all.flatMap((one) => monthAt(y, one));
  }
  found = found.filter(inMonths);
  return places.length ? found.filter((_, index) => places.includes(index + 1) || places.includes(index - found.length)) : found;
}

/** When the rule starts, as times on the wall, up to `last`. What is long before `since` is left out where nobody has to count it. */
function* startsOf(rule: Rule, start: number, since: number, last: number): Generator<number> {
  const day = Math.floor(start / DAY) * DAY;
  let count = 1;
  yield start;
  const skipped = rule.count === Infinity ? Math.max(0, Math.floor((since - start) / ({ DAILY: 1, WEEKLY: 7, MONTHLY: 31, YEARLY: 366 }[rule.freq] * rule.every * DAY)) - 1) : 0;
  for (let turn = skipped; turn < skipped + 60_000; turn++) {
    const days = daysOf(rule, day, turn);
    // A month without a 31st has none, so an empty period is not the end.
    for (const one of days) {
      const at = one + start - day;
      if (at <= start) continue;
      if (at > last || ++count > rule.count) return;
      yield at;
    }
    const passed = { DAILY: 1, WEEKLY: 7, MONTHLY: 28, YEARLY: 365 }[rule.freq] * turn * rule.every * DAY;
    if (day + passed > last + 7 * DAY) return;
  }
}

/**
 * When something repeats that is no event, as times on the wall, from `start` on, which is the first. It ends with the rule, or at `last`.
 * Nothing for a rule that Solum does not know.
 */
export function* startsFrom(text: string, start: number, last: number, here: string): Generator<number> {
  const rule = readRule(text);
  if (!rule) return;
  for (const wall of startsOf(rule, start, start, last)) {
    if (rule.until && (rule.until.utc ? momentOf(wall, here) : wall) > rule.until.at) return;
    yield wall;
  }
}

export interface Occurrence {
  event: IcsEvent;
  /** Its day in the zone of the event, as the rule meant it. Empty for an event that does not repeat. It stays when the time of the whole row changes. */
  day: string;
  startAt: string; endAt?: string;
  /** As a number, to compare. */
  starts: number;
  zone?: string;
  /** For one of a row: when the rule meant it, as a time on the wall of the row. One that was moved has another time than that. */
  meant?: number;
}
export interface Window { from: number; to: number }

const LENGTH = /^P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/;
export function lengthOf(duration = ""): number {
  const [, weeks = 0, days = 0, hours = 0, minutes = 0, seconds = 0] = (LENGTH.exec(duration) ?? []).map((part) => Number(part ?? 0));
  return (((weeks * 7 + days) * 24 + hours) * 60 + minutes) * 60_000 + seconds * 1000;
}

const zoneIn = (date: IcsDateTime, here: string) => (date.kind === "date" || date.utc ? "UTC" : date.timeZone === undefined ? here : knownZone(date.timeZone));
/** The zone of an event, its start on the wall and how long it takes. Undefined for a zone that is not known. */
export function spanOf(event: IcsEvent, here: string): { zone: string; wall: number; length: number } | undefined {
  const zone = zoneIn(event.start, here), end = event.end && zoneIn(event.end, here);
  if (!zone || (event.end && !end)) return undefined;
  const wall = wallOf(event.start);
  return { zone, wall, length: event.end ? Math.max(0, event.allDay ? wallOf(event.end) - wall : momentOf(wallOf(event.end), end!) - momentOf(wall, zone)) : event.duration ? lengthOf(event.duration) : event.allDay ? DAY : 0 };
}
/** When a date of a row is, on the wall of that row. */
export function wallIn(date: IcsDateTime, zone: string, here: string): number | undefined {
  const own = zoneIn(date, here);
  return own === undefined ? undefined : date.kind === "date" || own === zone ? wallOf(date) : wallAt(momentOf(wallOf(date), own), zone);
}

/** No zone is further away than this from UTC, with a day to spare. */
const ANY_ZONE = 2 * DAY;
/** An override can be about a day of the row that began before the window and still goes on in it. */
const LONGEST = 40 * DAY;
/** The most that one step of a rule takes, and how many steps can lie between two dates of a rule that has only these parts, such as the 31st or 29 February. */
const STEPS = { DAILY: [1, 1], WEEKLY: [7, 1], MONTHLY: [31, 12], YEARLY: [366, 8] } as const;

/**
 * Whether nothing of an event can be in a window that begins at `from`, or later, seen without its zone and without the others of its UID. It is asked
 * of each event of a calendar that can go back for decades, so it is quick, and false whenever it is not sure. `occurrencesOf` decides then.
 */
export function isOver(event: IcsEvent, from: number): boolean {
  const start = wallOf(event.start), length = Math.max(event.end ? wallOf(event.end) - start : lengthOf(event.duration), event.allDay ? DAY : 0), before = (at: number) => at + length < from - ANY_ZONE;
  if (!before(start) || event.unreadDates) return false;
  // What follows from here on is changed too, and that is nothing that Solum can work out.
  if (event.recurrenceId) return !event.recurrenceRange && wallOf(event.recurrenceId) < from - LONGEST;
  if (event.extraDates?.some((date) => !before(wallOf(date)))) return false;
  if (!event.recurrence) return true;
  const rule = readRule(event.recurrence);
  if (!rule) {
    // Even of a rule that Solum does not know, the end is an end.
    const until = /(?:^|;)UNTIL=(\d{4})(\d\d)(\d\d)/i.exec(event.recurrence);
    return !!until && before(Date.UTC(Number(until[1]), Number(until[2]) - 1, Number(until[3]) + 1));
  }
  if (rule.until) return before(rule.until.at);
  if (rule.count === Infinity || rule.months.length || rule.places.length || (rule.monthDays.length && rule.freq !== "MONTHLY")) return false;
  if (rule.days.length && (rule.freq === "DAILY" || rule.freq === "YEARLY")) return false;
  const [days, gaps] = STEPS[rule.freq];
  return before(start + rule.count * rule.every * days * gaps * DAY);
}

/**
 * Everything of one UID that is in the window: `events` has the event itself and what replaces single occurrences of it. One that does
 * not repeat is in it however far ahead it is. `unclear` says that the zone or the rule is not known. Then nothing is guessed, and what
 * is missing says nothing about what was deleted.
 */
export function occurrencesOf(events: readonly IcsEvent[], { from, to }: Window, here: string): { found: Occurrence[]; unclear: boolean } {
  const found = new Map<string, Occurrence>(), masters = events.filter(({ recurrenceId }) => !recurrenceId).sort((a, b) => (a.sequence ?? 0) - (b.sequence ?? 0)), master = masters.at(-1);
  let unclear = false;
  const zoneOf = (date: IcsDateTime) => zoneIn(date, here);
  const cancelled = ({ status }: IcsEvent) => status?.toUpperCase() === "CANCELLED";
  const place = (event: IcsEvent, day: string, wall: number, zone: string, length: number, meant = wall) => {
    const starts = event.allDay ? wall : momentOf(wall, zone);
    if (starts + length < from) return;
    const last = event.allDay ? dayOf(wall + length - DAY) : undefined;
    found.set(day, {
      event, day, starts, ...(day && { meant }), startAt: event.allDay ? dayOf(wall) : new Date(starts).toISOString(), ...(!event.allDay && { zone }),
      // An end that is a day is the first day after it. What is stored is the last day.
      ...(length > 0 && (event.allDay ? length > DAY && { endAt: last! } : { endAt: new Date(starts + length).toISOString() })),
    });
  };
  const base = master && spanOf(master, here), repeats = !!(master?.recurrence || master?.extraDates || master?.unreadDates);
  /** On which day of the row a date is, seen from where the row is. */
  const placeIn = (date: IcsDateTime) => (base ? wallIn(date, base.zone, here) : zoneOf(date) === undefined ? undefined : wallOf(date));
  const dayIn = (date: IcsDateTime) => { const wall = placeIn(date); return wall === undefined ? undefined : dayOf(wall); };
  if (master && !base) unclear = true;
  else if (master && base && !cancelled(master)) {
    const rule = master.recurrence ? readRule(master.recurrence) : undefined;
    if (!repeats) place(master, "", base.wall, base.zone, base.length);
    else if (master.unreadDates || (master.recurrence && !rule)) {
      unclear = true;
      place(master, dayOf(base.wall), base.wall, base.zone, base.length);
    } else {
      const except = new Set((master.exceptDates ?? []).map(dayIn)), extra = (master.extraDates ?? []).map((date) => (date.kind === master.start.kind && zoneOf(date) ? momentOf(wallOf(date), zoneOf(date)!) : NaN));
      if (except.has(undefined) || extra.some(Number.isNaN)) unclear = true;
      const put = (wall: number) => { if (!except.has(dayOf(wall)) && found.size < MOST) place(master, dayOf(wall), wall, base.zone, base.length); };
      for (const wall of rule ? startsOf(rule, base.wall, from - 2 * DAY - base.length, to + 2 * DAY) : [base.wall]) {
        if (wall + base.length < from - 2 * DAY) continue;
        if ((rule?.until && (rule.until.utc && !master.allDay ? momentOf(wall, base.zone) : wall) > rule.until.at) || momentOf(wall, base.zone) >= to) break;
        put(wall);
      }
      for (const at of extra) if (at < to) put(master.allDay ? at : at + ahead(base.zone, at));
    }
  }
  for (const event of events) {
    if (!event.recurrenceId) continue;
    const day = dayIn(event.recurrenceId), own = spanOf(event, here);
    // It is for all that follow, too, and Solum does not know how they change.
    if (event.recurrenceRange) unclear = true;
    if (!day || !own) { unclear = true; continue; }
    if (master && cancelled(master)) continue;
    found.delete(day);
    if (!cancelled(event) && momentOf(own.wall, own.zone) < to) place(event, day, own.wall, own.zone, own.length, placeIn(event.recurrenceId));
  }
  return { found: [...found.values()], unclear };
}
