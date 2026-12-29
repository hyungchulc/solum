import { describe, expect, it } from "vitest";
import { changeProse } from "./markdown.js";
import { cite } from "./models/recordAnswers.js";

const X = (text: string) => changeProse(text, (part) => part.replaceAll("[9]", "[?]"));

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
