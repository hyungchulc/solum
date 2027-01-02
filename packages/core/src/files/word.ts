import type { Archive, Relation } from "./archive.js";
import { Blocks } from "./blocks.js";
import { chartLines } from "./charts.js";
import { readLongXml, readXml, type Attribute } from "./xml.js";

interface Level { format: string; text: string; start: number }
interface Style { name: string; based?: string; outline?: number; list?: string; level?: number }
interface Paragraph { text: string; style?: string; list?: string; level?: number; outline?: number }

const ALPHABETS: Record<string, string> = { lowerLetter: "abcdefghijklmnopqrstuvwxyz", upperLetter: "ABCDEFGHIJKLMNOPQRSTUVWXYZ", ganada: "가나다라마바사아자차카타파하", chosung: "ㄱㄴㄷㄹㅁㅂㅅㅇㅈㅊㅋㅌㅍㅎ", aiueo: "アイウエオカキクケコサシスセソ", iroha: "イロハニホヘトチリヌルヲワカヨ", decimalEnclosedCircle: "①②③④⑤⑥⑦⑧⑨⑩⑪⑫⑬⑭⑮⑯⑰⑱⑲⑳" };
const ROMAN = [["m", 1000], ["cm", 900], ["d", 500], ["cd", 400], ["c", 100], ["xc", 90], ["l", 50], ["xl", 40], ["x", 10], ["ix", 9], ["v", 5], ["iv", 4], ["i", 1]] as const;
function roman(number: number): string {
  let text = "", left = Math.min(number, 3999);
  for (const [sign, value] of ROMAN) while (left >= value) { text += sign; left -= value; }
  return text;
}
/** A number of a list as the document shows it. An agreement is quoted by these. */
export function counted(number: number, format: string): string {
  if (format === "lowerRoman") return roman(number);
  if (format === "upperRoman") return roman(number).toUpperCase();
  if (format === "none") return "";
  const letters = ALPHABETS[format];
  return letters && number >= 1 && number <= letters.length ? letters[number - 1]! : String(number);
}

/** The lists of a document, and how far each has counted. */
class Lists {
  private readonly kinds = new Map<string, Map<number, Level>>();
  private readonly lists = new Map<string, { kind: string; starts: Map<number, number> }>();
  private readonly counts = new Map<string, number[]>();
  private readonly begun = new Set<string>();

  constructor(xml: string) {
    let kind: Map<number, Level> | undefined, level: Level | undefined, list: { kind: string; starts: Map<number, number> } | undefined, over = 0;
    readXml(xml, { open: (name, attribute) => {
      const value = attribute("val") ?? "";
      if (name === "abstractNum") this.kinds.set(attribute("abstractNumId") ?? "", kind = new Map());
      else if (name === "num") { this.lists.set(attribute("numId") ?? "", list = { kind: "", starts: new Map() }); kind = level = undefined; }
      else if (name === "abstractNumId" && list) list.kind = value;
      else if (name === "lvlOverride") over = Number(attribute("ilvl")) || 0;
      else if (name === "startOverride") list?.starts.set(over, Number(value) || 0);
      else if (name === "lvl") { level = { format: "decimal", text: "", start: 1 }; kind?.set(Number(attribute("ilvl")) || 0, level); }
      else if (name === "start" && level) level.start = Number(value) || 0;
      else if (name === "numFmt" && level) level.format = value;
      else if (name === "lvlText" && level) level.text = value;
    } });
  }

  /** What stands before the next paragraph of this list. */
  next(id: string, level: number): string | undefined {
    const list = this.lists.get(id), kind = list && this.kinds.get(list.kind), here = kind?.get(level);
    if (!list || !kind || !here) return undefined;
    if (here.format === "bullet") return "-";
    const counts = this.counts.get(list.kind) ?? [], restarts = list.starts.size > 0 && !this.begun.has(id);
    this.begun.add(id);
    if (restarts) for (const [at, start] of list.starts) counts[at] = start - 1;
    for (let at = 0; at < level; at++) counts[at] ??= kind.get(at)?.start ?? 1;
    counts[level] = (counts[level] ?? here.start - 1) + 1;
    counts.length = level + 1;
    this.counts.set(list.kind, counts);
    return here.text.replace(/%(\d)/g, (_, at: string) => counted(counts[Number(at) - 1] ?? 1, kind.get(Number(at) - 1)?.format ?? "decimal")).trim();
  }
}

function stylesOf(xml: string): Map<string, Style> {
  const styles = new Map<string, Style>();
  let style: Style | undefined;
  readXml(xml, { open: (name, attribute) => {
    const value = attribute("val") ?? "";
    if (name === "style") styles.set(attribute("styleId") ?? "", style = { name: "" });
    else if (!style) return name === "docDefaults" || name === "latentStyles" ? "over" : undefined;
    else if (name === "name") style.name = value.toLowerCase();
    else if (name === "basedOn") style.based = value;
    else if (name === "outlineLvl") style.outline = Number(value);
    else if (name === "numId") style.list = value;
    else if (name === "ilvl") style.level = Number(value);
  } });
  return styles;
}

/** What is passed over: what was deleted or moved away while changes are tracked, the same again for older programs, how a word is pronounced, where tabs are set, and how a page looks. */
const OVER = new Set(["del", "moveFrom", "Fallback", "rt", "tabs", "sectPr", "instrText", "delText", "rPrChange", "pPrChange", "tblPrChange"]);

interface Parts { archive: Archive; styles: Map<string, Style>; lists: Lists; relations: Map<string, Relation>; /** What stands at the end, in the order in which it is named. */ notes: Map<string, number>; charts: Map<string, string[]> }

/** The paragraphs and tables of one part: the document itself, a header, or the notes. `each` gets those of one note. */
async function write(xml: string, { styles, lists, relations, notes, charts }: Parts, each?: { element: string; begin(attribute: Attribute): Blocks | undefined }): Promise<Blocks> {
  const blocks = new Blocks(), paragraphs: Paragraph[] = [];
  let into: Blocks | undefined = each ? undefined : blocks, saying = false, hidden = false, described = "", link: string | undefined, cell = { across: 1, above: false };
  const add = (text: string) => { const open = paragraphs.at(-1); if (open && !hidden) open.text += text; };
  /** The style of a paragraph can have it from another one. */
  const from = <T>(style: string | undefined, of: (style: Style) => T | undefined): T | undefined => {
    for (let id = style, steps = 0; id !== undefined && steps < 12; steps++) { const known = styles.get(id), value = known && of(known); if (value !== undefined) return value; id = known?.based; }
  };
  const note = (kind: string, attribute: Attribute, called: (number: number) => string) => {
    const id = `${kind} ${attribute("id") ?? ""}`;
    if (!notes.has(id)) notes.set(id, [...notes.keys()].filter((other) => other.startsWith(`${kind} `)).length + 1);
    add(called(notes.get(id)!));
  };
  await readLongXml(xml, {
    open(name, attribute) {
      if (blocks.full) return "enough";
      if (OVER.has(name)) return "over";
      if (each?.element === name) { into = each.begin(attribute); return into ? undefined : "over"; }
      const value = attribute("val"), open = paragraphs.at(-1);
      switch (name) {
        case "p": paragraphs.push({ text: "" }); hidden = false; break;
        case "pStyle": if (open) open.style = value; break;
        case "ilvl": if (open) open.level = Number(value) || 0; break;
        case "numId": if (open) open.list = value; break;
        case "outlineLvl": if (open) open.outline = Number(value); break;
        case "r": hidden = false; break;
        case "vanish": hidden = value !== "0" && value !== "false"; break;
        case "t": saying = true; break;
        case "tab": case "ptab": add("\t"); break;
        case "br": case "cr": add("\n"); break;
        case "noBreakHyphen": add("-"); break;
        case "sym": add(symbol(attribute("char"))); break;
        case "footnoteReference": note("footnote", attribute, (number) => `[^${number}]`); break;
        case "endnoteReference": note("endnote", attribute, (number) => `[^e${number}]`); break;
        case "commentReference": note("comment", attribute, (number) => `[comment ${number}]`); break;
        case "hyperlink": { const to = relations.get(attribute("r:id") ?? ""); link = to?.outside ? to.target : undefined; break; }
        case "docPr": described = attribute("descr")?.trim() ?? ""; break;
        case "blip": case "imagedata": add(described ? `[Picture: ${described}]` : "[Picture]"); described = ""; break;
        case "chart": for (const line of charts.get(attribute("r:id") ?? "") ?? []) into?.line(line); break;
        // A formula as somebody would type it in one line.
        case "num": add("("); break;
        case "den": add("/("); break;
        case "sup": add("^("); break;
        case "sub": add("_("); break;
        case "rad": add("√("); break;
        case "tbl": into?.table(); break;
        case "tr": into?.row(); break;
        case "tc": into?.cell(); cell = { across: 1, above: false }; break;
        case "gridSpan": cell.across = Number(value) || 1; break;
        case "vMerge": cell.above = value !== "restart"; break;
      }
    },
    text(text) { if (saying) add(text); },
    close(name) {
      switch (name) {
        case "t": saying = false; break;
        case "num": case "den": case "sup": case "sub": case "rad": add(")"); break;
        case "hyperlink": if (link && !paragraphs.at(-1)?.text.includes(link)) add(` (${link})`); link = undefined; break;
        case "p": {
          const done = paragraphs.pop();
          if (!done) break;
          const named = from(done.style, ({ name }) => /^heading (\d)$/.exec(name)?.[1]), outline = done.outline ?? from(done.style, ({ outline }) => outline);
          const heading = named ? Number(named) : outline !== undefined && outline < 9 ? outline + 1 : from(done.style, ({ name }) => (name === "title" ? 1 : undefined)) ?? 0;
          const list = done.list ?? from(done.style, ({ list }) => list), level = done.level ?? from(done.style, ({ level }) => level) ?? 0;
          const mark = list && list !== "0" && done.text.trim() ? lists.next(list, level) ?? "" : "";
          into?.line(heading && mark ? `${mark} ${done.text}` : done.text, heading && done.text.trim() ? { heading } : { mark, deep: level });
          break;
        }
        case "tc": into?.endCell(cell); break;
        case "tr": into?.endRow(); break;
        case "tbl": into?.endTable(); break;
      }
    },
  });
  return blocks;
}

/** A sign of a font of pictures, such as an arrow or a tick of Wingdings. */
const SYMBOLS: Record<string, string> = { F0E0: "→", F0DF: "←", F0FC: "✓", F0FB: "✗", F0B7: "•", F0A7: "▪", F0A8: "□", F0FE: "☑", F06F: "□" };
function symbol(code = ""): string {
  const known = SYMBOLS[code.toUpperCase()], number = parseInt(code, 16);
  return known ?? (number > 0x20 && number < 0xe000 ? String.fromCharCode(number) : "");
}

/** A document of Word. `main` is the part with the text. */
export async function readWord(archive: Archive, main: string): Promise<string> {
  const relations = await archive.relations(main), part = (type: string) => [...relations.values()].filter((relation) => relation.type === type && !relation.outside).map(({ target }) => target);
  const charts = new Map<string, string[]>();
  for (const [id, { type, target }] of relations) if (type === "chart") charts.set(id, await chartLines(archive, target));
  const parts: Parts = { archive, styles: stylesOf(await archive.xml(part("styles")[0])), lists: new Lists(await archive.xml(part("numbering")[0])), relations, notes: new Map(), charts };
  const around = async (type: "header" | "footer") => {
    const texts = new Set<string>();
    for (const path of part(type)) texts.add((await write(await archive.xml(path), { ...parts, relations: await archive.relations(path) })).toString());
    // One that only counts the pages says nothing.
    return [...texts].filter((text) => /\p{L}/u.test(text)).map((text) => `[${type === "header" ? "Header" : "Footer"}] ${text.replace(/\s*\n\s*/g, " / ")}`);
  };
  const text = (await write(await archive.xml(main), parts)).toString(), notes: string[] = [];
  for (const [kind, sign] of [["footnote", ""], ["endnote", "e"], ["comment", ""]] as const) {
    const found: { number: number; blocks: Blocks; by?: string }[] = [], xml = await archive.xml(part(`${kind}s`)[0]);
    if (!xml) continue;
    const own = await archive.relations(part(`${kind}s`)[0]!);
    await write(xml, { ...parts, relations: own }, { element: kind, begin: (attribute) => {
      const number = parts.notes.get(`${kind} ${attribute("id") ?? ""}`);
      if (number === undefined) return undefined;
      const note = { number, blocks: new Blocks(), by: attribute("author") };
      found.push(note);
      return note.blocks;
    } });
    for (const { number, blocks, by } of found.sort((a, b) => a.number - b.number)) notes.push(kind === "comment" ? `[comment ${number}${by ? `, ${by}` : ""}]: ${blocks}` : `[^${sign}${number}]: ${blocks}`);
  }
  return [...await around("header"), text, ...(notes.length ? ["", ...notes] : []), ...await around("footer")].join("\n").trim();
}
