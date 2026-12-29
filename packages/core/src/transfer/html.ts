/** Enough of HTML for what other apps export. It only takes the text apart: nothing in it is run or loaded. */
export interface HtmlElement {
  tag: string;
  attrs: Map<string, string>;
  children: HtmlNode[];
}
export type HtmlNode = HtmlElement | string;

const VOID = new Set(["area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "param", "source", "track", "wbr"]);
/** Their content is no text of the page. */
const RAW = new Set(["script", "style", "template"]);
/** Elements that are deeper than this stand beside each other, so no page can use up the stack. */
const MAX_DEPTH = 100;
const NAMED: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", hellip: "…", ndash: "–", mdash: "—", rarr: "→", copy: "©", reg: "®", trade: "™" };

function unescaped(text: string): string {
  return text.replace(/&(?:#(\d{1,7})|#x([\da-f]{1,6})|([a-z]{2,8}));/gi, (whole, decimal?: string, hex?: string, name?: string) => {
    if (name) return Object.hasOwn(NAMED, name) ? NAMED[name]! : whole;
    const code = decimal ? Number(decimal) : parseInt(hex!, 16);
    return code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code < 0xe000) ? String.fromCodePoint(code) : whole;
  });
}

function attributes(text: string): Map<string, string> {
  const found = new Map<string, string>();
  // Every part stops at a character that it cannot hold, so no text takes long.
  for (const [, name, double, single, bare] of text.matchAll(/([^\s"'=<>/]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g)) {
    const key = name!.toLowerCase();
    if (!found.has(key)) found.set(key, unescaped(double ?? single ?? bare ?? ""));
  }
  return found;
}

/** Where the tag ends that begins at `at`, not counting a ">" in the value of an attribute. */
function tagEnd(html: string, at: number): number {
  let quote = "";
  for (let i = at; i < html.length; i++) {
    const c = html[i]!;
    if (quote) {
      if (c === quote) quote = "";
    } else if (c === '"' || c === "'") quote = c;
    else if (c === ">") return i;
  }
  return -1;
}

export function parseHtml(html: string): HtmlElement {
  const root: HtmlElement = { tag: "", attrs: new Map(), children: [] }, open = [root];
  const write = (text: string) => void (text && open.at(-1)!.children.push(unescaped(text)));
  let at = 0;
  while (at < html.length) {
    const next = html.indexOf("<", at);
    if (next < 0) break;
    write(html.slice(at, next));
    at = next;
    if (html.startsWith("<!--", at)) {
      const end = html.indexOf("-->", at + 4);
      if (end < 0) return root;
      at = end + 3;
      continue;
    }
    if (!/[a-z/!?]/i.test(html[at + 1] ?? "")) {
      write("<");
      at++;
      continue;
    }
    const end = tagEnd(html, at + 1);
    if (end < 0) break;
    const inner = html.slice(at + 1, end), [, slash, name] = /^(\/?)([^\s/>]*)/.exec(inner)!, tag = name!.toLowerCase();
    at = end + 1;
    if (!/^[a-z]/.test(tag)) continue;
    if (slash) {
      const from = open.findLastIndex((element) => element.tag === tag);
      if (from > 0) open.length = from;
      continue;
    }
    if (RAW.has(tag)) {
      // Searched only from here on, and only once: without an end, everything after it is its content.
      const close = new RegExp(`</${tag}\\s*>`, "gi");
      close.lastIndex = at;
      const found = close.exec(html);
      if (!found) return root;
      at = close.lastIndex;
      continue;
    }
    const element: HtmlElement = { tag, attrs: attributes(inner.slice(name!.length)), children: [] };
    open.at(-1)!.children.push(element);
    if (!VOID.has(tag) && !inner.endsWith("/") && open.length < MAX_DEPTH) open.push(element);
  }
  write(html.slice(at));
  return root;
}

export const isElement = (node: HtmlNode): node is HtmlElement => typeof node !== "string";
export const hasClass = (node: HtmlNode, name: string) => isElement(node) && (node.attrs.get("class") ?? "").split(/\s+/).includes(name);

/** The elements below that fit, in their order. What is within one that fits is not looked at. */
export function findAll(node: HtmlElement, fits: (element: HtmlElement) => boolean): HtmlElement[] {
  return node.children.filter(isElement).flatMap((child) => (fits(child) ? [child] : findAll(child, fits)));
}
export const findOne = (node: HtmlElement, fits: (element: HtmlElement) => boolean): HtmlElement | undefined => findAll(node, fits)[0];

export const textOf = (node: HtmlNode): string => (isElement(node) ? (node.tag === "br" ? "\n" : node.children.map(textOf).join("")) : node);
