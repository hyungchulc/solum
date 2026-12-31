import { setImmediate } from "node:timers/promises";
import { questionDates, type QuestionDate } from "../models/questionDates.js";
import { datesOf, isNewer } from "./lineDates.js";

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
  /** Other lines that match about as well, the best first. */
  also: Place[];
}

/** A line, counted from 0, and where the first match starts in it. */
export interface Place { line: number; at: number }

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

/**
 * Pairs of a query that are the end of a word with a particle, such as "세는" of "월세는" or "賃は" of "家賃は", and
 * pairs of hiragana, which mostly are grammar. Another line says the same thing with other ones, so they do not decide which line is meant.
 */
function endings(query: string): Set<string> {
  const words = query.normalize("NFC").match(/[\p{L}\p{N}\p{M}]+/gu) ?? [];
  return new Set([
    ...words.flatMap((word) => word.match(/(?<=\p{Script=Hangul})\p{Script=Hangul}[은는이가을를에의로와과도만]$/u) ?? []),
    ...queryTerms(query).filter((term) => /^[\p{Script=Han}\p{Script=Katakana}ー\p{Script=Hiragana}]\p{Script=Hiragana}$/u.test(term)),
  ]);
}

/**
 * Korean particles of two syllables, also with another one behind them. Their pairs of characters, such as "에서" of "회의에서", are in
 * nearly every text, so a word would find all of those. The particles of one syllable have no pair of their own.
 */
const LONG_PARTICLE = /(?<=[\p{L}\p{N}])(?:에서|에게|한테|께서|까지|부터|처럼|마다|으로)(?:서|써)?(?:는|도|만|의|부터)?$/u;
/** After a word in Latin letters every particle stands alone: "Slack이" would find each word that begins with "이". */
const AFTER_LATIN = /(?<=\p{Script=Latin})(?:은|는|이|가|을|를|에|의|로|와|과|랑|도|만)$/u;

/** The terms that a page has to match, without repeats. */
export function queryTerms(query: string): string[] {
  const words = subject(query).split(" ");
  const of = (texts: readonly string[]) => [...new Set(texts.flatMap((text) => [...terms(text)].map(({ term }) => term)))];
  const telling = of(words.map((word) => {
    const particle = LONG_PARTICLE.exec(word), latin = particle ? null : AFTER_LATIN.exec(word);
    if (latin) return word.slice(0, latin.index);
    // The pair that begins before the particle stays, because it finds the same word with the same one.
    return particle ? word.slice(0, particle.index + (/\p{Script=Hangul}$/u.test(word.slice(0, particle.index)) ? 1 : 0)) : word;
  }));
  return telling.length ? telling : of(words);
}

/**
 * Syllables that mostly are something else than a noun when they stand alone or before a particle: a pronoun, the stem of a verb, "또" of
 * "또는" (or), "예" of "예를 들어" (for example), "한" (one), "새" (new), "수" of "할 수 있다" (can).
 */
const NO_NOUN = "가나너저이그내네제하되보오사주지쓰자새각매전총또더다안못잘좀왜참꼭곧늘막한두세것수데줄듯뿐때등중후예반혹겨";
/** A particle hardly ends a noun when it is one of these. The others do: 시도, 원가, 회의, 분만, 일과, 도로. */
const SURE_PARTICLE = "은|는|을|를|(?:에서|에게|한테|까지|부터|처럼|마다|으로)(?:서|써)?(?:는|도|만|의|부터)?";
const SHORT_WORD = new RegExp(`(?<![\\p{L}\\p{N}\\p{M}])((?![${NO_NOUN}])\\p{Script=Hangul})(${SURE_PARTICLE})(?![\\p{L}\\p{N}\\p{M}])`, "gu");

/** "은", "을", "이" and "으로" follow a consonant, "는", "를" and "가" a vowel. So "마을" and "예은" are words of their own. */
function fits(word: string, particle: string): boolean {
  const last = (word.codePointAt(0)! - 0xac00) % 28;
  if (/^[은을이]/u.test(particle)) return last > 0;
  if (/^[는를가]/u.test(particle)) return last === 0;
  // "ㄹ" takes "로" instead.
  return !particle.startsWith("으로") || (last > 0 && last !== 8);
}

/**
 * The words of one syllable in a query that has them with a particle, such as "집" of "집을". The pair "집을" finds neither "집" nor
 * "집에서". Only for a search that found nothing, because then the word as it was typed comes first.
 */
export const shortWords = (query: string) =>
  [...new Set([...query.normalize("NFC").matchAll(SHORT_WORD)].flatMap(([, word, particle]) => (fits(word!, particle!) ? [word!] : [])))];
/** What the index has where such a word stands by itself or with a particle. Not each of those is that word, see `wordAt`. */
export const standingAlone = (word: string) => [word, ...[..."은는을를이가에한까부처마으"].filter((particle) => particle === "으" || fits(word, particle)).map((particle) => word + particle)];

/** What a clock, a price, a count or a date has behind its number. Then "시" is no poem and "개" no dog. */
const COUNTS = /[시분초원개명일월년번회건층호살권장대간점차잔병통벌배채곳편쪽]/u;
const DAYS = "일월화수목금토";
const GAP = "[^\\S\\n]";
const BETWEEN_DAYS = "[\\s,·/|~-]+";
/** A number before such a word and a space: "3 개", "5만 원", "두 개", "수십 명". */
const NUMBER = "(?:\\p{N}[십백천만억조여]{0,3}|(?<![\\p{L}\\p{M}])(?:한|두|세|네|다섯|여섯|일곱|여덟|아홉|열|스무|몇|여러|[일이삼사오육칠팔구수몇십백천만억조]*[십백천만억조]여?))";
const patterns = new Map<string, RegExp>();

/** Where a word of one syllable stands in a text by itself or with a particle, and is neither part of another word nor counts something. */
function patternOf(word: string): RegExp {
  let pattern = patterns.get(word);
  if (pattern) return pattern;
  const not = [`(?<![\\p{L}\\p{N}\\p{M}]${word})`];
  // "한 일" is something that was done, and only digits count days.
  if (COUNTS.test(word)) not.push(`(?<!${word === "일" ? "\\p{N}" : NUMBER}${GAP}${word})`);
  // A unit, as in "(원)" and "(단위: 원)", and a day, as in "31일 (목)", "목 14:00" and at the top of a calendar.
  if (COUNTS.test(word) || DAYS.includes(word)) not.push(`(?!(?<=[(:/]${GAP}*${word})\\))`);
  if (DAYS.includes(word)) {
    not.push(`(?<!\\p{N}일${GAP}+${word})`, `(?<!(?<!\\p{L})[${DAYS}]${BETWEEN_DAYS}${word})(?!${BETWEEN_DAYS}[${DAYS}](?!\\p{L}))`);
    not.push(`(?!${GAP}+(?:오전|오후|\\p{N}{1,2}(?:[:./월]|시(?!간))))`);
  }
  // The end and the beginning of a month.
  if (/[말초]/u.test(word)) not.push(`(?<![월년달]${GAP}${word})`);
  // About so many.
  if (word === "약") not.push(`(?!${GAP}*\\p{N})`);
  // "시가" is a price and "종이" is paper.
  const particles = [`(?:${SURE_PARTICLE})`, "에(?:는|도|만)?", ...["이", "가"].filter((particle) => fits(word, particle) && !/시가|대가|종이|길이/u.test(word + particle))];
  pattern = new RegExp(`${word}${not.join("")}(?:${particles.join("|")})?(?![\\p{L}\\p{N}\\p{M}])`, "u");
  patterns.set(word, pattern);
  return pattern;
}

/** Where the first of these words stands in a text in NFC, or -1. */
export const wordAt = (words: readonly string[], text: string) =>
  words.reduce((first, word) => { const at = text.search(patternOf(word)); return at < 0 || (first >= 0 && first < at) ? first : at; }, -1);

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

/**
 * The same ranking for all pages. Finding the line to cite takes a while, so `cite` does it for one page when asked. `first` is only the
 * first of the lines that say most, for a ranking that looks at the words around it: which value is the newest does not make a page fit better.
 */
export function scorePages<P extends SearchablePage>(query: string, pages: readonly P[]) {
  const wanted = queryTerms(query);
  if (!wanted.length || !pages.length) return { ranked: [], first: () => 0, cite: () => ({ line: 0, at: 0, also: [] }) };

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

  // The word itself is nowhere, so a word of one syllable may have another particle.
  const short = indexed.some(({ counts }) => counts.some(Boolean)) ? [] : shortWords(query);
  if (short.length) return scoreShort(short, query, pages);

  const ranked = indexed
    .filter(({ counts }) => counts.some((count) => count > 0))
    .map(({ page, counts, length }) => {
      const score = counts.reduce((sum, count, i) =>
        sum + rarity[i]! * count * (K1 + 1) / (count + K1 * (1 - B + B * length / averageLength)), 0);
      return { page, score };
    })
    .sort((a, b) => b.score - a.score || (a.page.path < b.page.path ? -1 : 1));
  const ends = endings(query), telling = wanted.some((word) => !ends.has(word)), said = questionDates(query);
  const weights = rarity.map((value, i) => (telling && ends.has(wanted[i]!) ? value * ENDING_SHARE : value));
  return {
    ranked, first: (page: SearchablePage) => linesOf(page.content, matches, rarity).reduce((best, each) => (each.value > best.value ? each : best), { value: 0, line: 0 }).line,
    cite: (page: SearchablePage) => bestLines(page, linesOf(page.content, matches, weights), said),
  };
}

/** The pages that have words of one syllable by themselves or with a particle, those with more of them and in more lines first. */
function scoreShort<P extends SearchablePage>(short: readonly string[], query: string, pages: readonly P[]) {
  const matched = (content: string) => content.split(/\r?\n/).flatMap((text, line): Matched[] => {
    const nfc = text.normalize("NFC"), at = wordAt(short, nfc), heading = /^#/.test(text);
    return at < 0 ? [] : [{ line, at, heading, value: short.filter((word) => wordAt([word], nfc) >= 0).length * (heading ? 0.99 : 1) }];
  });
  const all = pages.map((page) => ({ page, lines: matched(page.content), title: matched(page.title).length * TITLE_WEIGHT }));
  const ranked = all.filter(({ lines, title }) => lines.length + title > 0)
    .map(({ page, lines, title }) => ({ page, score: lines.reduce((sum, { value }) => sum + value, title) }))
    .sort((a, b) => b.score - a.score || (a.page.path < b.page.path ? -1 : 1));
  const said = questionDates(query);
  return {
    ranked, first: (page: SearchablePage) => matched(page.content).reduce((best, each) => (each.value > best.value ? each : best), { value: 0, line: 0 }).line,
    cite: (page: SearchablePage) => bestLines(page, matched(page.content), said),
  };
}

/** The text around a match, without half a character at either end. */
export function excerptAround(line: string, at: number): string {
  const start = Math.max(0, at - 80);
  return line.slice(start, start + 280).replace(/^[\uDC00-\uDFFF]|[\uD800-\uDBFF]$/g, "").trim();
}

const ENDING_SHARE = 0.1;
/** From this share of the best line on, lines match equally well, and then the newest one counts. */
const EQUAL = 0.9;
/** From this one on, a line is worth showing beside it. */
const ALSO = 0.6;
const MOST_ALSO = 2;

interface Matched extends Place { value: number; heading: boolean }

/** Each line with a word of the query, and how much it says. */
function linesOf(content: string, matches: (term: string) => number[] | null, weights: readonly number[]): Matched[] {
  const found: Matched[] = [];
  for (const [line, text] of content.split(/\r?\n/).entries()) {
    const matched = weights.map(() => 0);
    let first = -1;
    for (const { term, at } of terms(text)) {
      const strengths = matches(term);
      if (!strengths) continue;
      if (first < 0) first = at;
      strengths.forEach((value, i) => { matched[i] = Math.max(matched[i]!, value); });
    }
    if (first < 0) continue;
    const heading = /^#/.test(text);
    // Between a heading and a line of text that match equally, the text says more.
    found.push({ line, at: first, heading, value: matched.reduce((sum, match, i) => sum + match * weights[i]!, 0) * (heading ? 0.99 : 1) });
  }
  return found;
}

/** The line that says most, the newest of equals, or of those of the time that the query names. Notes grow at their end, so an old value stands above the new one. */
function bestLines({ content, path }: SearchablePage, found: Matched[], said: readonly QuestionDate[]): Place & { also: Place[] } {
  const most = found.reduce((highest, { value }) => Math.max(highest, value), 0);
  let equal = found.filter(({ value }) => value >= most * EQUAL);
  if (equal.some(({ heading }) => !heading)) equal = equal.filter(({ heading }) => !heading);
  if (!equal.length) return { line: 0, at: 0, also: [] };
  const texts = content.split(/\r?\n/), dates = datesOf(texts, path), newest = (among: Matched[]) => among.reduce((best, each) => (isNewer(dates[each.line], dates[best.line]) ? each : best));
  const best = newest(ofTime(equal, ({ line }) => dates[line], said)), also: Matched[] = [];
  const seen = new Set([texts[best.line]!.trim()]);
  let rest = found.filter((each) => !each.heading && each !== best && each.value >= most * ALSO);
  while (rest.length && also.length < MOST_ALSO) {
    const highest = rest.reduce((high, { value }) => Math.max(high, value), 0), next = newest(rest.filter(({ value }) => value >= highest * EQUAL));
    rest = rest.filter((each) => each !== next);
    const text = texts[next.line]!.trim();
    if (!seen.has(text)) also.push(next);
    seen.add(text);
  }
  const place = ({ line, at }: Place): Place => ({ line, at });
  return { ...place(best), also: also.map(place) };
}

/** Those from the time that a query names, or what held then, because it was written before. All of them when it names none. */
function ofTime<T>(all: T[], dateOf: (item: T) => string | undefined, said: readonly QuestionDate[]): T[] {
  const then = all.filter((item) => said.some(({ since, until }) => { const date = dateOf(item); return !!date && date >= since.slice(0, date.length) && date <= until.slice(0, date.length); }));
  if (then.length || !said.length) return then.length ? then : all;
  const last = said.reduce((latest, { until }) => (until > latest ? until : latest), ""), before = all.filter((item) => { const date = dateOf(item); return !!date && date <= last; });
  return before.length ? before : all;
}
