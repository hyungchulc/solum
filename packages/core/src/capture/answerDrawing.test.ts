import { describe, expect, it } from "vitest";
import {
  ANSWER_DRAWING_INSTRUCTION, ANSWER_DRAWING_LIMITS, looksLikeAddressOrScript, MARK_ANSWER_INSTRUCTION, parseDrawnAnswer,
  sanitizeAnswerDrawing, type AnswerDrawing, type AnswerDrawingShape,
} from "./answerDrawing.js";
import { ANNOTATION_LIMITS, buildAnnotationContext, makeAnnotation } from "./annotation.js";

const p = (x: number, y: number) => ({ x, y });

const allShapes = (): AnswerDrawingShape[] => [
  { kind: "line", from: p(0.1, 0.2), to: p(0.5, 0.2) },
  { kind: "arrow", from: p(0.5, 0.2), to: p(0.3, 0.5) },
  { kind: "box", x: 0.1, y: 0.1, width: 0.3, height: 0.2 },
  { kind: "circle", x: 0.5, y: 0.5, r: 0.2 },
  { kind: "label", x: 0.2, y: 0.3, text: "lens" },
  { kind: "curve", points: [p(0.1, 0.1), p(0.2, 0.3), p(0.4, 0.2)] },
];

describe("sanitizeAnswerDrawing", () => {
  it("keeps every known shape and its place", () => {
    const read = sanitizeAnswerDrawing({ place: "picture", shapes: allShapes() });
    expect(read.dropped).toBe(0);
    expect(read.drawing).toEqual({ place: "picture", shapes: allShapes() });
  });

  it("reads an unknown or missing place as a card of its own, and anything that is not a drawing as empty", () => {
    expect(sanitizeAnswerDrawing({ place: "wall", shapes: [] }).drawing.place).toBe("card");
    expect(sanitizeAnswerDrawing({ shapes: [{ kind: "label", x: 0.1, y: 0.1, text: "lens" }] }).drawing.place).toBe("card");
    for (const value of [null, "drawing", 42, [], { shapes: "line" }, undefined]) {
      expect(sanitizeAnswerDrawing(value).drawing.shapes).toEqual([]);
    }
  });

  it("leaves out shapes of an unknown kind and counts them, keeping the known shapes around them", () => {
    const read = sanitizeAnswerDrawing({
      shapes: [
        { kind: "line", from: p(0.1, 0.1), to: p(0.9, 0.1) },
        { kind: "image", src: "https://example.com/x.png" },
        { kind: "foreignObject", html: "<script>alert(1)</script>" },
        { kind: "html", x: 0.1, y: 0.1 },
        { kind: "script", code: "alert(1)" },
        { kind: "label", x: 0.2, y: 0.2, text: "lens" },
        "arrow",
        null,
      ],
    });
    expect(read.drawing.shapes).toEqual([
      { kind: "line", from: p(0.1, 0.1), to: p(0.9, 0.1) },
      { kind: "label", x: 0.2, y: 0.2, text: "lens" },
    ]);
    expect(read.dropped).toBe(6);
  });

  it("never copies an unknown field, so nothing like a link, color or handler can ride along", () => {
    const read = sanitizeAnswerDrawing({
      version: 9, title: "t", script: "alert(1)",
      shapes: [
        { kind: "label", x: 0.2, y: 0.2, text: "lens", href: "https://example.com", onclick: "alert(1)", fill: "#ff0000" },
        { kind: "box", x: 0.1, y: 0.1, width: 0.2, height: 0.2, style: "background:url(https://example.com)" },
      ],
    });
    expect(read.drawing.shapes).toEqual([
      { kind: "label", x: 0.2, y: 0.2, text: "lens" },
      { kind: "box", x: 0.1, y: 0.1, width: 0.2, height: 0.2 },
    ]);
    expect(JSON.stringify(read.drawing)).not.toMatch(/example\.com|alert|href|onclick|fill|style|version|script/);
  });

  it("leaves out a shape whose coordinates are not finite numbers from 0 to 1, or whose size is not positive", () => {
    const bad = [
      { kind: "line", from: p(-0.1, 0.2), to: p(0.5, 0.5) },
      { kind: "line", from: p(0.1, 0.2), to: p(1.2, 0.5) },
      { kind: "arrow", from: { x: "0.1", y: 0.2 }, to: p(0.5, 0.5) },
      { kind: "arrow", from: { x: Number.NaN, y: 0.2 }, to: p(0.5, 0.5) },
      { kind: "arrow", from: { x: 0.1, y: Number.POSITIVE_INFINITY }, to: p(0.5, 0.5) },
      { kind: "box", x: 0.5, y: 0.5, width: 0, height: 0.2 },
      { kind: "box", x: 0.5, y: 0.5, width: 0.2, height: -0.1 },
      { kind: "box", x: 0.9, y: 0.1, width: 0.3, height: 0.2 },
      { kind: "box", x: 0.1, y: 0.9, width: 0.2, height: 0.3 },
      { kind: "circle", x: 0.5, y: 0.5, r: 0 },
      { kind: "circle", x: 0.1, y: 0.5, r: 0.2 },
      { kind: "circle", x: 0.5, y: 0.95, r: 0.2 },
      { kind: "curve", points: [p(0.1, 0.1)] },
      { kind: "curve", points: [p(0.1, 0.1), p(0.2, 3)] },
      { kind: "curve", points: [p(0.1, 0.1), ...Array.from({ length: ANSWER_DRAWING_LIMITS.points }, (_, i) => p(0.5, 0.5)), "x"] },
      { kind: "label", x: 2, y: 0.2, text: "lens" },
      { kind: "label", x: 0.2, y: 0.2, text: "" },
      { kind: "label", x: 0.2, y: 0.2, text: 12 },
    ];
    const read = sanitizeAnswerDrawing({ shapes: bad });
    expect(read.drawing.shapes).toEqual([]);
    expect(read.dropped).toBe(bad.length);
  });

  it("keeps a box that touches the edge within rounding tolerance and clips the hair that crossed it", () => {
    const read = sanitizeAnswerDrawing({ shapes: [{ kind: "box", x: 0.5, y: 0.5, width: 0.5 + 1e-9, height: 0.5 }] });
    expect(read.drawing.shapes).toHaveLength(1);
    const box = read.drawing.shapes[0]!;
    expect(box.kind).toBe("box");
    if (box.kind === "box") {
      expect(box.width).toBeLessThanOrEqual(0.5);
      expect(box.x + box.width).toBeLessThanOrEqual(1);
    }
  });

  it("pulls in a circle that a model drew a little over the edge of a low card, and lets one on the picture go over its edge", () => {
    const circle = (place: string, more: object) => sanitizeAnswerDrawing({ place, height: 0.5, shapes: [{ kind: "circle", y: 0.5, ...more }] }).drawing.shapes[0];
    // The card is twice as wide as high, so a radius of 0.3 takes 0.15 of its width.
    expect(circle("card", { x: 0.15, r: 0.3 })).toMatchObject({ x: 0.15, r: 0.3 });
    expect(circle("card", { x: 0.12, r: 0.3 })).toMatchObject({ x: 0.12, r: 0.24 });
    expect(circle("card", { x: 0.05, r: 0.3 })).toBeUndefined();
    expect(circle("picture", { x: 0.02, r: 0.1 })).toMatchObject({ x: 0.02, r: 0.1 });
    expect(circle("picture", { x: 0.5, r: 0.7 })).toBeUndefined();
  });

  it("keeps the words of a part, and the name by which a line finds it", () => {
    const shapes = [
      { kind: "circle", id: "lamp", x: 0.2, y: 0.5, r: 0.1, text: " LED \n lamp " },
      { kind: "curve", id: "lens", points: [p(0.5, 0.3), p(0.55, 0.5), p(0.5, 0.7)], text: "lens" },
      { kind: "line", id: "wall", from: p(0.9, 0.2), to: p(0.9, 0.8) },
      { kind: "arrow", from: "lamp", to: "lens", text: "light" },
      { kind: "arrow", from: "lens", to: "wall" },
    ];
    const { drawing, dropped } = sanitizeAnswerDrawing({ shapes });
    expect(dropped).toBe(0);
    expect(drawing.shapes).toEqual([{ ...shapes[0], text: "LED lamp" }, ...shapes.slice(1)]);
  });

  it("leaves out only the words or the name of a part that cannot be used", () => {
    const box = { kind: "box", x: 0.1, y: 0.1, width: 0.2, height: 0.2 };
    for (const more of [{ text: "https://example.com" }, { text: "<b>lamp</b>" }, { text: 4 }, { id: "a b" }, { id: "x".repeat(ANSWER_DRAWING_LIMITS.id + 1) }, { id: 1 }])
      expect(sanitizeAnswerDrawing({ shapes: [{ ...box, ...more }] }).drawing.shapes, JSON.stringify(more)).toEqual([box]);
  });

  it("lets a line wait for a part that comes later, and leaves out one to a part that never comes or to itself", () => {
    const box = (id: string, x: number) => ({ kind: "box", id, x, y: 0.1, width: 0.2, height: 0.2 }), arrow = (from: unknown, to: unknown) => ({ kind: "arrow", from, to });
    const { drawing, dropped } = sanitizeAnswerDrawing({ shapes: [box("a", 0.1), arrow("a", "b"), arrow("a", "nowhere"), arrow("a", "a"), box("b", 0.6), arrow("b", p(0.5, 0.9))] });
    expect(drawing.shapes).toEqual([box("a", 0.1), box("b", 0.6), arrow("a", "b"), arrow("b", p(0.5, 0.9))]);
    expect(dropped).toBe(2);
  });

  it("gives a card the height that the model wants, within limits, and the picture none", () => {
    const of = (value: object) => sanitizeAnswerDrawing({ shapes: [], ...value }).drawing.height;
    expect([of({ height: 0.5 }), of({ height: 0.01 }), of({ height: 9 })]).toEqual([0.5, ANSWER_DRAWING_LIMITS.height.least, ANSWER_DRAWING_LIMITS.height.most]);
    expect([of({}), of({ height: "0.5" }), of({ height: -1 }), of({ height: 0.5, place: "picture" })]).toEqual([undefined, undefined, undefined, undefined]);
  });

  it("keeps at most the shape limit and counts everything past it as left out", () => {
    const many = Array.from({ length: ANSWER_DRAWING_LIMITS.shapes + 5 }, (_, i) => ({ kind: "line", from: p(0, i / 100), to: p(1, i / 100) }));
    const read = sanitizeAnswerDrawing({ shapes: many });
    expect(read.drawing.shapes).toHaveLength(ANSWER_DRAWING_LIMITS.shapes);
    expect(read.dropped).toBe(5);
  });

  it("refuses a label that holds a script, markup or an address, and keeps a harmless one", () => {
    const dangerous = [
      "<script>alert(1)</script>", "<b>lens</b>", "<img src=x>", "javascript:alert(1)", "JavaScript:void(0)",
      "data:text/html,<script>", "file:///etc/passwd", "https://example.com/diagram", "http://192.168.0.1/",
      "www.example.com", "example.com", "docs.solum.kr", "lens@example.com", "192.168.0.1", "ftp://host/file",
      "mailto:someone@example.com",
    ];
    const safe = ["Lens", "f/2.8", "v1.0", "e.g. the lamp", "3.5 mm", "LED panel", "렌즈", "光", "A → B", "1:4"];
    for (const text of dangerous) {
      expect(looksLikeAddressOrScript(text), text).toBe(true);
      expect(sanitizeAnswerDrawing({ shapes: [{ kind: "label", x: 0.1, y: 0.1, text }] }).drawing.shapes, text).toEqual([]);
    }
    for (const text of safe) {
      expect(looksLikeAddressOrScript(text), text).toBe(false);
      expect(sanitizeAnswerDrawing({ shapes: [{ kind: "label", x: 0.1, y: 0.1, text }] }).drawing.shapes, text).toEqual([
        { kind: "label", x: 0.1, y: 0.1, text },
      ]);
    }
  });

  it("folds whitespace in a label, refuses control characters, and cuts a long label at its limit", () => {
    const folded = sanitizeAnswerDrawing({ shapes: [{ kind: "label", x: 0.1, y: 0.1, text: "  light\n source\there  " }] });
    expect(folded.drawing.shapes).toEqual([{ kind: "label", x: 0.1, y: 0.1, text: "light source here" }]);
    expect(sanitizeAnswerDrawing({ shapes: [{ kind: "label", x: 0.1, y: 0.1, text: "lens\u0000" }] }).drawing.shapes).toEqual([]);
    expect(sanitizeAnswerDrawing({ shapes: [{ kind: "label", x: 0.1, y: 0.1, text: "   " }] }).drawing.shapes).toEqual([]);
    const long = "가".repeat(ANSWER_DRAWING_LIMITS.label + 25);
    const cut = sanitizeAnswerDrawing({ shapes: [{ kind: "label", x: 0.1, y: 0.1, text: long }] }).drawing.shapes[0]!;
    expect(cut.kind).toBe("label");
    if (cut.kind === "label") {
      expect([...cut.text]).toHaveLength(ANSWER_DRAWING_LIMITS.label);
      expect(cut.text.endsWith("…")).toBe(true);
    }
  });
});

describe("parseDrawnAnswer", () => {
  const block = (value: unknown) => "```solum-drawing\n" + JSON.stringify(value) + "\n```";

  it("leaves an answer without a block exactly as it was", () => {
    const answer = "The lamp sends light through the panel.\n\n```json\n{\"a\":1}\n```";
    expect(parseDrawnAnswer(answer)).toEqual({ sentences: answer, dropped: 0, hasDrawingBlock: false });
    expect(parseDrawnAnswer("")).toEqual({ sentences: "", dropped: 0, hasDrawingBlock: false });
  });

  it("takes the sentences before the block and the drawing that follows", () => {
    const drawing: AnswerDrawing = { place: "card", shapes: allShapes() };
    const answer = `The lamp is at the back, the panel in front of it, and the lens at the front.\n\n${block(drawing)}\n`;
    const parsed = parseDrawnAnswer(answer);
    expect(parsed.hasDrawingBlock).toBe(true);
    expect(parsed.sentences).toBe("The lamp is at the back, the panel in front of it, and the lens at the front.");
    expect(parsed.drawing).toEqual(drawing);
    expect(parsed.dropped).toBe(0);
  });

  it("strips the block from the middle of an answer too, and reads picture coordinates", () => {
    const drawing = { place: "picture", shapes: [{ kind: "circle", x: 0.8, y: 0.3, r: 0.1 }] };
    const parsed = parseDrawnAnswer(`First sentence.\n\n${block(drawing)}\n\nLast sentence.`);
    expect(parsed.sentences).toBe("First sentence.\n\nLast sentence.");
    expect(parsed.drawing).toEqual(drawing);
  });

  it("draws a block with an unknown shape or a bad label without the part it cannot use", () => {
    const parsed = parseDrawnAnswer(block({
      shapes: [
        { kind: "line", from: p(0.1, 0.1), to: p(0.9, 0.1) },
        { kind: "image", src: "https://example.com/a.png" },
        { kind: "label", x: 0.2, y: 0.2, text: "https://example.com" },
        { kind: "label", x: 0.2, y: 0.6, text: "<script>alert(1)</script>" },
        { kind: "label", x: 0.4, y: 0.4, text: "lens" },
      ],
    }));
    expect(parsed.drawing?.shapes).toEqual([
      { kind: "line", from: p(0.1, 0.1), to: p(0.9, 0.1) },
      { kind: "label", x: 0.4, y: 0.4, text: "lens" },
    ]);
    expect(parsed.dropped).toBe(3);
  });

  it("gives no drawing for broken JSON, but still keeps its raw text out of the sentences", () => {
    const parsed = parseDrawnAnswer("The panel guides the light.\n\n```solum-drawing\n{not json\n```");
    expect(parsed.hasDrawingBlock).toBe(true);
    expect(parsed.sentences).toBe("The panel guides the light.");
    expect(parsed.drawing).toBeUndefined();
  });

  it("gives no drawing for a block whose every shape was left out, and hides the block", () => {
    const parsed = parseDrawnAnswer("Answer.\n\n" + block({ shapes: [{ kind: "html", x: 0, y: 0 }] }));
    expect(parsed.sentences).toBe("Answer.");
    expect(parsed.drawing).toBeUndefined();
  });

  it("gives each shape as soon as it is complete, and never changes what is there already", () => {
    const shapes = [
      { kind: "box", id: "a", x: 0.05, y: 0.3, width: 0.25, height: 0.4, text: 'say "hi" {or} [not]' },
      { kind: "arrow", from: "a", to: "b", text: "light" },
      { kind: "circle", id: "b", x: 0.8, y: 0.5, r: 0.15, text: "\\ lens" },
      { kind: "label", x: 0.4, y: 0.9, text: "and so on" },
    ];
    const answer = `The lamp lights the lens.\n\n${block({ place: "card", height: 0.5, shapes })}`, whole = parseDrawnAnswer(answer).drawing!;
    expect(whole.shapes.map(({ kind }) => kind)).toEqual(["box", "circle", "arrow", "label"]);
    const counts = new Set<number>();
    for (let at = 0; at <= answer.length; at++) {
      const { sentences, drawing } = parseDrawnAnswer(answer.slice(0, at));
      // Nothing of the block is ever read as words, not even half of its fence.
      expect("The lamp lights the lens.".startsWith(sentences.replace(/\s*`{0,3}$/, "")), sentences).toBe(true);
      expect(drawing?.shapes ?? []).toEqual(whole.shapes.slice(0, drawing?.shapes.length ?? 0));
      if (drawing) expect(drawing).toMatchObject({ place: "card", height: 0.5 });
      counts.add(drawing?.shapes.length ?? 0);
    }
    expect([...counts]).toEqual([0, 1, 3, 4]);
  });

  it("waits for the place, so that no shape moves from a card to the picture", () => {
    const begun = '```solum-drawing\n{"shapes":[{"kind":"label","x":0.1,"y":0.1,"text":"lens"},';
    expect(parseDrawnAnswer(begun).drawing).toBeUndefined();
    expect(parseDrawnAnswer(begun.replace("{", '{"place":"picture",')).drawing).toEqual({ place: "picture", shapes: [{ kind: "label", x: 0.1, y: 0.1, text: "lens" }] });
  });

  it("draws what is right in a block that ends wrongly", () => {
    const { drawing, sentences } = parseDrawnAnswer('Answer.\n\n```solum-drawing\n{"place":"card","shapes":[{"kind":"label","x":0.1,"y":0.1,"text":"lens"},{"kind":"label","x":0.1 "y":0.3},{"kind":"label","x":0.1,"y":0.5,"text":"lamp"}\n```');
    expect(drawing?.shapes).toEqual([{ kind: "label", x: 0.1, y: 0.1, text: "lens" }, { kind: "label", x: 0.1, y: 0.5, text: "lamp" }]);
    expect(sentences).toBe("Answer.");
  });

  it("takes an unfinished block out while the answer is still arriving, and draws nothing before its first shape is there", () => {
    const answer = "The light goes from the lamp to the lens.\n\n```solum-drawing\n{\"shapes\":[{\"kind\":\"arrow\",";
    const parsed = parseDrawnAnswer(answer);
    expect(parsed.hasDrawingBlock).toBe(true);
    expect(parsed.sentences).toBe("The light goes from the lamp to the lens.");
    expect(parsed.drawing).toBeUndefined();
    expect(parsed.sentences).not.toContain("solum-drawing");
    expect(parsed.sentences).not.toContain("shapes");
  });

  it("reads CRLF line endings and an uppercase tag, and uses the first block that has a drawable shape", () => {
    const broken = "```SOLUM-DRAWING\r\nnot-json\r\n```";
    const good = "```Solum-Drawing\r\n" + JSON.stringify({ shapes: [{ kind: "label", x: 0.1, y: 0.5, text: "lamp" }] }) + "\r\n```";
    const parsed = parseDrawnAnswer(`Sentences.\r\n\r\n${broken}\r\n\r\n${good}`);
    expect(parsed.sentences).toBe("Sentences.");
    expect(parsed.drawing?.shapes).toEqual([{ kind: "label", x: 0.1, y: 0.5, text: "lamp" }]);
  });
});

describe("the drawing instruction for the model", () => {
  it("names the block, every known shape and the rules, and fits the annotation context budget", () => {
    expect(ANSWER_DRAWING_INSTRUCTION).toContain("```solum-drawing");
    for (const word of ["line", "arrow", "box", "circle", "label", "curve", "picture", "card", "0 to 1", "positions in the whole screen as in \"region\"", "no links, addresses, code, HTML or scripts"]) {
      expect(ANSWER_DRAWING_INSTRUCTION).toContain(word);
    }
    const ctx = buildAnnotationContext(makeAnnotation({
      anchor: { kind: "screen", at: 1, app: "Notes", title: "t" },
      marks: [{ kind: "box", rect: { x: 0.1, y: 0.1, width: 0.2, height: 0.2 } }],
      text: "a".repeat(ANNOTATION_LIMITS.text + 500),
    }));
    expect(ctx.prompt).toContain(ANSWER_DRAWING_INSTRUCTION);
    expect(ctx.characters).toBe(ctx.prompt.length);
    expect(ctx.characters).toBeLessThan(ANNOTATION_LIMITS.text + 2000);
  });

  it("gives both instructions the same shapes, and an example that is drawn whole", () => {
    for (const text of [ANSWER_DRAWING_INSTRUCTION, MARK_ANSWER_INSTRUCTION]) for (const { kind } of allShapes()) expect(text).toContain(`"${kind}"`);
    const example = JSON.parse(/^\{"place".*$/m.exec(MARK_ANSWER_INSTRUCTION)![0]) as { shapes: unknown[] }, { drawing, dropped } = sanitizeAnswerDrawing(example);
    expect([drawing.shapes, dropped]).toEqual([example.shapes, 0]);
  });
});
