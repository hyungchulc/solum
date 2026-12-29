import { buildAnnotationContext, readAnnotation, type AnnotationRect, type ProvenanceTag } from "@solum/core";
import { InputError, type Input } from "./validate.js";

/**
 * The daemon's part of screen-region annotations (#520, Slice 2).
 *
 * `POST /api/annotations/context` takes the annotation that the overlay hands over — the anchor it was drawn on (the
 * current screen, a Timeline frame or an attachment of a record), the marks and/or selected region, an optional
 * question and the OCR text read on device — reads it strictly through `readAnnotation` and returns the bounded,
 * prompt-injection-safe context that `buildAnnotationContext` builds for the same assistant conversation.
 *
 * Only version 1 is read. Anything outside the shape or over a limit (marks, pen points, question, OCR text, app,
 * title, ids) or a version this code does not know is refused with 400 rather than cut: the overlay uses
 * `makeAnnotation` to cut what the user drew, while the daemon never clips whatever arrives over the wire.
 *
 * It is a pure computation: nothing is captured, stored, sent to a model or written to the audit log or the sent log
 * here. The request body, the OCR text and the question are never logged, and a refused annotation names only the
 * field and its bound, never the text. Everything that came from the screen — OCR text, the app name and the window
 * title — is untrusted data, not the user's words: every answer carries `provenance: "ocr"`, the provenance gate's
 * untrusted tag for text read on the device from the screen (`UNTRUSTED_PROVENANCE_TAGS`), so nothing in it can
 * authorize an action. Whether a vision model may also get the cropped picture of the region (`needsImage`) is the
 * caller's decision under its own policy; no picture is read or sent here.
 */

/** Screen text is untrusted screen data: the provenance gate's tag for text read on the device is `"ocr"`. */
export const ANNOTATION_PROVENANCE: ProvenanceTag = "ocr";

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
}

interface ContextCall {
  body: Input;
}

/**
 * Builds the assistant context for one annotation. Strictly reads `annotation` (version 1 only, known fields only,
 * within the bounds), never logs, stores or sends anything, and marks the result as untrusted screen data.
 */
export function annotationContext({ body }: ContextCall): AnnotationContextAnswer {
  if (!Object.hasOwn(body, "annotation")) throw new InputError("annotation is required.");
  // Strict: an over-limit text, an unknown version or a coordinate outside the frame is a 400, not a clipped copy.
  const annotation = readAnnotation(body.annotation);
  const built = buildAnnotationContext(annotation);
  return {
    context: built.prompt,
    question: built.question,
    ...(built.region && { region: built.region }),
    needsImage: built.needsImage,
    askedByDefault: built.askedByDefault,
    characters: built.characters,
    provenance: ANNOTATION_PROVENANCE,
  };
}
