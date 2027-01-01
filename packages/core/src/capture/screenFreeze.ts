/**
 * Freezing the screen for a moment to draw on it and ask about the marked part (#954, Slice 3).
 *
 * Pure model of the frozen-screen overlay: the tools (pen, circle, arrow and highlighter), the mark a stroke makes,
 * undo, the staged Escape key, the region that goes with the question through the same `homeMoment` path as a marked
 * Timeline frame, and the fail-closed answers of the daemon that takes the picture. Nothing here captures, stores,
 * uploads or calls a model. The desktop app imports this file too, so nothing here may need Node at run time.
 */

import {
  ANNOTATION_LIMITS, annotationRegion, makeAnnotation,
  type AnnotationInput, type AnnotationMark, type AnnotationPoint, type AnnotationRect, type ScreenAnnotation,
} from "./annotation.js";

/** What one can draw with on the frozen screen. */
export const FREEZE_TOOLS = ["pen", "circle", "arrow", "highlight"] as const;
export type FreezeTool = (typeof FREEZE_TOOLS)[number];

/**
 * Why the screen was not frozen. The closed list the daemon answers with, so the overlay can say what happened
 * instead of failing silently. Every one of them refuses the picture.
 */
export const FREEZE_REFUSALS = ["unsupported", "incognito", "disk", "permission", "secure", "excluded", "helper", "busy"] as const;
export type FreezeRefusal = (typeof FREEZE_REFUSALS)[number];

/** The frozen screen as the helper and solumd hand it over inside the daemon: a picture taken a moment ago, in memory only. */
export interface FrozenScreenBody {
  state: "frozen";
  /** When the picture was taken, ISO 8601 in UTC. */
  at: string;
  /** The app in front when it was taken, from the screen: data, never the user's words. */
  app: string;
  /** The title of the window in front, from the screen: data, never the user's words. */
  title: string;
  /** The text read on the whole screen on this computer. Data from the screen, never the user's words. */
  text: string;
  /** The whole screen as Base64 of a JPEG. Nothing of it is on disk. */
  picture: string;
}

/** The frozen screen as `POST /api/capture/freeze` hands it over, held in memory only until the question is made or it expires. */
export interface FrozenScreen extends FrozenScreenBody {
  /** The id of this frozen screen, which `home/moment` reads instead of a capture record. */
  id: string;
}

export interface FreezeRefused {
  state: "refused";
  reason: FreezeRefusal;
  /** The permission of macOS to record the screen, when the daemon knows: unknown until somebody has asked. */
  permission?: "missing" | "unknown";
}

/** What `POST /api/capture/freeze` answers: the frozen screen, or why there is none. */
export type FreezeAnswer = FrozenScreen | FreezeRefused;
/** What the helper of the screen capture answers inside the daemon, before the frozen screen has its id. */
export type FreezeOutcome = FrozenScreenBody | FreezeRefused;

/** One stroke or mark of the overlay. A circle and a highlight are boxes with a shape, as in the annotation model. */
export const FREEZE_MARKS = ANNOTATION_LIMITS.marks;
/** Least width and height of a marked box, the same as the box around a line drawn on a picture. */
export const FREEZE_LEAST = 0.02;

const clamp = (value: number): number => Math.min(1, Math.max(0, value));
const round4 = (value: number): number => Math.round(clamp(value) * 1e4) / 1e4;

/** Points of a stroke, inside the frame and without a point repeated in the same place. */
function cleanPoints(raw: readonly AnnotationPoint[]): AnnotationPoint[] {
  const points: AnnotationPoint[] = [];
  for (const point of raw) {
    if (!Number.isFinite(point?.x) || !Number.isFinite(point?.y)) continue;
    const next = { x: round4(point.x), y: round4(point.y) }, last = points.at(-1);
    if (!last || last.x !== next.x || last.y !== next.y) points.push(next);
    if (points.length >= ANNOTATION_LIMITS.points) break;
  }
  return points;
}

/** A rounded box whose corner stays inside the frame after rounding. */
function fittedRect(x: number, y: number, width: number, height: number): AnnotationRect {
  const w = round4(Math.min(1, Math.max(FREEZE_LEAST, width))), h = round4(Math.min(1, Math.max(FREEZE_LEAST, height)));
  return { x: round4(Math.min(clamp(x), 1 - w)), y: round4(Math.min(clamp(y), 1 - h)), width: w, height: h };
}

/** A box from the first point of a drag to the last, inside the frame, with at least the least side. */
function draggedRect(from: AnnotationPoint, to: AnnotationPoint): AnnotationRect {
  const left = Math.min(from.x, to.x), top = Math.min(from.y, to.y);
  const rawWidth = Math.abs(to.x - from.x), rawHeight = Math.abs(to.y - from.y);
  const width = Math.max(FREEZE_LEAST, rawWidth), height = Math.max(FREEZE_LEAST, rawHeight);
  return fittedRect(left - (width - rawWidth) / 2, top - (height - rawHeight) / 2, width, height);
}

/**
 * The mark that one stroke makes with the chosen tool. A click, a line too short for an arrow or nothing at all
 * marks nothing and returns `undefined`: nothing is added to the drawing then.
 */
export function freezeMark(tool: FreezeTool, raw: readonly AnnotationPoint[]): AnnotationMark | undefined {
  const points = cleanPoints(raw);
  if (!points.length) return undefined;
  if (tool === "pen") return points.length < 2 ? undefined : { kind: "pen", points };
  const from = points[0]!, to = points.at(-1)!;
  if (tool === "arrow") {
    return Math.hypot(to.x - from.x, to.y - from.y) < FREEZE_LEAST ? undefined : { kind: "arrow", from, to };
  }
  const width = Math.abs(to.x - from.x), height = Math.abs(to.y - from.y);
  if (width < FREEZE_LEAST && height < FREEZE_LEAST) return undefined;
  return { kind: tool, rect: draggedRect(from, to) };
}

/**
 * The mark that the keyboard box makes: the box moved with the arrow keys and sized with Shift, as on a picture of
 * the Timeline. Circle and highlighter mark the box, an arrow its diagonal and the pen a line across its middle.
 */
export function freezeMarkFromBox(tool: FreezeTool, box: AnnotationRect): AnnotationMark {
  const left = clamp(box.x), top = clamp(box.y), right = clamp(box.x + box.width), bottom = clamp(box.y + box.height);
  const rect = fittedRect(left, top, right - left, bottom - top);
  if (tool === "arrow") return { kind: "arrow", from: { x: rect.x, y: rect.y }, to: { x: round4(Math.min(1, rect.x + rect.width)), y: round4(Math.min(1, rect.y + rect.height)) } };
  if (tool === "pen") {
    const y = round4(rect.y + rect.height / 2);
    return { kind: "pen", points: [{ x: rect.x, y }, { x: round4(Math.min(1, rect.x + rect.width)), y }] };
  }
  return { kind: tool, rect };
}

/** Without the last mark. Undo takes one mark at a time, in the order they were drawn. */
export function undoFreezeMark(marks: readonly AnnotationMark[]): AnnotationMark[] {
  return marks.slice(0, -1);
}

export type FreezeStage = "draw" | "ask";
/** What Escape leaves: first a stroke being drawn, then the question, and only after both the overlay. */
export type FreezeEscape = "stroke" | "question" | "close";

/** Escape is staged: a stroke is cancelled, then the question is left, then the overlay closes and nothing is kept. */
export function freezeEscape({ drawing, stage }: { drawing: boolean; stage: FreezeStage }): FreezeEscape {
  return drawing ? "stroke" : stage === "ask" ? "question" : "close";
}

/**
 * The box around everything drawn, from 0 to 1 of the picture, at least `FREEZE_LEAST` in both directions and inside
 * the frame. This is the region that goes with the question, as the box of a mark on a Timeline frame does.
 */
export function freezeRegion(marks: readonly AnnotationMark[]): AnnotationRect | undefined {
  const bounds = annotationRegion({ marks: [...marks] });
  if (!bounds) return undefined;
  const side = (start: number, size: number): [number, number] => {
    const extent = Math.max(FREEZE_LEAST, size);
    const origin = clamp(start - (extent - size) / 2);
    return [round4(Math.min(origin, 1 - extent)), round4(Math.min(extent, 1))];
  };
  const [x, width] = side(bounds.x, bounds.width), [y, height] = side(bounds.y, bounds.height);
  // Rounding may push a corner a hair past 1: keep the whole box inside the picture.
  const inside = (start: number, extent: number): AnnotationRect["x"] => round4(Math.min(start, Math.max(0, 1 - extent)));
  return { x: inside(x, width), y: inside(y, height), width, height };
}

/** The question of a mark, trimmed and bounded. Blank means the default ask ("Explain the part that I marked."). */
export function freezeQuestion(value: string): string | undefined {
  const trimmed = typeof value === "string" ? value.trim() : "";
  if (!trimmed) return undefined;
  const points = [...trimmed];
  return points.length <= ANNOTATION_LIMITS.question ? trimmed : points.slice(0, ANNOTATION_LIMITS.question).join("");
}

/**
 * The annotation of a frozen screen in the same model as every other screen annotation (#520): the current screen
 * as anchor, the marks, the question and the text read on it. The result is validated by `makeAnnotation`, so only
 * known marks and coordinates inside the frame ever leave the overlay.
 */
export function freezeAnnotation(input: { at: number; app?: string; title?: string; marks: readonly AnnotationMark[]; question?: string; text?: string }): ScreenAnnotation {
  const raw: AnnotationInput = {
    anchor: { kind: "screen", at: Math.max(0, Math.trunc(input.at)), ...(input.app && { app: input.app }), ...(input.title && { title: input.title }) },
    marks: input.marks.slice(0, FREEZE_MARKS).map((mark): AnnotationMark => mark),
    ...(input.question && { question: input.question }),
    ...(input.text && { text: input.text }),
  };
  return makeAnnotation(raw);
}

/** Whether an answer of `POST /api/capture/freeze` is a frozen screen with a picture that can be drawn on. */
export function isFrozenScreen(answer: unknown): answer is FrozenScreen {
  if (!answer || typeof answer !== "object" || Array.isArray(answer)) return false;
  const value = answer as Partial<FrozenScreen>;
  return value.state === "frozen"
    && typeof value.id === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value.id)
    && typeof value.at === "string" && Number.isFinite(Date.parse(value.at))
    && typeof value.app === "string" && typeof value.title === "string" && typeof value.text === "string"
    && typeof value.picture === "string" && value.picture.length > 0 && value.picture.length <= 8 * 1024 * 1024
    && /^[A-Za-z0-9+/]+={0,2}$/.test(value.picture);
}
