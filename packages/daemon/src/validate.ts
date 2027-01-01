import type { DashboardWidgetSpec, MemoryLayer, RecordStatus, RecordType, RepeatInput } from "@solum/core";

export class InputError extends Error {}

export type Input = Record<string, unknown>;

export const RECORD_TYPES: readonly RecordType[] = [
  "task", "event", "note", "project", "artifact", "capture", "dashboard",
];
export const RECORD_STATUSES: readonly RecordStatus[] = ["inbox", "todo", "in_progress", "done", "archived"];
export const PRIORITIES = ["low", "medium", "high"] as const;
export const MEMORY_LAYERS: readonly MemoryLayer[] = ["xltm", "ltm", "mtm", "stm", "daily", "wiki"];
export const WRITE_MODES = ["append", "replace"] as const;
const WIDGET_KINDS = ["kpi", "status_bar", "record_list", "timeline"] as const;
const WIDGET_METRICS = ["count", "overdue", "completed_pct"] as const;

export function asObject(value: unknown, label: string): Input {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new InputError(`${label} must be a JSON object.`);
  }
  return value as Input;
}

export function optString(input: Input, key: string): string | undefined {
  const value = input[key];
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string") throw new InputError(`${key} must be a string.`);
  return value;
}

export function reqString(input: Input, key: string): string {
  const value = optString(input, key);
  if (!value?.trim()) throw new InputError(`${key} is required.`);
  return value;
}

export function optEnum<T extends string>(input: Input, key: string, allowed: readonly T[]): T | undefined {
  const value = optString(input, key);
  if (value === undefined) return undefined;
  if (!allowed.includes(value as T)) throw new InputError(`${key} must be one of: ${allowed.join(", ")}.`);
  return value as T;
}

export function reqEnum<T extends string>(input: Input, key: string, allowed: readonly T[]): T {
  reqString(input, key);
  return optEnum(input, key, allowed)!;
}

export function optBoolean(input: Input, key: string): boolean | undefined {
  const value = input[key];
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "boolean") throw new InputError(`${key} must be a boolean.`);
  return value;
}

/** Accepts numeric strings too, because query parameters arrive as text. */
export function optCount(input: Input, key: string): number | undefined {
  const value = input[key];
  if (value === undefined || value === null || value === "") return undefined;
  const count = typeof value === "string" ? Number(value) : value;
  if (typeof count !== "number" || !Number.isSafeInteger(count) || count < 0) {
    throw new InputError(`${key} must be a non-negative integer.`);
  }
  return count;
}

export function optStrings(input: Input, key: string): string[] | undefined {
  const value = input[key];
  if (value === undefined || value === null) return undefined;
  if (!Array.isArray(value) || !value.every((item) => typeof item === "string")) {
    throw new InputError(`${key} must be a list of strings.`);
  }
  return value;
}

export function optDate(input: Input, key: string): string | undefined {
  const value = optString(input, key);
  if (value !== undefined && Number.isNaN(Date.parse(value))) throw new InputError(`${key} must be a date.`);
  return value;
}

/** How a task repeats, as somebody says it. What there is beside that comes from the task. */
export function optRepeat(input: Input, key: string): RepeatInput | undefined {
  if (input[key] === undefined || input[key] === null) return undefined;
  const value = asObject(input[key], key), extra = Object.keys(value).find((name) => name !== "rule" && name !== "fromDone");
  if (extra !== undefined) throw new InputError(`${key} has no "${extra}".`);
  return { rule: reqString(value, "rule"), ...(optBoolean(value, "fromDone") && { fromDone: true }) };
}

export function parseWidgets(value: unknown): DashboardWidgetSpec[] {
  if (!Array.isArray(value) || value.length === 0) throw new InputError("widgets must be a non-empty list.");
  return value.map((item) => {
    const widget = asObject(item, "widget");
    const query = asObject(widget.query ?? {}, "widget query");
    const type = optEnum(query, "type", RECORD_TYPES);
    const status = optEnum(query, "status", RECORD_STATUSES);
    const tag = optString(query, "tag");
    const limit = optCount(query, "limit");
    const metric = optEnum(widget, "metric", WIDGET_METRICS);
    return {
      id: optString(widget, "id") || crypto.randomUUID(),
      kind: reqEnum(widget, "kind", WIDGET_KINDS),
      title: reqString(widget, "title"),
      query: { ...(type && { type }), ...(status && { status }), ...(tag && { tag }), ...(limit !== undefined && { limit }) },
      ...(metric && { metric }),
    };
  });
}

export const searchFilters = (input: Input) => ({
  type: optEnum(input, "type", RECORD_TYPES),
  app: optString(input, "app"),
  since: optDate(input, "since"),
  until: optDate(input, "until"),
  // Moments are their own group of a search (#957), so one part can ask for the records alone.
  ...(optBoolean(input, "captures") === false && { captures: false as const }),
});
