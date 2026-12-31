import type { OneDb } from "../db/oneDb.js";
import { DEFAULT_VIEW, type RecordViewSpec } from "../db/recordViews.js";
import { SavedViews } from "../db/savedViews.js";
import type { Language } from "../languages.js";
import { columnField, fieldsOf } from "./fields.js";
import { listOf, objectOf, textIn, type Json } from "./notionApiHtml.js";

/** A column of a table, as its views speak of it. */
export interface ViewColumn {
  id: string;
  name: string;
  type: string;
  /** The choices of a select or a status. */
  options: string[];
}

/** A database that became records. Its rows have `name` as a tag. */
export interface ViewTable {
  id: string;
  name: string;
  rows: number;
  columns: ViewColumn[];
}

/** What a view of Notion has and one of One DB does not, with what it is about. */
export interface LostPart {
  what: "filter" | "sort" | "group" | "date" | "hidden";
  name: string;
}

/** A view of Notion, or one that fits the columns of a table. */
export interface FoundView {
  /** The same for the same view at the next import. */
  identity: string;
  /** What Notion calls it, such as "timeline". */
  kind: string;
  table: string;
  name: string;
  /** Nothing when Solum has nothing like it. */
  view?: RecordViewSpec;
  lost: LostPart[];
  /** Notion has said nothing about views. Only the user can want it. */
  suggested?: true;
}

const NAME_MAX = 80, TEXT_MAX = 200, MOST = 20;
/** Of the kinds of Notion. A list is a table with fewer lines, and both others show what is when. */
const MODES: Record<string, RecordViewSpec["mode"]> = { table: "Table", list: "Table", board: "Board", gallery: "Gallery", calendar: "Calendar", timeline: "Calendar" };
const SUGGESTED: Record<Language, [board: string, calendar: string]> = {
  en: ["Board", "Calendar"], ko: ["보드", "캘린더"], ja: ["ボード", "カレンダー"], "zh-Hans": ["看板", "日历"], "zh-Hant": ["看板", "行事曆"], es: ["Tablero", "Calendario"], "pt-BR": ["Quadro", "Calendário"], fr: ["Tableau", "Calendrier"], de: ["Board", "Kalender"], sv: ["Tavla", "Kalender"],
};

/** All saved views stand in one list, so each says which table it is of. */
function nameOf(table: string, name: string): string {
  const own = name.replace(/\s+/g, " ").trim().slice(0, 50);
  if (!own || own === table) return table.slice(0, NAME_MAX);
  return `${table.slice(0, NAME_MAX - own.length - 3)} · ${own}`;
}

/** Which of the columns One DB takes for a date: the same rules as for the rows. */
function dateColumn(columns: ViewColumn[]): ViewColumn | undefined {
  const dated = columns.filter(({ type }) => type === "date"), of = (field: string) => dated.find(({ name }) => columnField(name) === field);
  return of("due") ?? of("date") ?? of("start");
}

type Field = "status" | "priority" | "type";
/** The field that the values of a column go to. Nothing when they stay a property, or when another column can have the field. */
function fieldOf(column: ViewColumn, columns: ViewColumn[]): Field | "tags" | undefined {
  const field = columnField(column.name);
  if (!field || !/^(?:status|priority|type|tags)$/.test(field) || columns.some((other) => other !== column && columnField(other.name) === field)) return undefined;
  if (field !== "tags" && column.options.length && !column.options.some((option) => Object.keys(fieldsOf([[column.name, option]], true)).includes(field))) return undefined;
  return field as Field | "tags";
}

class Fitting {
  readonly spec: RecordViewSpec = structuredClone(DEFAULT_VIEW) as RecordViewSpec;
  readonly lost: LostPart[] = [];

  constructor(private readonly columns: ViewColumn[]) {}

  lose(what: LostPart["what"], name: string) {
    if (!this.lost.some((part) => part.what === what && part.name === name)) this.lost.push({ what, name });
  }

  /** Notion names a column by its id or by its name. */
  column(said: unknown): ViewColumn | undefined {
    const plain = textIn(said);
    let id = plain;
    try { id = decodeURIComponent(plain); } catch { /* It is as it is. */ }
    return this.columns.find((column) => column.id === id || column.id === plain) ?? this.columns.find((column) => column.name === plain.replace(/\s+/g, " ").trim());
  }

  /** All of it, one after the other. One DB has no "or", and no "not". */
  filter(filter: Json): void {
    const all = listOf(filter.and), any = listOf(filter.or);
    if (all.length) return all.forEach((one) => this.filter(one));
    if (any.length === 1) return this.filter(any[0]!);
    if (any.length) return this.lose("filter", [...new Set(any.flatMap((one) => this.namesIn(one)))].join(" / "));
    const column = this.column(filter.property), said = Object.entries(filter).find(([key, value]) => !["property", "type", "id"].includes(key) && typeof value === "object" && value !== null);
    if (!column) {
      const name = textIn(filter.timestamp) || textIn(filter.property);
      return void (name && this.lose("filter", name));
    }
    if (!said || !this.condition(column, objectOf(said[1]))) this.lose("filter", column.name);
  }

  private namesIn(filter: Json): string[] {
    const inner = [...listOf(filter.and), ...listOf(filter.or)];
    return inner.length ? inner.flatMap((one) => this.namesIn(one)) : [this.column(filter.property)?.name ?? (textIn(filter.timestamp) || textIn(filter.property))].filter(Boolean);
  }

  /** Whether One DB can ask the same. */
  private condition(column: ViewColumn, condition: Json): boolean {
    const { spec, columns } = this, { name, type } = column, said = Object.entries(condition).filter(([, value]) => value !== null && value !== undefined);
    if (said.length !== 1 || name.length > TEXT_MAX) return false;
    const [how, value] = said[0]!;
    if (type === "date") {
      if (dateColumn(columns) !== column || spec.due !== "any") return false;
      if (how === "is_empty") spec.due = "none";
      else if (how === "next_week") spec.due = "week";
      else return false;
      return true;
    }
    if (how === "is_not_empty") return !columnField(name) && type !== "title" && this.property(name, "");
    const isExact = how === "equals" && /^(?:select|status|checkbox|number|rich_text|url|email|phone_number)$/.test(type), isTag = how === "contains" && type === "multi_select";
    if ((!isExact && !isTag) || !["string", "number", "boolean"].includes(typeof value)) return false;
    const { tags, properties, ...own } = fieldsOf([[name, isTag || columnField(name) === "tags" ? [value] : value]], true);
    // A list of several choices is one value here, so only tags can be asked for one of them.
    if (Object.hasOwn(properties, name)) return !isTag && this.property(name, String(value));
    const field = fieldOf(column, columns);
    if (!field) return false;
    if (field === "tags") return tags.length === 1 && spec.tags.length < MOST && !!spec.tags.push(tags[0]!);
    if (spec[field] || own[field] === undefined) return false;
    Object.assign(spec, { [field]: own[field] });
    return true;
  }

  private property(name: string, value: string): boolean {
    const { properties } = this.spec;
    if (value.length > TEXT_MAX || properties.length >= MOST || properties.some((other) => other.name === name)) return false;
    properties.push({ name, value });
    return true;
  }

  /** One DB sorts by one thing. The first one is what the view is about. */
  sort(sorts: Json[]): void {
    for (const sort of sorts) {
      const column = this.column(sort.property), name = column?.name ?? (textIn(sort.timestamp) || textIn(sort.property));
      if (!column || this.spec.sort || column.name.length > TEXT_MAX - "property:".length) {
        if (name) this.lose("sort", name);
        continue;
      }
      const field = column.type === "title" ? "title" : column === dateColumn(this.columns) ? "dueAt" : fieldOf(column, this.columns) ?? (`property:${column.name}` as const);
      this.spec.sort = { field, direction: sort.direction === "descending" ? -1 : 1 };
    }
  }

  group(said: unknown): boolean {
    const column = this.column(said), field = column && fieldOf(column, this.columns);
    if (!field || field === "tags") {
      this.lose("group", column?.name ?? textIn(said));
      return false;
    }
    this.spec.group = field;
    return true;
  }
}

/** What One DB can show of a view of Notion. */
export function viewOf(id: string, data: Json, table: ViewTable): FoundView {
  const kind = textIn(data.type), found = { identity: "notion:" + id, kind, table: table.name, name: nameOf(table.name, textIn(data.name)) }, mode = Object.hasOwn(MODES, kind) ? MODES[kind]! : undefined;
  if (!mode) return { ...found, lost: [] };
  const fit = new Fitting(table.columns), configuration = objectOf(data.configuration), { spec } = fit;
  // Only the rows of this table.
  if (table.name.trim()) spec.tags.push(table.name.slice(0, TEXT_MAX));
  spec.mode = mode;
  const group = objectOf(configuration.group_by).property_id;
  // Columns or days that One DB cannot tell apart would show nothing. A table shows all of it.
  if (mode === "Board" && !fit.group(group)) spec.mode = "Table";
  if (mode !== "Board" && group !== undefined) fit.lose("group", fit.column(group)?.name ?? textIn(group));
  const under = objectOf(configuration.sub_group_by).property_id;
  if (under !== undefined) fit.lose("group", fit.column(under)?.name ?? textIn(under));
  if (mode === "Calendar") {
    const column = fit.column(configuration.date_property_id);
    if (!column || column !== dateColumn(table.columns)) {
      fit.lose("date", column?.name ?? textIn(configuration.date_property_id));
      spec.mode = "Table";
    }
  }
  fit.filter(objectOf(data.filter));
  for (const [property, condition] of Object.entries(objectOf(data.quick_filters))) fit.filter({ property, ...objectOf(condition) });
  fit.sort(listOf(data.sorts));
  // One DB shows the same of every record.
  for (const { property_id: hidden, visible } of listOf(configuration.properties)) if (visible === false) fit.lose("hidden", fit.column(hidden)?.name ?? textIn(hidden));
  return { ...found, view: spec, lost: fit.lost };
}

/** For a table of which no view came: a board where its status is one of Solum, and a calendar where it has a date. */
export function suggestedViews({ id, name, rows, columns }: ViewTable, language: Language): FoundView[] {
  if (!rows || !name.trim()) return [];
  const status = columns.find((column) => columnField(column.name) === "status" && /^(?:status|select)$/.test(column.type)), [board, calendar] = SUGGESTED[language];
  const one = (kind: "board" | "calendar", mode: RecordViewSpec["mode"]): FoundView =>
    ({ identity: `notion:${id}#${kind}`, kind, table: name, name: nameOf(name, kind === "board" ? board : calendar), view: { ...structuredClone(DEFAULT_VIEW), mode, tags: [name.slice(0, TEXT_MAX)] }, lost: [], suggested: true });
  return [...(status && status.options.length && fieldOf(status, columns) === "status" ? [one("board", "Board")] : []), ...(dateColumn(columns) ? [one("calendar", "Calendar")] : [])];
}

export interface PlannedView extends Omit<FoundView, "view"> {
  /**
   * "none": Solum has nothing like it. "edited": the user has changed here what has changed there. "deleted": the user has deleted it here.
   * Only "create", "update" and "deleted" can be chosen.
   */
  action: "create" | "update" | "duplicate" | "edited" | "deleted" | "none";
  mode?: RecordViewSpec["mode"];
  /** It comes when the user says nothing about it. */
  ticked?: true;
}

interface Written {
  name: string;
  /** As it is called here, when another one had the name. */
  named: string;
  view: RecordViewSpec;
}

interface ViewPlan {
  shown: PlannedView;
  found: FoundView;
  id?: string;
  patch?: { name?: string; view?: RecordViewSpec };
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

function planOne(saved: SavedViews, found: FoundView, taken: Set<string>): ViewPlan {
  const { view, ...told } = found, plan = (action: PlannedView["action"], name = found.name, more: Partial<ViewPlan> = {}): ViewPlan =>
    
    ({ shown: { ...told, name, action, ...(view && { mode: view.mode }), ...((action === "update" || (action === "create" && !found.suggested)) && { ticked: true }) }, found, ...more });
  if (!view) return plan("none");
  const free = () => {
    let name = found.name;
    for (let i = 2; taken.has(name); i++) name = `${found.name.slice(0, NAME_MAX - 6)} (${i})`;
    taken.add(name);
    return name;
  };
  const before = saved.imported(found.identity);
  if (!before) return plan("create", free());
  const written = before.written as Written;
  if (!before.exists) return plan("deleted", free());
  // Its name is in the language that it was made in.
  if (found.suggested) return plan("duplicate", before.view?.name);
  // Of a newer version of Solum, for example.
  if (!before.view) return plan("edited");
  const here = before.view, patch: NonNullable<ViewPlan["patch"]> = {};
  let edited = false;
  if (!same(written.view, view) && !same(here.view, view)) {
    if (same(here.view, written.view)) patch.view = view;
    else edited = true;
  }
  if (written.name !== found.name && here.name !== found.name) {
    if (here.name !== written.named) edited = true;
    else if (!taken.has(found.name)) {
      patch.name = found.name;
      taken.add(found.name);
    }
  }
  if (edited) return plan("edited", here.name);
  return Object.keys(patch).length ? plan("update", patch.name ?? here.name, { id: here.id, patch }) : plan("duplicate", here.name);
}

export function planViews(db: OneDb, found: FoundView[]): ViewPlan[] {
  if (!found.length) return [];
  const saved = new SavedViews(db), taken = new Set(saved.names());
  return found.map((one) => planOne(saved, one, taken));
}

/** Writes those of the plan that are `chosen`, or that come by themselves. Within the transaction of the import. */
export function writeViews(db: OneDb, plans: ViewPlan[], chosen?: ReadonlySet<string>): number {
  const saved = new SavedViews(db);
  let written = 0;
  for (const { shown, found, id, patch } of plans) {
    if (!["create", "update", "deleted"].includes(shown.action) || !(chosen ? chosen.has(shown.identity) : shown.ticked)) continue;
    const made = id === undefined ? saved.create(shown.name, found.view) : saved.update(id, patch!)!;
    saved.remember(shown.identity, made.id, { name: found.name, named: made.name, view: found.view! } satisfies Written);
    written++;
  }
  return written;
}
