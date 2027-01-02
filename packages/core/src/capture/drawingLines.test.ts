import { describe, expect, it } from "vitest";
import { ANSWER_DRAWING_LIMITS, MARK_ANSWER_INSTRUCTION, parseDrawnAnswer, sanitizeAnswerDrawing } from "./answerDrawing.js";
import { DRAWING_COLORS, DRAWING_ICONS, outlinesOf, readDrawingLines } from "./drawingLines.js";

const block = (...lines: string[]) => "```solum-drawing\n" + lines.join("\n") + "\n```";
const read = (...lines: string[]) => sanitizeAnswerDrawing(readDrawingLines(lines.join("\n"), true));
/** The one shape of this line, on a card that is half as high as wide. */
const only = (line: string, head = "card 50") => { const { drawing, dropped } = read(head, line); expect([drawing.shapes.length, dropped], line).toEqual([1, 0]); return drawing.shapes[0]!; };

describe("a drawing in lines", () => {
  it("has one shape for each line, in hundredths of the width of its card", () => {
    expect(read(
      "card 50",
      'box lamp 10,5 20x10 yellow "lamp"',
      'circle lens 60,25 5 sky "lens"',
      'area air 0,0 100x50 gray "air"',
      'icon sun sun 90,10 10 yellow "sun"',
      'dots 20,20 30,20 blue "e⁻"',
      'arrow lamp 30,40 50,40 lens red dashed "light"',
      "line 5,45 95,45",
      'text 50,48 gray "side view"',
    )).toEqual({ dropped: 0, drawing: { place: "card", height: 0.5, shapes: [
      { kind: "box", id: "lamp", x: 0.1, y: 0.1, width: 0.2, height: 0.2, color: "yellow", text: "lamp" },
      { kind: "circle", id: "lens", x: 0.6, y: 0.5, r: 0.1, color: "sky", text: "lens" },
      { kind: "area", id: "air", x: 0, y: 0, width: 1, height: 1, color: "gray", text: "air" },
      { kind: "icon", id: "sun", icon: "sun", x: 0.9, y: 0.2, size: 0.2, color: "yellow", text: "sun" },
      { kind: "dots", points: [{ x: 0.2, y: 0.4 }, { x: 0.3, y: 0.4 }], color: "blue", text: "e⁻" },
      { kind: "arrow", from: "lamp", to: "lens", via: [{ x: 0.3, y: 0.8 }, { x: 0.5, y: 0.8 }], dashed: true, color: "red", text: "light" },
      { kind: "line", from: { x: 0.05, y: 0.9 }, to: { x: 0.95, y: 0.9 } },
      { kind: "label", x: 0.5, y: 0.96, centred: true, color: "gray", text: "side view" },
    ] } });
  });

  it("stands on the picture when it says so, where 100 is the whole width and the whole height", () => {
    const { drawing } = read("picture", "box a 10,80 20x10 red");
    expect(drawing).toEqual({ place: "picture", shapes: [{ kind: "box", id: "a", x: 0.1, y: 0.8, width: 0.2, height: 0.1, color: "red" }] });
  });

  it("reads the form of a thing from its path", () => {
    const shape = only('shape prism sky "prism" M10 40 L30 40 L20 10 Z');
    expect(shape).toEqual({ kind: "shape", id: "prism", color: "sky", text: "prism", lines: [[{ x: 0.1, y: 0.8 }, { x: 0.3, y: 0.8 }, { x: 0.2, y: 0.2 }, { x: 0.1, y: 0.8 }]] });
    expect(only('shape prism "prism" sky M10,40 L30,40 L20,10 Z')).toEqual(shape);
  });

  it("takes what models write a little differently", () => {
    expect(only('- box a 10, 5 20 x 10 grey “lamp”')).toMatchObject({ kind: "box", id: "a", x: 0.1, width: 0.2, color: "gray", text: "lamp" });
    expect(only('circle 1 50,25 5 Red "one"')).toMatchObject({ kind: "circle", id: "1", x: 0.5, color: "red" });
    expect(only("box a 10,5 20x10")).toEqual({ kind: "box", id: "a", x: 0.1, y: 0.1, width: 0.2, height: 0.2 });
    expect(only("icon sun 20,20 10 yellow")).toMatchObject({ kind: "icon", id: "sun", icon: "sun" });
    expect(read("Card: 100x80", "# the lamp", "", "box a 10,8 20x8 red").drawing).toMatchObject({ height: 0.8, shapes: [{ y: 0.1, height: 0.1 }] });
    // A wall is a line with a name, to which something can go.
    const { drawing, dropped } = read("card 50", 'line wall 90,5 90,45 brown "wall"', "arrow 10,25 wall red");
    expect([drawing.shapes, dropped]).toEqual([[{ kind: "line", id: "wall", from: { x: 0.9, y: 0.1 }, to: { x: 0.9, y: 0.9 }, color: "brown", text: "wall" }, { kind: "arrow", from: { x: 0.1, y: 0.5 }, to: "wall", color: "red" }], 0]);
  });

  it("gives a thing that it has no picture of a round with its name, so that the lines to it stay", () => {
    const { drawing, dropped } = read("card 50", 'icon m motor 20,25 10 gray "motor"', "arrow m 80,25 blue");
    expect([drawing.shapes, dropped]).toEqual([[{ kind: "circle", id: "m", x: 0.2, y: 0.5, r: 0.1, color: "gray", text: "motor" }, { kind: "arrow", from: "m", to: { x: 0.8, y: 0.5 }, color: "blue" }], 0]);
  });

  it("leaves out a line that it cannot read, and counts it", () => {
    const { drawing, dropped } = read("card 50", "box a", "box b 1,1 -5x3 red", "sphere c 10,10 5", "shape d red", "shape e red M0 0 L10 10 url(#x)", "arrow a b", "arrow 10,10", "circle f 500,10 3", "<script>alert(1)</script>", 'circle g 50,25 5 red');
    expect(drawing.shapes).toEqual([{ kind: "circle", id: "g", x: 0.5, y: 0.5, r: 0.1, color: "red" }]);
    expect(dropped).toBe(9);
  });

  it("never lets an address, markup or an unknown colour through", () => {
    const { drawing } = read("card 50", 'box a 10,5 20x10 url(#x) "example.com"', 'text 50,25 red "https://example.com"', 'text 50,30 red "<b>lens</b>"', 'text 50,35 #ff0000 "lens"');
    expect(drawing.shapes).toEqual([{ kind: "box", id: "a", x: 0.1, y: 0.1, width: 0.2, height: 0.2 }, { kind: "label", x: 0.5, y: 0.7, centred: true, text: "lens" }]);
  });

  it("holds no more shapes, points and words than there may be", () => {
    const { drawing, dropped } = read("card 50", ...Array.from({ length: ANSWER_DRAWING_LIMITS.shapes + 3 }, (_, at) => `circle c${at} 50,25 1`));
    expect([drawing.shapes.length, dropped]).toEqual([ANSWER_DRAWING_LIMITS.shapes, 3]);
    expect(read("card 50", `dots ${Array.from({ length: ANSWER_DRAWING_LIMITS.points + 1 }, () => "5,5").join(" ")}`).dropped).toBe(1);
    expect(read("card 50", `shape a M0 0 ${"L1 1 L2 2 ".repeat(400)}`).dropped).toBe(1);
    expect(only(`text 50,25 "${"가".repeat(200)}"`)).toMatchObject({ text: `${"가".repeat(ANSWER_DRAWING_LIMITS.label - 1)}…` });
  });

  it("gives each shape as soon as its line ends, and never changes what is there already", () => {
    const answer = "빛이 전자를 밀어내요.\n\n" + block("card 50", 'icon sun sun 10,10 10 yellow "sun"', 'arrow sun cell orange "light"', 'box cell 50,10 20x30 blue "cell"', "shape w gray M80 10 C90 10 90 40 80 40", 'text 50,45 "in the \\"cell\\""');
    const whole = parseDrawnAnswer(answer), seen: number[] = [];
    expect(whole).toMatchObject({ sentences: "빛이 전자를 밀어내요.", dropped: 0, hasDrawingBlock: true });
    expect(whole.drawing!.open).toBeUndefined();
    for (let at = 0; at < answer.length; at++) {
      const { sentences, drawing } = parseDrawnAnswer(answer.slice(0, at));
      expect("빛이 전자를 밀어내요.".startsWith(sentences.replace(/\s*`{0,3}$/, "")), sentences).toBe(true);
      if (!drawing) continue;
      expect(drawing.open).toBe(true);
      expect(drawing.shapes).toEqual(whole.drawing!.shapes.slice(0, drawing.shapes.length));
      if (seen.at(-1) !== drawing.shapes.length) seen.push(drawing.shapes.length);
    }
    // The arrow waits for the cell to which it goes.
    expect(seen).toEqual([1, 3, 4, 5]);
  });

  it("waits for the line that says what it stands on", () => {
    expect(readDrawingLines("card", false)).toBeUndefined();
    expect(readDrawingLines("card 5", false)).toBeUndefined();
    expect(readDrawingLines("box a 1,1 2x2 red\ncard 50", true)).toBeUndefined();
  });

  it("is taught to the model with an example that is drawn whole, and with every kind, colour and picture that there is", () => {
    const { drawing, dropped } = parseDrawnAnswer(MARK_ANSWER_INSTRUCTION.slice(MARK_ANSWER_INSTRUCTION.indexOf("```solum-drawing\n")));
    expect([drawing!.shapes.length, dropped]).toEqual([10, 0]);
    for (const shape of drawing!.shapes) expect(shape.color).toBeDefined();
    for (const word of [...DRAWING_COLORS, ...DRAWING_ICONS, "box ID", "circle ID", "area ID", "shape ID", "icon ID", "arrow and line", "dots X,Y", "text X,Y", "picture", "No links, addresses, code or HTML"]) expect(MARK_ANSWER_INSTRUCTION).toContain(word);
  });
});

describe("the lines of a path", () => {
  const ends = (path: string) => outlinesOf(path)?.map((line) => [line[0], line.at(-1)]);

  it("goes straight, with every way to say where", () => {
    expect(outlinesOf("M1 2L3 4H5V6h-1v-1l1,1m2 0 3 0")).toEqual([[[1, 2], [3, 4], [5, 4], [5, 6], [4, 6], [4, 5], [5, 6]], [[7, 6], [10, 6]]]);
    // Numbers need nothing between them as long as it is clear where the next one begins.
    expect(outlinesOf("M0,0-1-1.5.5.5")).toEqual([[[0, 0], [-1, -1.5], [0.5, 0.5]]]);
  });
  it("closes a line where it began, and begins the next one there", () => {
    expect(outlinesOf("M0 0 10 0 10 10z")).toEqual([[[0, 0], [10, 0], [10, 10], [0, 0]]]);
  });
  it("follows curves in short steps and ends where they say", () => {
    for (const [path, end, by] of [["M0 0C0 20 40 20 40 0", [40, 0], [20, 15]], ["M0 0Q20 30 40 0", [40, 0], [20, 15]], ["M0 0A20 20 0 0 0 40 0", [40, 0], [20, 20]], ["m0 0a20 20 0 00 40 0", [40, 0], [20, 20]]] as const) {
      const [line] = outlinesOf(path)!;
      expect(line!.at(-1), path).toEqual(end);
      expect(line!.some(([x, y]) => Math.hypot(x - by[0], y - by[1]) < 1.1), path).toBe(true);
      line!.slice(1).forEach(([x, y], at) => expect(Math.hypot(x - line![at]![0], y - line![at]![1]), path).toBeLessThan(3));
    }
    // The next curve begins as the last one ended.
    expect(ends("M0 0C0 10 10 10 10 0S20 -10 20 0")).toEqual([[[0, 0], [20, 0]]]);
    expect(ends("M0 0Q5 10 10 0T20 0")).toEqual([[[0, 0], [20, 0]]]);
  });
  it("has no lines for anything else", () => {
    for (const path of ["", "L1 1", "M1", "M0 0", "M0 0L1", "M0 0L1 1 url(#a)", "M0 0X1 1", "M0 0L1e999 1", "javascript:alert(1)", "M0 0Z5 5", "M0 0" + "L1 1".repeat(1000)]) expect(outlinesOf(path), path.slice(0, 40)).toBeUndefined();
  });
});
