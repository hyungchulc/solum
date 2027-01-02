/**
 * The arithmetic behind the Timeline calendar popover, ported from Reprise's RepriseCalendarMath
 * (CalendarPopover.swift). It has no Node or DOM dependency: the app and its tests import it directly.
 *
 * A local day is not always 24 hours: on the day a clock changes it can be 23 or 25, and two hours can share
 * one clock time. Hours are kept as intervals of a moment (`start` until `end`), as Calendar.dateInterval(of:)
 * does, so a repeated hour stays two different hours and a skipped one is left out.
 */
import { knownZone, momentOf, wallAt } from "../calendar/recurrence.js";

/** One hour of a local day. On a clock change it can be longer or shorter than an hour. */
export interface CalendarHour {
  /** The first moment of the hour, in milliseconds since 1970. */
  start: number;
  /** The moment the next hour begins. */
  end: number;
}

const HOUR = 3_600_000;
const DAY = 86_400_000;

/** The zone as Intl knows it, or the computer's zone when none was given or it is not a name. */
function zoneOf(timeZone?: string): string {
  const known = timeZone ? knownZone(timeZone) : undefined;
  if (known) return known;
  try { return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC"; } catch { return "UTC"; }
}

/** The time on the wall of a zone at a moment, counted as if it was UTC. */
const wallOf = (at: number, zone: string): Date => new Date(wallAt(at, zone));

/** Whether an hour holds a moment. The end is not a part of it. */
export function hourContains(hour: CalendarHour, at: number): boolean {
  return hour.start <= at && at < hour.end;
}

/** The day of a moment in a zone, as `YYYY-MM-DD`. */
export function dayKey(at: number, zone: string): string {
  return wallOf(at, zone).toISOString().slice(0, 10);
}

/** The first moment of the local day that holds a moment. */
export function dayStartOf(at: number, zone: string): number {
  const wall = wallOf(at, zone);
  return momentOf(Date.UTC(wall.getUTCFullYear(), wall.getUTCMonth(), wall.getUTCDate()), zone);
}

/** The first moment of the local month that holds a moment. */
export function monthOf(at: number, zone: string): number {
  const wall = wallOf(at, zone);
  return momentOf(Date.UTC(wall.getUTCFullYear(), wall.getUTCMonth(), 1), zone);
}

/** Whether two moments are on the same local day. */
export function sameDay(a: number, b: number, zone: string): boolean {
  return dayKey(a, zone) === dayKey(b, zone);
}

/** The minute of the hour on the local clock, 0 to 59. */
export function minuteOf(at: number, zone: string): number {
  return wallOf(at, zone).getUTCMinutes();
}

/** The local weekday of a moment, 0 for Sunday to 6 for Saturday. */
export function weekdayOf(at: number, zone: string): number {
  return wallOf(at, zone).getUTCDay();
}

/** The first moment of the day `days` after the day of a moment (before it, when negative). */
export function shiftDay(at: number, days: number, zone: string): number {
  const wall = wallOf(at, zone);
  return momentOf(Date.UTC(wall.getUTCFullYear(), wall.getUTCMonth(), wall.getUTCDate() + days), zone);
}

/** The first moment of the month `delta` months from the month of a moment. */
export function shiftMonth(month: number, delta: number, zone: string): number {
  const wall = wallOf(month, zone);
  return momentOf(Date.UTC(wall.getUTCFullYear(), wall.getUTCMonth() + delta, 1), zone);
}

/** Whether a day begins after a moment, so nobody can go there yet. */
export function isFutureDay(day: number, now: number, zone: string): boolean {
  return dayStartOf(day, zone) > now;
}

/** The first weekday (0 for Sunday) that a language starts its weeks on. */
export function firstWeekdayOf(locale: string): number {
  try {
    // Newer engines have getWeekInfo; older ones the weekInfo getter. Types of ES2023 know neither.
    const info = new Intl.Locale(locale) as Intl.Locale & { getWeekInfo?: () => { firstDay?: number }; weekInfo?: { firstDay?: number } };
    const week = typeof info.getWeekInfo === "function" ? info.getWeekInfo() : info.weekInfo;
    // Intl counts 1 for Monday to 7 for Sunday; Date counts 0 for Sunday to 6 for Saturday.
    if (week?.firstDay) return week.firstDay % 7;
  } catch { /* An unknown language falls back to Sunday, as English does. */ }
  return 0;
}

/**
 * The 42 days (six weeks) of the month grid that holds a moment, from the first weekday before or on the
 * first of the month. Each is the first moment of a local day.
 */
export function daysInMonth(month: number, zone: string, firstWeekday = 0): number[] {
  const valid = zoneOf(zone);
  const wall = wallOf(month, valid);
  const start = Date.UTC(wall.getUTCFullYear(), wall.getUTCMonth(), 1);
  const offset = (new Date(start).getUTCDay() - firstWeekday + 7) % 7;
  const first = start - offset * DAY;
  return Array.from({ length: 42 }, (_, index) => momentOf(first + index * DAY, valid));
}

/** The first moment after `cursor`, which is at an hour boundary, where the next local hour begins. */
function nextHour(cursor: number, zone: string): number {
  let at = cursor;
  // A clock that moves by 30 minutes lands in the middle of an hour; step on to the next whole one.
  for (let step = 0; step < 4; step++) {
    const wall = wallAt(at, zone);
    const next = at + (Math.floor(wall / HOUR) * HOUR + HOUR - wall);
    if (next <= at) break;
    if (wallAt(next, zone) % HOUR === 0) return next;
    at = next;
  }
  return at + HOUR;
}

/** The hours of the local day that holds a moment, oldest first. A day can have 23, 24 or 25 of them. */
export function hoursOfDay(day: number, zone: string): CalendarHour[] {
  const valid = zoneOf(zone);
  const start = dayStartOf(day, valid);
  const wall = wallOf(start, valid);
  const end = momentOf(Date.UTC(wall.getUTCFullYear(), wall.getUTCMonth(), wall.getUTCDate() + 1), valid);
  const hours: CalendarHour[] = [];
  let cursor = start;
  // At most 25 hours in a day, and a little room for a clock that moves by half an hour.
  for (let guard = 0; guard < 30 && cursor < end; guard++) {
    const next = Math.min(nextHour(cursor, valid), end);
    if (next <= cursor) break;
    hours.push({ start: cursor, end: next });
    cursor = next;
  }
  return hours;
}

/** The hour of the local day that holds a moment, or undefined for a moment that is not in its day. */
export function hourOf(at: number, zone: string): CalendarHour | undefined {
  const valid = zoneOf(zone);
  return hoursOfDay(at, valid).find((hour) => hourContains(hour, at));
}

/** The minutes of an hour that exist on the local clock. A skipped half hour leaves some out. */
export function minutesInHour(hour: CalendarHour, zone: string): number[] {
  const valid = zoneOf(zone);
  const first = minuteOf(hour.start, valid);
  const minutes: number[] = [];
  for (let minute = 0; minute < 60; minute++) {
    const candidate = hour.start + (minute - first) * 60_000;
    if (hourContains(hour, candidate) && minuteOf(candidate, valid) === minute) minutes.push(minute);
  }
  return minutes;
}

/**
 * Moves a moment to another day, keeping the hour, minute and second it had. A time that comes twice takes
 * the first one, and one that is skipped moves on by the length of the change (RFC 5545, as Reprise does).
 */
export function selectDay(day: number, preserving: number, zone: string): number {
  if (sameDay(day, preserving, zone)) return preserving;
  const valid = zoneOf(zone);
  const start = dayStartOf(day, valid);
  const wall = wallOf(start, valid);
  const end = momentOf(Date.UTC(wall.getUTCFullYear(), wall.getUTCMonth(), wall.getUTCDate() + 1), valid);
  const time = wallOf(preserving, valid);
  const wanted = Date.UTC(wall.getUTCFullYear(), wall.getUTCMonth(), wall.getUTCDate(), time.getUTCHours(), time.getUTCMinutes(), time.getUTCSeconds());
  const found = momentOf(wanted, valid);
  return found >= start && found < end ? found : start;
}

/** The moment of a minute in an hour, or the nearest minute of it that exists on the local clock. */
export function selectHour(hour: CalendarHour, minute: number, zone: string): number {
  const valid = zoneOf(zone);
  const first = minuteOf(hour.start, valid);
  let chosen = first, best = Infinity;
  for (const candidate of minutesInHour(hour, valid)) {
    const distance = Math.abs(candidate - minute);
    if (distance < best) { best = distance; chosen = candidate; }
  }
  return hour.start + (chosen - first) * 60_000;
}

/** The first moments of the days that hold captures, for marking days in the grid. */
export function recordedDayStarts(recorded: readonly number[], zone: string): Set<number> {
  const valid = zoneOf(zone);
  return new Set(recorded.map((at) => dayStartOf(at, valid)));
}

/** The starts of the hours that hold captures, for marking hours in the list. */
export function recordedHourStarts(recorded: readonly number[], zone: string): Set<number> {
  const valid = zoneOf(zone);
  const starts = new Set<number>();
  for (const at of recorded) {
    const hour = hourOf(at, valid);
    if (hour) starts.add(hour.start);
  }
  return starts;
}
