import { questionDates } from "@solum/core";

/**
 * The clock of a question that a phone asked (#902). A phone can be in another time zone than the computer, so "now", "today"
 * and "tomorrow" are read on the phone's clock, at the moment the question was written. While #901 owns the shared time-zone
 * helpers of `@solum/core`, this file keeps the small part the daemon needs, so that the two do not wait for each other.
 */

const ZONE = /^[A-Za-z][A-Za-z0-9_+\-/]{0,63}$/;

/** An IANA time zone such as `America/New_York`, and not a number or an offset that `Intl` might also take. */
export function validTimeZone(value: string): boolean {
  if (!ZONE.test(value)) return false;
  try { new Intl.DateTimeFormat("en-US", { timeZone: value }).format(0); return true; } catch { return false; }
}

/** The IANA name of one zone, as `Intl` writes it (`europe/berlin` is `Europe/Berlin`). Undefined when it is not one known zone. */
export function knownTimeZone(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const zone = value.trim();
  if (!zone || !validTimeZone(zone)) return undefined;
  try { return new Intl.DateTimeFormat("en-US", { timeZone: zone }).resolvedOptions().timeZone || zone; } catch { return zone; }
}

/** What a change decision wrote in "zone" (#902): the IANA zone of a place that the message named, or a place whose zone is not one Solum knows. */
export type ChangeZone = { zone: string } | { unknown: string };

/**
 * Reads the "zone" of a change decision (#902). A clear place that the message names, such as "15:00 Berlin time" or
 * "오후 3시 뉴욕 시간", comes as its IANA zone and is used. Anything else ("?", "CET or EST", "Springfield", an
 * offset) is never guessed at: the caller keeps the clock of the question instead and can say by which clock the time
 * went. Undefined when the message named no place.
 */
export function changeZone(value: unknown): ChangeZone | undefined {
  if (value === undefined || value === null) return undefined;
  const zone = knownTimeZone(value);
  if (zone) return { zone };
  const said = typeof value === "string" ? value.trim() : JSON.stringify(value) ?? "";
  return said ? { unknown: said.slice(0, 80) } : undefined;
}

/** What is noted when a place named for a time has no single zone Solum knows: no zone was guessed, and the time was read on the question's own clock. */
export function zoneFallbackNote(asked: string, used: string): string {
  const place = /^[?？]+$/.test(asked) ? "the place named in the question" : `the place "${asked}"`;
  return `No single time zone is known for ${place}, so none was guessed. The time was read on the clock of ${used} instead.`;
}

/** The zone that the computer is in now. */
export function computerZone(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
}

export interface WallClock {
  year: number; month: number; day: number; hour: number; minute: number;
  /** The English name of the weekday. */ weekday: string;
  /** `YYYY-MM-DD` on this clock. */ date: string;
  /** `HH:MM` on this clock. */ time: string;
}

/** The wall clock of a zone at a moment: its date, time and weekday, not the computer's. */
export function wallClock(at: Date | number, timeZone = computerZone()): WallClock {
  const instant = typeof at === "number" ? at : at.getTime();
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-US", { timeZone, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", weekday: "long" }).formatToParts(instant).map(({ type, value }) => [type, value]));
  const year = Number(parts.year), month = Number(parts.month), day = Number(parts.day), hour = Number(parts.hour), minute = Number(parts.minute);
  const two = (value: number) => String(value).padStart(2, "0");
  return { year, month, day, hour, minute, weekday: parts.weekday!, date: `${year}-${two(month)}-${two(day)}`, time: `${two(hour)}:${two(minute)}` };
}

/** How far the clocks of a zone are ahead of UTC at a moment, in milliseconds. */
function ahead(at: number, timeZone: string): number {
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-US", { timeZone, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" }).formatToParts(at).map(({ type, value }) => [type, value]));
  return Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day), Number(parts.hour), Number(parts.minute), Number(parts.second)) - Math.floor(at / 1000) * 1000;
}

/** `UTC+01:00` for a moment in a zone, and `UTC` where the clocks are on UTC. */
function offsetText(at: number, timeZone: string): string {
  const minutes = Math.round(ahead(at, timeZone) / 60_000), part = (value: number) => String(Math.floor(Math.abs(value))).padStart(2, "0");
  return minutes === 0 ? "UTC" : `UTC${minutes < 0 ? "-" : "+"}${part(minutes / 60)}:${part(minutes % 60)}`;
}

/** The zone and its offset at a moment: `Europe/Berlin, UTC+01:00`, or just `UTC`. */
export function zoneWithOffset(at: number, timeZone: string): string {
  const offset = offsetText(at, timeZone);
  return offset === timeZone ? timeZone : `${timeZone}, ${offset}`;
}

/** A name a person reads for a zone: `America/New_York` is New York. */
export function zoneLabel(timeZone: string): string {
  return (timeZone.split("/").filter(Boolean).at(-1) ?? timeZone).replace(/_/g, " ");
}

/**
 * The instant at which the clocks of a zone show this time on the wall, given as milliseconds counted as if UTC. A time that is
 * skipped is read as late after the change as it was meant, and one that comes twice is its first.
 */
export function instantOfWall(wall: number, timeZone: string): number {
  if (timeZone === "UTC") return wall;
  const before = ahead(wall - 86_400_000, timeZone), after = ahead(wall + 86_400_000, timeZone);
  return ahead(wall - before, timeZone) !== before && ahead(wall - after, timeZone) === after ? wall - after : wall - before;
}

const WALL = /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2}))?$/;

/** A local date or date and time, `YYYY-MM-DD` or `YYYY-MM-DDTHH:MM`, read on the clocks of a zone. Undefined if it is not real. */
export function wallInstant(value: string, timeZone: string): Date | undefined {
  const match = WALL.exec(value);
  if (!match || !validTimeZone(timeZone)) return undefined;
  const year = Number(match[1]), month = Number(match[2]), day = Number(match[3]), hour = match[4] === undefined ? 0 : Number(match[4]), minute = match[5] === undefined ? 0 : Number(match[5]);
  if (hour > 23 || minute > 59) return undefined;
  const wall = Date.UTC(year, month - 1, day, hour, minute), check = new Date(wall);
  if (check.getUTCFullYear() !== year || check.getUTCMonth() + 1 !== month || check.getUTCDate() !== day) return undefined;
  return new Date(instantOfWall(wall, timeZone));
}

/** A wall date or time as the change rules write it, read on the clocks of a zone: the instant in ISO, or the day as it is. */
export function momentIn(value: unknown, timeZone: string): string | undefined {
  if (typeof value !== "string") return undefined;
  const time = wallInstant(value, timeZone);
  if (!time) return undefined;
  return value.length === 10 ? value : time.toISOString();
}

/** The wall clock of a zone, as a local `Date` of this computer, so that `questionDates` counts the days of that zone. */
function wallDate(clock: WallClock): Date {
  return new Date(clock.year, clock.month - 1, clock.day, 12);
}

/**
 * Which day, time and weekdays it is on the phone and on the computer at the moment the question was written, and which days the
 * question means on the phone's clock. Only used when the two are in different zones.
 */
export function phoneQuestionFacts(question: string, at: Date | number, timeZone: string, computer = computerZone()): string {
  const instant = typeof at === "number" ? at : at.getTime(), phone = wallClock(instant, timeZone), home = wallClock(instant, computer);
  const dates = questionDates(question, wallDate(phone)).map(({ said, since, until }) => `${JSON.stringify(said)} is ${since === until ? since : `${since} to ${until}`}`);
  const phoneName = zoneLabel(timeZone), homeName = zoneLabel(computer);
  return `On the user's phone it is ${phone.weekday}, ${phone.date}, ${phone.time} (${zoneWithOffset(instant, timeZone)}). On the user's computer at the same moment it is ${home.weekday}, ${home.date}, ${home.time} (${zoneWithOffset(instant, computer)}). "Today", "tomorrow" and every time without a place in the question are read on the phone's clock, in ${timeZone}. When the answer gives such a time, name both clocks: the phone's time in ${phoneName} and the computer's time in parentheses, as "${phone.time} in ${phoneName} (${home.time} at home)". A time that the question gives for a named place ("15:00 Berlin time") is read on the clock of that place. If that place is unknown or could mean more than one time zone, do not guess one: read the time on the phone's clock and say in the answer that it went by that clock.${dates.length ? ` In the question, ${dates.join(", and ")}. Use exactly these days as since and until.` : ""}`;
}

/** The `now` and weekday of the change_record question, on the phone's clock when it named a zone. */
export function changeNow(at: Date | number, timeZone: string): { now: string; weekday: string } {
  const clock = wallClock(at, timeZone);
  return { now: `${clock.date}T${clock.time}`, weekday: clock.weekday };
}
