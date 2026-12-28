import { describe, expect, it } from "vitest";
import { queryTerms, rankPages } from "./ranking.js";

const page = (path: string, content: string, title = path) => ({ path, title, content });
const found = (query: string, ...pages: ReturnType<typeof page>[]) => rankPages(query, pages).map((hit) => hit.page.path);

describe("rankPages", () => {
  it("lets the subject of a question decide, not its common words", () => {
    const pages = [
      page("office", "What is in the kitchen is for everyone. The door is on the left. What is the code?"),
      page("reading", "The book is the best. What the author says is new."),
      page("travel", "Flights need approval."),
    ];
    expect(found("What is the rule for flights?", ...pages)).toEqual(["travel"]);
    expect(found("what is new", ...pages)[0]).toBe("reading");
    expect(found("What is what?", ...pages)[0]).toBe("office");
  });

  it("finds Korean words whatever is attached to them, and text without spaces", () => {
    const pages = [
      page("meeting", "오전 회의에서 출시 일정을 미루기로 했다."), page("home", "보일러 점검은 10월에 한다."),
      page("tokyo", "東京都の会議は月曜日です。"), page("water", "물을 많이 마시기"),
    ];
    for (const [query, path] of [
      ["회의는 어땠어?", "meeting"], ["보일러 언제 점검해", "home"], ["会議", "tokyo"], ["東京", "tokyo"], ["물", "water"],
      ["보일러".normalize("NFD"), "home"],
    ] as const) expect(found(query, ...pages)[0], query).toBe(path);
  });

  it("finds the beginning of a longer word, after the word itself", () => {
    expect(found("plan", page("a", "planning"), page("b", "plan"), page("c", "airplane"))).toEqual(["b", "a"]);
    expect(found("no", page("x", "notes"))).toEqual([]);
  });

  it("prefers a match in the title, and a short page over a long one", () => {
    expect(found("heron", page("a", "heron notes here"), page("b", "some notes here", "Heron"))[0]).toBe("b");
    expect(found("heron", page("long", "heron " + "word ".repeat(200)), page("short", "heron word"))[0]).toBe("short");
  });

  it("points at the line that says most, and at text before a heading", () => {
    const [hit] = rankPages("heron launch", [page("a", "# Heron launch\nHeron is a bird.\nThe Heron launch is in March.\r\nLaunch.")]);
    expect(hit).toMatchObject({ line: 2, at: 4 });
    expect(rankPages("heron", [page("a", "# Heron")])[0]).toMatchObject({ line: 0, at: 2 });
  });

  it("returns nothing without words or matches, keeps ties in order and stops at the limit", () => {
    expect(found(" !? ", page("a", "x"))).toEqual([]);
    expect(found("quokka", page("a", "x"))).toEqual([]);
    expect(rankPages("x", [])).toEqual([]);
    const same = [page("b", "heron", "t"), page("a", "heron", "t")];
    expect(found("heron", ...same)).toEqual(["a", "b"]);
    expect(rankPages("heron", same, 1)).toHaveLength(1);
  });

  it("finds words with and without their accents, and cites the text as written", () => {
    const [hit] = rankPages("cafe", [{ path: "a.md", title: "A", content: "Nothing\nThe Café serves coffee" }]);
    expect(hit).toMatchObject({ line: 1, at: 4 });
    expect(queryTerms("CAFÉ")).toEqual(["cafe"]);
  });
});
