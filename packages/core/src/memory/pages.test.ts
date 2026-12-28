import { describe, expect, it } from "vitest";
import {
  backlinksOf, checkReaderPath, dailyNotes, dailyPageOf, dailyPathFor, layerOfPath, linksIn, pageIndex, resolveLinks,
  shiftDay, suggestedPathFor, isDay, type MemoryPageSource,
} from "./pages.js";

const page = (path: string, content: string, title?: string, layer: MemoryPageSource["layer"] = "mtm"): MemoryPageSource =>
  ({ path, content, title: title ?? content.match(/^# (.+)$/m)?.[1] ?? path.split("/").pop()!.replace(/\.md$/, ""), layer });

describe("memory page links", () => {
  it("reads [[name]], [[name|alias]], headings and relative Markdown links", () => {
    const links = linksIn("See [[Plan]] and [[Plan|the plan]], [[Plan#Goals]].\nThen [notes](../02-ltm/notes.md) and [web](https://example.com/a.md).\n\x60[[code]]\x60\n\x60\x60\x60\n[[fenced]]\n\x60\x60\x60\n![[image.png]]");
    expect(links.map(l => [l.kind, l.target, l.label, l.line])).toEqual([
      ["wiki", "Plan", "Plan", 0],
      ["wiki", "Plan", "the plan", 0],
      ["wiki", "Plan", "Plan", 0],
      ["markdown", "../02-ltm/notes.md", "notes", 1],
    ]);
  });

  it("resolves Korean titles, aliases and relative paths", () => {
    const pages = [
      page("03-mtm/여행 계획.md", "# 여행 계획\n", "여행 계획"),
      page("02-ltm/notes.md", "# Notes\n"),
      page("03-mtm/sub/deep.md", "# Deep\n"),
    ];
    const index = pageIndex(pages);
    const from = "03-mtm/sub/deep.md";
    const content = "[[여행 계획|여행]] [[여행 계획.MD]] [n](../../02-ltm/notes.md) [gone](missing.md) [[없는 페이지]]";
    const resolved = resolveLinks(from, content, index, (f, l) => suggestedPathFor("memory-forest", f, l));
    expect(resolved.map(l => l.path)).toEqual(["03-mtm/여행 계획.md", "03-mtm/여행 계획.md", "02-ltm/notes.md", null, null]);
    expect(resolved[3]!.suggestedPath).toBe("03-mtm/sub/missing.md");
    expect(resolved[4]!.suggestedPath).toBe("03-mtm/sub/없는 페이지.md");
  });

  it("resolves a decomposed Korean name to the composed title", () => {
    const pages = [page("03-mtm/한글.md", "# 한글\n", "한글")];
    expect(pageIndex(pages).wiki("한글".normalize("NFD"))).toBe("03-mtm/한글.md");
  });

  it("lists backlinks once per line with the line excerpt", () => {
    const pages = [
      page("03-mtm/target.md", "# Target\nSee [[target]] itself.\n"),
      page("04-stm/a.md", "# A\nLinks [[Target|it]] and [[target]].\nNothing.\n[t](../03-mtm/target.md)\n", "A", "stm"),
      page("02-ltm/b.md", "# B\n[[Other]]\n", "B", "ltm"),
      page("03-mtm/여행.md", "# 여행\n오늘 [[target]] 확인\n", "여행"),
    ];
    expect(backlinksOf("03-mtm/target.md", pages)).toEqual([
      { path: "04-stm/a.md", title: "A", layer: "stm", line: 2, excerpt: "Links [[Target|it]] and [[target]]." },
      { path: "04-stm/a.md", title: "A", layer: "stm", line: 4, excerpt: "[t](../03-mtm/target.md)" },
      { path: "03-mtm/여행.md", title: "여행", layer: "mtm", line: 2, excerpt: "오늘 [[target]] 확인" },
    ]);
  });
});

describe("memory page paths and daily notes", () => {
  it("knows the layer of a path in each memory system", () => {
    expect(layerOfPath("memory-forest", "05-daily/2026-12-29.md")).toBe("daily");
    expect(layerOfPath("memory-forest", "index.md")).toBeUndefined();
    expect(layerOfPath("llm-wiki", "topics/05-daily/2026-12-29.md")).toBe("daily");
    expect(layerOfPath("llm-wiki", "topics/idea.md")).toBe("wiki");
    expect(layerOfPath("llm-wiki", "05-daily/x.md")).toBeUndefined();
    expect(layerOfPath("custom:notes", "random/page.md")).toBe("wiki");
    expect(layerOfPath("custom:notes", "05-daily/2026-12-29.md")).toBe("daily");
  });

  it("refuses paths that leave the memory", () => {
    for (const bad of ["../x.md", "02-ltm/../../x.md", "/etc/passwd.md", "02-ltm\\x.md", ".solum-meta/state.md", "02-ltm/x.txt"]) {
      expect(() => checkReaderPath(bad), bad).toThrow();
    }
    expect(() => checkReaderPath("02-ltm/한글 노트.md")).not.toThrow();
  });

  it("finds daily notes and picks where a new one goes", () => {
    const pages = [
      page("05-daily/2026-12-27.md", "# 2026-12-27", undefined, "daily"),
      page("05-daily/2026-12-28.md", "# 2026-12-28", undefined, "daily"),
      page("05-daily/reprise/reprise-0123456789abcdef0123456789abcdef.md", "# capture", undefined, "daily"),
    ];
    expect(dailyNotes(pages).map(n => n.date)).toEqual(["2026-12-28", "2026-12-27"]);
    expect(dailyPageOf("2026-12-28", pages)).toBe("05-daily/2026-12-28.md");
    expect(dailyPageOf("2026-12-29", pages)).toBeNull();
    expect(dailyPathFor("memory-forest", "2026-12-29", pages)).toBe("05-daily/2026-12-29.md");
    expect(dailyPathFor("llm-wiki", "2026-12-29", [])).toBe("topics/05-daily/2026-12-29.md");
    expect(dailyPathFor("custom:notes", "2026-12-29", [])).toBe("05-daily/2026-12-29.md");
    expect(shiftDay("2026-12-31", 1)).toBe("2027-01-01");
    expect(shiftDay("2026-03-01", -1)).toBe("2026-02-28");
    expect(isDay("2026-02-30")).toBe(false);
    expect(isDay("2026-12-29")).toBe(true);
  });
});
