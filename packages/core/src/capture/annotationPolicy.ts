/**
 * Whether the cropped picture of an annotated screen region may be sent along with the annotation (#520, Slice 3).
 *
 * When no text was read in the selection on device, `buildAnnotationContext` reports `needsImage: true` and the
 * assistant needs the picture of the region to answer. This module is the pure, fail-closed decision that says
 * whether that picture may go, and when it may, hands back only the safe summary that "What leaves your computer"
 * (the sent log) records for it. Nothing here crops, reads, stores, uploads or calls a model, and nothing here looks
 * at the OCR text, the question or the prompt's words: the summary carries numbers and one flag, never text or bytes.
 *
 * Fail-closed: the picture goes only when every gate passes positively. A context that does not say `needsImage:
 * true`, a destination that is not literally `"local"`, a model that is not positively known to accept pictures, or
 * anything other than an explicit `true` from the user's confirmation of this crop refuses. Where more than one
 * refusal applies, the first in this order is reported:
 *
 * 1. `ocr_sufficient` — the picture is not needed: the selection has on-device OCR text (or the context does not say
 *    an image is needed), so no image has to leave this computer.
 * 2. `local_only_policy` — the destination is not `"local"` and `homeLocalOnly`, or `privateMode` with
 *    `privateLocalOnly`, keeps the request on this computer.
 * 3. `offline` — the destination is not `"local"` and this computer has no network connection now.
 * 4. `vision_unsupported` — the chosen model is not positively known to accept pictures.
 * 5. `confirmation_required` — the user has not explicitly confirmed sending this crop picture.
 * 6. `send_crop` — every gate passed; `allowed: true` with the safe sent-log summary.
 *
 * A model on this computer is not held back by the local-only or offline gates, because nothing leaves this computer.
 * The confirmation gate applies everywhere: drawing an annotation is not by itself permission to send its picture.
 *
 * The desktop app imports this file too, so nothing here may need Node at run time.
 */

import type { AnnotationContext, AnnotationRect } from "./annotation.js";

/**
 * Where the model that would get the crop runs. `"local"` is a model positively known to run on this computer; any
 * other value, known or not, is treated as remote and held to the local-only and offline gates.
 */
export type AnnotationImageDestination = "local" | "cloud";

/** Why the crop picture is or is not sent. The closed list: only `send_crop` allows the picture to go. */
export const ANNOTATION_IMAGE_SEND_REASONS = [
  "send_crop", "ocr_sufficient", "local_only_policy", "offline", "vision_unsupported", "confirmation_required",
] as const;

export type AnnotationImageSendReason = (typeof ANNOTATION_IMAGE_SEND_REASONS)[number];

/** What the caller knows at the moment of sending. Every flag describes the state now, not when the overlay opened. */
export interface AnnotationImageSendInput {
  /**
   * The context built for this annotation. Only `needsImage`, `region` and `characters` are read (the prompt's
   * length instead of `characters` when that is missing), never the prompt, OCR text or question.
   */
  context: AnnotationContext;
  /** `"local"` only when the model positively runs on this computer. Any other value is treated as remote. */
  destination: AnnotationImageDestination;
  /** True only when the chosen model positively accepts pictures. */
  modelSupportsVision: boolean;
  /** Privacy setting: Home chat stays on this computer. */
  homeLocalOnly: boolean;
  /** Privacy setting: private mode is on. */
  privateMode: boolean;
  /** Privacy setting: with private mode, no model that does not run on this computer gets anything. */
  privateLocalOnly: boolean;
  /** This computer has no network connection right now. */
  offline: boolean;
  /** The user explicitly confirmed sending this crop picture just now. Only `true` confirms. */
  userConfirmedCrop: boolean;
}

/**
 * What the sent log ("What leaves your computer") records for a sent crop: numbers and one flag only. It never
 * carries the prompt, the OCR text, the question, window titles, ids or any picture bytes.
 */
export interface AnnotationImageSendSummary {
  /** Length of the assistant context in UTF-16 code units (`AnnotationContext.characters`), the sent log's `textLength`. */
  textLength: number;
  /** The request includes the cropped picture of the selected region. */
  includesImage: true;
  /** The part of the frame the selected region covers, from 0 to 1, rounded to 4 decimals; 0 when no region is given. */
  regionAreaRatio: number;
}

export interface AnnotationImageSendDecision {
  /** True only for `send_crop`. */
  allowed: boolean;
  reason: AnnotationImageSendReason;
  /** The safe sent-log summary. Present only when `allowed` is true. */
  summary?: AnnotationImageSendSummary;
}

/** Four decimal places, the same precision the annotation's own geometry is summarized with. */
const ROUND = 1e4;

/** The part of one frame that the region covers, clipped to the frame and rounded; 0 when the region is unusable. */
function regionAreaRatio(region: AnnotationRect | undefined): number {
  if (!region || !Number.isFinite(region.width) || !Number.isFinite(region.height)) return 0;
  const width = Math.min(1, Math.max(0, region.width));
  const height = Math.min(1, Math.max(0, region.height));
  return Math.round(width * height * ROUND) / ROUND;
}

/** The context's length in UTF-16 code units; never reads past `characters` and the prompt's length. */
function contextLength(context: AnnotationContext | undefined): number {
  const { characters, prompt } = (context ?? {}) as Partial<AnnotationContext>;
  if (typeof characters === "number" && Number.isFinite(characters) && characters >= 0) return Math.trunc(characters);
  return typeof prompt === "string" ? prompt.length : 0;
}

/**
 * Decides whether the cropped picture of an annotated region may be sent with the annotation context. Pure and
 * fail-closed: only when every gate passes positively is `allowed: true` with `reason: "send_crop"` and the safe
 * sent-log summary returned; any other outcome is a refusal with a reason from `ANNOTATION_IMAGE_SEND_REASONS` and no
 * summary. The input is never changed, and the summary is a new object holding only `textLength`, `includesImage`
 * and `regionAreaRatio`.
 */
export function decideAnnotationImageSend(input: AnnotationImageSendInput): AnnotationImageSendDecision {
  const call = (input ?? {}) as Partial<AnnotationImageSendInput>;
  const { context } = call;

  // Only a context that positively says a picture is needed goes further. False, missing or not a boolean counts as
  // "no picture needed" (OCR text read on device is enough), so an image is never sent without a reason for it.
  if (context?.needsImage !== true) return { allowed: false, reason: "ocr_sufficient" };

  // Anything that is not positively the model on this computer is treated as remote and held to the remote gates.
  const remote = call.destination !== "local";
  const localOnly = call.homeLocalOnly === true || (call.privateMode === true && call.privateLocalOnly === true);
  if (remote && localOnly) return { allowed: false, reason: "local_only_policy" };
  if (remote && call.offline === true) return { allowed: false, reason: "offline" };

  // A model must positively accept pictures, and the user must positively confirm this crop, on this computer too.
  if (call.modelSupportsVision !== true) return { allowed: false, reason: "vision_unsupported" };
  if (call.userConfirmedCrop !== true) return { allowed: false, reason: "confirmation_required" };

  return {
    allowed: true,
    reason: "send_crop",
    summary: {
      textLength: contextLength(context),
      includesImage: true,
      regionAreaRatio: regionAreaRatio(context.region),
    },
  };
}
