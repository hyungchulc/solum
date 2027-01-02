import { expect, it } from "vitest";
import { lineDiff, wordDiff } from "./lineDiff.js";

const words = (before: string, after: string) => wordDiff(before, after).map(([mark, text]) => (mark === " " ? text : mark + "[" + text + "]")).join("");

it("marks the words that have changed, with the spaces between them", () => {
  expect(words("Meetings end five minutes early.", "Meetings end ten minutes early.")).toBe("Meetings end -[five]+[ten] minutes early.");
  expect(words("Five old cups on the table", "Ten new cups on the table")).toBe("-[Five old]+[Ten new] cups on the table");
  expect(words("회의는 5분 일찍 끝낸다.", "회의는 10분 일찍 끝낸다.")).toBe("회의는 -[5]+[10]분 일찍 끝낸다.");
  expect(words("Tea", "Tea in the morning")).toBe("Tea+[ in the morning]");
  expect(words("a b c", "a c")).toBe("a -[b ]c");
  expect(words("one  two", "one two")).toBe("one two");
  expect([words("", "New"), words("Old", ""), words("Same", "Same"), words("", "")]).toEqual(["+[New]", "-[Old]", "Same", ""]);
});

it("keeps every word of both texts, whatever has changed", () => {
  const all = (text: string) => text.replace(/\s+/g, "");
  for (const [before, after] of [["Hello there!", "Hello, there."], ["a, b c", "c"], ["You fly in the morning and sit at the aisle.", "You take the night train and sleep late."], ["- a\n- b", "- b\n- c\n- d"]] as const) {
    const diff = wordDiff(before, after), of = (mark: string) => all(diff.filter(([other]) => other !== mark).map(([, text]) => text).join(""));
    expect([of("+"), of("-")]).toEqual([all(before), all(after)]);
  }
});

it("shows one text after the other where little of it stayed", () => {
  expect(words("You fly in the morning and sit at the aisle.", "You take the night train and sleep late.")).toBe("-[You fly in the morning and sit at the aisle.]\n+[You take the night train and sleep late.]");
});

it("shows the lines around a change, and says where each place is", () => {
  const lines = ["a", "b", "c", "d", "e", "f", "g", "h", "i"];
  expect(lineDiff(lines.join("\n"), lines.join("\n").replace("b", "B").replace("h", "H"))).toBe("@ 1\n a\n-b\n+B\n c\n d\n@ 6\n f\n g\n-h\n+H\n i");
});
