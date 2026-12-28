import { posix } from "node:path";
import type { MemoryHitScores, SolumSettings } from "../types.js";
import { queryTerms, scorePages, terms, type SearchablePage } from "./ranking.js";

export interface RetrievalOptions {
  mode: SolumSettings["memory"]["retrievalMode"];
  /** Only their proportions count. A part that a mode does not use is left out. */
  weights: { keyword: number; vector: number; hierarchy: number };
  /** Looks at the best pages once more and prefers those with the words of the query close together. */
  rerank: boolean;
  /** How similar each page is in meaning, by path, or null when that is not available. Then the other parts answer. */
  similar?: (query: string, pages: readonly SearchablePage[]) => Promise<Map<string, Similarity> | null>;
}

export interface Similarity {
  similarity: number;
  /** Where the most similar passage starts, counted from 0. */
  line: number;
}

export interface Retrieved<P> {
  page: P;
  score: number;
  line: number;
  at: number;
  scores: MemoryHitScores;
}

/** How much of a match reaches the pages it links to. It is shared, so a page that links to everything says little. */
const LINK_SHARE = 0.5;
/** Below this, a page that has none of the words is not worth showing. */
const LINK_MINIMUM = 0.1;
const SIMILAR_MINIMUM = 0.6;
const RERANK_SHARE = 0.3;

type Scores = Map<string, number>;

/** From 0 to 1, where 1 is the best page. */
function relative(scores: Iterable<readonly [string, number]>): Scores {
  const all = [...scores];
  const max = all.reduce((highest, [, score]) => Math.max(highest, score), 0);
  return new Map(max ? all.map(([path, score]) => [path, score / max]) : []);
}

const round = (value: number) => Math.round(value * 1000) / 1000;

export async function retrieve<P extends SearchablePage>(
  query: string,
  pages: readonly P[],
  { mode, weights, rerank, similar }: RetrievalOptions,
  limit: number,
): Promise<Retrieved<P>[]> {
  const { ranked, cite } = scorePages(query, pages);
  const keyword = relative(ranked.map(({ page, score }) => [page.path, score]));
  const similarities = (mode === "hybrid" || mode === "vector") ? await similar?.(query, pages) : undefined;

  const parts: Partial<Record<"keyword" | "vector" | "hierarchy", Scores>> = {};
  if (mode === "hybrid" || mode === "keyword" || (mode === "vector" && !similarities)) parts.keyword = keyword;
  if (similarities) parts.vector = aboveTypical(similarities);
  if (mode === "hybrid" || mode === "hierarchy") parts.hierarchy = walk(query, pages, mode === "hybrid" ? keyword : new Map());

  const used = Object.entries(parts) as ["keyword" | "vector" | "hierarchy", Scores][];
  const total = used.reduce((sum, [name]) => sum + weights[name], 0);
  const share = (name: "keyword" | "vector" | "hierarchy") => (total ? weights[name] / total : 1 / used.length);

  let found = pages.flatMap((page): Omit<Retrieved<P>, "line" | "at">[] => {
    const { path } = page;
    const counted = used.some(([name, scores]) => share(name) > 0 &&
      (scores.get(path) ?? 0) >= (name === "vector" && mode === "hybrid" ? SIMILAR_MINIMUM : name === "hierarchy" ? LINK_MINIMUM : Number.MIN_VALUE));
    if (!counted) return [];
    return [{
      page,
      score: used.reduce((sum, [name, scores]) => sum + share(name) * (scores.get(path) ?? 0), 0),
      scores: Object.fromEntries(used.map(([name, scores]) => [name, round(scores.get(path) ?? 0)])),
    }];
  }).sort(best);

  const lineOf = (page: P) => (keyword.has(page.path) ? cite(page) : { line: similarities?.get(page.path)?.line ?? 0, at: 0 });
  if (rerank) {
    const wanted = queryTerms(query);
    found = found.slice(0, Math.max(30, limit * 3)).map((hit) => {
      const close = closeness(wanted, hit.page, lineOf(hit.page).line);
      return { ...hit, score: (1 - RERANK_SHARE) * hit.score + RERANK_SHARE * close, scores: { ...hit.scores, rerank: round(close) } };
    }).sort(best);
  }
  return found.slice(0, limit).map((hit) => ({ ...hit, ...lineOf(hit.page), score: round(hit.score) }));
}

type Scored = { page: SearchablePage; score: number };
const best = (a: Scored, b: Scored) => b.score - a.score || (a.page.path < b.page.path ? -1 : 1);

/** Every text is somewhat similar to every other, so only what a page has above the typical one counts. */
function aboveTypical(similarities: Map<string, Similarity>): Scores {
  const sorted = [...similarities.values()].map(({ similarity }) => similarity).sort((a, b) => a - b);
  const typical = sorted.length > 2 ? sorted[Math.floor((sorted.length - 1) / 2)]! : 0;
  return relative([...similarities].map(([path, { similarity }]) => [path, Math.max(0, similarity - typical)]));
}

/** Finds pages by their names, folders and headings, then follows the links on them, two steps far. */
function walk(query: string, pages: readonly SearchablePage[], start: Scores): Scores {
  const outlines = pages.map(({ path, title, content }) =>
    ({ path, title, content: (content.match(/^#{1,6} .*$/gm) ?? []).join("\n") }));
  const scores = relative(scorePages(query, outlines).ranked.map(({ page, score }) => [page.path, score]));
  const links = linksOf(pages);
  let from = new Map(scores);
  for (const [path, score] of start) from.set(path, Math.max(score, from.get(path) ?? 0));
  for (let step = 0; step < 2; step++) {
    const reached: Scores = new Map();
    for (const [path, score] of from) {
      const targets = links(path);
      for (const target of targets) {
        const value = (score * LINK_SHARE) / Math.sqrt(targets.length);
        if (value <= (scores.get(target) ?? 0)) continue;
        scores.set(target, value);
        reached.set(target, value);
      }
    }
    from = reached;
  }
  return scores;
}

/** Links as `[[name]]` and as `[text](page.md)`. */
function linksOf(pages: readonly SearchablePage[]): (path: string) => string[] {
  const key = (name: string) => name.normalize("NFC").trim().toLowerCase().replace(/\.md$/, "");
  const content = new Map(pages.map((page) => [page.path, page.content]));
  const byName = new Map<string, string>();
  // The first name wins, and a full path says more than a title.
  for (const name of [({ path }) => path, ({ path }) => posix.basename(path), ({ title }) => title] as ((page: SearchablePage) => string)[]) {
    for (const page of pages) if (!byName.has(key(name(page)))) byName.set(key(name(page)), page.path);
  }
  return (path) => {
    const targets = new Set<string | undefined>();
    for (const [, wiki, file] of (content.get(path) ?? "").matchAll(/\[\[([^\]|#\n]+)[^\]\n]*\]\]|\]\(<?([^)>#\n]+\.md)[^)\n]*\)/g)) {
      if (wiki !== undefined) targets.add(byName.get(key(wiki)));
      else targets.add(byName.get(key(posix.join(posix.dirname(path), decoded(file!)))));
    }
    targets.delete(undefined);
    targets.delete(path);
    return [...targets] as string[];
  };
}

function decoded(link: string) {
  try {
    return decodeURIComponent(link);
  } catch {
    return link;
  }
}

/** The share of the query's words that stand on the cited line, its neighbors or in the title. */
function closeness(wanted: readonly string[], page: SearchablePage, line: number): number {
  const lines = page.content.split(/\r?\n/).slice(Math.max(0, line - 1), line + 2);
  const near = [...terms([page.title, ...lines].join("\n"))].map(({ term }) => term);
  return wanted.filter((word) => near.some((term) => term === word || (word.length >= 3 && term.startsWith(word)))).length / (wanted.length || 1);
}
