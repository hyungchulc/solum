import { emptyTable, isTable, lineAt, newlineOf, Unreadable, type Edited, type Plain, type Table } from "./values.js";

/** A small reader of JSON with comments and trailing commas that knows where everything stands, so that one entry can be changed in place. */
interface Member { key: string; from: number; value: Node; /** After the comma, if there is one. */ comma?: number }
interface Node { from: number; to: number; plain: Plain; members?: Member[] }

const DEEPEST = 100;

class Reader {
  at = 0;
  constructor(readonly text: string) {}

  fail(): never {
    throw new Unreadable(lineAt(this.text, this.at));
  }

  /** Spaces, line ends and comments. */
  skip(): void {
    for (;;) {
      while (" \t\r\n".includes(this.text[this.at] ?? "x")) this.at++;
      if (this.text.startsWith("//", this.at)) {
        const end = this.text.indexOf("\n", this.at);
        this.at = end < 0 ? this.text.length : end;
      } else if (this.text.startsWith("/*", this.at)) {
        const end = this.text.indexOf("*/", this.at + 2);
        if (end < 0) this.fail();
        this.at = end + 2;
      } else return;
    }
  }

  take(letter: string): boolean {
    if (this.text[this.at] !== letter) return false;
    this.at++;
    return true;
  }

  string(): string {
    const from = this.at;
    if (!this.take('"')) this.fail();
    while (this.text[this.at] !== '"') {
      if (this.at >= this.text.length || this.text[this.at] === "\n") this.fail();
      this.at += this.text[this.at] === "\\" ? 2 : 1;
    }
    this.at++;
    return this.parse(from) as string;
  }

  private parse(from: number): Plain {
    try {
      return JSON.parse(this.text.slice(from, this.at)) as Plain;
    } catch {
      this.at = from;
      return this.fail();
    }
  }

  value(depth = 0): Node {
    if (depth > DEEPEST) this.fail();
    const from = this.at, letter = this.text[from];
    if (letter === '"') return { from, plain: this.string(), to: this.at };
    if (letter === "[") {
      this.at++;
      const list: Plain[] = [];
      for (this.skip(); !this.take("]"); this.skip()) {
        list.push(this.value(depth + 1).plain);
        this.skip();
        if (!this.take(",") && this.text[this.at] !== "]") this.fail();
      }
      return { from, plain: list, to: this.at };
    }
    if (letter === "{") {
      this.at++;
      const members: Member[] = [], plain = emptyTable();
      for (this.skip(); !this.take("}"); this.skip()) {
        const start = this.at, key = this.string();
        // Programs do not agree on which of the two counts.
        if (Object.hasOwn(plain, key)) this.fail();
        this.skip();
        if (!this.take(":")) this.fail();
        this.skip();
        const member: Member = { key, from: start, value: this.value(depth + 1) };
        this.skip();
        if (this.take(",")) member.comma = this.at;
        else if (this.text[this.at] !== "}") this.fail();
        members.push(member);
        plain[key] = member.value.plain;
      }
      return { from, plain, members, to: this.at };
    }
    this.at += /^[-+.\w]*/.exec(this.text.slice(from, from + 400))![0].length;
    return { from, plain: this.parse(from), to: this.at };
  }
}

function read(text: string): Node {
  const reader = new Reader(text);
  reader.skip();
  const root = reader.value();
  reader.skip();
  if (reader.at < text.length || !root.members) reader.fail();
  return root;
}

/** An empty file counts as one with nothing in it. */
export const readJson = (text: string): Table => (text.trim() ? (read(text).plain as Table) : emptyTable());

const spaceBefore = (text: string, at: number) => { let from = at; while (text[from - 1] === " " || text[from - 1] === "\t") from--; return text.slice(from, at); };
const startsLine = (text: string, at: number) => { const start = at - spaceBefore(text, at).length; return start === 0 || text[start - 1] === "\n"; };
const pretty = (value: Plain, unit: string, indent: string, line: string) => JSON.stringify(value, null, unit).replace(/\n/g, line + indent);
/** At a line end, before its "\r". */
const lineEnd = (text: string, at: number) => (text[at - 1] === "\r" ? at - 1 : at);

/** The end of the line on which an object opens, when nothing but a comment follows there. */
function openLineEnd(text: string, object: Node): number | undefined {
  const reader = new Reader(text);
  reader.at = object.from + 1;
  for (;;) {
    while (" \t\r".includes(text[reader.at] ?? "x")) reader.at++;
    if (text[reader.at] === "\n") return lineEnd(text, reader.at);
    if (text.startsWith("//", reader.at)) return lineEnd(text, text.indexOf("\n", reader.at));
    if (!text.startsWith("/*", reader.at)) return undefined;
    reader.at = text.indexOf("*/", reader.at) + 2;
  }
}

/** Puts `name` first into the object at `path`, which is made where it is missing. The caller knows that the name is free. */
export function addToJson(text: string, path: readonly string[], name: string, value: Plain): Edited {
  const line = newlineOf(text);
  if (!text.trim()) {
    const whole = path.reduceRight<Plain>((inner, key) => ({ [key]: inner }), { [name]: value });
    const piece = pretty(whole, "  ", "", line) + line;
    return { text: piece, line: 1, piece };
  }
  let object = read(text), rest = [...path];
  const first = object.members![0], unit = first && startsLine(text, first.from) ? spaceBefore(text, first.from) || "  " : "  ";
  while (rest.length) {
    const next = object.members!.find(({ key }) => key === rest[0]);
    if (!next) break;
    if (!next.value.members) throw new Unreadable(lineAt(text, next.from));
    object = next.value;
    rest = rest.slice(1);
  }
  const [key, ...inner] = [...rest, name], put = inner.reduceRight<Plain>((of, part) => ({ [part]: of }), value);
  const members = object.members!, member = members[0], open = openLineEnd(text, object);
  const insert = (at: number, piece: string): Edited => ({ text: text.slice(0, at) + piece + text.slice(at), line: lineAt(text, at) + (piece.startsWith(line) ? 1 : 0), piece });
  if (member && (open === undefined || !startsLine(text, member.from))) {
    const space = /^[ \t]*/.exec(text.slice(object.from + 1))![0];
    return insert(object.from + 1, `${space}${JSON.stringify(key)}: ${JSON.stringify(put)},`);
  }
  const own = /^[ \t]*/.exec(text.slice(text.lastIndexOf("\n", object.from) + 1))![0], indent = member ? spaceBefore(text, member.from) : own + unit;
  const entry = `${line}${indent}${JSON.stringify(key)}: ${pretty(put, unit, indent, line)}`;
  if (member) return insert(open!, entry + ",");
  if (open !== undefined) return insert(open, entry);
  // Nothing in it, or a comment on the same line.
  const at = object.to - 1, empty = !text.slice(object.from + 1, at).trim(), from = empty ? object.from + 1 : at;
  return { text: text.slice(0, from) + entry + line + own + text.slice(at), line: lineAt(text, from) + 1, piece: entry };
}

/** Takes `name` out of the object at `path`, with its comma and its line. */
export function takeFromJson(text: string, path: readonly string[], name: string): Edited {
  let object = read(text);
  for (const key of path) object = object.members?.find((member) => member.key === key)?.value ?? { from: 0, to: 0, plain: null, members: [] };
  const members = object.members ?? [], index = members.findIndex(({ key }) => key === name), member = members[index];
  if (!member) throw new Unreadable(1);
  const piece = text.slice(member.from - spaceBefore(text, member.from).length, member.value.to), line = lineAt(text, member.from);
  let to = member.comma ?? member.value.to, from = member.from;
  const alone = members.length === 1, before = text.slice(object.from + 1, member.from), after = text.slice(to, object.to - 1);
  if (alone && !before.trim() && !after.trim()) return { text: text.slice(0, object.from + 1) + text.slice(object.to - 1), line, piece };
  const ends = /^[ \t]*(\r?\n|$)/.test(text.slice(to)), spaces = spaceBefore(text, from).length;
  if (startsLine(text, from) && ends && from - spaces > 0) from = lineEnd(text, from - spaces - 1);
  else if (!startsLine(text, from)) from -= spaces;
  let head = text.slice(0, from);
  // The one before it is the last one now.
  const previous = members[index - 1];
  if (!member.comma && previous?.comma) head = text.slice(0, previous.comma - 1) + text.slice(previous.comma, from);
  return { text: head + text.slice(to), line, piece };
}

export const memberOf = (table: Table, path: readonly string[]): Plain | undefined =>
  path.reduce<Plain | undefined>((found, key) => (isTable(found) && Object.hasOwn(found, key) ? found[key] : undefined), table);
