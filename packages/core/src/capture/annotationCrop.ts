/**
 * Where the picture of an annotated region is cut, and how big it may be sent (#520, Slice 4a).
 *
 * `annotation.ts` holds a selection in normalized frame coordinates from 0 to 1; a model that needs the picture of the
 * selection needs the pixels cut from the original image instead. This module is the pure arithmetic between the two:
 * `computeAnnotationCropRect` turns the normalized region into a whole-pixel crop rectangle inside the original image
 * (with an optional margin, clamped to the image, and at least one pixel in each direction), and
 * `fitCropWithinMaxEdge` gives the smaller whole-pixel size a crop is sent at when its longer edge is over the model's
 * maximum edge.
 *
 * Nothing here reads, cuts, stores, uploads or sends a picture, and nothing here decides whether a picture may leave
 * this computer at all: `decideAnnotationImageSend` in `annotationPolicy.ts` is that fail-closed decision. This module
 * only answers where the crop is and how large it may be. The desktop app imports this file too, so nothing here may
 * need Node at run time.
 */

import type { AnnotationRect } from "./annotation.js";

/** Width and height of the original picture, in whole pixels. */
export interface AnnotationImageSize {
  width: number;
  height: number;
}

/** A whole-pixel rectangle inside the original picture: the top-left corner and the size, in pixels. */
export interface AnnotationCropRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** Options for `computeAnnotationCropRect`. */
export interface AnnotationCropOptions {
  /**
   * Extra margin around the selected region on every side, as a fraction of the region's own width and height
   * (0 to 1, default 0). `0.1` adds 10% of the region's width on the left and on the right, and 10% of its height on
   * the top and on the bottom. The padded rectangle is still clamped to the picture.
   */
  padding?: number;
}

/** Width and height in whole pixels, such as the size of a crop after it is fitted to a model's maximum edge. */
export interface AnnotationCropSize {
  width: number;
  height: number;
}

/** Floating point may put a drag a hair past 1 or past a pixel; anything further is outside the frame. */
const EDGE_SLACK = 1e-6;
/** A multiplication such as (0.1 + 0.2) * 1000 can land a hair over a whole pixel; rounding ignores only that much. */
const ROUNDING_EPSILON = 1e-9;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

function readRatio(value: unknown, name: string): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0 || value > 1) {
    throw new TypeError(`${name} must be a number from 0 to 1.`);
  }
  return value;
}

function readPixels(value: unknown, name: string): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 1) {
    throw new TypeError(`${name} must be a positive whole number of pixels.`);
  }
  return value;
}

/**
 * Reads a normalized region: x and y from 0 to 1, width and height from 0 to 1. A width or height of 0 is allowed
 * because a single point or a straight line has no extent in one direction. A corner within `EDGE_SLACK` past the
 * frame is clipped to the frame; anything further is refused.
 */
function readRegion(value: unknown): AnnotationRect {
  if (!isRecord(value)) throw new TypeError("region must be a rectangle with x, y, width and height.");
  const x = readRatio(value.x, "region.x");
  const y = readRatio(value.y, "region.y");
  const width = readRatio(value.width, "region.width");
  const height = readRatio(value.height, "region.height");
  if (x + width > 1 + EDGE_SLACK) throw new TypeError("region must stay inside the frame (0 to 1).");
  if (y + height > 1 + EDGE_SLACK) throw new TypeError("region must stay inside the frame (0 to 1).");
  return { x, y, width: Math.min(width, 1 - x), height: Math.min(height, 1 - y) };
}

function readImageSize(value: unknown): AnnotationImageSize {
  if (!isRecord(value)) throw new TypeError("imageSize must be an object with width and height.");
  return { width: readPixels(value.width, "imageSize.width"), height: readPixels(value.height, "imageSize.height") };
}

function readPadding(value: unknown): number {
  if (value === undefined) return 0;
  if (!isRecord(value)) throw new TypeError("options must be an object.");
  if (value.padding === undefined) return 0;
  return readRatio(value.padding, "options.padding");
}

/**
 * Turns the normalized region of an annotation into the whole-pixel rectangle to cut from the original picture.
 *
 * The region is measured against the picture independently on each axis (`x` and `width` by the image width, `y` and
 * `height` by the image height). With `options.padding`, the rectangle grows by that fraction of the region's own
 * width on the left and on the right and of its own height on the top and on the bottom. The padded rectangle is then
 * clamped to the picture and rounded outward to whole pixels, so the crop is the smallest pixel rectangle that covers
 * everything selected and never reaches outside the image. A region with no extent in a direction (a point or a
 * straight line) still gives a crop of at least one pixel there, placed at the edge of the picture when the region
 * lies on one.
 *
 * Throws a `TypeError` for an image size that is not positive whole pixels (0, negative, fractional, `NaN`, infinite
 * or missing), for a region outside 0 to 1 or with a negative or non-finite value, and for a padding outside 0 to 1.
 * The inputs are never changed.
 */
export function computeAnnotationCropRect(
  region: AnnotationRect,
  imageSize: AnnotationImageSize,
  options?: AnnotationCropOptions,
): AnnotationCropRect {
  const { x, y, width: regionWidth, height: regionHeight } = readRegion(region);
  const { width: imageWidth, height: imageHeight } = readImageSize(imageSize);
  const padding = readPadding(options);

  const left = x * imageWidth;
  const top = y * imageHeight;
  const right = (x + regionWidth) * imageWidth;
  const bottom = (y + regionHeight) * imageHeight;
  const padX = (right - left) * padding;
  const padY = (bottom - top) * padding;

  const leftPx = Math.max(0, Math.min(imageWidth, left - padX));
  const topPx = Math.max(0, Math.min(imageHeight, top - padY));
  const rightPx = Math.max(0, Math.min(imageWidth, right + padX));
  const bottomPx = Math.max(0, Math.min(imageHeight, bottom + padY));

  // The smallest whole-pixel rectangle that covers the padded region. The left and top go down, the right and bottom
  // go up, so no part of the selection is cut off. The corner that starts the crop is kept inside the picture.
  const x0 = Math.min(imageWidth - 1, Math.max(0, Math.floor(leftPx + ROUNDING_EPSILON)));
  const y0 = Math.min(imageHeight - 1, Math.max(0, Math.floor(topPx + ROUNDING_EPSILON)));
  let x1 = Math.min(imageWidth, Math.max(1, Math.ceil(rightPx - ROUNDING_EPSILON)));
  let y1 = Math.min(imageHeight, Math.max(1, Math.ceil(bottomPx - ROUNDING_EPSILON)));

  // A point or a straight line has no extent in one direction; the crop still keeps one pixel of it.
  if (x1 <= x0) x1 = x0 + 1;
  if (y1 <= y0) y1 = y0 + 1;

  return { x: x0, y: y0, width: x1 - x0, height: y1 - y0 };
}

/**
 * The whole-pixel size a crop is sent at so that its longer edge is at most `maxEdge` pixels. The aspect ratio is
 * kept, a crop whose longer edge already fits is returned unchanged (never enlarged), and a crop that is scaled down
 * has its longer edge at exactly `maxEdge` and its shorter edge rounded to the nearest pixel, at least 1. Accepts a
 * crop rectangle or just its width and height.
 *
 * Throws a `TypeError` when the crop's width or height is not a positive whole number of pixels (0, negative,
 * fractional, `NaN`, infinite or missing), or when `maxEdge` is not a positive whole number of pixels. The input is
 * never changed.
 */
export function fitCropWithinMaxEdge(
  rect: AnnotationCropRect | AnnotationCropSize,
  maxEdge: number,
): AnnotationCropSize {
  if (!isRecord(rect)) throw new TypeError("rect must have a width and height in whole pixels.");
  const width = readPixels(rect.width, "rect.width");
  const height = readPixels(rect.height, "rect.height");
  if (typeof maxEdge !== "number" || !Number.isSafeInteger(maxEdge) || maxEdge < 1) {
    throw new TypeError("maxEdge must be a positive whole number of pixels.");
  }

  const longest = Math.max(width, height);
  if (longest <= maxEdge) return { width, height };

  const scale = maxEdge / longest;
  return {
    width: Math.max(1, Math.min(maxEdge, Math.round(width * scale))),
    height: Math.max(1, Math.min(maxEdge, Math.round(height * scale))),
  };
}
