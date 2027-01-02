import { line as writtenLine, widthOf, type Point } from './letters'
import { isClosed, type Form, type Part, type Words } from './place'

/**
 * The strokes of a hand for what `arrange` has settled: lines that are not quite straight, a circle that ends a little beside its beginning,
 * a wide marker that colours a part in, and words letter by letter. The same drawing always gets the same strokes, so that it does not
 * change when it is shown again.
 */
export type Pen = 'line' | 'thin' | 'marker' | 'letter'
export interface PenStroke { points: readonly Point[]; length: number; pen: Pen }
type Outlines = readonly (readonly Point[])[]
/** What a hand does for one part, in the order in which it does. Both lists beside the strokes come when that many strokes are there. */
export interface Hand {
  strokes: PenStroke[]
  /** How wide the marker is, and the edges that it does not go over. */
  marker: number
  within: Outlines[]
  /** What lies under a part, so that nothing else is seen through it. Small things are coloured in at once. */
  grounds: { outline: Outlines; after: number; colored?: true }[]
  /** Letters that only a font has. */
  signs: { text: string; x: number; y: number; size: number; after: number }[]
}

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

const far = ([x1, y1]: Point, [x2, y2]: Point) => Math.hypot(x2 - x1, y2 - y1)
const lengthOf = (points: readonly Point[]) => points.reduce((sum, point, at) => at ? sum + far(points[at - 1]!, point) : 0, 0)
const stroke = (points: readonly Point[], pen: Pen = 'line'): PenStroke => ({ points, length: lengthOf(points), pen })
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
/** Along many points. A long way between two of them is a line of its own, and the others make a curve. */
function along(points: readonly Point[], next: () => number, shake: number): Point[] {
  const out: Point[] = [points[0]!], [p, q] = [next() * 7, next() * 7]
  let gone = 0
  for (let at = 1; at < points.length; at++) {
    const from = points[at - 1]!, to = points[at]!, step = far(from, to)
    gone += step
    if (step > 30) { out.push(...freehand(from, to, next, 0.7).slice(1)); continue }
    const off = at < points.length - 1 ? shake * (Math.sin(gone / 23 + p) + Math.sin(gone / 11 + q) * 0.5) : 0
    out.push([to[0] - (to[1] - from[1]) / (step || 1) * off, to[1] + (to[0] - from[0]) / (step || 1) * off])
  }
  return out
}
/** The same line with the pen lifted again and again. */
function dashes(points: readonly Point[], on = 10, off = 8): Point[][] {
  const out: Point[][] = [[points[0]!]]
  let left = on, down = true
  for (let at = 1; at < points.length; at++) {
    let from = points[at - 1]!
    const to = points[at]!
    for (let step = far(from, to); step > left; step = far(from, to)) {
      from = [from[0] + (to[0] - from[0]) * left / step, from[1] + (to[1] - from[1]) * left / step]
      if (down) out.at(-1)!.push(from); else out.push([from])
      down = !down
      left = down ? on : off
    }
    left -= far(from, to)
    if (down) out.at(-1)!.push(to)
  }
  return out.filter(line => line.length > 1)
}

const ring = (x: number, y: number, r: number, next: () => number): Point[] => {
  const start = -Math.PI / 2 - 0.3 - next() * 0.25, steps = Math.max(14, Math.ceil(r)), lean = next() * 6, off = (next() - 0.5) * Math.min(3, r * 0.05)
  return Array.from({ length: steps + 1 }, (_, at): Point => {
    const t = at / steps, turn = start - t * (Math.PI * 2 + 0.22), reach = r * (1 + 0.008 * Math.sin(2 * turn + lean)) + off * (t - 0.5)
    return [x + reach * Math.cos(turn), y + reach * Math.sin(turn)]
  })
}
const CORNER = 10
/** A box from its top left, with round corners, that closes a little over where it began. */
function boxed({ x, y, width, height }: { x: number; y: number; width: number; height: number }, next: () => number): Point[] {
  const round = Math.min(CORNER, width / 4, height / 4), corners: Point[] = [[x + width, y], [x + width, y + height], [x, y + height], [x, y]], points: Point[] = []
  const turn = ([cx, cy]: Point, from: Point, to: Point): Point[] => [0.25, 0.5, 0.75, 1].map(t => [(1 - t) ** 2 * from[0] + 2 * t * (1 - t) * cx + t * t * to[0], (1 - t) ** 2 * from[1] + 2 * t * (1 - t) * cy + t * t * to[1]])
  const begin = Math.min(round + 3, width / 2)
  let at: Point = [x + begin, y]
  for (const [index, corner] of corners.entries()) {
    const after = corners[(index + 1) % 4]!, towards = (from: Point, to: Point): Point => { const length = far(from, to) || 1; return [from[0] + (to[0] - from[0]) / length * round, from[1] + (to[1] - from[1]) / length * round] }
    const stop = towards(corner, at), go = towards(corner, after)
    points.push(...freehand(at, stop, next, 0.7), ...turn(corner, stop, go))
    at = go
  }
  points.push([x + Math.min(begin + Math.min(6, width * 0.05), width - round), y + Math.min(0.5 + next(), width * 0.01)])
  return points
}

type Span = readonly [from: number, to: number]
/** Where a line across at this height is inside. */
function spans(lines: Outlines, y: number): Span[] {
  const cuts: number[] = []
  for (const line of lines) for (let at = 1; at < line.length; at++) {
    const [x1, y1] = line[at - 1]!, [x2, y2] = line[at]!
    if (y1 <= y !== y2 <= y) cuts.push(x1 + (y - y1) / (y2 - y1) * (x2 - x1))
  }
  cuts.sort((a, b) => a - b)
  return Array.from({ length: Math.floor(cuts.length / 2) }, (_, at) => [cuts[2 * at]!, cuts[2 * at + 1]!] as const)
}
/** All that is in one of them. Those that meet are one. */
const together = (all: Span[]): Span[] => all.sort(([a], [b]) => a - b).reduce<Span[]>((out, [from, to]) => { const last = out.at(-1); if (last && from <= last[1]) out[out.length - 1] = [last[0], Math.max(last[1], to)]; else out.push([from, to]); return out }, [])

/** How wide the marker is for what is inside these lines: narrow parts need a narrow one. */
function markerFor(lines: Outlines, most: number): number {
  const area = Math.abs(lines.reduce((sum, line) => sum + line.reduce((part, [x, y], at) => { const [px, py] = line[(at || line.length) - 1]!; return part + px * y - x * py }, 0) / 2, 0))
  return Math.min(most, Math.max(4, area / (lines.reduce((sum, line) => sum + lengthOf(line), 0) || 1)))
}
/** To and fro with a wide marker, from edge to edge. Each row lies a little over the last one, also where the two lean away from each other: a gap between them looks like a line that somebody has drawn. */
function coloured(lines: Outlines, width: number, next: () => number): PenStroke[] {
  const turn = 0.6 + (next() - 0.5) * 0.14, [cos, sin] = [Math.cos(turn), Math.sin(turn)], turned = lines.map(line => line.map(([x, y]): Point => [x * cos - y * sin, x * sin + y * cos]))
  const back = ([x, y]: Point): Point => [x * cos + y * sin, y * cos - x * sin], half = width / 2, ys = turned.flat().map(([, y]) => y), done: Point[][] = []
  let open: { points: Point[]; span: Span; right: boolean }[] = []
  for (let y = Math.min(...ys) + half * 0.6; y < Math.max(...ys) + half * 0.8; y += width * (0.8 + next() * 0.06)) {
    const now: typeof open = []
    for (const span of together([y - half * 0.9, y, y + half * 0.9].flatMap(at => spans(turned, at)))) {
      const at = open.findIndex(({ span: [from, to] }) => Math.min(to, span[1]) > Math.max(from, span[0])), going = at < 0 ? { points: [] as Point[], right: true } : open.splice(at, 1)[0]!, [from, to] = going.right ? span : [span[1], span[0]], lean = (next() - 0.5) * width * 0.1
      if (at < 0) done.push(going.points)
      going.points.push([from, y + lean], [to, y - lean])
      now.push({ points: going.points, span, right: !going.right })
    }
    open = now
  }
  return done.map(points => stroke(points.map(back), 'marker'))
}

/** Each letter leans and stands a little different from the last one. */
function written(hand: Hand, { rows, size }: Words, next: () => number) {
  for (const row of rows) for (const { x, sign, letter } of writtenLine(row.text, size)) {
    if (!letter) { hand.signs.push({ text: sign, x: row.x + x, y: row.y, size, after: hand.strokes.length }); continue }
    const scale = size / 100 * (0.985 + next() * 0.03), lean = (next() - 0.5) * 0.035, up = (next() - 0.5) * size * 0.022, [p, q] = [next() * 7, next() * 7]
    for (const points of letter.strokes) hand.strokes.push(stroke(points.map(([a, b]): Point => {
      const [u, v] = [a + Math.sin(b / 23 + p) * 0.9, b + Math.sin(a / 19 + q) * 0.9]
      return [row.x + x + (u - (v - 50) * lean) * scale, row.y + up + v * scale]
    }), 'letter'))
  }
}

/** A line that comes back near to where it began has an inside, as that of a light bulb. */
const hasInside = (line: readonly Point[], small?: boolean) => isClosed(line) || line.length > 3 && far(line[0]!, line.at(-1)!) < lengthOf(line) * (small ? 0.25 : 0.06)
const MARKER = 16, WIDE = 22

function drawn(hand: Hand, form: Form, colored: boolean, next: () => number) {
  const color = (lines: Outlines, most = MARKER, of?: Outlines) => { if (!colored || !lines.length) return; hand.within = of ? [lines, of] : [lines]; hand.marker = markerFor(lines, most); hand.strokes.push(...coloured(lines, hand.marker, next)) }
  const ground = (outline: Outlines, more?: { colored: true }) => hand.grounds.push({ outline, after: hand.strokes.length, ...more })
  if (form.is === 'box') {
    const line = boxed(form, next)
    hand.strokes.push(stroke(line)); ground([line]); color([line])
  } else if (form.is === 'area') {
    color([boxed(form, next)], WIDE, form.of)
  } else if (form.is === 'circle') {
    const line = ring(form.x, form.y, form.r, next)
    hand.strokes.push(stroke(line)); ground([line]); color([line])
  } else if (form.is === 'lines') {
    const lines = form.lines.map(line => along(line, next, form.small ? 0.3 : 0.5)), full = lines.filter((_, at) => hasInside(form.lines[at]!, form.small)).map(line => [...line, line[0]!])
    for (const line of lines) hand.strokes.push(stroke(line))
    if (full.length) ground(full)
    color(full)
  } else if (form.is === 'dots') {
    for (const [x, y] of form.points) {
      const line = ring(x, y, form.r, next)
      hand.strokes.push(stroke(line)); ground([line], { colored: true })
      if (form.sign) written(hand, { rows: [{ text: form.sign, x: x - widthOf(form.sign, form.size) / 2, y: y - form.size * 0.48 }], size: form.size }, next)
    }
  } else {
    const { points } = form, shaft = points.length === 2 ? freehand(points[0]!, points[1]!, next) : along(points, next, 0.5)
    for (const line of form.dashed ? dashes(shaft) : [shaft]) hand.strokes.push(stroke(line))
    if (!form.head) return
    const [x, y] = points.at(-1)!, [fx, fy] = points[Math.max(0, points.length - (points.length > 2 ? 3 : 2))]!, turn = Math.atan2(y - fy, x - fx), barb = Math.min(13, Math.max(7, lengthOf(points) * 0.35))
    const wing = (by: number): Point => [x - barb * Math.cos(turn + by), y - barb * Math.sin(turn + by)]
    hand.strokes.push(stroke([wing(0.5 + next() * 0.06), [x, y], wing(-0.5 - next() * 0.06)]))
  }
}

const empty = (): Hand => ({ strokes: [], marker: 0, within: [], grounds: [], signs: [] })
/** How somebody draws this part. `colored` is false where what is behind it is to be seen, and then only an area is coloured in. */
export function handOf({ form }: Part, index: number, colored = true): Hand {
  const hand = empty()
  if (form) drawn(hand, form, colored || form.is === 'area', chance(index * 7919 + 17))
  return hand
}
/** How somebody writes the words of this part, and before them the line from there to it. */
export function wordsOf({ words, pointer }: Part, index: number): Hand {
  const hand = empty(), next = chance(index * 7919 + 4099)
  if (pointer) hand.strokes.push(stroke(freehand(pointer[0]!, pointer[1]!, next), 'thin'), stroke(ring(...pointer[1]!, 1.1, next), 'thin'))
  if (words) written(hand, words, next)
  return hand
}
