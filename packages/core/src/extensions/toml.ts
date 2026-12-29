import { emptyTable, isTable, lineAt, newlineOf, Unreadable, type Edited, type Plain, type Table } from "./values.js";

/**
 * A small reader of TOML 1.0 that knows where each table stands. It takes less than TOML allows where programs do not agree,
 * and says so, because a guess would damage the settings of another program.
 */
interface Block { path: string[]; list: boolean; from: number; /** After the line of its last value. */ to: number }
interface Parsed { root: Table; blocks: Block[]; made: Map<object, Made> }
/** How a table came to be, which says what may still be added to it. */
type Made = "header" | "parent" | "dotted" | "closed" | "list";

const DEEPEST = 100;
const NUMBER = /^[+-]?(?:0x[\da-fA-F](?:_?[\da-fA-F])*|0o[0-7](?:_?[0-7])*|0b[01](?:_?[01])*|inf|nan|(?:0|[1-9](?:_?\d)*)(?:\.\d(?:_?\d)*)?(?:[eE][+-]?\d(?:_?\d)*)?)$/;
const DATE = /^(?:\d{4}-\d{2}-\d{2}(?:[Tt ]\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:[Zz]|[+-]\d{2}:\d{2})?)?|\d{2}:\d{2}:\d{2}(?:\.\d+)?)$/;
const ESCAPES: Record<string, string> = { b: "\b", t: "\t", n: "\n", f: "\f", r: "\r", '"': '"', "\\": "\\" };
const FORBIDDEN = /[\0-\x08\x0b-\x1f\x7f]/;

class Reader {
  at = 0;
  readonly made = new Map<object, Made>();
  constructor(readonly text: string) {}

  fail(): never {
    throw new Unreadable(lineAt(this.text, this.at));
  }

  get letter() { return this.text[this.at] ?? ""; }
  spaces() { while (this.letter === " " || this.letter === "\t") this.at++; }
  lineEnd() { return this.text.startsWith("\r\n", this.at) ? 2 : this.letter === "\n" ? 1 : 0; }

  comment() {
    if (this.letter !== "#") return;
    const from = this.at;
    while (this.at < this.text.length && !this.lineEnd()) this.at++;
    if (FORBIDDEN.test(this.text.slice(from, this.at))) this.fail();
  }

  /** Spaces, line ends and comments. */
  skip() {
    for (;;) {
      this.spaces();
      this.comment();
      const end = this.lineEnd();
      if (!end) return;
      this.at += end;
    }
  }

  /** After a value or a header, only a comment may follow on the line. */
  closeLine() {
    this.spaces();
    this.comment();
    const end = this.lineEnd();
    if (!end && this.at < this.text.length) this.fail();
    this.at += end;
  }

  take(letter: string) {
    if (this.letter !== letter) return false;
    this.at++;
    return true;
  }

  string(): string {
    const quote = this.letter, long = this.text.startsWith(quote.repeat(3), this.at);
    this.at += long ? 3 : 1;
    if (long) this.at += this.lineEnd();
    for (let out = ""; ;) {
      if (this.at >= this.text.length) this.fail();
      if (long ? this.text.startsWith(quote.repeat(3), this.at) : this.letter === quote) {
        this.at += long ? 3 : 1;
        // Up to two more quotes belong to the text.
        for (let more = 0; long && more < 2 && this.letter === quote; more++) { out += quote; this.at++; }
        return out;
      }
      const end = this.lineEnd();
      if (end) {
        if (!long) this.fail();
        out += this.text.slice(this.at, this.at += end);
      } else if (quote === '"' && this.letter === "\\") {
        this.at++;
        const code = /^(?:u([\da-fA-F]{4})|U([\da-fA-F]{8}))/.exec(this.text.slice(this.at, this.at + 9)), number = code && parseInt(code[1] ?? code[2]!, 16);
        if (code) {
          if (number! > 0x10ffff || (number! >= 0xd800 && number! < 0xe000)) this.fail();
          out += String.fromCodePoint(number!);
          this.at += code[0].length;
        } else if (Object.hasOwn(ESCAPES, this.letter)) {
          out += ESCAPES[this.letter];
          this.at++;
        } else if (long && /^[ \t]*\r?\n/.test(this.text.slice(this.at))) {
          this.at += /^\s*/.exec(this.text.slice(this.at))![0].length;
        } else this.fail();
      } else {
        if (FORBIDDEN.test(this.letter)) this.fail();
        out += this.letter;
        this.at++;
      }
    }
  }

  keys(): string[] {
    const path: string[] = [];
    do {
      this.spaces();
      if (this.letter === '"' || this.letter === "'") {
        if (this.text.startsWith(this.letter.repeat(3), this.at)) this.fail();
        path.push(this.string());
      } else {
        const bare = /^[\w-]+/.exec(this.text.slice(this.at, this.at + 400))?.[0] ?? this.fail();
        this.at += bare.length;
        path.push(bare);
      }
      this.spaces();
    } while (this.take("."));
    return path;
  }

  value(depth = 0): Plain {
    if (depth > DEEPEST) this.fail();
    if (this.letter === '"' || this.letter === "'") return this.string();
    if (this.take("[")) {
      const list: Plain[] = [];
      for (this.skip(); !this.take("]"); this.skip()) {
        list.push(this.value(depth + 1));
        this.skip();
        if (!this.take(",") && this.letter !== "]") this.fail();
      }
      return list;
    }
    if (this.take("{")) {
      const table = emptyTable();
      this.spaces();
      if (!this.take("}")) {
        do {
          this.pair(table, depth + 1);
          this.spaces();
        } while (this.take(","));
        if (!this.take("}")) this.fail();
      }
      this.made.set(table, "closed");
      return table;
    }
    const word = /^(?:\d{4}-\d{2}-\d{2} \d{2}:[\d:.+-]*[Zz]?|[\w+.:-]+)/.exec(this.text.slice(this.at, this.at + 400))?.[0] ?? this.fail();
    if (word !== "true" && word !== "false" && !NUMBER.test(word) && !DATE.test(word)) this.fail();
    this.at += word.length;
    // A list of one text cannot stand for a text, so this is never taken for one.
    return word === "true" ? true : word === "false" ? false : ["as written", word];
  }

  /** `a.b = value`, inside a table that is open. */
  pair(table: Table, depth = 0) {
    const path = this.keys(), last = path.pop()!;
    for (const key of path) {
      if (!Object.hasOwn(table, key)) this.made.set(table[key] = emptyTable(), "dotted");
      const next = table[key]!;
      if (!isTable(next) || this.made.get(next) !== "dotted") this.fail();
      table = next;
    }
    if (Object.hasOwn(table, last) || !this.take("=")) this.fail();
    this.spaces();
    table[last] = this.value(depth);
  }

  header(root: Table): { table: Table; path: string[]; list: boolean } {
    this.at++;
    const list = this.take("["), path = this.keys();
    if (!this.take("]") || (list && !this.take("]"))) this.fail();
    let table = root;
    for (const key of path.slice(0, -1)) {
      if (!Object.hasOwn(table, key)) this.made.set(table[key] = emptyTable(), "parent");
      const next = table[key]!, inside = Array.isArray(next) && this.made.get(next) === "list" ? next.at(-1)! : next;
      if (!isTable(inside) || this.made.get(inside) === "closed") this.fail();
      table = inside;
    }
    const last = path.at(-1)!, there = Object.hasOwn(table, last) ? table[last]! : undefined;
    if (list) {
      if (there === undefined) this.made.set(table[last] = [], "list");
      else if (!Array.isArray(there) || this.made.get(there) !== "list") this.fail();
      const made = emptyTable();
      this.made.set(made, "header");
      (table[last] as Plain[]).push(made);
      return { table: made, path, list };
    }
    if (there === undefined) table[last] = emptyTable();
    else if (!isTable(there) || this.made.get(there) !== "parent") this.fail();
    this.made.set(table[last] as Table, "header");
    return { table: table[last] as Table, path, list };
  }
}

function read(text: string): Parsed {
  const reader = new Reader(text), root = emptyTable(), blocks: Block[] = [];
  let table = root;
  for (reader.skip(); reader.at < text.length; reader.skip()) {
    const from = text.lastIndexOf("\n", reader.at - 1) + 1;
    if (reader.letter === "[") {
      const { path, list, table: next } = reader.header(root);
      table = next;
      blocks.push({ path, list, from, to: 0 });
    } else reader.pair(table);
    reader.closeLine();
    if (blocks.length) blocks.at(-1)!.to = reader.at;
  }
  return { root, blocks, made: reader.made };
}

export const readToml = (text: string): Table => read(text).root;

/** What JSON escapes, TOML reads the same way. Only this one it wants escaped too. */
const quoted = (text: string) => JSON.stringify(text).replace(/\x7f/g, "\\u007f");
function written(value: Plain): string {
  if (Array.isArray(value)) return `[${value.map(written).join(", ")}]`;
  if (isTable(value)) return `{ ${Object.entries(value).map(([key, inner]) => `${keyOf(key)} = ${written(inner)}`).join(", ")} }`;
  return typeof value === "string" ? quoted(value) : String(value);
}
const keyOf = (key: string) => (/^[\w-]+$/.test(key) ? key : quoted(key));

/** Puts `[table.name]` at the end. The caller knows that the name is free. */
export function addToToml(text: string, [table]: readonly string[], name: string, value: Table): Edited {
  const { root, made } = read(text), line = newlineOf(text), there = Object.hasOwn(root, table!) ? root[table!] : undefined;
  // Written in one line or with dots, a table is closed for what comes later in the file.
  if (there !== undefined && !(isTable(there) && ["header", "parent"].includes(made.get(there)!))) throw new Unreadable(1);
  const piece = [`[${keyOf(table!)}.${keyOf(name)}]`, ...Object.entries(value).map(([key, inner]) => `${keyOf(key)} = ${written(inner)}`)].join(line) + line;
  const gap = !text ? "" : (text.endsWith("\n") ? "" : line) + line;
  return { text: text + gap + piece, line: lineAt(text + gap, text.length + gap.length), piece };
}

/** Takes `[table.name]` out, with the tables below it. */
export function takeFromToml(text: string, [table]: readonly string[], name: string): Edited {
  const { blocks } = read(text), line = newlineOf(text);
  const mine = blocks.filter(({ path }) => path[0] === table && path[1] === name);
  if (!mine.length) throw new Unreadable(1);
  const pieces: string[] = [], at = lineAt(text, mine[0]!.from);
  for (const { from, to } of mine.reverse()) {
    pieces.unshift(text.slice(from, to));
    // One of the two empty lines around it.
    const gap = text.slice(0, from).endsWith(line + line) && (to === text.length || text.startsWith(line, to)) ? line.length : 0;
    text = text.slice(0, from - gap) + text.slice(to);
  }
  return { text, line: at, piece: pieces.join("") };
}
