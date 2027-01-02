/**
 * A drawn answer to a question about a marked part of the screen (issue 954).
 *
 * When a model answers a question about something the user circled, words alone are often not the easiest
 * explanation: the answer may carry a small drawing beside its sentences. The drawing is never a picture
 * made of pixels. It is a list of known shapes in twelve colors, from boxes and arrows to outlines, pictures of
 * things and what fills a space, that the model describes and Solum itself draws. That keeps it sharp at any size,
 * quick to show, readable aloud, and usable with every model that can write (no model has to be able to make an image).
 *
 * This module is the pure, fail-closed half of that:
 *
 * - the value of a drawing (`AnswerDrawing`) and its limits;
 * - `sanitizeAnswerDrawing`, which reads a value of unknown origin (from a model's lines or its JSON) and keeps only the
 *   known shapes with finite coordinates from 0 to 1. A shape of an unknown kind, an unknown field, a
 *   coordinate outside the frame, a curve with too few or too many points, or a label that holds a script,
 *   markup or an address (a link, a host name, an e-mail address, an IP address, a `javascript:` or `data:`
 *   address) is left out — never repaired into something else, and never executed or loaded. Nothing here
 *   fetches, loads or opens anything; the drawing is only data;
 * - `parseDrawnAnswer`, which takes a model's answer text apart into its sentences and the optional
 *   `solum-drawing` fenced block after them, in lines (`drawingLines.ts`) or as JSON. An unfinished or broken block is
 *   still taken out of the sentences so that it never shows as text. While the block arrives, each shape that is
 *   complete is given at once, so that the drawing is made in front of the person who asked;
 * - `MARK_ANSWER_INSTRUCTION`, what a model is told about a question that was asked in front of the screen, in lines, and
 *   `ANSWER_DRAWING_INSTRUCTION`, the one paragraph for the annotation context, which has room only for simple shapes in JSON.
 *
 * Coordinates are fractions of the thing the drawing stands on, 0 to 1, with (0, 0) at the top left —
 * the same convention as the annotation selection (`annotation.ts`). `place` says what that is:
 * `"picture"` draws the shapes on the picture of the whole screen ("this part here is the lens"), `"card"`
 * draws them in a card of their own. An unknown place is read as `"card"`.
 *
 * A model knows neither how wide its words are nor where exactly a line should end, so it need not say so: a
 * part carries its `text`, an arrow the `id` of the parts that it joins, and where the words stand and the
 * lines end is settled where it is drawn (`apps/desktop/src/drawing/place.ts`).
 *
 * The desktop app imports this file too, so nothing here may need Node at run time.
 */

import { DRAWING_COLORS, DRAWING_ICONS, readDrawingLines, type DrawingColor } from "./drawingLines.js";

/** Most of anything a drawing may hold. They bound what a model can make Solum draw and what is kept. */
export const ANSWER_DRAWING_LIMITS = {
  /** Shapes in one drawing, in the order they are drawn. */
  shapes: 64,
  /** A label's text, in code points. */
  label: 80,
  /** Points of one curve, and small things in one group of dots. */
  points: 96,
  /** Points of all lines of one outline. */
  outline: 500,
  /** The name by which an arrow finds its part, in code points. */
  id: 24,
  /** How high a card may be, as a part of its width. */
  height: { least: 0.3, most: 1.2 },
} as const;

/** The drawing's own box, for one that names no height. */
export const ANSWER_DRAWING_BOX = { width: 600, height: 600 } as const;

/** What the drawing stands on: the marked picture itself, or a card of its own. */
export type AnswerDrawingPlace = "card" | "picture";

/** A point in the drawing, each value from 0 to 1. */
export interface AnswerDrawingPoint {
  x: number;
  y: number;
}
/** Where a line begins or ends: a point, or the `id` of a shape that was drawn before it. */
export type AnswerDrawingEnd = AnswerDrawingPoint | string;

/**
 * One shape of a drawn answer. Every shape carries only the fields its kind names; an extra field in what
 * a model wrote (a style, a link, a handler) is never read and never kept.
 *
 * - `line` and `arrow` run from `from` to `to`, by way of the points in `via`;
 * - `box` starts at `x`, `y` (its top-left corner) and has a `width` and a `height` greater than 0;
 * - `area` is as a box, for what only fills a space and has no edge: a liquid, air, heat;
 * - `circle` is centred on `x`, `y` with a radius `r` greater than 0, as a part of the shorter side;
 * - `shape` has any other form, as one or more lines through points. One that ends where it began is closed;
 * - `icon` is the picture of a thing, centred on `x`, `y`, and so large as a part of the shorter side;
 * - `dots` are small things of one kind, each with the short `text` in it: ions, drops, electrons;
 * - `curve` is a smooth line through 2 to `ANSWER_DRAWING_LIMITS.points` points;
 * - `label` is a short word or phrase whose left end, or middle when it is `centred`, sits at `x`, `y`.
 *
 * `text` is what stands in or at a shape. One with an `id` can be the end of a line.
 */
export type AnswerDrawingShape = { color?: DrawingColor } & (
  | { kind: "line" | "arrow"; from: AnswerDrawingEnd; to: AnswerDrawingEnd; via?: AnswerDrawingPoint[]; dashed?: true; id?: string; text?: string }
  | { kind: "box"; x: number; y: number; width: number; height: number; id?: string; text?: string }
  | { kind: "area"; x: number; y: number; width: number; height: number; id?: string; text?: string }
  | { kind: "circle"; x: number; y: number; r: number; id?: string; text?: string }
  | { kind: "shape"; lines: AnswerDrawingPoint[][]; id?: string; text?: string }
  | { kind: "icon"; icon: string; x: number; y: number; size: number; id?: string; text?: string }
  | { kind: "dots"; points: AnswerDrawingPoint[]; id?: string; text?: string }
  | { kind: "label"; x: number; y: number; centred?: true; text: string }
  | { kind: "curve"; points: AnswerDrawingPoint[]; id?: string; text?: string });

/** A drawing that Solum itself can draw: only known shapes, already clean. */
export interface AnswerDrawing {
  place: AnswerDrawingPlace;
  /** How high the card is, as a part of its width. Without it the card is square. */
  height?: number;
  shapes: AnswerDrawingShape[];
  /** More of it is still to come. */
  open?: true;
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
  /** The clean drawing, as soon as there is one known shape. It grows while the block arrives, and what is there already stays as it is. */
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
export const ANSWER_DRAWING_INSTRUCTION = `When a small drawing would make the explanation clearer, add after the sentences one fenced code block beginning with \`\`\`solum-drawing and ending with \`\`\`, holding only JSON: {"place":"card","height":0.6,"shapes":[...]}. "place" is "picture" to draw on the screen itself, at positions in the whole screen as in "region", or "card" for a drawing of its own, whose "height" is a part of its width, 0.3 to 1.2. Shapes: {"kind":"box","id":"a","x":0.1,"y":0.3,"width":0.25,"height":0.3,"text":"lamp"}; {"kind":"circle","id":"b","x":0.8,"y":0.45,"r":0.15,"text":"lens"} (x and y are the centre); {"kind":"arrow","from":"a","to":"b","text":"light"}; {"kind":"line",...} like an arrow; {"kind":"curve","points":[{"x":0.1,"y":0.1},{"x":0.2,"y":0.3}]}; {"kind":"label","x":0.2,"y":0.3,"text":"note"}. "from" and "to" are the id of a part or a point {"x":0.1,"y":0.2}. Give a part its "text": Solum writes it by hand where it fits. Begin with what a hand would draw first. Coordinates are 0 to 1 from the top left. At most 32 shapes, a few plain words per text; no links, addresses, code, HTML or scripts and no other kind.`;

/**
 * What a model is told when somebody has marked a part of their screen and waits in front of it for the answer. It is static
 * too. That the first sentence comes at once is said because some models otherwise think for several seconds before it.
 */
export const MARK_ANSWER_INSTRUCTION = `Somebody waits in front of the screen: they drew on it, and ask about the part that they marked. Use the rest of the screen only to understand that part. Write the first sentence at once, without thinking it over before, and in all at most four short sentences.

Then explain it with a drawing, also when nobody asked for one, whenever the question is about how something works or is built, what is where, what belongs to what, the order of steps, or a comparison. For a plain fact, a name, a number or a translation, write only the sentences.

Draw like a good teacher with coloured pens: the thing itself in its real form, so that it is recognised, with what is inside it and what moves through it. Not boxes with names joined by arrows. A liquid fills its whole space, a wire goes around, light spreads out.

The drawing is one fenced code block after the sentences. It begins with \`\`\`solum-drawing and ends with \`\`\`. Every line in it is one thing, in the order in which the hand draws them. For example:
\`\`\`solum-drawing
card 60
icon sun sun 9,12 14 yellow "sun"
shape rays yellow M16 12 L40 8 L40 42 Z
box glass 40,6 4x40 sky "glass"
box n 44,6 9x40 blue "n layer"
box p 53,6 9x40 red "p layer"
dots 48,16 48,26 48,36 blue "−"
dots 57,16 57,26 57,36 red "+"
icon lamp lightbulb 86,26 14 yellow "lamp"
arrow n 48,54 86,54 lamp blue "electrons"
line p 57,2 86,2 lamp gray
\`\`\`
The first line is "card" with its height, for a drawing of its own. It is 100 wide, and from 30 to 110 high, only as much as is needed. Or it is "picture", to draw on the screen itself when somebody asks where something is. Then 100 is the whole width and the whole height of the picture of the screen.
Then there are:
box ID X,Y WIDTHxHEIGHT COLOUR "name" (X,Y is the top left)
circle ID X,Y RADIUS COLOUR "name" (X,Y is the centre)
area ID X,Y WIDTHxHEIGHT COLOUR "name" for what only fills a space and has no edge of its own, such as a liquid, air, heat or a zone. Draw it before what stands in it.
shape ID COLOUR "name" PATH for every other form, with the path in SVG (M L Q C A Z)
icon ID PICTURE X,Y SIZE COLOUR "name" (X,Y is the centre), with one of these pictures: ${DRAWING_ICONS.join(" ")}
arrow and line FROM TO COLOUR "what goes along there". FROM and TO are an ID or a point, and there can be points between them for a way around. With dashed after the colour, the line is dashed.
dots X,Y X,Y X,Y COLOUR "e⁻" for small things such as ions, electrons, molecules or drops, with one sign or none in each
text X,Y COLOUR "words" for words that belong to none of them
Colours: ${DRAWING_COLORS.join(" ")}. Every material and everything that moves has its own colour and keeps it.
Solum writes the names by hand and finds the place for them, in the part or beside it. So leave some room, and do not write a name twice. A name has one to three words, in the language of the answer. 10 to 30 lines. No links, addresses, code or HTML.`;

/** As far past the frame as the edge of a shape may be after a calculation of a model, which is then cut there. Anything further is outside. */
const EDGE_SLACK = 0.08;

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

/** A point that a hand would still put at the edge. */
const readNear = (value: unknown): AnswerDrawingPoint | undefined => {
  if (!isRecord(value)) return undefined;
  const { x, y } = value, near = (number: unknown): number is number => typeof number === "number" && number >= -EDGE_SLACK && number <= 1 + EDGE_SLACK;
  return near(x) && near(y) ? { x: Math.min(Math.max(x, 0), 1), y: Math.min(Math.max(y, 0), 1) } : undefined;
};
/** All of these points, or nothing. */
function readPoints(value: unknown, least: number, most: number): AnswerDrawingPoint[] | undefined {
  if (!Array.isArray(value) || value.length < least || value.length > most) return undefined;
  const points = value.map(readNear);
  return points.every((point) => point !== undefined) ? points : undefined;
}

const ID = new RegExp(`^[\\p{L}\\p{N}_-]{1,${ANSWER_DRAWING_LIMITS.id}}$`, "u");
const readId = (value: unknown): string | undefined => typeof value === "string" && ID.test(value) ? value : undefined;

/** One shape of unknown origin, cleaned, or `undefined` when it is not a shape this code draws. What is unusable of its words or its id is left out alone. */
function readShape(value: unknown, place: AnswerDrawingPlace, high: number): AnswerDrawingShape | undefined {
  if (!isRecord(value)) return undefined;
  const kind = value.kind, said = kind === "label" ? undefined : readLabel(value.text), name = readId(value.id);
  const pen = DRAWING_COLORS.find((color) => color === value.color), text = { ...(pen && { color: pen }), ...(said && { text: said }) }, id = name && { id: name };
  if (kind === "line" || kind === "arrow") {
    const from = readPoint(value.from) ?? readId(value.from), to = readPoint(value.to) ?? readId(value.to), via = value.via === undefined ? undefined : readPoints(value.via, 1, ANSWER_DRAWING_LIMITS.points);
    return from && to && (from !== to || via) ? { kind, from, to, ...(via && { via }), ...(value.dashed === true && { dashed: true }), ...id, ...text } : undefined;
  }
  if (kind === "shape") {
    if (!Array.isArray(value.lines) || !value.lines.length || value.lines.length > ANSWER_DRAWING_LIMITS.outline / 2) return undefined;
    const lines = value.lines.map((line) => readPoints(line, 2, ANSWER_DRAWING_LIMITS.outline));
    return lines.every((line) => line !== undefined) && lines.reduce((sum, line) => sum + line.length, 0) <= ANSWER_DRAWING_LIMITS.outline ? { kind, lines, ...id, ...text } : undefined;
  }
  if (kind === "dots") {
    const points = readPoints(value.points, 1, ANSWER_DRAWING_LIMITS.points);
    return points && { kind, points, ...id, ...text };
  }
  if (kind === "icon") {
    const at = readNear(value), size = typeof value.size === "number" && value.size > 0 && value.size <= 1 ? value.size : undefined;
    if (!at || !size) return undefined;
    // What is not among the pictures is a round with its name, and the lines to it stay.
    return typeof value.icon === "string" && DRAWING_ICONS.includes(value.icon) ? { kind, icon: value.icon, ...at, size, ...id, ...text } : { kind: "circle", ...at, r: size / 2, ...id, ...text };
  }
  if (kind === "box" || kind === "area") {
    const x = readUnit(value.x), y = readUnit(value.y);
    const width = typeof value.width === "number" && Number.isFinite(value.width) ? value.width : undefined;
    const height = typeof value.height === "number" && Number.isFinite(value.height) ? value.height : undefined;
    if (x === undefined || y === undefined || width === undefined || height === undefined) return undefined;
    if (width <= 0 || height <= 0 || x + width > 1 + EDGE_SLACK || y + height > 1 + EDGE_SLACK) return undefined;
    return { kind, x, y, width: Math.min(width, 1 - x), height: Math.min(height, 1 - y), ...id, ...text };
  }
  if (kind === "circle") {
    const x = readUnit(value.x), y = readUnit(value.y);
    const r = typeof value.r === "number" && Number.isFinite(value.r) ? value.r : undefined;
    if (x === undefined || y === undefined || r === undefined || r <= 0) return undefined;
    // How the picture lies is known only where it is shown, and there a circle may go over its edge.
    if (place === "picture") return r <= 0.5 ? { kind, x, y, r, ...id, ...text } : undefined;
    const short = Math.min(1, high), most = Math.min(x, 1 - x, y * high, (1 - y) * high) / short;
    return r <= most + EDGE_SLACK && most > 0 ? { kind, x, y, r: Math.min(r, most), ...id, ...text } : undefined;
  }
  if (kind === "label") {
    const x = readUnit(value.x), y = readUnit(value.y), words = readLabel(value.text);
    return x !== undefined && y !== undefined && words !== undefined ? { kind, x, y, ...(value.centred === true && { centred: true }), ...(pen && { color: pen }), text: words } : undefined;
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
    return { kind, points: clean, ...id, ...text };
  }
  return undefined;
}

/**
 * Reads a drawing of unknown origin (what a model wrote, stored or restored) and returns only what Solum can
 * draw: known shapes with coordinates from 0 to 1. Never throws: a value that is not an object, has no
 * `shapes` list, or has shapes of an unknown kind gives an empty drawing, or a drawing of the shapes that
 * were known, with `dropped` counting the shapes left out. Out-of-frame shapes and labels holding a
 * script, markup or an address are left out whole, as are shapes over the limit. Unknown fields are never
 * copied, so nothing outside the known shapes can travel on the drawing.
 *
 * A line to a part that comes only later waits for it, and one to a part that never comes is left out.
 */
export function sanitizeAnswerDrawing(value: unknown): AnswerDrawingRead {
  if (!isRecord(value)) return { drawing: { place: "card", shapes: [] }, dropped: 0 };
  const place: AnswerDrawingPlace = value.place === "picture" ? "picture" : "card";
  const { least, most } = ANSWER_DRAWING_LIMITS.height;
  const height = place === "card" && typeof value.height === "number" && Number.isFinite(value.height) && value.height > 0 ? Math.min(Math.max(value.height, least), most) : undefined;
  const shapes: AnswerDrawingShape[] = [], drawing: AnswerDrawing = { place, ...(height !== undefined && { height }), shapes };
  if (!Array.isArray(value.shapes)) return { drawing, dropped: 0 };
  const known = new Set<string>(), ready = (shape: AnswerDrawingShape) => shape.kind !== "line" && shape.kind !== "arrow" || [shape.from, shape.to].every((end) => typeof end !== "string" || known.has(end));
  let waiting: AnswerDrawingShape[] = [], dropped = Math.max(0, value.shapes.length - ANSWER_DRAWING_LIMITS.shapes);
  for (const raw of value.shapes.slice(0, ANSWER_DRAWING_LIMITS.shapes)) {
    const shape = readShape(raw, place, height ?? 1);
    if (!shape) { dropped++; continue; }
    if (!ready(shape)) { waiting.push(shape); continue; }
    shapes.push(shape);
    if (shape.kind === "label" || !shape.id) continue;
    known.add(shape.id);
    shapes.push(...waiting.filter(ready));
    waiting = waiting.filter((line) => !ready(line));
  }
  return { drawing, dropped: dropped + waiting.length };
}

/** The opening of a `solum-drawing` fenced block, complete or still arriving. */
const BLOCK_OPEN = /```solum-drawing/i;
const COMPLETE_BLOCK = /```solum-drawing[ \t]*\r?\n([\s\S]*?)```/gi;
const UNFINISHED_BLOCK = /```solum-drawing[ \t]*(?:\r?\n([\s\S]*))?$/i;
/** The first letters of an opening, which could still become one. */
const BEGUN = /(?:^|\n)```s(?:o(?:l(?:u(?:m(?:-[a-z]*)?)?)?)?)?$/i;

/** Whitespace left behind where a block was taken out: no trailing spaces, no more than one blank line. */
function tidySentences(text: string): string {
  return text.replace(/\r\n?/g, "\n").replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
}

/** Where a string of JSON that begins at `start` ends, just behind its last quote, or -1 when it does not. */
function endOfString(text: string, start: number): number {
  for (let at = start + 1; at < text.length; at++) {
    if (text[at] === "\\") at++;
    else if (text[at] === '"') return at + 1;
  }
  return -1;
}
/** Where the object that begins at `start` ends, just behind its last brace, or -1 when it does not. */
function endOfObject(text: string, start: number): number {
  for (let at = start, depth = 0; at < text.length; at++) {
    const sign = text[at];
    if (sign === '"') { at = endOfString(text, at) - 1; if (at < 0) return -1; }
    else if (sign === "{" || sign === "[") depth++;
    else if ((sign === "}" || sign === "]") && !--depth) return at + 1;
  }
  return -1;
}
/**
 * What there is of a drawing in JSON while it arrives, and of one that ends wrongly: each shape that is complete. Nothing before
 * the model has said what the drawing stands on, so that no shape has to move from a card to the picture.
 */
function readJsonSoFar(text: string): Record<string, unknown> | undefined {
  const list = /"shapes"\s*:\s*\[/.exec(text);
  if (!list) return undefined;
  let head: unknown;
  try { head = JSON.parse(`${text.slice(0, list.index)}"shapes":[]}`); } catch { return undefined; }
  if (!isRecord(head) || head.place === undefined) return undefined;
  const shapes: unknown[] = [];
  for (let at = list.index + list[0].length; at < text.length; at++) {
    if (text[at] === "]") break;
    if (text[at] !== "{") continue;
    const end = endOfObject(text, at);
    if (end < 0) break;
    try { shapes.push(JSON.parse(text.slice(at, end))); } catch { shapes.push(undefined); }
    at = end - 1;
  }
  return { ...head, shapes };
}

/** What a block holds, in lines or as JSON. `ended` is false while more of it arrives. */
function readBlock(text: string, ended: boolean): unknown {
  if (!text.trimStart().startsWith("{")) return readDrawingLines(text, ended);
  try { return JSON.parse(text); } catch { return readJsonSoFar(text); }
}

/**
 * Takes a model's answer apart: the sentences first, and after them the drawing that a `solum-drawing`
 * fenced block holds. The block is always taken out of the sentences, also when what it holds is broken or the
 * block is still arriving (no closing fence yet), so that it never shows as text. A drawing is returned
 * as soon as one known shape of it is complete; when several blocks are present the first one with a
 * drawable shape is used. A block to a model that saw screen data is data as well: it is sanitized by
 * `sanitizeAnswerDrawing` before anything can draw it.
 */
export function parseDrawnAnswer(answer: string): ParsedDrawnAnswer {
  if (typeof answer !== "string") return { sentences: "", dropped: 0, hasDrawingBlock: false };
  if (!BLOCK_OPEN.test(answer)) {
    const begun = BEGUN.exec(answer);
    return begun ? { sentences: tidySentences(answer.slice(0, begun.index)), dropped: 0, hasDrawingBlock: true } : { sentences: answer, dropped: 0, hasDrawingBlock: false };
  }
  const blocks = [...answer.matchAll(COMPLETE_BLOCK)], values: { value: unknown; open?: true }[] = [];
  let sentences = answer;
  for (const block of blocks) {
    sentences = sentences.replace(block[0], () => "\n");
    values.push({ value: readBlock(block[1]!, true) });
  }
  // One that is still arriving is taken out too, so that it stays out of the sentences.
  const open = UNFINISHED_BLOCK.exec(sentences);
  if (open) { values.push({ value: readBlock(open[1] ?? "", false), open: true }); sentences = sentences.slice(0, open.index); }
  sentences = tidySentences(sentences);
  for (const { value, open } of values) {
    const { drawing, dropped } = sanitizeAnswerDrawing(value);
    if (drawing.shapes.length) return { sentences, drawing: { ...drawing, ...(open && { open }) }, dropped, hasDrawingBlock: true };
  }
  return { sentences, dropped: 0, hasDrawingBlock: true };
}
