/**
 * Private mode (#292), first slice: a pure, local redaction pass for text that is about to leave the machine.
 *
 * It finds what can be recognized by shape - e-mail addresses, phone numbers, Luhn-checked card numbers,
 * checksum-checked Korean resident registration numbers, secrets that `scrubSecrets` already knows, and names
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

const EMAIL = /(?<![A-Za-z0-9._%+-])[A-Za-z0-9](?:[A-Za-z0-9._%+-]{0,62}[A-Za-z0-9])?@(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.)+[A-Za-z]{2,24}(?![A-Za-z0-9-])/g;

/** Starts with a plus and country code; the rest is digits with spaces, dots, dashes or a parenthesized area code. */
const INTERNATIONAL_PHONE = /(?<![\w+])\+[0-9][0-9 \t().-]{5,22}[0-9](?!\d)/g;
/** 010-1234-5678, 02-123-4567, 031 123 4567, 0507-1234-5678: a leading zero and separators between the groups. */
const KOREAN_PHONE = /(?<!\d)0[1-9]\d{0,2}[ \t.-]\d{3,4}[ \t.-]\d{4}(?!\d)/g;
/** 01012345678: a Korean mobile number written without separators. */
const KOREAN_MOBILE_PLAIN = /(?<!\d)01[016789]\d{7,8}(?!\d)/g;
/** (415) 555-0132, 415-555-0132, 415 555 0132. */
const NORTH_AMERICAN_PHONE = /(?<!\d)(?:\(\d{3}\)[ \t.-]?|\d{3}[ \t.-])\d{3}[ \t.-]\d{4}(?!\d)/g;

/** 13 to 19 digits, optionally grouped with spaces or dashes; only a Luhn-valid number counts as a card. */
const CARD_CANDIDATE = /(?<!\d)[0-9](?:[ -]?[0-9]){12,18}(?!\d)/g;

/** Korean resident registration number: YYMMDD, a dash or a space, then the sex/century digit and six more. */
const KOREAN_ID = /(?<!\d)\d{6}[- ]?[1-8]\d{6}(?!\d)/g;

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

function looksLikeCard(value: string): boolean {
  const digits = value.replace(/[ -]/g, "");
  if (digits.length < 13 || digits.length > 19) return false;
  // All zeros (or one repeated digit) passes Luhn but is not a card.
  if (new Set(digits).size < 2) return false;
  return luhn(digits);
}

function looksLikeResidentId(value: string): boolean {
  const digits = value.replace(/[ -]/g, "");
  const month = Number(digits.slice(2, 4)), day = Number(digits.slice(4, 6));
  if (month < 1 || month > 12 || day < 1 || day > 31) return false;
  let sum = 0;
  for (let i = 0; i < 12; i++) sum += (digits.charCodeAt(i) - 48) * [2, 3, 4, 5, 6, 7, 8, 9, 2, 3, 4, 5][i]!;
  return (11 - (sum % 11)) % 10 === digits.charCodeAt(12) - 48;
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
  for (const match of text.matchAll(CARD_CANDIDATE)) {
    if (looksLikeCard(match[0])) found.push({ start: match.index, end: match.index + match[0].length, kind: "card" });
  }
  for (const match of text.matchAll(KOREAN_ID)) {
    if (looksLikeResidentId(match[0])) found.push({ start: match.index, end: match.index + match[0].length, kind: "id" });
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
 * it appears; different values of one kind are numbered in order of first appearance. Overlapping matches keep the
 * higher-priority kind (secret, email, id, card, phone, person), then the longer one. A placeholder that already
 * appears in the input is never handed out again.
 */
export function redactOutbound(text: string, options?: OutboundRedactionOptions): OutboundRedactionResult {
  if (!text) return { text: "", replacements: [] };
  const ordered = spansOf(text, options).sort(
    (a, b) => PRIORITY[a.kind] - PRIORITY[b.kind] || b.end - b.start - (a.end - a.start) || a.start - b.start,
  );
  const accepted: Span[] = [];
  for (const span of ordered) {
    if (!accepted.some((other) => span.start < other.end && other.start < span.end)) accepted.push(span);
  }
  accepted.sort((a, b) => a.start - b.start);

  const counters: Record<OutboundKind, number> = { secret: 0, email: 0, card: 0, id: 0, phone: 0, person: 0 };
  const used = new Set<string>();
  const byValue = new Map<string, OutboundReplacement>();
  const replacements: OutboundReplacement[] = [];
  let out = "", place = 0;
  for (const span of accepted) {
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
