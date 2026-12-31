import { alarmsIn, ringsOf, setAlarms } from "./alarms.js";
import type { IcsCalendar, IcsDateTime, IcsEvent } from "./ics.js";
import { parseIcs, parseProperty, unescapeText } from "./ics.js";
import { MOST, times } from "./events.js";
import { compact, edit, escapeText, utc } from "./icsText.js";
import { dayOf, momentOf, occurrencesOf, spanOf, startsFrom, wallAt, wallIn, type Occurrence } from "./recurrence.js";

// What a person changes in an event that repeats or has guests, as the text of its file. Nothing here asks a server or the database. Each
// result is worked out a second time, from the dates that it is to have, and is only one when both come to the same. So a rule that Solum
// cannot move without losing a date is left as it is.

const DAY = 86_400_000;
/** So far around the day that was changed, both ways are compared. A row has at most 400 dates in it. */
const BEFORE = 120 * DAY, AFTER = 240 * DAY;
const WEEK = ["SU", "MO", "TU", "WE", "TH", "FR", "SA"];

/** Whom a change counts for: this one time, this one and those that follow, or all of them. One that does not repeat is all there is. */
export type RowScope = "one" | "following" | "all";
/** What is to be there. An empty text takes it away. `when` is as in `EventFields`: a start, or a start and an end with a slash between. */
export interface RowPatch { title?: string; notes?: string; location?: string; when?: string; /** Minutes before it, as in `EventFields`. */ alarms?: string }
export interface RowChange { op: "edit" | "delete"; scope: RowScope; /** Which one of the row it was done to. Empty for one that does not repeat. */ day: string; patch: RowPatch }
/** Somebody who can get a message about a change, as the file names them. */
export interface Guest { name?: string; address: string; organizer?: true }

/** A file with one event in it, with all that replaces single times of it, that can be changed when the person says so. */
export interface OpenFile { uid: string; events: readonly IcsEvent[]; master: IcsEvent; /** The text, with each event as a piece of its own. */ parts: readonly string[]; /** Where each event is in `parts`. */ at: readonly number[]; repeats: boolean; guests: Guest[] }
export type RowResult =
  /** It is so there already. */
  | "same"
  /** This time of the row is not there any more. */
  | "gone"
  /** The rule cannot be changed like this, or a date would get lost. */
  | "cannot"
  | {
    /** Missing when nothing is left, and the file goes. */
    text?: string;
    /** The second half of a row that was split. It is an event of its own. */
    made?: { uid: string; text: string };
    /** Which one of the row the record of this day is from now on. */
    moved: (day: string) => { uid: string; day: string };
  };

const logical = (text: string) => text.replace(/^\ufeff/, "").replace(/\r\n?/g, "\n").split(/\n(?![ \t])/).filter((line) => line.trim());
const unfolded = (line: string) => line.replace(/\n[ \t]/g, "");

/** Everybody in the file, once. An alarm that sends a mail counts too. */
export function guestsIn(text: string): Guest[] {
  const found = new Map<string, Guest>();
  for (const line of logical(text)) {
    if (!/^(?:ATTENDEE|ORGANIZER)[;:]/i.test(line)) continue;
    const prop = parseProperty(unfolded(line)), address = unescapeText(prop?.value.trim() ?? "").replace(/^mailto:/i, "").slice(0, 300) || "?", name = prop?.params.CN?.replace(/\p{C}/gu, "").trim().slice(0, 100), key = address.toLowerCase();
    const organizer = prop?.name === "ORGANIZER" || found.get(key)?.organizer;
    found.set(key, { address: address.replace(/\p{C}/gu, ""), ...((name || found.get(key)?.name) && { name: name || found.get(key)!.name }), ...(organizer && { organizer: true as const }) });
  }
  return [...found.values()].sort((a, b) => Number(!!b.organizer) - Number(!!a.organizer) || (a.address < b.address ? -1 : 1));
}

/** Undefined for what Solum does not understand in full. Then it changes nothing there, whatever is asked. */
export function openFile(file: IcsCalendar, text: string): OpenFile | undefined {
  const { events } = file, masters = events.filter(({ recurrenceId }) => !recurrenceId), [master] = masters, lines = logical(text).map(unfolded);
  if (!master?.uid || masters.length > 1 || file.skippedEvents || file.todos.length || file.skippedTodos || events.some(({ uid, recurrenceRange, unreadDates }) => uid !== master.uid || recurrenceRange || unreadDates)) return undefined;
  if (lines.some((line) => /^(?:METHOD|EXRULE)[;:]/i.test(line) || /^BEGIN:(?!(?:VCALENDAR|VTIMEZONE|STANDARD|DAYLIGHT|VEVENT|VALARM)\s*$)/i.test(line))) return undefined;
  for (const { status, recurrenceId, summary, description = "", location = "" } of events) {
    const said = status?.toUpperCase();
    if (said && said !== "CONFIRMED" && said !== "TENTATIVE" && !(recurrenceId && said === "CANCELLED")) return undefined;
    if (summary.length >= MOST.title || description.length >= MOST.notes || location.length >= MOST.location) return undefined;
  }
  const parts: string[][] = [[]], at: number[] = [];
  for (const line of logical(text)) {
    const mark = unfolded(line).trim().toUpperCase();
    if (mark === "BEGIN:VEVENT") at.push(parts.push([]) - 1);
    parts.at(-1)!.push(line);
    if (mark === "END:VEVENT") parts.push([]);
  }
  return at.length !== events.length ? undefined : { uid: master.uid, events, master, parts: parts.map((part) => part.join("\n")), at, repeats: !!(master.recurrence || master.extraDates || events.length > 1), guests: guestsIn(text) };
}
const joined = (parts: readonly string[]) => `${parts.filter(Boolean).join("\n").replace(/\r?\n/g, "\r\n")}\r\n`;

/** A rule in one form, because a server can put its parts into another order or leave out what is so anyway. */
const ruleForm = (rule = "") => rule.toUpperCase().split(";").filter((part) => part && part !== "INTERVAL=1" && part !== "WKST=MO").map((part) => { const [name, value = ""] = part.split("="); return `${name}=${value.split(",").sort().join()}`; }).sort().join(";");
export const sameRule = (a: string | undefined, b: string | undefined) => ruleForm(a) === ruleForm(b);
/** Alarms in whatever order they stand. */
export const alarmForm = (alarms: IcsEvent["alarms"] = []) => alarms.map((one) => JSON.stringify(one)).sort().join();
/** The same events, whatever a server has done to the lines. When they were changed last is no difference. */
export function sameFile(a: string, b: string): boolean {
  const dates = (all: readonly IcsDateTime[] | undefined) => [...new Set(all?.map(({ value, utc, timeZone }) => `${value}${utc ? "Z" : ` ${timeZone ?? ""}`}`))].sort();
  const form = (text: string) => { try { return JSON.stringify(parseIcs(text).events.map(({ modified: _, sequence: __, recurrence, exceptDates, extraDates, alarms, ...event }) => ({ ...event, alarms: alarmForm(alarms), rule: ruleForm(recurrence), except: dates(exceptDates), extra: dates(extraDates) })).sort((x, y) => ((x.recurrenceId?.value ?? "") < (y.recurrenceId?.value ?? "") ? -1 : 1))); } catch { return undefined; } };
  const one = form(a);
  return one !== undefined && one === form(b);
}

/** An earlier text as a new version of the file, so that no program takes it for an old one. `over` is what it replaces. */
export function asNewer(text: string, over: string | undefined, now: number): string {
  const numbers = [text, over ?? ""].flatMap((one) => [...one.matchAll(/^SEQUENCE:(\d{1,10})\s*$/gim)].map((found) => Number(found[1]))), next = numbers.length ? Math.min(Math.max(...numbers) + 1, 2_147_483_647) : undefined;
  const parts: string[][] = [[]];
  for (const line of logical(text)) { if (/^BEGIN:VEVENT\s*$/i.test(line)) parts.push([]); parts.at(-1)!.push(line); if (/^END:VEVENT\s*$/i.test(line)) parts.push([]); }
  return joined(parts.map((part) => (/^BEGIN:VEVENT/i.test(part[0] ?? "") ? trimmed(edit(part.join("\n"), "VEVENT", { "LAST-MODIFIED": `LAST-MODIFIED:${utc(now)}`, DTSTAMP: `DTSTAMP:${utc(now)}`, ...(next !== undefined && { SEQUENCE: `SEQUENCE:${next}` }) })) : part.join("\n"))));
}
const trimmed = (text: string) => text.replace(/\r\n$/, "");

/** A time on the wall of the row, written as the row writes its own start. */
function wallLine(name: string, as: IcsDateTime, wall: number): string {
  if (as.kind === "date") return `${name};VALUE=DATE:${compact(wall).slice(0, 8)}`;
  if (as.utc) return `${name}:${compact(wall)}`;
  return `${name}${as.timeZone === undefined ? "" : `;TZID=${/[:;,]/.test(as.timeZone) ? `"${as.timeZone}"` : as.timeZone}`}:${compact(wall).slice(0, -1)}`;
}
const whenAt = (wall: number, length: number, zone: string, allDay: boolean): string => {
  if (allDay) return length > DAY ? `${dayOf(wall)}/${dayOf(wall + length - DAY)}` : dayOf(wall);
  const at = momentOf(wall, zone);
  return length ? `${new Date(at).toISOString()}/${new Date(at + length).toISOString()}` : new Date(at).toISOString();
};
/** The other way round. Undefined when it is a day where the row has times, or the other way. */
function placeOf(when: string, zone: string, allDay: boolean): { wall: number; length: number } | undefined {
  const [from = "", to] = when.split("/"), start = Date.parse(from), end = Date.parse(to ?? from);
  if (allDay === from.includes("T") || Number.isNaN(start) || Number.isNaN(end) || end < start) return undefined;
  return allDay ? { wall: start, length: end - start + DAY } : { wall: wallAt(start, zone), length: end - start };
}

const partsOf = (rule: string) => new Map(rule.split(";").filter(Boolean).map((part) => [part.split("=")[0]!.toUpperCase(), part.split("=")[1] ?? ""]));
const ruleOf = (parts: Map<string, string>) => [...parts].map(([name, value]) => `${name}=${value}`).join(";");

/** The rule when each of its dates is so much later. Undefined where a rule names days in a way that does not move along. */
function movedRule(rule: string, delta: number, from: string, to: string, zone: string): string | undefined {
  const parts = partsOf(rule), days = Math.round((Date.parse(to) - Date.parse(from)) / DAY), freq = parts.get("FREQ")!.toUpperCase(), until = parts.get("UNTIL");
  if (days) {
    const [weekday, monthDay] = [parts.get("BYDAY")?.toUpperCase(), parts.get("BYMONTHDAY")], others = parts.has("BYSETPOS") || (freq !== "YEARLY" && parts.has("BYMONTH"));
    if (others || (freq === "DAILY" && (weekday || monthDay))) return undefined;
    if (freq === "WEEKLY") {
      // With several days in a week, only one of them would be meant.
      if (monthDay || (weekday && weekday !== WEEK[new Date(from).getUTCDay()])) return undefined;
      if (weekday) parts.set("BYDAY", WEEK[new Date(to).getUTCDay()]!);
    } else if (freq !== "DAILY") {
      const [old, next] = [Number(from.slice(8)), Number(to.slice(8))];
      if (weekday || from.slice(0, 7) !== to.slice(0, 7) || old > 28 || next > 28 || (monthDay && Number(monthDay) !== old)) return undefined;
      if (monthDay) parts.set("BYMONTHDAY", String(next));
    }
  }
  if (until) {
    const [, date, time, z] = /^(\d{8})(?:T(\d{6})(Z)?)?$/i.exec(until) ?? [];
    if (!date) return undefined;
    const written = Date.parse(`${date.slice(0, 4)}-${date.slice(4, 6)}-${date.slice(6)}T${time ? `${time.slice(0, 2)}:${time.slice(2, 4)}:${time.slice(4)}` : "00:00:00"}Z`);
    if (Number.isNaN(written)) return undefined;
    const next = !time ? written + days * DAY : z ? momentOf(wallAt(written, zone) + delta, zone) : written + delta;
    parts.set("UNTIL", !time ? compact(next).slice(0, 8) : z ? compact(next) : compact(next).slice(0, -1));
  }
  return ruleOf(parts);
}

interface Span { zone: string; wall: number; length: number }
interface Working { events: IcsEvent[]; parts: string[]; at: number[] }

/** `names` of the patch as lines. */
const textLines = ({ title, notes, location }: RowPatch): Record<string, string | null> => ({
  ...(title !== undefined && { SUMMARY: `SUMMARY:${escapeText(title)}` }), ...(location !== undefined && { LOCATION: location ? `LOCATION:${escapeText(location)}` : null }),
  ...(notes !== undefined && { DESCRIPTION: notes ? `DESCRIPTION:${escapeText(notes)}` : null }),
});
/** With guests, a program tells by the number whether what it was sent is news (RFC 5546, 2.1.4). */
const stamps = ({ sequence }: Pick<IcsEvent, "sequence">, now: number, guests: boolean): Record<string, string | null> => ({
  "LAST-MODIFIED": `LAST-MODIFIED:${utc(now)}`, DTSTAMP: `DTSTAMP:${utc(now)}`, ...((sequence !== undefined || guests) && { SEQUENCE: `SEQUENCE:${Math.min((sequence ?? 0) + 1, 2_147_483_647)}` }),
});
const TEXTS = { title: "summary", notes: "description", location: "location" } as const;
const textIn = (event: IcsEvent, name: keyof typeof TEXTS) => (event[TEXTS[name]] ?? "").replace(/\r\n?/g, "\n").trim();
/** What of a patch goes into one that replaces a single time: only where that one had what the whole row had, so its own words stay. */
const shared = (patch: RowPatch, event: IcsEvent, master: IcsEvent): RowPatch => ({
  ...Object.fromEntries((Object.keys(TEXTS) as (keyof typeof TEXTS)[]).filter((name) => patch[name] !== undefined && textIn(event, name) === textIn(master, name)).map((name) => [name, patch[name]])), ...(patch.alarms !== undefined && alarmForm(event.alarms) === alarmForm(master.alarms) && { alarms: patch.alarms }),
});
/** One event of a file with other alarms, where the patch has some. */
const rung = (text: string, { alarms }: RowPatch, here: string) => (alarms === undefined ? text : setAlarms(text, "VEVENT", alarmsIn(alarms), here));

/** Changes the whole of what is in the file, as the one at `day` was changed. */
function editWhole({ events, parts, at }: Working, base: Span, master: IcsEvent, one: Occurrence, patch: RowPatch, now: number, here: string, guests: boolean): { delta: number; length?: number } | undefined {
  const { zone, wall, length } = base, before = { wall: wallAt(one.starts, zone), length: lengthIn(one) }, after = patch.when === undefined ? undefined : placeOf(patch.when, zone, master.allDay);
  if (patch.when !== undefined && !after) return undefined;
  const delta = after ? after.wall - before.wall : 0, longer = after && after.length !== before.length ? after.length : undefined, meant = one.meant!, moves = delta !== 0, rule = master.recurrence && moves ? movedRule(master.recurrence, delta, dayOf(meant), dayOf(meant + delta), zone) : undefined;
  if (master.recurrence && moves && !rule) return undefined;
  const dates = (name: "EXDATE" | "RDATE", all: readonly IcsDateTime[] | undefined) => (all ?? []).map((date) => wallLine(name, master.start, wallIn(date, zone, here)! + delta));
  for (const [index, event] of events.entries()) {
    const set = (lines: Record<string, string | null>, more: string[] = [], rings: RowPatch = patch) => { parts[at[index]!] = rung(trimmed(edit(parts[at[index]!]!, "VEVENT", { ...lines, ...stamps(event, now, guests) }, more)), rings, here); };
    if (event === master) {
      const start = wall + delta, span = longer ?? length, end = momentOf(start, zone) + span, { end: until, duration, allDay } = master;
      const last = allDay ? start + span : until && !until.utc ? wallAt(end, spanOf({ ...master, start: until, end: undefined, duration: undefined }, here)!.zone) : until?.utc ? end : wallAt(end, zone);
      const ends: Record<string, string | null> = longer === undefined && (duration || !until) ? {} : { DTEND: span || allDay ? wallLine("DTEND", until ?? master.start, last) : null, DURATION: null };
      set({ ...textLines(patch), ...(after && (moves || longer !== undefined) && { DTSTART: wallLine("DTSTART", master.start, start), ...ends }), ...(rule && rule !== master.recurrence && { RRULE: `RRULE:${rule}` }), ...(moves && { EXDATE: null, RDATE: null }) },
        moves ? [...dates("EXDATE", master.exceptDates), ...dates("RDATE", master.extraDates)] : []);
      continue;
    }
    const own = spanOf(event, here)!, place = wallIn(event.recurrenceId!, zone, here)!, mine = event === one.event, still = own.zone === zone && own.wall === place && own.length === length;
    set({
      ...textLines(mine ? patch : shared(patch, event, master)), ...(moves && { "RECURRENCE-ID": wallLine("RECURRENCE-ID", master.start, place + delta) }),
      ...(after && (mine ? times(event, patch.when!, here) : still && times(event, whenAt(place + delta, longer ?? length, zone, master.allDay), here))),
    }, [], mine ? patch : shared(patch, event, master));
  }
  return { delta, ...(longer !== undefined && { length: longer }) };
}
/** How long one takes, with its last day. */
const lengthIn = ({ startAt, endAt, event: { allDay } }: Occurrence) => (endAt ? Date.parse(endAt) - Date.parse(startAt) : 0) + (allDay ? DAY : 0);

const whenOfOne = ({ startAt, endAt }: Occurrence) => (endAt && endAt !== startAt ? `${startAt}/${endAt}` : startAt);

interface Told { startAt: string; endAt?: string; title: string; notes: string; location: string; alarms: string }

const tellOf = (one: Occurrence, here: string): Told => ({ startAt: one.startAt, ...(one.endAt && { endAt: one.endAt }), title: textIn(one.event, "title"), notes: textIn(one.event, "notes"), location: textIn(one.event, "location"), alarms: ringsOf(one, here) ?? "" });

/** What becomes of the file when a person changes it like this. `newUid` is for the second half of a row that is split. */
export function changeFile(open: OpenFile, { op, scope: wanted, day, patch }: RowChange, now: number, here: string, newUid: string): RowResult {
  const { uid, master, repeats } = open, base = spanOf(master, here), guests = open.guests.length > 0, stay = (one: string) => ({ uid, day: one }), told = (one: Occurrence) => tellOf(one, here), rings = patch.alarms !== undefined;
  if (!base) return "cannot";
  const work: Working = { events: [...open.events], parts: [...open.parts], at: [...open.at] }, { zone } = base;
  if (!repeats) {
    if (day) return "gone";
    if (op === "delete") return { moved: stay };
    const [one] = occurrencesOf([master], { from: -Infinity, to: Infinity }, here).found, have = one && { ...told(one), when: whenOfOne(one) };
    if (!have) return "cannot";
    if ((Object.keys(patch) as (keyof RowPatch)[]).every((name) => patch[name] === have[name])) return "same";
    work.parts[work.at[0]!] = rung(trimmed(edit(work.parts[work.at[0]!]!, "VEVENT", { ...textLines(patch), ...(patch.when !== undefined && patch.when !== have.when && times(master, patch.when, here)), ...stamps(master, now, guests) })), patch, here);
    return checked(joined(work.parts), here, uid, new Map([["", { ...told(one), ...textsOf(patch), ...(patch.when !== undefined && spanTold(patch.when)) }]]), { from: -Infinity, to: Infinity }, rings) ? { text: joined(work.parts), moved: stay } : "cannot";
  }
  if (!day) return "gone";
  const around = { from: Date.parse(day) - BEFORE, to: Date.parse(day) + AFTER }, { found, unclear } = occurrencesOf(open.events, around, here), one = found.find((each) => each.day === day);
  if (unclear) return "cannot";
  if (!one) return "gone";
  const meant = one.meant!, first = !occurrencesOf(open.events, { from: -Infinity, to: Date.parse(day) + 2 * DAY }, here).found.some((each) => each.day < day), scope = wanted === "following" && first ? "all" : wanted;
  if (op === "delete" && scope === "all") return { moved: stay };
  if (op === "edit" && (Object.keys(patch) as (keyof RowPatch)[]).every((name) => patch[name] === { ...told(one), when: whenOfOne(one) }[name]) && scope === "one") return "same";

  const within = (each: Occurrence) => (scope === "one" ? each.day === day : scope === "all" || each.day >= day), expected = new Map<string, Told>(), made = scope === "following" && op === "edit" ? newUid : undefined;
  const target = patch.when === undefined ? undefined : placeOf(patch.when, zone, master.allDay), current = placeOf(whenOfOne(one), zone, master.allDay);
  if (!current || (scope !== "one" && patch.when !== undefined && !target)) return "cannot";
  const delta = target && scope !== "one" ? target.wall - current.wall : 0, margin = 10 * DAY + Math.abs(delta), longer = target && target.length !== current.length ? target.length : undefined, days = (Date.parse(dayOf(meant + delta)) - Date.parse(day)) / DAY;
  if (margin > BEFORE - 10 * DAY) return "cannot";
  const later = (each: string) => new Date(Date.parse(each) + days * DAY).toISOString().slice(0, 10);
  for (const each of found) {
    if (!within(each)) { expected.set(`${uid} ${each.day}`, told(each)); continue; }
    if (op === "delete") continue;
    const still = each.event === master || (each.starts === (master.allDay ? each.meant! : momentOf(each.meant!, zone)) && lengthIn(each) === base.length);
    const when = each === one ? patch.when : target && still ? whenAt(each.meant! + delta, longer ?? base.length, zone, master.allDay) : undefined, texts = each === one || each.event === master ? patch : shared(patch, each.event, master);
    const next: Told = { ...told(each), ...textsOf(texts) };
    if (when !== undefined) { delete next.endAt; Object.assign(next, spanTold(when)); }
    expected.set(`${made ?? uid} ${scope === "one" ? each.day : later(each.day)}`, next);
  }

  let second: Working | undefined;
  if (scope === "one") {
    const index = open.events.findIndex(({ recurrenceId }) => recurrenceId && dayOf(wallIn(recurrenceId, zone, here)!) === day);
    if (op === "delete") {
      if (index >= 0) for (const list of [work.events, work.at]) list.splice(index, 1);
      const main = work.events.indexOf(master), kept = new Set(work.at);
      work.parts[work.at[main]!] = trimmed(edit(work.parts[work.at[main]!]!, "VEVENT", stamps(master, now, guests), [wallLine("EXDATE", master.start, meant)]));
      work.parts = work.parts.filter((_, at) => kept.has(at) || !open.at.includes(at));
    } else if (index >= 0) {
      const event = open.events[index]!, at = work.at[index]!;
      work.parts[at] = trimmed(edit(work.parts[at]!, "VEVENT", { ...textLines(patch), ...(patch.when !== undefined && times(event, patch.when, here)), ...stamps(event, now, guests) }));
      work.parts[at] = rung(work.parts[at]!, patch, here);
    } else {
      const main = work.at[work.events.indexOf(master)]!, when = patch.when ?? whenOfOne(one);
      const copy = edit(work.parts[main]!, "VEVENT", { RRULE: null, RDATE: null, EXDATE: null, "RECURRENCE-ID": wallLine("RECURRENCE-ID", master.start, meant), ...times(master, when, here), ...textLines(patch), ...stamps(master, now, guests) });
      work.parts.splice(main + 1, 0, rung(trimmed(copy), patch, here));
    }
  } else {
    if (scope === "following") {
      const split = splitAt(work, master, base, one, now, here, guests, newUid);
      if (!split) return "cannot";
      if (op === "edit") second = split;
    }
    if (op === "edit") {
      const whole = second ?? work, main = second ? second.events.find(({ recurrenceId }) => !recurrenceId)! : master, span = spanOf(main, here)!, again = second ? occurrencesOf(second.events, around, here).found.find((each) => each.day === day) : one;
      if (!again || !editWhole(whole, span, main, again, patch, now, here, guests)) return "cannot";
    }
  }
  const text = joined(work.parts), other = second && joined(second.parts);
  if (!checked(text, here, uid, new Map([...expected].filter(([key]) => key.startsWith(`${uid} `)).map(([key, value]) => [key.slice(uid.length + 1), value])), around, rings, margin)) return "cannot";
  if (other && !checked(other, here, newUid, new Map([...expected].filter(([key]) => key.startsWith(`${newUid} `)).map(([key, value]) => [key.slice(newUid.length + 1), value])), around, rings, margin)) return "cannot";
  const moved = (each: string) => (scope === "one" || op === "delete" || (scope === "following" && each < day) ? stay(each) : { uid: made ?? uid, day: later(each) });
  // The last one of a row that ends is gone, and an event without a date is none.
  if (op === "delete" && !left(parseIcs(text).events, here)) return { moved };
  return { text, ...(other && { made: { uid: newUid, text: other } }), moved };
}

const textsOf = ({ title, notes, location, alarms }: RowPatch) => ({ ...(title !== undefined && { title }), ...(notes !== undefined && { notes }), ...(location !== undefined && { location }), ...(alarms !== undefined && { alarms }) });
const spanTold = (when: string) => { const [startAt = "", endAt] = when.split("/"); return { startAt, ...(endAt && { endAt }) }; };

/** Whether a rule still has a date. One without an end always has. */
function left(events: readonly IcsEvent[], here: string): boolean {
  const master = events.find(({ recurrenceId }) => !recurrenceId);
  if (master?.recurrence && !/(?:^|;)(?:COUNT|UNTIL)=/i.test(master.recurrence)) return true;
  return occurrencesOf(events, { from: -Infinity, to: Infinity }, here).found.length > 0;
}

/** Reads the text back, as the next program will: it has exactly these dates, with these words, and with `rings` these alarms. Otherwise an alarm that counts from the end can have moved with it. */
function checked(text: string, here: string, uid: string, expected: ReadonlyMap<string, Told>, around: { from: number; to: number }, rings: boolean, margin = 0): boolean {
  let file: IcsCalendar;
  try { file = parseIcs(text); } catch { return false; }
  if (!openFile(file, text) || file.events.some((event) => event.uid !== uid)) return false;
  const { found, unclear } = occurrencesOf(file.events, around, here), form = ({ startAt, endAt, title, notes, location, alarms }: Told) => JSON.stringify([startAt, endAt && endAt !== startAt ? endAt : null, title, notes, location, ...(rings ? [alarms] : [])]);
  // At the edges of the time that is compared, one can have moved in or out.
  const inside = (all: Iterable<[string, Told]>) => new Map([...all].filter(([, { startAt }]) => { const at = Date.parse(startAt); return at >= around.from + margin && at < around.to - margin; }).map(([day, one]) => [day, form(one)]));
  const [is, was] = [inside(found.map((one) => [one.day, tellOf(one, here)])), inside(expected)];
  return !unclear && is.size === was.size && [...was].every(([day, one]) => is.get(day) === one);
}

/** Ends the row before this day, and gives what comes from there on as an event of its own that is as it was. */
function splitAt(work: Working, master: IcsEvent, { zone, wall }: Span, one: Occurrence, now: number, here: string, guests: boolean, newUid: string): Working | undefined {
  const meant = one.meant!, main = work.events.indexOf(master), { recurrence } = master, isLater = (date: IcsDateTime) => wallIn(date, zone, here)! >= meant, second: Working = { events: [], parts: [], at: [] };
  const dates = (name: "EXDATE" | "RDATE", all: readonly IcsDateTime[] | undefined) => (all ?? []).map((date) => wallLine(name, master.start, wallIn(date, zone, here)!)), part = (all: readonly IcsDateTime[] | undefined, later: boolean) => all?.filter((date) => isLater(date) === later);
  let [ended, begun] = [recurrence, recurrence];
  if (recurrence) {
    const before = [...startsFrom(recurrence, wall, meant, zone)], count = partsOf(recurrence).get("COUNT");
    // A date that was only added to the row is no place where its rule could begin.
    if (before.at(-1) !== meant) return undefined;
    const [old, next] = [partsOf(recurrence), partsOf(recurrence)], { start } = master;
    old.delete("COUNT"); old.delete("UNTIL");
    old.set("UNTIL", start.kind === "date" ? compact(meant - DAY).slice(0, 8) : !start.utc && start.timeZone === undefined ? compact(meant - 1000).slice(0, -1) : compact(momentOf(meant, zone) - 1000));
    if (count) next.set("COUNT", String(Number(count) - before.length + 1));
    [ended, begun] = [ruleOf(old), ruleOf(next)];
  }
  // What stands beside the events, such as the zones, goes into both. The last piece closes the calendar.
  const others = work.parts.filter((_, at) => !work.at.includes(at)), head = others.slice(0, -1), tail = others.slice(-1), put = (text: string) => { second.at.push(head.length + second.at.length); second.parts.push(trimmed(text)); };
  put(edit(work.parts[work.at[main]!]!, "VEVENT", {
    UID: `UID:${newUid}`, ...times(master, whenAt(meant, spanOf(master, here)!.length, zone, master.allDay), here), ...(begun && { RRULE: `RRULE:${begun}` }), EXDATE: null, RDATE: null, CREATED: `CREATED:${utc(now)}`, ...stamps({}, now, guests), SEQUENCE: null,
  }, [...dates("EXDATE", part(master.exceptDates, true)), ...dates("RDATE", part(master.extraDates, true)?.filter((date) => recurrence || wallIn(date, zone, here) !== meant))]));
  const gone = new Set<number>();
  for (const [index, event] of work.events.entries()) {
    if (event === master || !isLater(event.recurrenceId!)) continue;
    put(edit(work.parts[work.at[index]!]!, "VEVENT", { UID: `UID:${newUid}` }));
    gone.add(work.at[index]!);
  }
  work.parts[work.at[main]!] = trimmed(edit(work.parts[work.at[main]!]!, "VEVENT", { ...(ended && { RRULE: `RRULE:${ended}` }), EXDATE: null, RDATE: null, ...stamps(master, now, guests) }, [...dates("EXDATE", part(master.exceptDates, false)), ...dates("RDATE", part(master.extraDates, false))]));
  work.parts = work.parts.filter((_, at) => !gone.has(at));
  second.parts = [...head, ...second.parts, ...tail];
  const parsed = parseIcs(joined(second.parts));
  if (parsed.skippedEvents || parsed.events.length !== second.at.length) return undefined;
  second.events = parsed.events;
  return second;
}
