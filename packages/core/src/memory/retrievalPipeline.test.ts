import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { DEFAULT_RETRIEVAL_CONFIG } from "../settings/settings.js";
import type { MemoryExportEntry, MemoryLayer, RetrievalConfig, RetrievalMode } from "../types.js";
import { MemoryHub } from "./memoryHub.js";
import { MarkdownFolderMemoryPlugin } from "./memoryPluginSdk.js";
import { searchEntriesWithRetrieval } from "./retrievalPipeline.js";

const page = (path: string, title: string, content: string, layer: MemoryLayer = "daily"): MemoryExportEntry =>
  ({ path, title, content, layer, updatedAt: "2026-12-28T00:00:00Z" });
const config = (patch: Partial<RetrievalConfig> = {}): RetrievalConfig => ({ ...DEFAULT_RETRIEVAL_CONFIG, rerank: false, ...patch });
const search = (entries: readonly MemoryExportEntry[], query: string, patch: Partial<RetrievalConfig> = {}) =>
  searchEntriesWithRetrieval(entries, query, "memory-forest", config(patch));
const modes: RetrievalMode[] = ["hybrid", "keyword", "vector", "hierarchy"];
const corpus = [
  page("05-daily/repetition.md", "Log", "orchard ".repeat(15) + "planning ".repeat(15) + "noise ".repeat(15)),
  page("05-daily/brief.md", "orchard planning", "orchard planning"),
  page("01-xltm/guide.md", "orchard planning guide", "orchard planning " + "governance ".repeat(70), "xltm"),
  page("01-xltm/unrelated.md", "Volcano", "Basalt magma lava", "xltm"),
];

describe("local retrieval pipeline", () => {
  it.each(modes)("runs %s with bounded components, final scores and deterministic ordering", mode => {
    const hits = search(corpus, "orchard planning", { mode });
    expect(hits).toHaveLength(3);
    expect(search([...corpus].reverse(), "orchard planning", { mode })).toEqual(hits);
    for (const hit of hits) {
      expect(hit.system).toBe("memory-forest");
      expect(hit.scoreBreakdown).toMatchObject({ mode, final: hit.score, rerank: 0, reranked: false, matchedTerms: ["orchard", "planning"] });
      for (const component of ["keyword", "vector", "hierarchy"] as const) {
        const score = hit.scoreBreakdown![component];
        expect(score).toBeGreaterThanOrEqual(0); expect(score).toBeLessThanOrEqual(1);
        if (mode !== "hybrid" && mode !== component) expect(score).toBe(0);
      }
      if (mode !== "hybrid") expect(hit.score).toBe(hit.scoreBreakdown![mode]);
    }
    expect(hits.map(hit => hit.score)).toEqual(hits.map(hit => hit.score).sort((a, b) => b - a));
  });

  it("makes each component's weight change the top result", () => {
    const winners = [
      [{ keyword: 1, vector: 0, hierarchy: 0 }, "05-daily/repetition.md"],
      [{ keyword: 0, vector: 1, hierarchy: 0 }, "05-daily/brief.md"],
      [{ keyword: 0, vector: 0, hierarchy: 1 }, "01-xltm/guide.md"],
    ] as const;
    for (const [weights, path] of winners) expect(search(corpus, "orchard planning", { weights })[0].path).toBe(path);
  });

  it("normalizes arbitrary weights and falls back to equal weights when all are zero", () => {
    for (const weights of [{ keyword: 0, vector: 0, hierarchy: 0 }, { keyword: 1, vector: 0.5, hierarchy: 1 }]) {
      for (const hit of search(corpus, "orchard planning", { weights })) {
        const b = hit.scoreBreakdown!, sum = weights.keyword + weights.vector + weights.hierarchy;
        expect(hit.score).toBeCloseTo(sum ? (b.keyword * weights.keyword + b.vector * weights.vector + b.hierarchy * weights.hierarchy) / sum :
          (b.keyword + b.vector + b.hierarchy) / 3, 12);
      }
    }
  });

  it("uses BM25 term saturation and document length normalization", () => {
    const entries = [page("short.md", "", "orchard"), page("long.md", "", "orchard orchard noise noise")];
    const hits = search(entries, "orchard", { mode: "keyword" });
    const idf = Math.log(1 + 0.5 / 2.5), average = 2.5;
    const short = idf * 2.5 / (1 + 1.5 * (0.25 + 0.75 / average));
    const long = idf * 2 * 2.5 / (2 + 1.5 * (0.25 + 0.75 * 4 / average));
    expect(hits.find(hit => hit.path === "short.md")!.score).toBeCloseTo(short / Math.max(short, long));
    expect(hits.find(hit => hit.path === "long.md")!.score).toBeCloseTo(long / Math.max(short, long));
  });

  it("caps top-K and resolves ties by path", () => {
    const entries = ["c", "a", "b"].map(name => page(`${name}.md`, "Orchard", "Orchard"));
    expect(search(entries, "orchard", { topK: 2 }).map(hit => hit.path)).toEqual(["a.md", "b.md"]);
    expect(search(entries, "orchard", { topK: 1 })).toHaveLength(1);
  });

  it("records the exact rerank delta and reranks before applying top-K", () => {
    const entries = [page("a.md", "Notes", "orchard noise planning"), page("z.md", "orchard planning", "orchard planning")];
    const plain = search(entries, "orchard planning", { mode: "hierarchy" });
    const ranked = search(entries, "orchard planning", { mode: "hierarchy", rerank: true });
    for (const hit of ranked) {
      const before = plain.find(item => item.path === hit.path)!;
      expect(hit.scoreBreakdown!.reranked).toBe(true);
      expect(hit.score - before.score).toBeCloseTo(hit.scoreBreakdown!.rerank, 12);
    }
    expect(ranked.find(hit => hit.path === "z.md")!.scoreBreakdown!.rerank).toBeCloseTo(0.3);
    expect(ranked.find(hit => hit.path === "a.md")!.scoreBreakdown!.rerank).toBeCloseTo(0.1);
    expect(search(entries, "orchard planning", { mode: "hierarchy", rerank: true, topK: 1 })).toEqual(ranked.slice(0, 1));
    const tied = [page("a.md", "Notes", "orchard noise planning"), page("z.md", "Notes", "orchard planning")];
    expect(search(tied, "orchard planning", { mode: "hierarchy", topK: 1 })[0].path).toBe("a.md");
    expect(search(tied, "orchard planning", { mode: "hierarchy", topK: 1, rerank: true })[0].path).toBe("z.md");
  });

  it.each(modes)("finds English and Korean with Unicode normalization in %s", mode => {
    const entries = [page("한국어.md", "메모리 검색", "한국어 메모리 검색을 지원합니다."), page("english.md", "Memory retrieval", "Offline memory retrieval works.")];
    expect(search(entries, "메모리".normalize("NFD"), { mode })[0].path).toBe("한국어.md");
    expect(search(entries, "ＭＥＭＯＲＹ", { mode })[0].path).toBe("english.md");
  });

  it("finds subword matches locally without exact BM25 terms", () => {
    const entries = [page("one.md", "", "planning 검색합니다")];
    expect(search(entries, "plannings", { mode: "keyword" })).toEqual([]);
    expect(search(entries, "plannings", { mode: "vector" })[0].score).toBeGreaterThan(0);
    expect(search(entries, "검색합니까", { mode: "vector" })[0].score).toBeGreaterThan(0);
  });

  it("does not treat subwords or the title/body boundary as an exact phrase when reranking", () => {
    const partial = search([page("one.md", "", "cart")], "art", { mode: "vector", rerank: true });
    expect(partial[0].scoreBreakdown!.rerank).toBe(0);
    const boundary = search([page("one.md", "orchard", "planning")], "orchard planning", { rerank: true });
    expect(boundary[0].scoreBreakdown!.rerank).toBeCloseTo(0.14); // Title coverage + multi-term coverage only.
  });

  it.each(modes)("excludes unrelated pages, empty queries and punctuation in %s", mode => {
    for (const query of ["", "   ", "!?!", "quokkazebra"]) expect(search(corpus, query, { mode, rerank: true })).toEqual([]);
    expect(search([], "orchard", { mode })).toEqual([]);
  });

  it("respects layer filtering, including empty layers", () => {
    const hits = searchEntriesWithRetrieval(corpus, "orchard", "custom-notes", config(), { layer: "xltm" });
    expect(hits).toHaveLength(1); expect(hits[0]).toMatchObject({ layer: "xltm", system: "custom-notes" });
    expect(searchEntriesWithRetrieval(corpus, "orchard", "custom-notes", config(), { layer: "stm" })).toEqual([]);
  });

  it("selects the best matching body line and keeps a long excerpt centered on the match", () => {
    const content = `# Notes\n\norchard\n${"filler ".repeat(90)}orchard planning details${" padding".repeat(70)}`;
    const hit = search([page("notes.md", "Notes", content)], "orchard planning")[0];
    expect(hit.line).toBe(4); expect(hit.excerpt).toContain("orchard planning"); expect(hit.excerpt.length).toBeLessThanOrEqual(262);
    const fuzzy = search([page("notes.md", "Notes", `# Notes\n${"filler ".repeat(90)}planning`) ], "plannings", { mode: "vector" })[0];
    expect(fuzzy.line).toBe(2); expect(fuzzy.excerpt).toContain("planning"); expect(fuzzy.excerpt.length).toBeLessThanOrEqual(262);
  });

  it("orders layer authority and uses path and heading alignment only for relevant pages", () => {
    const layers: MemoryLayer[] = ["daily", "wiki", "stm", "mtm", "ltm", "xltm"];
    const hits = search(layers.map(layer => page(`${layer}.md`, "Notes", "orchard", layer)), "orchard", { mode: "hierarchy" });
    expect(hits.map(hit => hit.layer)).toEqual([...layers].reverse());
    const structural = search([page("orchard.md", "Notes", "No body match"), page("heading.md", "Notes", "## Orchard"), page("unrelated.md", "Notes", "Basalt", "xltm")], "orchard", { mode: "hierarchy" });
    expect(structural.map(hit => hit.path).sort()).toEqual(["heading.md", "orchard.md"]);
    expect(structural.find(hit => hit.path === "orchard.md")!.scoreBreakdown!.matchedTerms).toEqual(["orchard"]);
  });

  it("walks wiki links, relative Markdown links and backlinks without duplicate or external-link boosts", () => {
    const entries = [page("folder/a.md", "Orchard", "orchard [[folder/b|B]]"),
      page("folder/b.md", "Orchard", "orchard [see](../c.md#heading)"), page("c.md", "Orchard", "orchard"),
      page("isolated.md", "Orchard", "orchard [web](https://example.com/c.md)")];
    const hits = search(entries, "orchard", { mode: "hierarchy" });
    expect(hits[0].path).toBe("folder/b.md");
    expect(hits.find(hit => hit.path === "c.md")!.score).toBeGreaterThan(hits.find(hit => hit.path === "isolated.md")!.score);
    const duplicated = structuredClone(entries); duplicated[0].content += " [[folder/b]] [[folder/a]]";
    expect(search(duplicated, "orchard", { mode: "hierarchy" }).map(hit => hit.score)).toEqual(hits.map(hit => hit.score));
    expect(search([...entries].reverse(), "orchard", { mode: "hierarchy" })).toEqual(hits);
  });

  it.each(["memory-forest", "llm-wiki", "custom-notes"])("retrieves through MemoryHub from %s pages in every mode", async kind => {
    const dir = await mkdtemp(join(tmpdir(), "solum-retrieval-"));
    try {
      const hub = new MemoryHub(dir); await hub.init();
      const custom = new MarkdownFolderMemoryPlugin({ id: "custom-notes", name: "Custom", description: "", version: "1.0.0",
        rootDir: join(dir, "custom"), templateKind: "markdown-folder", createdAt: "2026-12-28T00:00:00Z" });
      await custom.init(); hub.registerAdapter(custom); await hub.switchSystem(kind);
      await hub.importEntries([page("04-stm/retrieval.md", "Retrieval proof", "# Retrieval proof\n\norchard 메모리 planning", "stm")], "test");
      for (const mode of modes) {
        const hits = await hub.searchWithRetrieval("orchard 메모리", config({ mode }));
        expect(hits.length).toBeGreaterThan(0);
        expect(hits[0]).toMatchObject({ system: kind, scoreBreakdown: { mode, matchedTerms: ["orchard", "메모리"] } });
      }
    } finally { await rm(dir, { recursive: true, force: true }); }
  });
});
