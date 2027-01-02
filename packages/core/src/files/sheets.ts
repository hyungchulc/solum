import type { Archive } from "./archive.js";
import { again, MOST_LETTERS, PART_BREAK } from "./blocks.js";
import { chartLines } from "./charts.js";
import { readLongXml, readXml } from "./xml.js";

/** Columns that a sheet has at most. A file can name others. */
const MOST_COLUMNS = 16_384;

export const columnName = (index: number): string => (index < 0 ? "" : columnName(Math.floor(index / 26) - 1) + String.fromCharCode(65 + index % 26));
function placeOf(name: string | undefined): { column: number; row: number } | undefined {
  const [, letters, digits] = /^([A-Z]{1,3})(\d{1,7})$/.exec(name?.replaceAll("$", "") ?? "") ?? [];
  return letters ? { column: [...letters].reduce((sum, letter) => sum * 26 + letter.charCodeAt(0) - 64, 0) - 1, row: Number(digits) } : undefined;
}

type Shown = "number" | "date" | "time" | "moment" | "span" | "percent";
/** How a number is shown says what it is. Numbers up to 49 are the same in every file, and from 27 on some are only dates in East Asia. */
function builtIn(id: number): Shown {
  if (id >= 14 && id <= 17 || id >= 27 && id <= 31 || id === 36 || id >= 50 && id <= 58) return "date";
  if (id >= 18 && id <= 21 || id >= 32 && id <= 35 || id === 45 || id === 47) return "time";
  return id === 22 ? "moment" : id === 46 ? "span" : id === 9 || id === 10 ? "percent" : "number";
}
function shownBy(code: string): Shown {
  // Only the part for positive numbers, and without texts, signs that fill up, colors and countries.
  const all = code.split(";")[0]!.replace(/"[^"]*"|\\.|[_*]./g, "").toLowerCase();
  if (/\[(?:h+|m+|s+)\]/.test(all)) return "span";
  const marks = all.replace(/\[[^\]]*\]|am\/pm|a\/p/g, "");
  if (marks.includes("general")) return "number";
  // An "m" beside hours or seconds is a minute, and else a month.
  const parts = marks.replace(/h+\W*m+|m+\W*s+/g, "h"), day = /[ymd]/.test(parts), time = /[hs]/.test(parts);
  return day ? (time ? "moment" : "date") : time ? "time" : marks.includes("%") ? "percent" : "number";
}

const two = (number: number) => String(number).padStart(2, "0");
/** A day is a number that is counted from the end of 1899, or from 1904 in files of an old Mac. Lotus thought that 1900 was a leap year, and so do all others since then. */
export function dayOf(serial: number, shown: "date" | "time" | "moment", from1904: boolean): string | undefined {
  const days = Math.floor(serial), seconds = Math.round((serial - days) * 86_400), time = `${two(Math.floor(seconds / 3600) % 24)}:${two(Math.floor(seconds / 60) % 60)}${seconds % 60 ? `:${two(seconds % 60)}` : ""}`;
  if (shown === "time" && days === 0) return time;
  if (serial < 0 || serial > 2_958_466) return undefined;
  const at = new Date(Date.UTC(from1904 ? 1904 : 1899, from1904 ? 0 : 11, (from1904 ? 1 : days < 60 ? 31 : 30) + days + Math.floor(seconds / 86_400)));
  const date = at.toISOString().slice(0, 10);
  return shown === "date" && !seconds ? date : `${date} ${time}`;
}
/** As the program shows it at most: what lies behind the fifteenth digit is only how a computer keeps it. */
function valueOf(raw: string, shown: Shown, from1904: boolean): string {
  const number = Number(raw);
  if (!raw.trim() || !Number.isFinite(number)) return raw;
  const short = (value: number) => String(Number(value.toPrecision(15)));
  if (shown === "percent") return `${short(number * 100)}%`;
  if (shown === "span") { const minutes = Math.round(Math.abs(number) * 1440); return `${number < 0 ? "-" : ""}${Math.floor(minutes / 60)}:${two(minutes % 60)}`; }
  return (shown !== "number" ? dayOf(number, shown, from1904) : undefined) ?? short(number);
}

/** Texts that stand in many cells are kept once for the whole file. How a word is pronounced is beside some of them, and is no part of it. */
async function sharedTexts(xml: string): Promise<string[]> {
  const texts: string[] = [];
  let text = "", said = false;
  await readLongXml(xml, {
    open(name) { if (name === "si") text = ""; said = name === "t"; if (name === "rPh") return "over"; },
    text(part) { if (said) text += part; },
    close(name) { if (name === "si") texts.push(text); said = false; },
  });
  return texts;
}
function stylesOf(xml: string): Shown[] {
  const codes = new Map<number, string>(), shown: Shown[] = [];
  let cells = false;
  readXml(xml, {
    open(name, attribute) {
      if (name === "numFmt") codes.set(Number(attribute("numFmtId")), attribute("formatCode") ?? "");
      else if (name === "cellXfs") cells = true;
      else if (name === "xf" && cells) { const id = Number(attribute("numFmtId") ?? 0), code = codes.get(id); shown.push(code === undefined ? builtIn(id) : shownBy(code)); }
    },
    close(name) { if (name === "cellXfs") cells = false; },
  });
  return shown;
}

/** Cells that are one: the text in the first of them counts for the others in its column. */
function joined(xml: string): Map<number, { from: number; to: number }[]> {
  const byColumn = new Map<number, { from: number; to: number }[]>();
  for (const [, , from, to] of xml.matchAll(/<(?:\w+:)?mergeCell\s[^>]*ref\s*=\s*(["'])([A-Z]+\d+):([A-Z]+\d+)\1/g)) {
    const [first, last] = [placeOf(from), placeOf(to)];
    if (first && last && last.row > first.row) byColumn.set(first.column, [...byColumn.get(first.column) ?? [], { from: first.row, to: last.row }]);
  }
  return byColumn;
}

/** A long sheet leaves room for those behind it. */
export const roomForSheet = (used: number) => Math.min(500_000, Math.max(20_000, (MOST_LETTERS - used) / 2));
/** Lines of cells with a tab between them, after the number of the row. The first one has the letters of the columns, so that a cell can be named. */
export class Grid {
  private readonly rows: { row: number; cells: string[] }[] = [];
  letters = 0;
  constructor(private readonly most: number) {}
  get full() { return this.letters > this.most; }
  add(row: number, cells: readonly string[]): void {
    const last = cells.findLastIndex((cell) => cell);
    if (last < 0 || this.full) return;
    const kept = cells.slice(0, last + 1).map((cell) => cell.replace(/\s*[\r\n]+\s*/g, " / ").replaceAll("\t", " ").trim());
    this.letters += kept.reduce((sum, cell) => sum + cell.length + 1, 8);
    this.rows.push({ row, cells: kept });
  }
  toString(): string {
    const wide = this.rows.reduce((most, { cells }) => Math.max(most, cells.length), 0), used = Array.from({ length: wide }, (_, column) => column).filter((column) => this.rows.some(({ cells }) => cells[column]));
    if (!used.length) return "[Nothing is in it.]";
    return [["", ...used.map(columnName)], ...this.rows.map(({ row, cells }) => [String(row), ...used.map((column) => cells[column] ?? "")])].map((line) => line.join("\t").trimEnd()).join("\n");
  }
}

async function sheetText(xml: string, room: number, texts: readonly string[], styles: readonly Shown[], from1904: boolean, notes: ReadonlyMap<string, string>): Promise<{ text: string; full: boolean }> {
  // They are named behind all cells.
  const grid = new Grid(room), merged = joined(xml.slice(Math.max(0, xml.lastIndexOf("sheetData")))), above = new Map<number, string>();
  let row = 0, column = -1, cells: string[] = [], type = "n", style = 0, value = "", formula = "", said: "value" | "formula" | undefined;
  await readLongXml(xml, {
    open(name, attribute) {
      if (grid.full) return "enough";
      if (name === "row") { row = Number(attribute("r")) || row + 1; cells = []; column = -1; }
      else if (name === "c") {
        column = placeOf(attribute("r"))?.column ?? column + 1;
        type = attribute("t") ?? "n"; style = Number(attribute("s")) || 0; value = ""; formula = "";
      } else if (name === "v" || name === "t") said = "value";
      else if (name === "f") said = "formula";
      else if (name === "rPh") return "over";
    },
    text(text) { if (said === "value") value += text; else if (said === "formula") formula += text; },
    close(name) {
      if (name === "v" || name === "t" || name === "f") said = undefined;
      if (name === "c" && column < MOST_COLUMNS) {
        const text = type === "s" ? texts[Number(value)] ?? "" : type === "b" ? (value === "1" ? "TRUE" : "FALSE") : type === "n" ? valueOf(value, styles[style] ?? "number", from1904) : type === "d" ? value.replace(/T00:00:00(?:\.0+)?$/, "").replace("T", " ") : value;
        // A program that does not calculate leaves the result out. Then the formula itself says at least what it would be.
        cells[column] = text || (formula && `=${formula}`);
      }
      if (name === "row") {
        for (const [at, spans] of merged) {
          const span = spans.find(({ from, to }) => row >= from && row <= to);
          if (!span) continue;
          if (row === span.from) above.set(at, again(cells[at] ?? ""));
          else cells[at] ||= above.get(at) ?? "";
        }
        grid.add(row, Array.from(cells, (cell) => cell ?? ""));
      }
    },
  });
  return { text: [String(grid), ...[...notes].map(([cell, note]) => `[Note at ${cell}] ${note}`)].join("\n"), full: grid.full };
}

/** What somebody has written beside a cell. */
function notesOf(xml: string): Map<string, string> {
  const notes = new Map<string, string>();
  let cell: string | undefined, said = false;
  readXml(xml, {
    open(name, attribute) {
      if (name === "comment" || name === "threadedComment") cell = attribute("ref");
      said = cell !== undefined && (name === "t" || name === "text");
    },
    text(text) { if (said && cell) notes.set(cell, `${notes.get(cell) ?? ""}${text}`.slice(0, 2000)); },
    close(name) { said = false; if (name === "comment" || name === "threadedComment") cell = undefined; },
  });
  for (const [cell, note] of notes) notes.set(cell, note.replace(/\s+/g, " ").trim());
  return notes;
}

/** A workbook of Excel: every sheet, with the values that the formulas had when it was saved. */
export async function readWorkbook(archive: Archive, main: string): Promise<string> {
  const relations = await archive.relations(main), part = (type: string) => [...relations.values()].find((relation) => relation.type === type)?.target;
  const sheets: { name: string; id: string; hidden: boolean }[] = [];
  let from1904 = false;
  readXml(await archive.xml(main), { open(name, attribute) {
    if (name === "workbookPr") from1904 = ["1", "true"].includes(attribute("date1904") ?? "");
    else if (name === "sheet") sheets.push({ name: attribute("name") ?? "", id: attribute("r:id") ?? attribute("id") ?? "", hidden: (attribute("state") ?? "visible") !== "visible" });
  } });
  const texts = await sharedTexts(await archive.xml(part("sharedStrings"))), styles = stylesOf(await archive.xml(part("styles"))), written: string[] = [];
  for (const { name, id, hidden } of sheets) {
    const path = relations.get(id)?.target;
    if (!path) continue;
    const own = [...(await archive.relations(path)).values()], charts: string[] = [], notes = new Map<string, string>();
    for (const { type, target } of own) {
      if (type === "comments" || type === "threadedComment") for (const [cell, note] of notesOf(await archive.xml(target))) notes.set(cell, note);
      if (type === "drawing") for (const { type, target: chart } of (await archive.relations(target)).values()) if (type === "chart") charts.push(...await chartLines(archive, chart));
    }
    const isChart = relations.get(id)!.type === "chartsheet", { text, full } = isChart ? { text: "", full: false } : await sheetText(await archive.xml(path), roomForSheet(written.reduce((sum, { length }) => sum + length, 0)), texts, styles, from1904, notes);
    written.push([`[Sheet "${name}"${hidden ? ", hidden" : ""}]`, text, ...charts].filter(Boolean).join("\n") + (full ? "\n[The sheet goes on. Only its start was read.]" : ""));
  }
  return written.join(`\n${PART_BREAK}\n`);
}
