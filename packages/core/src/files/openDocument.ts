import type { Archive } from "./archive.js";
import { again, Blocks, PART_BREAK } from "./blocks.js";
import { Grid, roomForSheet } from "./sheets.js";
import { readLongXml, readXml, type Attribute } from "./xml.js";

/** What is passed over: what was deleted while changes are tracked, and what is only there for the program. */
const OVER = new Set(["tracked-changes", "sequence-decls", "forms", "variable-decls", "user-field-decls", "settings", "ruby-text", "scripts", "font-face-decls", "table-column", "shapes"]);
/** More of the same row or cell is only how a program fills up a sheet. */
const MOST_REPEATED = 1000;
const many = (value: string | undefined) => Math.max(1, Number(value) || 1);

/** Pages and sheets that the style says are not shown. */
function hiddenStyles(xml: string): Set<string> {
  const hidden = new Set<string>();
  let style = "";
  readXml(xml, { open(name, attribute) {
    if (name === "style") style = attribute("style:name") ?? "";
    else if (name === "table-properties" && attribute("table:display") === "false" || name === "drawing-page-properties" && attribute("presentation:visibility") === "hidden") hidden.add(style);
    else if (name === "body") return "enough";
  } });
  return hidden;
}

/** Writes paragraphs, lists and tables. `page` is told of each slide, and gives where it is written. */
async function write(xml: string, page?: { begin(attribute: Attribute): Blocks; title(): Blocks; notes(): Blocks }): Promise<Blocks> {
  const blocks = new Blocks(), paragraphs: { text: string; heading: number }[] = [], notes: string[] = [], lists: { item: boolean }[] = [];
  let into = blocks, besideTitle: Blocks | undefined, cell = { down: 1, times: 1 }, link: string | undefined, deep = 0, footnotes = 0, comments = 0;
  const add = (text: string) => { const open = paragraphs.at(-1); if (open) open.text += text; };
  /** A note stands in the middle of a paragraph and has paragraphs of its own. */
  const aside: { into: Blocks; label: string; deep: number }[] = [];
  const begin = (label: string) => { add(label); aside.push({ into, label, deep }); into = new Blocks(); deep = 0; };
  const end = () => { const back = aside.pop(); if (back) { notes.push(`${back.label}: ${into}`); ({ into, deep } = back); } };
  await readLongXml(xml, {
    open(name, attribute) {
      if (into.full) return "enough";
      if (OVER.has(name)) return "over";
      switch (name) {
        case "page": if (page) into = page.begin(attribute); break;
        case "notes": if (page) into = page.notes(); break;
        case "frame": if (page && attribute("presentation:class") === "title") { besideTitle = into; into = page.title(); } break;
        case "h": paragraphs.push({ text: "", heading: many(attribute("text:outline-level")) }); break;
        case "p": paragraphs.push({ text: "", heading: attribute("text:style-name") === "Title" ? 1 : 0 }); break;
        case "s": add(" ".repeat(Math.min(many(attribute("text:c")), 100))); break;
        case "tab": add("\t"); break;
        case "line-break": add("\n"); break;
        case "a": link = attribute("xlink:href"); break;
        case "list": lists.push({ item: false }); deep++; break;
        case "list-item": lists.at(-1)!.item = true; break;
        case "note": begin(`[^${++footnotes}]`); break;
        case "note-citation": return "over";
        case "annotation": begin(`[comment ${++comments}]`); break;
        case "image": add("[Picture]"); break;
        case "table": into.table(); break;
        case "table-row": into.row(); break;
        // A cell that another one covers is there as well, and empty.
        case "covered-table-cell": break;
        case "table-cell": into.cell(); cell = { down: many(attribute("table:number-rows-spanned")), times: Math.min(many(attribute("table:number-columns-repeated")), 50) }; break;
      }
    },
    text(text) { if (paragraphs.length) add(text.replace(/\s+/g, " ")); },
    close(name) {
      switch (name) {
        case "frame": into = besideTitle ?? into; besideTitle = undefined; break;
        case "a": if (link && /^(?:https?|mailto):/i.test(link) && !paragraphs.at(-1)?.text.includes(link)) add(` (${link})`); link = undefined; break;
        case "h": case "p": {
          const done = paragraphs.pop(), list = lists.at(-1);
          if (!done) break;
          into.line(done.text, done.heading && done.text.trim() ? { heading: done.heading } : list && deep ? { mark: list.item ? "-" : " ", deep: deep - 1 } : {});
          if (list) list.item = false;
          break;
        }
        case "list": lists.pop(); deep = Math.max(0, deep - 1); break;
        case "note": case "annotation": end(); break;
        case "covered-table-cell": into.cell(); into.endCell({ covered: true }); break;
        case "table-cell": for (let i = 0; i < cell.times; i++) { if (i) into.cell(); into.endCell(cell); } break;
        case "table-row": into.endRow(); break;
        case "table": into.endTable(); break;
      }
    },
  });
  for (const note of notes) blocks.line(note);
  return blocks;
}

/** A text of LibreOffice and others. */
export async function readOpenText(archive: Archive): Promise<string> {
  const text = (await write(await archive.xml("content.xml"))).toString();
  // What is at the top and the bottom of each page is in the styles.
  const around: Record<"header" | "footer", Set<string>> = { header: new Set(), footer: new Set() };
  for (const [, kind, inner] of (await archive.xml("styles.xml")).matchAll(/<style:(header|footer)(?:\s[^>]*)?>([^]*?)<\/style:\1>/g)) {
    const said = (await write(inner!)).toString().replace(/\s*\n\s*/g, " / ");
    if (/\p{L}/u.test(said)) around[kind as "header" | "footer"].add(said);
  }
  return [...[...around.header].map((said) => `[Header] ${said}`), text, ...[...around.footer].map((said) => `[Footer] ${said}`)].join("\n").trim();
}

export async function readOpenTalk(archive: Archive): Promise<string> {
  const xml = await archive.xml("content.xml"), hidden = hiddenStyles(xml), slides: { hidden: boolean; title: Blocks; on: Blocks; notes: Blocks }[] = [];
  await write(xml, {
    begin: (attribute) => { const slide = { hidden: hidden.has(attribute("draw:style-name") ?? ""), title: new Blocks(), on: new Blocks(), notes: new Blocks() }; slides.push(slide); return slide.on; },
    title: () => slides.at(-1)?.title ?? new Blocks(),
    notes: () => slides.at(-1)?.notes ?? new Blocks(),
  });
  return slides.map(({ hidden, title, on, notes }, index) => [`## Slide ${index + 1}${hidden ? " (hidden)" : ""}${String(title) && `: ${String(title).replace(/\s+/g, " ")}`}`, String(on), String(notes) && `[Notes] ${notes}`].filter(Boolean).join("\n")).join("\n\n");
}

export async function readOpenSheets(archive: Archive): Promise<string> {
  const xml = await archive.xml("content.xml"), hidden = hiddenStyles(xml), sheets: { name: string; hidden: boolean; grid: Grid; notes: string[] }[] = [];
  let row = 0, rows = 1, cells: string[] = [], above: { text: string; left: number }[] = [], times = 1, down = 1, kind: string | undefined, value = "", text = "", said = 0, note = "", inNote = false;
  await readLongXml(xml, {
    open(name, attribute) {
      const sheet = sheets.at(-1);
      if (name === "annotation") { inNote = true; note = ""; return; }
      if (name === "table") { sheets.push({ name: attribute("table:name") ?? "", hidden: hidden.has(attribute("table:style-name") ?? ""), grid: new Grid(roomForSheet(sheets.reduce((sum, { grid }) => sum + grid.letters, 0))), notes: [] }); row = 0; above = []; return; }
      if (!sheet) return;
      if (OVER.has(name) || sheet.grid.full && name === "table-row") return "over";
      if (name === "table-row") { rows = many(attribute("table:number-rows-repeated")); cells = []; }
      else if (name === "table-cell" || name === "covered-table-cell") {
        times = many(attribute("table:number-columns-repeated")); down = many(attribute("table:number-rows-spanned"));
        kind = attribute("office:value-type"); text = "";
        value = (kind === "date" ? attribute("office:date-value")?.replace(/T00:00:00$/, "").replace("T", " ") : kind === "float" ? attribute("office:value") : undefined) ?? "";
      } else if (name === "p") { if (said++ && text && !inNote) text += "\n"; }
      else if (name === "s") text += " ".repeat(Math.min(many(attribute("text:c")), 100));
    },
    text(part) { if (said) { if (inNote) note += part; else text += part; } },
    close(name) {
      const sheet = sheets.at(-1);
      if (!sheet) return;
      if (name === "p") said = Math.max(0, said - 1);
      else if (name === "annotation") { inNote = false; if (note.trim()) sheet.notes.push(`[Note in row ${row + 1}] ${note.trim()}`); }
      else if (name === "table-cell" || name === "covered-table-cell") {
        const shown = value || text, at = cells.length, from = name === "covered-table-cell" ? above[at] : undefined;
        for (let i = 0; i < Math.min(times, shown || from ? MOST_REPEATED : 16_384); i++) cells.push(shown || (from && from.left > 0 ? from.text : ""));
        if (down > 1) above[at] = { text: again(shown), left: down };
      } else if (name === "table-row") {
        // A row that is there a million times is the empty rest of the sheet.
        for (let i = 0; i < (cells.some(Boolean) ? Math.min(rows, MOST_REPEATED) : 0); i++) sheet.grid.add(row + i + 1, cells);
        for (const one of above) if (one) one.left--;
        row += rows;
      }
    },
  });
  return sheets.map(({ name, hidden, grid, notes }) => [`[Sheet "${name}"${hidden ? ", hidden" : ""}]`, String(grid), ...notes].join("\n") + (grid.full ? "\n[The sheet goes on. Only its start was read.]" : "")).join(`\n${PART_BREAK}\n`);
}
