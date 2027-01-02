import { line as writtenLine, type Point } from './letters'
import type { Form, Part, Words } from './place'

/**
 * The strokes of a hand for what `arrange` has settled: lines that are not quite straight, a circle that ends a little beside its beginning,
 * and words letter by letter. The same drawing always gets the same strokes, so that it does not change when it is shown again.
 */
export interface PenStroke { points: readonly Point[]; length: number }
/** What a hand draws of one part, in the order in which it does. `signs` are letters that only a font has; each comes when that many strokes of the words are there. */
export interface Hand { form: PenStroke[]; words: PenStroke[]; signs: { text: string; x: number; y: number; size: number; after: number }[] }

/** mulberry32: small, and the same everywhere. */
function chance(seed: number): () => number {
  let state = seed >>> 0
  return () => {
    state = state + 0x6d2b79f5 | 0
    let value = Math.imul(state ^ state >>> 15, 1 | state)
    value = value + Math.imul(value ^ value >>> 7, 61 | value) ^ value
    return ((value ^ value >>> 14) >>> 0) / 4294967296
  }
}

const stroke = (points: readonly Point[]): PenStroke => ({ points, length: points.reduce((sum, [x, y], at) => at ? sum + Math.hypot(x - points[at - 1]![0], y - points[at - 1]![1]) : 0, 0) })
/** Between two points, with a slight bow and hardly any shaking: as somebody draws who can. */
function freehand([x1, y1]: Point, [x2, y2]: Point, next: () => number, bow = 1): Point[] {
  const length = Math.hypot(x2 - x1, y2 - y1)
  if (length < 1) return [[x1, y1], [x2, y2]]
  const [nx, ny] = [-(y2 - y1) / length, (x2 - x1) / length], bend = (next() - 0.5) * 2 * Math.min(length * 0.012, 2.6) * bow, shake = Math.min(length * 0.004, 0.55), [p, q] = [next() * 7, next() * 7]
  const steps = Math.max(3, Math.ceil(length / 14))
  return Array.from({ length: steps + 1 }, (_, at): Point => {
    const t = at / steps, off = Math.sin(Math.PI * t) * bend + shake * (Math.sin(t * length / 31 + p) + Math.sin(t * length / 17 + q) * 0.5) * Math.sin(Math.PI * t) ** 0.5
    return [x1 + (x2 - x1) * t + nx * off, y1 + (y2 - y1) * t + ny * off]
  })
}

function outline(form: Form, next: () => number): PenStroke[] {
  if (form.is === 'box') {
    const { x, y, width, height } = form, round = Math.min(10, width / 4, height / 4), corners: Point[] = [[x + width, y], [x + width, y + height], [x, y + height], [x, y]]
    const turn = ([cx, cy]: Point, from: Point, to: Point): Point[] => {
      const at = (t: number): Point => [(1 - t) ** 2 * from[0] + 2 * t * (1 - t) * cx + t * t * to[0], (1 - t) ** 2 * from[1] + 2 * t * (1 - t) * cy + t * t * to[1]]
      return [0.25, 0.5, 0.75, 1].map(at)
    }
    const points: Point[] = []
    let at: Point = [x + round + 3, y]
    for (const [index, corner] of corners.entries()) {
      const after = corners[(index + 1) % 4]!, towards = (from: Point, to: Point): Point => { const far = Math.hypot(to[0] - from[0], to[1] - from[1]); return [from[0] + (to[0] - from[0]) / far * round, from[1] + (to[1] - from[1]) / far * round] }
      const stop = towards(corner, at), go = towards(corner, after)
      points.push(...freehand(at, stop, next, 0.7), ...turn(corner, stop, go))
      at = go
    }
    // It closes a little over where it began.
    points.push([x + round + 9, y + 0.8 + next()])
    return [stroke(points)]
  }
  if (form.is === 'circle') {
    const { x, y, r } = form, start = -Math.PI / 2 - 0.3 - next() * 0.25, steps = Math.max(28, Math.ceil(r)), lean = next() * 6, off = (next() - 0.5) * Math.min(3, r * 0.05)
    return [stroke(Array.from({ length: steps + 1 }, (_, at): Point => {
      const t = at / steps, turn = start - t * (Math.PI * 2 + 0.22), reach = r * (1 + 0.008 * Math.sin(2 * turn + lean)) + off * (t - 0.5)
      return [x + reach * Math.cos(turn), y + reach * Math.sin(turn)]
    }))]
  }
  const { points } = form, shaft = points.length === 2 ? freehand(points[0]!, points[1]!, next) : points
  if (form.is === 'curve' || !form.head) return [stroke(shaft)]
  const [x, y] = points.at(-1)!, [fx, fy] = points[Math.max(0, points.length - (points.length > 2 ? 3 : 2))]!, turn = Math.atan2(y - fy, x - fx), length = stroke(points).length, barb = Math.min(13, Math.max(7, length * 0.35))
  const wing = (by: number): Point => [x - barb * Math.cos(turn + by), y - barb * Math.sin(turn + by)]
  return [stroke(shaft), stroke([wing(0.5 + next() * 0.06), [x, y], wing(-0.5 - next() * 0.06)])]
}

/** Each letter leans and stands a little different from the last one. */
function written({ rows, size }: Words, next: () => number): Pick<Hand, 'words' | 'signs'> {
  const words: PenStroke[] = [], signs: Hand['signs'] = []
  for (const row of rows) for (const { x, sign, letter } of writtenLine(row.text, size)) {
    if (!letter) { signs.push({ text: sign, x: row.x + x, y: row.y, size, after: words.length }); continue }
    const scale = size / 100 * (0.985 + next() * 0.03), lean = (next() - 0.5) * 0.035, up = (next() - 0.5) * size * 0.022, [p, q] = [next() * 7, next() * 7]
    for (const points of letter.strokes) words.push(stroke(points.map(([a, b]): Point => {
      const [u, v] = [a + Math.sin(b / 23 + p) * 0.9, b + Math.sin(a / 19 + q) * 0.9]
      return [row.x + x + (u - (v - 50) * lean) * scale, row.y + up + v * scale]
    })))
  }
  return { words, signs }
}

export function handOf(part: Part, index: number): Hand {
  const next = chance(index * 7919 + 17)
  return { form: part.form ? outline(part.form, next) : [], ...(part.words ? written(part.words, next) : { words: [], signs: [] }) }
}
