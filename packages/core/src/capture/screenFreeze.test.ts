import { describe, expect, it } from "vitest";
import { annotationRegion, readAnnotation } from "./annotation.js";
import {
  FREEZE_LEAST, FREEZE_TOOLS, freezeAnnotation, freezeEscape, freezeMark, freezeMarkFromBox, freezeQuestion, freezeRegion,
  isFrozenScreen, undoFreezeMark, type FrozenScreen,
} from "./screenFreeze.js";

const rounded = (value: unknown) => JSON.parse(JSON.stringify(value, (_, part) => typeof part === "number" ? Math.round(part * 1000) / 1000 : part));
const screen: FrozenScreen = {
  state: "frozen", id: "12345678-1234-4234-8234-123456789abc", at: "2027-01-02T01:30:00.000Z",
  app: "Browser", title: "A projector page", text: "The lamp is behind the panel.", picture: "/9j/AAAA",
};

describe("drawing on a frozen screen", () => {
  it("offers a pen, a circle, an arrow and a highlighter", () => {
    expect([...FREEZE_TOOLS]).toEqual(["pen", "circle", "arrow", "highlight"]);
  });

  it("makes one mark of a pen stroke, without repeated points", () => {
    expect(freezeMark("pen", [{ x: 0.1, y: 0.2 }])).toBeUndefined();
    expect(freezeMark("pen", [{ x: 0.1, y: 0.2 }, { x: 0.1, y: 0.2 }])).toBeUndefined();
    expect(freezeMark("pen", [{ x: 0.1, y: 0.2 }, { x: 0.1, y: 0.2 }, { x: 0.3, y: 0.4 }])).toEqual({ kind: "pen", points: [{ x: 0.1, y: 0.2 }, { x: 0.3, y: 0.4 }] });
    // Outside the picture and not a number are kept inside, never sent as they came.
    expect(rounded(freezeMark("pen", [{ x: -1, y: 0.5 }, { x: 2, y: Number.NaN }, { x: 2, y: 0.5 }]))).toEqual({ kind: "pen", points: [{ x: 0, y: 0.5 }, { x: 1, y: 0.5 }] });
    const many = Array.from({ length: 900 }, (_, i) => ({ x: i / 1000, y: i / 2000 }));
    expect((freezeMark("pen", many) as { points: unknown[] }).points.length).toBe(512);
  });

  it("makes a circle or a highlighter from a drag and keeps a click out", () => {
    expect(freezeMark("circle", [{ x: 0.5, y: 0.5 }])).toBeUndefined();
    expect(freezeMark("circle", [{ x: 0.5, y: 0.5 }, { x: 0.501, y: 0.501 }])).toBeUndefined();
    expect(rounded(freezeMark("circle", [{ x: 0.6, y: 0.7 }, { x: 0.2, y: 0.3 }]))).toEqual({ kind: "circle", rect: { x: 0.2, y: 0.3, width: 0.4, height: 0.4 } });
    // A straight drag still has the least side, and the box stays inside.
    expect(rounded(freezeMark("highlight", [{ x: 0.3, y: 0.5 }, { x: 0.9, y: 0.5 }]))).toEqual({ kind: "highlight", rect: { x: 0.3, y: 0.49, width: 0.6, height: 0.02 } });
    expect(rounded(freezeMark("highlight", [{ x: 0.9, y: 0.99 }, { x: 0.99, y: 1 }]))).toEqual({ kind: "highlight", rect: { x: 0.9, y: 0.98, width: 0.09, height: 0.02 } });
    // A drag of less than the least side in both directions is a click and marks nothing.
    expect(freezeMark("highlight", [{ x: 0.99, y: 0.99 }, { x: 1, y: 1 }])).toBeUndefined();
  });

  it("makes an arrow between its two ends, and not of a click", () => {
    expect(freezeMark("arrow", [{ x: 0.2, y: 0.3 }, { x: 0.21, y: 0.3 }])).toBeUndefined();
    expect(freezeMark("arrow", [{ x: 0.2, y: 0.3 }, { x: 0.8, y: 0.6 }])).toEqual({ kind: "arrow", from: { x: 0.2, y: 0.3 }, to: { x: 0.8, y: 0.6 } });
  });

  it("marks the keyboard box with whichever tool is chosen", () => {
    const box = { x: 0.35, y: 0.35, width: 0.3, height: 0.2 };
    expect(freezeMarkFromBox("circle", box)).toEqual({ kind: "circle", rect: box });
    expect(freezeMarkFromBox("arrow", box)).toEqual({ kind: "arrow", from: { x: 0.35, y: 0.35 }, to: { x: 0.65, y: 0.55 } });
    expect(freezeMarkFromBox("pen", box)).toEqual({ kind: "pen", points: [{ x: 0.35, y: 0.45 }, { x: 0.65, y: 0.45 }] });
    // Every one of them is a mark the annotation model accepts.
    for (const tool of FREEZE_TOOLS) {
      const mark = freezeMarkFromBox(tool, box), annotation = freezeAnnotation({ at: 1, marks: [mark] });
      expect(readAnnotation(annotation).marks).toEqual([mark]);
    }
  });

  it("takes back one mark at a time and leaves the rest", () => {
    const one = freezeMark("circle", [{ x: 0.1, y: 0.1 }, { x: 0.3, y: 0.3 }])!;
    const two = freezeMark("arrow", [{ x: 0.5, y: 0.5 }, { x: 0.8, y: 0.8 }])!;
    expect(undoFreezeMark([one, two])).toEqual([one]);
    expect(undoFreezeMark([one])).toEqual([]);
    expect(undoFreezeMark([])).toEqual([]);
  });

  it("makes Escape staged: the stroke, then the question, then the overlay", () => {
    expect(freezeEscape({ drawing: true, stage: "draw" })).toBe("stroke");
    expect(freezeEscape({ drawing: true, stage: "ask" })).toBe("stroke");
    expect(freezeEscape({ drawing: false, stage: "ask" })).toBe("question");
    expect(freezeEscape({ drawing: false, stage: "draw" })).toBe("close");
  });
});

describe("the marked part of the frozen screen", () => {
  it("boxed around all marks, with the least side and inside the frame", () => {
    expect(freezeRegion([])).toBeUndefined();
    const pen = freezeMark("pen", [{ x: 0.2, y: 0.3 }, { x: 0.5, y: 0.4 }])!;
    const arrow = freezeMark("arrow", [{ x: 0.4, y: 0.7 }, { x: 0.4, y: 0.7 }]);
    expect(arrow).toBeUndefined();
    const point = freezeMark("circle", [{ x: 0.4, y: 0.7 }, { x: 0.42, y: 0.72 }])!;
    expect(rounded(freezeRegion([pen, point]))).toEqual({ x: 0.2, y: 0.3, width: 0.3, height: 0.42 });
    // A straight pen line on the top edge still has the least height, below the edge.
    const edge = freezeMark("pen", [{ x: 0.2, y: 1 }, { x: 0.6, y: 1 }])!;
    expect(rounded(freezeRegion([edge]))).toEqual({ x: 0.2, y: 0.98, width: 0.4, height: FREEZE_LEAST });
    // Every region is a box the daemon's annotation reader takes.
    const box = freezeRegion([pen, point])!;
    expect(readAnnotation({ version: 1, anchor: { kind: "screen", at: 1 }, region: box, marks: [] }).region).toEqual(box);
  });

  it("keeps the question trimmed and bounded, and a blank one is the default ask", () => {
    expect(freezeQuestion("   ")).toBeUndefined();
    expect(freezeQuestion("  How does this work?  ")).toBe("How does this work?");
    expect(freezeQuestion("가".repeat(1200))).toHaveLength(1000);
  });

  it("hands the frozen screen to the same annotation model as every other mark", () => {
    const marks = [freezeMark("circle", [{ x: 0.2, y: 0.2 }, { x: 0.5, y: 0.5 }])!, freezeMark("arrow", [{ x: 0.6, y: 0.6 }, { x: 0.9, y: 0.9 }])!];
    const annotation = freezeAnnotation({ at: Date.parse(screen.at), app: screen.app, title: screen.title, marks, question: "How does this work?", text: screen.text });
    expect(annotation.anchor).toEqual({ kind: "screen", at: Date.parse(screen.at), app: "Browser", title: "A projector page" });
    expect(annotation.marks).toEqual(marks);
    expect(annotation.question).toBe("How does this work?");
    expect(rounded(annotationRegion(annotation))).toEqual({ x: 0.2, y: 0.2, width: 0.7, height: 0.7 });
    // Unknown shapes never get through the model.
    expect(() => readAnnotation({ ...annotation, marks: [{ kind: "script", text: "x" }] })).toThrow();
  });

  it("takes only a frozen screen with an id, a time and a JPEG as the answer", () => {
    expect(isFrozenScreen(screen)).toBe(true);
    expect(isFrozenScreen({ ...screen, id: "not-an-id" })).toBe(false);
    expect(isFrozenScreen({ ...screen, at: "never" })).toBe(false);
    expect(isFrozenScreen({ ...screen, picture: "" })).toBe(false);
    expect(isFrozenScreen({ ...screen, picture: "data:image/jpeg;base64,/9j/" })).toBe(false);
    expect(isFrozenScreen({ ...screen, picture: "<script>" })).toBe(false);
    expect(isFrozenScreen({ state: "refused", reason: "permission" })).toBe(false);
    expect(isFrozenScreen(null)).toBe(false);
  });
});
