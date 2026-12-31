import { zoneOffset } from "../scheduler/cron.js";

/**
 * What Notion's API says, written in the form of Notion's own HTML export. So there is one reader for both, and a page has the same
 * text, the same columns and the same identity whichever way it came.
 */

export type Json = Record<string, unknown>;
export const objectOf = (value: unknown): Json => (typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Json) : {});
export const listOf = (value: unknown): Json[] => (Array.isArray(value) ? value.map(objectOf) : []);
export const textIn = (value: unknown): string => (typeof value === "string" ? value : "");
/** An id as it is in the names of an export: 32 digits, and nothing for anything else. */
export const plainId = (value: unknown): string => {
  const id = textIn(value).replaceAll("-", "").toLowerCase();
  return /^[0-9a-f]{32}$/.test(id) ? id : "";
};
export const notionAddress = (id: string) => `https://www.notion.so/${id}`;
export const plainText = (value: unknown): string => listOf(value).map((run) => textIn(run.plain_text)).join("");

const SIGNS: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" };
const safe = (text: string) => text.replace(/[&<>"]/g, (sign) => SIGNS[sign]!);
const lines = (text: string) => safe(text).replace(/\r?\n/g, "<br/>");

/** One block with those below it. */
export interface NotionBlock {
  id: string;
  type: string;
  /** What stands under the name of its type. */
  data: Json;
  children: NotionBlock[];
  /** The address of its file: one that was saved, or somebody else's. */
  file?: { href: string; name: string };
}

export interface PageParts {
  id: string;
  title: string;
  /** Solum could not read all of it, so the import leaves it alone. */
  unread: boolean;
  icon: string;
  cover: string;
  description: string;
  /** Names of what the API does not give. */
  notGiven: string[];
  body: string;
  /** Below the text of the page. */
  comments?: string;
  /** The sources of a database that has several, with how many rows each has. */
  sources?: string[];
  properties?: [name: string, property: Json][];
}

/** What a property needs to know of the other pages and of its files. */
export interface CellContext {
  titleOf(id: string): string;
  /** The address of the file of a property, by its place in it. */
  fileAt(property: Json, index: number): string | undefined;
}

/** Links within Notion can be without the name of the site. One that leads nowhere is only its text. */
function hrefOf(raw: string): string {
  if (/^[a-z][a-z\d+.-]*:/i.test(raw)) return raw;
  return raw.startsWith("/") ? "https://www.notion.so" + raw : "";
}

const linkOf = (run: Json) => {
  const mention = objectOf(run.mention), id = plainId(objectOf(mention.page).id) || plainId(objectOf(mention.database).id);
  return id ? notionAddress(id) : hrefOf(textIn(run.href));
};
const noted = (run: Json, name: string) => (objectOf(run.annotations)[name] === true ? name : "");
const around = (tag: string) => (_: string, inner: string) => `<${tag}>${inner}</${tag}>`;
/** From the outside to the inside. Pieces beside each other that share one are within one, because Markdown has no "**a****b**". */
const MARKS: [of: (run: Json) => string, wrap: (value: string, inner: string) => string][] = [
  [(run) => textIn(objectOf(run.annotations).color).replace(/^default$/, ""), (color, inner) => `<mark class="highlight-${safe(color)}">${inner}</mark>`],
  [(run) => noted(run, "underline"), (_, inner) => `<span style="border-bottom:0.05em solid">${inner}</span>`],
  [linkOf, (href, inner) => `<a href="${safe(href)}">${inner}</a>`],
  [(run) => noted(run, "bold"), around("strong")], [(run) => noted(run, "italic"), around("em")], [(run) => noted(run, "strikethrough"), around("del")], [(run) => noted(run, "code"), around("code")],
];

export function richText(value: unknown): string {
  const write = (runs: Json[], depth: number): string => {
    const mark = MARKS[depth];
    if (!mark) return runs.map((run) => (run.type === "equation" ? formula(textIn(objectOf(run.equation).expression)) : lines(textIn(run.plain_text)))).join("");
    let out = "";
    for (let from = 0, to = 0; from < runs.length; from = to) {
      const kind = mark[0](runs[from]!);
      while (to < runs.length && mark[0](runs[to]!) === kind) to++;
      const inner = write(runs.slice(from, to), depth + 1);
      out += kind ? mark[1](kind, inner) : inner;
    }
    return out;
  };
  return write(listOf(value), 0);
}

const formula = (tex: string) => `<span class="katex"><annotation>${safe(tex)}</annotation></span>`;
const caption = (data: Json) => (listOf(data.caption).length ? `<figcaption>${richText(data.caption)}</figcaption>` : "");
const link = (href: string, name: string) => `<a href="${safe(href)}">${safe(name || href)}</a>`;
const notGiven = (names: string[]) => names.map((name) => `<div class="not-given">${safe(name)}</div>`).join("");
/** What one of Notion's own icons or a picture is has no place in Solum. */
export const emojiOf = (icon: unknown) => textIn(objectOf(icon).emoji);

const LISTS: Record<string, [tag: string, kind: string]> = { bulleted_list_item: ["ul", "bulleted_list"], numbered_list_item: ["ol", "numbered_list"], to_do: ["ul", "to_do_list"], toggle: ["ul", "toggle"] };
/** They show what is elsewhere on the page. */
const NOTHING = new Set(["breadcrumb", "table_of_contents"]);

export function blocksHtml(blocks: NotionBlock[], titleOf: (id: string) => string): string {
  const inside = (block: NotionBlock) => blocksHtml(block.children, titleOf), indented = (block: NotionBlock) => (block.children.length ? `<div class="indented">${inside(block)}</div>` : "");
  const toggle = (block: NotionBlock) => `<details open=""><summary>${richText(block.data.rich_text)}</summary>${inside(block)}</details>`;
  const one = (block: NotionBlock): string => {
    const { type, data, file } = block, text = () => richText(data.rich_text), url = textIn(data.url);
    if (NOTHING.has(type)) return "";
    if (/^heading_[1-6]$/.test(type)) return block.children.length ? toggle(block) : `<h${type.slice(-1)}>${text()}</h${type.slice(-1)}>`;
    switch (type) {
      case "paragraph": return `<p>${text()}</p>${indented(block)}`;
      case "bulleted_list_item": case "numbered_list_item": return `<li>${text()}${inside(block)}</li>`;
      case "to_do": return `<li><input type="checkbox"${data.checked === true ? ' checked=""' : ""}/>${text()}${inside(block)}</li>`;
      case "toggle": return `<li>${toggle(block)}</li>`;
      case "quote": return `<blockquote>${text()}${inside(block)}</blockquote>`;
      case "callout": return `<figure class="callout">${emojiOf(data.icon) && `<div><span class="icon">${safe(emojiOf(data.icon))}</span></div>`}<div>${text()}${inside(block)}</div></figure>`;
      case "code": return `<pre class="code"><code class="language-${safe(textIn(data.language))}">${safe(plainText(data.rich_text))}</code></pre>${listOf(data.caption).length ? `<p>${richText(data.caption)}</p>` : ""}`;
      case "equation": return `<figure class="equation">${formula(textIn(data.expression))}</figure>`;
      case "divider": return "<hr/>";
      case "table": return `<table class="simple-table"><tbody>${block.children.map((row) => `<tr>${(Array.isArray(row.data.cells) ? row.data.cells : []).map((cell) => `<td>${richText(cell)}</td>`).join("")}</tr>`).join("")}</tbody></table>`;
      case "column_list": return `<div class="column-list">${inside(block)}</div>`;
      case "column": return `<div class="column">${inside(block)}</div>`;
      case "synced_block": return inside(block);
      case "child_page": case "child_database": return `<p>${link(notionAddress(block.id), textIn(data.title).trim() || titleOf(block.id))}</p>`;
      case "link_to_page": {
        const id = plainId(data.page_id) || plainId(data.database_id);
        return id ? `<p>${link(notionAddress(id), titleOf(id))}</p>` : notGiven([type]);
      }
      case "bookmark": return `<figure><a href="${safe(url)}" class="bookmark"><div class="bookmark-title">${safe(url)}</div></a>${caption(data)}</figure>`;
      case "embed": case "link_preview": return url ? `<figure><div class="source">${link(url, "")}</div>${caption(data)}</figure>` : notGiven([type]);
      case "image": return file ? `<figure class="image"><img src="${safe(file.href)}"/>${caption(data)}</figure>` : notGiven([type]);
      case "video": case "audio": case "pdf": case "file": return file ? `<figure><div class="source">${link(file.href, file.name)}</div>${caption(data)}</figure>` : notGiven([type]);
      // One that is newer than this, or that Notion keeps to itself. Its text comes when there is one.
      default: return `${notGiven([textIn(data.block_type) || type])}<p>${richText(data.rich_text ?? data.title)}</p>${inside(block)}`;
    }
  };
  let out = "";
  for (let from = 0, to = 0; from < blocks.length; from = to) {
    const list = LISTS[blocks[from]!.type], start = blocks[from]!.data.list_start_index;
    if (!list) {
      out += one(blocks[to++]!);
      continue;
    }
    while (to < blocks.length && blocks[to]!.type === blocks[from]!.type) to++;
    out += `<${list[0]} class="${list[1]}"${typeof start === "number" ? ` start="${start}"` : ""}>${blocks.slice(from, to).map(one).join("")}</${list[0]}>`;
  }
  return out;
}

/** A moment with a zone beside it, instead of in it, is one in that zone. */
function moment(text: string, zone: string): string {
  if (!/T\d\d:\d\d/.test(text) || /(?:Z|[+-]\d\d:?\d\d)$/i.test(text)) return text;
  const local = Date.parse(text + "Z");
  try {
    const offset = zone ? zoneOffset(zone) : () => 0;
    return new Date(local - offset(local - offset(local))).toISOString();
  } catch {
    return text;
  }
}
function dateText(value: unknown): string {
  const { start, end, time_zone: zone } = objectOf(value), [from, to] = [start, end].map((at) => moment(textIn(at), textIn(zone)));
  return to ? `${from} → ${to}` : from!;
}
/** Without the right to see who the people of the workspace are, Notion gives only their ids. */
const personText = (value: Json) => textIn(value.name) || textIn(objectOf(value.person).email) || textIn(value.id);

/** The kinds that an export calls by another name than the API. */
const KINDS: Record<string, string> = { rich_text: "text", people: "person", files: "file", unique_id: "auto_increment_id" };
export const kindOf = (type: string) => KINDS[type] ?? type;

/** A value as the text that it is, also within a formula or a rollup. */
function valueText(property: Json, context: CellContext): string {
  const type = textIn(property.type), value = property[type];
  switch (type) {
    case "title": case "rich_text": return plainText(value);
    case "string": case "url": case "email": case "phone_number": return textIn(value);
    case "number": return typeof value === "number" ? String(value) : "";
    case "checkbox": case "boolean": return typeof value === "boolean" ? String(value) : "";
    case "select": case "status": return textIn(objectOf(value).name);
    case "multi_select": return listOf(value).map((choice) => textIn(choice.name)).join(", ");
    case "date": return dateText(value);
    case "created_time": case "last_edited_time": return textIn(value);
    case "people": return listOf(value).map(personText).join(", ");
    case "created_by": case "last_edited_by": return personText(objectOf(value));
    case "files": return listOf(value).map((file) => textIn(file.name)).join(", ");
    case "relation": return listOf(value).map(({ id }) => context.titleOf(plainId(id))).join(", ");
    case "formula": return valueText(objectOf(value), context);
    case "rollup": return objectOf(value).type === "array" ? listOf(objectOf(value).array).map((item) => valueText(item, context)).filter(Boolean).join(", ") : valueText(objectOf(value), context);
    case "unique_id": {
      const { prefix, number } = objectOf(value);
      return typeof number === "number" ? [textIn(prefix), String(number)].filter(Boolean).join("-") : "";
    }
    case "verification": return textIn(objectOf(value).state);
    case "place": return [textIn(objectOf(value).name), textIn(objectOf(value).address)].filter(Boolean).join(", ") || ["lat", "lon"].flatMap((key) => (typeof objectOf(value)[key] === "number" ? [String(objectOf(value)[key])] : [])).join(", ");
    default: return "";
  }
}

/** Whether there is something in it that Solum has no way to read. */
export const isUnknown = (property: Json): boolean => {
  const type = textIn(property.type), inner = objectOf(property[type]).type;
  return /^(?:formula|rollup)$/.test(type) ? inner === "unsupported" || inner === "incomplete"
    : !!type && !["title", "rich_text", "url", "email", "phone_number", "number", "checkbox", "select", "status", "multi_select", "date", "created_time", "last_edited_time", "people", "created_by", "last_edited_by", "files", "relation", "unique_id", "verification", "place"].includes(type);
};

/** One cell of a table, or of the properties above a page. */
function cellHtml(property: Json, context: CellContext): string {
  const type = textIn(property.type), value = property[type], text = () => lines(valueText(property, context));
  switch (type) {
    case "checkbox": return `<div class="checkbox checkbox-${value === true ? "on" : "off"}"></div>`;
    case "select": case "multi_select": return (type === "select" ? [objectOf(value)] : listOf(value)).flatMap(({ name }) => (textIn(name) ? [`<span class="selected-value">${safe(textIn(name))}</span>`] : [])).join("");
    case "people": return listOf(value).map((person) => `<span class="user">${safe(personText(person))}</span>`).join("");
    case "relation": return listOf(value).map(({ id }) => plainId(id)).filter(Boolean).map((id) => link(notionAddress(id), context.titleOf(id))).join("");
    case "files": return listOf(value).map((file, i) => {
      const own = context.fileAt(property, i), web = textIn(objectOf(file.external).url);
      return own ? link(own, textIn(file.name)) : link(web, web || textIn(file.name));
    }).join("");
    default: return text();
  }
}

const uuid = (id: string) => id.replace(/^(.{8})(.{4})(.{4})(.{4})/, "$1-$2-$3-$4-");

export const linkHtml = (id: string, title: string) => link(notionAddress(id), title);

/** One comment, and above it the text that it is about, when that is another one than before. A time without a zone would be a wrong one elsewhere. */
export function commentHtml(comment: Json, about?: string): string {
  const name = textIn(objectOf(comment.display_name).resolved_name) || personText(objectOf(comment.created_by)), at = textIn(comment.created_time);
  const time = /^\d{4}-\d\d-\d\dT\d\d:\d\d/.test(at) ? `${at.slice(0, 10)} ${at.slice(11, 16)} UTC` : "", files = Array.isArray(comment.files) ? (comment.files as string[]) : [];
  return `${about ? `<p>“${safe(about.length > 200 ? about.slice(0, 200) + "…" : about)}”</p>` : ""}<p>${[name && `<strong>${safe(name)}</strong>`, time].filter(Boolean).join(" · ")}</p>`
    + `<blockquote><p>${richText(comment.rich_text)}</p>${files.map((href, i) => (i % 2 ? "" : `<p>${link(href, files[i + 1]!)}</p>`)).join("")}</blockquote>`;
}
/** `lines` are those beside a text. Without them, nobody has asked for these. */
export const commentsHtml = (page: string, lines?: string) =>
  `<section class="solum-comments"><div class="of-page">${page}</div>${lines === undefined ? "" : `<div class="of-lines">${lines}</div>`}</section>`;

export function pageHtml({ id, title, unread, icon, cover, description, notGiven: names, body, comments = "", sources = [], properties = [] }: PageParts, context: CellContext): string {
  const rows = properties.filter(([, { type }]) => type !== "title").map(([name, property]) => `<tr class="property-row property-row-${kindOf(textIn(property.type))}"><th>${safe(name)}</th><td>${cellHtml(property, context)}</td></tr>`).join("");
  return `<html><body><article id="${uuid(id)}" class="page${unread ? " unread" : ""}"><header>${cover && `<img class="page-cover-image" src="${safe(cover)}"/>`}${icon && `<div class="page-header-icon">${safe(icon)}</div>`}<h1 class="page-title">${safe(title)}</h1>`
    + `<div class="page-description">${description}${notGiven(names)}${sources.map((source) => `<div class="source-count">${safe(source)}</div>`).join("")}</div>${rows && `<table class="properties"><tbody>${rows}</tbody></table>`}</header><div class="page-body">${body}</div>${comments}</article></body></html>`;
}

export function tableHtml(id: string, columns: [name: string, type: string][], rows: { id: string; properties: Json; context: CellContext }[]): string {
  const icon = (type: string) => `<svg class="types${kindOf(type).split("_").map((part) => part.charAt(0).toUpperCase() + part.slice(1)).join("")}"></svg>`;
  const cell = (row: Json, context: CellContext, name: string, type: string) => (type === "title" ? safe(plainText(objectOf(row[name]).title)) : cellHtml(objectOf(row[name]), context));
  return `<table id="${uuid(id)}" class="collection-content"><thead><tr>${columns.map(([name, type]) => `<th>${icon(type)}${safe(name)}</th>`).join("")}</tr></thead><tbody>${
    rows.map((row) => `<tr id="${uuid(row.id)}">${columns.map(([name, type]) => `<td>${cell(row.properties, row.context, name, type)}</td>`).join("")}</tr>`).join("")}</tbody></table>`;
}
