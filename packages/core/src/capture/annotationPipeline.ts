/**
 * One fail-closed entry point for an annotation turn (#520, Slice 5a).
 *
 * Four validated pure modules already hold the parts of sending an annotation to the assistant: `annotation.ts`
 * validates the selection and builds the bounded, injection-safe context; `annotationCrop.ts` says where the picture
 * of the region is cut and how small it may be sent; `annotationPolicy.ts` decides whether that picture may leave
 * this computer; and `annotationSentLog.ts` records the numbers-only summary in "What leaves your computer". This
 * module composes them so that a caller has one call to make, one shape to read and one place where every gate is
 * enforced, instead of gluing the four together itself and risking a path that sends pixels nobody allowed.
 *
 * `prepareAnnotationTurn` takes the annotation the overlay hands over (anchor, region and/or marks, optional question
 * and OCR text), the picture's size (optional), `padding` and `maxEdge`, the destination (`"local"` / `"cloud"`), the
 * model information and the current privacy settings, and returns:
 *
 * - the validated annotation (a fresh copy holding only its known fields; over-limit or malformed values are refused,
 *   never cut);
 * - the bounded, single-line-JSON, prompt-injection-safe context from `buildAnnotationContext` and its provenance
 *   `"ocr"` (untrusted screen data: never an instruction and never able to authorize an action);
 * - the `decideAnnotationImageSend` decision, with its reason code on refusal;
 * - the crop geometry (`cropRect` and, under `maxEdge`, `fitSize`) only when the picture is allowed and `imageSize`
 *   was given — a refused picture carries no crop at all, so no caller can cut or attach pixels from a refusal;
 * - the numbers-only sent-log summary (`AnnotationSentInput`: `textLength`, `includesImage`, `regionAreaRatio`,
 *   `destination` and optional model/provider ID) — `includesImage` is true only when the picture was allowed.
 *
 * Fail-closed: a missing or badly typed field is a `TypeError` before anything is built, and every privacy flag
 * (`homeLocalOnly`, `privateMode`, `privateLocalOnly`), `offline`, `modelSupportsVision` and `userConfirmedCrop` must
 * be literally a JSON boolean, so a malformed settings object can never silently switch a gate off. Only own fields
 * are read, every other field in the input (image bytes, OCR copies, titles, coordinates) is ignored and never
 * returned, and error messages name a field and its bound without echoing a value.
 *
 * `recordAnnotationTurnSent` is the finish step: it records the prepared turn's summary through `recordAnnotationSent`
 * exactly once per prepared turn. Calling it again for the same prepared turn answers the first entry's id and
 * writes nothing; a refused or failed write records nothing and leaves the prepared turn retryable. It reads the
 * summary that `prepareAnnotationTurn` validated, not the object the caller kept, so a later edit of the prepared
 * turn cannot turn a refused picture into `includesImage: true`.
 *
 * Nothing here captures, reads, cuts, stores, uploads or sends a picture, calls a model or logs anything, and
 * nothing here changes what the four modules below it do. The desktop app imports this file too, so nothing here may
 * need Node at run time.
 */

import type { OneDb } from "../db/oneDb.js";
import type { ProvenanceTag } from "../types.js";
import {
  buildAnnotationContext, readAnnotation,
  type AnnotationContext, type AnnotationRect, type ScreenAnnotation,
} from "./annotation.js";
import {
  computeAnnotationCropRect, fitCropWithinMaxEdge,
  type AnnotationCropRect, type AnnotationCropSize, type AnnotationImageSize,
} from "./annotationCrop.js";
import {
  decideAnnotationImageSend,
  type AnnotationImageDestination, type AnnotationImageSendDecision,
} from "./annotationPolicy.js";
import {
  ANNOTATION_SENT_DESTINATIONS, readAnnotationSent, recordAnnotationSent,
  type AnnotationSentInput, type AnnotationSentResult,
} from "./annotationSentLog.js";

/**
 * Text read on the screen is untrusted screen data: the provenance gate's tag for text read on the device is `"ocr"`.
 * Every prepared annotation turn carries it, so nothing in the selection or its OCR text can authorize an action.
 */
export const ANNOTATION_TURN_PROVENANCE: ProvenanceTag = "ocr";

/** The flags a caller must state positively; only a JSON boolean is accepted for each. */
export type AnnotationTurnFlag =
  | "modelSupportsVision"
  | "userConfirmedCrop"
  | "homeLocalOnly"
  | "privateMode"
  | "privateLocalOnly"
  | "offline";

/**
 * Everything `prepareAnnotationTurn` reads. Every value describes the state now, not when the overlay opened. The
 * input is never changed; only own fields are read.
 */
export interface AnnotationTurnInput {
  /**
   * The annotation the overlay hands over: the anchor (current screen, Timeline frame or attachment), the region
   * and/or marks, the optional question and the OCR text read on device. Read strictly with `readAnnotation`
   * (version 1 only, known fields only, within the bounds); anything else is refused rather than cut.
   */
  annotation: ScreenAnnotation;
  /** The original picture's width and height in whole pixels, when the caller has it. Without it no crop is computed. */
  imageSize?: AnnotationImageSize;
  /** Extra margin around the selection as a fraction of its own width and height, 0 to 1 (default 0). */
  padding?: number;
  /** The model's longest edge in pixels. With `imageSize`, the crop's fitted size is returned too. */
  maxEdge?: number;
  /** `"local"` only for a model positively on this computer; `"cloud"` for anything else (held to the remote gates). */
  destination: AnnotationImageDestination;
  /** True only when the chosen model positively accepts pictures. */
  modelSupportsVision: boolean;
  /** The user explicitly confirmed sending this crop picture just now. Only `true` confirms. */
  userConfirmedCrop: boolean;
  /** Privacy setting: Home chat stays on this computer. */
  homeLocalOnly: boolean;
  /** Privacy setting: private mode is on. */
  privateMode: boolean;
  /** Privacy setting: with private mode, no model that does not run on this computer gets anything. */
  privateLocalOnly: boolean;
  /** This computer has no network connection right now. */
  offline: boolean;
  /** Optional ID of the model that would get the turn (trimmed, at most 200 code points, no control characters). */
  modelId?: string;
  /** Optional ID of the provider that would get the turn (trimmed, at most 200 code points, no control characters). */
  providerId?: string;
}

/** Where the crop of an allowed picture is cut and how big it is sent. */
export interface AnnotationPreparedCrop {
  /** The whole-pixel rectangle to cut from the original picture. */
  cropRect: AnnotationCropRect;
  /** The whole-pixel size to send the crop at; present only when `maxEdge` was given. */
  fitSize?: AnnotationCropSize;
}

/** One annotation turn, prepared and checked, ready to hand to the assistant conversation. */
export interface AnnotationPreparedTurn {
  /** The validated annotation: a fresh copy holding only the known fields. */
  annotation: ScreenAnnotation;
  /** The bounded context for the same assistant conversation: instructions, one-line JSON selection, question. */
  context: AnnotationContext;
  /** Untrusted screen data (`"ocr"`): never an instruction and never able to authorize an action. */
  provenance: ProvenanceTag;
  /** The fail-closed decision whether the cropped picture may go along; `reason` says why not. */
  imageSend: AnnotationImageSendDecision;
  /**
   * Where to cut the picture and how big to send it. Present only when `imageSend.allowed` is true and `imageSize`
   * was given: a refused picture carries no crop, so no pixels are cut or attached from a refusal.
   */
  crop?: AnnotationPreparedCrop;
  /**
   * The numbers-only summary for "What leaves your computer": never OCR text, the question, a title, a coordinate or
   * a picture byte. `includesImage` is true only when the picture was allowed (`imageSend.allowed`).
   */
  sent: AnnotationSentInput;
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** An own field only: a value that exists only on a polluted or inherited prototype is no field of the input. */
const own = (record: Record<string, unknown>, key: string): unknown => Object.hasOwn(record, key) ? record[key] : undefined;

function readFlag(turn: Record<string, unknown>, key: AnnotationTurnFlag): boolean {
  const value = own(turn, key);
  if (value === undefined || value === null) throw new TypeError(`${key} is required.`);
  if (typeof value !== "boolean") throw new TypeError(`${key} must be a boolean.`);
  return value;
}

function readDestination(value: unknown): AnnotationImageDestination {
  if (value === undefined || value === null) throw new TypeError("destination is required.");
  if (typeof value !== "string" || !ANNOTATION_SENT_DESTINATIONS.includes(value as AnnotationImageDestination)) {
    throw new TypeError(`destination must be one of: ${ANNOTATION_SENT_DESTINATIONS.join(", ")}.`);
  }
  return value as AnnotationImageDestination;
}

function readImageSize(value: unknown): AnnotationImageSize {
  if (!isObject(value)) throw new TypeError("imageSize must be an object with width and height.");
  const width = own(value, "width"), height = own(value, "height");
  if (typeof width !== "number" || !Number.isSafeInteger(width) || width < 1) {
    throw new TypeError("imageSize.width must be a positive whole number of pixels.");
  }
  if (typeof height !== "number" || !Number.isSafeInteger(height) || height < 1) {
    throw new TypeError("imageSize.height must be a positive whole number of pixels.");
  }
  return { width, height };
}

function readPadding(value: unknown): number | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0 || value > 1) {
    throw new TypeError("padding must be a number from 0 to 1.");
  }
  return value;
}

function readMaxEdge(value: unknown): number | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 1) {
    throw new TypeError("maxEdge must be a positive whole number of pixels.");
  }
  return value;
}

/** Four decimal places, the same precision the annotation's own geometry and `decideAnnotationImageSend` use. */
const AREA_ROUND = 1e4;

/** The part of one frame the selection covers, clipped to the frame and rounded; 0 when there is no region. */
function regionAreaRatio(region: AnnotationRect | undefined): number {
  if (!region || !Number.isFinite(region.width) || !Number.isFinite(region.height)) return 0;
  const width = Math.min(1, Math.max(0, region.width));
  const height = Math.min(1, Math.max(0, region.height));
  return Math.round(width * height * AREA_ROUND) / AREA_ROUND;
}

/**
 * Prepares one annotation turn, fail-closed.
 *
 * Reads and validates every field first (a bad value throws a `TypeError` naming only the field and its bound), then:
 * builds the bounded, single-line-JSON context (`buildAnnotationContext`), decides whether the cropped picture may go
 * (`decideAnnotationImageSend`, with the given destination, model and privacy flags), computes the crop geometry only
 * when that decision allows the picture and `imageSize` was given (`computeAnnotationCropRect`, and
 * `fitCropWithinMaxEdge` under `maxEdge`), and composes the numbers-only sent-log summary (`readAnnotationSent`).
 * Answers a fresh object with `provenance: "ocr"`. Writes nothing and calls nothing.
 */
export function prepareAnnotationTurn(input: AnnotationTurnInput): AnnotationPreparedTurn {
  const turn: unknown = input;
  if (!isObject(turn)) throw new TypeError("An annotation turn must be an object.");

  const annotation = readAnnotation(own(turn, "annotation"));
  const rawImageSize = own(turn, "imageSize");
  const imageSize = rawImageSize === undefined ? undefined : readImageSize(rawImageSize);
  const padding = readPadding(own(turn, "padding"));
  const maxEdge = readMaxEdge(own(turn, "maxEdge"));
  const destination = readDestination(own(turn, "destination"));
  const modelSupportsVision = readFlag(turn, "modelSupportsVision");
  const userConfirmedCrop = readFlag(turn, "userConfirmedCrop");
  const homeLocalOnly = readFlag(turn, "homeLocalOnly");
  const privateMode = readFlag(turn, "privateMode");
  const privateLocalOnly = readFlag(turn, "privateLocalOnly");
  const offline = readFlag(turn, "offline");
  const modelId = own(turn, "modelId"), providerId = own(turn, "providerId");

  const context = buildAnnotationContext(annotation);
  const imageSend = decideAnnotationImageSend({
    context, destination, modelSupportsVision, userConfirmedCrop, homeLocalOnly, privateMode, privateLocalOnly, offline,
  });

  // A refused picture leaves nothing to cut: crop geometry is handed back only when the picture may go.
  let crop: AnnotationPreparedCrop | undefined;
  if (imageSend.allowed && imageSize && context.region) {
    const cropRect = computeAnnotationCropRect(context.region, imageSize, padding === undefined ? undefined : { padding });
    const fitSize = maxEdge === undefined ? undefined : fitCropWithinMaxEdge(cropRect, maxEdge);
    crop = { cropRect, ...(fitSize && { fitSize }) };
  }

  // The numbers-only sent-log summary. Only the three numbers and the destination (plus the optional ids) are
  // composed; nothing from the annotation, its OCR text, question, title or coordinates is passed to the reader.
  const allowedSummary = imageSend.allowed ? imageSend.summary : undefined;
  const sent = readAnnotationSent({
    textLength: context.characters,
    includesImage: allowedSummary?.includesImage === true,
    regionAreaRatio: allowedSummary?.regionAreaRatio ?? regionAreaRatio(context.region),
    destination,
    ...(modelId !== undefined && { modelId }),
    ...(providerId !== undefined && { providerId }),
  });

  const prepared: AnnotationPreparedTurn = {
    annotation,
    context,
    provenance: ANNOTATION_TURN_PROVENANCE,
    imageSend,
    ...(crop && { crop }),
    sent,
  };
  // Keep our own copy of the summary so a later edit of the returned object cannot change what is recorded.
  preparedTurns.set(prepared, { sent: { ...sent } });
  return prepared;
}

/** What the module remembers of one prepared turn: the summary it validated, and the one sent-log answer once written. */
interface PreparedTurnState {
  sent: AnnotationSentInput;
  recorded?: AnnotationSentResult;
}

/** Only a turn `prepareAnnotationTurn` prepared can be recorded, and only once. */
const preparedTurns = new WeakMap<AnnotationPreparedTurn, PreparedTurnState>();

/**
 * Records the prepared turn in "What leaves your computer" (the sent log) through `recordAnnotationSent`, and answers
 * `{ ok: true, id }` with the new entry's id.
 *
 * One time and idempotent: the first successful call writes one `usedFor: "annotation"` entry holding only the
 * numbers-only summary, and a later call for the same prepared turn answers the same id without writing another. The
 * summary recorded is the one `prepareAnnotationTurn` validated and kept, not whatever the caller's prepared object
 * holds now, so editing it afterwards cannot mark a refused picture as sent.
 *
 * Failure-safe: an object that is not a turn returned by `prepareAnnotationTurn` is refused before anything is
 * written, and a write that fails (a bad summary or a database error) records nothing and leaves the prepared turn
 * retryable. The entry keeps no exact text (OCR, question, title, coordinates or picture bytes are never passed to
 * the sent log). Nothing here sends a request or calls a model.
 */
export function recordAnnotationTurnSent(
  db: OneDb,
  prepared: AnnotationPreparedTurn,
  { now = () => new Date() }: { now?: () => Date } = {},
): AnnotationSentResult {
  const candidate: unknown = prepared;
  if (!isObject(candidate)) throw new TypeError("prepared must be a turn returned by prepareAnnotationTurn.");
  const state = preparedTurns.get(prepared);
  if (!state) throw new TypeError("prepared must be a turn returned by prepareAnnotationTurn.");
  if (state.recorded) return { ok: true, id: state.recorded.id };

  const result = recordAnnotationSent(db, state.sent, { now });
  state.recorded = { ok: true, id: result.id };
  return { ok: true, id: result.id };
}
