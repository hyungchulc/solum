import { told } from "../texts.js";
import { CalendarError } from "./provider.js";

/** An element by its whole name, such as `DAV:|href`. */
export interface Xml { name: string; children: Xml[]; text: string; /** As they are written, without those that name a namespace. */ attributes?: Record<string, string> }

const DEEPEST = 40, MOST = 400_000;
const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
const NAME = String.raw`[\p{L}_][\p{L}\p{N}_.\-]*(?::[\p{L}_][\p{L}\p{N}_.\-]*)?`;
/** What can come next: a comment, CDATA, an instruction, an end or a start of an element, or text. A document type is none of these. */
const NEXT = new RegExp(String.raw`<!--[\s\S]*?-->|<!\[CDATA\[([\s\S]*?)\]\]>|<\?[\s\S]*?\?>|</(${NAME})\s*>|<(${NAME})((?:\s+${NAME}\s*=\s*(?:"[^"<]*"|'[^'<]*'))*)\s*(/?)>|([^<]+)`, "uy");
const ATTRIBUTE = new RegExp(String.raw`(${NAME})\s*=\s*(?:"([^"]*)"|'([^']*)')`, "gu");

const broken = () => told(CalendarError, "The server's answer is damaged, so Solum has not used it.");

/** Only the five entities that every document has, and numbers. There are no others without a document type. */
const plain = (text: string) => text.replace(/&([^;&]{0,12});?/g, (whole, name: string) => {
  const code = /^#x[\da-f]+$/i.test(name) ? parseInt(name.slice(2), 16) : /^#\d+$/.test(name) ? Number(name.slice(1)) : undefined;
  if (!whole.endsWith(";") || (code === undefined ? !Object.hasOwn(ENTITIES, name) : !code || code > 0x10ffff)) throw broken();
  return code === undefined ? ENTITIES[name]! : String.fromCodePoint(code);
});

/**
 * As much XML as an answer of a calendar server has. A document type is refused, so nothing can be fetched or grow through an entity.
 * One pass from left to right, with a limit on how deep and how many.
 */
export function readXml(source: string): Xml {
  const text = source.replace(/^\ufeff/, ""), top: Xml = { name: "", children: [], text: "" }, open = [{ element: top, tag: "", spaces: { xml: "xml" } as Record<string, string> }];
  let count = 0;
  for (let at = 0; at < text.length;) {
    NEXT.lastIndex = at;
    const found = NEXT.exec(text);
    if (!found) throw broken();
    at = NEXT.lastIndex;
    const [, data, ends, starts, attributes, closed, words] = found, here = open.at(-1)!;
    if (data !== undefined || words !== undefined) {
      const value = data ?? plain(words!);
      if (open.length > 1) here.element.text += value; else if (value.trim()) throw broken();
    } else if (ends !== undefined) {
      if (open.length === 1 || here.tag !== ends) throw broken();
      open.pop();
    } else if (starts !== undefined) {
      if (++count > MOST || open.length > DEEPEST || (open.length === 1 && top.children.length)) throw broken();
      const spaces = Object.assign(Object.create(null) as Record<string, string>, here.spaces), own = Object.create(null) as Record<string, string>;
      for (const [, name, double, single] of attributes!.matchAll(ATTRIBUTE)) {
        if (name === "xmlns" || name!.startsWith("xmlns:")) spaces[name!.slice(6)] = plain(double ?? single!); else own[name!] = plain(double ?? single!);
      }
      const colon = starts.indexOf(":"), space = spaces[starts.slice(0, Math.max(colon, 0))];
      if (colon > 0 && space === undefined) throw broken();
      const element = { name: `${space ?? ""}|${starts.slice(colon + 1)}`, children: [], text: "", ...(Object.keys(own).length && { attributes: own }) };
      here.element.children.push(element);
      if (!closed) open.push({ element, tag: starts, spaces });
    }
  }
  if (open.length !== 1 || !top.children[0]) throw broken();
  return top.children[0];
}

export const escapeXml = (text: string) => text.replace(/[&<>"]/g, (sign) => `&${{ "&": "amp", "<": "lt", ">": "gt", '"': "quot" }[sign]};`);
