import { posix } from "node:path";
import type { MemoryExportEntry, MemoryLayer, MemorySearchHit, MemorySystemKind, RetrievalConfig } from "../types.js";

const normalize = (text: string) => text.normalize("NFKC").toLowerCase();
const tokenize = (text: string): string[] => normalize(text).match(/[\p{L}\p{N}]+/gu) ?? [];
const hasPhrase = (tokens: readonly string[], phrase: string) => ` ${tokens.join(" ")} `.includes(` ${phrase} `);
const clamp = (value: number) => Math.max(0, Math.min(1, value));
const authority: Record<MemoryLayer, number> = { xltm: 1, ltm: 5 / 6, mtm: 4 / 6, stm: 3 / 6, wiki: 2 / 6, daily: 1 / 6 };

function counts(items: readonly string[]): Map<string, number> {
  const result = new Map<string, number>();
  for (const item of items) result.set(item, (result.get(item) ?? 0) + 1);
  return result;
}

function trigrams(token: string): string[] {
  const chars = Array.from(`^${token}$`);
  return Array.from({ length: Math.max(0, chars.length - 2) }, (_, i) => chars.slice(i, i + 3).join(""));
}

// Word and subword features share a local, corpus-derived TF-IDF space.
function features(tokens: readonly string[]): Map<string, number> {
  return counts(tokens.flatMap(token => [`w:${token}`, ...trigrams(token).map(gram => `c:${gram}`)]));
}

function documentFrequencies(documents: readonly Map<string, number>[]): Map<string, number> {
  return counts(documents.flatMap(document => [...document.keys()]));
}

function unitVector(features: Map<string, number>, df: Map<string, number>, size: number): Map<string, number> {
  const vector = new Map<string, number>();
  let norm = 0;
  for (const [feature, count] of features) {
    const idf = 1 + Math.log((size + 1) / ((df.get(feature) ?? 0) + 1));
    const value = (1 + Math.log(count)) * idf;
    vector.set(feature, value);
    norm += value * value;
  }
  if (norm) for (const [feature, value] of vector) vector.set(feature, value / Math.sqrt(norm));
  return vector;
}

function cosine(a: Map<string, number>, b: Map<string, number>): number {
  let dot = 0;
  for (const [feature, value] of a) dot += value * (b.get(feature) ?? 0);
  return clamp(dot);
}

/** Avoid incidental single-gram matches; retain inflections and close spellings.
 * A query word and a document word must share at least half of each one's
 * grams to count as a subword match. Exact words always qualify, including short CJK.
 */
function matchingTerms(terms: readonly string[], tokens: ReadonlySet<string>): string[] {
  return terms.filter(term => {
    if (tokens.has(term)) return true;
    const grams = new Set(trigrams(term));
    return [...tokens].some(token => {
      const other = new Set(trigrams(token));
      const shared = [...grams].filter(gram => other.has(gram)).length;
      return shared >= 2 && shared / grams.size >= 0.5 && shared / other.size >= 0.5;
    });
  });
}

function pageKey(path: string): string {
  return normalize(posix.normalize(path)).replace(/\.md$/, "").replace(/^\//, "");
}

function matchingLinks(entries: readonly MemoryExportEntry[], relevant: readonly boolean[]): Set<number>[] {
  const paths = new Map(entries.map((entry, index) => [pageKey(entry.path), index]));
  const aliases = new Map<string, number[]>();
  entries.forEach((entry, index) => {
    for (const alias of new Set([pageKey(posix.basename(entry.path)), normalize(entry.title)])) {
      aliases.set(alias, [...(aliases.get(alias) ?? []), index]);
    }
  });
  const neighbors = entries.map(() => new Set<number>());
  entries.forEach((entry, index) => {
    if (!relevant[index]) return;
    // Wiki aliases/anchors and inline Markdown links (including encoded paths).
    const links = entry.content.matchAll(/\[\[([^\]|#]+)(?:[^\]]*)\]\]|(?<!!)\[[^\]]*\]\(<?([^\s)>]+)>?(?:\s+"[^"]*")?\)/g);
    for (const match of links) {
      let target = (match[1] ?? match[2]).trim();
      if (/^(?:[a-z][a-z\d+.-]*:|\/\/|#)/i.test(target)) continue;
      target = target.split("#")[0];
      try { target = decodeURIComponent(target); } catch { continue; }
      const relative = paths.get(pageKey(posix.join(posix.dirname(entry.path), target)));
      const rooted = paths.get(pageKey(target));
      const alias = aliases.get(pageKey(target));
      const destination = (match[1] ? rooted ?? relative : relative ?? rooted) ?? (alias?.length === 1 ? alias[0] : undefined);
      if (destination === undefined || destination === index || !relevant[destination]) continue;
      neighbors[index].add(destination);
      neighbors[destination].add(index); // Backlinks carry the same structural evidence.
    }
  });
  return neighbors;
}

function bestExcerpt(content: string, terms: readonly string[], phrase: string): { line: number; excerpt: string } {
  const lines = content.split(/\r?\n/);
  let best = lines.findIndex(line => line.trim()), bestScore = -1;
  lines.forEach((line, index) => {
    if (!line.trim()) return;
    const words = tokenize(line);
    const exact = terms.filter(term => words.includes(term)).length;
    const score = exact * 2 + matchingTerms(terms, new Set(words)).length + (hasPhrase(words, phrase) ? 2 : 0);
    if (score > bestScore) { best = index; bestScore = score; }
  });
  best = Math.max(0, best);
  const text = lines[best].trim();
  // Keep a long matching line readable without losing the matching passage.
  const positions = [...text.matchAll(/[\p{L}\p{N}\p{M}]+/gu)]
    .filter(match => matchingTerms(terms, new Set(tokenize(match[0]))).length > 0)
    .map(match => match.index);
  const start = Math.max(0, (positions.length ? Math.min(...positions) : 0) - 70);
  return { line: best + 1, excerpt: (start ? "…" : "") + text.slice(start, start + 260) + (text.length > start + 260 ? "…" : "") };
}

/** Backend-independent, offline retrieval. Component scores are in [0, 1];
 * final = selected/weighted component score + rerank delta (up to 0.30).
 * Reranking runs before top-K, and never turns a zero-relevance page into a hit.
 */
export function searchEntriesWithRetrieval(
  entries: readonly MemoryExportEntry[], query: string, system: MemorySystemKind, config: RetrievalConfig,
  options?: { layer?: MemoryLayer },
): MemorySearchHit[] {
  const queryTokens = tokenize(query), terms = [...new Set(queryTokens)], phrase = queryTokens.join(" ");
  // Stable corpus order also makes floating-point graph accumulation reproducible.
  const pages = entries.filter(entry => !options?.layer || entry.layer === options.layer)
    .sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
  if (!terms.length || !pages.length) return [];
  const tokens = pages.map(page => tokenize(`${page.title}\n${page.content}`));
  const frequencies = tokens.map(counts), df = documentFrequencies(frequencies);
  const averageLength = tokens.reduce((sum, words) => sum + words.length, 0) / pages.length || 1;
  const needsKeyword = config.mode === "hybrid" || config.mode === "keyword";
  const needsVector = config.mode === "hybrid" || config.mode === "vector";
  const needsHierarchy = config.mode === "hybrid" || config.mode === "hierarchy";
  const k1 = 1.5, b = 0.75;
  const keyword = needsKeyword ? frequencies.map((document, i) => terms.reduce((score, term) => {
    const tf = document.get(term) ?? 0, containing = df.get(term) ?? 0;
    const idf = Math.log(1 + (pages.length - containing + 0.5) / (containing + 0.5));
    return score + idf * tf * (k1 + 1) / (tf + k1 * (1 - b + b * tokens[i].length / averageLength));
  }, 0)) : pages.map(() => 0);
  const maximum = keyword.reduce((max, score) => Math.max(max, score), 0);
  if (maximum) keyword.forEach((score, i) => { keyword[i] = clamp(score / maximum); });

  const matched = tokens.map(words => config.mode === "keyword"
    ? terms.filter(term => words.includes(term)) : matchingTerms(terms, new Set(words)));
  let vector = pages.map(() => 0);
  if (needsVector) {
    const documents = tokens.map(features), featureDf = documentFrequencies(documents);
    const queryVector = unitVector(features(queryTokens), featureDf, pages.length);
    vector = documents.map((document, i) => matched[i].length ? cosine(queryVector, unitVector(document, featureDf, pages.length)) : 0);
  }

  let hierarchy = pages.map(() => 0);
  if (needsHierarchy) {
    const alignment = pages.map((page, i) => {
      const headings = page.content.split(/\r?\n/).filter(line => /^#{1,6}\s/.test(line)).join(" ");
      const structure = new Set(tokenize(`${page.path.replace(/\.md$/, "")} ${page.title} ${headings}`));
      const aligned = terms.filter(term => structure.has(term));
      matched[i] = terms.filter(term => matched[i].includes(term) || aligned.includes(term));
      return aligned.length / terms.length;
    });
    const coverage = matched.map(words => words.length / terms.length);
    const neighbors = matchingLinks(pages, coverage.map(value => value > 0));
    hierarchy = pages.map((page, i) => {
      // Two bounded hops reward connected boards without letting cycles or duplicate links inflate scores.
      const visited = new Set([i]);
      let connectivity = 0;
      for (const neighbor of neighbors[i]) { visited.add(neighbor); connectivity += coverage[neighbor]; }
      for (const neighbor of neighbors[i]) for (const next of neighbors[neighbor]) {
        if (!visited.has(next)) { visited.add(next); connectivity += 0.5 * coverage[next]; }
      }
      return clamp(coverage[i] * (0.45 * authority[page.layer] + 0.35 * alignment[i] + 0.2 * connectivity / (1 + connectivity)));
    });
  }

  const totalWeight = config.weights.keyword + config.weights.vector + config.weights.hierarchy;
  const weights = totalWeight > 0 ? {
    keyword: config.weights.keyword / totalWeight, vector: config.weights.vector / totalWeight, hierarchy: config.weights.hierarchy / totalWeight,
  } : { keyword: 1 / 3, vector: 1 / 3, hierarchy: 1 / 3 };
  const hits: MemorySearchHit[] = [];
  pages.forEach((page, i) => {
    const base = config.mode === "hybrid"
      ? keyword[i] * weights.keyword + vector[i] * weights.vector + hierarchy[i] * weights.hierarchy
      : config.mode === "keyword" ? keyword[i] : config.mode === "vector" ? vector[i] : hierarchy[i];
    if (base <= 0) return;
    const titleTokens = tokenize(page.title);
    const exactCoverage = terms.filter(term => frequencies[i].has(term)).length / terms.length;
    const delta = config.rerank ?
      (hasPhrase(titleTokens, phrase) || hasPhrase(tokenize(page.content), phrase) ? 0.12 : 0) +
      0.08 * terms.filter(term => titleTokens.includes(term)).length / terms.length +
      (terms.length > 1 ? 0.1 * exactCoverage ** 2 : 0) : 0;
    const final = base + delta;
    hits.push({ path: page.path, title: page.title, layer: page.layer, system, score: final,
      ...bestExcerpt(page.content, terms, phrase),
      scoreBreakdown: { mode: config.mode, keyword: keyword[i], vector: vector[i], hierarchy: hierarchy[i],
        rerank: delta, final, matchedTerms: matched[i], reranked: config.rerank },
    });
  });
  return hits.sort((a, b) => b.score - a.score || (a.path < b.path ? -1 : a.path > b.path ? 1 : 0)).slice(0, config.topK);
}
