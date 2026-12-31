import { describe, expect, it } from "vitest";
import {
  ANNOTATION_CROP_DELIVERY_REASONS, ANNOTATION_CROP_MARKER, annotationCropDeliveryNote, annotationCropPair,
  decideAnnotationCropDelivery, type AnnotationCropDeliveryInput,
} from "./annotationCropDelivery.js";

const open: AnnotationCropDeliveryInput = {
  modelSeesPictures: true, modelOnThisComputer: true, incognito: false, homeLocalOnly: false,
  privateMode: false, privateLocalOnly: false, offline: false, pictureReadable: true,
};

describe("decideAnnotationCropDelivery", () => {
  it("sends the picture only when every gate passes, and says where it goes", () => {
    expect(decideAnnotationCropDelivery(open)).toEqual({ sendPicture: true, reason: "picture_sent", destination: "local" });
    expect(decideAnnotationCropDelivery({ ...open, modelOnThisComputer: false })).toEqual({ sendPicture: true, reason: "picture_sent", destination: "cloud" });
  });

  it("refuses in incognito before anything else", () => {
    expect(decideAnnotationCropDelivery({ ...open, incognito: true, modelSeesPictures: false })).toEqual({ sendPicture: false, reason: "incognito", destination: "local" });
  });

  it("refuses a model that is not positively known to see pictures", () => {
    for (const extra of [{ modelSeesPictures: false }, { modelSeesPictures: "true" as unknown as boolean }]) {
      expect(decideAnnotationCropDelivery({ ...open, ...extra })).toMatchObject({ sendPicture: false, reason: "model_cannot_see_pictures" });
    }
  });

  it("keeps a remote picture back under the local-only settings, and offline, but not a local one", () => {
    for (const extra of [{ homeLocalOnly: true }, { privateMode: true, privateLocalOnly: true }]) {
      expect(decideAnnotationCropDelivery({ ...open, modelOnThisComputer: false, ...extra })).toMatchObject({ sendPicture: false, reason: "local_only_policy", destination: "cloud" });
      expect(decideAnnotationCropDelivery({ ...open, ...extra })).toMatchObject({ sendPicture: true, reason: "picture_sent", destination: "local" });
    }
    expect(decideAnnotationCropDelivery({ ...open, modelOnThisComputer: false, offline: true })).toMatchObject({ sendPicture: false, reason: "offline" });
    expect(decideAnnotationCropDelivery({ ...open, offline: true })).toMatchObject({ sendPicture: true, reason: "picture_sent" });
    // Private mode alone, without privateLocalOnly, does not hold a remote picture back.
    expect(decideAnnotationCropDelivery({ ...open, modelOnThisComputer: false, privateMode: true, privateLocalOnly: false })).toMatchObject({ sendPicture: true });
  });

  it("keeps the order of the gates: policy before offline, offline before the picture itself", () => {
    expect(decideAnnotationCropDelivery({ ...open, modelOnThisComputer: false, homeLocalOnly: true, offline: true, pictureReadable: false })).toMatchObject({ reason: "local_only_policy" });
    expect(decideAnnotationCropDelivery({ ...open, modelOnThisComputer: false, offline: true, pictureReadable: false })).toMatchObject({ reason: "offline" });
    expect(decideAnnotationCropDelivery({ ...open, pictureReadable: false })).toMatchObject({ sendPicture: false, reason: "picture_unusable" });
  });

  it("treats a missing or malformed input as closed, and never changes what it is given", () => {
    const input = { ...open };
    decideAnnotationCropDelivery(input);
    expect(input).toEqual(open);
    expect(decideAnnotationCropDelivery(undefined as unknown as AnnotationCropDeliveryInput)).toMatchObject({ sendPicture: false, reason: "model_cannot_see_pictures" });
    expect(decideAnnotationCropDelivery({ ...open, homeLocalOnly: "yes" as unknown as boolean })).toMatchObject({ sendPicture: true });
  });

  it("tells the model about the picture in every case, and only a sent one says it is attached", () => {
    for (const reason of ANNOTATION_CROP_DELIVERY_REASONS) {
      const note = annotationCropDeliveryNote(reason);
      expect(note.length).toBeGreaterThan(20);
      if (reason === "picture_sent") expect(note).toContain("attached to this message");
      else expect(note).toMatch(/^Not included: the picture of that part\./);
    }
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
});
