import { setImmediate } from "node:timers/promises";

export interface SearchablePage {
  path: string;
  title: string;
  content: string;
}

export interface RankedPage<P> {
  page: P;
  score: number;
  /** The line that says most about the query, counted from 0. */
  line: number;
  /** Where the first match starts in that line. */
  at: number;
}

const RUNS = /[\p{Script=Hangul}\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}ー]+|(?:(?![\p{Script=Hangul}\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}])[\p{L}\p{N}\p{M}])+/gu;
const SPACELESS = /^[\p{Script=Hangul}\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u;

const MARKED = /([\p{Script=Latin}\p{Script=Greek}])[\u0300-\u036f]+/gu;

/** Lowercase, and without accents on Latin and Greek letters: many people type "cafe" for "café". */
export const plain = (text: string) =>
  /^[\x00-\x7f]*$/.test(text) ? text.toLowerCase() : text.toLowerCase().normalize("NFD").replace(MARKED, "$1").normalize("NFC");

/**
 * Words, except that Korean, Chinese and Japanese text becomes overlapping pairs of characters. Korean attaches
 * particles to words (회의, 회의는, 회의에서) and the other two leave out spaces, so whole words would rarely match.
 * `at` is a position in the NFC text as it was written.
 */
export function* terms(text: string): Generator<{ term: string; at: number }> {
  for (const { 0: run, index } of text.normalize("NFC").matchAll(RUNS)) {
    const chars = SPACELESS.test(run) ? [...run] : [];
    if (chars.length < 2) {
      yield { term: plain(run), at: index };
      continue;
    }
    let at = index;
    for (let i = 0; i + 1 < chars.length; i++) {
      yield { term: chars[i]! + chars[i + 1]!, at };
      // Rare characters take up two positions.
      at += chars[i]!.length;
    }
  }
}

/** Words that shape a question but say nothing about its subject. In a small memory they are too rare to rank low by themselves. */
const FILLER = new Set((
  "a about an and are as at be been but by can could did do does for from had has have how i in into is it its know me my of on or our " +
  "please should show so tell than that the their them there these they this those to us was we were what when where which who whom whose why " +
  "will with would you your 가장 그 그리고 누가 누구 대해 뭐 뭐가 뭐야 무슨 무엇 알려줘 어디 어디서 어떤 어떻게 언제 왜 이 있어 저 좀 찾아줘 해줘"
).split(" "));

/** The words of a query that name its subject, or all of them when there are no others. */
function subject(query: string): string {
  const words = (query.normalize("NFC").match(/[\p{L}\p{N}\p{M}]+/gu) ?? []).map(plain);
  const telling = words.filter((word) => !FILLER.has(word));
  return (telling.length ? telling : words).join(" ");
}

/** The terms that a page has to match, without repeats. */
export const queryTerms = (query: string) => [...new Set([...terms(subject(query))].map(({ term }) => term))];

/** Whether a word may also stand for longer words that begin with it. Short Latin words would match too much. */
export const matchesPrefix = (word: string) => word.length >= 3 || SPACELESS.test(word);

/** A word also counts, for less, where it begins a longer one: "plan" finds "planning". */
function strength(query: string, term: string): number {
  if (term === query) return 1;
  return matchesPrefix(query) && term.startsWith(query) ? 0.5 : 0;
}

// The usual BM25 constants: how fast repeats stop counting, and how much long pages are held back.
const K1 = 1.2;
const B = 0.75;
const TITLE_WEIGHT = 3;

/** Ranks pages by BM25, so a rare word counts for more than a common one. Pages without a match are left out. */
export function rankPages<P extends SearchablePage>(query: string, pages: readonly P[], limit = Infinity): RankedPage<P>[] {
  const { ranked, cite } = scorePages(query, pages);
  return ranked.slice(0, limit).map((hit) => ({ ...hit, ...cite(hit.page) }));
}

/** How often a page has each of its words, and how many words it has. Its text never changes, a changed page is another object. */
interface Counted { words: string[]; times: number[]; length: number }
// Only as long as somebody keeps the page itself.
const countedPages = new WeakMap<SearchablePage, Counted>();

/** Each word once for all pages, because the same ones come back on every page, and where the page that is being counted has it. */
type Shared = Map<string, { word: string; page?: SearchablePage; at: number }>;

function countWords(page: SearchablePage, shared: Shared): Counted {
  const counted: Counted = { words: [], times: [], length: 0 };
  const count = (text: string, weight: number) => {
    for (const { term } of terms(text)) {
      counted.length += weight;
      let known = shared.get(term);
      if (!known) shared.set(term, known = { word: term, at: 0 });
      if (known.page === page) {
        counted.times[known.at]! += weight;
        continue;
      }
      known.page = page;
      known.at = counted.words.push(known.word) - 1;
      counted.times.push(weight);
    }
  };
  count(page.content, 1);
  count(page.title, TITLE_WEIGHT);
  count(page.path, 1);
  return counted;
}

/** Counts the words of pages that are new here, and lets everything else go on in between. In a large memory this takes a second. */
export async function countPages(pages: readonly SearchablePage[]): Promise<void> {
  const shared: Shared = new Map();
  let counted = 0;
  for (const page of pages) {
    if (countedPages.has(page)) continue;
    countedPages.set(page, countWords(page, shared));
    if (++counted % 50 === 0) await setImmediate();
  }
}

/** The same ranking for all pages. Finding the line to cite takes a while, so `cite` does it for one page when asked. */
export function scorePages<P extends SearchablePage>(query: string, pages: readonly P[]) {
  const wanted = queryTerms(query);
  if (!wanted.length || !pages.length) return { ranked: [], cite: () => ({ line: 0, at: 0 }) };

  // The same words come back on every page, so each one is compared with the query once.
  const known = new Map<string, number[] | null>();
  const matches = (term: string) => {
    let found = known.get(term);
    if (found === undefined) {
      const strengths = wanted.map((word) => strength(word, term));
      found = strengths.some(Boolean) ? strengths : null;
      known.set(term, found);
    }
    return found;
  };

  const shared: Shared = new Map();
  const indexed = pages.map((page) => {
    let counted = countedPages.get(page);
    if (!counted) countedPages.set(page, counted = countWords(page, shared));
    const counts = wanted.map(() => 0), { words, times, length } = counted;
    for (let at = 0; at < words.length; at++) matches(words[at]!)?.forEach((value, i) => { counts[i]! += times[at]! * value; });
    return { page, counts, length };
  });

  const averageLength = indexed.reduce((sum, { length }) => sum + length, 0) / indexed.length;
  const rarity = wanted.map((_, i) => {
    const found = indexed.filter(({ counts }) => counts[i]! > 0).length;
    return Math.log(1 + (indexed.length - found + 0.5) / (found + 0.5));
  });

  const ranked = indexed
    .filter(({ counts }) => counts.some((count) => count > 0))
    .map(({ page, counts, length }) => {
      const score = counts.reduce((sum, count, i) =>
        sum + rarity[i]! * count * (K1 + 1) / (count + K1 * (1 - B + B * length / averageLength)), 0);
      return { page, score };
    })
    .sort((a, b) => b.score - a.score || (a.page.path < b.page.path ? -1 : 1));
  return { ranked, cite: (page: SearchablePage) => bestLine(page.content, matches, rarity) };
}

/** The text around a match, without half a character at either end. */
export function excerptAround(line: string, at: number): string {
  const start = Math.max(0, at - 80);
  return line.slice(start, start + 280).replace(/^[\uDC00-\uDFFF]|[\uD800-\uDBFF]$/g, "").trim();
}

function bestLine(content: string, matches: (term: string) => number[] | null, rarity: number[]) {
  let best = { value: 0, line: 0, at: 0 };
  for (const [line, text] of content.split(/\r?\n/).entries()) {
    const matched = rarity.map(() => 0);
    let first = -1;
    for (const { term, at } of terms(text)) {
      const found = matches(term);
      if (!found) continue;
      if (first < 0) first = at;
      found.forEach((value, i) => { matched[i] = Math.max(matched[i]!, value); });
    }
    // Between a heading and a line of text that match equally, the text says more.
    const value = matched.reduce((sum, match, i) => sum + match * rarity[i]!, 0) * (/^#/.test(text) ? 0.99 : 1);
    if (value > best.value) best = { value, line, at: first };
  }
  return { line: best.line, at: best.at };
}
