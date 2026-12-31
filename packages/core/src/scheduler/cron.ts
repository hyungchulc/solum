import { told } from "../texts.js";
import { windowsZoneFollower } from "./windowsZone.js";

/** A five-field cron schedule: minute, hour, day of month, month, day of week. */
interface Cron {
  minutes: number[];
  hours: number[];
  /** Takes the day as midnight in UTC. */
  matchesDay(date: Date): boolean;
}

const FIELDS = [
  { name: "minute", min: 0, max: 59 },
  { name: "hour", min: 0, max: 23 },
  { name: "day of month", min: 1, max: 31 },
  { name: "month", min: 1, max: 12 },
  { name: "day of week", min: 0, max: 7 }, // 0 and 7 are both Sunday.
];
// Covers "0 0 29 2 *", including the eight years without a leap day around a year such as 2100.
const SEARCH_DAYS = 366 * 9;
const DAY = 86_400_000;

function parseField(text: string, { name, min, max }: (typeof FIELDS)[number]): Set<number> {
  const values = new Set<number>();
  for (const part of text.split(",")) {
    const match = /^(?:\*|(\d+)(?:-(\d+))?)(?:\/(\d+))?$/.exec(part);
    const from = match?.[1] === undefined ? min : Number(match[1]);
    // "5/15" means from 5 to the end, as in other cron implementations.
    const to = match?.[2] !== undefined ? Number(match[2]) : match?.[1] === undefined || match[3] ? max : from;
    const step = match?.[3] === undefined ? 1 : Number(match[3]);
    if (!match || from < min || to > max || from > to || step < 1) {
      throw told(TypeError, "Invalid schedule: \"{part}\" is not a valid {field}.", { part, field: name });
    }
    for (let value = from; value <= to; value += step) values.add(value);
  }
  return values;
}

export function parseCron(schedule: string): Cron {
  const fields = schedule.trim().split(/\s+/);
  if (fields.length !== FIELDS.length) {
    throw told(TypeError, "Invalid schedule: expected minute, hour, day of month, month and day of week.");
  }
  const [minutes, hours, days, months, weekdays] = fields.map((field, i) => parseField(field, FIELDS[i]!)) as
    [Set<number>, Set<number>, Set<number>, Set<number>, Set<number>];
  if (weekdays.has(7)) weekdays.add(0);
  // When both day fields are restricted, cron runs on days that match either.
  const either = !fields[2]!.startsWith("*") && !fields[4]!.startsWith("*");
  return {
    minutes: [...minutes],
    hours: [...hours],
    matchesDay(date) {
      const day = days.has(date.getUTCDate());
      const weekday = weekdays.has(date.getUTCDay());
      return months.has(date.getUTCMonth() + 1) && (either ? day || weekday : day && weekday);
    },
  };
}

/** Up to this many times without a run are counted. Nobody needs the number for a job that runs every minute. */
export const MOST_MISSED = 20;

/** How far a zone is ahead of UTC at a moment, in milliseconds. */
type Offset = (time: number) => number;

/** Made when it is first needed, which is never on macOS and Linux. */
let askWindows: (() => Promise<void>) | undefined;

/**
 * Node looks up the zone of this computer once and keeps it, also when the computer has travelled or was set to another one since.
 * Taking the variable away, even one that is not there, makes it look again. One that is set stays, because it is a choice.
 * On Windows Node never looks again, so Solum asks Windows itself. Only there it takes a moment, and gives something to wait for.
 */
export function followTimeZone(platform: NodeJS.Platform = process.platform): Promise<void> | undefined {
  if (process.env.TZ !== undefined) return undefined;
  if (platform === "win32") return (askWindows ??= windowsZoneFollower())();
  delete process.env.TZ;
  return undefined;
}

const machineOffset: Offset = (time) => -new Date(time).getTimezoneOffset() * 60_000;

/** Throws for a zone that this computer does not know. */
export function zoneOffset(timeZone: string): Offset {
  const format = new Intl.DateTimeFormat("en-US", {
    timeZone, hourCycle: "h23", year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric", second: "numeric",
  });
  return (time) => {
    const part = Object.fromEntries(format.formatToParts(time).map(({ type, value }) => [type, Number(value)]));
    const there = Date.UTC(part.year!, part.month! - 1, part.day!, part.hour!, part.minute!, part.second!);
    return there - Math.floor(time / 1000) * 1000;
  };
}

const offsetIn = (timeZone: string): Offset => timeZone ? zoneOffset(timeZone) : machineOffset;

/** The day that it is there at a moment, such as "2026-12-30". No zone means the machine's. */
export const dayIn = (timeZone: string, now: Date) => new Date(now.getTime() + offsetIn(timeZone)(now.getTime())).toISOString().slice(0, 10);

/** `local` is a date and time in the zone, written as if it were UTC. */
function toMoment(local: number, offset: Offset): number {
  const before = offset(local - DAY);
  const possible = [before, offset(local + DAY)].filter((ahead) => offset(local - ahead) === ahead).map((ahead) => local - ahead);
  // A time that occurs twice counts once. One skipped by a clock change moves past the gap, so a 2:30 job still runs that night.
  return possible.length ? Math.min(...possible) : local - before;
}

/** In place of a cron schedule: a single time, by the clock of the zone, such as "@once 2026-12-31T08:00". */
const ONCE = /^@once (\d{4}-\d{2}-\d{2})T([01]\d|2[0-3]):([0-5]\d)$/;
export const isOnce = (schedule: string) => schedule.startsWith("@once ");

/** The time of a single run, written as if it were UTC. Throws for a day that is not in the calendar. */
export function parseOnce(schedule: string): number {
  const [, day, hour, minute] = ONCE.exec(schedule) ?? [], at = Date.parse(`${day}T${hour}:${minute}:00.000Z`);
  // JavaScript turns February 30 into March 2.
  if (!day || Number.isNaN(at) || !new Date(at).toISOString().startsWith(day)) throw told(TypeError, "Choose a day and a time for the single run.");
  return at;
}

function search(schedule: string, now: Date, step: 1 | -1, timeZone: string): Date | null {
  if (isOnce(schedule)) {
    const slot = toMoment(parseOnce(schedule), offsetIn(timeZone));
    return (step === 1 ? slot > now.getTime() : slot <= now.getTime()) ? new Date(slot) : null;
  }
  const { hours, minutes, matchesDay } = parseCron(schedule);
  const offset = offsetIn(timeZone);
  const time = now.getTime();
  const today = Math.floor((time + offset(time)) / DAY) * DAY;
  for (let days = 0; days <= SEARCH_DAYS; days++) {
    const day = today + days * step * DAY;
    if (!matchesDay(new Date(day))) continue;
    const slots = hours.flatMap((hour) => minutes.map((minute) => toMoment(day + hour * 3_600_000 + minute * 60_000, offset)))
      .filter((slot) => (step === 1 ? slot > time : slot <= time));
    if (slots.length) return new Date(step === 1 ? Math.min(...slots) : Math.max(...slots));
  }
  return null;
}

/** The latest scheduled time at or before `now`, or null for a date that never comes, such as February 30. No zone means the machine's. */
export const previousSlot = (schedule: string, now: Date, timeZone = "") => search(schedule, now, -1, timeZone);

/** The first scheduled time after `now`. */
export const nextSlot = (schedule: string, now: Date, timeZone = "") => search(schedule, now, 1, timeZone);
