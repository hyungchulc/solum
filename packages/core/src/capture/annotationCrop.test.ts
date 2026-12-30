import { describe, expect, it } from "vitest";
import {
  annotationRegion, buildAnnotationContext, makeAnnotation, type AnnotationRect,
} from "./annotation.js";
import {
  computeAnnotationCropRect, fitCropWithinMaxEdge, type AnnotationCropOptions, type AnnotationCropRect,
  type AnnotationCropSize, type AnnotationImageSize,
} from "./annotationCrop.js";
import { decideAnnotationImageSend } from "./annotationPolicy.js";

const rect = (x: number, y: number, width: number, height: number): AnnotationRect => ({ x, y, width, height });
const size = (width: number, height: number): AnnotationImageSize => ({ width, height });

describe("computeAnnotationCropRect", () => {
  describe("turns a normalized region into whole pixels of the original picture", () => {
    it("maps an exact region to exact pixels", () => {
      expect(computeAnnotationCropRect(rect(0.25, 0.5, 0.5, 0.25), size(1920, 1080)))
        .toEqual({ x: 480, y: 540, width: 960, height: 270 });
    });

    it("measures each axis against its own image dimension", () => {
      expect(computeAnnotationCropRect(rect(0.1, 0.2, 0.3, 0.4), size(1600, 900)))
        .toEqual({ x: 160, y: 180, width: 480, height: 360 });
    });

    it("returns the whole picture for the whole-frame region", () => {
      expect(computeAnnotationCropRect(rect(0, 0, 1, 1), size(800, 600))).toEqual({ x: 0, y: 0, width: 800, height: 600 });
    });

    it("rounds outward to whole pixels so no part of the selection is cut off", () => {
      // 10.1..40.4 and 20.4..60.8 -> 10..41 and 20..61.
      expect(computeAnnotationCropRect(rect(0.101, 0.204, 0.303, 0.404), size(100, 100)))
        .toEqual({ x: 10, y: 20, width: 31, height: 41 });
    });

    it("does not grow by a pixel when floating point lands a hair over a whole pixel", () => {
      // (0.1 + 0.2) * 1000 is 300.00000000000006; the crop still ends at 300, not 301.
      expect(computeAnnotationCropRect(rect(0.1, 0.2, 0.2, 0.6), size(1000, 1000)))
        .toEqual({ x: 100, y: 200, width: 200, height: 600 });
    });

    it("clips a corner a hair past the frame to the frame", () => {
      // Within EDGE_SLACK (1e-6): 0.75 + 0.2500005 is just over 1 and is clipped to 0.25 width.
      expect(computeAnnotationCropRect(rect(0.75, 0.75, 0.2500005, 0.2500005), size(1000, 1000)))
        .toEqual({ x: 750, y: 750, width: 250, height: 250 });
    });
  });

  describe("guarantees at least one pixel for a point or a straight line", () => {
    it("gives a 1x1 crop for a point in the middle", () => {
      expect(computeAnnotationCropRect(rect(0.5, 0.5, 0, 0), size(100, 100))).toEqual({ x: 50, y: 50, width: 1, height: 1 });
    });

    it("keeps a point at the top-left corner inside the picture", () => {
      expect(computeAnnotationCropRect(rect(0, 0, 0, 0), size(100, 100))).toEqual({ x: 0, y: 0, width: 1, height: 1 });
    });

    it("keeps a point at the bottom-right corner inside the picture", () => {
      expect(computeAnnotationCropRect(rect(1, 1, 0, 0), size(100, 100))).toEqual({ x: 99, y: 99, width: 1, height: 1 });
    });

    it("gives a 1-pixel-tall crop for a horizontal line", () => {
      expect(computeAnnotationCropRect(rect(0.25, 0.5, 0.5, 0), size(200, 100)))
        .toEqual({ x: 50, y: 50, width: 100, height: 1 });
    });

    it("gives a 1-pixel-wide crop for a vertical line", () => {
      expect(computeAnnotationCropRect(rect(0.5, 0.25, 0, 0.5), size(200, 100)))
        .toEqual({ x: 100, y: 25, width: 1, height: 50 });
    });

    it("still gives one pixel for a region smaller than one pixel", () => {
      expect(computeAnnotationCropRect(rect(0.501, 0.501, 0.001, 0.001), size(100, 100)))
        .toEqual({ x: 50, y: 50, width: 1, height: 1 });
      expect(computeAnnotationCropRect(rect(0.999, 0.999, 0.001, 0.001), size(100, 100)))
        .toEqual({ x: 99, y: 99, width: 1, height: 1 });
    });

    it("works on a one-pixel picture", () => {
      expect(computeAnnotationCropRect(rect(0.5, 0.5, 0.5, 0.5), size(1, 1))).toEqual({ x: 0, y: 0, width: 1, height: 1 });
    });
  });

  describe("applies optional padding as a fraction of the region on every side", () => {
    it("expands left and right by padding x region width, top and bottom by padding x region height", () => {
      expect(computeAnnotationCropRect(rect(0.25, 0.25, 0.5, 0.5), size(1000, 1000), { padding: 0.1 }))
        .toEqual({ x: 200, y: 200, width: 600, height: 600 });
      expect(computeAnnotationCropRect(rect(0.25, 0.25, 0.5, 0.25), size(1000, 800), { padding: 0.1 }))
        .toEqual({ x: 200, y: 180, width: 600, height: 240 });
    });

    it("clamps the padded rectangle to the picture on the left and top", () => {
      expect(computeAnnotationCropRect(rect(0, 0, 0.5, 0.5), size(100, 100), { padding: 0.5 }))
        .toEqual({ x: 0, y: 0, width: 75, height: 75 });
    });

    it("clamps the padded rectangle to the picture on the right and bottom", () => {
      expect(computeAnnotationCropRect(rect(0.5, 0.5, 0.5, 0.5), size(100, 100), { padding: 0.5 }))
        .toEqual({ x: 25, y: 25, width: 75, height: 75 });
    });

    it("rounds the padded rectangle outward to whole pixels", () => {
      // Right and bottom are 50 + 2.5 = 52.5, rounded up to 53.
      expect(computeAnnotationCropRect(rect(0, 0, 0.5, 0.5), size(100, 100), { padding: 0.05 }))
        .toEqual({ x: 0, y: 0, width: 53, height: 53 });
    });

    it("covers the whole picture when padding reaches every edge", () => {
      expect(computeAnnotationCropRect(rect(0.25, 0.25, 0.5, 0.5), size(1000, 1000), { padding: 1 }))
        .toEqual({ x: 0, y: 0, width: 1000, height: 1000 });
    });

    it("leaves a point or line one pixel when padding has no extent to grow", () => {
      expect(computeAnnotationCropRect(rect(0.5, 0.5, 0, 0), size(100, 100), { padding: 0.5 }))
        .toEqual({ x: 50, y: 50, width: 1, height: 1 });
      expect(computeAnnotationCropRect(rect(0.25, 0.5, 0.5, 0), size(200, 100), { padding: 0.5 }))
        .toEqual({ x: 0, y: 50, width: 200, height: 1 });
    });

    it("treats missing options, empty options and padding 0 the same", () => {
      const region = rect(0.25, 0.25, 0.5, 0.5);
      const expected = { x: 250, y: 250, width: 500, height: 500 };
      expect(computeAnnotationCropRect(region, size(1000, 1000))).toEqual(expected);
      expect(computeAnnotationCropRect(region, size(1000, 1000), {})).toEqual(expected);
      expect(computeAnnotationCropRect(region, size(1000, 1000), { padding: 0 })).toEqual(expected);
    });
  });

  describe("keeps the crop inside the picture and at least one pixel for every valid region", () => {
    const images = [size(1, 1), size(100, 100), size(1920, 1080), size(37, 53)];
    const regions = [
      rect(0, 0, 0, 0), rect(1, 1, 0, 0), rect(0, 0, 1, 1), rect(0.5, 0.5, 0.001, 0.001),
      rect(0.999, 0.999, 0.001, 0.001), rect(0.33, 0.66, 0.17, 0.34), rect(0.1, 0.2, 0.3, 0.4),
    ];
    it("holds for every image, region and padding combination", () => {
      for (const image of images) {
        for (const region of regions) {
          for (const padding of [0, 0.1, 0.5, 1]) {
            const crop = computeAnnotationCropRect(region, image, { padding });
            for (const value of [crop.x, crop.y, crop.width, crop.height]) expect(Number.isSafeInteger(value)).toBe(true);
            expect(crop.x).toBeGreaterThanOrEqual(0);
            expect(crop.y).toBeGreaterThanOrEqual(0);
            expect(crop.width).toBeGreaterThanOrEqual(1);
            expect(crop.height).toBeGreaterThanOrEqual(1);
            expect(crop.x + crop.width).toBeLessThanOrEqual(image.width);
            expect(crop.y + crop.height).toBeLessThanOrEqual(image.height);
          }
        }
      }
    });
  });

  describe("works with the annotation's own region", () => {
    it("crops the region derived from a mark", () => {
      const annotation = makeAnnotation({
        anchor: { kind: "screen", at: Date.UTC(2026, 11, 30, 1, 2, 3) },
        marks: [{ kind: "circle", rect: rect(0.2, 0.2, 0.3, 0.4) }],
      });
      const region = annotationRegion(annotation)!;
      expect(computeAnnotationCropRect(region, size(1000, 500))).toEqual({ x: 200, y: 100, width: 300, height: 200 });
    });

    it("covers the union of the explicit region and every mark", () => {
      const annotation = makeAnnotation({
        anchor: { kind: "screen", at: Date.UTC(2026, 11, 30, 1, 2, 3) },
        region: rect(0.5, 0.5, 0.25, 0.25),
        marks: [{ kind: "box", rect: rect(0.1, 0.2, 0.2, 0.2) }],
      });
      const region = annotationRegion(annotation)!;
      // Union is 0.1..0.75 x 0.2..0.75 -> 100..750 x 200..750 on 1000x1000.
      expect(computeAnnotationCropRect(region, size(1000, 1000))).toEqual({ x: 100, y: 200, width: 650, height: 550 });
    });
  });

  describe("rejects invalid sizes, regions and options", () => {
    const region = rect(0.25, 0.25, 0.5, 0.5);
    const image = size(1000, 1000);

    it("rejects an image size that is 0, negative, fractional, NaN, infinite, missing or not a number", () => {
      const invalid: unknown[] = [
        { width: 0, height: 100 }, { width: 100, height: 0 }, { width: -1, height: 100 }, { width: 100, height: -1 },
        { width: Number.NaN, height: 100 }, { width: 100, height: Number.NaN },
        { width: Number.POSITIVE_INFINITY, height: 100 }, { width: 100, height: Number.NEGATIVE_INFINITY },
        { width: 100.5, height: 100 }, { width: 100, height: 100.5 },
        { width: "100", height: 100 }, { width: 100 }, { height: 100 },
        { width: Number.MAX_SAFE_INTEGER + 1, height: 100 },
        null, undefined, [], 100, "100x100",
      ];
      for (const value of invalid) {
        expect(() => computeAnnotationCropRect(region, value as AnnotationImageSize), JSON.stringify(value) ?? String(value))
          .toThrow(TypeError);
      }
    });

    it("rejects a region outside 0 to 1, negative, NaN, infinite or missing values", () => {
      const invalid: unknown[] = [
        rect(-0.1, 0, 0.5, 0.5), rect(0, -0.1, 0.5, 0.5), rect(1.1, 0, 0, 0), rect(0, 1.1, 0, 0),
        rect(0, 0, -0.1, 0.5), rect(0, 0, 0.5, -0.1), rect(0.6, 0, 0.5, 0.5), rect(0, 0.6, 0.5, 0.5),
        rect(Number.NaN, 0, 0.5, 0.5), rect(0, Number.NaN, 0.5, 0.5), rect(0, 0, Number.NaN, 0.5), rect(0, 0, 0.5, Number.NaN),
        rect(Number.POSITIVE_INFINITY, 0, 0.5, 0.5), rect(0, 0, Number.NEGATIVE_INFINITY, 0.5),
        { x: 0.25, y: 0.25, width: 0.5 }, { x: 0.25, y: 0.25, height: 0.5 },
        { x: "0.25", y: 0.25, width: 0.5, height: 0.5 }, { x: 0.25, y: 0.25, width: "0.5", height: 0.5 },
        null, undefined, [], 1, "region",
      ];
      for (const value of invalid) {
        expect(() => computeAnnotationCropRect(value as AnnotationRect, image), JSON.stringify(value) ?? String(value))
          .toThrow(TypeError);
      }
    });

    it("rejects a padding outside 0 to 1 that is NaN, infinite, not a number or given as non-object options", () => {
      const invalid: unknown[] = [
        { padding: -0.01 }, { padding: 1.01 }, { padding: Number.NaN }, { padding: Number.POSITIVE_INFINITY },
        { padding: "0.1" }, { padding: null }, null, [], "0.1", 0.1,
      ];
      for (const value of invalid) {
        expect(() => computeAnnotationCropRect(region, image, value as AnnotationCropOptions), JSON.stringify(value) ?? String(value))
          .toThrow(TypeError);
      }
    });
  });

  it("never changes its inputs and returns a fresh object with the same answer every time", () => {
    const region = Object.freeze(rect(0.25, 0.25, 0.5, 0.5));
    const image = Object.freeze(size(1000, 1000));
    const options = Object.freeze({ padding: 0.1 });
    const before = JSON.stringify([region, image, options]);
    const first = computeAnnotationCropRect(region, image, options);
    const second = computeAnnotationCropRect(region, image, options);
    expect(second).toEqual(first);
    expect(second).not.toBe(first);
    expect(first).not.toBe(region);
    expect(JSON.stringify([region, image, options])).toBe(before);
    first.width = 1;
    expect(computeAnnotationCropRect(region, image, options).width).toBe(600);
  });
});

describe("fitCropWithinMaxEdge", () => {
  describe("scales a crop down to the maximum edge, keeping its aspect ratio", () => {
    it("scales a landscape crop so its width is exactly maxEdge", () => {
      expect(fitCropWithinMaxEdge(size(4000, 3000), 1000)).toEqual({ width: 1000, height: 750 });
    });

    it("scales a portrait crop so its height is exactly maxEdge", () => {
      expect(fitCropWithinMaxEdge(size(3000, 4000), 1000)).toEqual({ width: 750, height: 1000 });
    });

    it("scales a square crop to maxEdge on both sides", () => {
      expect(fitCropWithinMaxEdge(size(2048, 2048), 512)).toEqual({ width: 512, height: 512 });
    });

    it("rounds the shorter edge to the nearest whole pixel", () => {
      expect(fitCropWithinMaxEdge(size(1920, 1080), 512)).toEqual({ width: 512, height: 288 });
      // 1080 * 1000 / 1920 = 562.5 -> 563; 2000 * 1024 / 3001 = 682.44 -> 682.
      expect(fitCropWithinMaxEdge(size(1920, 1080), 1000)).toEqual({ width: 1000, height: 563 });
      expect(fitCropWithinMaxEdge(size(3001, 2000), 1024)).toEqual({ width: 1024, height: 682 });
    });

    it("keeps a very thin shorter edge at one pixel rather than zero", () => {
      expect(fitCropWithinMaxEdge(size(10000, 1), 100)).toEqual({ width: 100, height: 1 });
      expect(fitCropWithinMaxEdge(size(10000, 2), 100)).toEqual({ width: 100, height: 1 });
      expect(fitCropWithinMaxEdge(size(1, 10000), 100)).toEqual({ width: 1, height: 100 });
    });

    it("gives 1x1 when the longest edge may only be one pixel", () => {
      expect(fitCropWithinMaxEdge(size(1, 1), 1)).toEqual({ width: 1, height: 1 });
      expect(fitCropWithinMaxEdge(size(4000, 3000), 1)).toEqual({ width: 1, height: 1 });
    });
  });

  describe("never enlarges a crop that already fits", () => {
    it("returns the same size when the longer edge is below maxEdge", () => {
      expect(fitCropWithinMaxEdge(size(800, 600), 1024)).toEqual({ width: 800, height: 600 });
    });

    it("returns the same size when the longer edge is exactly maxEdge", () => {
      expect(fitCropWithinMaxEdge(size(1024, 1024), 1024)).toEqual({ width: 1024, height: 1024 });
      expect(fitCropWithinMaxEdge(size(1024, 600), 1024)).toEqual({ width: 1024, height: 600 });
    });
  });

  it("accepts the full crop rectangle that computeAnnotationCropRect returns", () => {
    const crop: AnnotationCropRect = computeAnnotationCropRect(rect(0, 0, 0.25, 0.25), size(16000, 12000));
    expect(crop).toEqual({ x: 0, y: 0, width: 4000, height: 3000 });
    expect(fitCropWithinMaxEdge(crop, 1000)).toEqual({ width: 1000, height: 750 });
  });

  describe("keeps the answer within maxEdge and at least one pixel for every valid crop", () => {
    const crops = [size(1, 1), size(800, 600), size(1024, 1024), size(4000, 3000), size(3000, 4000), size(10000, 1), size(1, 10000), size(1920, 1080)];
    const edges = [1, 2, 100, 512, 1024, 4096];
    it("holds for every crop and maxEdge", () => {
      for (const crop of crops) {
        for (const maxEdge of edges) {
          const fitted = fitCropWithinMaxEdge(crop, maxEdge);
          expect(Number.isSafeInteger(fitted.width)).toBe(true);
          expect(Number.isSafeInteger(fitted.height)).toBe(true);
          expect(fitted.width).toBeGreaterThanOrEqual(1);
          expect(fitted.height).toBeGreaterThanOrEqual(1);
          expect(fitted.width).toBeLessThanOrEqual(maxEdge);
          expect(fitted.height).toBeLessThanOrEqual(maxEdge);
          const longest = Math.max(crop.width, crop.height);
          if (longest <= maxEdge) expect(fitted).toEqual({ width: crop.width, height: crop.height });
          else expect(Math.max(fitted.width, fitted.height)).toBe(maxEdge);
        }
      }
    });
  });

  describe("rejects an invalid crop or maximum edge", () => {
    it("rejects a crop width or height that is 0, negative, fractional, NaN, infinite, missing or not a number", () => {
      const invalid: unknown[] = [
        { width: 0, height: 100 }, { width: 100, height: 0 }, { width: -1, height: 100 }, { width: 100, height: -1 },
        { width: Number.NaN, height: 100 }, { width: 100, height: Number.NaN },
        { width: Number.POSITIVE_INFINITY, height: 100 }, { width: 100, height: Number.NEGATIVE_INFINITY },
        { width: 100.5, height: 100 }, { width: 100, height: 100.5 },
        { width: "100", height: 100 }, { width: 100 }, { height: 100 },
        { width: Number.MAX_SAFE_INTEGER + 1, height: 100 },
        null, undefined, [], 100, "100x100",
      ];
      for (const value of invalid) {
        expect(() => fitCropWithinMaxEdge(value as AnnotationCropSize, 1024), JSON.stringify(value) ?? String(value))
          .toThrow(TypeError);
      }
    });

    it("rejects a maxEdge that is 0, negative, fractional, NaN, infinite, missing or not a number", () => {
      const invalid: unknown[] = [
        0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, "1024", null, undefined,
        Number.MAX_SAFE_INTEGER + 1,
      ];
      for (const value of invalid) {
        expect(() => fitCropWithinMaxEdge(size(4000, 3000), value as number), String(value)).toThrow(TypeError);
      }
    });
  });

  it("never changes its input and returns a fresh object each time", () => {
    const crop = Object.freeze(size(4000, 3000));
    const before = JSON.stringify(crop);
    const first = fitCropWithinMaxEdge(crop, 1000);
    const second = fitCropWithinMaxEdge(crop, 1000);
    expect(second).toEqual(first);
    expect(second).not.toBe(first);
    expect(first).not.toBe(crop);
    expect(JSON.stringify(crop)).toBe(before);
    first.width = 1;
    expect(fitCropWithinMaxEdge(crop, 1000).width).toBe(1000);
    // A crop that fits is also a new object, not the input handed back.
    const small = Object.freeze(size(800, 600));
    const kept = fitCropWithinMaxEdge(small, 1024);
    expect(kept).toEqual({ width: 800, height: 600 });
    expect(kept).not.toBe(small);
  });
});

describe("annotation crop with the annotation context and send policy", () => {
  const at = Date.UTC(2026, 11, 30, 1, 2, 3);
  const region = rect(0.25, 0.25, 0.5, 0.25);
  const image = size(1000, 1000);

  it("crops the region of a context that needs an image and fits the crop for the model", () => {
    const annotation = makeAnnotation({ anchor: { kind: "screen", at }, region });
    const context = buildAnnotationContext(annotation);
    expect(context.needsImage).toBe(true);
    expect(context.region).toEqual(region);

    const crop = computeAnnotationCropRect(context.region!, image, { padding: 0.1 });
    expect(crop).toEqual({ x: 200, y: 225, width: 600, height: 300 });
    expect(fitCropWithinMaxEdge(crop, 400)).toEqual({ width: 400, height: 200 });

    const decision = decideAnnotationImageSend({
      context, destination: "cloud", modelSupportsVision: true, homeLocalOnly: false, privateMode: false,
      privateLocalOnly: false, offline: false, userConfirmedCrop: true,
    });
    expect(decision.allowed).toBe(true);
    expect(decision.reason).toBe("send_crop");
    expect(decision.summary?.regionAreaRatio).toBe(0.125);
  });

  it("still computes a crop when the selection is text-only and no image is sent", () => {
    const annotation = makeAnnotation({ anchor: { kind: "screen", at }, region, text: "already read on device" });
    const context = buildAnnotationContext(annotation);
    expect(context.needsImage).toBe(false);
    const crop = computeAnnotationCropRect(context.region!, image);
    expect(crop).toEqual({ x: 250, y: 250, width: 500, height: 250 });
    const decision = decideAnnotationImageSend({
      context, destination: "cloud", modelSupportsVision: true, homeLocalOnly: false, privateMode: false,
      privateLocalOnly: false, offline: false, userConfirmedCrop: true,
    });
    expect(decision).toEqual({ allowed: false, reason: "ocr_sufficient" });
  });
});
