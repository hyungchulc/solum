import type { OneDbRecord, RecordStatus, RecordType } from "../types.js";
import { readRepeat } from "../calendar/repeat.js";
import type { ReadNote } from "./notes.js";

export const TYPES: readonly RecordType[] = ["task", "event", "note", "project", "artifact"];
const PRIORITIES = ["low", "medium", "high"] as const;
const STATUSES: Record<string, RecordStatus> = {
  inbox: "inbox", todo: "todo", to_do: "todo", not_started: "todo", backlog: "todo", in_progress: "in_progress", doing: "in_progress", started: "in_progress",
  done: "done", complete: "done", completed: "done", finished: "done", archived: "archived", archive: "archived",
  // As Notion names them itself in Korean and Japanese.
  시작_전: "todo", 할_일: "todo", 진행_중: "in_progress", 완료: "done", 보관: "archived",
  未着手: "todo", 進行中: "in_progress", 完了: "done", アーカイブ: "archived",
};
/** Names of columns that mean one of the fields. */
const COLUMNS: Record<string, string> = {
  상태: "status", 태그: "tags", 우선순위: "priority", 마감일: "due", 날짜: "date", 시작일: "start", 종료일: "end",
  ステータス: "status", タグ: "tags", 優先度: "priority", 期限: "due", 日付: "date", 開始日: "start", 終了日: "end",
};
const DUE = /^(?:due|due_date|due_at|dueat)$/;
const NOTION_ID = /[ _-]([0-9a-f]{32})$/i;
const lower = (text: string) => text.trim().toLowerCase();

/** A name as Notion writes it into its exports, without the id at its end. */
export function withoutNotionId(name: string): { name: string; id?: string } {
  const found = NOTION_ID.exec(name);
  return found && found.index > 0 ? { name: name.slice(0, found.index).trim(), id: found[1]!.toLowerCase() } : { name };
}

export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [], cell = "", quoted = false;
  const all = text.replace(/^\uFEFF/, "");
  for (let i = 0; i < all.length; i++) {
    const c = all[i]!;
    if (quoted) {
      if (c !== '"') cell += c;
      else if (all[i + 1] === '"') cell += all[++i];
      else quoted = false;
      // Only at the start of a cell. Within one, it is what somebody wrote, such as the inches in 27" screen.
    } else if (c === '"' && !cell.trim()) quoted = true;
    else if (c === "," || c === "\n" || c === "\r") {
      row.push(cell);
      cell = "";
      if (c === ",") continue;
      if (c === "\r" && all[i + 1] === "\n") i++;
      rows.push(row);
      row = [];
    } else cell += c;
  }
  if (cell || row.length) rows.push([...row, cell]);
  return rows.filter((cells) => cells.some((value) => value.trim()));
}

const two = (n: number) => String(n).padStart(2, "0");

/** "2026년 5월 3일 오후 2:00 GMT+9" or "2026/05/03 14:00", as Notion writes them outside of English. The time is behind the day. */
const CLOCK = /^(\d{4}[./年년].{3,12}?)\s+(?:(오전|午前)|(오후|午後))?\s*(\d{1,2}):([0-5]\d)(?:\s*(?:(AM)|(PM)))?(?: (?:GMT|UTC)(?:([+-]\d{1,2})(?::?(\d\d))?)?)?$/i;

/** A day as YYYY-MM-DD, or a moment in UTC when there is a time. Nothing for what is not a date. */
export function dateOf(text: string): string | undefined {
  // Notion writes "May 3, 2026 9:00 AM (GMT+9)", and what is in brackets would be left unread.
  const value = text.trim().replace(/ \(((?:GMT|UTC)(?:[+-]\d{1,2}(?::?\d\d)?)?)\)$/, " $1");
  if (/\d \([A-Z]|[AP]M \(/.test(value)) return undefined;
  const clock = CLOCK.exec(value);
  if (clock) return momentOf(clock);
  const day = /^(\d{4})(?:-|[./]\s?|[년年]\s?)(\d{1,2})(?:-|[./]\s?|[월月]\s?)(\d{1,2})(?:[일日]|\.)?$/.exec(value);
  if (day) {
    const [year, month, date] = day.slice(1).map(Number) as [number, number, number];
    const made = new Date(Date.UTC(year, month - 1, date));
    return made.getUTCMonth() === month - 1 && made.getUTCDate() === date ? `${day[1]}-${two(month)}-${two(date)}` : undefined;
  }
  const time = /^\d{4}-\d\d-\d\d[T ]\d\d:\d\d/.test(value), named = /^(?:[a-z]+,? )?(?:[a-z]{3,9}\.? \d{1,2}|\d{1,2} [a-z]{3,9}\.?),? \d{4}\b/i.test(value);
  if (!time && !named) return undefined;
  const at = new Date(time ? value.replace(" ", "T") : value);
  if (Number.isNaN(at.getTime())) return undefined;
  // As it is written, so that a record comes back from its file exactly as it was.
  if (time) return /Z$/.test(value) ? value : at.toISOString();
  return /\d:\d\d/.test(value) ? at.toISOString() : `${at.getFullYear()}-${two(at.getMonth() + 1)}-${two(at.getDate())}`;
}

function momentOf([whole, day, am, pm, hour, minute, AM, PM, zone, more]: RegExpExecArray): string | undefined {
  const date = dateOf(day!), written = Number(hour), half = am || AM ? 0 : pm || PM ? 12 : undefined;
  if (!date || (half === undefined ? written > 23 : written < 1 || written > 12)) return undefined;
  const time = `${date}T${two(half === undefined ? written : written % 12 + half)}:${minute}`;
  if (!/(?:GMT|UTC)/i.test(whole)) return new Date(time).toISOString();
  const minutes = zone ? (zone[0] === "-" ? -1 : 1) * (Math.abs(Number(zone)) * 60 + Number(more ?? 0)) : 0;
  return new Date(Date.parse(time + "Z") - minutes * 60_000).toISOString();
}

export type Fields = Pick<ReadNote, "type" | "status" | "priority" | "dueAt" | "startAt" | "endAt" | "repeat" | "tags" | "properties">;

const plainName = (key: string) => lower(key.normalize("NFC")).replace(/[\s_-]+/g, "_");
/** The field that a column of a table is about by its name. Whether a value goes there is for `fieldsOf` to say. */
export function columnField(key: string): "status" | "tags" | "priority" | "type" | "due" | "date" | "start" | "end" | undefined {
  const plain = plainName(key), name = Object.hasOwn(COLUMNS, plain) ? COLUMNS[plain]! : plain;
  if (DUE.test(name)) return "due";
  if (/^(?:start|end)_(?:date|at)$/.test(name)) return name.startsWith("start") ? "start" : "end";
  return name === "tag" ? "tags" : /^(?:status|tags|priority|type|date|start|end)$/.test(name) ? (name as "status") : undefined;
}

/**
 * What has a field of its own goes there. Everything else, also a status that Solum does not know, becomes a property, and so does
 * a second value for a field that has one: a table can have a column "Date" beside one "Due".
 */
export function fieldsOf(values: Iterable<[string, unknown]>, isRow = false, types = TYPES): Fields {
  const all = [...values], fields: Fields = { tags: [], properties: {} }, rest: [string, unknown][] = [];
  const nameOf = (key: string) => {
    const plain = plainName(key);
    return (isRow && Object.hasOwn(COLUMNS, plain) && COLUMNS[plain]) || plain;
  };
  // A "Date" is when something is due only where nothing else says that.
  const hasDue = all.some(([key, value]) => DUE.test(nameOf(key)) && typeof value === "string" && value.split("→").every((part) => dateOf(part)));
  const set = <K extends "type" | "status" | "priority" | "dueAt" | "startAt" | "endAt" | "repeat">(field: K, value: Fields[K]) => {
    if (value === undefined || fields[field] !== undefined) return false;
    fields[field] = value;
    return true;
  };
  const oneOf = <T extends string>(known: readonly T[], value: unknown) => known.find((item) => item === lower(String(value ?? "")));
  const put = (key: string, value: unknown): boolean => {
    const name = nameOf(key), text = typeof value === "string" ? value : "";
    if (name === "tags" || name === "tag") {
      const list = Array.isArray(value) ? value : typeof value === "string" ? value.split(value.includes(",") ? "," : /\s+/) : value === null ? [] : [value];
      if (list.some((item) => typeof item === "object" && item !== null)) return false;
      fields.tags.push(...list.map((item) => String(item ?? "").trim().replace(/^#/, "")).filter(Boolean));
      return true;
    }
    // Only as Solum has written it. What somebody else calls "repeat" is a property.
    if (name === "repeat") return set("repeat", readRepeat(value));
    if (name === "type") return set("type", oneOf(types, value));
    if (name === "priority") return set("priority", oneOf(PRIORITIES, value));
    if (name === "status") {
      const word = lower(text.normalize("NFC")).replace(/[\s-]+/g, "_");
      // One that Solum has no name for keeps its own as well.
      return set("status", Object.hasOwn(STATUSES, word) ? STATUSES[word] : undefined) && !(isRow && word === "backlog");
    }
    const isDate = isRow && name === "date", isDue = DUE.test(name) || (isDate && !hasDue);
    const isStart = /^(?:start|start_date|start_at)$/.test(name);
    if (!isDue && !isStart && !isDate && !/^(?:end|end_date|end_at)$/.test(name)) return false;
    // Notion writes "May 3, 2026 → May 5, 2026".
    const [from, to, more] = text.split("→").map((part) => dateOf(part));
    if (!from || more || (text.includes("→") && !to)) return false;
    if (!to) return (!isDate || isDue) && set(isDue ? "dueAt" : isStart ? "startAt" : "endAt", from);
    if (fields.startAt !== undefined || fields.endAt !== undefined || (isDue && fields.dueAt !== undefined)) return false;
    Object.assign(fields, { startAt: from, endAt: to, ...(isDue && { dueAt: to }) });
    return true;
  };
  for (const [key, value] of all) if (!put(key, value)) rest.push([key, value ?? ""]);
  fields.tags = [...new Set(fields.tags)];
  fields.properties = Object.fromEntries(rest);
  return fields;
}
