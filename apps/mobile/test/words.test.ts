import { expect, it } from "vitest";
import { blocksOf, piecesOf } from "../src/phone/words";

it("takes the Markdown of an answer apart, also when it ends in the middle", () => {
  expect(blocksOf("# Birds\nHerons are **grey**.\nThey stand.\n\n- one\n  - two\n1. three\n\n```ts\nlet a = 1;\n\n# no head\n```\nEnd")).toEqual([
    { kind: "head", text: "Birds" }, { kind: "text", text: "Herons are **grey**.\nThey stand." }, { kind: "item", mark: "•", deep: 0, text: "one" }, { kind: "item", mark: "•", deep: 1, text: "two" },
    { kind: "item", mark: "1.", deep: 0, text: "three" }, { kind: "code", text: "let a = 1;\n\n# no head" }, { kind: "text", text: "End" }]);
  expect(blocksOf("```\nhalf")).toEqual([{ kind: "code", text: "half" }]);
  expect(blocksOf("")).toEqual([]);
  expect(blocksOf("#tag and - no list\n3.5 is a number")).toEqual([{ kind: "text", text: "#tag and - no list\n3.5 is a number" }]);
});

it("makes only an address of the web a link", () => {
  expect(piecesOf("See [the page](https://birds.example/a) and `x**y`, **now**.")).toEqual([{ text: "See " }, { text: "the page", link: "https://birds.example/a" }, { text: " and " }, { text: "x**y", code: true }, { text: ", " }, { text: "now", bold: true }, { text: "." }]);
  expect(piecesOf("[a](javascript:alert(1)) [b](solum://pair) half **bold")).toEqual([{ text: "[a](javascript:alert(1)) [b](solum://pair) half **bold" }]);
  expect(piecesOf("")).toEqual([]);
});
