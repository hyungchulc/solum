import { describe, expect, it } from "vitest";
import { changeProse, firstSentence, parseMarkdown, plainLine, plainMarkdown } from "./markdown.js";
import { cite } from "./models/recordAnswers.js";

const X = (text: string) => changeProse(text, (part) => part.replaceAll("[9]", "[?]"));

describe("plainMarkdown", () => {
  it("makes a whole answer readable where no Markdown is shown", () => {
    expect(plainMarkdown(`## Your **week**

You have *two* things to do, see [the plan](https://example.com/plan_a) or https://example.com/b_c_d:
- Call \`Mina\`
  - about **Friday**
- [x] Pay _the_ plumber

1. First
2. Second

| Day | What | Where |
|---|---|---|
| Mon | **Workshop** | Room 2 |
| Tue | Lunch |  |

\`\`\`sh
echo "**not bold**" | wc
\`\`\`

> Quoted
> twice

---
2026. 12. 29. is a date, 2 * 3 * 4 and snake_case_name stay.`)).toBe(`Your week
You have two things to do, see the plan (https://example.com/plan_a) or https://example.com/b_c_d:
• Call Mina
   • about Friday
☑ Pay the plumber

1. First
2. Second

• Mon – What: Workshop, Where: Room 2
• Tue – What: Lunch

echo "**not bold**" | wc

> Quoted
> twice

———

2026. 12. 29. is a date, 2 * 3 * 4 and snake_case_name stay.`);
  });

  it.each([
    ["Plain words.\nOn two lines.", "Plain words.\nOn two lines."], ["| Name | Age |\n|---|---|\n| Mina | 40 |", "• Mina – 40"], ["[https://a.test](https://a.test)", "https://a.test"], ["![A heron](https://a.test/h.png)", "A heron (https://a.test/h.png)"],
    ["\\*no star\\*", "*no star*"], ["", ""], ["**한글** 굵게", "한글 굵게"], ["<!-- hidden -->Seen", "Seen"],
    // What is struck out does not count any more, and a messenger must not say it like the rest.
    ["The meeting is at ~~3~~ 4.", "The meeting is at ~~3~~ 4."], ["- ~~**우유** 사기~~\n- 빵", "• ~~우유 사기~~\n• 빵"],
  ])("turns %j into %j", (markdown, text) => { expect(plainMarkdown(markdown)).toBe(text); });
});

describe("changeProse", () => {
  it.each([
    ["both kinds of fence", "[9]\n```js [9]\na[9]\n```\n[9]\n~~~js\na[9]\n~~~\n[9]", "[?]\n```js [9]\na[9]\n```\n[?]\n~~~js\na[9]\n~~~\n[?]"],
    ["a fence that only a longer or equal one of its kind ends", "````\n```\na[9]\n~~~~\nb[9]\n`````\n[9]\n~~~\n```\na[9]\n~~~", "````\n```\na[9]\n~~~~\nb[9]\n`````\n[?]\n~~~\n```\na[9]\n~~~"],
    ["a fence without an end", "[9]\n~~~\na[9]\n\nb[9]", "[?]\n~~~\na[9]\n\nb[9]"],
    ["fences in lists and quotes, which end with them", "- [9]\n  ```\n  a[9]\n  ```\n  [9]\n- b\n> ~~~\n> a[9]\n\n[9]", "- [?]\n  ```\n  a[9]\n  ```\n  [?]\n- b\n> ~~~\n> a[9]\n\n[?]"],
    ["code in a line, with one mark or more, also over two lines", "[9] `a[9]` [9] ``b`[9]`` [9]\n`c\nd[9]` [9]", "[?] `a[9]` [?] ``b`[9]`` [?]\n`c\nd[9]` [?]"],
    ["code in other marks", "**a `b[9]` [9]** and [`c[9]`](https://a.test) # [9]", "**a `b[9]` [?]** and [`c[9]`](https://a.test) # [?]"],
    ["marks that make no code", "`a [9]\n\nb` [9]\n\n\\`c [9]\\` ``d [9]", "`a [?]\n\nb` [?]\n\n\\`c [?]\\` ``d [?]"],
    ["headings and tables, where a cell ends its code", "# `a[9]` [9]\n| `a | b` |\n|---|---|\n| `x[9]` | [9] |\n| ` [9] | [9] ` |", "# `a[9]` [?]\n| `a | b` |\n|---|---|\n| `x[9]` | [?] |\n| ` [?] | [?] ` |"],
    ["other ends of lines", "~~~\r\na[9]\r\n~~~\r\n[9]\r`b[9]`\r[9]", "~~~\r\na[9]\r\n~~~\r\n[?]\r`b[9]`\r[?]"],
  ])("leaves %s", (_, before, after) => { expect(X(before)).toBe(after); });

  it("gives back every text as it was when nothing is changed", () => {
    const parts = ["```", "~~~", "`", "``", "\n", "\r\n", "\n\n", "- ", "> ", "  ", "\t", "|", "|---|", "# ", "**", "[9]", "a", "\\", "1. "];
    let seed = 7;
    const next = () => (seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31;
    for (let i = 0; i < 3000; i++) {
      const text = Array.from({ length: 1 + Math.floor(next() * 14) }, () => parts[Math.floor(next() * parts.length)]).join("");
      expect(changeProse(text, (part) => part)).toBe(text);
    }
  });
});

it("counts no source that is named only in code", () => {
  const sources = [{ number: 1, cited: false }, { number: 2, cited: false }];
  expect(cite("So [1], and also [9].\n\n~~~js\nconst a = list[99];\nconst b = list[2];\n~~~", sources))
    .toEqual({ answer: "So [1], and also [?].\n\n~~~js\nconst a = list[99];\nconst b = list[2];\n~~~", support: "partly" });
  expect(sources.map(({ cited }) => cited)).toEqual([true, false]);
  expect(cite("Only `list[1]`.", [{ number: 1, cited: false }]).support).toBe("none");
});

it("reads a Korean date at the start of a line as text, and what only holds one as a list", () => {
  const kinds = (text: string) => parseMarkdown(text).map((block) => block.kind === "list" ? `${block.start}:${block.items.length}` : block.kind);
  for (const text of ["2026. 12. 29.", "2026. 12. 29. 회의", "2026.12.29. 회의", "12. 29. 3시 회의", "1. 5. 치과\n1. 12. 은행", "  2026. 1. 결산"]) expect(kinds(text), text).toEqual(["text"]);
  expect(parseMarkdown("오늘\n2026. 12. 29. 회의\n12. 30. 휴가")).toEqual([{ kind: "text", text: "오늘\n2026. 12. 29. 회의\n12. 30. 휴가" }]);
  expect(["1. 12. 29. 회의\n2. 12. 30. 휴가", "3. 1.5배", "1. 3 GB\n2. 4 GB", "2026. 새해", "1) 2. 3."].map(kinds)).toEqual([["1:2"], ["3:1"], ["1:2"], ["2026:1"], ["1:1"]]);
});

it("makes one line of some lines of a page, with its links by their names", () => {
  expect(plainLine("- [ ] **See** [[02-ltm/Travel|the trip]], [[Tea#Green]]\n  and [the map](https://example.com/a_(b))")).toBe("See the trip, Tea and the map");
  expect(plainLine("> Plan: [[여행 계획]]\n>\n> 1. `npm test`")).toBe("Plan: 여행 계획 npm test");
});

describe("firstSentence", () => {
  it.each([
    ["# Travel\n\nBooks a **window seat** on [long flights](https://example.com/a_(b)). Two bags at most.\n", "Books a window seat on long flights."],
    // One or two words say little by themselves.
    ["# Travel\n\nBy train. Two bags at most. Never on Mondays.", "By train. Two bags at most."],
    ["- Milk\n- Eggs\n- Bread\n- Salt", "Milk · Eggs · Bread"],
    ["1. [x] Called the dentist about Friday\n2. Lunch", "Called the dentist about Friday"],
    ["# 여행\n\n> 창가 자리를 고릅니다. 짐은 두 개까지.\n", "창가 자리를 고릅니다."],
    ["- 2026. 12. 29. 회의에서 정함", "2026. 12. 29. 회의에서 정함"],
    ["# 회의\n\n2026. 12. 29. 회의에서 정한 내용입니다. 다음은 금요일.\n", "2026. 12. 29. 회의에서 정한 내용입니다."],
    ["会議は金曜日の朝に開きます。場所は二階。", "会議は金曜日の朝に開きます。"],
    ["Use short names, e.g. those of files. Then more.", "Use short names, e.g. those of files."],
    ["See [[Plan#Goals|the plan]] and [[Travel]] first, [[메모\\|메모장]] later.", "See the plan and Travel first, 메모장 later."],
    ["---\ntags: [a, b]\n---\n<!-- made by a program -->\n# Title\n\n## Part\n\n```sh\nls\n```\n\nWhat it is about.", "What it is about."],
    ["<!-- never closed\nText", ""],
    ["# Only a title\n", ""],
    ["", ""],
  ])("says %j as %j", (markdown, said) => { expect(firstSentence(markdown)).toBe(said); });

  it("stays short, and takes no long look at a large page", () => {
    const said = firstSentence("word ".repeat(200_000));
    expect(said.length).toBeLessThanOrEqual(161);
    expect(said).toMatch(/^word word.*word…$/);
  });
});
