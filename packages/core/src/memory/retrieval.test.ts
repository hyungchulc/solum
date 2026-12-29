import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { OneDb } from "../db/oneDb.js";
import { MemoryHub } from "./memoryHub.js";
import { retrieve, type RetrievalOptions } from "./retrieval.js";
import { VectorIndex, type Embed } from "./vectors.js";

const page = (path: string, content: string, title = "Page") => ({ path, title, content });
const options = (more: Partial<RetrievalOptions> = {}): RetrievalOptions =>
  ({ mode: "hybrid", weights: { keyword: 60, vector: 40, hierarchy: 20 }, rerank: false, ...more });
const similar = (scores: Record<string, number>) => async () =>
  new Map(Object.entries(scores).map(([path, similarity]) => [path, { similarity, line: 1, start: 0, end: 5 }]));

const pages = [
  page("words.md", "# Notes\nThe boat boat boat"),
  page("meaning.md", "# Sea\nA vessel under sail"),
  page("boat/hull.md", "# Hull\nMade of oak\nSee [[Rope]] and [the keel](../parts/keel.md)"),
  page("parts/keel.md", "# Keel\nLead"),
  page("rope.md", "# Rope\nHemp"),
  page("other.md", "# Other\nNothing here"),
];
const paths = async (query: string, more: Partial<RetrievalOptions>, limit = 20) =>
  (await retrieve(query, pages, options(more), limit)).map((hit) => hit.page.path);
const meaning = similar({ "words.md": 0.5, "meaning.md": 0.9, "boat/hull.md": 0.3, "parts/keel.md": 0.3, "rope.md": 0.3, "other.md": 0.3 });

describe("retrieve", () => {
  it("answers each mode from its own evidence", async () => {
    expect(await paths("boat", { mode: "keyword", similar: meaning })).toEqual(["words.md", "boat/hull.md"]);
    expect(await paths("boat", { mode: "vector", similar: meaning })).toEqual(["meaning.md", "words.md"]);
    expect(await paths("boat", { mode: "hierarchy", similar: meaning })).toEqual(["boat/hull.md", "parts/keel.md", "rope.md"]);
    expect((await paths("boat", { similar: meaning })).sort()).toEqual(["boat/hull.md", "meaning.md", "parts/keel.md", "rope.md", "words.md"]);
    expect(await paths("zebra", { mode: "keyword" })).toEqual([]);
  });

  it("follows the weights, shows what each part says and stops at the limit", async () => {
    const first = async (keyword: number, vector: number, hierarchy: number) =>
      (await paths("boat", { similar: meaning, weights: { keyword, vector, hierarchy } }, 1));
    expect([await first(100, 0, 0), await first(0, 100, 0), await first(0, 0, 100)]).toEqual([["words.md"], ["meaning.md"], ["boat/hull.md"]]);
    // All at zero says nothing, so all count the same.
    expect(await paths("boat", { similar: meaning, weights: { keyword: 0, vector: 0, hierarchy: 0 } }, 2)).toHaveLength(2);
    const [hit] = await retrieve("boat", pages, options({ similar: meaning, rerank: true }), 1);
    expect(hit).toMatchObject({ page: { path: "words.md" }, line: 1, scores: { keyword: 1, vector: expect.closeTo(0.333, 2), hierarchy: 0, rerank: 1 } });
  });

  it("keeps pages that are equally similar, and drops those that are not similar at all", async () => {
    const three = pages.slice(0, 3);
    const scores = async (...values: number[]) => {
      const similarity = similar(Object.fromEntries(three.map(({ path }, i) => [path, values[i]!])));
      return Object.fromEntries((await retrieve("zebra", three, options({ mode: "vector", similar: similarity }), 9)).map((hit) => [hit.page.path, hit.score]));
    };
    expect(await scores(1, 1, 1)).toEqual({ "words.md": 1, "meaning.md": 1, "boat/hull.md": 1 });
    expect(await scores(0.8, 0.79, 0.78)).toEqual({ "words.md": 1, "meaning.md": 0.9, "boat/hull.md": 0.8 });
    expect(await scores(0.9, 0.4, 0.4)).toEqual({ "words.md": 1 });
    expect(await scores(0.05, 0.04, -0.2)).toEqual({});
  });

  it("goes by words when meaning is not available, also when only meaning was asked for", async () => {
    for (const none of [undefined, async () => null]) {
      expect((await paths("boat", { mode: "vector", similar: none }))[0]).toBe("words.md");
      expect((await retrieve("boat", pages, options({ similar: none }), 1))[0]!.scores).toEqual({ keyword: 1, hierarchy: 0 });
    }
  });

  it("follows a link in a table", async () => {
    const found = await retrieve("boat", [page("boat.md", "| a |\n| --- |\n| [[Rope\\|r]] [[Sail#Cloth\\|s]] |"), page("rope.md", "Hemp"), page("sail.md", "Linen")], options({ mode: "hierarchy" }), 5);
    expect(found.map((hit) => hit.page.path)).toEqual(["boat.md", "rope.md", "sail.md"]);
  });

  it("prefers words that stand together when it ranks again", async () => {
    const apart = page("apart.md", "red\n\n\n\nkite");
    const together = page("together.md", `a red kite\n${"filler ".repeat(3)}`);
    const order = async (rerank: boolean) =>
      (await retrieve("red kite", [apart, together, page("x.md", "y")], options({ mode: "keyword", rerank }), 5)).map((hit) => hit.page.path);
    expect([await order(false), await order(true)]).toEqual([["apart.md", "together.md"], ["together.md", "apart.md"]]);
  });
});

describe("VectorIndex", () => {
  let dir: string;
  let db: OneDb;
  let texts: string[];
  /** Stands in for a model: texts about boats point one way, all others another way. */
  const embed: Embed = async (_model, asked) => {
    texts.push(...asked);
    return asked.map((text) => (/boat|vessel|보트/.test(text) ? [3, 1] : [0, 2]));
  };

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "solum-vectors-"));
    db = new OneDb({ workspaceDir: dir });
    texts = [];
  });

  afterEach(() => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const stored = () => db.sqlite.prepare("SELECT COUNT(DISTINCT page_hash) AS n FROM memory_vectors").get()!.n;

  it("asks for each page once, again when it changes, and keeps nothing of a page that is gone", async () => {
    const index = new VectorIndex(db, embed);
    const found = await index.similar("llm-wiki", "m", "보트", pages);
    expect(found!.get("meaning.md")).toEqual({ similarity: expect.closeTo(1, 5), line: 1, start: 6, end: 25 });
    expect(found!.get("other.md")!.similarity).toBeCloseTo(0.316, 2);
    expect(index.status()).toEqual({ model: "m", ready: 6, total: 6 });
    expect(texts).toHaveLength(7);

    texts = [];
    const changed = [page("words.md", "Changed"), ...pages.slice(1, 5)];
    await new VectorIndex(db, embed).similar("llm-wiki", "m", "보트", changed);
    expect(texts).toEqual(["보트", "Page\nChanged\n"]);
    expect(stored()).toBe(5);
    await index.similar("llm-wiki", "other", "보트", changed);
    expect(db.sqlite.prepare("SELECT DISTINCT model FROM memory_vectors").all()).toHaveLength(1);
    index.clear();
    expect(stored()).toBe(0);
  });

  it("points at the passage of a long page, and starts over when a model returns another size", async () => {
    const long = page("long.md", `${"Dry land.\n".repeat(300)}Then the boat came.`);
    const index = new VectorIndex(db, embed);
    const line = (await index.similar("llm-wiki", "m", "boat", [long]))!.get("long.md")!.line;
    expect(line).toBeGreaterThan(200);
    // One long line, with the passage at its end.
    const row = page("row.md", `${"Dry land without any water. ".repeat(150)}A vessel under sail.`);
    const hit = async (mode: "vector" | "hybrid", query: string) => (await retrieve(query, [row, page("x.md", "Lunch"), page("y.md", "Dinner")],
      options({ mode, similar: (_, all) => index.similar("llm-wiki", "m", "boat", all) }), 1))[0]!;
    for (const mode of ["vector", "hybrid"] as const) {
      expect(await hit(mode, "boat")).toMatchObject({ page: row, line: 0, passage: expect.stringMatching(/^[^]{0,600}A vessel under sail\.$/) });
    }
    // A word of the query elsewhere on the page does not take the place of the passage.
    expect((await hit("vector", "land boat")).passage).toContain("vessel");
    const wider = new VectorIndex(db, async (_model, asked) => asked.map(() => [1, 2, 3]));
    expect((await wider.similar("llm-wiki", "m", "boat", [long]))!.get("long.md")!.similarity).toBeCloseTo(1, 5);
  });

  it("does not wait long for a slow model, and says why it could not compare", async () => {
    let release!: () => void;
    const slow = new Promise<void>((done) => { release = done; });
    const index = new VectorIndex(db, async (model, asked) => {
      if (asked[0] !== "boat") await slow;
      return embed(model, asked);
    });
    const start = Date.now();
    expect(await index.similar("llm-wiki", "m", "boat", pages)).toBeNull();
    expect(Date.now() - start).toBeLessThan(4000);
    expect(index.status()).toEqual({ model: "m", ready: 0, total: 6 });
    release();
    expect((await index.similar("llm-wiki", "m", "boat", pages))!.size).toBe(6);

    const broken = new VectorIndex(db, async () => { throw new Error("Ollama is not running."); });
    expect(await broken.similar("llm-wiki", "m", "boat", pages)).toBeNull();
    expect(broken.status()).toMatchObject({ problem: "Ollama is not running." });
  });

  it("stores nothing more once the user has switched it off", async () => {
    let on = true;
    const index = new VectorIndex(db, async (model, asked) => {
      if (asked[0] !== "boat") { on = false; index.clear(); }
      return embed(model, asked);
    }, () => on);
    const long = page("long.md", "Dry land without any water.\n".repeat(1500));
    expect(await index.similar("llm-wiki", "m", "boat", [long])).toBeNull();
    expect(stored()).toBe(0);
    // The query and the batch that was on its way, of more than sixty passages.
    expect(texts).toHaveLength(1 + 16);
  });

  it("serves the memory in use, with layers and the user's limit", async () => {
    const index = new VectorIndex(db, embed);
    const hub = new MemoryHub(dir);
    await hub.init();
    await hub.importEntries([
      { path: "02-ltm/sea.md", layer: "ltm", content: "# Sea\n\nA vessel under sail", title: "", updatedAt: "" },
      { path: "03-mtm/plan.md", layer: "mtm", content: "# Plan\n\nPaint the boat", title: "", updatedAt: "" },
    ], "user");
    hub.retrieval = (kind) => ({ ...options({ similar: (query, all) => index.similar(kind, "m", query, all) }), limit: 1 });
    expect(await hub.search("boat")).toMatchObject([{ path: "03-mtm/plan.md", line: 3, excerpt: "Paint the boat", scores: { keyword: 1, vector: 1 } }]);
    expect(await hub.search("boat", { limit: 5, layer: "ltm" })).toMatchObject([{ path: "02-ltm/sea.md", layer: "ltm", scores: { keyword: 0 } }]);
  });
});
