import type { AnnotationRect } from '../../../packages/core/src/capture/annotation'

interface Size { width: number; height: number }
export interface Edges { top: number; right: number; bottom: number; left: number }
/** Where the question stands on the display. `top` or `bottom` holds its field in place, and the answer grows away from it, up to `height`. */
export interface Place { left: number; top?: number; bottom?: number; height: number }

/** Wide enough for the words in a drawing to be read. */
export const QUESTION_WIDTH = 440
/** To what was marked, and to the edges. */
const GAP = 12
/** Less than this is no room for an answer. */
const LEAST = 220
/** What the line with the hint takes at the lower edge. */
const HINT = 60
const within = (value: number, from: number, to: number) => Math.min(Math.max(value, from), Math.max(from, to))

/**
 * Beside what was marked and never on it, as long as there is room: to its right, else to its left, else under or over it. The picture
 * is as wide as the display and ends at its lower edge.
 */
export function besideMark(mark: AnnotationRect, picture: Size, display: Size, edges: Edges): Place {
  const scale = display.width / picture.width, above = display.height - picture.height * scale
  const left = mark.x * display.width, right = left + mark.width * display.width
  const top = above + mark.y * picture.height * scale, bottom = top + mark.height * picture.height * scale
  const room = { left: edges.left + GAP, right: display.width - edges.right - GAP, top: edges.top + GAP, bottom: display.height - edges.bottom - HINT - GAP }
  const down = (at: number, from: number): Place => ({ left: at, top: from, height: room.bottom - from })
  const up = (at: number, from: number): Place => ({ left: at, bottom: display.height - from, height: from - room.top })
  const beside = (at: number) => top + bottom > room.top + room.bottom ? up(at, within(bottom, room.top + LEAST, room.bottom)) : down(at, within(top, room.top, room.bottom - LEAST))
  // A mark can lie under the Dock, and the question never does.
  if (right + GAP + QUESTION_WIDTH <= room.right) return beside(Math.max(right + GAP, room.left))
  if (left - GAP - QUESTION_WIDTH >= room.left) return beside(Math.min(left - GAP, room.right) - QUESTION_WIDTH)
  const middle = within((left + right - QUESTION_WIDTH) / 2, room.left, room.right - QUESTION_WIDTH)
  if (room.bottom - bottom - GAP >= LEAST) return down(middle, bottom + GAP)
  if (top - GAP - room.top >= LEAST) return up(middle, top - GAP)
  return up(within(room.right - QUESTION_WIDTH, room.left, room.right), room.bottom)
}

const paragraphs = (text: string) => '\n\n' + text.trim() + '\n\n'
/** Whether a message of the conversation is this question. One that was asked during another answer can have joined it as a paragraph of its own. */
export const isAbout = (question: string, { message, additions = [] }: { message: string; additions?: { message: string }[] }) =>
  [message, ...additions.map(item => item.message)].some(text => paragraphs(text).includes(paragraphs(question)))
