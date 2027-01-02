import { describe, expect, it } from "vitest";
import {
  ANNOTATION_CROP_DELIVERY_REASONS, ANNOTATION_CROP_MARKER, annotationCropDeliveryNote, annotationCropPair,
  annotationWholeName, annotationWholePicture, decideAnnotationCropDelivery, isPictureConsentAnswer, pictureOutsideChoiceOf,
  type AnnotationCropDeliveryInput,
} from "./annotationCropDelivery.js";

const open: AnnotationCropDeliveryInput = {
  modelSeesPictures: true, modelOnThisComputer: true, incognito: false, homeLocalOnly: false,
  privateMode: false, offline: false, pictureReadable: true, choice: "",
};

describe("decideAnnotationCropDelivery", () => {
  it("sends the picture to a model on this computer without asking, and says where it goes", () => {
    for (const extra of [{}, { choice: "always" }, { choice: "text_only" }, { choice: "local_only" }, { oneTime: true }]) {
      expect(decideAnnotationCropDelivery({ ...open, ...extra }), JSON.stringify(extra)).toEqual({ sendPicture: true, reason: "picture_sent", destination: "local", blocked: false });
    }
  });

  it("asks the first time a picture would go to a model outside this computer, and sends it only by the answer", () => {
    // Nothing chosen yet: not sent, and the caller is the one that asks (needs_consent).
    expect(decideAnnotationCropDelivery({ ...open, modelOnThisComputer: false })).toEqual({ sendPicture: false, reason: "needs_consent", destination: "cloud", blocked: false });
    // "This time only" and the remembered "always" send it; anything unknown is no choice yet.
    expect(decideAnnotationCropDelivery({ ...open, modelOnThisComputer: false, oneTime: true })).toEqual({ sendPicture: true, reason: "picture_sent", destination: "cloud", blocked: false });
    expect(decideAnnotationCropDelivery({ ...open, modelOnThisComputer: false, choice: "always" })).toEqual({ sendPicture: true, reason: "picture_sent", destination: "cloud", blocked: false });
    expect(decideAnnotationCropDelivery({ ...open, modelOnThisComputer: false, choice: "yes" })).toMatchObject({ sendPicture: false, reason: "needs_consent" });
    expect(decideAnnotationCropDelivery({ ...open, modelOnThisComputer: false, choice: "this_time" })).toMatchObject({ sendPicture: false, reason: "needs_consent" });
  });

  it("carries out the remembered choices: text only, only an AI on this computer, and not allowed", () => {
    expect(decideAnnotationCropDelivery({ ...open, modelOnThisComputer: false, choice: "text_only" })).toEqual({ sendPicture: false, reason: "choice_text_only", destination: "cloud", blocked: false });
    // Only on this computer: neither the picture nor its text goes to a model elsewhere (blocked).
    expect(decideAnnotationCropDelivery({ ...open, modelOnThisComputer: false, choice: "local_only" })).toEqual({ sendPicture: false, reason: "local_only_policy", destination: "cloud", blocked: true });
    // Not allowed: no model gets the picture, on this computer or outside it.
    for (const modelOnThisComputer of [true, false]) {
      expect(decideAnnotationCropDelivery({ ...open, modelOnThisComputer, choice: "never" })).toEqual({ sendPicture: false, reason: "choice_never", destination: modelOnThisComputer ? "local" : "cloud", blocked: false });
      expect(decideAnnotationCropDelivery({ ...open, modelOnThisComputer, oneTime: true, choice: "never" })).toMatchObject({ sendPicture: false, reason: "choice_never" });
    }
    // The choices that concern a model outside this computer do not hold back a model on it.
    expect(decideAnnotationCropDelivery({ ...open, choice: "text_only" })).toMatchObject({ sendPicture: true });
    expect(decideAnnotationCropDelivery({ ...open, choice: "local_only" })).toEqual({ sendPicture: true, reason: "picture_sent", destination: "local", blocked: false });
  });

  it("holds back the text too for 'only an AI on this computer' whatever the model can see and in private mode", () => {
    // A model outside this computer gets neither the picture nor its text: no vision, private mode, or 'this time only'.
    for (const extra of [
      { modelSeesPictures: false },
      { modelSeesPictures: "yes" as unknown as boolean },
      { privateMode: true, modelSeesPictures: true },
      { privateMode: true, modelSeesPictures: false, oneTime: true },
      { homeLocalOnly: true, modelSeesPictures: true },
      { offline: true, modelSeesPictures: true, pictureReadable: false },
    ]) {
      expect(decideAnnotationCropDelivery({ ...open, modelOnThisComputer: false, choice: "local_only", ...extra }), JSON.stringify(extra))
        .toEqual({ sendPicture: false, reason: "local_only_policy", destination: "cloud", blocked: true });
    }
    // Incognito stays first: nothing of it goes anywhere.
    expect(decideAnnotationCropDelivery({ ...open, modelOnThisComputer: false, choice: "local_only", incognito: true })).toEqual({ sendPicture: false, reason: "incognito", destination: "cloud", blocked: false });
    // A model on this computer is not held back: nothing leaves the computer.
    expect(decideAnnotationCropDelivery({ ...open, modelSeesPictures: false, choice: "local_only" })).toEqual({ sendPicture: false, reason: "model_cannot_see_pictures", destination: "local", blocked: false });
    expect(decideAnnotationCropDelivery({ ...open, privateMode: true, choice: "local_only" })).toEqual({ sendPicture: true, reason: "picture_sent", destination: "local", blocked: false });
  });

  it("keeps private mode, the local-only setting and incognito stronger than Always", () => {
    expect(decideAnnotationCropDelivery({ ...open, modelOnThisComputer: false, privateMode: true, choice: "always" })).toEqual({ sendPicture: false, reason: "private_mode", destination: "cloud", blocked: false });
    expect(decideAnnotationCropDelivery({ ...open, modelOnThisComputer: false, privateMode: true, oneTime: true })).toMatchObject({ reason: "private_mode" });
    expect(decideAnnotationCropDelivery({ ...open, modelOnThisComputer: false, homeLocalOnly: true, choice: "always" })).toEqual({ sendPicture: false, reason: "local_only_policy", destination: "cloud", blocked: false });
    // A model on this computer is not held back: nothing leaves the computer.
    expect(decideAnnotationCropDelivery({ ...open, privateMode: true, homeLocalOnly: true, choice: "always" })).toMatchObject({ sendPicture: true });
    expect(decideAnnotationCropDelivery({ ...open, incognito: true, modelSeesPictures: false })).toEqual({ sendPicture: false, reason: "incognito", destination: "local", blocked: false });
  });

  it("refuses a model that is not positively known to see pictures", () => {
    for (const extra of [{ modelSeesPictures: false }, { modelSeesPictures: "true" as unknown as boolean }]) {
      expect(decideAnnotationCropDelivery({ ...open, ...extra })).toMatchObject({ sendPicture: false, reason: "model_cannot_see_pictures" });
    }
  });

  it("keeps the order of the gates: choice, private mode, policy, offline, the picture itself, then consent", () => {
    expect(decideAnnotationCropDelivery({ ...open, modelOnThisComputer: false, choice: "never", privateMode: true, offline: true, pictureReadable: false })).toMatchObject({ reason: "choice_never" });
    expect(decideAnnotationCropDelivery({ ...open, modelOnThisComputer: false, choice: "always", privateMode: true, homeLocalOnly: true, offline: true })).toMatchObject({ reason: "private_mode" });
    expect(decideAnnotationCropDelivery({ ...open, modelOnThisComputer: false, choice: "always", homeLocalOnly: true, offline: true })).toMatchObject({ reason: "local_only_policy" });
    expect(decideAnnotationCropDelivery({ ...open, modelOnThisComputer: false, choice: "text_only", offline: true, pictureReadable: false })).toMatchObject({ reason: "choice_text_only" });
    expect(decideAnnotationCropDelivery({ ...open, modelOnThisComputer: false, choice: "always", offline: true, pictureReadable: false })).toMatchObject({ reason: "offline" });
    expect(decideAnnotationCropDelivery({ ...open, modelOnThisComputer: false, choice: "always", pictureReadable: false })).toMatchObject({ reason: "picture_unusable" });
    expect(decideAnnotationCropDelivery({ ...open, modelOnThisComputer: false, offline: true })).toMatchObject({ reason: "offline" });
    expect(decideAnnotationCropDelivery({ ...open, offline: true })).toMatchObject({ sendPicture: true });
    expect(decideAnnotationCropDelivery({ ...open, pictureReadable: false })).toMatchObject({ sendPicture: false, reason: "picture_unusable" });
  });

  it("treats a missing or malformed input as closed, and never changes what it is given", () => {
    const input = { ...open };
    decideAnnotationCropDelivery(input);
    expect(input).toEqual(open);
    expect(decideAnnotationCropDelivery(undefined as unknown as AnnotationCropDeliveryInput)).toMatchObject({ sendPicture: false, reason: "model_cannot_see_pictures" });
    expect(decideAnnotationCropDelivery({ ...open, homeLocalOnly: "yes" as unknown as boolean })).toMatchObject({ sendPicture: true });
  });

  it("narrows the stored choice and accepts only the five answers", () => {
    expect(pictureOutsideChoiceOf("always")).toBe("always");
    for (const not of ["", "this_time", "yes", null, 1, undefined]) expect(pictureOutsideChoiceOf(not)).toBe("");
    for (const answer of ["always", "this_time", "text_only", "local_only", "never"]) expect(isPictureConsentAnswer(answer)).toBe(true);
    for (const not of ["", "ask", "yes", null]) expect(isPictureConsentAnswer(not)).toBe(false);
  });

  it("tells the model about the picture in every case, and only a sent one says it is attached", () => {
    for (const reason of ANNOTATION_CROP_DELIVERY_REASONS) {
      const note = annotationCropDeliveryNote(reason);
      expect(note.length).toBeGreaterThan(20);
      if (reason === "picture_sent") expect(note).toContain("attached to this message");
      else expect(note).toMatch(/^Not included: the picture of that part\./);
    }
    // The note stands under the text of the screen, so it does not say "below".
    expect(annotationCropDeliveryNote("needs_consent")).not.toContain("below");
  });

  it("says that the whole screen goes beside the marked part, and what its order is, when the whole picture is part of the message (#954)", () => {
    const sent = annotationCropDeliveryNote("picture_sent", true);
    expect(sent).toContain("The pictures of the marked part and of the whole screen are attached to this message");
    expect(sent).toContain("the marked part is first and the whole screen second, with the lines that the user drew on it");
    for (const reason of ANNOTATION_CROP_DELIVERY_REASONS) {
      const note = annotationCropDeliveryNote(reason, true);
      if (reason === "picture_sent") expect(note).toContain("whole screen");
      // Nothing goes when it is held back: the note names both pictures that are not included.
      else expect(note).toMatch(/^Not included: the pictures of the marked part and of the whole screen\./);
    }
    // Without a whole picture the words stay as they were.
    expect(annotationCropDeliveryNote("choice_text_only")).toMatch(/^Not included: the picture of that part\./);
    expect(annotationCropDeliveryNote("picture_sent")).toContain("The picture of the marked part is attached to this message:");
  });
});

describe("annotationCropPair", () => {
  const jpg = { name: "2026-12-30 14.00 Browser.jpg", kind: "image", mimeType: "image/jpeg" };
  const txt = { name: "2026-12-30 14.00 Browser.txt", kind: "file", mimeType: "text/plain" };

  it("finds the text and the JPEG of one mark by their names", () => {
    expect(annotationCropPair([txt, jpg])).toEqual({ text: txt, picture: jpg });
    expect(annotationCropPair([jpg, txt])).toEqual({ text: txt, picture: jpg });
  });

  it("finds no pair for a picture without its text, a text without its JPEG, or another kind of picture", () => {
    expect(annotationCropPair([jpg])).toBeUndefined();
    expect(annotationCropPair([txt])).toBeUndefined();
    expect(annotationCropPair([txt, { ...jpg, mimeType: "image/png" }])).toBeUndefined();
    expect(annotationCropPair([txt, { ...jpg, kind: "file" }])).toBeUndefined();
    expect(annotationCropPair([{ ...txt, name: "other.txt" }, jpg])).toBeUndefined();
    expect(annotationCropPair([])).toBeUndefined();
  });

  it("names the line that marks a text as the text of a mark", () => {
    expect(ANNOTATION_CROP_MARKER).toBe("Marked by the user: a part of this screen,");
  });

  it("finds the whole screen of a mark beside the crop by its own name, and never takes the crop for it (#954)", () => {
    const whole = { name: annotationWholeName(jpg.name), kind: "image", mimeType: "image/jpeg" };
    expect(whole.name).toBe("2026-12-30 14.00 Browser (whole screen).jpg");
    expect(annotationCropPair([txt, whole, jpg])).toEqual({ text: txt, picture: jpg });
    expect(annotationWholePicture([txt, jpg, whole], jpg)).toBe(whole);
    expect(annotationWholePicture([txt, jpg], jpg)).toBeUndefined();
    expect(annotationWholePicture([txt, jpg, { ...whole, mimeType: "image/png" }], jpg)).toBeUndefined();
    expect(annotationWholePicture([txt, jpg, { ...whole, kind: "file" }], jpg)).toBeUndefined();
    expect(annotationWholePicture([txt, jpg, { ...whole, name: "other (whole screen).jpg" }], jpg)).toBeUndefined();
    expect(annotationWholePicture(undefined as unknown as typeof jpg[], jpg)).toBeUndefined();
  });
});
