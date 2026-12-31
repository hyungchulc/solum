/**
 * Whether the picture of a marked part of a Timeline picture goes along with the draft's message (#520, Slice 6).
 *
 * When the user draws around a part of a Timeline frame and asks about it, `homeMoment` writes two files into the
 * shared draft: the text of the whole screen with the place that was marked, and the JPEG of the marked part beside
 * it. This module is the pure, fail-closed decision whether that JPEG is handed to the chosen model as a picture, or
 * whether the model gets only the text as before. It also says, in one sentence, what the model is told about the
 * picture, and finds the two files of a mark among the attachments of a message.
 *
 * Fail-closed: only a model that positively sees pictures gets the picture, and only when every gate passes. Where
 * more than one refusal applies, the first in this order is reported:
 *
 * 1. `incognito` — Solum is incognito: nothing of it is sent.
 * 2. `model_cannot_see_pictures` — the chosen model has not been shown to accept pictures (a CLI program, an API
 *    model, Auto, or an Ollama model whose `/api/show` does not list `vision`).
 * 3. `local_only_policy` — the model is not on this computer and `homeLocalOnly`, or private mode with
 *    `privateLocalOnly`, keeps the request on this computer.
 * 4. `offline` — the model is not on this computer and this computer has no network connection now.
 * 5. `picture_unusable` — the crop JPEG could not be read, or is over the bound that `homeMoment` accepts.
 * 6. `picture_sent` — every gate passed; the picture goes along.
 *
 * A model on this computer is not held back by the local-only or offline gates, because nothing leaves this computer.
 * Nothing here reads a file, stores, uploads or calls a model, and nothing here looks at the OCR text or the question:
 * the decision reads booleans only. The desktop app imports this file too, so nothing here may need Node at run time.
 */

/** The line `homeMoment` writes at the top of the text of a marked moment; a text with it is the text of a mark. */
export const ANNOTATION_CROP_MARKER = "Marked by the user: a part of this screen,";

/** Most bytes of one crop picture that is sent to a model: the same bound that `homeMoment` accepts for the JPEG. */
export const ANNOTATION_CROP_BYTES_LIMIT = 1_500_000;

/** Why the picture of a marked part is or is not sent with the message. The closed list: only `picture_sent` sends. */
export const ANNOTATION_CROP_DELIVERY_REASONS = [
  "picture_sent", "incognito", "model_cannot_see_pictures", "local_only_policy", "offline", "picture_unusable",
] as const;

export type AnnotationCropDeliveryReason = (typeof ANNOTATION_CROP_DELIVERY_REASONS)[number];

/** Where the model that would get the picture runs: on this computer, or anywhere else. */
export type AnnotationCropDestination = "local" | "cloud";

/** What the caller knows at the moment the message is sent. Every flag describes the state now, not when it was drawn. */
export interface AnnotationCropDeliveryInput {
  /** True only when the chosen model positively accepts pictures. */
  modelSeesPictures: boolean;
  /** True only when that model positively runs on this computer. */
  modelOnThisComputer: boolean;
  /** Solum is incognito now. */
  incognito: boolean;
  /** Privacy setting: Home chat stays on this computer. */
  homeLocalOnly: boolean;
  /** Privacy setting: private mode is on. */
  privateMode: boolean;
  /** Privacy setting: with private mode, no model that does not run on this computer gets anything. */
  privateLocalOnly: boolean;
  /** This computer has no network connection right now. */
  offline: boolean;
  /** True only when the crop JPEG was read and is within `ANNOTATION_CROP_BYTES_LIMIT`. */
  pictureReadable: boolean;
}

export interface AnnotationCropDeliveryDecision {
  /** True only for `picture_sent`. */
  sendPicture: boolean;
  reason: AnnotationCropDeliveryReason;
  /** Where the model runs: `"local"` only when it positively runs on this computer; any other value is `"cloud"`. */
  destination: AnnotationCropDestination;
}

type Json = Record<string, unknown>;

function flag(value: unknown): boolean {
  // Only a literal `true` opens a gate; anything malformed counts as closed.
  return value === true;
}

/**
 * Decides whether the crop picture of a marked part goes with the message. Pure and fail-closed: only when every gate
 * passes positively is `sendPicture: true` returned; any other outcome is a refusal whose `reason` is one of
 * `ANNOTATION_CROP_DELIVERY_REASONS`. The input is never changed.
 */
export function decideAnnotationCropDelivery(input: AnnotationCropDeliveryInput): AnnotationCropDeliveryDecision {
  const call = (input ?? {}) as unknown as Partial<Json>;
  const destination: AnnotationCropDestination = flag(call.modelOnThisComputer) ? "local" : "cloud";
  const refuse = (reason: Exclude<AnnotationCropDeliveryReason, "picture_sent">): AnnotationCropDeliveryDecision =>
    ({ sendPicture: false, reason, destination });

  if (flag(call.incognito)) return refuse("incognito");
  if (!flag(call.modelSeesPictures)) return refuse("model_cannot_see_pictures");
  if (destination === "cloud" && (flag(call.homeLocalOnly) || (flag(call.privateMode) && flag(call.privateLocalOnly)))) {
    return refuse("local_only_policy");
  }
  if (destination === "cloud" && flag(call.offline)) return refuse("offline");
  if (!flag(call.pictureReadable)) return refuse("picture_unusable");
  return { sendPicture: true, reason: "picture_sent", destination };
}

/** What the model is told about the picture of the marked part, as one line added to the text of the whole screen. */
export function annotationCropDeliveryNote(reason: AnnotationCropDeliveryReason): string {
  const notIncluded = "Not included: the picture of that part.";
  const whole = "The text below is of the whole screen, and which of it is inside the marked part is not known.";
  switch (reason) {
    case "picture_sent":
      return "The picture of the marked part is attached to this message: look at it together with the text of the whole screen below.";
    case "incognito":
      return `${notIncluded} Solum is incognito, so nothing of it is sent or kept. ${whole}`;
    case "model_cannot_see_pictures":
      return `${notIncluded} This model cannot be given pictures here. ${whole}`;
    case "local_only_policy":
      return `${notIncluded} Privacy settings let only a model on this computer receive it. ${whole}`;
    case "offline":
      return `${notIncluded} This computer is offline. ${whole}`;
    case "picture_unusable":
      return `${notIncluded} The picture could not be attached to this message. ${whole}`;
  }
}

/** What `annotationCropPair` reads of a file: only what says whether it is one of the two files of a mark. */
export interface AnnotationCropFile {
  name: string;
  kind: string;
  mimeType: string;
}

/**
 * The two files that a mark on a Timeline picture makes: the text file `homeMoment` wrote and the JPEG of the marked
 * part beside it, with the same name but for `.txt` and `.jpg`. Anything else (a picture of its own, a text without
 * its JPEG) is no pair. Whether the text really is the text of a mark is checked by whoever reads its content
 * (`ANNOTATION_CROP_MARKER`).
 */
export function annotationCropPair<T extends AnnotationCropFile>(files: readonly T[]): { text: T; picture: T } | undefined {
  if (!Array.isArray(files)) return undefined;
  for (const picture of files) {
    if (picture?.kind !== "image" || picture.mimeType !== "image/jpeg" || !picture.name.endsWith(".jpg")) continue;
    const wanted = `${picture.name.slice(0, -".jpg".length)}.txt`;
    const text = files.find((file) => file?.kind === "file" && file.mimeType === "text/plain" && file.name === wanted);
    if (text) return { text, picture };
  }
  return undefined;
}
