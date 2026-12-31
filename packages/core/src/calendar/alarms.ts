import { parseDateTime, parseProperty, type IcsAlarm } from "./ics.js";
import { atOf, compact } from "./icsText.js";

export { alarmsIn } from "./alarmTimes.js";

// The alarms of an event or a task, as the calendar has them. Solum shows them, goes by them when it tells what is due, and leaves them in
// the file as they are.

const MINUTE = 60_000;
/** Four weeks before, and a day after: outside of that it is no alarm for this date, such as the one of 1976 that some programs write for none. */
const EARLIEST = 28 * 24 * 60, LATEST = -24 * 60;

/** In minutes before the date, the last one first, as the property `alarms` of a record. Null for none. `start` and `end` are moments, and `date` is what the record counts from. */
export function alarmText(alarms: readonly IcsAlarm[] | undefined, { date, start, end }: { date: number; start: number; end: number }): string | null {
  const minutes = (alarms ?? []).map((one) => Math.round((date - ("at" in one ? atOf(one.at) : (one.of === "end" ? end : start) + one.after)) / MINUTE) + 0).filter((before) => before <= EARLIEST && before >= LATEST);
  return minutes.length ? [...new Set(minutes)].sort((a, b) => a - b).join(", ") : null;
}

/** An alarm at a moment goes along when Solum moves the date, or it would ring for the old one. One that counts from the date does so by itself. */
export function moveAlarms(text: string, component: "VTODO" | "VEVENT", from: number, by: number): string {
  if (!by || !Number.isFinite(from + by)) return text;
  const open: string[] = [];
  return text.replace(/^\ufeff/, "").replace(/\r\n?/g, "\n").split(/\n(?![ \t])/).map((line) => {
    const whole = line.replace(/\n[ \t]/g, ""), name = /^[^:;]*/.exec(whole)![0].trim().toUpperCase();
    if (name === "BEGIN") open.push(whole.slice(whole.indexOf(":") + 1).trim().toUpperCase()); else if (name === "END") open.pop();
    if (name !== "TRIGGER" || open.at(-1) !== "VALARM" || open.at(-2) !== component) return line;
    const prop = parseProperty(whole), at = prop?.params.VALUE?.toUpperCase() === "DATE-TIME" ? parseDateTime(prop) : undefined, moment = at?.utc ? atOf(at) : NaN, before = (from - moment) / MINUTE;
    return before <= EARLIEST && before >= LATEST ? `TRIGGER;VALUE=DATE-TIME:${compact(moment + by)}` : line;
  }).join("\n");
}
