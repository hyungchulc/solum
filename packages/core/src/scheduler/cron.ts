/** A five-field cron schedule: minute, hour, day of month, month, day of week. Times are in the machine's zone. */
interface Cron {
  minutes: number[];
  hours: number[];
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

function parseField(text: string, { name, min, max }: (typeof FIELDS)[number]): Set<number> {
  const values = new Set<number>();
  for (const part of text.split(",")) {
    const match = /^(?:\*|(\d+)(?:-(\d+))?)(?:\/(\d+))?$/.exec(part);
    const from = match?.[1] === undefined ? min : Number(match[1]);
    // "5/15" means from 5 to the end, as in other cron implementations.
    const to = match?.[2] !== undefined ? Number(match[2]) : match?.[1] === undefined || match[3] ? max : from;
    const step = match?.[3] === undefined ? 1 : Number(match[3]);
    if (!match || from < min || to > max || from > to || step < 1) {
      throw new TypeError(`Invalid schedule: "${part}" is not a valid ${name}.`);
    }
    for (let value = from; value <= to; value += step) values.add(value);
  }
  return values;
}

export function parseCron(schedule: string): Cron {
  const fields = schedule.trim().split(/\s+/);
  if (fields.length !== FIELDS.length) {
    throw new TypeError("Invalid schedule: expected minute, hour, day of month, month and day of week.");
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
      const day = days.has(date.getDate());
      const weekday = weekdays.has(date.getDay());
      return months.has(date.getMonth() + 1) && (either ? day || weekday : day && weekday);
    },
  };
}

/**
 * Times on the day `offset` days from `now`. A time skipped by a clock change moves past the gap, so a 2:30 job still
 * runs that night. A time that occurs twice counts once.
 */
function slotsOn({ minutes, hours, matchesDay }: Cron, now: Date, offset: number): number[] {
  const at = (hour: number, minute: number) =>
    new Date(now.getFullYear(), now.getMonth(), now.getDate() + offset, hour, minute);
  return matchesDay(at(12, 0)) ? hours.flatMap((hour) => minutes.map((minute) => at(hour, minute).getTime())) : [];
}

function search(schedule: string, now: Date, step: 1 | -1): Date | null {
  const cron = parseCron(schedule);
  const time = now.getTime();
  for (let days = 0; days <= SEARCH_DAYS; days++) {
    const slots = slotsOn(cron, now, days * step).filter((slot) => (step === 1 ? slot > time : slot <= time));
    if (slots.length) return new Date(step === 1 ? Math.min(...slots) : Math.max(...slots));
  }
  return null;
}

/** The latest scheduled time at or before `now`, or null for a date that never comes, such as February 30. */
export const previousSlot = (schedule: string, now: Date) => search(schedule, now, -1);

/** The first scheduled time after `now`. */
export const nextSlot = (schedule: string, now: Date) => search(schedule, now, 1);
