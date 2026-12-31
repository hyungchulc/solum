/**
 * Private mode (#292), first slice: a pure, local redaction pass for text that is about to leave the machine.
 *
 * It finds what can be recognized by shape - e-mail addresses, phone numbers, Luhn-checked card numbers,
 * shape-checked Korean resident registration numbers, secrets that `scrubSecrets` already knows, and names
 * the caller supplies from the user's own memory - and replaces each distinct value with a stable numbered
 * placeholder (`[EMAIL_1]`, `[PERSON_1]`, ...). Names that nobody has supplied, street addresses and dates of birth are found by the
 * rules of `personalText.ts`, where the words around them are a sure sign. The caller keeps the returned replacements locally and can put
 * the real values back into the answer with `restoreOutbound`.
 *
 * It does no I/O, no network call and no model call, and it never logs. It is not an NER model: a name without any sign
 * around it, health and financial details have no recognizable shape and are out of scope here.
 */

import { secretSpans } from "../security/scrubSecrets.js";
import { namesFrom, personalSpans } from "./personalText.js";

export type OutboundKind = "secret" | "email" | "card" | "id" | "phone" | "birth" | "place" | "person";

export interface OutboundReplacement {
  /** Stable placeholder that replaced the value, e.g. `[EMAIL_1]`. */
  placeholder: string;
  kind: OutboundKind;
  /** The original text. Kept only locally so `restoreOutbound` can put it back in an answer. */
  value: string;
}

export interface OutboundRedactionOptions {
  /** Names the caller knows from the user's own memory (contacts, family, coworkers, the user). */
  names?: readonly string[];
  /** Values that are taken out wherever they stand, each as what it is, also where nothing else would recognize it. */
  values?: readonly Pick<OutboundReplacement, "kind" | "value">[];
  /** Only `names` and `values` are looked for, and nothing is recognized. */
  onlyValues?: boolean;
  /** What earlier parts of the same request had. The same value keeps its placeholder, and the result has these first. */
  known?: readonly OutboundReplacement[];
  /** Placeholders that stood in earlier parts as plain text. They are never handed out. */
  avoid?: readonly string[];
}

export interface OutboundRedactionResult {
  text: string;
  /** Distinct values in order of first appearance. Empty when nothing was found. */
  replacements: OutboundReplacement[];
}

interface Span {
  start: number;
  end: number;
  kind: OutboundKind;
}

/** A secret that another detector also sees is one secret; when two detectors disagree, the higher one wins. */
const PRIORITY: Record<OutboundKind, number> = { secret: 0, email: 1, id: 2, card: 3, phone: 4, birth: 5, place: 6, person: 7 };

const LABEL: Record<OutboundKind, string> = { secret: "SECRET", email: "EMAIL", card: "CARD", id: "ID", phone: "PHONE", birth: "BIRTH", place: "PLACE", person: "PERSON" };

/**
 * Horizontal whitespace that copied text carries besides the ASCII space: tab, no-break space (U+00A0), ogham space,
 * en/em/thin spaces (U+2000–U+200A), narrow no-break space (U+202F), medium mathematical space and ideographic space.
 */
const H = " \\t\\u00A0\\u1680\\u2000-\\u200A\\u202F\\u205F\\u3000";

/** RFC 5322 atext characters that may stand in the local part of an address (a dash is added last in each class). */
const ATEXT = "A-Za-z0-9!#$%&'*+/=?^_`{|}~";

const EMAIL = new RegExp(`(?<![${ATEXT}.-])[${ATEXT}-](?:[${ATEXT}.-]{0,62}[${ATEXT}-])?@(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?\\.)+[A-Za-z]{2,24}(?![A-Za-z0-9-])`, "g");

/** Characters that may stand inside an international phone number after the '+'. */
const PHONE_CHAR = new RegExp(`^[0-9${H}().-]$`);
/** 010-1234-5678, 02-123-4567, 031 123 4567, 0507-1234-5678: a leading zero and separators between the groups. */
const KOREAN_PHONE = new RegExp(`(?<!\\d)0[1-9]\\d{0,2}[${H}.-]\\d{3,4}[${H}.-]\\d{4}(?!\\d)`, "g");
/** 01012345678: a Korean mobile number written without separators. */
const KOREAN_MOBILE_PLAIN = /(?<!\d)01[016789]\d{7,8}(?!\d)/g;
/** (415) 555-0132, 415-555-0132, 415 555 0132. */
const NORTH_AMERICAN_PHONE = new RegExp(`(?<!\\d)(?:\\(\\d{3}\\)[${H}.-]?|\\d{3}[${H}.-])\\d{3}[${H}.-]\\d{4}(?!\\d)`, "g");

/** Card lengths in the order they are believed before another valid length: most cards are 16 digits. */
const CARD_LENGTHS = [16, 15, 13, 14, 19];

/** A separator that may stand between the digit groups of a number. */
const GAP_CHAR = new RegExp(`^[${H}-]$`);

/** Korean resident registration number: YYMMDD, a dash or a space, then the sex/century digit and six more. */
const KOREAN_ID = new RegExp(`(?<!\\d)\\d{6}[${H}-]?[1-8]\\d{6}(?!\\d)`, "g");

/** Wording right before a number that says it is a resident (or alien) registration number. */
const ID_LABEL = /(?:주민\s*(?:등록\s*)?번호|외국인\s*등록\s*번호?|resident\s*(?:registration\s*)?(?:number|no\.?|id)\b|alien\s*registration|\bRRN\b)/iu;

/** Placeholders this module hands out; used only to restore a known replacement. */
const PLACEHOLDER = /\[(?:SECRET|EMAIL|CARD|ID|PHONE|BIRTH|PLACE|PERSON)_\d+\]/g;

/** What looks like a placeholder in a text already. */
export const placeholdersIn = (text: string): string[] => text.match(PLACEHOLDER) ?? [];

function luhn(digits: string): boolean {
  let sum = 0;
  for (let i = 0; i < digits.length; i++) {
    let value = digits.charCodeAt(digits.length - 1 - i) - 48;
    if (i % 2 === 1) {
      value *= 2;
      if (value > 9) value -= 9;
    }
    sum += value;
  }
  return sum % 10 === 0;
}

/**
 * Cards as 13–19 digit windows, found in one pass over each digit run (digits with single horizontal separators or
 * dashes between them). Window ends must fall on group boundaries - a cut inside a group is not a card - and the
 * digits must pass Luhn with more than one distinct digit. Windows are taken by preference (not crossing a phone or
 * resident number first, then a usual card length with 16 first, then longer, then earlier) without overlap, so two
 * cards side by side, or a card followed by an expiry or a reference number, are all covered.
 *
 * Work is bounded: each window costs at most 19 digit checks against a per-run byte map and one logarithmic lookup
 * against the sorted blocked spans, and selecting maximal windows is a linear prefix sweep over the digit run, so the
 * scan is O(digits × log(blocked spans)) rather than quadratic.
 */
function cardSpans(text: string, blocked: readonly Span[] = []): Span[] {
  const isDigit = (ch: string | undefined) => ch !== undefined && ch >= "0" && ch <= "9";
  // Blocked spans (phones and resident numbers) sorted by start, with the largest end so far for each prefix: a
  // window asks in O(log n) whether any blocked span reaches outside it while overlapping it.
  const sortedBlocked = [...blocked].sort((a, b) => a.start - b.start);
  const blockedStarts = sortedBlocked.map((span) => span.start);
  const blockedMaxEnd: number[] = [];
  for (let k = 0; k < sortedBlocked.length; k++) blockedMaxEnd.push(Math.max(blockedMaxEnd[k - 1] ?? -1, sortedBlocked[k]!.end));
  const crossesBlocked = (from: number, to: number): boolean => {
    let low = 0, high = blockedStarts.length;
    while (low < high) {
      const mid = (low + high) >> 1;
      if (blockedStarts[mid]! < to) low = mid + 1;
      else high = mid;
    }
    for (let k = low - 1; k >= 0 && blockedMaxEnd[k]! > from; k--) {
      const other = sortedBlocked[k]!;
      // A phone-shaped or resident-number-shaped span wholly inside the card window (and starting after its first
      // digit) is part of the card (an internal zero-leading group); one that starts at or reaches outside the window
      // makes the window a neighbour's, not a card.
      if (other.start < to && other.end > from && !(other.start > from && other.end <= to)) return true;
    }
    return false;
  };

  const found: Span[] = [];
  let i = 0;
  while (i < text.length) {
    if (!isDigit(text[i]) || isDigit(text[i - 1])) {
      i++;
      continue;
    }
    const positions: number[] = [];
    let j = i;
    while (j < text.length) {
      if (isDigit(text[j])) {
        positions.push(j);
        j++;
      } else if (GAP_CHAR.test(text[j]!) && isDigit(text[j + 1])) {
        j++;
      } else {
        break;
      }
    }
    i = j;
    const digits = positions.map((position) => text[position]!).join("");
    const n = positions.length;
    const windows: { start: number; length: number; from: number; to: number; rank: number[] }[] = [];
    // Bit mask per start digit: bit `length` (13..19) is set when a Luhn-valid window of that length starts there, so
    // the expiry check asks in O(1) whether a shorter valid window begins at the same digit.
    const lengthsAtStart = new Uint32Array(n);
    for (let start = 0; start < n; start++) {
      if (isDigit(text[positions[start]! - 1])) continue; // begins inside a group
      for (let length = 13; length <= 19 && start + length <= n; length++) {
        const last = start + length - 1;
        if (isDigit(text[positions[last]! + 1])) continue; // ends inside a group
        const window = digits.slice(start, start + length);
        // All zeros (or one repeated digit) passes Luhn but is not a card.
        if (new Set(window).size < 2 || !luhn(window)) continue;
        const from = positions[start]!, to = positions[last]! + 1;
        // A window that crosses a phone or resident number is only a fallback: one that does not is taken first, and if
        // there is none the crossing window is still covered together with that number (union), never left half redacted.
        const crosses = crossesBlocked(from, to) ? 1 : 0;
        const preferred = CARD_LENGTHS.indexOf(length);
        lengthsAtStart[start] = lengthsAtStart[start]! | (1 << length);
        windows.push({ start, length, from, to, rank: [crosses, preferred < 0 ? CARD_LENGTHS.length : preferred, -length, start] });
      }
    }
    // A window that ends with a two-digit expiry month right before "/YY" is dropped when a shorter valid window
    // starting at the same digit exists, so the expiry stays. Expiry candidates are removed before dominance is judged,
    // so such a window can never suppress the valid window it contains.
    const candidates = windows.filter((window) => {
      if (window.length <= 13 || text[window.to] !== "/" || !/^\d{2}/.test(text.slice(window.to + 1, window.to + 3))) return true;
      return (lengthsAtStart[window.start]! & ((1 << window.length) - 1)) === 0;
    });
    // A window that is only part of a bigger candidate (a suffix that happens to pass Luhn too, e.g. 15 of a 19-digit
    // PAN) is not taken while the whole one stands. Dominance is a bounded sweep over the digit run: the longest
    // candidate at the same start, and the largest end among candidates that start earlier.
    const longestAtStart = new Uint8Array(n);
    const maxEndAtStart = new Int32Array(n).fill(-1);
    for (const window of candidates) {
      if (window.length > longestAtStart[window.start]!) longestAtStart[window.start] = window.length;
      const end = window.start + window.length;
      if (end > maxEndAtStart[window.start]!) maxEndAtStart[window.start] = end;
    }
    const prefixMaxEnd = new Int32Array(n);
    let runningEnd = -1;
    for (let start = 0; start < n; start++) {
      if (maxEndAtStart[start]! > runningEnd) runningEnd = maxEndAtStart[start]!;
      prefixMaxEnd[start] = runningEnd;
    }
    const maximal = candidates.filter((window) => {
      if (longestAtStart[window.start]! > window.length) return false;
      return !(window.start > 0 && prefixMaxEnd[window.start - 1]! >= window.start + window.length);
    });
    maximal.sort((a, b) => a.rank[0]! - b.rank[0]! || a.rank[1]! - b.rank[1]! || a.rank[2]! - b.rank[2]! || a.rank[3]! - b.rank[3]!);
    const used = new Uint8Array(n);
    const accepted: { from: number; to: number }[] = [];
    for (const window of maximal) {
      let free = true;
      for (let k = window.start; k < window.start + window.length; k++) {
        if (used[k]) {
          free = false;
          break;
        }
      }
      if (!free) continue;
      used.fill(1, window.start, window.start + window.length);
      accepted.push({ from: window.from, to: window.to });
    }
    accepted.sort((a, b) => a.from - b.from);
    for (const window of accepted) found.push({ start: window.from, end: window.to, kind: "card" });
  }
  return found;
}

function residentIdChecksum(digits: string): boolean {
  let sum = 0;
  for (let i = 0; i < 12; i++) sum += (digits.charCodeAt(i) - 48) * [2, 3, 4, 5, 6, 7, 8, 9, 2, 3, 4, 5][i]!;
  return (11 - (sum % 11)) % 10 === digits.charCodeAt(12) - 48;
}

/**
 * The date must exist for the century the sex digit names (1,2,5,6 → 1900s; 3,4,7,8 → 2000s). Since October 2020 the
 * last six digits are randomized, so the legacy checksum is not required when the number is labelled as a resident
 * registration number; without a label a checksum-valid legacy number is needed so ordinary 13-digit numbers stay.
 */
function residentIdSpan(text: string, match: RegExpExecArray): Span | undefined {
  const value = match[0];
  const digits = value.replace(/[^0-9]/g, "");
  const year = Number(digits.slice(0, 2)), month = Number(digits.slice(2, 4)), day = Number(digits.slice(4, 6));
  const sex = digits.charCodeAt(6) - 48;
  if (sex < 1 || sex > 8 || month < 1 || month > 12) return undefined;
  const fullYear = (sex === 1 || sex === 2 || sex === 5 || sex === 6 ? 1900 : 2000) + year;
  const leap = fullYear % 4 === 0 && (fullYear % 100 !== 0 || fullYear % 400 === 0);
  if (day < 1 || day > [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month - 1]!) return undefined;
  const start = match.index ?? 0;
  const labeled = ID_LABEL.test(text.slice(Math.max(0, start - 32), start));
  if (!labeled && !residentIdChecksum(digits)) return undefined;
  return { start, end: start + value.length, kind: "id" };
}

function looksLikeInternationalPhone(value: string): boolean {
  const digits = value.replace(/\D/g, "");
  if (digits.length < 8 || digits.length > 15) return false;
  // Without a single separator, a short "+" run is far more likely to be arithmetic or an ID.
  return digits.length >= 10 || /[ ().-]/.test(value.slice(1));
}

/**
 * International numbers start with '+' and a country code. The run after '+' is read as a growing number and the
 * longest prefix that ends on a digit-group boundary with 8–15 digits is taken, so a card written right after the
 * number does not swallow the phone and a too-long greedy match does not lose the phone.
 */
function internationalPhoneSpans(text: string): Span[] {
  const isDigit = (ch: string | undefined) => ch !== undefined && ch >= "0" && ch <= "9";
  const spans: Span[] = [];
  for (let i = 0; i < text.length; i++) {
    if (text[i] !== "+" || /[\w+]/.test(text[i - 1] ?? "")) continue;
    let digits = 0, bestEnd = -1;
    for (let j = i + 1; j < text.length && j - i <= 40 && PHONE_CHAR.test(text[j]!); j++) {
      if (!isDigit(text[j])) continue;
      digits++;
      if (digits > 15) break;
      if (isDigit(text[j + 1])) continue; // test only at the end of a digit group
      if (digits >= 8 && looksLikeInternationalPhone(text.slice(i, j + 1))) bestEnd = j + 1;
    }
    if (bestEnd > 0 && isDigit(text[bestEnd])) bestEnd = -1; // part of a longer digit run, not a number
    if (bestEnd > 0) spans.push({ start: i, end: bestEnd, kind: "phone" });
  }
  return spans;
}

/**
 * How a name can be written: as it is, with accented letters and Hangul taken apart (NFD), as the Mac has it in names of files, and in the
 * ASCII of JSON that many tool servers answer with. In all of them "_", "-", "." or a line break can stand for the space.
 */
function patternOf(name: string): string {
  const whole = name.normalize("NFC"), quoted = (form: string) => form.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/ /g, "[\\s_.-]+");
  // JSON in JSON has more than one backslash. Each run of them is looked at once.
  const ascii = quoted(whole).replace(/[^\0-\x7f]/g, (unit) => `(?<!\\\\)\\\\+u${unit.charCodeAt(0).toString(16).padStart(4, "0")}`);
  return `(?:${[...new Set([quoted(whole), quoted(name.normalize("NFD")), ascii])].join("|")})`;
}

/** A name out of the escapes of JSON, as a person reads it. Letters that are taken apart stay so, because it can be the name of a file. */
export const readableName = (value: string): string => value.replace(/\\+(?:u([0-9a-f]{4})|[nrt])/gi, (_, code?: string) => (code ? String.fromCharCode(parseInt(code, 16)) : " "));

const HANGUL = /[\u1100-\u11ff\u3130-\u318f\uac00-\ud7af]/, HAN = "[\\u4e00-\\u9fff々]", JAPANESE_NAME = /^[\u3040-\u30ff\u4e00-\u9fff々・\s]+$/;
/** What a name of two letters is called by, so that it is no part of a longer word. */
const CALLED = "(?=さん|様|さま|くん|君|ちゃん|先生|[ぁ-ん、。\\s]|$|[^\\p{L}\\p{N}])";

/**
 * Where a name ends and begins depends on its letters: a Korean one is often followed by a particle (김민수님, 김민수에게), Japanese has no
 * spaces at all, and a Latin one needs the end of a word.
 */
function namePattern(name: string, anyCase: boolean): RegExp {
  const written = patternOf(name);
  if (JAPANESE_NAME.test(name)) {
    const long = [...name.replace(/\s/g, "")].length > 2;
    return new RegExp(long ? written : `(?<!${HAN}|[ァ-ヶー])${written}${CALLED}`, "gu");
  }
  return new RegExp(`(?<![\\p{L}\\p{N}])${written}(?!${HANGUL.test(name) ? "[0-9A-Za-z]" : "[\\p{L}\\p{N}]"})`, anyCase ? "giu" : "gu");
}

/** Most names of a long list are nowhere in the text, and that is seen much faster than with a pattern. */
function maybeIn(text: string): (name: string) => boolean {
  if (/\\u[0-9a-f]{4}/i.test(text)) return () => true;
  const plain = text.normalize("NFC").toLowerCase();
  return (name) => plain.includes(name.normalize("NFC").toLowerCase().split(" ")[0]!);
}

function nameSpans(text: string, names: readonly string[] | undefined, anyCase = true, likely = maybeIn(text)): Span[] {
  if (!names?.length) return [];
  const seen = new Set<string>(), spans: Span[] = [];
  for (const given of names) {
    const name = given.trim().replace(/[ \t]+/g, " "), key = name.toLowerCase();
    if (name.length < 2 || seen.has(key) || !likely(name)) continue;
    seen.add(key);
    for (const match of text.matchAll(namePattern(name, anyCase))) spans.push({ start: match.index, end: match.index + match[0].length, kind: "person" });
  }
  return spans;
}

/** What is known already, wherever it stands. A name that the rules have found is looked for as it is written, because "Black" is a name and "black" is not. */
function valueSpans(text: string, values: OutboundRedactionOptions["values"], likely: (name: string) => boolean): Span[] {
  if (!values?.length) return [];
  const spans = nameSpans(text, values.filter(({ kind }) => kind === "person").map(({ value }) => value), false, likely);
  for (const { kind, value } of values) {
    if (kind === "person" || !value) continue;
    // Never in the middle of a longer number or word.
    const before = /^[\p{L}\p{N}]/u.test(value), after = /[\p{L}\p{N}]$/u.test(value) && !/[\uac00-\ud7af\u3040-\u30ff\u4e00-\u9fff]$/.test(value);
    for (let at = text.indexOf(value); at >= 0; at = text.indexOf(value, at + value.length)) {
      const end = at + value.length;
      if (before && /[A-Za-z0-9]/.test(text[at - 1] ?? "") || after && /[A-Za-z0-9]/.test(text[end] ?? "")) continue;
      spans.push({ start: at, end, kind });
    }
  }
  return spans;
}

/**
 * Most of a request is JSON, where a line break is a backslash and an n, and more than one backslash in JSON within JSON. Read as a letter,
 * that n hides the start of a name, a key or a number, and becomes a part of an address. So for the search white space of the same length
 * takes its place.
 */
const withoutEscapes = (text: string) => text.replace(/(?<!\\)\\+(?:[nrtbf]|u00[01][0-9a-f])/g, (escape) => (escape.endsWith("n") ? "\n" : " ").padStart(escape.length));

function spansOf(given: string, options: OutboundRedactionOptions | undefined): Span[] {
  const text = withoutEscapes(given), likely = maybeIn(given);
  const found: Span[] = [];
  found.push(...nameSpans(text, options?.names, true, likely), ...valueSpans(text, options?.values, likely));
  if (text !== given) found.push(...nameSpans(given, options?.names, true, likely));
  if (!options?.onlyValues) recognized(text, given, likely, found);
  // Text that happens to look like a placeholder which stands for something else by now gets one of its own, so it comes back as it was.
  if (options?.known?.length) {
    const taken = new Map(options.known.map(({ placeholder, kind }) => [placeholder, kind]));
    for (const match of text.matchAll(PLACEHOLDER)) if (taken.has(match[0])) found.push({ start: match.index, end: match.index + match[0].length, kind: taken.get(match[0])! });
  }
  return found;
}

/** Everything that has a shape or a sure sign of its own. */
function recognized(text: string, given: string, likely: (name: string) => boolean, found: Span[]): void {
  for (const span of secretSpans(text)) found.push({ ...span, kind: "secret" });
  for (const match of text.matchAll(EMAIL)) found.push({ start: match.index, end: match.index + match[0].length, kind: "email" });
  const phones: Span[] = [];
  phones.push(...internationalPhoneSpans(text));
  for (const match of text.matchAll(KOREAN_PHONE)) phones.push({ start: match.index, end: match.index + match[0].length, kind: "phone" });
  for (const match of text.matchAll(KOREAN_MOBILE_PLAIN)) phones.push({ start: match.index, end: match.index + match[0].length, kind: "phone" });
  for (const match of text.matchAll(NORTH_AMERICAN_PHONE)) phones.push({ start: match.index, end: match.index + match[0].length, kind: "phone" });
  // A number begins at its own first digit: a later match that starts inside a span already found is the tail of that
  // number running into the next one (for example the last four digits of a US phone and the first groups of a card),
  // not another phone. Keep the earlier (then longer) one, so the card behind it is not blocked.
  phones.sort((a, b) => a.start - b.start || b.end - a.end);
  const resolvedPhones: Span[] = [];
  const setAsidePhones: Span[] = [];
  for (const phone of phones) {
    if (resolvedPhones.length > 0 && phone.start < resolvedPhones[resolvedPhones.length - 1]!.end) {
      setAsidePhones.push(phone);
      continue;
    }
    resolvedPhones.push(phone);
  }
  const ids: Span[] = [];
  for (const match of text.matchAll(KOREAN_ID)) {
    const span = residentIdSpan(text, match);
    if (span) ids.push(span);
  }
  found.push(...resolvedPhones, ...ids);
  // A card window only stands on its own: one that runs across a phone number or resident number is that number's
  // neighbour, not a card (e.g. a phone followed by a card by a single space).
  const cards = cardSpans(text, [...resolvedPhones, ...ids]);
  found.push(...cards);
  // A phone match set aside as the tail of an earlier-recognized number can still hold digits that nothing else
  // covers (e.g. a North-American-shaped start on a card's last group that ends inside the real phone). If any of its
  // digits is left uncovered by the selected phone, resident and card spans, keep it so the union covers that tail.
  if (setAsidePhones.length > 0) {
    const covered = [...resolvedPhones, ...ids, ...cards].sort((a, b) => a.start - b.start);
    const intervals: { start: number; end: number }[] = [];
    for (const span of covered) {
      const last = intervals[intervals.length - 1];
      if (last && span.start <= last.end) last.end = Math.max(last.end, span.end);
      else intervals.push({ start: span.start, end: span.end });
    }
    const coveredAt = (position: number): boolean => {
      let low = 0, high = intervals.length - 1, hit = -1;
      while (low <= high) {
        const mid = (low + high) >> 1;
        if (intervals[mid]!.start <= position) {
          hit = mid;
          low = mid + 1;
        } else {
          high = mid - 1;
        }
      }
      return hit >= 0 && intervals[hit]!.end > position;
    };
    for (const phone of setAsidePhones) {
      let uncovered = false;
      for (let k = phone.start; k < phone.end && !uncovered; k++) {
        const ch = text[k]!;
        if (ch >= "0" && ch <= "9" && !coveredAt(k)) uncovered = true;
      }
      if (uncovered) found.push(phone);
    }
  }
  // In a path of Windows, such as C:\Users\nick, or in a password, the n is a letter all the same.
  if (text !== given) found.push(...secretSpans(given).map((span): Span => ({ ...span, kind: "secret" })));
  const personal = personalSpans(text);
  found.push(...personal);
  // The same person stands elsewhere without the sign that gave the name away.
  found.push(...nameSpans(text, personal.filter(({ kind }) => kind === "person").flatMap(({ start, end }) => namesFrom(text.slice(start, end))), false, likely));
}

/**
 * Replaces personal values in `text` with stable placeholders. The same value gets the same placeholder every time
 * it appears; different values of one kind are numbered in order of first appearance. Matches that overlap are
 * covered together (their union), named by the higher-priority kind (as in `PRIORITY`), so a
 * shorter match inside a longer one never leaves part of the longer one exposed. A placeholder that already appears
 * in the input is never handed out again.
 */
export function redactOutbound(text: string, options?: OutboundRedactionOptions): OutboundRedactionResult {
  const known = options?.known ?? [];
  if (!text) return { text: "", replacements: [...known] };
  const ordered = spansOf(text, options).sort((a, b) => a.start - b.start || PRIORITY[a.kind] - PRIORITY[b.kind] || b.end - a.end);
  const merged: Span[] = [];
  for (const span of ordered) {
    const last = merged[merged.length - 1];
    if (last && span.start < last.end) {
      last.end = Math.max(last.end, span.end);
      if (PRIORITY[span.kind] < PRIORITY[last.kind]) last.kind = span.kind;
    } else {
      merged.push({ ...span });
    }
  }

  const counters: Record<OutboundKind, number> = { secret: 0, email: 0, card: 0, id: 0, phone: 0, birth: 0, place: 0, person: 0 };
  const used = new Set<string>(known.map(({ placeholder }) => placeholder));
  // Placeholders that already stand in the input are collected once, not searched for on every new replacement.
  const present = new Set<string>(options?.avoid);
  for (const match of text.matchAll(PLACEHOLDER)) present.add(match[0]);
  const byValue = new Map<string, OutboundReplacement>(known.map((one) => [`${one.kind}\u0000${one.value}`, one]));
  const replacements: OutboundReplacement[] = [...known];
  let out = "", place = 0;
  for (const span of merged) {
    const value = text.slice(span.start, span.end);
    const key = `${span.kind}\u0000${value}`;
    let replacement = byValue.get(key);
    if (!replacement) {
      let number = counters[span.kind];
      let placeholder: string;
      do {
        number++;
        placeholder = `[${LABEL[span.kind]}_${number}]`;
      } while (used.has(placeholder) || present.has(placeholder));
      counters[span.kind] = number;
      used.add(placeholder);
      replacement = { placeholder, kind: span.kind, value };
      byValue.set(key, replacement);
      replacements.push(replacement);
    }
    out += text.slice(place, span.start) + replacement.placeholder;
    place = span.end;
  }
  return { text: out + text.slice(place), replacements };
}

/**
 * Puts the real values back into an answer locally. Only the placeholders of `replacements` are restored, in one
 * pass, so a restored value is never read as another placeholder; other bracketed text is left as it is.
 */
export function restoreOutbound(text: string, replacements: readonly OutboundReplacement[]): string {
  if (!text || replacements.length === 0) return text;
  const values = new Map(replacements.map((replacement) => [replacement.placeholder, replacement.value]));
  return text.replace(PLACEHOLDER, (placeholder) => values.get(placeholder) ?? placeholder);
}
