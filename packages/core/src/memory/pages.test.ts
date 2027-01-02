import { describe, expect, it } from "vitest";
import { linksIn, outlinedLinks, type MemoryPageOutline } from "./links.js";
import { backlinksOf, checkReaderPath, dailyFolder, dailyNotes, layerOfPath, newPagePath, pageIndex, resolveLinks, suggestedPathFor } from "./pages.js";

const page = (path: string, content: string, title?: string, layer: MemoryPageOutline["layer"] = "mtm"): MemoryPageOutline =>
  ({ path, title: title ?? content.match(/^# (.+)$/m)?.[1] ?? path.split("/").pop()!.replace(/\.md$/, ""), layer, first: "", links: outlinedLinks(content) });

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

  it("gives a new page a place of its own, by its heading or by what it says first", () => {
    expect(newPagePath("memory-forest", "ltm", "# 여행: 봄/가을?\n\nText\n", [])).toBe("02-ltm/여행 봄 가을.md");
    expect(newPagePath("memory-forest", "xltm", "Tea without sugar. Always.", [])).toBe("01-xltm/Tea without sugar.md");
    expect(newPagePath("memory-forest", "ltm", "# Travel\n", ["02-ltm/travel.md", "02-ltm/Travel 2.md", "04-stm/Travel 3.md"])).toBe("02-ltm/Travel 3.md");
    expect(newPagePath("llm-wiki", "wiki", "# ...\n", [])).toBe("topics/Untitled.md");
    expect(newPagePath("custom:mine", "wiki", `# ${"🧭".repeat(200)}\n`, [])).toBe("🧭".repeat(60) + ".md");
  });

  it("reads a link in a table, where the | before its alias is escaped", () => {
    const content = "| Who | What |\n| --- | --- |\n| [[김 팀장\\|김]] | [[Plan#Goals\\|goals]] and [[Plan]] |\n";
    expect(linksIn(content).map(({ target, label }) => [target, label])).toEqual([["김 팀장", "김"], ["Plan", "goals"], ["Plan", "Plan"]]);
    const pages = [page("03-mtm/김 팀장.md", "# 김 팀장\n"), page("03-mtm/week.md", content, "Week")];
    expect(backlinksOf("03-mtm/김 팀장.md", pages).map(({ path, line }) => [path, line])).toEqual([["03-mtm/week.md", 3]]);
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
    expect(dailyFolder("memory-forest", pages)).toBe("05-daily");
    expect(dailyFolder("memory-forest", [page("05-daily/2026/2026-12-27.md", "", undefined, "daily")])).toBe("05-daily/2026");
    expect(dailyFolder("llm-wiki", [])).toBe("topics/05-daily");
    expect(dailyFolder("custom:notes", [])).toBe("05-daily");
  });
});
