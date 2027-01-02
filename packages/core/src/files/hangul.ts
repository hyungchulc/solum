import { inflateRawSync } from "node:zlib";
import type { Archive } from "./archive.js";
import { Blocks } from "./blocks.js";
import type { Compound } from "./compound.js";
import { readLongXml } from "./xml.js";

/** A file of Hangul as it is now: an archive, where each section of the document is XML. */
export async function readHangul(archive: Archive): Promise<string> {
  const blocks = new Blocks(), notes: string[] = [], around: string[] = [];
  let footnotes = 0;
  for (const path of archive.named(/^Contents\/section\d+\.xml$/i)) {
    const paragraphs: string[] = [], aside: { into: Blocks; end: string; label: string }[] = [];
    const cells: { column?: number; across: number; down: number }[] = [];
    let into = blocks, said = false, deleted = false;
    const add = (text: string) => { if (paragraphs.length) paragraphs[paragraphs.length - 1] += text; };
    const begin = (end: string, label: string) => { aside.push({ into, end, label }); into = new Blocks(); };
    await readLongXml(await archive.xml(path), {
      open(name, attribute) {
        if (into.full) return "enough";
        switch (name) {
          case "p": paragraphs.push(""); break;
          case "t": case "script": said = true; break;
          case "lineBreak": add("\n"); break;
          case "tab": add("\t"); break;
          case "nbSpace": case "fwSpace": add(" "); break;
          case "pic": add("[Picture]"); break;
          // What was taken out while changes are tracked.
          case "deleteBegin": deleted = true; break;
          case "deleteEnd": deleted = false; break;
          case "tbl": into.table(); break;
          case "tr": into.row(); break;
          case "tc": into.cell(); cells.push({ across: 1, down: 1 }); break;
          case "cellAddr": Object.assign(cells.at(-1) ?? {}, { column: Number(attribute("colAddr")) || 0 }); break;
          case "cellSpan": Object.assign(cells.at(-1) ?? {}, { across: Number(attribute("colSpan")) || 1, down: Number(attribute("rowSpan")) || 1 }); break;
          case "footNote": case "endNote": footnotes++; add(`[^${footnotes}]`); begin(name, `[^${footnotes}]:`); break;
          case "header": begin(name, "[Header]"); break;
          case "footer": begin(name, "[Footer]"); break;
          // What is written for somebody who cannot see a picture, and how the page looks.
          case "shapeComment": case "secPr": case "ctrlHeader": return "over";
        }
      },
      text(text) { if (said && !deleted) add(text); },
      close(name) {
        if (name === "t" || name === "script") said = false;
        else if (name === "p") into.line(paragraphs.pop() ?? "");
        else if (name === "tc") into.endCell(cells.pop());
        else if (name === "tr") into.endRow();
        else if (name === "tbl") into.endTable();
        else if (name === aside.at(-1)?.end) {
          const { into: back, label } = aside.pop()!, text = String(into);
          if (label.startsWith("[^")) notes.push(`${label} ${text}`);
          else if (/\p{L}/u.test(text)) around.push(`${label} ${text.replace(/\s*\n\s*/g, " / ")}`);
          into = back;
        }
      },
    });
  }
  return [...new Set(around), String(blocks), ...notes].join("\n").trim();
}

/** Kinds of entries in a section of a file of Hangul 5. */
const TEXT = 67, LIST = 72, TABLE = 77;
/** Signs below a space. These stand for themselves, and every other one is followed by seven more that say where a table or a picture is. */
const ALONE: Record<number, string> = { 0: "", 10: "\n", 13: "", 24: "-", 25: "", 26: "", 27: "", 28: "", 29: "", 30: " ", 31: " " };
function spoken(data: Buffer): string {
  let text = "";
  for (let at = 0; at + 1 < data.length; at += 2) {
    const sign = data.readUInt16LE(at);
    if (sign >= 32) text += String.fromCharCode(sign);
    else if (sign in ALONE) text += ALONE[sign];
    else { if (sign === 9) text += "\t"; at += 14; }
  }
  return text;
}

/** How a file of Hangul 5 says that it has a password, or that it was given out so that nobody can change or copy it. */
export class LockedHangul extends Error {}
const MOST_SECTION = 64 * 1024 * 1024;

/** A file of Hangul 5, which was the usual one until 2021. Its sections are lists of entries, each with how deep it is. https://www.hancom.com/support/downloadCenter/hwpOwpml */
export function readOldHangul(file: Compound): string {
  const head = file.file("FileHeader"), flags = head && head.length >= 40 ? head.readUInt32LE(36) : undefined;
  if (flags === undefined || head!.toString("latin1", 0, 17) !== "HWP Document File") throw new RangeError("This is no file of Hangul.");
  if (flags & 0b110) throw new LockedHangul();
  const blocks = new Blocks(), sections = file.paths.filter((path) => /^BodyText\/Section\d+$/.test(path)).sort((a, b) => a.localeCompare(b, "en", { numeric: true }));
  for (const path of sections) {
    const packed = file.file(path)!, data = flags & 1 ? inflateRawSync(packed, { maxOutputLength: MOST_SECTION }) : packed;
    /** Tables that are open, by how deep their entry is, and the cell of each that is being written. */
    const tables: { level: number; row: number; cell?: { column: number; across: number; down: number } }[] = [];
    const endCell = () => { const table = tables.at(-1); if (table?.cell) { blocks.endCell(table.cell); table.cell = undefined; } };
    const endTable = () => { endCell(); if (tables.at(-1)!.row >= 0) blocks.endRow(); blocks.endTable(); tables.pop(); };
    for (let at = 0; at + 4 <= data.length && !blocks.full;) {
      const entry = data.readUInt32LE(at), kind = entry & 0x3ff, level = (entry >>> 10) & 0x3ff, short = entry >>> 20, long = short === 0xfff;
      if (long && at + 8 > data.length) break;
      const size = long ? data.readUInt32LE(at + 4) : short, from = at + (long ? 8 : 4), body = data.subarray(from, from + size);
      at = from + size;
      while (tables.length && level < tables.at(-1)!.level) endTable();
      if (kind === TEXT) blocks.line(spoken(body));
      else if (kind === TABLE) { blocks.table(); tables.push({ level, row: -1 }); }
      else if (kind === LIST && tables.length && level === tables.at(-1)!.level && body.length >= 16) {
        const table = tables.at(-1)!, row = body.readUInt16LE(10);
        endCell();
        while (table.row < row && table.row < 100_000) { if (table.row >= 0) blocks.endRow(); blocks.row(); table.row++; }
        table.cell = { column: body.readUInt16LE(8), across: body.readUInt16LE(12), down: body.readUInt16LE(14) };
        blocks.cell();
      }
    }
    while (tables.length) endTable();
  }
  return blocks.toString();
}
