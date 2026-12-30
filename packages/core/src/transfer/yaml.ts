/** The lines at the top of a note. Only what people write there is read: names with a text, a number, a yes or no, or a list. */
export type Front = Map<string, unknown>;

const QUOTED = /^("(?:[^"\\]|\\.)*"|'(?:[^']|'')*')\s*(?:#.*)?$/;
// With "s", because a text copied from a slide can have a line separator (U+2028) in it, and that ends no line here.
const KEY = /^("(?:[^"\\]|\\.)*"|'(?:[^']|'')*'|[^\s\-#"'[{].*?):(?=\s|$)(.*)$/s;

function json(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

function unquoted(text: string): string {
  if (text[0] === "'") return text.slice(1, -1).replaceAll("''", "'");
  const value = json(text);
  return typeof value === "string" ? value : text.slice(1, -1).replace(/\\(["\\])/g, "$1");
}

/** [a, "b, c"]. Nothing for a list in a list, which stays a text. */
function flowList(text: string): unknown[] | undefined {
  if (!text.startsWith("[") || !text.endsWith("]")) return undefined;
  const inner = text.slice(1, -1).trim(), items: unknown[] = [];
  const item = /\s*("(?:[^"\\]|\\.)*"|'(?:[^']|'')*'|[^,"'[\]{}][^,[\]{}]*)\s*(?:,|$)/y;
  while (item.lastIndex < inner.length) {
    const found = item.exec(inner);
    if (!found) return undefined;
    items.push(scalar(found[1]!));
  }
  return items;
}

/** A number is one only when it is written as Solum would write it. 1.10, 007 and an id of 20 digits keep every digit as texts. */
export function scalar(text: string): unknown {
  const value = text.trim(), quoted = QUOTED.exec(value);
  if (quoted) return unquoted(quoted[1]!);
  if (/^[[{]/.test(value)) {
    const whole = json(value);
    if (whole !== undefined) return whole;
  }
  const plain = value.replace(/\s+#.*$/, "");
  const list = flowList(plain);
  if (list) return list;
  if (/^(?:null|~)?$/i.test(plain)) return null;
  if (/^(?:true|false)$/i.test(plain)) return plain.toLowerCase() === "true";
  if (/^-?\d/.test(plain) && String(Number(plain)) === plain) return Number(plain);
  return plain;
}

/** The text of indented lines without what they are all indented by. */
function dedented(lines: string[]): string {
  const depth = Math.min(...lines.filter((line) => line.trim()).map((line) => line.search(/\S/)));
  return lines.map((line) => line.slice(depth)).join("\n").trimEnd();
}

function valueOf(head: string, below: string[]): unknown {
  const text = head.trim(), more = below.filter((line) => line.trim());
  const block = /^([|>])[+\-\d]*\s*(?:#.*)?$/.exec(text)?.[1];
  if (block && more.length) {
    const lines = dedented(below);
    return block === "|" ? lines : lines.replace(/([^\n])\n(?=[^\s])/g, "$1 ").replace(/\n\n/g, "\n");
  }
  if (!more.length) return scalar(text);
  if (text && !text.startsWith("#")) return scalar([text, ...more.map((line) => line.trim())].join(" "));
  const items = more.map((line) => /^\s*-(?:\s+(.*))?$/s.exec(line));
  const simple = items.every((item) => item && !(item[1] && !QUOTED.test(item[1]) && KEY.test(item[1])));
  // What is nested deeper has no place in a record's properties, so it is kept as it is written.
  return simple ? items.map((item) => scalar(item![1] ?? "")) : dedented(below);
}

/** Lines that are not understood make all of them a part of the text, so nothing goes missing. */
export function splitFront(text: string): { front: Front; body: string } {
  const clean = text.replace(/^\uFEFF/, "");
  const match = /^---[ \t]*\r?\n(?:([\s\S]*?)\r?\n)?---[ \t]*(?:\r?\n|$)/.exec(clean);
  const front: Front = new Map();
  if (!match) return { front, body: clean };
  const lines = (match[1] ?? "").split(/\r?\n/);
  for (let i = 0; i < lines.length;) {
    const line = lines[i++]!;
    if (!line.trim() || line.startsWith("#")) continue;
    const key = KEY.exec(line);
    if (!key) return { front: new Map(), body: clean };
    const below: string[] = [];
    while (i < lines.length && (!lines[i]!.trim() || /^\s/.test(lines[i]!) || (!key[2]!.trim() && /^-(\s|$)/.test(lines[i]!)))) below.push(lines[i++]!);
    front.set(/^["']/.test(key[1]!) ? unquoted(key[1]!) : key[1]!.trim(), valueOf(key[2]!, below));
  }
  return { front, body: clean.slice(match[0].length) };
}

const PLAIN = /^[\p{L}_](?:[\p{L}\p{N}_ ./-]*[\p{L}\p{N}_./-])?$/u;

/** Texts that other programs could take for something else are quoted. */
function written(value: unknown): string {
  if (typeof value !== "string") return JSON.stringify(value) ?? "null";
  const plain = /^\d{4}-\d\d-\d\d$/.test(value) || (PLAIN.test(value) && !/^(?:null|true|false|yes|no|on|off|y|n)$/i.test(value));
  return plain ? value : JSON.stringify(value);
}

export function frontText(front: Iterable<[string, unknown]>): string {
  const lines = ["---"];
  for (const [key, value] of front) {
    const name = written(key);
    // One line for each is how Obsidian writes lists of texts.
    if (Array.isArray(value) && value.length && value.every((item) => typeof item === "string")) lines.push(name + ":", ...value.map((item) => "  - " + written(item)));
    else lines.push(name + ": " + written(value));
  }
  return [...lines, "---", ""].join("\n");
}
