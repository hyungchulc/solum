import { chmodSync, chownSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import fsPromises from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MemoryAdapter, MemoryLayer, MemorySystemKind, ProvenanceTag } from "../types.js";
import { LlmWikiAdapter } from "./llmWiki.js";
import { MemoryForestAdapter, pageHash } from "./memoryForest.js";
import { MemoryHub } from "./memoryHub.js";

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "solum-memory-"));
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

type Target = Pick<MemoryAdapter, "status" | "proposeWrite">;

async function propose(target: Target, path: string, layer: MemoryLayer, content: string,
  options: { provenance?: ProvenanceTag; mode?: "append" | "replace" } = {}) {
  return target.proposeWrite({
    path, layer, content, mode: options.mode, provenance: options.provenance ?? "user_direct",
    baseRevision: (await target.status()).currentRevision, authorModel: "test-model", evidenceRefs: [],
  });
}

describe("MemoryForestAdapter", () => {
  let root: string;
  let forest: MemoryForestAdapter;

  beforeEach(async () => {
    root = join(dir, "forest");
    forest = new MemoryForestAdapter(root);
    await forest.init();
  });

  const file = (path: string) => join(root, path);

  it("creates and seeds every layer once", async () => {
    for (const folder of ["01-xltm", "02-ltm", "03-mtm", "04-stm", "05-daily"]) {
      expect(existsSync(file(folder))).toBe(true);
    }
    const initial = await forest.status();
    expect(initial).toEqual({
      kind: "memory-forest", rootDir: root, fileCount: 2, pendingProposals: 0, currentRevision: "0",
      about: { search: "solum", pages: "edit", links: true, copy: true, keeps: "until-changed", outside: "nothing" },
    });

    writeFileSync(file("01-xltm/index.md"), "# Mine\n");
    await forest.init();
    expect(await forest.status()).toEqual(initial);
    expect(readFileSync(file("01-xltm/index.md"), "utf8")).toBe("# Mine\n");
  });

  it("takes no title from a comment in a block of code", async () => {
    await propose(forest, "04-stm/setup.md", "stm", "Run this:\n\n```sh\n# install it first\nnpm i\n```\n", { mode: "replace" });
    await propose(forest, "04-stm/named.md", "stm", "~~~\n# not this\n~~~\n\n# The `solumd` server \n", { mode: "replace" });
    const wiki = new LlmWikiAdapter(join(dir, "wiki"));
    await wiki.init();
    await propose(wiki, "topics/setup.md", "wiki", "```sh\n# install it first\n```\n", { mode: "replace" });
    await wiki.commitWrite((await wiki.listProposals())[0]!.id, "owner", "user_direct");
    const titles = Object.fromEntries((await forest.outlines()).map(({ path, title }) => [path, title]));
    expect(titles).toMatchObject({ "04-stm/setup.md": "setup", "04-stm/named.md": "The `solumd` server" });
    expect((await wiki.read("index.md")).content).toContain("[topics/setup](topics/setup.md)");
  });

  it("keeps the texts of earlier saves apart, so that saving a page often stays quick", async () => {
    const state = () => readFileSync(file(".solum-meta/state.json"), "utf8");
    const day = "05-daily/2030-01-01.md", save = (i: number) => propose(forest, day, "daily", `# Day\n\n- 2030-01-01 line ${i} ${"x".repeat(10_000)}\n`, { mode: "replace" });
    for (let i = 0; i < 20; i++) await save(i);
    const waiting = await propose(forest, "02-ltm/a.md", "ltm", "# Waits\n"), refused = await propose(forest, "02-ltm/b.md", "ltm", "# Not this\n");
    await forest.rejectWrite(refused.id, "user_direct");
    expect(state().length).toBeLessThan(20_000);
    expect((await forest.listProposals()).find(({ id }) => id === waiting.id)!.content).toBe("# Waits\n");
    // What an earlier version of Solum has kept is read as it is, and moved with the next save.
    const old = JSON.parse(state()) as { proposals: { id: string; content: string; authorModel: string }[] };
    old.proposals[19]!.content = readFileSync(file(day), "utf8");
    old.proposals[19]!.authorModel = "earlier";
    rmSync(file(".solum-meta/texts"), { recursive: true });
    writeFileSync(file(".solum-meta/state.json"), JSON.stringify(old));
    const by = async () => (await forest.timeline({ author: "earlier" })).map(({ excerpt }) => excerpt.slice(0, 20));
    const before = await by();
    expect(before.at(-1)).toMatch(/line 19/);
    await propose(forest, "04-stm/x.md", "stm", "x");
    expect(state().length).toBeLessThan(20_000);
    expect(await by()).toEqual(before);
    // Undo goes by the revisions.
    await forest.rollback((await forest.listProposals())[19]!.revisionId!, "owner", "user_direct");
    expect(readFileSync(file(day), "utf8")).toContain("line 18");
  });

  it("names the first daily note by the local day", async () => {
    vi.stubEnv("TZ", "Asia/Seoul");
    // Half past eight in the morning of the 30th in Seoul.
    vi.useFakeTimers({ now: Date.UTC(2026, 11, 29, 23, 30), toFake: ["Date"] });
    try {
      await new MemoryForestAdapter(join(dir, "seoul")).init();
    } finally {
      vi.useRealTimers();
      vi.unstubAllEnvs();
    }
    expect(readdirSync(join(dir, "seoul", "05-daily"))).toEqual(["2026-12-30.md"]);
  });

  // Windows has no such names.
  it.skipIf(process.platform === "win32")("goes on without a page or folder whose name it does not take, such as 10/3 in the Finder", async () => {
    writeFileSync(file("04-stm/plan.md"), "# Plan\nheron\n");
    writeFileSync(file("04-stm/회의 10:3.md"), "# 회의\nheron\n");
    mkdirSync(file("04-stm/etc."));
    writeFileSync(file("04-stm/etc./more.md"), "# More\nheron\n");
    expect((await forest.search("heron")).map(({ path }) => path)).toEqual(["04-stm/plan.md"]);
    expect((await forest.outlines()).map(({ path }) => path)).toContain("04-stm/plan.md");
    expect((await forest.exportEntries()).map(({ path }) => path)).toContain("04-stm/plan.md");
    expect((await forest.timeline()).length).toBe(1);
    expect(readFileSync(file("04-stm/회의 10:3.md"), "utf8")).toBe("# 회의\nheron\n");
  });

  describe("in a memory that is searched again and again", () => {
    const words = { mode: "hybrid" as const, weights: { keyword: 1, vector: 0, hierarchy: 1 }, rerank: true };
    const later = (ms: number) => vi.advanceTimersByTime(ms);
    /** The pages that were read from the disk since the last time. */
    let read: () => string[];

    beforeEach(() => {
      // A page that changed just now is read again, so these are some time old.
      vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"], now: Date.now() + 60_000 });
      for (let i = 0; i < 40; i++) writeFileSync(file(`03-mtm/page-${i}.md`), `# Page ${i}\n\nheron${i}end 2026-03-0${i % 9 + 1}\n`);
      const load = vi.spyOn(forest as unknown as { load: (path: string) => Promise<string | null> }, "load");
      read = () => load.mock.calls.splice(0).map(([path]) => path).filter((path) => !path.startsWith(".solum-meta")).sort();
    });
    afterEach(() => { vi.useRealTimers(); });

    const found = async (query: string) => (await forest.search(query, { retrieval: words })).map(({ path }) => path);

    it("reads each page once, for searches and the timeline alike", async () => {
      expect(await found("heron7end")).toEqual(["03-mtm/page-7.md"]);
      expect(read()).toHaveLength(42);
      expect(await found("heron8end")).toEqual(["03-mtm/page-8.md"]);
      expect((await forest.search("heron9end", { layer: "mtm" }))[0]).toMatchObject({ path: "03-mtm/page-9.md", excerpt: "heron9end 2026-03-01" });
      expect(await forest.timeline({ subject: "heron9end" })).toMatchObject([{ path: "03-mtm/page-9.md", date: "2026-03-01" }]);
      expect(read()).toEqual([]);
    });

    it("reads a page that was changed in any way, and shows none that is gone", async () => {
      await found("heron");
      const path = file("03-mtm/page-1.md"), { atime, mtime } = statSync(path);
      writeFileSync(path, readFileSync(path, "utf8").replace("heron1end", "egret1end"));
      // As long as before and with the time from before, as after a copy that keeps times.
      utimesSync(path, atime, mtime);
      renameSync(file("03-mtm/page-3.md"), file("03-mtm/page-2.md"));
      rmSync(file("03-mtm/page-4.md"));
      writeFileSync(file("02-ltm/new.md"), "# New\n\negret1end\n");
      later(60_000);
      read();
      expect((await found("egret1end")).sort()).toEqual(["02-ltm/new.md", "03-mtm/page-1.md"]);
      expect(read()).toEqual(["02-ltm/new.md", "03-mtm/page-1.md", "03-mtm/page-2.md"]);
      for (const gone of ["heron1end", "heron2end", "heron4end"]) expect(await found(gone)).toEqual([]);
      expect(await found("heron3end")).toEqual(["03-mtm/page-2.md"]);
      expect(await forest.timeline({ subject: "heron4end" })).toEqual([]);
    });

    it("looks at a folder once for all its pages that it looks at together, and at each page once", async () => {
      await found("heron");
      const looked = new Map<string, number>(), { lstat } = fsPromises;
      fsPromises.lstat = ((path: string, options: object) => { looked.set(path, (looked.get(path) ?? 0) + 1); return lstat(path, options); }) as typeof lstat;
      syncBuiltinESMExports();
      try {
        expect(await found("heron7end")).toEqual(["03-mtm/page-7.md"]);
      } finally { fsPromises.lstat = lstat; syncBuiltinESMExports(); }
      expect(looked.get(file("03-mtm"))).toBeLessThanOrEqual(2);
      for (let i = 0; i < 40; i++) if (i !== 7) expect(looked.get(file(`03-mtm/page-${i}.md`))).toBe(1);
    });

    it("trusts no time of a page that changed in the last two seconds", async () => {
      vi.setSystemTime(statSync(file("03-mtm/page-0.md")).ctimeMs + 500);
      await found("heron0end");
      read();
      await found("heron0end");
      expect(read()).toContain("03-mtm/page-0.md");
    });

    it("does not follow a link that has taken the place of a page or a folder", async () => {
      await found("heron");
      const outside = join(dir, "outside");
      mkdirSync(outside);
      for (const name of ["page-5.md", "secret.md"]) writeFileSync(join(outside, name), "# Secret\n\nheron5end\n");
      rmSync(file("03-mtm/page-5.md"));
      symlinkSync(join(outside, "page-5.md"), file("03-mtm/page-5.md"));
      expect(await found("heron5end")).toEqual([]);
      rmSync(file("03-mtm"), { recursive: true });
      symlinkSync(outside, file("03-mtm"));
      expect(await found("heron5end")).toEqual([]);
    });

    it("keeps the pages of one memory apart from those of another, and forgets them when nobody searches", async () => {
      const other = new MemoryForestAdapter(join(dir, "other"));
      await other.init();
      writeFileSync(join(dir, "other/03-mtm/page-1.md"), "# Other\n\nstork1end\n");
      expect(await found("heron1end")).toEqual(["03-mtm/page-1.md"]);
      expect((await other.search("stork1end")).map(({ title }) => title)).toEqual(["Other"]);
      expect(await other.search("heron1end")).toEqual([]);
      expect(await found("stork1end")).toEqual([]);

      const { kept } = forest as unknown as { kept: Map<string, unknown> };
      expect(kept.size).toBe(42);
      const { revisionId } = await forest.proposeWrite({ path: "04-stm/note.md", layer: "stm", content: "crane", provenance: "user_direct", seen: "missing", baseRevision: "", authorModel: "me", evidenceRefs: [] });
      later(60_000);
      expect(await found("crane")).toEqual(["04-stm/note.md"]);
      expect(kept.has("04-stm/note.md")).toBe(true);
      // Taking the page back takes its text out of here at once.
      await forest.rollback(revisionId!, "me", "user_direct");
      expect(kept.has("04-stm/note.md")).toBe(false);
      later(31 * 60_000);
      expect(kept.size).toBe(0);
      expect(await found("heron1end")).toEqual(["03-mtm/page-1.md"]);
    });
  });

  it("keeps its pages in reach when its own list was damaged, and keeps the damaged file", async () => {
    const state = file(".solum-meta/state.json");
    writeFileSync(file("04-stm/kim.md"), "# Kim\n\nkimchi\n");
    // Empty, cut off, and something else.
    for (const [index, damaged] of ["", readFileSync(state, "utf8").slice(0, 20), "null", "[]"].entries()) {
      await propose(forest, "02-ltm/rules.md", "ltm", "- waits\n");
      const { currentRevision } = await forest.status();
      writeFileSync(state, damaged);
      await expect(forest.status()).rejects.toThrow();
      const next = new MemoryForestAdapter(root);
      await next.init();
      expect(await next.status()).toMatchObject({ fileCount: 3, pendingProposals: 0 });
      // What an agent knows from before must not fit by chance.
      expect((await next.status()).currentRevision).not.toBe(currentRevision);
      expect((await next.search("kimchi")).map(({ path }) => path)).toEqual(["04-stm/kim.md"]);
      const kept = await next.damagedStates();
      expect(kept).toHaveLength(index + 1);
      expect(kept.map(({ file }) => readFileSync(file, "utf8"))).toContain(damaged);
      expect(kept.every(({ at }) => Math.abs(Date.now() - Date.parse(at)) < 60_000)).toBe(true);
      await new Promise((resolve) => setTimeout(resolve, 2));
    }
    // One that is fine stays, and so does what waits in it.
    await propose(forest, "02-ltm/rules.md", "ltm", "- waits\n");
    await new MemoryForestAdapter(root).init();
    expect((await forest.status()).pendingProposals).toBe(1);
    expect(await forest.damagedStates()).toHaveLength(4);
  });

  it("searches and shows the timeline when what a page was before is damaged", async () => {
    const { revisionId } = await propose(forest, "04-stm/kim.md", "stm", "# Kim\n\n2026-12-20 kimchi\n", { mode: "replace" });
    for (const damaged of ["", '{"path":"04-stm/ki']) {
      writeFileSync(file(`.solum-meta/revisions/${revisionId}.json`), damaged);
      expect(await forest.search("kimchi")).toMatchObject([{ path: "04-stm/kim.md", authors: [""] }]);
      expect(await forest.timeline({ since: "2026-12-20", until: "2026-12-20" })).toMatchObject([{ path: "04-stm/kim.md" }]);
      await expect(forest.rollback(revisionId!, "user", "user_direct")).rejects.toThrow("Unknown revision");
    }
  });

  it("requires initialization", async () => {
    await expect(new MemoryForestAdapter(join(dir, "new")).status()).rejects.toThrow("not initialized");
  });

  it("searches with line numbers, ranking, layer filters and limits", async () => {
    await propose(forest, "04-stm/alpha.md", "stm", "# Alpha\n\nzebrafish and quokka sighting\n");
    await propose(forest, "05-daily/2001-01-01.md", "daily", "# Day\n\nzebrafish only\n");

    const hits = await forest.search("Zebrafish quokka");
    expect(hits.map(hit => hit.path)).toEqual(["04-stm/alpha.md", "05-daily/2001-01-01.md"]);
    expect(hits[0]).toMatchObject({
      title: "Alpha", layer: "stm", line: 3, excerpt: "zebrafish and quokka sighting", system: "memory-forest",
    });
    expect(hits[0].score).toBeGreaterThan(hits[1].score);
    expect((await forest.search("zebrafish", { layer: "daily" })).map(hit => hit.path))
      .toEqual(["05-daily/2001-01-01.md"]);
    expect(await forest.search("zebrafish", { limit: 1 })).toHaveLength(1);
    expect(await forest.search("nonexistentword")).toEqual([]);
    expect(await forest.search(" !? ")).toEqual([]);
  });

  it("shows the matched word in the excerpt, also after letters that change length or take up two positions", async () => {
    for (const [name, filler, word] of [["dots", "İ ", "heron"], ["han", "𠮷野 ", "鷺沼"], ["decomposed", "가 ".normalize("NFD"), "왜가리"]] as const) {
      writeFileSync(file(`02-ltm/${name}.md`), `# ${name}\n${filler.repeat(250)}${word} ${"end ".repeat(200)}`);
      const [hit] = await forest.search(word);
      expect(hit, name).toMatchObject({ path: `02-ltm/${name}.md`, line: 2, excerpt: expect.stringContaining(word) });
      expect(encodeURIComponent(hit!.excerpt), name).toBeTruthy();
    }
    writeFileSync(file("02-ltm/city.md"), "# İstanbul\nTrip");
    expect((await forest.search("istanbul"))[0]!.path).toBe("02-ltm/city.md");
  });

  it("reads no pages for a search that cannot find anything", async () => {
    rmSync(root, { recursive: true });
    expect(await forest.search("!?")).toEqual([]);
    expect(await forest.search("word", { limit: 0 })).toEqual([]);
    await expect(forest.search("word")).rejects.toThrow("ENOENT");
  });

  it("reads whole pages and line ranges", async () => {
    const { revisionId } = await propose(forest, "04-stm/lines.md", "stm", "one\ntwo\nthree\nfour\n");
    expect(await forest.read("04-stm/lines.md")).toEqual({
      path: "04-stm/lines.md", content: "one\ntwo\nthree\nfour\n", totalLines: 4, revision: revisionId,
    });
    expect((await forest.read("04-stm/lines.md", 2, 3)).content).toBe("two\nthree");
    expect((await forest.read("04-stm/lines.md", 3)).content).toBe("three\nfour");
  });

  it("rejects path traversal for reads and writes", async () => {
    // Real files, so a missing-file error cannot satisfy the test.
    writeFileSync(join(dir, "secret.md"), "secret");
    for (const path of ["../secret.md", "05-daily/../../secret.md", "05-daily/./x.md", "..\\secret.md",
      join(dir, "secret.md")]) {
      await expect(forest.read(path), path).rejects.toThrow("Invalid relative memory path");
      await expect(propose(forest, path, "daily", "x", { mode: "replace" }), path)
        .rejects.toThrow("Invalid relative memory path");
    }
    expect(readFileSync(join(dir, "secret.md"), "utf8")).toBe("secret");
    await expect(forest.read(".solum-meta/state.json")).rejects.toThrow("Invalid memory page path");
  });

  it("lists dated entries in order with filters", async () => {
    await propose(forest, "05-daily/2001-02-03.md", "daily", "# Kickoff\n\nOrchard planning\n");
    await propose(forest, "04-stm/orchard.md", "stm", "# Orchard\n\n- 2001-01-05 bought seeds\n- 2001-03-09 harvest\n");

    const until = "2001-12-31";
    const all = await forest.timeline({ until });
    expect(all.map(entry => [entry.date, entry.path])).toEqual([
      ["2001-01-05", "04-stm/orchard.md"],
      ["2001-02-03", "05-daily/2001-02-03.md"],
      ["2001-03-09", "04-stm/orchard.md"],
    ]);
    expect(all[0]).toMatchObject({ title: "Orchard", layer: "stm", excerpt: "- 2001-01-05 bought seeds" });
    expect((await forest.timeline({ since: "2001-02-01", until })).map(entry => entry.date))
      .toEqual(["2001-02-03", "2001-03-09"]);
    expect((await forest.timeline({ subject: "KICKOFF" })).map(entry => entry.date)).toEqual(["2001-02-03"]);
    writeFileSync(file("04-stm/kiln.md"), "# 가마\n\n- 2001-04-01 유약\n".normalize("NFD"));
    expect((await forest.timeline({ subject: "가마" })).map(entry => entry.date)).toEqual(["2001-04-01"]);
    rmSync(file("04-stm/kiln.md"));
    expect(await forest.timeline({ until, limit: 1 })).toEqual([all[0]]);
    expect(await forest.timeline({ until, limit: 2, newest: true })).toEqual([all[2], all[1]]);
  });

  it("keeps only the newest of very many dated lines, in the same order each time", async () => {
    const day = (n: number) => new Date(Date.UTC(2001, 0, 1 + n)).toISOString().slice(0, 10);
    for (let page = 0; page < 40; page++) {
      const lines = Array.from({ length: 500 }, (_, i) => `- ${day((i * 37 + page) % 900)} p${page} l${i}`);
      writeFileSync(file(`04-stm/p${String(page).padStart(2, "0")}.md`), ["# P", "- 2001-02-31 no such day", ...lines].join("\n"));
    }
    const window = { since: "2001-01-01", until: "2003-12-31" };
    const all = (await forest.timeline(window)).filter(({ path }) => path.startsWith("04-stm/p"));
    expect(all).toHaveLength(20_000);
    const place = new Map(all.map((entry, i) => [entry, i]));
    const sorted = [...all].sort((a, b) => b.date.localeCompare(a.date) || a.path.localeCompare(b.path) || place.get(a)! - place.get(b)!);
    expect(await forest.timeline({ ...window, newest: true, limit: 120 })).toEqual(sorted.slice(0, 120));
    expect(await forest.timeline({ ...window, newest: true, limit: 0 })).toEqual([]);
    expect(await forest.timeline({ ...window, newest: true, limit: 5, signal: AbortSignal.abort() })).toEqual([]);
  });

  it.each([
    ["daily", "05-daily/2001-01-01.md"],
    ["stm", "04-stm/note.md"],
  ] as const)("auto-commits user_direct writes to %s", async (layer, path) => {
    const proposal = await propose(forest, path, layer, "first");
    expect(proposal).toMatchObject({ status: "committed", layer, path, mode: "append", system: "memory-forest" });
    expect(proposal.committedAt).toBeTruthy();
    expect(await forest.status()).toMatchObject({ currentRevision: proposal.revisionId, pendingProposals: 0 });

    await propose(forest, path, layer, "second");
    expect(readFileSync(file(path), "utf8")).toBe("first\nsecond");
  });

  it.each([
    ["ltm", "02-ltm/fact.md", "user_direct"],
    ["xltm", "01-xltm/principle.md", "user_direct"],
    ["stm", "04-stm/clip.md", "web"],
  ] as const)("keeps %s writes to %s from %s pending", async (layer, path, provenance) => {
    const proposal = await propose(forest, path, layer, "content", { provenance });
    expect(proposal.status).toBe("pending");
    expect(proposal.revisionId).toBeUndefined();
    expect(existsSync(file(path))).toBe(false);
    expect(await forest.status()).toMatchObject({ pendingProposals: 1, currentRevision: "0" });
    expect(await forest.listProposals()).toEqual([proposal]);
  });

  it("rejects stale revisions and mismatched layers", async () => {
    const pending = await propose(forest, "02-ltm/fact.md", "ltm", "fact");
    await propose(forest, "04-stm/note.md", "stm", "note");
    await expect(forest.proposeWrite({ ...pending, baseRevision: "0" })).rejects.toThrow("Stale baseRevision");
    await expect(propose(forest, "01-xltm/fact.md", "stm", "fact")).rejects.toThrow("do not match");
  });

  it.each([
    ["ltm", "02-ltm/fact.md"],
    ["xltm", "01-xltm/principle.md"],
  ] as const)("denies untrusted %s commits, then accepts user_direct", async (layer, path) => {
    const { id } = await propose(forest, path, layer, "durable fact");
    for (const tag of ["web", "tool_output", "agent_service"] as const) {
      await expect(forest.commitWrite(id, "agent", tag)).rejects.toThrow("untrusted data");
    }
    expect((await forest.listProposals())[0].status).toBe("pending");
    expect(existsSync(file(path))).toBe(false);

    const result = await forest.commitWrite(id, "owner", "user_direct");
    expect(result.path).toBe(path);
    expect(readFileSync(file(path), "utf8")).toBe("durable fact");
    expect((await forest.listProposals())[0]).toMatchObject({ status: "committed", revisionId: result.revisionId });
    expect(await forest.status()).toMatchObject({ pendingProposals: 0, currentRevision: result.revisionId });
    await expect(forest.commitWrite(id, "owner", "user_direct")).rejects.toThrow("No pending proposal");
  });

  it("never writes over a page that is not UTF-8 text", async () => {
    // "회의" and "김치" as an old Korean Windows writes them, UTF-16, and UTF-8 that ends in the middle of a character.
    const pages = {
      "old.md": Buffer.concat([Buffer.from("# "), Buffer.from([0xc8, 0xb8, 0xc0, 0xc7]), Buffer.from("\n\n"), Buffer.from([0xb1, 0xe8, 0xc4, 0xa1, 0x0a])]),
      "utf16.md": Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from("# 회의\n", "utf16le")]),
      "cut.md": Buffer.from("# 회의\n").subarray(0, 4),
    };
    for (const [name, bytes] of Object.entries(pages)) {
      writeFileSync(file("04-stm/" + name), bytes);
      for (const mode of ["append", "replace"] as const) {
        await expect(propose(forest, "04-stm/" + name, "stm", "- added\n", { mode })).rejects.toThrow(`not saved as UTF-8 text`);
      }
      expect(readFileSync(file("04-stm/" + name)).equals(bytes)).toBe(true);
    }
    // What was asked for before this check was there.
    const { id } = await propose(forest, "02-ltm/rules.md", "ltm", "- added\n");
    writeFileSync(file("02-ltm/rules.md"), pages["old.md"]);
    const state = JSON.parse(readFileSync(file(".solum-meta/state.json"), "utf8"));
    state.baseHashes[id] = pageHash(pages["old.md"].toString("utf8"));
    writeFileSync(file(".solum-meta/state.json"), JSON.stringify(state));
    await expect(forest.commitWrite(id, "user", "user_direct")).rejects.toThrow("not saved as UTF-8 text");
    expect(readFileSync(file("02-ltm/rules.md")).equals(pages["old.md"])).toBe(true);
    expect((await forest.status()).pendingProposals).toBe(1);
  });

  it("saves a page under every name that the disk takes, and says so when a name is too long", async () => {
    // APFS and NTFS count UTF-16 units. Other volumes can cap a component at 255 UTF-8 bytes even on macOS.
    let units = process.platform === "win32";
    if (process.platform === "darwin") {
      try { statSync(file("가".repeat(85) + ".md")); }
      catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        if (code !== "ENOENT" && code !== "ENAMETOOLONG") throw error;
        units = code === "ENOENT";
      }
    }
    const most = "가".repeat(units ? 252 : 84), path = `04-stm/${most}.md`;
    expect(units ? `${most}.md`.length : Buffer.byteLength(`${most}.md`)).toBe(255);
    await propose(forest, path, "stm", "# 긴 이름\n");
    await propose(forest, path, "stm", "- added\n");
    expect(readFileSync(file(path), "utf8")).toBe("# 긴 이름\n- added\n");
    const state = readFileSync(file(".solum-meta/state.json"), "utf8");
    for (const longer of [`04-stm/${most}가.md`, `04-stm/${most}가가가가/page.md`]) {
      await expect(propose(forest, longer, "stm", "x")).rejects.toThrow(`The name “${"가".repeat(30)}…” is too long for a file.`);
      await expect(forest.read(longer)).rejects.toThrow("too long for a file");
    }
    expect(readFileSync(file(".solum-meta/state.json"), "utf8")).toBe(state);
    expect(readdirSync(file("04-stm"))).toEqual([`${most}.md`]);
  });

  // Windows has no file modes, and an administrator reads everything there.
  it.skipIf(process.platform === "win32")("leaves a page that is read-only on the disk as it is, and the rights of every other page", async () => {
    const path = "04-stm/locked.md";
    const { revisionId } = await propose(forest, path, "stm", "mine\n");
    const waiting = await propose(forest, "02-ltm/rules.md", "ltm", "- first\n", { provenance: "user_direct" });
    await forest.commitWrite(waiting.id, "user", "user_direct");
    const later = await propose(forest, "02-ltm/rules.md", "ltm", "- second\n");
    for (const one of [path, "02-ltm/rules.md"]) chmodSync(file(one), 0o444);
    for (const mode of ["append", "replace"] as const) await expect(propose(forest, path, "stm", "x", { mode })).rejects.toThrow(`This page is read-only on the disk, so nothing was changed. To change it, allow that for the file first: ${path}`);
    await expect(forest.commitWrite(later.id, "user", "user_direct")).rejects.toThrow("read-only on the disk");
    await expect(forest.rollback(revisionId!, "user", "user_direct")).rejects.toThrow("read-only on the disk");
    expect([path, "02-ltm/rules.md"].map((one) => [readFileSync(file(one), "utf8"), statSync(file(one)).mode & 0o777])).toEqual([["mine\n", 0o444], ["- first\n", 0o444]]);
    // It was not taken for done: once the file may be changed, the same yes goes through.
    chmodSync(file("02-ltm/rules.md"), 0o664);
    await forest.commitWrite(later.id, "user", "user_direct");
    expect([readFileSync(file("02-ltm/rules.md"), "utf8"), statSync(file("02-ltm/rules.md")).mode & 0o777]).toEqual(["- first\n- second\n", 0o664]);
  });

  // Only root can give a file to any group here.
  it.runIf(process.getuid?.() === 0)("keeps the group of a page", async () => {
    await propose(forest, "04-stm/shared.md", "stm", "a\n");
    chownSync(file("04-stm/shared.md"), 0, 4711); chmodSync(file("04-stm/shared.md"), 0o660);
    await propose(forest, "04-stm/shared.md", "stm", "b\n");
    const { gid, mode } = statSync(file("04-stm/shared.md"));
    expect([gid, mode & 0o777]).toEqual([4711, 0o660]);
  });

  it("finds a page whose name the disk writes in the other way, and makes no second one", async () => {
    // As the Finder writes them. On a Mac both are the same file, on Linux they are not.
    const onDisk = "04-stm/" + "회의 메모.md".normalize("NFD"), asked = "04-stm/회의 메모.md";
    expect(asked).not.toBe(onDisk);
    writeFileSync(file(onDisk), "# 회의\n");
    expect(await forest.read(asked)).toMatchObject({ path: onDisk, content: "# 회의\n" });
    const added = await propose(forest, asked, "stm", "- 다음 주\n");
    expect(added.path).toBe(onDisk);
    expect(readdirSync(file("04-stm"))).toEqual([onDisk.slice(7)]);
    expect(readFileSync(file(onDisk), "utf8")).toBe("# 회의\n- 다음 주\n");
    // Who wrote a line is known by the path of the page.
    expect((await forest.search("다음"))[0]!.authors).toEqual(["test-model"]);
  });

  it("changes a page of Windows Notepad, which marks UTF-8 at its beginning", async () => {
    writeFileSync(file("04-stm/bom.md"), "\ufeff# 회의\r\n");
    await propose(forest, "04-stm/bom.md", "stm", "김치\n");
    expect(readFileSync(file("04-stm/bom.md"), "utf8")).toBe("\ufeff# 회의\r\n김치\n");
  });

  it("rolls back replaced and newly created pages", async () => {
    const path = "04-stm/note.md";
    const created = await propose(forest, path, "stm", "original");
    const replaced = await propose(forest, path, "stm", "changed", { mode: "replace" });

    await expect(forest.rollback(created.revisionId!, "owner", "user_direct")).rejects.toThrow("Page changed");
    const { restoredRevision } = await forest.rollback(replaced.revisionId!, "owner", "user_direct");
    expect(readFileSync(file(path), "utf8")).toBe("original");
    expect((await forest.status()).currentRevision).toBe(restoredRevision);
    expect(restoredRevision).not.toBe(created.revisionId);

    await forest.rollback(created.revisionId!, "owner", "user_direct");
    expect(existsSync(file(path))).toBe(false);
  });

  it("only rolls back known revisions for user_direct", async () => {
    const path = "04-stm/note.md";
    const { revisionId } = await propose(forest, path, "stm", "original");
    for (const tag of ["web", "approved_plan"] as const) {
      await expect(forest.rollback(revisionId!, "agent", tag)).rejects.toThrow("requires user_direct");
    }
    await expect(forest.rollback("../state", "owner", "user_direct")).rejects.toThrow("Invalid revision id");
    await expect(forest.rollback("00000000-0000-0000-0000-000000000000", "owner", "user_direct"))
      .rejects.toThrow("Unknown revision");
    expect(readFileSync(file(path), "utf8")).toBe("original");
  });
});

describe("LlmWikiAdapter", () => {
  let root: string;
  let wiki: LlmWikiAdapter;

  beforeEach(async () => {
    root = join(dir, "wiki");
    wiki = new LlmWikiAdapter(root);
    await wiki.init();
  });

  const text = (path: string) => readFileSync(join(root, path), "utf8");

  it("creates folders, index and log", async () => {
    expect(existsSync(join(root, "entities"))).toBe(true);
    expect(existsSync(join(root, "topics"))).toBe(true);
    expect(text("index.md")).toContain("# LLM Wiki");
    expect(text("log.md")).toBe("# Wiki log\n");
    expect(await wiki.status()).toMatchObject({ kind: "llm-wiki", fileCount: 2, currentRevision: "0" });
  });

  it("updates index.md and log.md on commit and rollback", async () => {
    const path = "entities/ada.md";
    const link = "- [Ada Lovelace](entities/ada.md)";
    const proposal = await propose(wiki, path, "wiki", "# Ada Lovelace\n\nWrote about looms.\n");
    expect(proposal.status).toBe("pending");
    expect(text("index.md")).not.toContain(link);
    expect(text("log.md")).not.toContain(path);

    const { revisionId } = await wiki.commitWrite(proposal.id, "owner", "user_direct");
    expect(text("index.md")).toContain(link);
    expect(text("log.md")).toContain("Committed " + path);

    const topic = await propose(wiki, "topics/looms.md", "wiki", "# Looms\n");
    await wiki.commitWrite(topic.id, "owner", "user_direct");
    expect(text("index.md").split(link)).toHaveLength(2);
    expect(text("index.md")).toContain("- [Looms](topics/looms.md)");

    await wiki.rollback(revisionId, "owner", "user_direct");
    expect(text("index.md")).not.toContain(link);
    expect(text("log.md")).toContain("Restored " + path);
  });

  it("leaves an index that is not UTF-8 text as it is, and the page with it", async () => {
    const index = Buffer.from([0x23, 0x20, 0xc8, 0xb8, 0xc0, 0xc7, 0x0a]);
    writeFileSync(join(root, "index.md"), index);
    await expect(propose(wiki, "topics/04-stm/new.md", "stm", "# New\n")).rejects.toThrow("index.md");
    expect(readFileSync(join(root, "index.md")).equals(index)).toBe(true);
    expect(existsSync(join(root, "topics/04-stm/new.md"))).toBe(false);
  });

  it("finds wiki pages by body text", async () => {
    const { id } = await propose(wiki, "topics/looms.md", "wiki", "# Looms\n\nJacquard punchcards\n");
    expect(await wiki.search("punchcards")).toEqual([]);
    await wiki.commitWrite(id, "owner", "user_direct");
    const hits = await wiki.search("punchcards");
    expect(hits).toHaveLength(1);
    expect(hits[0]).toMatchObject({
      path: "topics/looms.md", title: "Looms", layer: "wiki", line: 3,
      excerpt: "Jacquard punchcards", system: "llm-wiki",
    });
  });
});

describe("MemoryHub", () => {
  let hub: MemoryHub;

  beforeEach(async () => {
    hub = new MemoryHub(join(dir, "workspace"));
    await hub.init();
  });

  it("switches the system that receives calls", async () => {
    expect(hub.activeKind).toBe("memory-forest");
    await propose(hub, "04-stm/note.md", "stm", "zebrafish");
    expect(await hub.search("zebrafish")).toHaveLength(1);

    expect(await hub.switchSystem("llm-wiki")).toMatchObject({ kind: "llm-wiki" });
    expect(hub.activeKind).toBe("llm-wiki");
    expect(hub.rootDir).toBe(join(dir, "workspace", "llm-wiki"));
    expect(await hub.search("zebrafish")).toEqual([]);

    expect(() => hub.switchSystem("other" as MemorySystemKind)).toThrow("Unknown memory system");
    expect(hub.activeKind).toBe("llm-wiki");
    await hub.switchSystem("memory-forest");
    expect(await hub.search("zebrafish")).toHaveLength(1);
  });

  it("connects an existing folder without reseeding it", async () => {
    const root = join(dir, "existing");
    mkdirSync(join(root, "02-ltm"), { recursive: true });
    writeFileSync(join(root, "02-ltm/fact.md"), "# Fact\n\nzebrafish\n");
    await hub.switchSystem("llm-wiki");

    expect(await hub.connectExisting("memory-forest", root)).toMatchObject({
      kind: "memory-forest", rootDir: root, fileCount: 1,
    });
    expect(hub.activeKind).toBe("memory-forest");
    expect(hub.rootDir).toBe(root);
    expect((await hub.search("zebrafish")).map(hit => hit.path)).toEqual(["02-ltm/fact.md"]);
    expect(readFileSync(join(root, "02-ltm/fact.md"), "utf8")).toBe("# Fact\n\nzebrafish\n");
  });

  it("migrates forest entries to a searchable wiki", async () => {
    const pages = [
      { path: "02-ltm/fact.md", layer: "ltm", title: "Fact", content: "# Fact\n\nzebrafish\n" },
      { path: "05-daily/2001-01-01.md", layer: "daily", title: "Day", content: "# Day\n\nquokka\n" },
    ] as const;
    await hub.importEntries(pages.map(page => ({ ...page, updatedAt: "2001-01-01T00:00:00.000Z" })), "test");
    const source = await hub.exportEntries();

    // Both pages plus the two seeded ones.
    expect(await hub.migrate("memory-forest", "llm-wiki", "owner"))
      .toEqual({ migrated: 4, from: "memory-forest", to: "llm-wiki" });
    expect(hub.activeKind).toBe("memory-forest");
    expect(await hub.exportEntries()).toEqual(source);

    await hub.switchSystem("llm-wiki");
    for (const [page, word] of [[pages[0], "zebrafish"], [pages[1], "quokka"]] as const) {
      const path = "topics/" + page.path;
      expect(await hub.search(word)).toEqual([
        expect.objectContaining({ path, title: page.title, layer: page.layer, excerpt: word, system: "llm-wiki" }),
      ]);
      expect((await hub.read(path)).content).toBe(page.content);
      expect((await hub.read("index.md")).content).toContain("(" + path + ")");
      expect((await hub.read("log.md")).content).toContain("Imported by owner " + path);
    }
    expect((await hub.migrate("memory-forest", "llm-wiki", "owner")).migrated).toBe(0);
  });

  it("rejects migration to the same system", async () => {
    await expect(hub.migrate("llm-wiki", "llm-wiki", "owner")).rejects.toThrow("different destination");
  });
});
