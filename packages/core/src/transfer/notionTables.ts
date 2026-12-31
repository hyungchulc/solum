import { posix } from "node:path";
import { decoded } from "../memory/links.js";
import { dateOf, fieldsOf, parseCsv, withoutNotionId } from "./fields.js";
import type { Difference, Draft } from "./notes.js";
import type { ViewTable } from "./notionViews.js";
import { importLink, type Cell, type Column, type NotionPage, type NotionTable } from "./notionHtml.js";

/** The kinds whose values are only what they were when it was exported. */
const COMPUTED = new Set(["formula", "rollup"]);
const PEOPLE = new Set(["person", "people", "created_by", "last_edited_by"]);
const MOST_CHOICES = 60;
const choice = (text: string) => text.length <= MOST_CHOICES && !text.includes("\n");
const pieces = (text: string) => text.split(/, ?/).map((piece) => piece.trim()).filter(Boolean);

type Refs = NonNullable<Cell["refs"]>;

/** "Website (../Projects/Website%20<id>.md), …", or with an address of Notion. Nothing for any other text. */
export function parseRefs(text: string): Refs | undefined {
  // Longer than that, it is a text that somebody wrote.
  if (!text || text.length > 5000 || !/\.md\b|\bnotion\./.test(text)) return undefined;
  const refs: Refs = [];
  const one = /(?:([^\n]*?) \()?((?:[^\s(),]|\([^\s()]*\))+(?:\.md|\bnotion\.(?:so|com|site)\/(?:[^\s(),]|\([^\s()]*\))*))(\))?(?:, |$)/y;
  while (one.lastIndex < text.length) {
    const [, title, target, closed] = one.exec(text) ?? [];
    if (!target || (title === undefined) !== (closed === undefined)) return undefined;
    refs.push({ title: title || withoutNotionId(posix.basename(decoded(target).replace(/\?.*$/, "")).replace(/\.md$/, "")).name.replaceAll("-", " "), target });
  }
  return refs;
}

/** A date, or a time from one to another, as One DB has them. */
function when(text: string): string | undefined {
  const [from, to, more] = text.split("→").map((part) => dateOf(part));
  if (!from || more || (text.includes("→") && !to)) return undefined;
  return to ? `${from} → ${to}` : from;
}

/** A table in CSV says nothing about the kinds of its columns, so they are told from all of their values together. */
function kindOf(values: string[], isFile: (path: string) => boolean): string | undefined {
  if (!values.length) return undefined;
  if (values.every((value) => value === "Yes" || value === "No")) return "checkbox";
  if (values.every((value) => /^-?\d+(?:\.\d+)?$/.test(value) && String(Number(value)) === value)) return "number";
  if (values.every((value) => when(value))) return "date";
  if (values.every((value) => parseRefs(value))) return "relation";
  if (values.every((value) => pieces(value).every(isFile))) return "file";
  if (values.every((value) => /^https?:\/\/\S+$/.test(value))) return "url";
  if (values.every((value) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value))) return "email";
  const all = values.flatMap(pieces), seen = new Set(all);
  // Names of choices come back in other rows. A sentence with a comma does not.
  if (values.some((value) => value.includes(", "))) return all.every(choice) && seen.size < all.length ? "multi_select" : undefined;
  return values.every(choice) && new Set(values).size < values.length ? "select" : undefined;
}

function cellOf(text: string, type: string | undefined): Cell | undefined {
  if (!text) return undefined;
  if (type === "checkbox" && /^(?:yes|no)$/i.test(text)) return { value: /^yes$/i.test(text) };
  if (type === "number" && String(Number(text)) === text) return { value: Number(text) };
  if (type === "multi_select") return { value: pieces(text) };
  if (type === "file") return { value: pieces(text).map((path) => posix.basename(decoded(path))), files: pieces(text) };
  const refs = type === "relation" ? parseRefs(text) : undefined;
  return refs ? { value: refs.map(({ title }) => title), refs } : { value: text };
}

/** What the fields and properties of a record take from it. */
const stored = (cell: Cell, type: string | undefined) =>
  (typeof cell.value === "string" && /^(?:date|created_time|last_edited_time)$/.test(type ?? "") && when(cell.value)) || cell.value;

type Values = { column: Column; cell: Cell }[];

const tell = (draft: Draft, what: Difference["what"], ...names: string[]) => {
  const same = draft.differences.find((difference) => difference.what === what);
  if (!same) draft.differences.push({ what, names });
  else same.names = [...new Set([...same.names, ...names])];
};

/** What the columns say goes to the fields of the record, where the page itself has nothing for them. */
function describe(draft: Draft, values: Values): void {
  const isStatus = ({ name }: Column) => /^(?:status|상태|ステータス)$/i.test(name.normalize("NFC").trim());
  const { tags, properties, ...own } = fieldsOf(values.map(({ column, cell }): [string, unknown] => {
    const value = stored(cell, column.type);
    // Two words of one tag are one tag.
    return [column.name, /^(?:tags?|태그|タグ)$/i.test(column.name.normalize("NFC").trim()) && typeof value === "string" ? pieces(value) : value];
  }), true);
  for (const [key, value] of Object.entries(own)) if (value !== undefined && draft[key as keyof Draft] === undefined) Object.assign(draft, { [key]: value });
  draft.tags = [...new Set([...draft.tags, ...tags])];
  draft.properties = { ...properties, ...draft.properties };
  for (const { column, cell } of values) {
    if (isStatus(column) && Object.hasOwn(properties, column.name)) tell(draft, "status", String(cell.value));
    if (cell.refs && !draft.related.some(({ name }) => name === column.name)) draft.related.push({ name: column.name, refs: cell.refs });
    for (const file of cell.files ?? []) if (!draft.attached.includes(file)) draft.attached.push(file);
  }
}

const start = (path: string, identity: string, kind: Draft["kind"], title: string): Draft =>
  ({ source: path, base: path, identity, kind, title, body: "", tags: [], properties: {}, partOf: [], within: [], related: [], attached: [], differences: [] });

/** A page of an HTML export. */
export function draftOfPage(path: string, page: NotionPage, identity: string): Draft {
  const draft: Draft = { ...start(path, identity, page.isTable ? "table" : "note", page.title || withoutNotionId(posix.basename(path).replace(/\.html?$/i, "")).name), body: page.body, differences: page.differences };
  describe(draft, page.properties);
  draft.kinds = Object.fromEntries(page.properties.flatMap(({ column }) => (column.type ? [[column.name, column.type]] : [])));
  if (page.isUnread) draft.unread = true;
  if (page.comments) draft.comments = page.comments;
  if (page.icon) draft.properties = { ...draft.properties, ...(!("Icon" in draft.properties) && { Icon: page.icon }) };
  if (page.cover && !/^[a-z][a-z\d+.-]*:/i.test(page.cover)) draft.attached.push(page.cover);
  tellKinds(draft, page.properties.map(({ column }) => column));
  return draft;
}

function tellKinds(draft: Draft, columns: Column[]) {
  for (const [what, kinds] of [["computed", COMPUTED], ["people", PEOPLE]] as const) {
    const names = columns.filter(({ type }) => type && kinds.has(type)).map(({ name }) => name);
    if (names.length) tell(draft, what, ...names);
  }
}

/** The lines that Notion puts above the text of a row, in Markdown. The table says the same. */
function withoutLines(body: string, columns: Set<string>): string {
  const lines = body.split(/\r?\n/), seen = new Set<string>();
  let end = 0;
  for (; end < lines.length; end++) {
    const name = /^([^\n]*?): \S/.exec(lines[end]!)?.[1];
    // A name can have a colon itself.
    const column = name === undefined ? undefined : [...columns].find((known) => lines[end]!.startsWith(known + ": "));
    if (!column || seen.has(column)) break;
    seen.add(column);
  }
  return end ? lines.slice(end).join("\n").replace(/^(?:[ \t]*\n)+/, "") : body;
}

export interface FoundTable {
  path: string;
  /** In CSV. Otherwise it is one of a page in HTML. */
  text?: string;
  table?: NotionTable;
  /** The page that it is on. */
  on?: string;
}

/**
 * The rows of a table, and the table itself when it is a database of Notion. Notion also writes a page for each row that has a text,
 * and those get what the table says. `known` has every note until now, and gets the new ones.
 */
export function readTable({ path, text, table: html, on }: FoundTable, origin: string, known: Draft[], isFile: (from: string, link: string) => boolean, pageAt: (from: string, link: string) => Draft | undefined): ViewTable | undefined {
  const file = withoutNotionId(posix.basename(path).replace(/(?:_all)?\.csv$/i, "")), id = html?.id ?? file.id, name = html?.name || file.name;
  const [first, ...lines] = text === undefined ? [html!.columns.map((column) => column.name), ...html!.rows.map((row) => [row.title])] : parseCsv(text);
  if (!first) return undefined;
  const taken = new Set<string>();
  const columns = first.map((column): Column => {
    const label = column.trim() || "Column";
    for (let i = 1; ; i++) {
      const unique = i === 1 ? label : `${label} (${i})`;
      if (taken.has(unique)) continue;
      taken.add(unique);
      const type = html?.columns.find((other) => other.name === unique)?.type;
      return { name: unique, ...(type && { type }) };
    }
  });
  const titled = Math.max(0, columns.findIndex((column) => column.type === "title" || /^(?:name|title|이름|제목|名前|タイトル)$/i.test(column.name.normalize("NFC"))));
  const folder = posix.join(posix.dirname(path), file.name), folders = [folder, path.replace(/(?:_all)?\.csv$/i, "")], identity = id ? "notion:" + id : `${origin}\n${path}`;
  let pages = known.filter(({ source, kind }) => kind !== "row" && folders.includes(posix.dirname(source)));
  const names = new Set(columns.filter((_, i) => i !== titled).map((column) => column.name));
  // Without folders for subpages, the pages of the rows are beside the table, and only their properties tell that they are.
  if (!pages.length && id && text !== undefined) {
    pages = known.filter(({ source, kind, body, properties }) => kind === "note" && posix.dirname(source) === posix.dirname(path)
      && (withoutLines(body, names) !== body || (/\.html?$/i.test(source) && Object.keys(properties).some((key) => names.has(key)))));
  }
  const titles = lines.map((row, i) => (text === undefined ? row[0]! : row[titled]?.trim()) || `${name} ${i + 1}`), once = new Map<string, boolean>(), seen = new Map<string, number>();
  for (const title of titles) once.set(title, !once.has(title));
  // The page shows the rows of one view. When these are the same, it also tells which page each row has.
  const byTitle = new Map<string, Draft[]>(), byIdentity = new Map(known.map((draft) => [draft.identity, draft]));
  for (const draft of pages) byTitle.set(draft.title, [...(byTitle.get(draft.title) ?? []), draft]);
  const twin = html && html.rows.length === lines.length && html.rows.every((row, i) => !row.title || row.title === titles[i]) ? html.rows : undefined;
  const pageOf = titles.map((title, i): Draft | undefined => {
    const row = twin?.[i], byId = row?.id ? byIdentity.get("notion:" + row.id) : undefined;
    if (byId || row?.href) return byId || pageAt(on ?? path, row!.href!);
    const same = byTitle.get(title) ?? [];
    return same.length === 1 && once.get(title) ? same[0] : undefined;
  });

  let guessed = false;
  if (text !== undefined) columns.forEach((column, at) => {
    if (at === titled || column.type) return;
    column.type = pageOf.map((page) => page?.kinds?.[column.name]).find(Boolean);
    if (column.type) return;
    const type = kindOf(lines.map((row) => (row[at] ?? "").trim()).filter(Boolean), (link) => isFile(path, link));
    if (type) {
      column.type = type;
      guessed = true;
    }
  });
  const choices = columns.map(() => new Set<string>()), rows: Draft[] = [];
  titles.forEach((title, i) => {
    const values = columns.flatMap((column, at): Values => {
      if (at === titled) return [];
      const cell = text === undefined ? html!.rows[i]!.cells[at] : cellOf((lines[i]![at] ?? "").trim(), column.type);
      if (!cell) return [];
      if (/select|status/.test(column.type ?? "")) for (const value of [cell.value].flat()) choices[at]!.add(String(value));
      return [{ column, cell }];
    });
    const count = (seen.get(title) ?? 0) + 1, label = count > 1 ? `${title} (${count})` : title, formerly = `${identity}#${label}`;
    seen.set(title, count);
    let draft = pageOf[i];
    if (draft) {
      draft.body = /\.(?:md|markdown)$/i.test(draft.source) ? withoutLines(draft.body, names) : draft.body;
      describe(draft, values);
      draft.tags = [...new Set([...draft.tags, ...(id && name ? [name] : [])])];
    } else {
      const rowId = twin?.[i]?.id;
      draft = { ...start(`${path}#${label}`, rowId ? "notion:" + rowId : formerly, "row", title), base: on ?? path };
      describe(draft, values);
      draft.tags = [...new Set([...draft.tags, name].filter(Boolean))];
      // The search looks into texts, not into properties.
      draft.body = values.filter(({ cell }) => !cell.refs).map(({ column, cell }) => `- **${column.name}**: ${String(Array.isArray(cell.value) ? cell.value.join(", ") : cell.value).replace(/\s*\n\s*/g, " ")}`).join("\n");
      known.push(draft);
    }
    // Before a row had a page, or in another format, only the table knew it.
    if (draft.identity !== formerly) draft.formerly ??= formerly;
    rows.push(draft);
  });
  if (!id) return undefined;

  let whole = known.find((other) => other.identity === identity);
  if (!whole) known.push(whole = start(text === undefined ? `${path}#${name || "table"}` : path, identity, "table", name || "Untitled"));
  whole.kind = "table";
  if (on !== undefined && on !== whole.source) whole.within = [...new Set([...whole.within, ...known.filter(({ source }) => source === on).map((page) => page.identity)])];
  const list = columns.map((column, at) => `- **${column.name}** \`${at === titled ? "title" : column.type ?? "text"}\`${choices[at]!.size ? " " + [...choices[at]!].slice(0, 100).join(", ") : ""}`).join("\n");
  whole.body = [whole.body, list].filter(Boolean).join("\n\n");
  if (guessed) tell(whole, "guessed", ...columns.filter(({ type }, at) => type && at !== titled).map((column) => `${column.name}: ${column.type}`));
  tellKinds(whole, columns);
  for (const row of rows) if (row !== whole && !row.within.includes(identity)) row.within.push(identity);
  whole.rows = [...(whole.rows ?? []), ...rows.map((row) => row.identity)];
  return { id, name, rows: rows.length, columns: columns.map((column, at) => ({ id: column.name, name: column.name, type: at === titled ? "title" : column.type ?? "text", options: [...choices[at]!] })) };
}

/** Relations become links in the text, because only there they can be followed. `find` gives the page or row that one leads to. */
export function linkRelations(drafts: Draft[], find: (from: Draft, target: string) => Draft | undefined): void {
  const rows = new Map<string, Draft | null>();
  for (const draft of drafts) if (draft.kind === "row") rows.set(draft.title, rows.has(draft.title) ? null : draft);
  for (const draft of drafts) {
    const lines = draft.related.map(({ name, refs }) => `**${name}**: ${refs.map(({ title, target }) => {
      const other = find(draft, target) ?? rows.get(title);
      if (!other) tell(draft, "relation", title);
      return other ? importLink(title, other.identity) : title;
    }).join(", ")}`);
    if (!lines.length) continue;
    draft.body = draft.kind === "row" ? [draft.body, ...lines.map((line) => "- " + line)].filter(Boolean).join("\n") : [lines.join("  \n"), draft.body].filter(Boolean).join("\n\n");
  }
}

/**
 * What is a subpage of what, from the folders, and all of it in the order of Notion as far as an export has one: the rows as in
 * their table, and the pages as they are linked above.
 */
export function arrange(drafts: Draft[], linksOf: (draft: Draft) => Draft[]): Draft[] {
  const stems = new Map<string, Draft[]>();
  for (const draft of drafts) {
    if (draft.kind === "row" || draft.source.includes("#")) continue;
    const whole = draft.source.replace(/(?:_all)?\.[^./]+$/, ""), named = posix.join(posix.dirname(whole), withoutNotionId(posix.basename(whole)).name);
    for (const stem of new Set([whole, named])) stems.set(stem, [...(stems.get(stem) ?? []), draft]);
  }
  const links = new Map<Draft, Draft[]>(), linked = (draft: Draft) => {
    let found = links.get(draft);
    if (!found) links.set(draft, found = linksOf(draft));
    return found;
  };
  for (const draft of drafts) {
    if (draft.within.length || draft.kind === "row") continue;
    for (let folder = posix.dirname(draft.source); folder !== "."; folder = posix.dirname(folder)) {
      const found = (stems.get(folder) ?? []).filter((other) => other !== draft);
      if (!found.length) continue;
      // Two pages of the same name share a folder without their ids.
      const [one, more] = found.length === 1 ? found : found.filter((other) => linked(other).includes(draft));
      if (one && !more) draft.within = [one.identity];
      else tell(draft, "place", folder);
      break;
    }
  }
  const under = new Map<string, Draft[]>(), byIdentity = new Map(drafts.map((draft) => [draft.identity, draft]));
  for (const draft of drafts) for (const whole of draft.within) under.set(whole, [...(under.get(whole) ?? []), draft]);
  const sorted = new Set<Draft>(), visit = (first: Draft) => {
    const waiting = [first];
    for (let draft = waiting.pop(); draft; draft = waiting.pop()) {
      if (sorted.has(draft)) continue;
      sorted.add(draft);
      const below = under.get(draft.identity) ?? [], place = new Map([...(draft.rows ?? []).map((identity) => byIdentity.get(identity)), ...linked(draft)].map((other, i) => [other, i]).reverse() as [Draft, number][]);
      waiting.push(...[...below].sort((a, b) => (place.get(a) ?? Infinity) - (place.get(b) ?? Infinity) || 0).reverse());
    }
  };
  for (const draft of drafts) if (!draft.within.some((whole) => byIdentity.has(whole))) visit(draft);
  for (const draft of drafts) visit(draft);
  return [...sorted];
}
