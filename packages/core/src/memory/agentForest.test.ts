import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { OneDb } from "../db/oneDb.js";
import { searchFor } from "../models/likeHome.testProgram.js";
import { SchedulerEngine } from "../scheduler/scheduler.js";
import type { ForestRunner } from "./agentForest.js";
import { MemoryHub } from "./memoryHub.js";

const pages = {
  "01 xltm/XLTM.md": "# Root\n",
  "04 stm/studio/kiln/settings.md": "# Limits\n\n- Glaze loads: cone 5\n",
  "05 daily/2042-05-14.md": "# 2042-05-14\n",
  "06 istm/kiln-bot/2042-05-14.jsonl": "{}\n",
};

// Shapes as printed by `forest --json` 1.0.0b6.
const answers: Record<string, unknown> = {
  agents: { agents: [{ id: "hub" }, { id: "kiln-bot" }] },
  search: {
    ok: true,
    results: [
      {
        path: "04 stm/studio/kiln/settings.md",
        sections: [
          { kind: "head", lines: [9, 11], text: "\n# Limits\n", why: [] },
          { kind: "section", lines: [12, 15], text: "## Now\n\n- Glaze loads: cone 5\n", why: [] },
          { kind: "section", lines: [27, 27], text: "- Glaze loads: was cone 6", status: "superseded", why: [] },
        ],
      },
      { path: "06 istm/kiln-bot/2042-05-14.jsonl", sections: [{ lines: [1, 1], text: "glaze loads raw turn" }] },
      {
        path: "03 mtm/studio/kiln.md",
        sections: [{ lines: [40, 40], text: "- Glaze loads: was cone 6", status: "superseded" }],
      },
    ],
  },
  read: {
    ok: true,
    results: [
      { path: "04 stm/studio/kiln/settings.md", sections: [{ lines: [1, 3], text: "# Limits\n\n- Glaze loads: cone 5\n" }] },
      { path: "03 mtm/studio/kiln.md", sections: [{ lines: [18, 21], text: "## Rules\n" }] },
    ],
  },
  timeline: {
    ok: true,
    results: [
      {
        path: "05 daily/2042-05-14.md",
        sections: [{ text: "<!-- block: hub 2042-05-14T09:15 -->\n\n## 09:15 hub\n\nLimit changed", why: [] }],
      },
      {
        path: "04 stm/studio/kiln/settings.md",
        sections: [{
          text: "## Timeline\n\n- [superseded 2042-05-14] 2042-03-01 UTC — cone 6\n- 2042-05-14 09:15 UTC — cone 5",
          why: [],
        }],
      },
      { path: "06 istm/kiln-bot/2042-05-14.jsonl", sections: [{ text: "raw 2042-05-14", why: [] }] },
    ],
  },
};

let dir: string;
let forest: string;
let hub: MemoryHub;
let run: ReturnType<typeof vi.fn<ForestRunner>>;

const tree = (root: string) => readdirSync(root, { recursive: true }).map(String).sort();

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "solum-forest-"));
  forest = join(dir, "forest");
  for (const [path, text] of Object.entries(pages)) {
    mkdirSync(join(forest, path, ".."), { recursive: true });
    writeFileSync(join(forest, path), text);
  }
  hub = new MemoryHub(join(dir, "workspace"));
  await hub.init();
  run = vi.fn<ForestRunner>(async (args) => answers[args[0]!]);
});

afterEach(() => rmSync(dir, { recursive: true, force: true }));

const connect = (reader?: string) => hub.connectExisting("memory-forest", forest, { run, reader: () => reader });

describe("connecting an Agent Memory Forest", () => {
  it("finds its pages and writes nothing into it", async () => {
    const before = tree(forest);
    expect(await connect()).toMatchObject({ kind: "memory-forest", rootDir: forest, fileCount: 3, readOnly: true });
    await hub.search("glaze");
    await hub.timeline();
    expect(tree(forest)).toEqual(before);
  });

  it("asks as the given reader, and as nobody by default", async () => {
    await connect();
    await hub.search("glaze");
    expect(run.mock.lastCall![0].join(" ")).not.toContain("--as");
    await connect("kiln-bot");
    await hub.search("glaze");
    expect(run.mock.lastCall![0]).toContain("--as=kiln-bot");
  });

  it("rejects an unknown reader and keeps the previous memory", async () => {
    const previous = hub.rootDir;
    await expect(connect("kiln-bto")).rejects.toThrow(/no agent "kiln-bto".*hub, kiln-bot/);
    expect(hub.rootDir).toBe(previous);
  });

  it("says which agent wrote what, by the marks in the pages, and filters by it", async () => {
    await connect();
    const lines = "## Timeline\n\n- 2042-05-14 UTC — cone 5; noted by kiln-bot.\n- 2042-05-14 UTC — by mail; noted by mail\n- 2042-05-13 UTC — cone 6\n- 2042-05-13 UTC — new; noted by moss";
    run.mockImplementation(async ([command]) => command === "agents" ? answers.agents : command === "search"
      ? { results: [{ path: "04 stm/kiln.md", sections: [{ lines: [1, 1], text: "- 2042-05-14 UTC — cone 5; noted by kiln-bot." }] }, { path: "05 daily/2042-05-14.md", sections: [{ lines: [1, 3], text: "<!-- block: hub 2042-05-14T09:15 -->\n\nThe cone" }] }] }
      : { results: [{ path: "05 daily/2042-05-14.md", sections: [{ text: "<!-- block: hub 2042-05-14T09:15 -->\n\n## 09:15 hub\n\nLimit changed, noted by kiln-bot", why: [] }] }, { path: "04 stm/kiln.md", sections: [{ text: lines, why: [] }] }] });
    const asked = () => run.mock.calls.filter(([[command]]) => command === "agents").length, before = asked();
    const authors = async (options = {}) => (await hub.timeline(options)).map(({ date, authors }) => `${date.slice(-2)} ${authors}`);
    // The one who wrote the block has the word there. A name that is no agent of the forest is nobody.
    expect(await authors()).toEqual(["13 ", "13 ", "14 hub", "14 kiln-bot", "14 "]);
    expect(await authors({ author: "kiln-bot" })).toEqual(["14 kiln-bot"]);
    const seen: string[] = [];
    expect(await authors({ author: "", newest: true, since: "2042-05-13", until: "2042-05-14", onAuthors: (names: string[]) => seen.push(...names) })).toEqual(["14 ", "13 ", "13 "]);
    expect([...new Set(seen)].sort()).toEqual(["", "hub", "kiln-bot"]);
    expect((await hub.search("cone")).map(({ authors }) => authors)).toEqual([["kiln-bot"], ["hub"]]);
    // It is asked once about names that it does not know, and not each time.
    expect(asked() - before).toBe(1);
    run.mockImplementation(async ([command]) => { if (command === "agents") throw new Error("busy"); return { results: [{ path: "04 stm/kiln.md", sections: [{ lines: [1, 1], text: "The cone; noted by fern" }] }] }; });
    expect((await hub.search("cone")).map(({ authors }) => authors)).toEqual([[""]]);
  });

  it("passes the query as text, never as an option", async () => {
    await connect();
    await hub.search("--root=/elsewhere");
    expect(run.mock.lastCall![0].slice(-2)).toEqual(["--", "--root=/elsewhere"]);
  });

  it("shows current text first, marks superseded text and leaves raw lanes out", async () => {
    await connect();
    const hits = await hub.search("glaze loads");
    expect(hits).toMatchObject([
      { path: "04 stm/studio/kiln/settings.md", layer: "stm", line: 14, excerpt: "- Glaze loads: cone 5" },
      { path: "03 mtm/studio/kiln.md", layer: "mtm", line: 40, excerpt: "[superseded] - Glaze loads: was cone 6" },
    ]);
    expect(await hub.search("glaze loads", { layer: "mtm" })).toHaveLength(1);
    expect(await hub.search("glaze loads", { limit: 1 })).toHaveLength(1);
  });

  describe("when the forest leaves superseded lines out of a section", () => {
    const path = "04 stm/studio/kiln/settings.md";
    const search = (text: string, page: string) => {
      run.mockImplementation(async ([command]) => {
        if (command === "agents") return answers.agents;
        if (command === "read") return { results: [{ path, sections: [{ lines: [1, 7], text: page }] }] };
        return { results: [{ path, sections: [{ lines: [3, 7], text }] }] };
      });
      return hub.search("cone");
    };
    const heading = "# Limits\n\n## Timeline\n\n";

    it("cites the line that holds the excerpt", async () => {
      await connect();
      const current = "- 2042-05-14 UTC — cone 5";
      const page = heading + "- [superseded 2042-05-14] 2042-03-01 UTC — cone 6\n" + current + "\n";
      expect(await search("## Timeline\n\n" + current + "\n", page)).toMatchObject([{ line: 6, excerpt: current }]);
    });

    it("cites the section when the line is ambiguous or gone", async () => {
      await connect();
      expect(await search("## Timeline\n\n- cone 5\n", heading + "- cone 5\n- cone 5\n")).toMatchObject([{ line: 3 }]);
      expect(await search("## Timeline\n\n- cone 5\n", heading + "- moved\n\n")).toMatchObject([{ line: 3 }]);
    });
  });

  it("shows text rather than an equally matching heading", async () => {
    await connect();
    run.mockResolvedValue({
      results: [{ path: "03 mtm/studio/kiln.md", sections: [{ lines: [4, 7], text: "# Kiln\n\nThe kiln is electric.\n" }] }],
    });
    expect(await hub.search("kiln")).toMatchObject([{ line: 6, excerpt: "The kiln is electric." }]);
  });

  it("finds the line with a Korean word, whichever way the page and the question keep its letters", async () => {
    await connect();
    const text = "## 가마\n\n전기로 바꿨다.\n유약은 그대로다.\n", path = "03 mtm/가마.md";
    for (const [kept, asked] of [["NFD", "NFC"], ["NFC", "NFD"]] as const) {
      run.mockResolvedValue({ results: [{ path: path.normalize(kept), sections: [{ lines: [4, 8], text: text.normalize(kept) }] }] });
      expect(await hub.search("유약".normalize(asked)), kept).toMatchObject([{ line: 7, excerpt: "유약은 그대로다.".normalize(kept) }]);
      expect(run.mock.lastCall![0]).toContain("유약");
      run.mockResolvedValue({ results: [{ path: path.normalize(kept), sections: [{ text: "- 2042-05-14 유약".normalize(kept), why: [] }] }] });
      expect(await hub.timeline({ subject: "가마".normalize(asked) }), kept).toHaveLength(1);
    }
  });

  it("reads a page and a range of its lines", async () => {
    await connect();
    const path = "04 stm/studio/kiln/settings.md";
    expect(await hub.read(path)).toMatchObject({ content: "# Limits\n\n- Glaze loads: cone 5\n", totalLines: 3 });
    expect((await hub.read(path, 3, 3)).content).toBe("- Glaze loads: cone 5");
    await expect(hub.read("06 istm/kiln-bot/2042-05-14.jsonl")).rejects.toThrow(/Invalid memory page/);
  });

  it("refuses to read a path that could leave the forest, even when a layer names its first folder", async () => {
    await connect();
    const before = run.mock.calls.length;
    for (const path of [
      "04 stm/../../outside.md", "04 stm/./page.md", "04 stm/page.md/..", "04 stm\\..\\page.md",
      "04 stm/page.md ", "04 stm/page.md/../outside.md#Limits",
    ]) {
      await expect(hub.read(path), path).rejects.toThrow(/Invalid relative memory path/);
    }
    // A layer is an own key of the folder map, not an inherited object property.
    for (const path of ["constructor/x.md", "toString/x.md", "__proto__/x.md"]) {
      await expect(hub.read(path), path).rejects.toThrow(/Invalid memory page path/);
    }
    expect(run.mock.calls).toHaveLength(before);
  });

  it("checks the page part of a page#section path and hands the whole value to the forest", async () => {
    await connect();
    const path = "04 stm/studio/kiln/settings.md";
    // The forest splits page and section itself: a section heading may hold spaces or end in one,
    // and the value goes to the forest unchanged.
    for (const selector of ["#Limits", "#Limits ", "#Glaze loads"]) {
      const read = await hub.read(path + selector);
      expect(read.path).toBe(path + selector);
      expect(read.content).toContain("Glaze loads");
      expect(run.mock.lastCall![0]).toEqual(["read", "--json", "--root", forest, "--", path + selector]);
    }
    // The page before the section is still checked; an empty page is not a page.
    const before = run.mock.calls.length;
    await expect(hub.read("04 stm/studio/kiln/settings #Limits")).rejects.toThrow(/Invalid relative memory path/);
    await expect(hub.read("#Limits")).rejects.toThrow(/Invalid relative memory path/);
    await expect(hub.read("06 istm/kiln-bot/2042-05-14.jsonl#Limits")).rejects.toThrow(/Invalid memory page/);
    expect(run.mock.calls).toHaveLength(before);
  });

  it("dates each timeline line by itself, not by when it was superseded", async () => {
    await connect();
    expect((await hub.timeline()).map(({ date, layer }) => [date, layer])).toEqual([
      ["2042-03-01", "stm"],
      ["2042-05-14", "daily"],
      ["2042-05-14", "stm"],
    ]);
    expect(await hub.timeline({ since: "2042-05-01T00:00:00Z" })).toHaveLength(2);
    expect(run.mock.lastCall![0].at(-1)).toBe("2042-05-01..9999-12-30");
    expect(await hub.timeline({ subject: "Settings" })).toHaveLength(2);
  });

  it("asks for the newest days first and only as far back as needed", async () => {
    await connect();
    const ranges = () => run.mock.calls.filter(([args]) => args[0] === "timeline").map(([args]) => args.at(-1));
    const { signal } = new AbortController();
    expect((await hub.timeline({ since: "2042-01-01", until: "2042-05-16", newest: true, limit: 2, signal })).map(({ date, layer }) => [date, layer]))
      .toEqual([["2042-05-14", "stm"], ["2042-05-14", "daily"]]);
    expect(ranges()).toEqual(["2042-05-10..2042-05-16"]);
    expect(run.mock.lastCall![1]).toBeInstanceOf(AbortSignal);
    run.mockClear();
    expect((await hub.timeline({ since: "2042-02-20", until: "2042-05-16", newest: true, limit: 9 })).map(({ date }) => date)).toEqual(["2042-05-14", "2042-05-14", "2042-03-01"]);
    expect(ranges()).toEqual(["2042-05-10..2042-05-16", "2042-04-26..2042-05-09", "2042-03-29..2042-04-25", "2042-02-20..2042-03-28"]);
  });

  it("does not take a full answer for the newest one, and says when days can be missing", async () => {
    await connect();
    // Like the forest: the oldest pages first, up to the limit, and no word about the rest.
    const pages = new Map<string, number>([["2042-05-16", 1200], ["2042-05-15", 3], ["2042-05-13", 700], ["2042-05-12", 700]]);
    run.mockImplementation(async (args) => {
      const [since, until] = args.at(-1)!.split("..") as [string, string];
      const all = [...pages].filter(([day]) => day >= since && day <= until).sort().flatMap(([day, count]) =>
        Array.from({ length: count }, (_, i) => ({ path: `05 daily/${day}-${i}.md`, sections: [{ text: `- ${day} 09:00 x` }] })));
      return { ok: true, results: all.slice(0, Number(args[args.indexOf("--limit") + 1])) };
    });
    const missing = vi.fn();
    const dates = async (limit: number, until = "2042-05-15") => {
      const count = new Map<string, number>();
      for (const { date } of await hub.timeline({ since: "2042-05-01", until, newest: true, limit, onIncomplete: missing })) count.set(date, (count.get(date) ?? 0) + 1);
      return [...count];
    };
    expect(await dates(500)).toEqual([["2042-05-15", 3], ["2042-05-13", 497]]);
    expect(await dates(1500)).toEqual([["2042-05-15", 3], ["2042-05-13", 700], ["2042-05-12", 700]]);
    expect(missing).not.toHaveBeenCalled();
    expect(await dates(1002, "2042-05-16")).toEqual([["2042-05-16", 1000], ["2042-05-15", 2]]);
    expect(missing).toHaveBeenCalledOnce();
    // A dense forest cannot keep it busy for ever.
    run.mockClear(); missing.mockClear();
    run.mockImplementation(async (args) => ({ ok: true, results: Array.from({ length: Number(args[args.indexOf("--limit") + 1]) }, () => ({ path: "05 daily/x.md", sections: [] })) }));
    expect(await dates(10)).toEqual([]);
    expect(run.mock.calls.length).toBeLessThanOrEqual(40); expect(missing).toHaveBeenCalled();
  });

  it("refuses every write", async () => {
    await connect();
    const write = { path: "04 stm/a.md", content: "x", baseRevision: "", authorModel: "m", evidenceRefs: [] };
    await expect(hub.proposeWrite({ ...write, layer: "stm", provenance: "user_direct" })).rejects.toThrow(/read-only/);
    await expect(hub.commitWrite("id", "owner", "user_direct")).rejects.toThrow(/read-only/);
    await expect(hub.rollback("id", "owner", "user_direct")).rejects.toThrow(/read-only/);
    await expect(hub.migrate("llm-wiki", "memory-forest", "owner")).rejects.toThrow(/read-only/);
  });

  it("leaves nightly maintenance to the forest", async () => {
    await connect();
    const db = new OneDb({ workspaceDir: dir });
    const scheduler = new SchedulerEngine(db);
    await scheduler.init();
    expect(await scheduler.runJobNow("nightly_maintenance", hub)).toMatchObject({ status: "ok", summary: expect.stringContaining("Skipped. The connected memory is maintained outside Solum.") });
    expect(await scheduler.runJobNow("brief", hub)).toMatchObject({ status: "ok", metrics: { fileCount: 3 } });
    db.close();
  });

  it("is measured by both evals, which only read in it", async () => {
    await connect();
    const db = new OneDb({ workspaceDir: dir }), scheduler = new SchedulerEngine(db), before = tree(forest);
    await scheduler.init(); await searchFor(db, hub, "04 stm/studio/kiln/settings.md", "How hot are the glaze loads?"); await searchFor(db, hub, "03 mtm/studio/kiln.md", "What are the rules?");
    run.mockClear();
    expect(await scheduler.runJobNow("retrieval_eval", hub)).toMatchObject({ status: "ok", metrics: { cases: 2, top1Pct: 50, top3Pct: 100 } });
    expect(await scheduler.runJobNow("answer_eval", hub)).toMatchObject({ status: "ok", metrics: { cases: 1 } });
    expect([...new Set(run.mock.calls.map(([args]) => args[0]))].sort()).toEqual(["read", "search"]);
    expect(tree(forest)).toEqual(before);
    db.close();
  });

  it("is not opened as an LLM Wiki", async () => {
    const before = tree(forest);
    await expect(hub.connectExisting("llm-wiki", forest, { run })).rejects.toThrow(/Agent Memory Forest/);
    expect(tree(forest)).toEqual(before);
  });
});

describe("connecting other folders", () => {
  it.each(["memory-forest", "llm-wiki"] as const)("leaves an unrelated or missing folder untouched (%s)", async (kind) => {
    const other = join(dir, "photos");
    await expect(hub.connectExisting(kind, other)).rejects.toThrow();
    mkdirSync(other);
    writeFileSync(join(other, "a.jpg"), "");
    await expect(hub.connectExisting(kind, other)).rejects.toThrow(/holds other files/);
    expect(tree(other)).toEqual(["a.jpg"]);
  });

  it.each(["memory-forest", "llm-wiki"] as const)("still connects Solum's own layout and an empty folder (%s)", async (kind) => {
    const other = new MemoryHub(join(dir, "other"));
    await other.init();
    expect(await hub.connectExisting(kind, join(dir, "other", kind))).toMatchObject({ kind });
    mkdirSync(join(dir, "empty"));
    expect((await hub.connectExisting(kind, join(dir, "empty"))).readOnly).toBeUndefined();
  });
});
