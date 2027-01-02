/**
 * A drawn answer to a question about a marked part of the screen (issue 954).
 *
 * When a model answers a question about something the user circled, words alone are often not the easiest
 * explanation: the answer may carry a small drawing beside its sentences. The drawing is never a picture
 * made of pixels. It is a short list of known shapes — lines, arrows, boxes, circles, labels and simple
 * curves — that the model describes and Solum itself draws. That keeps it sharp at any size, quick to show,
 * readable aloud, and usable with every model that can write (no model has to be able to make an image).
 *
 * This module is the pure, fail-closed half of that:
 *
 * - the value of a drawing (`AnswerDrawing`) and its limits;
 * - `sanitizeAnswerDrawing`, which reads a value of unknown origin (a model's JSON) and keeps only the
 *   known shapes with finite coordinates from 0 to 1. A shape of an unknown kind, an unknown field, a
 *   coordinate outside the frame, a curve with too few or too many points, or a label that holds a script,
 *   markup or an address (a link, a host name, an e-mail address, an IP address, a `javascript:` or `data:`
 *   address) is left out — never repaired into something else, and never executed or loaded. Nothing here
 *   fetches, loads or opens anything; the drawing is only data;
 * - `parseDrawnAnswer`, which takes a model's answer text apart into its sentences and the optional
 *   `solum-drawing` fenced block after them. An unfinished or broken block is still taken out of the
 *   sentences so its raw JSON never shows as text, while no drawing is given until the whole block is there
 *   and holds at least one known shape;
 * - `smoothAnswerPath`, the path for a curve in the drawing's own box (600 by 600, so every coordinate from
 *   0 to 1 is the same length in both directions and a circle stays a circle);
 * - `ANSWER_DRAWING_INSTRUCTION`, the one paragraph appended to the annotation context that tells a model
 *   the block and the shapes it may use.
 *
 * Coordinates are fractions of the thing the drawing stands on, 0 to 1, with (0, 0) at the top left —
 * the same convention as the annotation selection (`annotation.ts`). `place` says what that is:
 * `"picture"` draws the shapes on the picture of the whole screen ("this part here is the lens"), `"card"`
 * draws them in a card of their own. An unknown place is read as `"card"`.
 *
 * The desktop app imports this file too, so nothing here may need Node at run time.
 */

/** Most of anything a drawing may hold. They bound what a model can make Solum draw and what is kept. */
export const ANSWER_DRAWING_LIMITS = {
  /** Shapes in one drawing, in the order they are drawn. */
  shapes: 32,
  /** A label's text, in code points. */
  label: 80,
  /** Points of one curve. */
  points: 96,
} as const;

/** The drawing's own box. Square, so a coordinate from 0 to 1 covers the same distance both ways. */
export const ANSWER_DRAWING_BOX = { width: 600, height: 600 } as const;

/** What the drawing stands on: the marked picture itself, or a card of its own. */
export type AnswerDrawingPlace = "card" | "picture";

/** A point in the drawing, each value from 0 to 1. */
export interface AnswerDrawingPoint {
  x: number;
  y: number;
}

/**
 * One shape of a drawn answer. Every shape carries only the fields its kind names; an extra field in what
 * a model wrote (a color, a link, a handler) is never read and never kept.
 *
 * - `line` and `arrow` run from `from` to `to`;
 * - `box` starts at `x`, `y` (its top-left corner) and has a `width` and a `height` greater than 0;
 * - `circle` is centred on `x`, `y` with a radius `r` greater than 0;
 * - `curve` is a smooth line through 2 to `ANSWER_DRAWING_LIMITS.points` points;
 * - `label` is a short word or phrase whose left end sits at `x`, `y`.
 */
export type AnswerDrawingShape =
  | { kind: "line"; from: AnswerDrawingPoint; to: AnswerDrawingPoint }
  | { kind: "arrow"; from: AnswerDrawingPoint; to: AnswerDrawingPoint }
  | { kind: "box"; x: number; y: number; width: number; height: number }
  | { kind: "circle"; x: number; y: number; r: number }
  | { kind: "label"; x: number; y: number; text: string }
  | { kind: "curve"; points: AnswerDrawingPoint[] };

/** A drawing that Solum itself can draw: only known shapes, already clean. */
export interface AnswerDrawing {
  place: AnswerDrawingPlace;
  shapes: AnswerDrawingShape[];
}

/** What reading a value of unknown origin gave: the clean drawing and how many shapes were left out. */
export interface AnswerDrawingRead {
  drawing: AnswerDrawing;
  dropped: number;
}

/** A model's answer taken apart: the sentences that stay, and the drawing that follows them, if any. */
export interface ParsedDrawnAnswer {
  /** The answer without the `solum-drawing` block. When there is no block, the answer exactly as given. */
  sentences: string;
  /** The clean drawing, only when a complete block held at least one known shape. */
  drawing?: AnswerDrawing;
  /** Shapes left out of the drawing that was used (unknown kind, outside the frame, an address, ...). */
  dropped: number;
  /** True when the answer carried a `solum-drawing` block, complete or not. */
  hasDrawingBlock: boolean;
}

/**
 * What a model is told about a drawn answer. One paragraph, short enough to stay inside the annotation
 * context's character budget, and static: nothing from the screen or the user is ever put in it.
 */
export const ANSWER_DRAWING_INSTRUCTION = `When a small drawing would make the explanation clearer, add after the sentences one fenced code block beginning with \`\`\`solum-drawing and ending with \`\`\`, holding only JSON: {"place":"card","shapes":[...]}. "place" is "picture" to draw on the screen itself, at positions in the whole screen as in "region", or "card" for a drawing of its own. Shapes: {"kind":"line","from":{"x":0.1,"y":0.2},"to":{"x":0.5,"y":0.2}}; {"kind":"arrow","from":{...},"to":{...}}; {"kind":"box","x":0.1,"y":0.1,"width":0.3,"height":0.2}; {"kind":"circle","x":0.5,"y":0.5,"r":0.2} (x and y are the centre); {"kind":"label","x":0.2,"y":0.3,"text":"lens"} (x and y are the left end of the text); {"kind":"curve","points":[{"x":0.1,"y":0.1},{"x":0.2,"y":0.3}]}. Coordinates are 0 to 1 from the top left. At most 32 shapes, a few plain words per label; no links, addresses, code, HTML or scripts and no other kind.`;

/** Floating point may put a corner a hair past 1 after a calculation; anything further is outside. */
const EDGE_SLACK = 1e-6;

/** Characters that have no place in a label: control characters, before and after trimming. */
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/;

/** A link with a scheme: http://, https://, ftp://, and every other `scheme://`. */
const LINK_SCHEME = /[a-z][a-z0-9+.-]*:\/\//i;
/** Schemes that carry a script, data or a local file even without `//`. */
const SCHEME = /\b(?:mailto|javascript|vbscript|data|file|tel|ftp):/i;
/** A host name with www. in front. */
const WWW = /\bwww\.[a-z0-9-]/i;
/** An e-mail address. */
const EMAIL = /[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/i;
/** A dotted address, IPv4. */
const IPV4 = /\b\d{1,3}(?:\.\d{1,3}){3}\b/;
/** A host name with a common top-level domain: example.com, docs.solum.kr, and the like. */
const HOST = /\b(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+(?:com|net|org|edu|gov|info|io|dev|app|ai|co|me|kr|se|jp|cn|uk|de|fr|es|tv|xyz|ly|gg|to)(?![a-z0-9-])/i;

/**
 * True when a piece of text holds an address or a script: a link, a host name, an e-mail or IP address,
 * a `javascript:` or `data:` address, or angle brackets of markup. A label with any of these is left out
 * of the drawing instead of being cleaned, so nothing that reads like a place to load from or a script
 * ever reaches the screen.
 */
export function looksLikeAddressOrScript(text: string): boolean {
  return text.includes("<") || text.includes(">") || LINK_SCHEME.test(text) || SCHEME.test(text)
    || WWW.test(text) || EMAIL.test(text) || IPV4.test(text) || HOST.test(text);
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

/** At most `limit` code points. A longer text ends with an ellipsis, and no character is cut in half. */
function clip(text: string, limit: number): string {
  const points = [...text];
  return points.length <= limit ? text : `${points.slice(0, limit - 1).join("")}…`;
}

/** A coordinate from 0 to 1, or `undefined` for anything else (a string, NaN, Infinity, outside the frame). */
function readUnit(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 1 ? value : undefined;
}

function readPoint(value: unknown): AnswerDrawingPoint | undefined {
  if (!isRecord(value)) return undefined;
  const x = readUnit(value.x), y = readUnit(value.y);
  return x === undefined || y === undefined ? undefined : { x, y };
}

/**
 * A label's text, or `undefined` when the label must be left out. Whitespace (line breaks too) is folded
 * into single spaces, control characters are refused, an empty text is refused, and a text with an
 * address or a script is refused whole. A long but harmless text is cut to the label limit.
 */
function readLabel(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const folded = value.replace(/[\t\n\r\f\v ]+/g, " ");
  if (CONTROL.test(folded)) return undefined;
  const trimmed = folded.trim();
  if (!trimmed || looksLikeAddressOrScript(trimmed)) return undefined;
  const cut = clip(trimmed, ANSWER_DRAWING_LIMITS.label);
  return cut || undefined;
}

/** One shape of unknown origin, cleaned, or `undefined` when it is not a shape this code draws. */
function readShape(value: unknown): AnswerDrawingShape | undefined {
  if (!isRecord(value)) return undefined;
  const kind = value.kind;
  if (kind === "line" || kind === "arrow") {
    const from = readPoint(value.from), to = readPoint(value.to);
    return from && to ? { kind, from, to } : undefined;
  }
  if (kind === "box") {
    const x = readUnit(value.x), y = readUnit(value.y);
    const width = typeof value.width === "number" && Number.isFinite(value.width) ? value.width : undefined;
    const height = typeof value.height === "number" && Number.isFinite(value.height) ? value.height : undefined;
    if (x === undefined || y === undefined || width === undefined || height === undefined) return undefined;
    if (width <= 0 || height <= 0 || x + width > 1 + EDGE_SLACK || y + height > 1 + EDGE_SLACK) return undefined;
    return { kind, x, y, width: Math.min(width, 1 - x), height: Math.min(height, 1 - y) };
  }
  if (kind === "circle") {
    const x = readUnit(value.x), y = readUnit(value.y);
    const r = typeof value.r === "number" && Number.isFinite(value.r) ? value.r : undefined;
    if (x === undefined || y === undefined || r === undefined || r <= 0) return undefined;
    if (x - r < -EDGE_SLACK || x + r > 1 + EDGE_SLACK || y - r < -EDGE_SLACK || y + r > 1 + EDGE_SLACK) return undefined;
    return { kind, x, y, r: Math.min(r, x, 1 - x, y, 1 - y) };
  }
  if (kind === "label") {
    const x = readUnit(value.x), y = readUnit(value.y), text = readLabel(value.text);
    return x !== undefined && y !== undefined && text !== undefined ? { kind, x, y, text } : undefined;
  }
  if (kind === "curve") {
    const { points } = value;
    if (!Array.isArray(points) || points.length < 2 || points.length > ANSWER_DRAWING_LIMITS.points) return undefined;
    const clean: AnswerDrawingPoint[] = [];
    for (const point of points) {
      const read = readPoint(point);
      if (!read) return undefined;
      clean.push(read);
    }
    return { kind, points: clean };
  }
  return undefined;
}

/**
 * Reads a drawing of unknown origin (a model's JSON, stored or restored) and returns only what Solum can
 * draw: known shapes with coordinates from 0 to 1. Never throws: a value that is not an object, has no
 * `shapes` list, or has shapes of an unknown kind gives an empty drawing, or a drawing of the shapes that
 * were known, with `dropped` counting the shapes left out. Out-of-frame shapes and labels holding a
 * script, markup or an address are left out whole, as are shapes over the limit. Unknown fields are never
 * copied, so nothing outside the known shapes can travel on the drawing.
 */
export function sanitizeAnswerDrawing(value: unknown): AnswerDrawingRead {
  if (!isRecord(value)) return { drawing: { place: "card", shapes: [] }, dropped: 0 };
  const place: AnswerDrawingPlace = value.place === "picture" ? "picture" : "card";
  if (!Array.isArray(value.shapes)) return { drawing: { place, shapes: [] }, dropped: 0 };
  const shapes: AnswerDrawingShape[] = [];
  let dropped = Math.max(0, value.shapes.length - ANSWER_DRAWING_LIMITS.shapes);
  for (const raw of value.shapes.slice(0, ANSWER_DRAWING_LIMITS.shapes)) {
    const shape = readShape(raw);
    if (shape) shapes.push(shape);
    else dropped++;
  }
  return { drawing: { place, shapes }, dropped };
}

/** The opening of a `solum-drawing` fenced block, complete or still arriving. */
const BLOCK_OPEN = /```solum-drawing/i;
const COMPLETE_BLOCK = /```solum-drawing[ \t]*\r?\n([\s\S]*?)```/gi;
const UNFINISHED_BLOCK = /```solum-drawing[ \t]*(?:\r?\n[\s\S]*)?$/i;

/** Whitespace left behind where a block was taken out: no trailing spaces, no more than one blank line. */
function tidySentences(text: string): string {
  return text.replace(/\r\n?/g, "\n").replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
}

/**
 * Takes a model's answer apart: the sentences first, and after them the drawing that a `solum-drawing`
 * fenced block holds. The block is always taken out of the sentences, also when its JSON is broken or the
 * block is still arriving (no closing fence yet), so raw JSON never shows as text. A drawing is returned
 * only for a complete block whose JSON holds at least one known shape; when several blocks are present the
 * first one with a drawable shape is used. A block to a model that saw screen data is data as well: it is
 * sanitized by `sanitizeAnswerDrawing` before anything can draw it.
 */
export function parseDrawnAnswer(answer: string): ParsedDrawnAnswer {
  if (typeof answer !== "string" || !BLOCK_OPEN.test(answer)) {
    return { sentences: typeof answer === "string" ? answer : "", dropped: 0, hasDrawingBlock: false };
  }
  const blocks = [...answer.matchAll(COMPLETE_BLOCK)];
  if (!blocks.length) {
    const open = UNFINISHED_BLOCK.exec(answer);
    const sentences = open ? tidySentences(answer.slice(0, open.index)) : answer;
    return { sentences, dropped: 0, hasDrawingBlock: true };
  }
  let sentences = answer;
  for (const block of blocks) sentences = sentences.replace(block[0], "\n");
  // A second block that is still arriving is taken out too, so its raw JSON stays out of the sentences.
  const rest = UNFINISHED_BLOCK.exec(sentences);
  if (rest) sentences = sentences.slice(0, rest.index);
  sentences = tidySentences(sentences);
  for (const block of blocks) {
    let value: unknown;
    try {
      value = JSON.parse(block[1]!.trim());
    } catch {
      continue;
    }
    const read = sanitizeAnswerDrawing(value);
    if (read.drawing.shapes.length) {
      return { sentences, drawing: read.drawing, dropped: read.dropped, hasDrawingBlock: true };
    }
  }
  return { sentences, dropped: 0, hasDrawingBlock: true };
}

/**
 * The path of a smooth curve through the points, in the drawing's box, for a `path` element. It meets each
 * middle point with a quadratic bend, the same way the Timeline's own drawing does. With no points it is
 * an empty path.
 */
export function smoothAnswerPath(points: readonly AnswerDrawingPoint[], box: { width: number; height: number } = ANSWER_DRAWING_BOX): string {
  const at = ({ x, y }: AnswerDrawingPoint) => `${Math.round(x * box.width)} ${Math.round(y * box.height)}`;
  return points.map((point, index) => {
    const next = points[index + 1];
    return !index ? `M${at(point)}` : next ? `Q${at(point)} ${at({ x: (point.x + next.x) / 2, y: (point.y + next.y) / 2 })}` : `L${at(point)}`;
  }).join("");
}
