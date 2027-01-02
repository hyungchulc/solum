import { momentOf, wallAt } from "../calendar/recurrence.js";
import type { OneDbRecord, RecordStatus, RecordType } from "../types.js";

// No Node modules here: the app filters and counts with this too.

/** In the order of the tabs. The first one is how One DB opens until somebody chooses another. */
export const VIEW_MODES = ["Board", "Table", "Gallery", "Calendar"] as const;
export const VIEW_DUE = ["any", "overdue", "today", "week", "none"] as const;
export const VIEW_GROUPS = ["status", "priority", "type"] as const;
// One DB has no capture: a capture of the screen is a moment, in the Timeline and in the search, not a record (#957).
const TYPES: readonly RecordType[] = ["task", "event", "note", "project", "artifact", "dashboard"];
const STATUSES: readonly RecordStatus[] = ["inbox", "todo", "in_progress", "done", "archived"];
const PRIORITIES = ["low", "medium", "high"] as const;
const FIELDS = ["title", "type", "status", "priority", "dueAt", "tags", "attachments", "source"] as const;
/** Who or what has made a record. See `madeBy`. */
export const RECORD_SOURCES = ["you", "chat", "device", "calendar", "agent", "plugin", "screen", "import", "example", "other"] as const;
export type RecordMaker = (typeof RECORD_SOURCES)[number];
export type SortField = (typeof FIELDS)[number] | `property:${string}`;

/** Everything about how One DB shows records. An empty text stands for no filter. */
export interface RecordViewSpec {
  mode: (typeof VIEW_MODES)[number];
  text: string;
  type: RecordType | "";
  status: RecordStatus | "";
  priority: OneDbRecord["priority"] | "";
  /** Who or what has made it. */
  source: RecordMaker | "";
  /** A record must have all of them. */
  tags: string[];
  bookmarked: boolean;
  /** "today" and "week" leave out what is overdue, and not an event that has begun. A week is today and the six days after it. */
  due: (typeof VIEW_DUE)[number];
  /** Without a value, the record must have any value for it. */
  properties: { name: string; value: string }[];
  /** Null keeps the newest change first. */
  sort: { field: SortField; direction: 1 | -1 } | null;
  /** The columns of the board. */
  group: (typeof VIEW_GROUPS)[number];
}

export const DEFAULT_VIEW: Readonly<RecordViewSpec> = Object.freeze({
  mode: "Board", text: "", type: "", status: "", priority: "", source: "", tags: [], bookmarked: false, due: "any", properties: [], sort: null, group: "status",
});

const oneOf = <T extends string>(all: readonly T[]) => (value: unknown): value is T => all.includes(value as T);
const isText = (value: unknown): value is string => typeof value === "string" && value.length <= 200;
const isField = (value: unknown): value is SortField => oneOf(FIELDS)(value) || (isText(value) && /^property:./.test(value));
const checks: { [K in keyof RecordViewSpec]: (value: unknown) => boolean } = {
  mode: oneOf(VIEW_MODES),
  text: isText,
  type: oneOf(["", ...TYPES]),
  status: oneOf(["", ...STATUSES]),
  priority: oneOf(["", ...PRIORITIES]),
  source: oneOf(["", ...RECORD_SOURCES]),
  tags: (value) => Array.isArray(value) && value.length <= 20 && value.every((tag) => isText(tag) && tag.trim() !== ""),
  bookmarked: (value) => typeof value === "boolean",
  due: oneOf(VIEW_DUE),
  properties: (value) => Array.isArray(value) && value.length <= 20 && value.every((item) => isText(item?.name) && item.name.trim() !== "" && isText(item.value)),
  sort: (value) => value === null || (isField((value as { field?: unknown }).field) && [1, -1].includes((value as { direction?: number }).direction!)),
  group: oneOf(VIEW_GROUPS),
};

/** What is missing gets its default. Fails on anything that is not a view, rather than showing other records than the user chose. */
export function parseView(value: unknown): RecordViewSpec {
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new TypeError("A view must be a JSON object.");
  const given = value as Record<string, unknown>;
  const unknown = Object.keys(given).find((key) => !Object.hasOwn(checks, key));
  if (unknown) throw new TypeError(`A view has no "${unknown}".`);
  const spec = Object.fromEntries(Object.entries(DEFAULT_VIEW).map(([key, preset]) => {
    const own = given[key];
    if (own === undefined) return [key, structuredClone(preset)];
    let valid = false;
    try {
      valid = checks[key as keyof RecordViewSpec](own);
    } catch { /* Of another shape. */ }
    if (!valid) {
      // A saved view from before moments had a store of their own may still filter by capture. Nothing in One DB is one, so it stands for no filter of type.
      if (key === "type" && own === "capture") return [key, ""];
      throw new TypeError(`"${key}" of the view is not valid.`);
    }
    return [key, structuredClone(own)];
  }));
  return spec as unknown as RecordViewSpec;
}

const dayStart = (date: Date, days = 0) => new Date(date.getFullYear(), date.getMonth(), date.getDate() + days).getTime();

/** The time zone for day boundaries: the one given, or the computer's when none or not a name that `Intl` knows. */
function zoneOf(timeZone?: string): string | undefined {
  if (!timeZone) return undefined;
  try { new Intl.DateTimeFormat("en", { timeZone }).format(0); return timeZone; } catch { return undefined; }
}

/** The first moment of the day `days` after the day of `now`, on the computer's clock or in a time zone. */
function startOfDay(now: Date, days: number, timeZone?: string): number {
  if (!timeZone) return dayStart(now, days);
  const wall = new Date(wallAt(now.getTime(), timeZone));
  return momentOf(Date.UTC(wall.getUTCFullYear(), wall.getUTCMonth(), wall.getUTCDate() + days), timeZone);
}

/** The day of a moment in a time zone, or on this computer, as `YYYY-MM-DD`. */
export function dayOf(at: Date, timeZone?: string): string {
  const zone = zoneOf(timeZone), two = (part: number) => String(part).padStart(2, "0");
  if (zone) return new Date(wallAt(at.getTime(), zone)).toISOString().slice(0, 10);
  return `${at.getFullYear()}-${two(at.getMonth() + 1)}-${two(at.getDate())}`;
}

/** The first moment of the day `days` after the day of `now`, in a time zone or on this computer. */
export function dayStartOf(now: Date, days = 0, timeZone?: string): number {
  return startOfDay(now, days, zoneOf(timeZone));
}

/** A date without a time is the whole day in the time zone, or on this computer. */
function moment(value: string, timeZone?: string): { at: number; ends: number } {
  if (value.length !== 10) return { at: Date.parse(value), ends: Date.parse(value) };
  if (timeZone && /^\d{4}-\d{2}-\d{2}$/.test(value)) {
    const [year, month, day] = value.split("-").map(Number);
    return { at: momentOf(Date.UTC(year!, month! - 1, day!), timeZone), ends: momentOf(Date.UTC(year!, month! - 1, day! + 1), timeZone) - 1 };
  }
  const day = new Date(`${value}T00:00:00`);
  return { at: day.getTime(), ends: dayStart(day, 1) - 1 };
}

const isOpen = ({ status }: OneDbRecord) => status !== "done" && status !== "archived";

function isDue(record: OneDbRecord, due: RecordViewSpec["due"], now: Date, timeZone?: string): boolean {
  if (due === "any") return true;
  const date = record.dueAt ?? record.startAt;
  if (due === "none") return !date;
  if (!date) return false;
  const overdue = !!record.dueAt && isOpen(record) && moment(date, timeZone).ends < now.getTime();
  if (due === "overdue") return overdue;
  return !overdue && withinDays(record, due === "today" ? 1 : 7, now, timeZone);
}

function withinDays(record: Pick<OneDbRecord, "dueAt" | "startAt" | "endAt">, days: number, now: Date, timeZone?: string): boolean {
  const date = record.dueAt ?? record.startAt;
  if (!date) return false;
  const { at, ends } = moment(date, timeZone);
  // An event can go on for hours or days. The moment when it ends is not a part of it.
  const until = !record.dueAt && record.endAt ? Math.max(ends, moment(record.endAt, timeZone).ends - 1) : ends;
  return until >= startOfDay(now, 0, timeZone) && at < startOfDay(now, days, timeZone);
}

/** Whether something of it is today or on one of the days after it, `days` in all. Also what is done, or overdue since this morning. */
export function isWithinDays(record: Pick<OneDbRecord, "dueAt" | "startAt" | "endAt">, days: number, now = new Date(), timeZone?: string): boolean {
  return withinDays(record, days, now, zoneOf(timeZone));
}

/** When it begins, to sort by. A whole day begins at its midnight here, or in the time zone given. */
export const beginsAt = ({ dueAt, startAt }: Pick<OneDbRecord, "dueAt" | "startAt">, timeZone?: string): number => moment((dueAt ?? startAt)!, zoneOf(timeZone)).at;

/** As text, the way it is compared and shown. Empty for a property that the record does not have. */
export function propertyText(value: unknown): string {
  if (value === undefined || value === null) return "";
  if (Array.isArray(value)) return value.map(propertyText).join(", ");
  return typeof value === "object" ? JSON.stringify(value) : String(value);
}

/**
 * Who or what has made a record, from what each of them writes into it. The provenance comes first, because no change of a record can
 * move that, and the user can give a record of their own a property of any name. Nothing is stored for this.
 */
export function madeBy({ id, provenance, properties }: Pick<OneDbRecord, "id" | "provenance" | "properties">): { source: RecordMaker; name?: string } {
  const from = (source: RecordMaker, name?: unknown) => ({ source, ...(typeof name === "string" && name.trim() && { name: name.trim() }) });
  switch (provenance) {
    // A phone sends what the user has written there, and the id says that it came from there.
    case "user_direct": return id.startsWith("device-") && properties.device ? from("device", properties.device) : properties.taskAdmissionId ? from("chat") : from("you");
    case "agent_service": return from("agent", properties.agent);
    case "web": return properties.calendarEvent || properties.calendarTask ? from("calendar", properties.calendar) : from("other");
    case "tool_output": return properties.plugin ? from("plugin", properties.plugin) : from(properties.demo ? "example" : "other");
    case "ocr": return properties.source === "solum-native-screen" ? from("screen", properties.appName) : from("import", properties.source === "reprise" ? "Reprise" : undefined);
    case "file": return from("import");
    // The user has ticked it in the summary of a meeting. Only its words are of others.
    case "meet": return from(properties.meetingTodo ? "you" : "other");
    default: return from("other");
  }
}

const RANKS: Partial<Record<SortField, readonly string[]>> = { priority: PRIORITIES, status: STATUSES };

function sortText(record: OneDbRecord, field: SortField): string {
  if (field.startsWith("property:")) return propertyText(record.properties[field.slice("property:".length)]);
  if (field === "attachments") return String(record.attachments.length);
  if (field === "tags") return record.tags.join(", ");
  if (field === "dueAt") {
    const date = record.dueAt ?? record.startAt;
    return date ? String(moment(date).at) : "";
  }
  if (field === "source") {
    const { source, name = "" } = madeBy(record);
    return `${RECORD_SOURCES.indexOf(source)} ${name}`;
  }
  const value = record[field as "title" | "type" | "status" | "priority"];
  return RANKS[field] ? String(RANKS[field].indexOf(value)) : value;
}

/** One for all comparisons: `localeCompare` with options sets one up each time, and that took seconds for a large workspace. */
const TEXTS = new Intl.Collator(undefined, { numeric: true });

function compare(a: string, b: string): number {
  // Comparing as text puts -5 after 3, and 0.5 after 0.25 only by chance.
  const difference = Number(a) - Number(b);
  return Number.isNaN(difference) ? TEXTS.compare(a, b) : difference;
}

/** How texts are compared. The Finder keeps "한" and "é" in parts, and people type them as one letter. */
const plain = (text: string) => text.normalize("NFC").toLowerCase();

/** The records that a view shows, in its order. */
export function applyView(records: readonly OneDbRecord[], view: RecordViewSpec, now = new Date(), timeZone?: string): OneDbRecord[] {
  const zone = zoneOf(timeZone), text = plain(view.text.trim());
  const same = (a: string, b: string) => plain(a.trim()) === plain(b.trim());
  const shown = records.filter((record) =>
    record.type !== "capture" && (!view.type || record.type === view.type) && (!view.status || record.status === view.status) && (!view.priority || record.priority === view.priority)
    && (!view.source || madeBy(record).source === view.source)
    && (!view.bookmarked || !!record.bookmarkedAt)
    && view.tags.every((tag) => record.tags.some((own) => same(own, tag)))
    && view.properties.every(({ name, value }) => {
      const own = propertyText(Object.hasOwn(record.properties, name) ? record.properties[name] : undefined);
      return value.trim() ? same(own, value) : own !== "";
    })
    && isDue(record, view.due, now, zone)
    && (!text || plain([record.title, record.body, ...record.tags].join(" ")).includes(text)));
  const { sort } = view;
  if (!sort) return shown;
  // Without a value, a record is last in both directions.
  return shown.map((record) => ({ record, key: sortText(record, sort.field) })).sort((a, b) =>
    a.key === "" || b.key === "" ? Number(a.key === "") - Number(b.key === "")
      : compare(a.key, b.key) * sort.direction).map(({ record }) => record);
}

/** Every record that others are part of, with those records. */
export function partsOf(records: readonly OneDbRecord[]): Map<string, OneDbRecord[]> {
  const parts = new Map<string, OneDbRecord[]>();
  for (const record of records) {
    for (const whole of record.partOf ?? []) {
      const list = parts.get(whole);
      if (list) list.push(record);
      else parts.set(whole, [record]);
    }
  }
  return parts;
}

export interface Rollup {
  count: number;
  done: number;
  /** Of those that are not archived, as on a dashboard. Null when all are. */
  donePct: number | null;
  /** The earliest date of one that is still open. It can be in the past. */
  nextDue?: string;
}

export function rollup(parts: readonly OneDbRecord[]): Rollup {
  const done = parts.filter(({ status }) => status === "done").length;
  const counted = parts.filter(({ status }) => status !== "archived").length;
  const [nextDue] = parts.filter((part) => part.dueAt && isOpen(part)).map(({ dueAt }) => dueAt!).sort((a, b) => moment(a).ends - moment(b).ends);
  return { count: parts.length, done, donePct: counted ? Math.round((done / counted) * 100) : null, ...(nextDue && { nextDue }) };
}
