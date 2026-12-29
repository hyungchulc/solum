/**
 * Private mode (#292), first slice: a pure, local redaction pass for text that is about to leave the machine.
 *
 * It finds what can be recognized by shape - e-mail addresses, phone numbers, Luhn-checked card numbers,
 * shape-checked Korean resident registration numbers, secrets that `scrubSecrets` already knows, and names
 * the caller supplies from the user's own memory - and replaces each distinct value with a stable numbered
 * placeholder (`[EMAIL_1]`, `[PERSON_1]`, ...). The caller keeps the returned replacements locally and can put
 * the real values back into the answer with `restoreOutbound`.
 *
 * It does no I/O, no network call and no model call, and it never logs. It is not an NER model: addresses,
 * locations, health and financial details that have no recognizable shape are out of scope here.
 */

import { secretSpans } from "../security/scrubSecrets.js";

export type OutboundKind = "secret" | "email" | "card" | "id" | "phone" | "person";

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
const PRIORITY: Record<OutboundKind, number> = { secret: 0, email: 1, id: 2, card: 3, phone: 4, person: 5 };

const LABEL: Record<OutboundKind, string> = { secret: "SECRET", email: "EMAIL", card: "CARD", id: "ID", phone: "PHONE", person: "PERSON" };

/**
 * Horizontal whitespace that copied text carries besides the ASCII space: tab, no-break space (U+00A0), ogham space,
 * en/em/thin spaces (U+2000–U+200A), narrow no-break space (U+202F), medium mathematical space and ideographic space.
 */
const H = " \\t\\u00A0\\u1680\\u2000-\\u200A\\u202F\\u205F\\u3000";

/** RFC 5322 atext characters that may stand in the local part of an address (a dash is added last in each class). */
const ATEXT = "A-Za-z0-9!#$%&'*+/=?^_`{|}~";

const EMAIL = new RegExp(`(?<![${ATEXT}.-])[${ATEXT}-](?:[${ATEXT}.-]{0,62}[${ATEXT}-])?@(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?\\.)+[A-Za-z]{2,24}(?![A-Za-z0-9-])`, "g");

/** Starts with a plus and country code; the rest is digits with spaces, dots, dashes or a parenthesized area code. */
const INTERNATIONAL_PHONE = new RegExp(`(?<![\\w+])\\+[0-9][0-9${H}().-]{5,22}[0-9](?!\\d)`, "g");
/** 010-1234-5678, 02-123-4567, 031 123 4567, 0507-1234-5678: a leading zero and separators between the groups. */
const KOREAN_PHONE = new RegExp(`(?<!\\d)0[1-9]\\d{0,2}[${H}.-]\\d{3,4}[${H}.-]\\d{4}(?!\\d)`, "g");
/** 01012345678: a Korean mobile number written without separators. */
const KOREAN_MOBILE_PLAIN = /(?<!\d)01[016789]\d{7,8}(?!\d)/g;
/** (415) 555-0132, 415-555-0132, 415 555 0132. */
const NORTH_AMERICAN_PHONE = new RegExp(`(?<!\\d)(?:\\(\\d{3}\\)[${H}.-]?|\\d{3}[${H}.-])\\d{3}[${H}.-]\\d{4}(?!\\d)`, "g");

/** 13 to 19 digits, optionally grouped with horizontal spaces or dashes; only Luhn-valid windows count as cards. */
const CARD_CANDIDATE = new RegExp(`(?<!\\d)[0-9](?:[${H}-]?[0-9]){12,26}(?!\\d)`, "g");

/** Card lengths in the order they are believed before another valid length: most cards are 16 digits. */
const CARD_LENGTHS = [16, 15, 13, 14, 19];

/** Korean resident registration number: YYMMDD, a dash or a space, then the sex/century digit and six more. */
const KOREAN_ID = new RegExp(`(?<!\\d)\\d{6}[${H}-]?[1-8]\\d{6}(?!\\d)`, "g");

/** Wording right before a number that says it is a resident (or alien) registration number. */
const ID_LABEL = /(?:주민\s*(?:등록\s*)?번호|외국인\s*등록\s*번호?|resident\s*(?:registration\s*)?(?:number|no\.?|id)\b|alien\s*registration|\bRRN\b)/iu;

/** Placeholders this module hands out; used only to restore a known replacement. */
const PLACEHOLDER = /\[(?:SECRET|EMAIL|CARD|ID|PHONE|PERSON)_\d+\]/g;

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
 * One card per candidate, as a bounded window of 13–19 digits. A candidate can run into a following number (an expiry
 * month, a reference, the next of two cards), so windows are tried, but only those that begin and end at a group
 * boundary (the candidate's edge or next to a separator) - a cut inside a group is not a card. Among valid windows a
 * usual card length (16 first) wins, then the longer one, then the earlier one.
 */
function cardSpans(text: string, match: RegExpExecArray): Span[] {
  const positions: number[] = [];
  for (let i = 0; i < match[0].length; i++) {
    const code = match[0].charCodeAt(i);
    if (code >= 48 && code <= 57) positions.push((match.index ?? 0) + i);
  }
  const digits = positions.map((position) => text[position]!);
  const startedAtBoundary = (index: number) => index === 0 || !/[0-9]/.test(text[positions[index]! - 1] ?? "");
  const endedAtBoundary = (index: number) => index + 1 === positions.length || !/[0-9]/.test(text[positions[index]! + 1] ?? "");
  let best: { span: Span; rank: number[] } | undefined;
  for (let length = 13; length <= Math.min(19, digits.length); length++) {
    for (let start = 0; start + length <= digits.length; start++) {
      const end = start + length - 1;
      if (!startedAtBoundary(start) || !endedAtBoundary(end)) continue;
      const window = digits.slice(start, start + length).join("");
      // All zeros (or one repeated digit) passes Luhn but is not a card.
      if (new Set(window).size < 2 || !luhn(window)) continue;
      const preferred = CARD_LENGTHS.indexOf(length);
      const rank = [preferred < 0 ? CARD_LENGTHS.length : preferred, -(length), start];
      if (!best || rank[0]! < best.rank[0]! || (rank[0] === best.rank[0] && (rank[1]! < best.rank[1]! || (rank[1] === best.rank[1] && rank[2]! < best.rank[2]!)))) {
        best = { span: { start: positions[start]!, end: positions[end]! + 1, kind: "card" }, rank };
      }
    }
  }
  return best ? [best.span] : [];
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

function nameSpans(text: string, names: readonly string[] | undefined): Span[] {
  if (!names?.length) return [];
  const seen = new Set<string>();
  const list = names
    .map((name) => name.trim().replace(/[ \t]+/g, " "))
    .filter((name) => name.length >= 2)
    .filter((name) => {
      const key = name.toLowerCase();
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .sort((a, b) => b.length - a.length);
  const spans: Span[] = [];
  for (const name of list) {
    const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/ /g, "[ \\t]+");
    const hangul = /[\u1100-\u11ff\u3130-\u318f\uac00-\ud7af]/.test(name);
    // A Korean name is often followed by a particle (김민수님, 김민수에게); a Latin name needs a word boundary.
    const pattern = hangul
      ? new RegExp(`(?<![\\p{L}\\p{N}])${escaped}(?![0-9A-Za-z])`, "gu")
      : new RegExp(`(?<![\\p{L}\\p{N}])${escaped}(?![\\p{L}\\p{N}])`, "giu");
    for (const match of text.matchAll(pattern)) {
      spans.push({ start: match.index, end: match.index + match[0].length, kind: "person" });
    }
  }
  return spans;
}

function spansOf(text: string, options: OutboundRedactionOptions | undefined): Span[] {
  const found: Span[] = [];
  for (const span of secretSpans(text)) found.push({ ...span, kind: "secret" });
  for (const match of text.matchAll(EMAIL)) found.push({ start: match.index, end: match.index + match[0].length, kind: "email" });
  for (const match of text.matchAll(CARD_CANDIDATE)) found.push(...cardSpans(text, match));
  for (const match of text.matchAll(KOREAN_ID)) {
    const span = residentIdSpan(text, match);
    if (span) found.push(span);
  }
  for (const match of text.matchAll(INTERNATIONAL_PHONE)) {
    if (looksLikeInternationalPhone(match[0])) found.push({ start: match.index, end: match.index + match[0].length, kind: "phone" });
  }
  for (const match of text.matchAll(KOREAN_PHONE)) found.push({ start: match.index, end: match.index + match[0].length, kind: "phone" });
  for (const match of text.matchAll(KOREAN_MOBILE_PLAIN)) found.push({ start: match.index, end: match.index + match[0].length, kind: "phone" });
  for (const match of text.matchAll(NORTH_AMERICAN_PHONE)) found.push({ start: match.index, end: match.index + match[0].length, kind: "phone" });
  found.push(...nameSpans(text, options?.names));
  return found;
}

/**
 * Replaces personal values in `text` with stable placeholders. The same value gets the same placeholder every time
 * it appears; different values of one kind are numbered in order of first appearance. Matches that overlap are
 * covered together (their union), named by the higher-priority kind (secret, email, id, card, phone, person), so a
 * shorter match inside a longer one never leaves part of the longer one exposed. A placeholder that already appears
 * in the input is never handed out again.
 */
export function redactOutbound(text: string, options?: OutboundRedactionOptions): OutboundRedactionResult {
  if (!text) return { text: "", replacements: [] };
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

  const counters: Record<OutboundKind, number> = { secret: 0, email: 0, card: 0, id: 0, phone: 0, person: 0 };
  const used = new Set<string>();
  const byValue = new Map<string, OutboundReplacement>();
  const replacements: OutboundReplacement[] = [];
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
      } while (used.has(placeholder) || text.includes(placeholder));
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
