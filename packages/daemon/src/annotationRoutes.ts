import {
  buildAnnotationContext, computeAnnotationCropRect, decideAnnotationImageSend, fitCropWithinMaxEdge, getSettings,
  prepareAnnotationTurn, readAnnotation, readAnnotationSent, recordAnnotationSent, taskRoutingEnvironmentOf,
  type AnnotationContext, type AnnotationCropRect, type AnnotationCropSize, type AnnotationImageDestination,
  type AnnotationImageSendDecision, type AnnotationImageSendReason, type AnnotationImageSendSummary,
  type AnnotationImageSize, type AnnotationPreparedCrop, type AnnotationPreparedTurn, type AnnotationRect,
  type AnnotationSentInput, type AnnotationSentResult, type ProvenanceTag, type ScreenAnnotation,
} from "@solum/core";
import type { SolumContext } from "./app.js";
import { HttpError } from "./refuse.js";
import { InputError, type Input } from "./validate.js";

/**
 * The daemon's part of screen-region annotations (#520, Slice 2 and Slice 4b).
 *
 * `POST /api/annotations/context` takes the annotation that the overlay hands over — the anchor it was drawn on (the
 * current screen, a Timeline frame or an attachment of a record), the marks and/or selected region, an optional
 * question and the OCR text read on device — reads it strictly through `readAnnotation` and returns the bounded,
 * prompt-injection-safe context that `buildAnnotationContext` builds for the same assistant conversation. When the
 * caller also gives the picture's `imageSize` (and optionally `padding` and the model's `maxEdge`), the answer says
 * where the picture of the region is cut (`cropRect`, `computeAnnotationCropRect`) and how small it is sent for that
 * model (`fitSize`, `fitCropWithinMaxEdge`), so the caller can cut it without doing the arithmetic itself.
 *
 * `POST /api/annotations/image-policy` (Slice 4b) is the fail-closed decision whether the cropped picture may be sent
 * at all: `decideAnnotationImageSend` (Slice 3) under the workspace's own privacy settings, read from One DB now
 * (`privacy.homeLocalOnly`, `privacy.privateMode`, `privacy.privateLocalOnly`) and whether this computer has a
 * network address at all (the shared reading in `taskRoutingEnvironmentOf`). It answers only the decision, its safe
 * numbers-only summary when allowed, and — when `imageSize` is given — the same `cropRect` / `fitSize`. It never
 * returns, stores or logs the context, the OCR text, the question, window titles, ids or any picture.
 *
 * Only version 1 is read. Anything outside the shape or over a limit (marks, pen points, question, OCR text, app,
 * title, ids) or a version this code does not know is refused with 400 rather than cut: the overlay uses
 * `makeAnnotation` to cut what the user drew, while the daemon never clips whatever arrives over the wire. A bad
 * `imageSize`, `padding` or `maxEdge`, and a bad `destination`, `modelSupportsVision` or `userConfirmedCrop`, is a
 * 400 whose message names the field and its bound and never echoes the value or the rest of the body.
 *
 * Both routes are a pure computation: nothing is captured, stored, sent to a model or written to the audit log or the
 * sent log here. The request body, the OCR text and the question are never logged, and a refused annotation names
 * only the field and its bound, never the text. Everything that came from the screen — OCR text, the app name and
 * the window title — is untrusted data, not the user's words: every context answer carries `provenance: "ocr"`, the
 * provenance gate's untrusted tag for text read on the device from the screen (`UNTRUSTED_PROVENANCE_TAGS`), so
 * nothing in it can authorize an action. Whether a vision model may also get the cropped picture of the region
 * (`needsImage`) is decided by `image-policy`; no picture is read, cut or sent here.
 *
 * `POST /api/annotations/sent` (Slice 4c) is the one route here that writes: it records in "What leaves your
 * computer" (the sent log) that the cropped picture of an annotated region was handed to a model, with the
 * numbers-only summary only — `textLength`, `includesImage`, `regionAreaRatio`, `destination` and an optional
 * `modelId` / `providerId` (`recordAnnotationSent`). It needs the header `X-Solum-Request: 1` (403 without it).
 * Every other field in the body (OCR text, question, title, coordinates, image bytes) is ignored and never stored;
 * a bad known field is a 400 that names only the field and its bound and never echoes the value. The route answers
 * `{ ok: true, id }`, logs nothing and keeps no text at all.
 *
 * `POST /api/annotations/prepare` (Slice 5b) is the one integrated route: it hands the annotation to Slice 5a's
 * `prepareAnnotationTurn` so no caller has to glue `context`, `image-policy` and `sent` together itself. It needs the
 * header `X-Solum-Request: 1` (403 without it). The workspace's privacy settings (`privacy.homeLocalOnly`,
 * `privacy.privateMode`, `privacy.privateLocalOnly`) and `offline` (from `taskRoutingEnvironmentOf`, proven only when
 * there is no network address at all) are read here from One DB and this computer now — never from the request body,
 * so a body that says `privateMode: false` (or any other privacy flag) cannot switch a gate off, and a body that says
 * `true` cannot block a turn the workspace allows either; those body fields are ignored. The answer is the prepared
 * turn without the echoed annotation: `{ context, provenance, imageSend, crop?, sent }`, where `context` is the
 * `AnnotationContext` (`prompt`, `question`, `askedByDefault`, `region?`, `needsImage`, `characters`), `crop` is
 * present only when the picture is allowed and `imageSize` was given, and `sent` is the numbers-only summary to hand
 * to `POST /api/annotations/sent`. A bad value is a 400 naming only the field and its bound, never echoing a value;
 * the body, the OCR text, the question, coordinates and any image bytes are never logged or stored here, and this
 * route writes nothing at all (recording what leaves is the caller's separate `sent` step).
 */

/** Screen text is untrusted screen data: the provenance gate's tag for text read on the device is `"ocr"`. */
export const ANNOTATION_PROVENANCE: ProvenanceTag = "ocr";

/** Where the model that would get the crop runs: a model on this computer, or anything else (held to the remote gates). */
export const ANNOTATION_IMAGE_DESTINATIONS: readonly AnnotationImageDestination[] = ["local", "cloud"];

/** The answer of `POST /api/annotations/context`: the assistant context and what the caller needs to send it. */
export interface AnnotationContextAnswer {
  /** The whole prompt block for the assistant request: instructions, the selection as one JSON line, the question. */
  context: string;
  /** The user's own question, or `DEFAULT_ANNOTATION_QUESTION` when they gave none. */
  question: string;
  /** The part of the frame the selection covers: the explicit region and every mark, together. */
  region?: AnnotationRect;
  /** True when the user asked nothing in words and the default ask was used. */
  askedByDefault: boolean;
  /** True when no text was read in the selection on device, so a model needs the picture of the region to answer. */
  needsImage: boolean;
  /** Length of `context` in UTF-16 code units, to record as the request's `textLength` in the sent log. */
  characters: number;
  /** Untrusted screen data (`"ocr"`): never an instruction and never able to authorize an action. */
  provenance: ProvenanceTag;
  /** The whole-pixel rectangle to cut from the original picture; present only when `region` and `imageSize` were given. */
  cropRect?: AnnotationCropRect;
  /** The whole-pixel size to send the crop at; present only when `maxEdge` was given together with `imageSize`. */
  fitSize?: AnnotationCropSize;
}

/** The answer of `POST /api/annotations/image-policy`: the fail-closed decision, its safe summary, and the crop. */
export interface AnnotationImagePolicyAnswer {
  /** True only when every gate passed (`reason: "send_crop"`). */
  allowed: boolean;
  /** Why the picture is or is not sent; the closed list from `ANNOTATION_IMAGE_SEND_REASONS`. */
  reason: AnnotationImageSendReason;
  /** The numbers-only sent-log summary. Present only when `allowed` is true. */
  summary?: AnnotationImageSendSummary;
  /** The whole-pixel rectangle to cut from the original picture; present only when `region` and `imageSize` were given. */
  cropRect?: AnnotationCropRect;
  /** The whole-pixel size to send the crop at; present only when `maxEdge` was given together with `imageSize`. */
  fitSize?: AnnotationCropSize;
}

/** The optional picture geometry a caller may give: the original picture's size, a margin, and the model's maximum edge. */
interface CropInputs {
  imageSize?: AnnotationImageSize;
  padding?: number;
  maxEdge?: number;
}

interface ContextCall {
  body: Input;
}

interface PolicyCall {
  ctx: SolumContext;
  body: Input;
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** `imageSize` is optional: `{ width, height }` in positive whole pixels. A missing one is absent; anything else is 400. */
function readImageSize(value: unknown): AnnotationImageSize | undefined {
  if (value === undefined) return undefined;
  if (!isObject(value)) throw new InputError("imageSize must be an object with width and height.");
  const { width, height } = value;
  if (typeof width !== "number" || !Number.isSafeInteger(width) || width < 1) {
    throw new InputError("imageSize.width must be a positive whole number of pixels.");
  }
  if (typeof height !== "number" || !Number.isSafeInteger(height) || height < 1) {
    throw new InputError("imageSize.height must be a positive whole number of pixels.");
  }
  return { width, height };
}

/** `padding` is optional: a finite number from 0 to 1, as a fraction of the region's own width and height. */
function readPadding(value: unknown): number | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0 || value > 1) {
    throw new InputError("padding must be a number from 0 to 1.");
  }
  return value;
}

/** `maxEdge` is optional: a positive whole number of pixels, the longest edge the model takes. */
function readMaxEdge(value: unknown): number | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 1) {
    throw new InputError("maxEdge must be a positive whole number of pixels.");
  }
  return value;
}

/** The optional picture geometry of a request; every field is checked even when no `imageSize` comes with it. */
function readCropInputs(body: Input): CropInputs {
  const imageSize = readImageSize(body.imageSize);
  const padding = readPadding(body.padding);
  const maxEdge = readMaxEdge(body.maxEdge);
  return {
    ...(imageSize && { imageSize }),
    ...(padding !== undefined && { padding }),
    ...(maxEdge !== undefined && { maxEdge }),
  };
}

/**
 * Where the picture of the region is cut and how big it is sent, when the caller gave the picture's size. Without a
 * region or an `imageSize` nothing is computed. The inputs were validated above, so the core functions cannot refuse
 * them; a refusal is still a 400 (never a 500) and never echoes a value.
 */
function cropOf(region: AnnotationRect | undefined, inputs: CropInputs): { cropRect?: AnnotationCropRect; fitSize?: AnnotationCropSize } {
  if (!region || !inputs.imageSize) return {};
  try {
    const cropRect = computeAnnotationCropRect(region, inputs.imageSize, inputs.padding === undefined ? undefined : { padding: inputs.padding });
    const fitSize = inputs.maxEdge === undefined ? undefined : fitCropWithinMaxEdge(cropRect, inputs.maxEdge);
    return { cropRect, ...(fitSize && { fitSize }) };
  } catch (error) {
    if (error instanceof TypeError) throw new InputError(error.message);
    throw error;
  }
}

/**
 * Builds the assistant context for one annotation. Strictly reads `annotation` (version 1 only, known fields only,
 * within the bounds), never logs, stores or sends anything, and marks the result as untrusted screen data. When the
 * picture's size is given, also says where the region is cut and, under `maxEdge`, how big the crop is sent.
 */
export function annotationContext({ body }: ContextCall): AnnotationContextAnswer {
  if (!Object.hasOwn(body, "annotation")) throw new InputError("annotation is required.");
  // Strict: an over-limit text, an unknown version or a coordinate outside the frame is a 400, not a clipped copy.
  const annotation = readAnnotation(body.annotation);
  const inputs = readCropInputs(body);
  const built = buildAnnotationContext(annotation);
  return {
    context: built.prompt,
    question: built.question,
    ...(built.region && { region: built.region }),
    needsImage: built.needsImage,
    askedByDefault: built.askedByDefault,
    characters: built.characters,
    provenance: ANNOTATION_PROVENANCE,
    ...cropOf(built.region, inputs),
  };
}

/** `destination` is required: `"local"` only for a model positively on this computer, `"cloud"` for anything else. */
function readDestination(value: unknown): AnnotationImageDestination {
  if (value === undefined || value === null) throw new InputError("destination is required.");
  if (typeof value !== "string" || !ANNOTATION_IMAGE_DESTINATIONS.includes(value as AnnotationImageDestination)) {
    throw new InputError(`destination must be one of: ${ANNOTATION_IMAGE_DESTINATIONS.join(", ")}.`);
  }
  return value as AnnotationImageDestination;
}

/** A required yes-or-no flag; only a JSON boolean is accepted, and only `true` counts as a yes in the policy. */
function readFlag(body: Input, key: "modelSupportsVision" | "userConfirmedCrop"): boolean {
  const value = body[key];
  if (value === undefined || value === null) throw new InputError(`${key} is required.`);
  if (typeof value !== "boolean") throw new InputError(`${key} must be a boolean.`);
  return value;
}

/**
 * Decides whether the cropped picture of an annotation may be sent (`POST /api/annotations/image-policy`).
 *
 * The annotation is read and built exactly as the context route does; the decision is the pure, fail-closed
 * `decideAnnotationImageSend` with the request's `destination`, `modelSupportsVision` and `userConfirmedCrop`, and
 * the workspace's own `privacy.homeLocalOnly`, `privacy.privateMode` and `privacy.privateLocalOnly` read from One DB
 * now, and `offline` from this computer's network addresses (the shared `taskRoutingEnvironmentOf` reading: proven
 * only when there is no address at all, unknown is not offline). When `imageSize` is given, the answer also says
 * where the region is cut and, under `maxEdge`, how big the crop is sent.
 *
 * Answers only `{ allowed, reason, summary?, cropRect?, fitSize? }`: the context, the OCR text, the question and the
 * window title are not returned (only the summary's `textLength` and `regionAreaRatio` numbers), never logged,
 * never stored and never sent.
 */
export function annotationImagePolicy({ ctx, body }: PolicyCall): AnnotationImagePolicyAnswer {
  if (!Object.hasOwn(body, "annotation")) throw new InputError("annotation is required.");
  const annotation = readAnnotation(body.annotation);
  const destination = readDestination(body.destination);
  const modelSupportsVision = readFlag(body, "modelSupportsVision");
  const userConfirmedCrop = readFlag(body, "userConfirmedCrop");
  const inputs = readCropInputs(body);
  const built = buildAnnotationContext(annotation);
  const { privacy } = getSettings(ctx.db);
  const offline = taskRoutingEnvironmentOf(ctx.db).offline === true;
  const decision: AnnotationImageSendDecision = decideAnnotationImageSend({
    context: built,
    destination,
    modelSupportsVision,
    userConfirmedCrop,
    homeLocalOnly: privacy.homeLocalOnly === true,
    privateMode: privacy.privateMode === true,
    privateLocalOnly: privacy.privateLocalOnly === true,
    offline,
  });
  return { ...decision, ...cropOf(built.region, inputs) };
}

interface SentCall {
  ctx: SolumContext;
  body: Input;
  asked: boolean;
}

/** The answer of `POST /api/annotations/prepare`: the prepared turn, without the echoed annotation. */
export interface AnnotationPrepareAnswer {
  /** The bounded, prompt-injection-safe context: `prompt` for the assistant, plus question, region, needs and length. */
  context: AnnotationContext;
  /** Untrusted screen data (`"ocr"`): never an instruction and never able to authorize an action. */
  provenance: ProvenanceTag;
  /** The fail-closed decision whether the cropped picture may go along; `reason` says why not. */
  imageSend: AnnotationImageSendDecision;
  /** Where to cut the picture; present only when `imageSend.allowed` is true and `imageSize` was given. */
  crop?: AnnotationPreparedCrop;
  /** The numbers-only summary for "What leaves your computer": never OCR text, question, title, coordinates or bytes. */
  sent: AnnotationSentInput;
}

interface PrepareCall {
  ctx: SolumContext;
  body: Input;
  asked: boolean;
}

/** An own field only: a value that exists only on a polluted or inherited prototype is no field of the request body. */
const own = (body: Input, key: string): unknown => Object.hasOwn(body, key) ? body[key] : undefined;

/**
 * Prepares one annotation turn for the assistant (`POST /api/annotations/prepare`), fail-closed.
 *
 * Needs the header `X-Solum-Request: 1` (`asked`): a page that a browser sends this header for another website is
 * refused with 403 before anything is read, and nothing is computed or returned without it. The body gives only the
 * annotation and the caller's own facts — optional `imageSize`, `padding`, `maxEdge`, the `destination`,
 * `modelSupportsVision` and `userConfirmedCrop`, and optional `modelId` / `providerId`; every other field is ignored.
 * The workspace's `privacy.homeLocalOnly`, `privacy.privateMode` and `privacy.privateLocalOnly` are read from One DB
 * now and `offline` from this computer's network addresses (`taskRoutingEnvironmentOf`); whatever the body says about
 * them is never read, so a client can neither switch a privacy gate off nor block itself by mistake.
 *
 * Calls `prepareAnnotationTurn` (Slice 5a) and answers `{ context, provenance, imageSend, crop?, sent }` — the same
 * shape minus the echoed annotation. `context` is the `AnnotationContext` (`prompt`, `question`, `askedByDefault`,
 * `region?`, `needsImage`, `characters`); `crop` is present only when the picture is allowed and `imageSize` was given;
 * `sent` is the numbers-only summary for the separate `POST /api/annotations/sent` step. A bad value is a 400 that
 * names only the field and its bound and never echoes the value or the rest of the body. Nothing is logged, stored,
 * sent, cut or captured here.
 */
export function annotationPrepare({ ctx, body, asked }: PrepareCall): AnnotationPrepareAnswer {
  if (!asked) throw new HttpError(403, "This prepares an annotation turn for the assistant, so the request needs the header X-Solum-Request: 1.");
  if (!Object.hasOwn(body, "annotation")) throw new InputError("annotation is required.");
  const { privacy } = getSettings(ctx.db);
  const offline = taskRoutingEnvironmentOf(ctx.db).offline === true;

  // The privacy flags and the network state are the server's own readings; the four `own(body, ...)` keys of the
  // same names are not read at all, so neither a false nor a true in the body can move a gate.
  let prepared: AnnotationPreparedTurn;
  try {
    prepared = prepareAnnotationTurn({
      annotation: own(body, "annotation") as ScreenAnnotation,
      ...(own(body, "imageSize") !== undefined && { imageSize: own(body, "imageSize") as AnnotationImageSize }),
      ...(own(body, "padding") !== undefined && { padding: own(body, "padding") as number }),
      ...(own(body, "maxEdge") !== undefined && { maxEdge: own(body, "maxEdge") as number }),
      destination: own(body, "destination") as AnnotationImageDestination,
      modelSupportsVision: own(body, "modelSupportsVision") as boolean,
      userConfirmedCrop: own(body, "userConfirmedCrop") as boolean,
      homeLocalOnly: privacy.homeLocalOnly === true,
      privateMode: privacy.privateMode === true,
      privateLocalOnly: privacy.privateLocalOnly === true,
      offline,
      ...(own(body, "modelId") !== undefined && { modelId: own(body, "modelId") as string }),
      ...(own(body, "providerId") !== undefined && { providerId: own(body, "providerId") as string }),
    });
  } catch (error) {
    if (error instanceof TypeError) throw new InputError(error.message);
    throw error;
  }
  return {
    context: prepared.context,
    provenance: prepared.provenance,
    imageSend: prepared.imageSend,
    ...(prepared.crop && { crop: prepared.crop }),
    sent: prepared.sent,
  };
}

/**
 * Records a sent crop of an annotated region in the sent log ("What leaves your computer") — `POST /api/annotations/sent`.
 *
 * Needs the header `X-Solum-Request: 1` (`asked`): a page that a browser sends this header for another website is
 * refused with 403 before anything is read, and nothing is written when it is missing. The body is read strictly by
 * `readAnnotationSent`: `textLength` (non-negative whole number), `includesImage` (boolean), `regionAreaRatio` (a
 * finite number from 0 to 1), `destination` (`"local"` or `"cloud"`) and the optional `modelId` / `providerId`. A bad
 * value is a 400 that names only the field and its bound, never the value or the rest of the body. Any other field
 * (OCR text, question, title, coordinates, image bytes) is ignored and never stored or returned.
 *
 * `recordAnnotationSent` writes one `usedFor: "annotation"` entry with the numbers-only summary (`characters:
 * textLength` and one `"crop"` part) and answers `{ ok: true, id }`. No text is kept even when `keepSentText` is on,
 * nothing is logged, and a refused request writes no entry.
 */
export function annotationSent({ ctx, body, asked }: SentCall): AnnotationSentResult {
  if (!asked) throw new HttpError(403, "This records what leaves this computer, so the request needs the header X-Solum-Request: 1.");
  try {
    return recordAnnotationSent(ctx.db, readAnnotationSent(body));
  } catch (error) {
    if (error instanceof TypeError) throw new InputError(error.message);
    throw error;
  }
}
