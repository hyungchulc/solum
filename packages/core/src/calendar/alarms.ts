import { parseDateTime, parseIcs, parseProperty, type IcsAlarm, type IcsTodo } from "./ics.js";
import { atOf, compact, fold, zoneOf } from "./icsText.js";
import { momentOf, spanOf, type Occurrence } from "./recurrence.js";

export { alarmList, alarmsIn } from "./alarmTimes.js";

// The alarms of an event or a task, as the calendar has them. Solum shows them and goes by them when it tells what is due. It leaves them in the file as they are,
// until the user chooses another one in Solum.

const MINUTE = 60_000;
/** Four weeks before, and a day after: outside of that it is no alarm for this date, such as the one of 1976 that some programs write for none. */
const EARLIEST = 28 * 24 * 60, LATEST = -24 * 60;

/** In minutes before the date, the last one first, as the property `alarms` of a record. Null for none. `start` and `end` are moments, and `date` is what the record counts from. */
export function alarmText(alarms: readonly IcsAlarm[] | undefined, { date, start, end }: { date: number; start: number; end: number }): string | null {
  const minutes = (alarms ?? []).map((one) => Math.round((date - ("at" in one ? atOf(one.at) : (one.of === "end" ? end : start) + one.after)) / MINUTE) + 0).filter((before) => before <= EARLIEST && before >= LATEST);
  return minutes.length ? [...new Set(minutes)].sort((a, b) => a - b).join(", ") : null;
}

const DAY = 86_400_000;
/** Those of one event. A day begins when it does on this computer. An alarm at a moment is about the first one of a row, and says nothing of the others. */
export function ringsOf({ event, starts, endAt, meant }: Occurrence, here: string): string | null {
  const start = event.allDay ? momentOf(starts, here) : starts, end = endAt === undefined ? start + (event.allDay ? DAY : 0) : event.allDay ? momentOf(Date.parse(endAt) + DAY, here) : Date.parse(endAt);
  return alarmText(meant !== undefined && !event.recurrenceId ? event.alarms?.filter((one) => !("at" in one)) : event.alarms, { date: start, start, end });
}
/** Those of a task, which count from when it is due. Null without such a date, or in a zone that is not known. */
export function ringsOfTask({ due, start: begins, alarms }: Pick<IcsTodo, "due" | "start" | "alarms">, here: string): string | null {
  const moment = (date: NonNullable<IcsTodo["due"]>) => { const zone = date.kind === "date" ? here : zoneOf(date, here); return zone === undefined ? NaN : momentOf(atOf(date), zone); };
  const date = due ? moment(due) : NaN, start = begins ? moment(begins) : date;
  return Number.isNaN(date) || Number.isNaN(start) ? null : alarmText(alarms, { date, start, end: date });
}

/**
 * The text with these alarms, in minutes before its date, in place of those that Solum shows. One that is there already for the same time stays just as it is, with its
 * sound, and so does everything that Solum does not show, such as a mail or a place. `text` has one event or task, with or without the calendar around it.
 */
export function setAlarms(text: string, component: "VTODO" | "VEVENT", wanted: readonly number[], here: string): string {
  const before: string[] = [], own: string[] = [], after: string[] = [], blocks: string[][] = [];
  let block: string[] | undefined, inside = false;
  for (const line of text.replace(/^\ufeff/, "").replace(/\r\n?/g, "\n").split(/\n(?![ \t])/)) {
    const mark = line.replace(/\n[ \t]/g, "").trim().toUpperCase();
    if (inside && mark === "BEGIN:VALARM") block = [];
    if (block) { block.push(line); if (mark === "END:VALARM") { blocks.push(block); block = undefined; } continue; }
    if (mark === `BEGIN:${component}` && !own.length) inside = true;
    if (inside && mark === `END:${component}`) { inside = false; after.push(line); continue; }
    (inside ? own : own.length ? after : before).push(line);
  }
  const minutes = (lines: readonly string[]): number[] => {
    const { events: [event], todos: [todo] } = parseIcs(["BEGIN:VCALENDAR", "VERSION:2.0", ...own, ...lines, `END:${component}`, "END:VCALENDAR"].join("\r\n")), span = event && spanOf(event, here);
    if (todo) return alarmsOf(ringsOfTask(todo, here));
    if (!event || !span) return [];
    const starts = event.allDay ? span.wall : momentOf(span.wall, span.zone), endAt = event.allDay ? new Date(span.wall + span.length - DAY).toISOString().slice(0, 10) : new Date(starts + span.length).toISOString();
    return alarmsOf(ringsOf({ event, day: "", startAt: "", starts, endAt, ...((event.recurrence || event.extraDates) && { meant: span.wall }) }, here));
  };
  const there = blocks.map((lines) => ({ lines, at: minutes(lines)[0] })), kept = there.filter(({ at }) => at === undefined || wanted.includes(at)), words = /^SUMMARY[^:]*:([^]*)$/im.exec(own.find((line) => /^SUMMARY[;:]/i.test(line))?.replace(/\n[ \t]/g, "") ?? "")?.[1] || "-";
  // A task counts from when it is due, which is its end. It does not have to have a start.
  const made = [...new Set(wanted)].filter((at) => !kept.some((one) => one.at === at)).map((at) => ["BEGIN:VALARM", "ACTION:DISPLAY", fold(`DESCRIPTION:${words}`), `TRIGGER${component === "VTODO" ? ";RELATED=END" : ""}:${at > 0 ? "-" : ""}PT${at ? `${Math.abs(at)}M` : "0S"}`, "END:VALARM"]);
  return [...before, ...own, ...kept.flatMap(({ lines }) => lines), ...made.flat(), ...after].join("\n").replace(/\r?\n/g, "\r\n");
}
const alarmsOf = (text: string | null) => (text ? text.split(", ").map(Number) : []);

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
