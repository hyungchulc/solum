import { describe, expect, it } from "vitest";
import {
  buildAnnotationContext, makeAnnotation, type AnnotationContext, type AnnotationRect,
} from "./annotation.js";
import {
  ANNOTATION_IMAGE_SEND_REASONS, decideAnnotationImageSend, type AnnotationImageSendDecision, type AnnotationImageSendInput,
} from "./annotationPolicy.js";

const at = Date.UTC(2026, 11, 30, 1, 2, 3);
// Dyadic geometry, so the area is exact: 0.5 * 0.125 = 0.0625.
const region = { x: 0.25, y: 0.25, width: 0.5, height: 0.125 };
const screen = { kind: "screen", at, app: "Safari", title: "PRIVATE window title" } as const;
const SECRET_QUESTION = "What does SECRET QUESTION mean?";
const SECRET_OCR = "SECRET OCR TEXT: account 1234";

/** A real context with no OCR text: `needsImage` is true, so a vision model needs the picture of the region. */
const pictureContext = (): AnnotationContext => buildAnnotationContext(makeAnnotation({
  anchor: screen, region, question: SECRET_QUESTION,
}));

/** A real context where on-device OCR text is enough: `needsImage` is false. */
const textContext = (): AnnotationContext => buildAnnotationContext(makeAnnotation({
  anchor: screen, region, question: SECRET_QUESTION, text: SECRET_OCR,
}));

/** A call where every gate is open for a cloud model; each test closes the one it is about. */
const open = (context: AnnotationContext, overrides: Partial<AnnotationImageSendInput> = {}): AnnotationImageSendInput => ({
  context,
  destination: "cloud",
  modelSupportsVision: true,
  homeLocalOnly: false,
  privateMode: false,
  privateLocalOnly: false,
  offline: false,
  userConfirmedCrop: true,
  ...overrides,
});

describe("decideAnnotationImageSend", () => {
  describe("allows the crop only when every gate passes", () => {
    it("sends to a cloud vision model after the user confirmed the crop, with the safe summary", () => {
      const context = pictureContext();
      expect(context.needsImage).toBe(true);
      const decision = decideAnnotationImageSend(open(context));
      expect(decision).toEqual({ allowed: true, reason: "send_crop", summary: { textLength: context.characters, includesImage: true, regionAreaRatio: 0.0625 } });
    });

    it("sends to a model on this computer even with homeLocalOnly, private local-only and offline set", () => {
      const context = pictureContext();
      const decision = decideAnnotationImageSend(open(context, {
        destination: "local", homeLocalOnly: true, privateMode: true, privateLocalOnly: true, offline: true,
      }));
      expect(decision.allowed).toBe(true);
      expect(decision.reason).toBe("send_crop");
      expect(decision.summary).toEqual({ textLength: context.characters, includesImage: true, regionAreaRatio: 0.0625 });
    });
  });

  describe("does not send a picture when on-device OCR text is enough", () => {
    it("refuses with ocr_sufficient and no summary, for a cloud and for a local model", () => {
      const context = textContext();
      expect(context.needsImage).toBe(false);
      for (const destination of ["cloud", "local"] as const) {
        const decision = decideAnnotationImageSend(open(context, { destination }));
        expect(decision).toEqual({ allowed: false, reason: "ocr_sufficient" });
        expect(decision.summary).toBeUndefined();
      }
    });

    it("refuses even when every other gate is open and the user confirmed", () => {
      const decision = decideAnnotationImageSend(open(textContext(), { destination: "local", userConfirmedCrop: true }));
      expect(decision).toEqual({ allowed: false, reason: "ocr_sufficient" });
    });

    it("treats a context whose needsImage is missing or not a boolean as no picture needed", () => {
      const context = pictureContext();
      for (const needsImage of [undefined, null, "true", 1, 0]) {
        const malformed = { ...context, needsImage } as unknown as AnnotationContext;
        expect(decideAnnotationImageSend(open(malformed))).toEqual({ allowed: false, reason: "ocr_sufficient" });
      }
    });
  });

  describe("keeps a remote send on this computer under a local-only policy", () => {
    it("refuses a cloud send when homeLocalOnly is set", () => {
      expect(decideAnnotationImageSend(open(pictureContext(), { homeLocalOnly: true }))).toEqual({ allowed: false, reason: "local_only_policy" });
    });

    it("refuses a cloud send when private mode is on with privateLocalOnly", () => {
      expect(decideAnnotationImageSend(open(pictureContext(), { privateMode: true, privateLocalOnly: true })))
        .toEqual({ allowed: false, reason: "local_only_policy" });
    });

    it("does not treat privateLocalOnly without private mode, or private mode without privateLocalOnly, as local-only", () => {
      // privateLocalOnly applies only with private mode; private mode alone redacts text but is not local-only.
      expect(decideAnnotationImageSend(open(pictureContext(), { privateMode: false, privateLocalOnly: true })).reason).toBe("send_crop");
      expect(decideAnnotationImageSend(open(pictureContext(), { privateMode: true, privateLocalOnly: false })).reason).toBe("send_crop");
    });

    it("does not hold back a model on this computer under either local-only setting", () => {
      for (const flags of [{ homeLocalOnly: true }, { privateMode: true, privateLocalOnly: true }]) {
        expect(decideAnnotationImageSend(open(pictureContext(), { destination: "local", ...flags })).reason).toBe("send_crop");
      }
    });
  });

  describe("refuses a remote send while offline", () => {
    it("refuses a cloud send with offline and no summary", () => {
      const decision = decideAnnotationImageSend(open(pictureContext(), { offline: true }));
      expect(decision).toEqual({ allowed: false, reason: "offline" });
      expect(decision.summary).toBeUndefined();
    });

    it("allows a model on this computer while offline", () => {
      expect(decideAnnotationImageSend(open(pictureContext(), { destination: "local", offline: true })).reason).toBe("send_crop");
    });
  });

  describe("needs a model that positively supports vision", () => {
    it("refuses when the model does not support vision, for a cloud and for a local model", () => {
      for (const destination of ["cloud", "local"] as const) {
        expect(decideAnnotationImageSend(open(pictureContext(), { destination, modelSupportsVision: false })))
          .toEqual({ allowed: false, reason: "vision_unsupported" });
      }
    });

    it("refuses anything that is not literally true", () => {
      for (const modelSupportsVision of [undefined, null, "yes", 1]) {
        const call = open(pictureContext());
        (call as unknown as Record<string, unknown>).modelSupportsVision = modelSupportsVision;
        expect(decideAnnotationImageSend(call)).toEqual({ allowed: false, reason: "vision_unsupported" });
      }
    });
  });

  describe("needs the user's explicit confirmation to send the crop", () => {
    it("refuses without confirmation, for a cloud and for a local model", () => {
      for (const destination of ["cloud", "local"] as const) {
        expect(decideAnnotationImageSend(open(pictureContext(), { destination, userConfirmedCrop: false })))
          .toEqual({ allowed: false, reason: "confirmation_required" });
      }
    });

    it("refuses anything that is not literally true", () => {
      for (const userConfirmedCrop of [undefined, null, "true", 1]) {
        const call = open(pictureContext());
        (call as unknown as Record<string, unknown>).userConfirmedCrop = userConfirmedCrop;
        expect(decideAnnotationImageSend(call)).toEqual({ allowed: false, reason: "confirmation_required" });
      }
    });
  });

  describe("reports the first refusal in a fixed order", () => {
    it("prefers ocr_sufficient over every other gate", () => {
      const decision = decideAnnotationImageSend(open(textContext(), {
        homeLocalOnly: true, offline: true, modelSupportsVision: false, userConfirmedCrop: false,
      }));
      expect(decision.reason).toBe("ocr_sufficient");
    });

    it("prefers local_only_policy over offline, vision and confirmation for a remote send", () => {
      const decision = decideAnnotationImageSend(open(pictureContext(), {
        homeLocalOnly: true, offline: true, modelSupportsVision: false, userConfirmedCrop: false,
      }));
      expect(decision.reason).toBe("local_only_policy");
    });

    it("prefers offline over vision and confirmation for a remote send", () => {
      const decision = decideAnnotationImageSend(open(pictureContext(), { offline: true, modelSupportsVision: false, userConfirmedCrop: false }));
      expect(decision.reason).toBe("offline");
    });

    it("prefers vision_unsupported over confirmation_required", () => {
      expect(decideAnnotationImageSend(open(pictureContext(), { modelSupportsVision: false, userConfirmedCrop: false })).reason)
        .toBe("vision_unsupported");
    });

    it("does not apply the remote gates to a local model, so the later gates decide", () => {
      expect(decideAnnotationImageSend(open(pictureContext(), { destination: "local", homeLocalOnly: true, offline: true, modelSupportsVision: false })).reason)
        .toBe("vision_unsupported");
    });
  });

  describe("treats any destination it does not positively know as remote", () => {
    it("holds an unknown destination to the local-only and offline gates", () => {
      for (const destination of ["remote", "Cloud", "LOCAL", "", undefined]) {
        const call = open(pictureContext(), { homeLocalOnly: true });
        (call as unknown as Record<string, unknown>).destination = destination;
        expect(decideAnnotationImageSend(call)).toEqual({ allowed: false, reason: "local_only_policy" });
        const offline = open(pictureContext(), { offline: true });
        (offline as unknown as Record<string, unknown>).destination = destination;
        expect(decideAnnotationImageSend(offline)).toEqual({ allowed: false, reason: "offline" });
      }
    });

    it("allows an unknown destination only when the remote gates, vision and confirmation all pass", () => {
      const call = open(pictureContext());
      (call as unknown as Record<string, unknown>).destination = "remote";
      expect(decideAnnotationImageSend(call).reason).toBe("send_crop");
    });
  });

  describe("returns only a safe summary for the sent log", () => {
    it("has only textLength, includesImage and regionAreaRatio, and no prompt, OCR, question, title or id text", () => {
      const context = pictureContext();
      const decision = decideAnnotationImageSend(open(context));
      expect(decision.allowed).toBe(true);
      const summary = decision.summary!;
      expect(Object.keys(summary).sort()).toEqual(["includesImage", "regionAreaRatio", "textLength"]);
      expect(summary.textLength).toBe(context.prompt.length);
      expect(summary.textLength).toBe(context.characters);
      expect(summary.includesImage).toBe(true);
      expect(summary.regionAreaRatio).toBe(0.0625);
      const written = JSON.stringify(decision);
      expect(written).not.toContain("SECRET");
      expect(written).not.toContain("Safari");
      expect(written).not.toContain("PRIVATE window title");
      expect(written).not.toContain("Selection, as JSON");
    });

    it("hands back a new summary object that does not share state with the context", () => {
      const context = pictureContext();
      const first = decideAnnotationImageSend(open(context));
      first.summary!.regionAreaRatio = 1;
      const second = decideAnnotationImageSend(open(context));
      expect(second.summary!.regionAreaRatio).toBe(0.0625);
      expect(second.summary).not.toBe(first.summary);
      expect(context.region).toEqual(region);
    });

    it("counts the prompt's UTF-16 length when characters is missing, and 0 when neither can be read", () => {
      const context = pictureContext();
      const withoutCharacters = { ...context, characters: undefined } as unknown as AnnotationContext;
      expect(decideAnnotationImageSend(open(withoutCharacters)).summary!.textLength).toBe(context.prompt.length);
      const bare = { needsImage: true } as unknown as AnnotationContext;
      expect(decideAnnotationImageSend(open(bare)).summary!.textLength).toBe(0);
      const negative = { ...context, characters: -5 } as unknown as AnnotationContext;
      expect(decideAnnotationImageSend(open(negative)).summary!.textLength).toBe(context.prompt.length);
      const fractional = { ...context, characters: 12.9 } as unknown as AnnotationContext;
      expect(decideAnnotationImageSend(open(fractional)).summary!.textLength).toBe(12);
    });

    it("reports the region's area rounded to 4 decimals, clipped to the frame, or 0 with no usable region", () => {
      const context = pictureContext();
      const ratioFor = (value: unknown) => decideAnnotationImageSend(open({ ...context, region: value } as unknown as AnnotationContext)).summary!.regionAreaRatio;
      expect(ratioFor({ x: 0, y: 0, width: 0.5, height: 0.5 })).toBe(0.25);
      expect(ratioFor({ x: 0.3333, y: 0, width: 0.3333, height: 0.3333 })).toBe(0.1111);
      expect(ratioFor({ x: 0, y: 0, width: 2, height: 3 })).toBe(1);
      expect(ratioFor({ x: 0, y: 0, width: -0.5, height: 0.5 })).toBe(0);
      expect(ratioFor({ x: 0, y: 0, width: Number.NaN, height: 0.5 })).toBe(0);
      expect(ratioFor(undefined)).toBe(0);
    });
  });

  describe("fails closed on malformed calls and leaves the input alone", () => {
    it("refuses a missing or malformed call with ocr_sufficient rather than throwing", () => {
      for (const call of [undefined, null, {}, { context: null }, { context: { needsImage: false } }]) {
        expect(decideAnnotationImageSend(call as unknown as AnnotationImageSendInput)).toEqual({ allowed: false, reason: "ocr_sufficient" });
      }
    });

    it("never changes its input and gives the same answer every time", () => {
      const context = pictureContext();
      const call = open(context);
      const before = JSON.stringify(call);
      Object.freeze(context); Object.freeze(context.region); Object.freeze(call);
      const decisions: AnnotationImageSendDecision[] = [decideAnnotationImageSend(call), decideAnnotationImageSend(call)];
      expect(decisions[1]).toEqual(decisions[0]);
      expect(JSON.stringify(call)).toBe(before);
    });

    it("uses only the closed list of reasons, and only send_crop is allowed", () => {
      expect(new Set(ANNOTATION_IMAGE_SEND_REASONS).size).toBe(6);
      expect(ANNOTATION_IMAGE_SEND_REASONS.every((reason) => typeof reason === "string")).toBe(true);
      const calls: AnnotationImageSendInput[] = [
        open(pictureContext()),
        open(textContext()),
        open(pictureContext(), { homeLocalOnly: true }),
        open(pictureContext(), { offline: true }),
        open(pictureContext(), { modelSupportsVision: false }),
        open(pictureContext(), { userConfirmedCrop: false }),
      ];
      for (const call of calls) {
        const decision = decideAnnotationImageSend(call);
        expect(ANNOTATION_IMAGE_SEND_REASONS).toContain(decision.reason);
        expect(decision.allowed).toBe(decision.reason === "send_crop");
        expect("summary" in decision).toBe(decision.allowed);
      }
      expect(new Set(calls.map((call) => decideAnnotationImageSend(call).reason)).size).toBe(6);
    });
  });

  it("accepts a region rectangle from the annotation as its area", () => {
    const explicit: AnnotationRect = { x: 0, y: 0, width: 0.5, height: 0.5 };
    const context = buildAnnotationContext(makeAnnotation({ anchor: screen, region: explicit }));
    expect(decideAnnotationImageSend(open(context)).summary!.regionAreaRatio).toBe(0.25);
  });
});
