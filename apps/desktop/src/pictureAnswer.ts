import type { AnswerDrawingPoint } from '../../../packages/core/src/capture/answerDrawing'

/**
 * Where a drawn answer that stands on the picture (`place: "picture"`, issue 954) goes on the shown picture.
 *
 * A drawing's coordinates are fractions of the thing it stands on, 0 to 1 from the top left (`answerDrawing.ts`).
 * On the picture that thing is the whole picture as it is shown — the full capture, not the marked part of it
 * that was cut out for the model — and the same box the mark is given in (`AnnotationRect`): x is a fraction
 * of the picture's width and y a fraction of its height. The picture is shown in its own box inside
 * `.timeline-picture` (which is what the Timeline zooms and moves), so an overlay that fills that box and maps
 * each coordinate to the box's width and height lies on the same spot of the whole picture at every size, zoom
 * and move, wherever the mark was drawn.
 *
 * The box measured here is the layout size, never the size a zoom has scaled it to: a zoom changes how large
 * the picture looks, not where a fraction of it lies.
 */

/** The box of the picture a drawing lies on, in layout pixels. */
export interface PictureBox {
  width: number
  height: number
}

/** What measuring needs of an element: its layout size, and its shown box as a fallback. */
export interface MeasuredElement {
  clientWidth: number
  clientHeight: number
  getBoundingClientRect: () => { width: number; height: number }
}

/**
 * The layout size of the picture box, or `undefined` when it has no size yet (hidden, or not laid out).
 * `clientWidth` and `clientHeight` do not grow with a CSS transform, so the box stays the same while the
 * picture is zoomed; the shown rectangle is used only where no layout size is given (as in tests).
 */
export function pictureBoxOf(element: MeasuredElement | null | undefined): PictureBox | undefined {
  if (!element) return undefined
  let width = element.clientWidth
  let height = element.clientHeight
  if (!(width > 0) || !(height > 0)) {
    const shown = element.getBoundingClientRect()
    if (!(width > 0)) width = shown.width
    if (!(height > 0)) height = shown.height
  }
  return width > 0 && height > 0 && Number.isFinite(width) && Number.isFinite(height) ? { width, height } : undefined
}

/** A point of the drawing (each value 0 to 1 of the whole picture) where it lies on the picture, in the picture box. */
export function picturePoint(point: AnswerDrawingPoint, box: PictureBox): AnswerDrawingPoint {
  return { x: point.x * box.width, y: point.y * box.height }
}

/**
 * The radius of a circle (a value 0 to 1) on the picture, in the picture box. A circle's radius is a fraction
 * of the drawing's square box, so that it stays a circle there; on a picture that is not square the radius
 * follows the picture's shorter side, which keeps the circle round and keeps it inside the picture.
 */
export function pictureRadius(r: number, box: PictureBox): number {
  return r * Math.min(box.width, box.height)
}
