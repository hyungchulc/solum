import { findAll, findOne, hasClass, isElement, parseHtml, textOf, type HtmlElement, type HtmlNode } from "./html.js";
import { linkTarget } from "./names.js";
import type { Difference } from "./notes.js";

/** What a table or the top of a page says about one property. */
export interface Cell {
  value: string | number | boolean | string[];
  /** Pages that it leads to. */
  refs?: { title: string; target: string }[];
  /** Files of the export, as they are linked. */
  files?: string[];
}

export interface Column {
  name: string;
  /** As Notion calls it, such as "multi_select". Not known from a table in CSV. */
  type?: string;
}

export interface TableRow {
  title: string;
  cells: (Cell | undefined)[];
  /** The page of the row, and its id. */
  href?: string;
  id?: string;
}

export interface NotionTable {
  id: string;
  name: string;
  columns: Column[];
  rows: TableRow[];
}

export interface NotionPage {
  id: string;
  title: string;
  icon: string;
  cover: string;
  properties: { column: Column; cell: Cell }[];
  body: string;
  tables: NotionTable[];
  /** It is a database, and only shows its table. */
  isTable: boolean;
  /** Notion did not give all of it to Solum. */
  isUnread: boolean;
  differences: Difference[];
  /** As Markdown. Nothing when nobody has looked for them. */
  comments?: Comments;
}

/** What people have said about a page: about all of it, and beside its texts. "" says that there are none, and nothing that nobody knows. */
export interface Comments {
  page?: string;
  lines?: string;
}

/** A link from one note of an import to another one, by its identity. */
export const importLink = (text: string, identity: string) => `[${text.replace(/[[\]\n]/g, " ").trim() || "…"}](import:${linkTarget(identity)})`;

const HEX = /^[0-9a-f]{32}$/;
const idOf = (element: HtmlElement) => {
  const id = (element.attrs.get("id") ?? "").replaceAll("-", "").toLowerCase();
  return HEX.test(id) ? id : "";
};
const oneLine = (text: string) => text.replace(/\s+/g, " ").trim();
const isWeb = (href: string) => /^[a-z][a-z\d+.-]*:|^\/\//i.test(href);
const isPageLink = (href: string) => /\.html?(?:#.*)?$/i.test(href) && !isWeb(href);
/** An address that a Markdown link can hold. */
const address = (href: string) => href.trim().replace(/[()<>\s]/g, (c) => encodeURIComponent(c).replace("(", "%28").replace(")", "%29"));
const isPicture = (element: HtmlElement) => element.tag === "img" && !hasClass(element, "icon") && !hasClass(element, "page-cover-image");

/** Characters that would be marks of Markdown. An underscore within a word is none. */
const escaped = (text: string) => text.replace(/[\\*`[\]]|(?<![\p{L}\p{N}])_|_(?![\p{L}\p{N}])|~~/gu, (c) => (c === "~~" ? "\\~\\~" : "\\" + c));
/** At the start of a line, some texts would be a list, a heading or a quote. */
const plainStart = (text: string) => text.replace(/^( {0,3})(#{1,6}\s|[-+]\s|>|\d{1,9}[.)]\s|[-_]{3,}$)/gm, (_, space: string, mark: string) => space + (/^\d/.test(mark) ? mark.replace(/[.)]/, "\\$&") : "\\" + mark));

const marked = (text: string, mark: string) => {
  const [, before, inner, after] = /^(\s*)([^]*?)(\s*)$/.exec(text)!;
  // A mark does not go over the end of a line.
  return inner ? before + inner!.split("\n").map((line) => (line.trim() ? mark + line.trim() + mark : line)).join("\n") + after : text;
};
const fenced = (text: string, language: string) => {
  const longest = Math.max(2, ...[...text.matchAll(/`+/g)].map(([marks]) => marks.length));
  return `${"`".repeat(longest + 1)}${language}\n${text.replace(/\n$/, "")}\n${"`".repeat(longest + 1)}`;
};

const BLOCKS = new Set(["p", "h1", "h2", "h3", "h4", "h5", "h6", "ul", "ol", "blockquote", "pre", "hr", "table", "figure", "div", "details", "nav", "section", "aside", "article", "header"]);
const isBlock = (node: HtmlNode) => isElement(node) && BLOCKS.has(node.tag) && !hasClass(node, "checkbox");

interface Block {
  text: string;
  /** Stands right below another one of these, without an empty line. */
  item?: boolean;
}

class Reader {
  readonly tables: NotionTable[] = [];
  private readonly found = new Map<Difference["what"], Set<string>>();

  constructor(private readonly own: string) {}

  tell(what: Difference["what"], name = "") {
    const names = this.found.get(what) ?? new Set();
    this.found.set(what, names);
    if (name) names.add(name.slice(0, 80));
  }

  differences(): Difference[] {
    return [...this.found].map(([what, names]) => ({ what, names: [...names] }));
  }

  inline(nodes: readonly HtmlNode[]): string {
    return nodes.map((node) => {
      if (!isElement(node)) return escaped(node);
      const { tag, attrs } = node, inside = () => this.inline(node.children);
      const formula = hasClass(node, "katex") || hasClass(node, "katex-display") || hasClass(node, "notion-text-equation-token")
        ? findOne(node, (child) => child.tag === "annotation") : undefined;
      if (formula) {
        const text = oneLine(textOf(formula));
        this.tell("equation", text);
        return "`" + text.replaceAll("`", "'") + "`";
      }
      if (tag === "br") return "\n";
      if (tag === "strong" || tag === "b") return marked(inside(), "**");
      if (tag === "em" || tag === "i") return marked(inside(), "*");
      if (tag === "del" || tag === "s") return marked(inside(), "~~");
      if (tag === "code") {
        const text = textOf(node), marks = "`".repeat(text.includes("`") ? 2 : 1), room = text.includes("`") ? " " : "";
        return text.trim() ? marks + room + text.replace(/\n/g, " ") + room + marks : text;
      }
      if (tag === "time") return escaped(textOf(node).replace(/^@/, ""));
      if (tag === "img") {
        const name = oneLine(attrs.get("alt") ?? ""), source = attrs.get("src") ?? "";
        return !isPicture(node) || !source || source.startsWith("data:") ? "" : `![${isWeb(name) || name.includes("/") ? "" : name.replace(/[[\]]/g, " ")}](${address(source)})`;
      }
      if (tag === "a") {
        const href = attrs.get("href") ?? "", text = inside();
        if (!href || href.startsWith("#")) return text;
        if (findOne(node, isPicture)) return text;
        return `[${oneLine(text.replace(/\\?[[\]]/g, " ")) || oneLine(href)}](${address(href)})`;
      }
      if (tag === "input") return "";
      if (tag === "mark" || /highlight|block-color/.test(attrs.get("class") ?? "") || /border-bottom/.test(attrs.get("style") ?? "")) {
        const text = oneLine(textOf(node));
        if (text) this.tell("color", text);
      }
      return inside();
    }).join("");
  }

  /** Blocks and the texts between them, in their order. */
  blocks(nodes: readonly HtmlNode[]): Block[] {
    const result: Block[] = [];
    let text: HtmlNode[] = [];
    const flush = () => {
      const line = plainStart(this.inline(text).split("\n").map((part) => part.trim()).join("\n")).trim();
      if (line) result.push({ text: line });
      text = [];
    };
    for (const node of nodes) {
      if (!isBlock(node)) {
        text.push(node);
        continue;
      }
      flush();
      result.push(...this.block(node as HtmlElement));
    }
    flush();
    return result;
  }

  private quote(blocks: Block[]): Block[] {
    return blocks.length ? [{ text: joined(blocks).split("\n").map((line) => ("> " + line).trimEnd()).join("\n") }] : [];
  }

  private item(mark: string, nodes: readonly HtmlNode[]): Block {
    const [first, ...others] = this.blocks(nodes), space = " ".repeat(mark.length);
    // A text goes beside the mark. What is no text, such as a table, goes below it.
    let text = mark + (first?.text ?? "").replace(/\n/g, "\n" + space), before = !!first?.item;
    for (const other of others) {
      text += (other.item || before ? "\n" : "\n\n") + other.text.split("\n").map((line) => (line ? space + line : line)).join("\n");
      before = false;
    }
    return { text: text.trimEnd(), item: true };
  }

  private block(node: HtmlElement): Block[] {
    const { tag, children } = node;
    if (hasClass(node, "collection-content")) return this.table(node);
    if (hasClass(node, "table_of_contents")) return [];
    // Only Solum writes these, for what the API of Notion has kept back or gives in another way.
    for (const [name, what] of [["not-given", "unsupported"], ["source-count", "sources"]] as const) if (hasClass(node, name)) {
      this.tell(what, oneLine(textOf(node)));
      return [];
    }
    if (hasClass(node, "callout")) {
      this.tell("callout", oneLine(textOf(node)));
      const [icon, ...rest] = this.blocks(children), short = icon && rest.length && [...icon.text].length <= 8 ? icon.text : undefined;
      return this.quote(short === undefined ? [...(icon ? [icon] : []), ...rest] : [{ ...rest[0]!, text: rest[0]!.item ? short + "\n" + rest[0]!.text : short + " " + rest[0]!.text }, ...rest.slice(1)]);
    }
    if (hasClass(node, "column-list")) this.tell("columns");
    const heading = /^h([1-6])$/.exec(tag);
    if (heading) {
      const text = oneLine(this.inline(children));
      return text ? [{ text: "#".repeat(Number(heading[1])) + " " + text }] : [];
    }
    if (tag === "hr") return [{ text: "---" }];
    if (tag === "blockquote") return this.quote(this.blocks(children));
    if (tag === "pre") {
      const code = findOne(node, (child) => child.tag === "code"), language = /language-([\w+#-]+)/.exec(code?.attrs.get("class") ?? "")?.[1] ?? "";
      return [{ text: fenced(textOf(code ?? node), language.toLowerCase()) }];
    }
    if (tag === "table") return this.simpleTable(node);
    if (tag === "details") return [this.toggle(node)];
    if (tag === "ul" || tag === "ol") {
      let number = Number(node.attrs.get("start")) || 1;
      return children.filter(isElement).flatMap((item) => {
        if (item.tag !== "li") return this.blocks([item]);
        const only = item.children.filter((child) => isElement(child) || child.trim()), [first] = only;
        if (only.length === 1 && isElement(first!) && first.tag === "details") return [this.toggle(first)];
        const box = this.box(item);
        return [this.item(box === undefined ? (tag === "ol" ? `${number++}. ` : "- ") : `- [${box ? "x" : " "}] `, item.children.filter((child) => !hasClass(child, "checkbox")))];
      });
    }
    if (tag === "figure") return this.figure(node);
    // Also a to-do outside of a list, as older exports have them.
    const box = tag === "div" ? this.box(node) : undefined;
    if (box !== undefined) return [this.item(`- [${box ? "x" : " "}] `, children.filter((child) => !hasClass(child, "checkbox")))];
    return this.blocks(children);
  }

  /** Whether the box of a to-do is ticked. Nothing when there is none. */
  private box(node: HtmlElement): boolean | undefined {
    const box = node.children.find((child): child is HtmlElement => isElement(child) && (hasClass(child, "checkbox") || (child.tag === "input" && child.attrs.get("type") === "checkbox")));
    return box && (box.attrs.has("checked") || hasClass(box, "checkbox-on"));
  }

  private toggle(node: HtmlElement): Block {
    const summary = node.children.find((child): child is HtmlElement => isElement(child) && child.tag === "summary");
    this.tell("toggle", summary && oneLine(textOf(summary)));
    return this.item("- ", [...(summary?.children ?? []), ...node.children.filter((child) => child !== summary).map((child) => (isElement(child) && !isBlock(child) ? { ...child, tag: "p" } : child))]);
  }

  private simpleTable(node: HtmlElement): Block[] {
    const rows = findAll(node, (child) => child.tag === "tr").map((row) => row.children.filter(isElement).filter(({ tag }) => tag === "td" || tag === "th")
      .map((cell) => oneLine(this.blocks(cell.children).map(({ text }) => text).join(" ")).replaceAll("|", "\\|")));
    const width = Math.max(0, ...rows.map((row) => row.length));
    if (!width) return [];
    const line = (cells: string[]) => `| ${Array.from({ length: width }, (_, i) => cells[i] ?? "").join(" | ")} |`;
    return [{ text: [line(rows[0]!), line(Array(width).fill("---")), ...rows.slice(1).map(line)].join("\n") }];
  }

  private figure(node: HtmlElement): Block[] {
    const caption = node.children.find((child): child is HtmlElement => isElement(child) && child.tag === "figcaption"), rest = node.children.filter((child) => child !== caption);
    const below = caption ? this.blocks(caption.children) : [];
    const card = findOne(node, (child) => child.tag === "a" && hasClass(child, "bookmark"));
    if (card) {
      const href = card.attrs.get("href") ?? "", title = findOne(card, (child) => hasClass(child, "bookmark-title"));
      this.tell("bookmark", href);
      return [{ text: href ? `[${oneLine(textOf(title ?? card)).replace(/[[\]]/g, " ") || href}](${address(href)})` : escaped(oneLine(textOf(card))) }, ...below];
    }
    return [...this.blocks(rest), ...below];
  }

  /** The database itself becomes records. The page keeps a link to it. */
  private table(node: HtmlElement): Block[] {
    const heading = findOne(node, (child) => hasClass(child, "collection-title")), table = node.tag === "table" ? node : findOne(node, (child) => child.tag === "table");
    const link = heading && findOne(heading, (child) => child.tag === "a" && isPageLink(child.attrs.get("href") ?? ""));
    const name = oneLine(textOf(heading ?? ""));
    const id = idOf(node) || (link && /([0-9a-f]{32})\.html?/i.exec(link.attrs.get("href")!)?.[1]!.toLowerCase()) || (table && idOf(table)) || "";
    if (!table) return name ? [{ text: link ? `[${name}](${address(link.attrs.get("href")!)})` : escaped(name) }] : [];
    const [head, ...others] = findAll(table, (child) => child.tag === "tr"), cellsOf = (row: HtmlElement) => row.children.filter(isElement).filter(({ tag }) => tag === "td" || tag === "th");
    const columns = cellsOf(head ?? table).map((cell): Column => {
      const type = findAll(cell, (child) => /^types[A-Z]/.test(child.attrs.get("class") ?? ""))[0]?.attrs.get("class");
      return { name: oneLine(textOf(cell)), ...(type && { type: type.slice(5).replace(/(?<!^)[A-Z]/g, "_$&").toLowerCase() }) };
    });
    const titled = Math.max(0, columns.findIndex(({ type }) => type === "title"));
    const rows = others.map((row): TableRow => {
      const cells = cellsOf(row), page = cells[titled] && findOne(cells[titled], (child) => child.tag === "a" && isPageLink(child.attrs.get("href") ?? ""));
      return { title: oneLine(textOf(cells[titled] ?? "")), cells: columns.map((column, i) => (cells[i] && i !== titled ? this.cell(cells[i], column.type) : undefined)), ...(page && { href: page.attrs.get("href")! }), id: idOf(row) };
    });
    const own = id || `${this.own}.${this.tables.length + 1}`;
    if (columns.length) this.tables.push({ id: own, name, columns, rows });
    return [{ text: importLink(name || "…", "notion:" + own) }];
  }

  cell(node: HtmlElement, type?: string): Cell | undefined {
    const box = findOne(node, (child) => hasClass(child, "checkbox"));
    if (box) return { value: hasClass(box, "checkbox-on") };
    const choices = findAll(node, (child) => hasClass(child, "selected-value")).map((child) => oneLine(textOf(child))).filter(Boolean);
    if (choices.length) return { value: type === "multi_select" || (!type && choices.length > 1) ? choices : choices.join(", ") };
    const links = findAll(node, (child) => child.tag === "a"), hrefs = links.map((link) => link.attrs.get("href") ?? "");
    if (links.length && (type === "relation" || (!type && hrefs.every(isPageLink)))) return { value: links.map((link) => oneLine(textOf(link))), refs: links.map((link, i) => ({ title: oneLine(textOf(link)), target: hrefs[i]! })) };
    const files = [...hrefs, ...findAll(node, isPicture).map((picture) => picture.attrs.get("src") ?? "")].filter((href) => href && !isWeb(href) && !isPageLink(href));
    if (files.length) return { value: [...new Set(links.map((link) => oneLine(textOf(link))).filter(Boolean))], files: [...new Set(files)] };
    const people = findAll(node, (child) => hasClass(child, "user"));
    // "@May 3, 2026 → May 5, 2026"
    const text = (people.length > 1 ? people.map((person) => oneLine(textOf(person))).join(", ") : textOf(node).replace(/\r?\n[ \t]*/g, "\n").trim()).replace(/^@/, "");
    if (!text) return undefined;
    if (type === "number") {
      const plain = text.replace(/(?<=\d),(?=\d{3})/g, "");
      if (/^-?\d+(?:\.\d+)?$/.test(plain) && Number.isSafeInteger(Math.trunc(Number(plain)))) return { value: Number(plain) };
    }
    return { value: text };
  }
}

function joined(blocks: Block[]): string {
  return blocks.map(({ text, item }, i) => (i ? (item && blocks[i - 1]!.item ? "\n" : "\n\n") : "") + text).join("");
}

/** Other HTML as Markdown, such as the text of a note in Apple Notes. */
export const markdownOf = (nodes: readonly HtmlNode[]): string => joined(new Reader("").blocks(nodes));

/**
 * An HTML export has comments when it was made with them. Those that stand within the text of the page come as the text that they are.
 * What stands beside it is told by its name, because Notion does not say how it writes them.
 */
function commentsIn(article: HtmlElement, reader: Reader): Comments | undefined {
  const own = findOne(article, (element) => hasClass(element, "solum-comments"));
  if (own) {
    const part = (name: string) => own.children.filter((child) => hasClass(child, name)).map((child) => joined(reader.blocks((child as HtmlElement).children)))[0];
    const page = part("of-page"), lines = part("of-lines");
    return { ...(page !== undefined && { page }), ...(lines !== undefined && { lines }) };
  }
  const beside: HtmlElement[] = [], look = (element: HtmlElement) => {
    for (const child of element.children) {
      if (!isElement(child) || hasClass(child, "page-body")) continue;
      if (/(?:^|[\s_-])(?:comments?|discussions?)(?:$|[\s_-])/i.test(child.attrs.get("class") ?? "")) beside.push(child);
      else look(child);
    }
  };
  look(article);
  const page = joined(reader.blocks(beside));
  return page ? { page } : undefined;
}

/** A page of an HTML export of Notion as Markdown. Nothing for any other HTML. */
export function readNotionPage(html: string, own: string): NotionPage | undefined {
  const article = findOne(parseHtml(html), (element) => element.tag === "article" && hasClass(element, "page"));
  if (!article) return undefined;
  const reader = new Reader(own), first = (name: string) => findOne(article, (element) => hasClass(element, name));
  const body = first("page-body"), description = first("page-description"), top = findOne(article, (element) => element.tag === "table" && hasClass(element, "properties"));
  const properties = (top ? findAll(top, (element) => element.tag === "tr") : []).flatMap((row) => {
    const [name, value] = row.children.filter(isElement), type = /property-row-([\w]+)/.exec(row.attrs.get("class") ?? "")?.[1];
    const cell = value && reader.cell(value, type);
    return name && cell ? [{ column: { name: oneLine(textOf(name)), ...(type && { type }) }, cell }] : [];
  });
  const shown = body?.children.filter((child) => isElement(child) || child.trim()) ?? [];
  const isTable = shown.length === 1 && hasClass(shown[0]!, "collection-content");
  const comments = commentsIn(article, reader);
  // What is said about a database stays with it. The table itself becomes records.
  const above = reader.blocks(description?.children ?? []), below = reader.blocks(body?.children ?? []);
  return {
    id: idOf(article), title: oneLine(textOf(first("page-title") ?? "")), icon: oneLine(textOf(first("page-header-icon") ?? "")), cover: first("page-cover-image")?.attrs.get("src") ?? "",
    properties, body: joined(isTable ? above : [...above, ...below]), tables: reader.tables, isTable, isUnread: hasClass(article, "unread"), differences: reader.differences(), ...(comments && { comments }),
  };
}
