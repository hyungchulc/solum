/**
 * Writes a sent crop of an annotated screen region into "What leaves your computer" (the sent log) (#520, Slice 4c).
 *
 * Slice 3's `decideAnnotationImageSend` hands back only the numbers-only summary of a crop (`textLength`,
 * `includesImage`, `regionAreaRatio`). This module takes that summary with the destination (`"local"` or `"cloud"`)
 * and an optional model or provider ID, and records it through `SentLog` as one entry of `usedFor: "annotation"`:
 *
 * - `characters` is `textLength`;
 * - `parts` is one `"crop"` part holding `includesImage`, `regionAreaRatio` and `destination` — numbers and one flag,
 *   never text or bytes;
 * - `name` is the model ID, else the provider ID, else `"unknown"`;
 * - `place` is `{ at: "here" }` for a model on this computer and, for anything else, the provider ID (else the model
 *   ID) as `{ at: "provider", name }`, or `{ at: "unknown" }` when neither ID is known;
 * - no exact text is kept, even when the user asked to keep the exact words of a request (`keepSentText`).
 *
 * Nothing here reads an annotation, an OCR text, a question, a window title, a coordinate, an id of a record or any
 * picture byte: the only fields read are the ones `readAnnotationSent` names below. A body that carries anything else
 * (an OCR text, a question, a title, coordinates, image bytes) is ignored field by field and never stored, never
 * returned and never logged. The entry is written and closed as `ok` by the caller that hands the crop to the model;
 * nothing here sends a request or calls a model.
 */

import type { OneDb } from "../db/oneDb.js";
import { SentLog, type SentPart, type SentPlace } from "../models/sentLog.js";
import type { AnnotationImageDestination } from "./annotationPolicy.js";

/** The fields that `POST /api/annotations/sent` accepts and `readAnnotationSent` reads; every other field is ignored. */
export const ANNOTATION_SENT_FIELDS = ["textLength", "includesImage", "regionAreaRatio", "destination", "modelId", "providerId"] as const;

/** Most characters kept of a model or provider ID, the same bound as an annotation's own ids. */
export const ANNOTATION_SENT_ID_LIMIT = 200;

/** Destinations a sent crop can be recorded with: a model on this computer (`"local"`) or anywhere else (`"cloud"`). */
export const ANNOTATION_SENT_DESTINATIONS: readonly AnnotationImageDestination[] = ["local", "cloud"];

/** The name the sent log shows when the caller gave neither a model nor a provider ID. */
export const ANNOTATION_SENT_UNKNOWN_NAME = "unknown";

/**
 * The numbers-only summary of a sent crop, the same three values as `AnnotationImageSendSummary` with the flag allowed
 * to be false. Never the OCR text, the question, the prompt, a title, a coordinate or a picture byte.
 */
export interface AnnotationSentSummary {
  /** Length of the annotation context that went along, in UTF-16 code units. Recorded as the entry's `characters`. */
  textLength: number;
  /** Whether the cropped picture of the selected region went with the context. */
  includesImage: boolean;
  /** The part of the frame the selected region covers, from 0 to 1. */
  regionAreaRatio: number;
}

/** One sent crop as the sent log records it: the numbers-only summary, where it went and, optionally, to which model. */
export interface AnnotationSentInput extends AnnotationSentSummary {
  /** `"local"` only for a model positively on this computer; `"cloud"` for anything else. */
  destination: AnnotationImageDestination;
  /** Optional ID of the model that got the crop. */
  modelId?: string;
  /** Optional ID of the provider (program or service) that got the crop. */
  providerId?: string;
}

/** What the recording answers: the entry's id in the sent log and that it was written. */
export interface AnnotationSentResult {
  ok: true;
  id: string;
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** An own field only: a value that only exists on the prototype (polluted or not) is no field of the body. */
const own = (body: Record<string, unknown>, key: string): unknown => Object.hasOwn(body, key) ? body[key] : undefined;

function readId(value: unknown, name: "modelId" | "providerId"): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "string" || !value.trim()) throw new TypeError(`${name} must be a non-empty text.`);
  const trimmed = value.trim();
  if ([...trimmed].length > ANNOTATION_SENT_ID_LIMIT) throw new TypeError(`${name} must be at most ${ANNOTATION_SENT_ID_LIMIT} characters.`);
  if (/[\u0000-\u001f\u007f]/.test(trimmed)) throw new TypeError(`${name} must not have control characters.`);
  return trimmed;
}

/**
 * Reads a sent-crop record of unknown origin (a request body, a stored value) and returns a clean, fresh copy holding
 * only `textLength`, `includesImage`, `regionAreaRatio`, `destination` and, when given, `modelId` and `providerId`.
 *
 * Strict on the fields it knows: a missing or badly typed one, a negative or fractional `textLength`, a
 * `regionAreaRatio` outside 0 to 1 or not finite, a destination other than `"local"` or `"cloud"`, or a bad optional ID
 * throws a `TypeError` whose message names the field and its bound and never echoes the value or the rest of the body.
 * Every other field is ignored and never read, so an OCR text, a question, a window title, coordinates or picture
 * bytes that came along are never stored, returned or logged. The input is never changed.
 */
export function readAnnotationSent(value: unknown): AnnotationSentInput {
  if (!isObject(value)) throw new TypeError("The sent summary must be an object.");

  // Every other key (OCR text, question, title, coordinates, image bytes) is simply not read.
  const textLength = own(value, "textLength"), includesImage = own(value, "includesImage"), regionAreaRatio = own(value, "regionAreaRatio");
  const destination = own(value, "destination");

  if (textLength === undefined) throw new TypeError("textLength is required.");
  if (typeof textLength !== "number" || !Number.isSafeInteger(textLength) || textLength < 0) {
    throw new TypeError("textLength must be a non-negative whole number.");
  }
  if (includesImage === undefined) throw new TypeError("includesImage is required.");
  if (typeof includesImage !== "boolean") throw new TypeError("includesImage must be a boolean.");
  if (regionAreaRatio === undefined) throw new TypeError("regionAreaRatio is required.");
  if (typeof regionAreaRatio !== "number" || !Number.isFinite(regionAreaRatio) || regionAreaRatio < 0 || regionAreaRatio > 1) {
    throw new TypeError("regionAreaRatio must be a number from 0 to 1.");
  }
  if (destination === undefined) throw new TypeError("destination is required.");
  if (typeof destination !== "string" || !ANNOTATION_SENT_DESTINATIONS.includes(destination as AnnotationImageDestination)) {
    throw new TypeError(`destination must be one of: ${ANNOTATION_SENT_DESTINATIONS.join(", ")}.`);
  }
  const modelId = readId(own(value, "modelId"), "modelId"), providerId = readId(own(value, "providerId"), "providerId");

  return {
    textLength, includesImage, regionAreaRatio, destination: destination as AnnotationImageDestination,
    ...(modelId !== undefined && { modelId }), ...(providerId !== undefined && { providerId }),
  };
}

/**
 * Where the sent log says the crop went. A model on this computer stayed here (`{ at: "here" }`), which also leaves it
 * out of the "without what stayed on this computer" filter. Anything else went to its provider, named by the provider
 * ID when given, else by the model ID; with neither ID the place is unknown.
 */
function placeOfSent(sent: AnnotationSentInput): SentPlace {
  if (sent.destination === "local") return { at: "here" };
  const name = sent.providerId ?? sent.modelId;
  return name === undefined ? { at: "unknown" } : { at: "provider", name };
}

/**
 * Records one sent crop of an annotated region in the sent log ("What leaves your computer") and answers
 * `{ ok: true, id }` with the new entry's id. The input is read again with `readAnnotationSent`, so a bad record
 * throws before anything is written and writes nothing.
 *
 * The entry holds only the numbers-only summary (`characters: textLength` and one `"crop"` part with `includesImage`,
 * `regionAreaRatio` and `destination`), the model or provider ID as its `name` (else `"unknown"`) and the matching
 * `place`. No exact text is kept at all (`text` stays null even when `keepSentText` is on), no OCR text, question,
 * title, coordinate or picture byte is read or written, and the entry is closed as `ok` because the caller reports a
 * crop it has handed over.
 */
export function recordAnnotationSent(db: OneDb, value: AnnotationSentInput, { now = () => new Date() }: { now?: () => Date } = {}): AnnotationSentResult {
  const sent = readAnnotationSent(value);
  const part: SentPart = { kind: "crop", includesImage: sent.includesImage, regionAreaRatio: sent.regionAreaRatio, destination: sent.destination };
  const log = new SentLog(db, now);
  const id = log.begin({
    usedFor: "annotation", name: sent.modelId ?? sent.providerId ?? ANNOTATION_SENT_UNKNOWN_NAME, place: placeOfSent(sent),
    parts: [part], characters: sent.textLength,
  });
  log.end(id, "ok");
  return { ok: true, id };
}
