import { isElement, parseHtml, type HtmlNode } from "../transfer/html.js";

/**
 * What a mail says, as text, for every mail service in the same way (#731): which of its parts is read, what of it is a quote of an earlier
 * mail, and which mail of a thread gets how much room. All of it is written by somebody else, so nothing here runs or loads anything, and
 * each step takes time in line with the length of the mail, whatever is in it.
 */

/** Stands where a quote was. */
export const QUOTE_LEFT_OUT = "[quoted text left out]";

const BLOCKS = new Set(["p", "div", "tr", "li", "ul", "ol", "table", "section", "article", "header", "footer", "pre", "hr", "h1", "h2", "h3", "h4", "h5", "h6"]);
const NOT_SHOWN = new Set(["head", "title", "style", "script", "template"]);
/** Quotes in quotes that are deeper than this have no sign of their own, so no mail can become much longer than it is. */
const DEEPEST_QUOTE = 10;

/** Plain ends of lines, no spaces before them, and at most one empty line. Line by line, because a pattern can take very long for a million spaces. */
export const tidyText = (text: string) => text.replace(/\r\n?/g, "\n").split("\n").map((line) => line.trimEnd()).join("\n").replace(/\n{3,}/g, "\n\n").trim();

/** HTML of a mail as text. Nothing in it is run or loaded. A block element ends a line, and each line of a quote begins with ">", as in a plain mail. */
export function htmlToText(html: string): string {
  const lines: { depth: number; text: string }[] = [];
  let line = "";
  const end = (depth: number) => { lines.push({ depth, text: line.replace(/[ \t\u00a0]+/g, " ").trim() }); line = ""; };
  const walk = (node: HtmlNode, depth: number, pre: boolean): void => {
    if (!isElement(node)) {
      if (!pre) { line += node.replace(/\s+/g, " "); return; }
      node.split(/\r\n?|\n/).forEach((part, index) => { if (index) end(depth); line += part; });
      return;
    }
    const { tag, children } = node, quote = tag === "blockquote", inside = quote && depth < DEEPEST_QUOTE ? depth + 1 : depth;
    if (NOT_SHOWN.has(tag)) return;
    if (tag === "br") return end(depth);
    const block = quote || BLOCKS.has(tag);
    if (block) end(depth);
    // There is an empty line around a quote.
    if (quote) end(depth);
    for (const child of children) walk(child, inside, pre || tag === "pre");
    if (block) end(inside);
    if (quote) end(depth);
    if (tag === "td" || tag === "th") line += " ";
  };
  for (const node of parseHtml(html).children) walk(node, 0, false);
  end(0);
  const out: string[] = [];
  let before: number | undefined, empty = false;
  for (const { depth, text } of lines) {
    if (!text) { empty = true; continue; }
    // An empty line between a quote and what is around it belongs to what is around it.
    if (empty && before !== undefined) out.push("> ".repeat(Math.min(before, depth)).trimEnd());
    out.push("> ".repeat(depth) + text);
    [before, empty] = [depth, false];
  }
  return out.join("\n");
}

/** Only the letters and digits, so that another width of the lines, other signs for a quote and other quotation marks make no difference. */
const letters = (text: string) => text.normalize("NFC").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
const isQuoted = (line: string) => /^ ?>/.test(line);

/** A plain part that only says that the mail is in the other one. */
const PLACEHOLDER = 300;
const saysHtml = (text: string) => text.length <= PLACEHOLDER && /html/i.test(text)
  && /view|display|show|support|enable|client|program|reader|browser|표시|지원|보기|볼 수|보시|表示|対応|ご覧|anzeig|darstell|unterstütz|affich|prend|visualiz|mostrar/i.test(text);
/** So much less than in the HTML is not the same mail. */
const PART_OF = 3, AT_LEAST_MORE = 200;

/** The text of a mail that can have both parts. The plain one is what its sender meant for reading as text, unless there is nothing or next to nothing in it. */
export function mailText({ plain, html }: { plain?: string; html?: string }): string {
  const text = tidyText(plain ?? "");
  if (html === undefined) return text;
  const other = htmlToText(html);
  // Some letters have no width, and some parts are made of only those.
  if (!text.replace(/[\s\p{Cf}]+/gu, "")) return other;
  if (!other) return text;
  // Some programs put the quote only into one of the two.
  const own = (of: string) => letters(of.split("\n").filter((line) => !isQuoted(line)).join("\n")), here = own(text), there = own(other);
  if (saysHtml(text) && there && !there.includes(here)) return other;
  return here.length * PART_OF < there.length && there.length - here.length > AT_LEAST_MORE ? other : text;
}

/** What programs write above a quote, by how it begins and what it has to have besides a digit and the colon at its end. */
const ABOVE: readonly [RegExp, RegExp][] = [
  [/^On\b/i, /\bwrote ?[:：]$/i], [/^Am\b/i, /\bschrieb\b/i], [/^Le\b/i, /\ba écrit ?[:：]$/i], [/^El\b/i, /\bescribió ?[:：]$/i], [/^Il\b/i, /\bha scritto ?[:：]$/i], [/^Em\b/i, /\bescreveu ?[:：]$/i], [/^Op\b/i, /\bschreef\b/i],
  // 2026년 12월 30일 (수) 오후 3:00, Ann <ann@example.com>님이 작성:
  [/^\d{4} ?[년年./-]/, /(?:작성|썼습니다|쓴 글|보낸 메일|보낸 메시지|のメール|書きました|<[^<>\s]{1,100}@[^<>\s]{1,100}>) ?[:：]$/],
  [/^[^.!?]{0,100}<[^<>\s]{1,100}@[^<>\s]{1,100}>/, /(?:wrote|schrieb|a écrit|escribió|작성|書きました) ?[:：]$/i],
];
const LONGEST_ABOVE = 400;
const FROM = /^[*_ ]{0,3}(?:From|보낸 ?사람|보낸이|差出人|Von|De|Da|Van)[*_ ]{0,3}[:：]/i;
const FIELD = /^[*_ ]{0,3}(?:From|Sent|Date|To|Cc|Subject|Reply-To|Importance|보낸 ?사람|보낸이|보낸 ?날짜|날짜|받는 ?사람|받는이|참조|제목|差出人|送信日時|日付|日時|宛先|件名|Von|Gesendet|Datum|An|Betreff|De|Envoyé|À|Objet|Enviado|Fecha|Para|Asunto|Da|Van)[*_ ]{0,3}[:：]/i;
const ORIGINAL = /^-{2,} ?(?:Original Message|Original Appointment|원본 ?메시지|원본 ?메일|元のメッセージ|Original-?Nachricht|Ursprüngliche Nachricht|Message d'origine|Message original|Mensaje original) ?-{2,}$/i;
const FORWARDED = /^(?:-{2,} ?)?(?:Forwarded message|Begin forwarded message|전달된 ?메[시세]지|전달된 ?메일|転送された?メッセージ|転送メール|Weitergeleitete Nachricht|Anfang der weitergeleiteten|Message transféré|Mensaje reenviado)/i;
/** How often the rest of one mail is looked at as a quote, and how much of a quote has to be known. */
const TRIES = 20, KNOWN_MARKED = 0.75, KNOWN_REST = 0.5;

/** Where a line above a quote ends that begins at `at`. Programs break it like any other line. */
function endOfAbove(lines: readonly string[], at: number): number | undefined {
  let text = "";
  for (let end = at; end < Math.min(lines.length, at + 3); end++) {
    const line = lines[end]!;
    if (!line.trim() || (end > at && isQuoted(line)) || text.length + line.length > LONGEST_ABOVE) return undefined;
    text = `${text} ${line.trim()}`.trimStart();
    if (/[:：]$/.test(text) && /\d/.test(text) && ABOVE.some(([begins, has]) => begins.test(text) && has.test(text))) return end + 1;
  }
  return undefined;
}

/** Where the head of a mail ends that Outlook and others copy above it, without a sign at each line of the mail. A forwarded one is no quote. */
function endOfHead(lines: readonly string[], at: number): number | undefined {
  let from = at;
  if (ORIGINAL.test(lines[at]!) || /^[_-]{5,}$/.test(lines[at]!)) { do from++; while (from < lines.length && from < at + 3 && !lines[from]!.trim()); }
  if (FROM.test(lines[from] ?? "")) {
    let end = from, fields = 0;
    for (let index = from; index < Math.min(lines.length, from + 20); index++) {
      if (FIELD.test(lines[index]!)) { fields++; end = index + 1; } else if (lines[index]!.trim()) break;
    }
    if (fields >= 3) {
      let before = at - 1;
      while (before >= 0 && before > at - 4 && !lines[before]!.trim()) before--;
      return before >= 0 && FORWARDED.test(lines[before]!) ? undefined : end;
    }
  }
  return ORIGINAL.test(lines[at]!) ? at + 1 : undefined;
}

/**
 * Leaves the quotes out that `knows` finds in an earlier mail. A quote of a mail that is not there is the only copy of it, and stays. Without
 * `knows`, only lines with a ">" go. `gone` gets what was left out and is known from nowhere, such as the line above a quote.
 */
function leaveQuotesOut(text: string, knows?: (line: string) => boolean | undefined, gone?: (line: string) => void): string {
  const lines = text.split("\n"), out: string[] = [];
  const mark = () => { while (out.length && !out.at(-1)!.trim()) out.pop(); if (out.at(-1) !== QUOTE_LEFT_OUT) out.push(...(out.length ? [""] : []), QUOTE_LEFT_OUT); out.push(""); };
  /** How much of these lines is known, by letters. */
  const share = (from: number, to: number) => {
    let all = 0, known = 0;
    for (let index = from; index < to; index++) {
      const found = knows!(lines[index]!), { length } = lines[index]!;
      if (found === undefined) continue;
      all += length;
      if (found) known += length;
    }
    return all ? known / all : 0;
  };
  let tries = 0, above: { at: number; lines: string[] } | undefined;
  for (let at = 0; at < lines.length;) {
    if (isQuoted(lines[at]!)) {
      let end = at + 1;
      for (let index = end; index < lines.length; index++) if (isQuoted(lines[index]!)) end = index + 1; else if (lines[index]!.trim()) break;
      if (!knows || share(at, end) >= KNOWN_MARKED) {
        if (above) { out.length = above.at; above.lines.forEach((line) => gone?.(line)); }
        for (let index = at; index < end; index++) if (knows?.(lines[index]!) === false) gone?.(lines[index]!);
        mark();
      } else for (let index = at; index < end; index++) out.push(lines[index]!);
      above = undefined;
      at = end;
      continue;
    }
    const over = endOfAbove(lines, at), head = over ?? (knows && endOfHead(lines, at));
    let next = head ?? at;
    while (head !== undefined && next < lines.length && !lines[next]!.trim()) next++;
    if (head !== undefined && !(over !== undefined && isQuoted(lines[next] ?? "")) && knows && tries++ < TRIES && share(next, lines.length) >= KNOWN_REST) {
      // From here on nothing says which line is whose. So each one that is known goes, and each other one is the person's own.
      for (let index = at; index < head; index++) gone?.(lines[index]!);
      mark();
      let waiting: string[] = [];
      for (let index = next; index < lines.length;) {
        const inner = endOfAbove(lines, index) ?? endOfHead(lines, index), known = inner === undefined ? knows(lines[index]!) : undefined;
        if (inner !== undefined) { waiting.push(...lines.slice(index, inner)); index = inner; continue; }
        if (known === undefined) waiting.push(lines[index]!);
        else {
          if (known) { waiting.forEach((line) => gone?.(line)); mark(); } else out.push(...waiting, lines[index]!);
          waiting = [];
        }
        index++;
      }
      if (out.at(-1) !== "" || out.at(-2) !== QUOTE_LEFT_OUT) out.push(...waiting);
      break;
    }
    if (over !== undefined) above = { at: out.length, lines: lines.slice(at, over) }; else if (lines[at]!.trim()) above = undefined;
    const end = over ?? at + 1;
    out.push(...lines.slice(at, end));
    at = end;
  }
  return tidyText(out.join("\n"));
}

/** Without the lines that are marked as a quote. For one mail alone, where nobody can look whether what it quotes is somewhere else. */
export const withoutMarkedQuotes = (text: string): string => leaveQuotesOut(text);

/** A line that is shorter has to be a whole line of an earlier mail, because "yes" is in "yesterday". */
const SHORT = 12;
/** Letters that are searched through for one thread. */
const SEARCHED = 1_000_000_000;

/** Reads the mails of a thread from its first one on, and leaves out of each what it repeats of the ones before. */
export class ThreadText {
  private said = "";
  private readonly lines = new Set<string>();
  private room = SEARCHED;
  /** What came out for the lines of this mail, because each is asked about more than once. */
  private readonly asked = new Map<string, boolean>();

  /** The mail in its own words. Call it once for each mail, in the order of time. */
  next(text: string): string {
    const gone: string[] = [], own = leaveQuotesOut(text, (line) => this.knows(line), (line) => gone.push(line));
    for (const part of [own, gone.join("\n")]) {
      this.said += `\n${letters(part)}`;
      for (const line of part.split("\n")) this.lines.add(letters(line));
    }
    this.asked.clear();
    return own;
  }

  /** Undefined for a line that says nothing. */
  private knows(line: string): boolean | undefined {
    const words = letters(line);
    if (!words) return undefined;
    if (this.lines.has(words)) return true;
    let found = words.length < SHORT ? false : this.asked.get(words);
    if (found === undefined) {
      found = (this.room -= this.said.length) >= 0 && this.said.includes(words);
      this.asked.set(words, found);
    }
    return found;
  }
}

/** Gives out the room of a thread from its newest mail back, because that is the one that is asked about. `each`: how much one can get, with 0 for the newest. */
export function roomFromNewest(lengths: readonly number[], most: number, each: (fromNewest: number) => number): number[] {
  let left = most;
  const rooms: number[] = [];
  lengths.toReversed().forEach((length, index) => { const room = Math.min(length, each(index), left); left -= room; rooms.push(room); });
  return rooms.reverse();
}

/** The beginning of a text, and never half of a letter. */
export const beginning = (text: string, most: number) => text.slice(0, most > 0 && most < text.length && /[\ud800-\udbff]/.test(text[most - 1]!) ? most - 1 : most);
