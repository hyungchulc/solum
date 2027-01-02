/**
 * Whether the picture of a marked part of a Timeline picture goes along with the draft's message (#520, Slice 6).
 *
 * When the user draws around a part of a Timeline frame and asks about it, `homeMoment` writes two files into the
 * shared draft: the text of the whole screen with the place that was marked, and the JPEG of the marked part beside
 * it. When the app could also cut out the whole screen, a third file beside them holds that whole picture with the
 * lines that were drawn on it (#954), and it goes only together with the picture of the marked part, under the same
 * decision. This module is the pure, fail-closed decision whether those JPEGs are handed to the chosen model as
 * pictures, or whether the model gets only the text as before. It also says, in one sentence, what the model is told
 * about the pictures, and finds the files of a mark among the attachments of a message.
 *
 * What the owner decided about a picture going to a model that is not on this computer (#520):
 *
 * - The first time a picture would go to a model that is not certainly on this computer, Solum asks, showing the
 *   picture, the model and who gets it. Nothing is sent before a choice.
 * - The answers are: `always`, `this_time` (this message only, never stored), `text_only` (only the text of the
 *   screen, never the picture), `local_only` (only a model on this computer: neither the picture nor its text goes
 *   to a model elsewhere) and `never` (no model gets the picture). All but `this_time` are remembered in
 *   `privacy.pictureOutside`.
 * - Private mode, incognito and the local-only settings stay stronger than `always`: with private mode on only the
 *   text goes.
 * - When nobody can be asked (a waiting message, a phone, a job), without a remembered choice no picture goes and the
 *   text says so.
 *
 * Fail-closed: only a model that positively sees pictures gets the picture, and only when every gate passes. Where
 * more than one refusal applies, the first in this order is reported:
 *
 * 1. `incognito` — Solum is incognito: nothing of it is sent.
 * 2. `local_only_policy` with `blocked: true` — the model is not on this computer and the user chose `local_only`
 *    ("only an AI on this computer"): neither the picture nor its text goes to that model. This holds whatever the
 *    model can see and in private mode, so it is looked at before every other gate but incognito.
 * 3. `model_cannot_see_pictures` — the chosen model has not been shown to accept pictures.
 * 4. `choice_never` — the user chose that no model gets a picture of the screen.
 * 5. `private_mode` — to a model not on this computer while private mode is on: only the text goes.
 * 6. `local_only_policy` — the model is not on this computer and `homeLocalOnly`: only the text goes.
 * 7. `choice_text_only` — the user chose that a model outside this computer gets only the text of the screen.
 * 8. `offline` — the model is not on this computer and this computer has no network connection now.
 * 9. `picture_unusable` — the crop JPEG could not be read, or is over the bound that `homeMoment` accepts.
 * 10. `needs_consent` — the model is not on this computer and the user has not chosen yet (`always` or `this_time`
 *    would send it). The caller asks when a window can, and keeps the picture back with this note when not.
 * 11. `picture_sent` — every gate passed; the picture goes along.
 *
 * A model on this computer is not held back by the private-mode, local-only, consent or offline gates, because nothing
 * leaves this computer. Nothing here reads a file, stores, uploads or calls a model, and nothing here looks at the
 * OCR text or the question: the decision reads booleans and fixed values only. The desktop app imports this file too,
 * so nothing here may need Node at run time.
 */

/** The line `homeMoment` writes at the top of the text of a marked moment; a text with it is the text of a mark. */
export const ANNOTATION_CROP_MARKER = "Marked by the user: a part of this screen,";

/** Most bytes of one crop picture that is sent to a model: the same bound that `homeMoment` accepts for the JPEG. */
export const ANNOTATION_CROP_BYTES_LIMIT = 1_500_000;

/** The choices that are remembered in `privacy.pictureOutside` (and what the user can change in Settings). */
export const PICTURE_OUTSIDE_CHOICES = ["always", "text_only", "local_only", "never"] as const;

/** One answer to the question about a picture going to a model that is not on this computer. `this_time` is for one message only. */
export const PICTURE_CONSENT_ANSWERS = ["always", "this_time", "text_only", "local_only", "never"] as const;
export type PictureConsentAnswer = (typeof PICTURE_CONSENT_ANSWERS)[number];

/** Why the picture of a marked part is or is not sent with the message. The closed list: only `picture_sent` sends. */
export const ANNOTATION_CROP_DELIVERY_REASONS = [
  "picture_sent", "incognito", "model_cannot_see_pictures", "choice_never", "private_mode", "local_only_policy",
  "choice_text_only", "offline", "picture_unusable", "needs_consent",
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
  /** Privacy setting: private mode is on (in the settings or for this message or chat). */
  privateMode: boolean;
  /** This computer has no network connection right now. */
  offline: boolean;
  /** True only when the crop JPEG was read and is within `ANNOTATION_CROP_BYTES_LIMIT`. */
  pictureReadable: boolean;
  /** The remembered choice from `privacy.pictureOutside`; empty (or anything unknown) means that the user has not chosen yet. */
  choice?: string;
  /** The user said this once only, for this message alone. */
  oneTime?: boolean;
}

export interface AnnotationCropDeliveryDecision {
  /** True only for `picture_sent`. */
  sendPicture: boolean;
  reason: AnnotationCropDeliveryReason;
  /** Where the model runs: `"local"` only when it positively runs on this computer; any other value is `"cloud"`. */
  destination: AnnotationCropDestination;
  /** True only for the choice `local_only` to a model not on this computer: neither the picture nor its text may go there. */
  blocked: boolean;
}

function flag(value: unknown): boolean {
  // Only a literal `true` opens a gate; anything malformed counts as closed.
  return value === true;
}

/** The remembered choice, narrowed: anything that is not one of the four stored choices is no choice yet. */
export function pictureOutsideChoiceOf(value: unknown): "" | (typeof PICTURE_OUTSIDE_CHOICES)[number] {
  return typeof value === "string" && (PICTURE_OUTSIDE_CHOICES as readonly string[]).includes(value) ? (value as (typeof PICTURE_OUTSIDE_CHOICES)[number]) : "";
}

/** Whether an answer to the question is one of the five that the owner chose. */
export function isPictureConsentAnswer(value: unknown): value is PictureConsentAnswer {
  return typeof value === "string" && (PICTURE_CONSENT_ANSWERS as readonly string[]).includes(value);
}

/**
 * Decides whether the crop picture of a marked part goes with the message. Pure and fail-closed: only when every gate
 * passes positively is `sendPicture: true` returned; any other outcome is a refusal whose `reason` is one of
 * `ANNOTATION_CROP_DELIVERY_REASONS`. The input is never changed.
 */
export function decideAnnotationCropDelivery(input: AnnotationCropDeliveryInput): AnnotationCropDeliveryDecision {
  const call = (input ?? {}) as unknown as Record<string, unknown>;
  const destination: AnnotationCropDestination = flag(call.modelOnThisComputer) ? "local" : "cloud";
  const choice = pictureOutsideChoiceOf(call.choice);
  const refuse = (reason: Exclude<AnnotationCropDeliveryReason, "picture_sent">): AnnotationCropDeliveryDecision =>
    ({ sendPicture: false, reason, destination, blocked: false });

  if (flag(call.incognito)) return refuse("incognito");
  // Only an AI on this computer: neither the picture nor its text goes to a model elsewhere. It holds whatever the
  // model can see (none, or a picture when private mode is on), so it comes before those gates and blocks the text.
  if (destination === "cloud" && choice === "local_only") return { sendPicture: false, reason: "local_only_policy", destination, blocked: true };
  if (!flag(call.modelSeesPictures)) return refuse("model_cannot_see_pictures");
  // No model gets the picture, on this computer or anywhere else.
  if (choice === "never") return refuse("choice_never");
  if (destination === "cloud") {
    if (flag(call.privateMode)) return refuse("private_mode");
    if (flag(call.homeLocalOnly)) return refuse("local_only_policy");
    if (choice === "text_only") return refuse("choice_text_only");
    if (flag(call.offline)) return refuse("offline");
    if (!flag(call.pictureReadable)) return refuse("picture_unusable");
    if (flag(call.oneTime) || choice === "always") return { sendPicture: true, reason: "picture_sent", destination, blocked: false };
    return refuse("needs_consent");
  }
  if (!flag(call.pictureReadable)) return refuse("picture_unusable");
  return { sendPicture: true, reason: "picture_sent", destination, blocked: false };
}

/**
 * What the model is told about the pictures of the mark, as one line added to the text of the whole screen.
 * `wholeScreen` says that the picture of the whole screen goes beside the marked part (#954): it goes under the same
 * decision, so a sent one says both are attached and a held-back one says neither is.
 */
export function annotationCropDeliveryNote(reason: AnnotationCropDeliveryReason, wholeScreen = false): string {
  const notIncluded = wholeScreen ? "Not included: the pictures of the marked part and of the whole screen." : "Not included: the picture of that part.";
  const whole = "The text of the whole screen is in this message, and which of it is inside the marked part is not known.";
  switch (reason) {
    case "picture_sent":
      return wholeScreen
        ? "The pictures of the marked part and of the whole screen are attached to this message: the marked part is first and the whole screen second, with the lines that the user drew on it. Look at them together with the text of the whole screen in it."
        : "The picture of the marked part is attached to this message: look at it together with the text of the whole screen in it.";
    case "incognito":
      return `${notIncluded} Solum is incognito, so nothing of it is sent or kept. ${whole}`;
    case "model_cannot_see_pictures":
      return `${notIncluded} This model cannot be given pictures here. ${whole}`;
    case "choice_never":
      return `${notIncluded} The user chose that no model gets a picture of the screen. ${whole}`;
    case "private_mode":
      return `${notIncluded} Private mode is on, so only the text goes to a model outside this computer. ${whole}`;
    case "local_only_policy":
      return `${notIncluded} Privacy settings let only a model on this computer receive it. ${whole}`;
    case "choice_text_only":
      return `${notIncluded} The user chose that a model outside this computer gets only the text of the screen. ${whole}`;
    case "offline":
      return `${notIncluded} This computer is offline. ${whole}`;
    case "picture_unusable":
      return `${notIncluded} The picture could not be attached to this message. ${whole}`;
    case "needs_consent":
      return `${notIncluded} The user has not chosen yet whether a picture of the screen may go to a model outside this computer, and nobody could be asked now. ${whole}`;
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

/**
 * The name that `homeMoment` gives the whole-screen picture beside the crop of a mark (#954): the crop `X.jpg` has
 * `X (whole screen).jpg` beside it. It has another name, so `annotationCropPair` never takes it for the crop.
 */
export function annotationWholeName(cropName: string): string {
  return `${cropName.endsWith(".jpg") ? cropName.slice(0, -".jpg".length) : cropName} (whole screen).jpg`;
}

/**
 * The whole-screen picture of a mark among the attachments of a message: an image JPEG named after the crop by
 * `annotationWholeName` (#954). Anything else (another name, another type, no crop) is none.
 */
export function annotationWholePicture<T extends AnnotationCropFile>(files: readonly T[], crop: T): T | undefined {
  if (!Array.isArray(files) || !crop?.name.endsWith(".jpg")) return undefined;
  const wanted = annotationWholeName(crop.name);
  return files.find((file) => file?.kind === "image" && file.mimeType === "image/jpeg" && file.name === wanted);
}
