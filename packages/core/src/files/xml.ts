/** The value of an attribute, by its name with or without the prefix. */
export type Attribute = (name: string) => string | undefined;
/** Names come without their prefix, because every program may choose its own. */
export interface XmlReader {
  /** "over": nothing that is in this element is of interest. "enough": nothing more of the file is. */
  open?(name: string, attribute: Attribute): void | "over" | "enough";
  text?(text: string): void;
  close?(name: string): void;
}

/** The five and numbers. What a file defines for itself stays as it is written, so nothing is fetched and nothing grows. */
const KNOWN: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
const plain = (text: string) => (text.includes("&") ? text.replace(/&(?:#(\d{1,7})|#x([\da-f]{1,6})|(amp|lt|gt|quot|apos));/gi, (whole, decimal?: string, hex?: string, name?: string) => {
  if (name) return KNOWN[name.toLowerCase()]!;
  const code = decimal ? Number(decimal) : parseInt(hex!, 16);
  return code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code < 0xe000) ? String.fromCodePoint(code) : whole;
}) : text);

const local = (name: string) => name.slice(name.indexOf(":") + 1);
function attributesOf(text: string): Attribute {
  let found: Map<string, string> | undefined;
  return (name) => {
    if (!found) {
      found = new Map();
      for (const [, key, double, single] of text.matchAll(/([^\s"'=<>/]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) {
        found.set(key!, plain(double ?? single ?? ""));
        if (key!.includes(":") && !found.has(local(key!))) found.set(local(key!), plain(double ?? single ?? ""));
      }
    }
    return found.get(name);
  };
}

/** Where the tag ends that begins at `at`, not counting a ">" in the value of an attribute. */
function endOf(xml: string, at: number): number {
  for (let from = at; ;) {
    const end = xml.indexOf(">", from);
    if (end < 0) return -1;
    let quote = -1, next = from;
    // Looks only at the quotation marks before it. An open one goes on behind the ">".
    for (; (quote = nextQuote(xml, next, end)) >= 0;) {
      const close = xml.indexOf(xml[quote]!, quote + 1);
      if (close < 0) return -1;
      next = close + 1;
      if (close > end) break;
    }
    if (quote < 0) return end;
    from = next;
  }
}
function nextQuote(xml: string, from: number, to: number): number {
  for (let at = from; at < to; at++) if (xml[at] === '"' || xml[at] === "'") return at;
  return -1;
}

/** Takes XML apart, from its start to its end or to where it breaks off. It builds nothing, so a sheet of a hundred thousand rows needs no more room than its text. */
export function readXml(xml: string, reader: XmlReader): void {
  for (const _ of taken(xml, reader));
}
/** The same for a part that can be long. solumd has one thread for everything, so others get their turn meanwhile. */
export async function readLongXml(xml: string, reader: XmlReader): Promise<void> {
  let since = performance.now();
  for (const _ of taken(xml, reader)) {
    if (performance.now() - since < 20) continue;
    await new Promise<void>((next) => setImmediate(next));
    since = performance.now();
  }
}
function* taken(xml: string, { open, text, close }: XmlReader): Generator<void> {
  /** How many elements deep it is in one that is passed over. */
  let over = 0, steps = 0;
  for (let at = 0; at < xml.length;) {
    if (++steps % 1000 === 0) yield;
    const next = xml.indexOf("<", at);
    if (next < 0) return;
    if (next > at && !over) text?.(plain(xml.slice(at, next)));
    if (xml.startsWith("<!--", next)) { at = after(xml, "-->", next + 4); continue; }
    if (xml.startsWith("<![CDATA[", next)) { at = after(xml, "]]>", next + 9); if (!over) text?.(xml.slice(next + 9, at - 3)); continue; }
    if (xml[next + 1] === "?") { at = after(xml, "?>", next + 2); continue; }
    // A definition of its own, with entities between square brackets.
    if (xml[next + 1] === "!") { const bracket = xml.indexOf("[", next), end = xml.indexOf(">", next); at = bracket >= 0 && bracket < end ? after(xml, ">", after(xml, "]", bracket)) : after(xml, ">", next); continue; }
    const end = endOf(xml, next + 1);
    if (end < 0) return;
    at = end + 1;
    if (xml[next + 1] === "/") {
      if (over) over--;
      else close?.(local(xml.slice(next + 2, end).trim()));
      continue;
    }
    const empty = xml[end - 1] === "/", inner = xml.slice(next + 1, empty ? end - 1 : end), name = /^[^\s/]*/.exec(inner)![0];
    if (over) { if (!empty) over++; continue; }
    const does = open?.(local(name), attributesOf(inner.slice(name.length)));
    if (does === "enough") return;
    if (does === "over") { if (!empty) over = 1; } else if (empty) close?.(local(name));
  }
}
function after(xml: string, sign: string, from: number): number {
  const at = xml.indexOf(sign, from);
  return at < 0 ? xml.length : at + sign.length;
}
