import type { Archive, Relation } from "./archive.js";
import { Blocks } from "./blocks.js";
import { chartLines } from "./charts.js";
import { readXml } from "./xml.js";

/** Numbers of pages, dates and footers of a whole talk say nothing about a slide. */
const SIDE = new Set(["sldNum", "dt", "ftr", "hdr", "sldImg"]);

/** The title and everything else on a slide. A text that is built up by points keeps how deep each of them is. */
function slideText(xml: string, relations: Map<string, Relation>, drawn: Map<string, string[]>): { title: string; text: string } {
  const blocks = new Blocks(), title: string[] = [];
  let kind: string | undefined, text = "", said = false, deep = 0, inBody = false, described = "", above = false, link: string | undefined, inTable = 0;
  readXml(xml, {
    open(name, attribute) {
      if (blocks.full) return "enough";
      switch (name) {
        case "Fallback": case "rPh": return "over";
        case "sp": kind = undefined; inBody = false; break;
        case "ph": kind = attribute("type") ?? "body"; inBody = kind === "body" || kind === "obj"; break;
        case "p": text = ""; deep = 0; break;
        case "pPr": deep = Number(attribute("lvl")) || 0; break;
        case "t": said = true; break;
        case "br": text += "\n"; break;
        case "hlinkClick": { const to = relations.get(attribute("r:id") ?? ""); link = to?.outside ? to.target : undefined; break; }
        case "cNvPr": described = attribute("descr")?.trim() ?? ""; break;
        case "pic": case "graphicFrame": kind = undefined; inBody = false; break;
        case "blip": blocks.line(described ? `[Picture: ${described}]` : "[Picture]"); break;
        case "tbl": blocks.table(); inTable++; break;
        case "tr": blocks.row(); break;
        // A cell that another one covers is there as well, and empty.
        case "tc": blocks.cell(); above = ["1", "true"].includes(attribute("vMerge") ?? ""); break;
        // A chart, or a drawing that PowerPoint makes of a list. Its words are in a part of their own.
        case "chart": case "relIds": for (const line of drawn.get(attribute("r:id") ?? attribute("r:dm") ?? "") ?? []) blocks.line(line); break;
      }
    },
    text(part) { if (said) text += part; },
    close(name) {
      switch (name) {
        case "t": said = false; break;
        case "r": if (link && !text.includes(link)) text += ` (${link})`; link = undefined; break;
        case "p":
          if (kind !== undefined && SIDE.has(kind) || !text.trim()) break;
          if (kind === "title" || kind === "ctrTitle") title.push(text.trim());
          else blocks.line(text, inBody && !inTable ? { mark: "-", deep } : {});
          break;
        case "tc": blocks.endCell(above ? { above } : {}); break;
        case "tr": blocks.endRow(); break;
        case "tbl": blocks.endTable(); inTable--; break;
      }
    },
  });
  return { title: title.join(" ").replace(/\s*\n\s*/g, " "), text: blocks.toString() };
}

/** A talk of PowerPoint: every slide with what is said to it in the notes. */
export async function readTalk(archive: Archive, main: string): Promise<string> {
  const relations = await archive.relations(main), slides: string[] = [], written: string[] = [];
  readXml(await archive.xml(main), { open(name, attribute) { if (name === "sldId") { const path = relations.get(attribute("r:id") ?? "")?.target; if (path) slides.push(path); } } });
  for (const [index, path] of slides.entries()) {
    const xml = await archive.xml(path), own = await archive.relations(path), drawn = new Map<string, string[]>();
    for (const [id, { type, target }] of own) {
      if (type === "chart") drawn.set(id, await chartLines(archive, target));
      else if (type === "diagramData") drawn.set(id, slideText(await archive.xml(target), own, drawn).text.split("\n").filter(Boolean).map((line) => `- ${line}`));
    }
    const { title, text } = slideText(xml, own, drawn), hidden = /^[^<]*(?:<\?[^>]*>\s*)?<(?:\w+:)?sld\s[^>]*\bshow\s*=\s*["'](?:0|false)["']/.test(xml);
    const notes = [...own.values()].find(({ type }) => type === "notesSlide"), said = notes ? slideText(await archive.xml(notes.target), own, drawn).text.replace(/^ *- /gm, "") : "";
    written.push([`## Slide ${index + 1}${hidden ? " (hidden)" : ""}${title && `: ${title}`}`, text, said && `[Notes] ${said}`].filter(Boolean).join("\n"));
  }
  return written.join("\n\n");
}
