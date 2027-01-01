/**
 * How a capture picture is shown in the Timeline: at its real size, or made larger and moved. The picture lies over the whole
 * stage, so a picture of the display stands where the screen stood, and a picture of one window stands in the middle, on black,
 * as large as it was (Reprise, #956).
 */
export interface PictureView {
  /** 1 is the actual size: one picture pixel on one screen pixel. */
  zoom: number
  /** How far the picture is moved from the middle, in points of the screen. */
  x: number
  y: number
}

export const PICTURE_AT_REST: PictureView = { zoom: 1, x: 0, y: 0 }

/** What the zoom buttons go through, from the actual size to eight times it. */
export const ZOOM_STEPS = [1, 1.25, 1.5, 2, 2.5, 3, 4, 5, 6, 8] as const

export interface Box { width: number; height: number }

/** The box of the picture at the actual size, and the stage that it lies over. Both in points of the screen. */
export interface ViewBounds { picture: Box; stage: Box }

/** One step of the zoom buttons from whatever is shown now. The picture stays over the stage. */
export function zoomStep(view: PictureView, direction: 1 | -1, bounds?: ViewBounds): PictureView {
  let nearest = 0
  for (let i = 1; i < ZOOM_STEPS.length; i++) {
    if (Math.abs(ZOOM_STEPS[i]! - view.zoom) < Math.abs(ZOOM_STEPS[nearest]! - view.zoom)) nearest = i
  }
  const zoom = ZOOM_STEPS[Math.min(ZOOM_STEPS.length - 1, Math.max(0, nearest + direction))]!
  return keepInside({ ...view, zoom }, bounds)
}

/**
 * At the actual size nothing is moved. When the picture is larger than the stage its edges never come inside it, and when it
 * is smaller the whole picture stays on the stage.
 */
export function keepInside(view: PictureView, bounds?: ViewBounds): PictureView {
  if (!(view.zoom > 1)) return { zoom: 1, x: 0, y: 0 }
  const mostX = bounds ? Math.abs(view.zoom * bounds.picture.width - bounds.stage.width) / 2 : 0
  const mostY = bounds ? Math.abs(view.zoom * bounds.picture.height - bounds.stage.height) / 2 : 0
  return { zoom: view.zoom, x: Math.min(mostX, Math.max(-mostX, view.x)), y: Math.min(mostY, Math.max(-mostY, view.y)) }
}

/** Moves a zoomed picture by what a pointer or an arrow key went. At the actual size it does not move. */
export function moveView(view: PictureView, dx: number, dy: number, bounds?: ViewBounds): PictureView {
  if (!(view.zoom > 1)) return { zoom: 1, x: 0, y: 0 }
  return keepInside({ ...view, x: view.x + dx, y: view.y + dy }, bounds)
}

/**
 * How large a picture is on the screen at its actual size, in points: one picture pixel on one screen pixel. A picture is
 * never made larger than that; the stage makes one smaller when it does not fit, and never stretches it.
 */
export function actualSize(natural: Box, screenPixelRatio = 1): Box {
  const ratio = Number.isFinite(screenPixelRatio) && screenPixelRatio > 0 ? screenPixelRatio : 1
  return { width: natural.width / ratio, height: natural.height / ratio }
}
