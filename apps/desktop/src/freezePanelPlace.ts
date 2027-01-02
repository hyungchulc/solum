import type { AnnotationRect } from '../../../packages/core/src/capture/annotation'

/**
 * Where the question of a frozen screen sits next to the drawn box (#954, owner decision 2027-01-02).
 *
 * The pen is the only tool of the frozen screen: a stroke marks a part, and lifting the pen opens the question
 * right beside the box around the mark instead of over the middle of the picture, so the whole screen stays in
 * view. These are pure rectangles in pixels; nothing here reads the DOM.
 */

export interface FreezePlaceRect { left: number; top: number; width: number; height: number }
export interface FreezePlaceSize { width: number; height: number }
export type FreezePlaceSide = 'right' | 'left' | 'below' | 'above'
export interface FreezePanelSpot { left: number; top: number; side: FreezePlaceSide }

const clamp = (value: number, least: number, most: number): number => Math.min(Math.max(value, least), Math.max(least, most))

/**
 * The box of a marked region (0–1 of the picture) in the coordinates of the overlay frame. The picture is shown
 * inside its drawing area as a whole, centered with bars at two sides when the shapes differ — the same fit that
 * `pointInPicture` maps a pointer stroke with.
 */
export function freezeBoxOnScreen(region: AnnotationRect, frame: FreezePlaceRect, area: FreezePlaceRect, picture: FreezePlaceSize): FreezePlaceRect {
  const scale = Math.min(area.width / picture.width, area.height / picture.height) || 1
  const width = picture.width * scale, height = picture.height * scale
  const left = area.left + (area.width - width) / 2 - frame.left
  const top = area.top + (area.height - height) / 2 - frame.top
  return { left: left + region.x * width, top: top + region.y * height, width: region.width * width, height: region.height * height }
}

/**
 * Puts the question panel beside the marked box, kept whole inside the frame: to the right of the box when it
 * fits, otherwise to its left, otherwise under it (or over it), centered on the box across. The panel is never
 * pushed past a margin of the frame, and a panel larger than the frame is kept at the frame's own edge so its
 * own scrolling handles the rest.
 */
export function placeFreezePanel({ box, panel, frame, gap = 12, margin = 12 }: {
  box: FreezePlaceRect
  panel: FreezePlaceSize
  frame: FreezePlaceSize
  gap?: number
  margin?: number
}): FreezePanelSpot {
  const width = Math.min(Math.max(0, panel.width), Math.max(0, frame.width - margin * 2))
  const height = Math.min(Math.max(0, panel.height), Math.max(0, frame.height - margin * 2))
  const maxLeft = frame.width - margin - width, maxTop = frame.height - margin - height
  const centredTop = clamp(box.top + box.height / 2 - height / 2, margin, maxTop)
  const right = box.left + box.width + gap
  if (right <= maxLeft) return { left: clamp(right, margin, maxLeft), top: centredTop, side: 'right' }
  const left = box.left - gap - width
  if (left >= margin) return { left: clamp(left, margin, maxLeft), top: centredTop, side: 'left' }
  const centredLeft = clamp(box.left + box.width / 2 - width / 2, margin, maxLeft)
  const under = box.top + box.height + gap
  if (under <= maxTop) return { left: centredLeft, top: clamp(under, margin, maxTop), side: 'below' }
  const over = box.top - gap - height
  if (over >= margin) return { left: centredLeft, top: clamp(over, margin, maxTop), side: 'above' }
  // No side has room for the whole panel: keep it on the roomier side of the box, as near as the frame allows.
  const underRoom = frame.height - margin - box.top - box.height, overRoom = box.top - margin
  return underRoom >= overRoom
    ? { left: centredLeft, top: maxTop, side: 'below' }
    : { left: centredLeft, top: margin, side: 'above' }
}
