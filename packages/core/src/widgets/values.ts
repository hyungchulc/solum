import { toMillis, type OneDb } from "../db/oneDb.js";
import { EXAMPLE_SQL } from "../db/exampleRecord.js";
import type { RecordStatus, RecordType, WidgetButton, WidgetPart, WidgetQuery, WidgetSpec, WidgetWhen } from "../types.js";
import { readUsageTotals } from "../models/usage.js";
import { groupUsage, type WidgetUsage } from "./usage.js";
import { isList } from "./description.js";

/** All that a widget says of a record. No text, place, tag or person of it is even read. */
export interface WidgetRecord {
  id: string;
  title: string;
  /** The day or the moment that it is here for, such as when it is due. */
  at?: string;
  /** Whether it can be checked off now. */
  check: boolean;
  /** An example of a new workspace that nobody has made their own yet. */
  example?: true;
}
type Shown = Pick<WidgetPart, "title" | "tone">;
export type WidgetPartValues = Shown & (
  | WidgetUsage
  | { kind: "kpi"; value: number }
  | { kind: "record_list" | "check_list"; total: number; records: WidgetRecord[] }
  | { kind: "progress"; done: number; total: number }
  | { kind: "chart"; style: "bar" | "line"; total: number; days: { day: string; count: number }[] }
  | { kind: "clock"; zone?: string }
  /** Without `to`, nothing comes. */
  | { kind: "countdown"; to?: string; record?: WidgetRecord }
  | { kind: "text"; text: string }
  | { kind: "buttons"; buttons: (WidgetButton & { /** Which one `check_off` is about. Missing when there is none. */ record?: WidgetRecord })[] }
);
/** What a description says now. Whoever gets this can draw the widget without knowing anything of One DB. */
export interface WidgetValues extends Pick<WidgetSpec, "version" | "title" | "size"> {
  /** When this was looked up. */
  at: string;
  timeZone: string;
  parts: WidgetPartValues[];
}

interface Row { id: string; type: RecordType; title: string; status: RecordStatus; priority: "low" | "medium" | "high"; due: string | null; start: string | null; end: string | null; created: string; changed: string; done: string | null; example: number }
type Field = WidgetWhen["by"];
const isOpen = ({ status }: Row) => status !== "done" && status !== "archived";
const RANK = { high: 0, medium: 1, low: 2 } as const;
/** What was is newest first, and what comes is next first. */
const BACKWARDS: readonly string[] = ["done", "created", "changed"];

/** The time that a record has for this. A date alone stands for its whole day. */
const timeOf = (row: Row, by: Field): string | null => by === "due" ? row.due ?? row.start : row[by];
const dayKey = (at: Date) => `${at.getFullYear()}-${String(at.getMonth() + 1).padStart(2, "0")}-${String(at.getDate()).padStart(2, "0")}`;

/** The first day of a span, and the first one after it. */
function daysOf({ in: span, days = 1 }: WidgetWhen, now: Date): [Date, Date] {
  const day = (offset: number) => new Date(now.getFullYear(), now.getMonth(), now.getDate() + offset), monday = -((now.getDay() + 6) % 7);
  switch (span) {
    case "tomorrow": return [day(1), day(2)];
    case "this_week": return [day(monday), day(monday + 7)];
    case "this_month": return [new Date(now.getFullYear(), now.getMonth(), 1), new Date(now.getFullYear(), now.getMonth() + 1, 1)];
    case "next_days": return [day(0), day(days)];
    case "last_days": return [day(1 - days), day(1)];
    default: return [day(0), day(1)];
  }
}

function isWithin(row: Row, when: WidgetWhen, now: Date): boolean {
  if (when.in === "overdue") return isOpen(row) && !!row.due && toMillis(row.due, true) <= now.getTime();
  const value = timeOf(row, when.by);
  if (!value) return false;
  const [from, to] = daysOf(when, now).map((day) => day.getTime()) as [number, number], at = toMillis(value), whole = toMillis(value, true);
  // An event over several days is there on each of them.
  const ends = row.end && value === row.start ? Math.max(whole, toMillis(row.end, true)) : whole;
  return at < to && (at >= from || ends > from);
}

/** Without statuses: what is open. What was done, made or changed on some day counts also when it is done by now, and so does a comparison with all. */
const countsDone = ({ kind, query }: WidgetPart) => kind === "progress" || kind === "chart" || kind !== "check_list" && query?.when !== undefined && BACKWARDS.includes(query.when.by);

function look(db: OneDb, part: WidgetPart, now: Date): Row[] {
  const { types, statuses, priorities, tags, words, when } = part.query as WidgetQuery, where: string[] = ["type NOT IN ('capture', 'dashboard')"], params: string[] = [];
  const oneOf = (column: string, values: readonly string[] | undefined) => { if (values) { where.push(`${column} IN (SELECT value FROM json_each(?))`); params.push(JSON.stringify(values)); } };
  oneOf("type", types); oneOf("status", statuses); oneOf("priority", priorities);
  if (!statuses) where.push(countsDone(part) ? "status <> 'archived'" : "status NOT IN ('done', 'archived')");
  if (tags) { where.push("EXISTS (SELECT 1 FROM json_each(records.tags) tag, json_each(?) wanted WHERE lower(nfc(tag.value)) = lower(nfc(wanted.value)))"); params.push(JSON.stringify(tags)); }
  // When something was done is in its history. What has none, such as a task that came with an import, was done when it was changed last.
  const done = `CASE WHEN status = 'done' THEN COALESCE((SELECT at FROM record_changes WHERE record_id = records.id AND json_type(before, '$.status') IS NOT NULL ORDER BY id DESC LIMIT 1), updated_at) END`;
  const rows = db.sqlite.prepare(`SELECT id, type, title, status, priority, due_at AS due, start_at AS start, end_at AS "end", created_at AS created, updated_at AS changed, CASE WHEN ${EXAMPLE_SQL} THEN 1 ELSE 0 END AS example, ${when?.by === "done" || part.query!.sort === "done" ? done : "NULL"} AS done
    FROM records WHERE ${where.join(" AND ")}`).all(...params) as unknown as Row[];
  const plain = (text: string) => text.normalize("NFC").toLowerCase(), wanted = plain(words ?? "").split(/\s+/).filter(Boolean);
  return rows.filter((row) => wanted.every((word) => plain(row.title).includes(word)) && (!when || isWithin(row, when, now)));
}

function sorted(rows: Row[], { when, sort }: WidgetQuery): Row[] {
  const by = sort ?? when?.by ?? "changed";
  const compare = (a: Row, b: Row): number => {
    if (by === "title") return a.title.localeCompare(b.title);
    if (by === "priority") return RANK[a.priority] - RANK[b.priority] || compareTimes(a, b, "due");
    return compareTimes(a, b, by);
  };
  return rows.sort((a, b) => compare(a, b) || a.title.localeCompare(b.title) || (a.id < b.id ? -1 : 1));
}
/** What has no time comes last. */
function compareTimes(a: Row, b: Row, by: Field): number {
  const [first, second] = [timeOf(a, by), timeOf(b, by)];
  if (!first || !second) return Number(!first) - Number(!second);
  return (toMillis(first) - toMillis(second)) * (BACKWARDS.includes(by) ? -1 : 1);
}

function recordOf(row: Row, { when, sort }: WidgetQuery): WidgetRecord {
  const at = timeOf(row, when?.by ?? (sort && sort !== "title" && sort !== "priority" ? sort : "due"));
  return { id: row.id, title: row.title, ...(at && { at }), check: row.type === "task" && isOpen(row), ...(row.example && { example: true as const }) };
}
/** The records that are the person's own; the examples of a new workspace do not count in a number. */
const owned = (rows: Row[]) => rows.filter((row) => !row.example);

function valuesOf(db: OneDb, part: WidgetPart, now: Date): WidgetPartValues {
  const { kind, title, tone, query = {} } = part, shown: Shown = { ...(title && { title }), ...(tone && { tone }) };
  switch (kind) {
    case "usage": {
      const period = part.period!, groupBy = part.groupBy!;
      const [from] = daysOf(period === "last_7_days" || period === "last_30_days"
        ? { by: "created", in: "last_days", days: period === "last_7_days" ? 7 : 30 }
        : { by: "created", in: period }, now);
      return { ...shown, ...groupUsage(readUsageTotals(db, from, now, groupBy === "day"), period, groupBy) };
    }
    case "kpi": return { ...shown, kind, value: owned(look(db, part, now)).length };
    case "record_list": case "check_list": {
      const rows = sorted(look(db, part, now), query);
      return { ...shown, kind, total: rows.length, records: rows.slice(0, query.limit).map((row) => recordOf(row, query)) };
    }
    case "progress": {
      const rows = owned(look(db, part, now));
      return { ...shown, kind, done: rows.filter(({ status }) => status === "done").length, total: rows.length };
    }
    case "chart": {
      const when = query.when!, [from, to] = daysOf(when, now), counts = new Map<string, number>();
      for (let day = from; day < to; day = new Date(day.getFullYear(), day.getMonth(), day.getDate() + 1)) counts.set(dayKey(day), 0);
      for (const row of owned(look(db, part, now))) {
        const day = dayKey(new Date(toMillis(timeOf(row, when.by)!)));
        // An event that began before the first day has no day of its own here.
        if (counts.has(day)) counts.set(day, counts.get(day)! + 1);
      }
      return { ...shown, kind, style: part.style!, total: [...counts.values()].reduce((sum, count) => sum + count, 0), days: [...counts].map(([day, count]) => ({ day, count })) };
    }
    case "clock": return { ...shown, kind, ...(part.zone && { zone: part.zone }) };
    case "countdown": {
      if (part.to) return { ...shown, kind, to: part.to };
      const by = query.when?.by ?? "due", next = sorted(owned(look(db, part, now)).filter((row) => { const at = timeOf(row, by); return !!at && toMillis(at, true) > now.getTime(); }), { ...query, sort: by })[0];
      return { ...shown, kind, ...(next && { to: timeOf(next, by)!, record: recordOf(next, { ...query, sort: by }) }) };
    }
    case "text": return { ...shown, kind, text: part.text! };
    case "buttons": return { ...shown, kind, buttons: part.buttons! };
  }
}

/** Looks up what a description says. It only reads, and a part whose query finds nothing says so. */
export function widgetValues(db: OneDb, { version, title, size, parts }: WidgetSpec, now = new Date()): WidgetValues {
  const values = parts.map((part) => valuesOf(db, part, now));
  // The first one that somebody sees in the lists of this widget, so that the button does what it seems to do.
  const first = values.flatMap((part) => isList(part) ? (part as WidgetPartValues & { records: WidgetRecord[] }).records : []).find(({ check }) => check);
  return {
    version, title, size, at: now.toISOString(), timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    parts: values.map((part) => part.kind !== "buttons" ? part : { ...part, buttons: part.buttons.map((button) => button.do === "check_off" && first ? { ...button, record: first } : button) }),
  };
}
