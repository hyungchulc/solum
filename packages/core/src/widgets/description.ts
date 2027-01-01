import type { RecordStatus, RecordType, WidgetButton, WidgetPart, WidgetQuery, WidgetSpec, WidgetWhen } from "../types.js";

/**
 * The description of a widget of the user's own, which a model writes from a wish such as "a widget with the bills of this month that I can
 * check off". It is data and nothing else: parts from a fixed list, a query and buttons from a fixed list. The computer turns it into values
 * (values.ts), and whoever shows it only draws those, so a phone can take the same one. docs/widgets.md describes it with examples.
 *
 * What is not known here is refused, with a reason that says what would be right, because it goes back to the model that wrote it.
 * The desktop app imports this file too, so nothing here may need Node at run time.
 */
export const WIDGET_VERSION = 1;
export const WIDGET_LIMITS = { parts: 6, buttons: 3, listed: 20, days: 31, title: 60, label: 40, text: 500, question: 300, words: 80, tag: 60, choices: 10, problems: 8, /** Saved ones, so that all of them have a place on the first screen. */ saved: 16 } as const;
export const USAGE_PERIODS = ["today", "this_week", "this_month", "last_7_days", "last_30_days"] as const satisfies readonly WidgetPart["period"][];
export const USAGE_GROUPS = ["total", "model", "day"] as const satisfies readonly WidgetPart["groupBy"][];
export const WIDGET_SIZES = ["small", "medium", "large"] as const satisfies readonly WidgetSpec["size"][];
export const WIDGET_TONES = ["neutral", "info", "success", "warning", "destructive"] as const satisfies readonly WidgetPart["tone"][];
/** What is on the screen is not among them: a title of a capture is what a window showed. */
export const WIDGET_TYPES = ["task", "event", "note", "project", "artifact"] as const satisfies readonly RecordType[];
export const WIDGET_BUTTONS = ["check_off", "write_note", "ask_home"] as const satisfies readonly WidgetButton["do"][];

const STATUSES = ["inbox", "todo", "in_progress", "done", "archived"] as const satisfies readonly RecordStatus[];
const PRIORITIES = ["low", "medium", "high"] as const;
const SORTS = ["due", "start", "done", "created", "changed", "title", "priority"] as const satisfies readonly WidgetQuery["sort"][];
const BY = ["due", "start", "done", "created", "changed"] as const satisfies readonly WidgetWhen["by"][];
const IN = ["overdue", "today", "tomorrow", "this_week", "this_month", "next_days", "last_days"] as const satisfies readonly WidgetWhen["in"][];

/** What each kind has beside `kind`, `title` and `tone`, and which of that it cannot do without. */
const KINDS: Record<WidgetPart["kind"], { needs?: (keyof WidgetPart)[]; may?: (keyof WidgetPart)[] }> = {
  kpi: { needs: ["query"] }, record_list: { needs: ["query"] }, check_list: { needs: ["query"] }, progress: { needs: ["query"] },
  usage: { needs: ["period", "groupBy"] },
  chart: { needs: ["query"], may: ["style"] }, clock: { may: ["zone"] }, countdown: { may: ["to", "query"] }, text: { needs: ["text"] }, buttons: { needs: ["buttons"] },
};
export const WIDGET_KINDS = Object.keys(KINDS) as WidgetPart["kind"][];
export const isList = ({ kind }: WidgetPart) => kind === "record_list" || kind === "check_list";

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const chars = (text: string) => [...text].length;
/** With a scheme, with www, or with a path behind a name such as example.org. */
const ADDRESS = /\b[a-z][a-z0-9+.-]*:\/\/|\bjavascript:|\bdata:\w+\/|\bwww\.|\b(?:[a-z0-9-]+\.)+[a-z]{2,}\/\S/i;
const MARKUP = /<\/?[a-z!]/i;

export type WidgetReading = { widget: WidgetSpec } | { problems: string[] };

/** Reads a description of any origin. Either all of it is right, or nothing of it is taken. */
export function readWidget(value: unknown): WidgetReading {
  const problems: string[] = [];
  const wrong = (where: string, what: string): undefined => { problems.push(`${where}: ${what}`); return undefined; };
  const known = (input: Record<string, unknown>, where: string, names: readonly string[]) => {
    for (const name of Object.keys(input)) if (!names.includes(name)) wrong(where, `there is no "${name.slice(0, 40)}" here. Known: ${names.join(", ")}.`);
  };
  const oneOf = <T extends string>(given: unknown, where: string, all: readonly T[]): T | undefined =>
    all.includes(given as T) ? given as T : wrong(where, `${JSON.stringify(given)?.slice(0, 60) ?? "nothing"} is not known. Use one of: ${all.join(", ")}.`);
  const text = (given: unknown, where: string, most: number): string | undefined => {
    if (typeof given !== "string" || !given.trim()) return wrong(where, "this must be text and not empty.");
    if (chars(given.trim()) > most) return wrong(where, `at most ${most} characters.`);
    if (/[\u0000-\u0009\u000b-\u001f\u007f]/.test(given)) return wrong(where, "no control characters.");
    if (ADDRESS.test(given)) return wrong(where, "no address of the web. A widget shows only what is in Solum.");
    if (MARKUP.test(given)) return wrong(where, "no HTML and no script. Write plain text.");
    return given.trim();
  };
  const line = (given: unknown, where: string, most: number) => text(typeof given === "string" ? given.replace(/\s+/g, " ") : given, where, most);
  const list = <T extends string>(given: unknown, where: string, read: (item: unknown, where: string) => T | undefined): T[] | undefined => {
    if (!Array.isArray(given) || !given.length) return wrong(where, 'this must be a list and not empty, such as ["task"]. Leave it out when it does not matter.');
    if (given.length > WIDGET_LIMITS.choices) return wrong(where, `at most ${WIDGET_LIMITS.choices}.`);
    return [...new Set(given.flatMap((item) => read(item, where) ?? []))];
  };
  const days = (given: unknown, where: string) => Number.isInteger(given) && (given as number) >= 1 && (given as number) <= WIDGET_LIMITS.days ? given as number : wrong(where, `this must be a whole number from 1 to ${WIDGET_LIMITS.days}.`);

  function when(given: unknown, where: string): WidgetWhen | undefined {
    if (!isObject(given)) return wrong(where, 'this must be an object such as {"by":"due","in":"today"}.');
    known(given, where, ["by", "in", "days"]);
    const by = oneOf(given.by, `${where}.by`, BY), span = oneOf(given.in, `${where}.in`, IN), counted = span === "next_days" || span === "last_days";
    if (span && counted !== (given.days !== undefined)) return wrong(`${where}.days`, counted ? `"${span}" needs days, from 1 to ${WIDGET_LIMITS.days}.` : `"${span}" takes no days. Use next_days or last_days for a number of days.`);
    const count = counted ? days(given.days, `${where}.days`) : undefined;
    if (span === "overdue" && by && by !== "due") return wrong(where, '"overdue" goes only with "by":"due".');
    return by && span && { by, in: span, ...(count && { days: count }) };
  }

  function query(given: unknown, where: string, kind: WidgetPart["kind"]): WidgetQuery | undefined {
    if (!isObject(given)) return wrong(where, "this must be an object.");
    known(given, where, ["types", "statuses", "priorities", "tags", "words", "when", "sort", "limit"]);
    const types = given.types === undefined ? undefined : list(given.types, `${where}.types`, (item, at) => item === "capture" ? wrong(at, "a widget shows nothing that was on the screen. That is only in the Timeline.") : oneOf(item, at, WIDGET_TYPES));
    const statuses = given.statuses === undefined ? undefined : list(given.statuses, `${where}.statuses`, (item, at) => oneOf(item, at, STATUSES));
    const priorities = given.priorities === undefined ? undefined : list(given.priorities, `${where}.priorities`, (item, at) => oneOf(item, at, PRIORITIES));
    const tags = given.tags === undefined ? undefined : list(given.tags, `${where}.tags`, (item, at) => line(typeof item === "string" ? item.replace(/^\s*#/, "") : item, at, WIDGET_LIMITS.tag));
    const words = given.words === undefined ? undefined : line(given.words, `${where}.words`, WIDGET_LIMITS.words);
    const span = given.when === undefined ? undefined : when(given.when, `${where}.when`);
    const sort = given.sort === undefined ? undefined : oneOf(given.sort, `${where}.sort`, SORTS);
    const limit = given.limit === undefined ? wrong(`${where}.limit`, `every query needs a limit, from 1 to ${WIDGET_LIMITS.listed}.`)
      : Number.isInteger(given.limit) && (given.limit as number) >= 1 && (given.limit as number) <= WIDGET_LIMITS.listed ? given.limit as number : wrong(`${where}.limit`, `this must be a whole number from 1 to ${WIDGET_LIMITS.listed}.`);
    if (kind === "check_list" && types && (types.length !== 1 || types[0] !== "task")) wrong(`${where}.types`, 'only tasks can be checked off, so a check_list has "types":["task"]. Use record_list for the others.');
    if (kind === "progress" && statuses) wrong(`${where}.statuses`, "progress compares what is done with all of it, so it takes no statuses.");
    if (kind === "chart" && (given.when === undefined || span?.in === "overdue")) wrong(`${where}.when`, 'a chart counts for each day, so it needs a span of days, such as {"by":"done","in":"last_days","days":7}.');
    if (kind === "countdown" && span && span.by !== "due" && span.by !== "start") wrong(`${where}.when.by`, 'a countdown goes to something that comes, so use "due" or "start".');
    return { ...(kind === "check_list" ? { types: ["task" as const] } : types && { types }), ...(statuses && { statuses }), ...(priorities && { priorities }), ...(tags && { tags }), ...(words && { words }), ...(span && { when: span }), ...(sort && { sort }), ...(limit && { limit }) };
  }

  function button(given: unknown, where: string): WidgetButton | undefined {
    if (!isObject(given)) return wrong(where, 'this must be an object such as {"do":"write_note"}.');
    const does = oneOf(given.do, `${where}.do`, WIDGET_BUTTONS), label = given.label === undefined ? undefined : line(given.label, `${where}.label`, WIDGET_LIMITS.label);
    if (!does) return undefined;
    known(given, where, ["do", "label", ...(does === "ask_home" ? ["question"] : [])]);
    if (does !== "ask_home") return { do: does, ...(label && { label }) };
    const question = line(given.question, `${where}.question`, WIDGET_LIMITS.question);
    return question ? { do: does, question, ...(label && { label }) } : undefined;
  }

  function part(given: unknown, where: string): WidgetPart | undefined {
    if (!isObject(given)) return wrong(where, "this must be an object.");
    const kind = oneOf(given.kind, `${where}.kind`, WIDGET_KINDS);
    if (!kind) return undefined;
    const { needs = [], may = [] } = KINDS[kind];
    known(given, `${where} (${kind})`, ["kind", "title", "tone", ...needs, ...may]);
    for (const name of needs) if (given[name] === undefined) wrong(`${where}.${name}`, `a ${kind} needs this.`);
    const title = given.title === undefined ? undefined : line(given.title, `${where}.title`, WIDGET_LIMITS.title), tone = given.tone === undefined ? undefined : oneOf(given.tone, `${where}.tone`, WIDGET_TONES);
    const has = (name: keyof WidgetPart) => given[name] !== undefined && (needs.includes(name) || may.includes(name));
    const read: WidgetPart = { kind, ...(title && { title }), ...(tone && { tone }) };
    if (has("period")) read.period = oneOf(given.period, `${where}.period`, USAGE_PERIODS);
    if (has("groupBy")) read.groupBy = oneOf(given.groupBy, `${where}.groupBy`, USAGE_GROUPS);
    if (has("query")) read.query = query(given.query, `${where}.query`, kind);
    if (kind === "chart") read.style = given.style === undefined ? "bar" : oneOf(given.style, `${where}.style`, ["bar", "line"] as const);
    if (has("zone")) read.zone = typeof given.zone === "string" && isZone(given.zone) ? given.zone : wrong(`${where}.zone`, 'this must be the name of a time zone, such as "Asia/Tokyo".');
    if (kind === "countdown" && (given.to === undefined) === (given.query === undefined)) wrong(where, 'a countdown has either "to" with a date or "query", which finds what comes next.');
    if (has("to")) read.to = typeof given.to === "string" && isMoment(given.to) ? given.to : wrong(`${where}.to`, "this must be a day that there is, as YYYY-MM-DD, or a local time as YYYY-MM-DDTHH:MM.");
    if (has("text")) read.text = text(given.text, `${where}.text`, WIDGET_LIMITS.text);
    if (has("buttons")) {
      if (!Array.isArray(given.buttons) || !given.buttons.length || given.buttons.length > WIDGET_LIMITS.buttons) wrong(`${where}.buttons`, `this must be a list with 1 to ${WIDGET_LIMITS.buttons} buttons.`);
      else read.buttons = given.buttons.flatMap((item, at) => button(item, `${where}.buttons[${at}]`) ?? []);
    }
    return read;
  }

  if (!isObject(value)) return { problems: ["widget: this must be a JSON object."] };
  known(value, "widget", ["version", "title", "size", "parts"]);
  if (value.version !== WIDGET_VERSION) wrong("version", `this must be ${WIDGET_VERSION}.`);
  const title = line(value.title, "title", WIDGET_LIMITS.title), size = oneOf(value.size, "size", WIDGET_SIZES);
  let parts: WidgetPart[] = [];
  if (!Array.isArray(value.parts) || !value.parts.length || value.parts.length > WIDGET_LIMITS.parts) wrong("parts", `this must be a list with 1 to ${WIDGET_LIMITS.parts} parts.`);
  else parts = value.parts.flatMap((item, at) => part(item, `parts[${at}]`) ?? []);
  if (parts.some(({ buttons }) => buttons?.some((one) => one.do === "check_off")) && !parts.some((one) => isList(one) && (!one.query?.types || one.query.types.includes("task"))))
    wrong("parts", "the button check_off checks off the first task of a list in the same widget, so the widget needs a record_list or a check_list with tasks.");
  return problems.length ? { problems: problems.slice(0, WIDGET_LIMITS.problems) } : { widget: { version: WIDGET_VERSION, title: title!, size: size!, parts } };
}

/** For a description that has to be right already, such as one from the app. */
export function checkedWidget(value: unknown): WidgetSpec {
  const read = readWidget(value);
  if ("problems" in read) throw new TypeError(read.problems.join(" "));
  return read.widget;
}

function isZone(name: string): boolean {
  if (!name || name.length > 60) return false;
  try { new Intl.DateTimeFormat("en", { timeZone: name }); return true; } catch { return false; }
}

/** A day that there is, with a local time or without. */
function isMoment(text: string): boolean {
  const [, year, month, day, hour = "0", minute = "0"] = /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2}))?$/.exec(text) ?? [];
  if (!year) return false;
  const at = new Date(Number(year), Number(month) - 1, Number(day), Number(hour), Number(minute));
  return at.getMonth() === Number(month) - 1 && at.getDate() === Number(day) && Number(hour) < 24 && Number(minute) < 60;
}

/** What it says to be the user's own words. */
export const textsOf = ({ parts }: WidgetSpec): string[] => parts.flatMap(({ text }) => text ?? []);
export const sameWidget = (a: WidgetSpec, b: WidgetSpec): boolean => canonical(a) === canonical(b);
/** With the names of everything in one order, however it was written. */
const canonical = (value: unknown): string => JSON.stringify(value, (_, item: unknown) => isObject(item) ? Object.fromEntries(Object.keys(item).sort().map((name) => [name, item[name]])) : item);

/** How many lines its lists have at most. Undefined when it has none. */
export const linesOf = ({ parts }: WidgetSpec): number | undefined => {
  const lists = parts.filter(isList).map(({ query }) => query!.limit!);
  return lists.length ? Math.max(...lists) : undefined;
};
/** What the user changes by hand: the name, the size and how many lines a list has. */
export function changedByHand(widget: WidgetSpec, { title = widget.title, size = widget.size, lines }: { title?: string; size?: WidgetSpec["size"]; lines?: number }): WidgetSpec {
  return checkedWidget({ ...widget, title, size, parts: widget.parts.map((part) => lines === undefined || !isList(part) || lines === linesOf(widget) ? part : { ...part, query: { ...part.query, limit: lines } }) });
}
