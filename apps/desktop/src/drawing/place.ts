import type { AnswerDrawing, AnswerDrawingEnd, AnswerDrawingPoint, AnswerDrawingShape } from '../../../../packages/core/src/capture/answerDrawing'
import { widthOf, type Point } from './letters'

/**
 * Settles where everything of a drawn answer stands. A model says which parts there are and roughly where; it does not know how wide its
 * words are, and its numbers are a little off. So words stand in the middle of their part or right beside it, parts that are meant to be in
 * a row are in one, and a line ends at the part that it points to.
 *
 * A drawing arrives shape by shape while somebody looks. So each one is settled only by those before it, and nothing that is there moves.
 *
 * All is in units of the area: of the card, or of the picture as it is shown.
 */
export interface Area { width: number; height: number }
export interface Row { text: string; x: number; y: number }
/** `x` and `y` of a row are the left top of its letters, which are `size` high. */
export interface Words { rows: Row[]; size: number }
export type Form =
  | { is: 'box'; x: number; y: number; width: number; height: number }
  | { is: 'circle'; x: number; y: number; r: number }
  | { is: 'line'; points: Point[]; head: boolean }
  | { is: 'curve'; points: Point[]; closed: boolean }
export interface Part { form?: Form; words?: Words }

interface Rect { x: number; y: number; width: number; height: number }
/** What a line can go to, by the room that it takes. `outline` is that of a curve. */
interface Solid extends Rect { id?: string; round: boolean; titled: boolean; outline?: readonly Point[] }
type Side = 'over' | 'under' | 'right' | 'left'

/** From the middle of one row to the next, in letters. */
const ROW = 1.16
/** Of the words to the edge of their part, to a line, and to other words. */
const PAD = 11, NEAR = 9, APART = 5
/** Between two parts, and of an arrow to its part. */
const GAP = 14, TIP = 5
const within = (value: number, from: number, to: number) => Math.min(Math.max(value, from), Math.max(from, to))
const right = (rect: Rect) => rect.x + rect.width, bottom = (rect: Rect) => rect.y + rect.height
const middle = (rect: Rect): Point => [rect.x + rect.width / 2, rect.y + rect.height / 2]
const grown = (rect: Rect, by: number): Rect => ({ x: rect.x - by, y: rect.y - by, width: rect.width + 2 * by, height: rect.height + 2 * by })
const meet = (a: Rect, b: Rect) => Math.max(0, Math.min(right(a), right(b)) - Math.max(a.x, b.x)) * Math.max(0, Math.min(bottom(a), bottom(b)) - Math.max(a.y, b.y))
const holds = (outer: Rect, inner: Rect) => inner.x >= outer.x && inner.y >= outer.y && right(inner) <= right(outer) && bottom(inner) <= bottom(outer)

/** The words in at most `most` rows, so that the longest is as short as it can be. */
function fold(text: string, size: number, most: number): { rows: string[]; width: number } {
  // A text without spaces, as in Chinese and Japanese, can go on in the next row after any of its letters.
  const spaced = text.includes(' '), words = spaced ? text.split(' ') : /[\u2e80-\u9fff]/.test(text) ? [...text] : [text], join = spaced ? ' ' : ''
  let best = { rows: [text], width: widthOf(text, size) }
  const split = (from: number, left: number, rows: string[]) => {
    if (left === 1 || from === words.length - 1) {
      const all = [...rows, words.slice(from).join(join)], width = Math.max(...all.map(row => widthOf(row, size)))
      if (width < best.width - size / 2) best = { rows: all, width }
      return
    }
    for (let to = from + 1; to < words.length; to++) split(to, left - 1, [...rows, words.slice(from, to).join(join)])
  }
  if (words.length <= 14) for (let rows = 2; rows <= Math.min(most, words.length); rows++) split(0, rows, [])
  return best
}
const heightOf = (rows: readonly string[], size: number) => (1 + (rows.length - 1) * ROW) * size
/** Rows around one middle line, or from the left. */
const stand = (rows: readonly string[], size: number, rect: Rect, align: 'middle' | 'left' | 'right' = 'middle'): Words => ({
  size, rows: rows.map((text, index) => ({ text, y: rect.y + index * ROW * size, x: rect.x + (align === 'left' ? 0 : (rect.width - widthOf(text, size)) * (align === 'right' ? 1 : 0.5)) })),
})

/** Where the line from `a` to `b` leaves the outline. */
function met(outline: readonly Point[], a: Point, b: Point): Point | undefined {
  let last = -1
  const [dx, dy] = [b[0] - a[0], b[1] - a[1]]
  for (let at = 1; at < outline.length; at++) {
    const [px, py] = outline[at - 1]!, [ex, ey] = [outline[at]![0] - px, outline[at]![1] - py], cross = dx * ey - dy * ex
    if (!cross) continue
    const t = ((px - a[0]) * ey - (py - a[1]) * ex) / cross, u = ((px - a[0]) * dy - (py - a[1]) * dx) / cross
    if (t >= 0 && t <= 1 && u >= 0 && u <= 1) last = Math.max(last, t)
  }
  return last < 0 ? undefined : [a[0] + dx * last, a[1] + dy * last]
}

/** The point of the outline that is next to this one. */
function nearest(outline: readonly Point[], [x, y]: Point): Point {
  let found = outline[0]!, least = Infinity
  for (let at = 1; at < outline.length; at++) {
    const [px, py] = outline[at - 1]!, [dx, dy] = [outline[at]![0] - px, outline[at]![1] - py], t = within(((x - px) * dx + (y - py) * dy) / (dx * dx + dy * dy || 1), 0, 1), on: Point = [px + dx * t, py + dy * t], away = Math.hypot(on[0] - x, on[1] - y)
    if (away < least) { found = on; least = away }
  }
  return found
}

/** Whether the line from `a` to `b` goes through the rectangle. */
function crosses(a: Point, b: Point, rect: Rect): boolean {
  let from = 0, to = 1
  const [dx, dy] = [b[0] - a[0], b[1] - a[1]]
  for (const [step, room] of [[-dx, a[0] - rect.x], [dx, right(rect) - a[0]], [-dy, a[1] - rect.y], [dy, bottom(rect) - a[1]]] as const) {
    if (step === 0) { if (room < 0) return false; continue }
    const at = room / step
    if (step < 0) from = Math.max(from, at); else to = Math.min(to, at)
  }
  return from < to
}

/** The drawing with its words and lines where they belong. `outside` keeps words off the parts, for a picture that can be seen through them. */
export function arrange(drawing: AnswerDrawing, area: Area, size: number, outside = false): Part[] {
  const solids: Solid[] = [], written: Rect[] = [], lines: Point[][] = [], joined = new Map<string, number>()
  const frame: Rect = grown({ x: 0, y: 0, ...area }, -8), short = Math.min(area.width, area.height)
  const inFrame = (rect: Rect): Rect => ({ ...rect, x: within(rect.x, frame.x, right(frame) - rect.width), y: within(rect.y, frame.y, bottom(frame) - rect.height) })
  const spot = (point: AnswerDrawingPoint): Point => [point.x * area.width, point.y * area.height]

  /** How much would be under words that stand there. A part that holds what they belong to is the ground that they stand on. */
  const cost = (rect: Rect, of?: Rect) => {
    let sum = (rect.width * rect.height - meet(rect, frame)) * 4
    for (const other of written) sum += meet(grown(rect, APART), other) * 3
    for (const solid of solids) {
      const ground = of && of !== solid && holds(solid, of)
      if (!ground) sum += meet(grown(rect, 3), solid) * (of === solid ? 1 : 2)
      else if (!holds(grown(solid, -4), rect)) sum += rect.width * rect.height
    }
    for (const points of lines) for (let at = 1; at < points.length; at++) if (crosses(points[at - 1]!, points[at]!, grown(rect, 3))) sum += rect.width * rect.height / 3
    return sum
  }
  /** The first place that is free, or the one where the least is under the words. */
  const best = <T extends Rect>(places: readonly T[], of?: Rect): T => {
    let found = places[0]!, least = Infinity
    for (const place of places) {
      const now = cost(place, of)
      if (now < least - 1) { found = place; least = now }
      if (least <= 0) break
    }
    return found
  }
  const write = (words: Words): Words => {
    for (const row of words.rows) written.push({ x: row.x, y: row.y + size * 0.06, width: widthOf(row.text, words.size), height: words.size * 0.9 })
    return words
  }

  /** Words beside a part, at the first side where they have room. */
  const beside = (text: string, of: Rect, sides: readonly Side[]): Words => {
    const [x, y] = middle(of), places: (Rect & { rows: string[]; align: 'middle' | 'left' | 'right' })[] = []
    for (const most of [1, 2, 3]) {
      const { rows, width } = fold(text, size, most), height = heightOf(rows, size)
      if (most > 1 && rows.length < most) continue
      for (const side of sides) {
        const at = side === 'over' ? { x: x - width / 2, y: of.y - NEAR - height } : side === 'under' ? { x: x - width / 2, y: bottom(of) + NEAR }
          : side === 'right' ? { x: right(of) + NEAR + 3, y: y - height / 2 } : { x: of.x - NEAR - 3 - width, y: y - height / 2 }
        places.push({ ...inFrame({ ...at, width, height }), rows, align: side === 'right' ? 'left' : side === 'left' ? 'right' : 'middle' })
      }
    }
    const place = best(places.sort((a, b) => a.rows.length - b.rows.length), of)
    return write(stand(place.rows, size, place, place.align))
  }

  /** What is meant to be as large, in one row, or as far from the next one as the last one is, is so. */
  const settle = (rect: Rect, round: boolean): Rect => {
    let { width, height } = rect, [x, y] = middle(rect)
    const like = solids.find(solid => solid.round === round && Math.abs(solid.width - width) <= solid.width * 0.15 && Math.abs(solid.height - height) <= solid.height * 0.15)
    if (like) ({ width, height } = like)
    const near = (values: number[], value: number) => values.filter(other => Math.abs(other - value) <= short * 0.04).sort((a, b) => Math.abs(a - value) - Math.abs(b - value))[0] ?? value
    const next = { x: near(solids.map(solid => middle(solid)[0]), x), y: near(solids.map(solid => middle(solid)[1]), y) }
    // Of both, a row or a column, only what does not put one part onto another.
    if (!solids.some(solid => middle(solid)[0] === next.x && middle(solid)[1] === next.y && !round === !solid.round)) ({ x, y } = next)
    const row = solids.filter(solid => middle(solid)[1] === y && !holds(solid, rect)).sort((a, b) => a.x - b.x), last = row.at(-1), before = row.at(-2)
    if (last && before && x - width / 2 > right(last)) {
      const gap = last.x - right(before), now = x - width / 2 - right(last)
      if (gap > 0 && Math.abs(gap - now) <= Math.max(gap, now) * 0.4) x = right(last) + gap + width / 2
    }
    const column = solids.filter(solid => middle(solid)[0] === x && !holds(solid, rect)).sort((a, b) => a.y - b.y), low = column.at(-1), high = column.at(-2)
    if (low && high && y - height / 2 > bottom(low)) {
      const gap = low.y - bottom(high), now = y - height / 2 - bottom(low)
      if (gap > 0 && Math.abs(gap - now) <= Math.max(gap, now) * 0.4) y = bottom(low) + gap + height / 2
    }
    return inFrame({ x: x - width / 2, y: y - height / 2, width, height })
  }
  const clear = (rect: Rect) => solids.every(solid => !meet(grown(rect, GAP / 2), solid) || holds(solid, rect) || holds(rect, solid)) && written.every(words => !meet(rect, words) || holds(rect, words))
  /** A part that lies a little on another one, or on words, is moved off it. */
  const apart = (rect: Rect): Rect => {
    if (clear(rect)) return rect
    const moved = [GAP, 2 * GAP, 3 * GAP, 4 * GAP].flatMap(by => [[0, by], [0, -by], [by, 0], [-by, 0]] as const).map(([dx, dy]) => inFrame({ ...rect, x: rect.x + dx, y: rect.y + dy }))
    return moved.find(clear) ?? rect
  }

  const solid = (shape: AnswerDrawingShape & { kind: 'box' | 'circle' }): Part => {
    const round = shape.kind === 'circle', { text } = shape
    let rect: Rect = shape.kind === 'circle' ? { x: shape.x * area.width - shape.r * short, y: shape.y * area.height - shape.r * short, width: 2 * shape.r * short, height: 2 * shape.r * short }
      : { x: shape.x * area.width, y: shape.y * area.height, width: shape.width * area.width, height: shape.height * area.height }
    const made = (words?: Words, titled = false): Part => {
      solids.push({ ...rect, round, titled, ...(shape.id && { id: shape.id }) })
      const [x, y] = middle(rect)
      return { form: round ? { is: 'circle', x, y, r: rect.width / 2 } : { is: 'box', ...rect }, ...(words && { words }) }
    }
    if (outside) { const part = made(); return text ? { ...part, words: beside(text, solids.at(-1)!, ['over', 'right', 'under', 'left']) } : part }
    rect = apart(settle(rect, round))
    if (!text) return made()
    // Something large is there for what stands in it, and its name is a heading.
    const large = !round && rect.height >= size * 4.6 && rect.width >= area.width * 0.38
    const inner = (of: Rect): Rect => round ? grown(of, -of.width * 0.13) : grown(of, -PAD + 2)
    const room = inner(rect)
    for (const letters of [size, size * 0.9]) for (const most of [1, 2, 3]) {
      const { rows, width } = fold(text, letters, most), height = heightOf(rows, letters)
      if (rows.length < most || width > room.width || height > room.height) continue
      const words = stand(rows, letters, { x: rect.x, width: rect.width, height, y: large ? rect.y + PAD : middle(rect)[1] - height / 2 })
      const part = made(words, large)
      write(words)
      return part
    }
    if (!round) for (const most of [1, 2, 3]) {
      const { rows, width } = fold(text, size, most), height = heightOf(rows, size)
      if (rows.length < most) continue
      const [x, y] = middle(rect), wide = Math.max(rect.width, width + 2 * PAD), high = Math.max(rect.height, height + 2 * PAD), larger = inFrame({ x: x - wide / 2, y: y - high / 2, width: wide, height: high })
      // A part that is narrow or flat is so on purpose, as a screen that is seen from the side.
      if (wide > rect.width * 1.4 || high > rect.height * 1.6 || !clear(larger)) continue
      rect = larger
      const words = stand(rows, size, { ...rect, y: middle(rect)[1] - height / 2, height }), part = made(words)
      write(words)
      return part
    }
    const part = made()
    return { ...part, words: beside(text, solids.at(-1)!, ['under', 'over', 'right', 'left']) }
  }

  const find = (end: AnswerDrawingEnd) => typeof end === 'string' ? solids.find(solid => solid.id === end) : undefined
  /** Where a line from outside that goes to the middle of a part meets its edge. To a line, as a wall, it takes the shortest way. */
  const edge = (of: Solid, towards: Point): Point => {
    const [x, y] = of.outline && of.titled ? nearest(of.outline, towards) : middle(of), [dx, dy] = [towards[0] - x, towards[1] - y], far = Math.hypot(dx, dy) || 1
    if (of.outline && of.titled) return [x + dx / far * TIP, y + dy / far * TIP]
    if (of.outline) { const on = met(of.outline, [x, y], towards); if (on) return [on[0] + dx / far * TIP, on[1] + dy / far * TIP] }
    const reach = of.round ? of.width / 2 : Math.min(dx ? of.width / 2 * far / Math.abs(dx) : Infinity, dy ? of.height / 2 * far / Math.abs(dy) : Infinity)
    return [x + dx / far * (reach + TIP), y + dy / far * (reach + TIP)]
  }
  /** From middle to middle, or to a place of the other part beside its middle when there are words in the way. */
  const across = (a: Solid, b: Solid): Point[] => {
    const plain = [edge(a, middle(b)), edge(b, middle(a))], isFree = ([p, q]: Point[]) => !written.some(words => crosses(p!, q!, grown(words, 4)))
    if (b.outline || isFree(plain)) return plain
    const [from, [x, y]] = [middle(a), middle(b)], far = Math.hypot(x - from[0], y - from[1]) || 1, turn: Point = [(from[1] - y) / far, (x - from[0]) / far]
    const half = Math.min(...([[b.width, turn[0]], [b.height, turn[1]]] as const).map(([size, part]) => part ? size / 2 / Math.abs(part) : Infinity)), { x: left, y: top, width, height } = grown(b, TIP)
    const ring: Point[] = b.round ? Array.from({ length: 49 }, (_, at): Point => [x + Math.cos(at * Math.PI / 24) * width / 2, y + Math.sin(at * Math.PI / 24) * width / 2]) : [[left, top], [left + width, top], [left + width, top + height], [left, top + height], [left, top]]
    return [0.35, -0.35, 0.6, -0.6, 0.8, -0.8].map((by): Point[] => {
      const aim: Point = [x + turn[0] * half * by, y + turn[1] * half * by]
      return [edge(a, aim), met(ring, aim, from) ?? plain[1]!]
    }).find(isFree) ?? plain
  }
  /** A free end that is meant for a part is at it: where it nearly is, or where its line goes in. */
  const snapped = (point: Point, towards: Point): { at: Point; of?: Solid } => {
    const inside = (rect: Rect, [x, y]: Point) => x > rect.x && x < right(rect) && y > rect.y && y < bottom(rect)
    const into = solids.filter(solid => inside(solid, point) && !inside(solid, towards)).sort((a, b) => a.width * a.height - b.width * b.height)[0]
    if (into) return { at: edge(into, towards), of: into }
    const ends = solids.filter(solid => !inside(solid, towards)).map(solid => {
      const on = solid.round ? edge({ ...solid, width: solid.width - 2 * TIP }, point) : nearest(solid.outline ?? [[solid.x, solid.y], [right(solid), solid.y], [right(solid), bottom(solid)], [solid.x, bottom(solid)], [solid.x, solid.y]], point)
      return { solid, on, away: Math.hypot(on[0] - point[0], on[1] - point[1]) }
    }).filter(({ away }) => away <= short * 0.06).sort((a, b) => a.away - b.away)
    const far = Math.hypot(point[0] - towards[0], point[1] - towards[1]) || 1, on = ([x, y]: Point, by: number): Point => [x + (point[0] - towards[0]) / far * by, y + (point[1] - towards[1]) / far * by]
    if (ends[0]) return { at: on(ends[0].on, -TIP), of: ends[0].solid }
    // It ends short of the part that it goes to.
    const ahead = solids.find(solid => crosses(point, on(point, short * 0.12), solid))
    return ahead ? { at: edge(ahead, towards), of: ahead } : { at: point }
  }
  /** Between two parts: straight across if they are beside or over each other, else from middle to middle. */
  const between = (a: Solid, b: Solid, shift: number): Point[] => {
    for (const axis of [1, 0] as const) {
      const other = axis ? 0 : 1, from = (rect: Rect, of: 0 | 1) => of ? rect.y : rect.x, to = (rect: Rect, of: 0 | 1) => of ? bottom(rect) : right(rect)
      const least = Math.max(from(a, axis), from(b, axis)), most = Math.min(to(a, axis), to(b, axis)), inset = Math.min(6, Math.max(0, most - least) / 2)
      if (most < least || !(to(a, other) < from(b, other) || to(b, other) < from(a, other))) continue
      const on = middle(b)[other] > middle(a)[other] ? 1 : -1, ends = (at: number): Point[] => {
        const end = (of: Solid, side: 1 | -1): Point => {
          const half = (to(of, other) - from(of, other)) / 2, [centre, across] = [middle(of)[other], at - middle(of)[axis]]
          const point = (reach: number): Point => axis ? [reach, at] : [at, reach], outline = of.outline && met(of.outline, point(centre), point(centre + side * (half + 1)))
          return point((outline ? outline[other] : centre + side * (of.round ? Math.sqrt(Math.max(0, half ** 2 - across ** 2)) : half)) + side * TIP)
        }
        return [end(a, on), end(b, -on as 1 | -1)]
      }
      // The middle of the smaller one, or as near to it as no words are in the way.
      const small = to(a, axis) - from(a, axis) < to(b, axis) - from(b, axis) ? a : b, best = within(middle(small)[axis] + shift, least + inset, most - inset)
      const free = [0, 12, -12, 24, -24, 36, -36].map(by => best + by).filter(at => at >= least + inset && at <= most - inset).map(ends).find(([p, q]) => !written.some(words => crosses(p!, q!, grown(words, 2))))
      return free ?? ends(best)
    }
    return across(a, b)
  }
  /** Around what stands between two parts, over it or under it. */
  const around = (a: Solid, b: Solid, over: readonly Solid[], at: Point): Point[] | undefined => {
    const all = [a, b, ...over], near = at[Math.abs(middle(a)[0] - middle(b)[0]) >= Math.abs(middle(a)[1] - middle(b)[1]) ? 1 : 0], wide = Math.abs(middle(a)[0] - middle(b)[0]) >= Math.abs(middle(a)[1] - middle(b)[1])
    const top = Math.min(...all.map(rect => rect.y)) - 34, low = Math.max(...all.map(bottom)) + 34, start = Math.min(...all.map(rect => rect.x)) - 34, end = Math.max(...all.map(right)) + 34
    const bow = (from: Point, to: Point, via: number): Point[] => Array.from({ length: 17 }, (_, at) => {
      const t = at / 16, [p, q, r, s] = [(1 - t) ** 3, 3 * t * (1 - t) ** 2, 3 * t * t * (1 - t), t ** 3] as const
      return wide ? [p * from[0] + q * from[0] + r * to[0] + s * to[0], p * from[1] + (q + r) * via + s * to[1]] : [p * from[0] + (q + r) * via + s * to[0], p * from[1] + q * from[1] + r * to[1] + s * to[1]]
    })
    const ways = (wide ? [[top, top >= frame.y - 20, a.y - TIP, b.y - TIP], [low, low <= bottom(frame) + 20, bottom(a) + TIP, bottom(b) + TIP]] as const : [[end, end <= right(frame) + 20, right(a) + TIP, right(b) + TIP], [start, start >= frame.x - 20, a.x - TIP, b.x - TIP]] as const)
      .filter(([, fits]) => fits).map(([via, , from, to]) => {
        const points = wide ? bow([middle(a)[0], from], [middle(b)[0], to], via) : bow([from, middle(a)[1]], [to, middle(b)[1]], via), axis = wide ? 1 : 0
        // Not through words, and on the side on which it was meant to go.
        const under = written.filter(words => points.some((point, at) => at && crosses(points[at - 1]!, point, grown(words, 3)))).length
        return { points, cost: under * 2 + ((via > middle(a)[axis]) === (near > middle(a)[axis]) ? 0 : 1) }
      }).sort((p, q) => p.cost - q.cost)
    return ways[0]?.points
  }

  const line = (shape: AnswerDrawingShape & { kind: 'line' | 'arrow' }): Part => {
    let a = find(shape.from), b = find(shape.to), points: Point[]
    if (a && b) {
      const pair = [solids.indexOf(a), solids.indexOf(b)].sort((x, y) => x - y).join(), before = joined.get(pair) ?? 0
      joined.set(pair, before + 1)
      points = between(a, b, before ? (before % 2 ? 1 : -1) * Math.ceil(before / 2) * 20 : 0)
    } else {
      const rough = (end: AnswerDrawingEnd, solid: Solid | undefined): Point => solid ? middle(solid) : typeof end === 'string' ? [0, 0] : spot(end)
      const from = rough(shape.from, a), to = rough(shape.to, b), named = { a, b }
      const begin = a ? { at: edge(a, to), of: a } : outside ? { at: from } : snapped(from, to), end = b ? { at: edge(b, from), of: b } : outside ? { at: to } : snapped(to, from)
      points = [begin.at, end.at]; a = begin.of; b = end.of
      const [[x1, y1], [x2, y2]] = points as [Point, Point], steep = Math.abs(y2 - y1), flat = Math.abs(x2 - x1)
      // What is meant to be level is level. The end at a part that was named stays.
      if (!outside && steep < flat * 0.12) points = named.b ? [[x1, y2], [x2, y2]] : [[x1, y1], [x2, y1]]
      else if (!outside && flat < steep * 0.12) points = named.b ? [[x2, y1], [x2, y2]] : [[x1, y1], [x1, y2]]
    }
    if (a && b && a !== b && !outside) {
      const over = solids.filter(solid => solid !== a && solid !== b && !solid.titled && !holds(solid, a!) && !holds(solid, b!) && crosses(points[0]!, points[1]!, grown(solid, 2)))
      if (over.length) points = around(a, b, over, points[0]!) ?? points
    }
    lines.push(points)
    const of: Solid | undefined = shape.id ? { ...boundsOf(points), id: shape.id, round: false, titled: true, outline: points } : undefined
    if (of) solids.push(of)
    return { form: { is: 'line', points, head: shape.kind === 'arrow' }, ...(shape.text && { words: named(shape.text, points, of) }) }
  }
  /** What other parts go to is a thing, as a wall or a lens, with its name at its end. The words of any other line say what goes along there. */
  const named = (text: string, points: readonly Point[], of?: Solid): Words => of ? beside(text, of, ['under', 'over', 'right', 'left']) : along(text, points)
  /** Words at the middle of a line: over it, or to its right if it stands, and always beside it. */
  const along = (text: string, points: readonly Point[]): Words => {
    const at = (t: number): readonly [Point, Point] => {
      const place = t * (points.length - 1), index = Math.min(Math.floor(place), points.length - 2), [p, q] = [points[index]!, points[index + 1]!], far = Math.hypot(q[0] - p[0], q[1] - p[1]) || 1
      const turn: Point = [-(q[1] - p[1]) / far, (q[0] - p[0]) / far], up = Math.abs(turn[1]) > 0.35 ? -Math.sign(turn[1]) : Math.sign(turn[0])
      return [[p[0] + (q[0] - p[0]) * (place - index), p[1] + (q[1] - p[1]) * (place - index)], [turn[0] * up, turn[1] * up]]
    }
    const length = points.reduce((sum, [x, y], index) => index ? sum + Math.hypot(x - points[index - 1]![0], y - points[index - 1]![1]) : 0, 0)
    // Words that are wider than their line read better in more rows, then in smaller letters, and then over what the line joins.
    const places: (Rect & { rows: string[]; letters: number; align: 'middle' | 'left' | 'right'; last: number })[] = []
    for (const [letters, away] of [[size, 0], [size * 0.84, 0], [size, 1], [size, 2], [size, 3], [size, 4], [size, 5]] as const) for (const most of [1, 2, 3]) {
      const { rows, width } = fold(text, letters, most), height = heightOf(rows, letters)
      if (rows.length < most) continue
      for (const t of away ? [0.5] : [0.5, 0.35, 0.65]) for (const side of [1, -1]) {
        const [[x, y], [nx, ny]] = at(t), off = width / 2 * Math.abs(nx) + height / 2 * Math.abs(ny) + NEAR + away * size * 0.6, stands = Math.abs(nx) > 0.9, wide = !stands && width * Math.abs(ny) > length + 24
        places.push({ ...inFrame({ x: x + nx * off * side - width / 2, y: y + ny * off * side - height / 2, width, height }), rows, letters, align: stands ? nx * side > 0 ? 'left' : 'right' : 'middle', last: wide ? 2 : away ? 1 : 0 })
      }
    }
    const place = best(places.sort((a, b) => a.last - b.last))
    return write(stand(place.rows, place.letters, place, place.align))
  }

  const label = (shape: AnswerDrawingShape & { kind: 'label' }): Part => {
    const { text } = shape, [x, y] = spot(shape), one = widthOf(text, size), start: Rect = { x, y: y - size * 0.6, width: one, height: size }
    const [cx, cy] = [Math.min(x + one / 2, right(frame)), y - size * 0.1]
    // A name that was put into a part, or at it, belongs to it.
    const inside = solids.filter(solid => !solid.titled && cx > solid.x && cx < right(solid) && cy > solid.y && cy < bottom(solid)).sort((a, b) => a.width * a.height - b.width * b.height)[0]
    if (inside && !outside) {
      const room = inside.round ? grown(inside, -inside.width * 0.13) : grown(inside, -PAD + 2)
      for (const most of [1, 2, 3]) {
        const { rows, width } = fold(text, size, most), height = heightOf(rows, size), rect = { x: middle(inside)[0] - width / 2, y: middle(inside)[1] - height / 2, width, height }
        if (rows.length >= most && width <= room.width && height <= room.height && !cost(rect, grown(rect, 1))) return { words: write(stand(rows, size, rect)) }
      }
    }
    const near = solids.map(solid => ({ solid, dx: Math.max(solid.x - right(start), 0, start.x - right(solid)), dy: Math.max(solid.y - bottom(start), 0, start.y - bottom(solid)) }))
      .filter(({ solid, dx, dy }) => Math.hypot(dx, dy) <= short * 0.08 && !holds(solid, start)).sort((a, b) => Math.hypot(a.dx, a.dy) - Math.hypot(b.dx, b.dy))[0]
    if (near && !outside) {
      const { solid, dx } = near, first: Side = dx > 0 ? (start.x > solid.x ? 'right' : 'left') : cy < middle(solid)[1] ? 'over' : 'under'
      return { words: beside(text, solid, [first, ...(['under', 'over', 'right', 'left'] as const).filter(side => side !== first)]) }
    }
    const centred = Math.abs(cx - area.width / 2) < area.width * 0.06, rows = [1, 2, 3].map(most => fold(text, size, most)).find(({ width }) => width <= right(frame) - Math.max(frame.x, Math.min(x, area.width * 0.5))) ?? fold(text, size, 3)
    const width = rows.width, height = heightOf(rows.rows, size), home = inFrame({ x: centred ? (area.width - width) / 2 : x, y: start.y, width, height })
    const places = [home]
    for (let by = 1; by <= 6; by++) for (const [dx, dy] of [[0, -1], [0, 1], [1, 0], [-1, 0], [1, -1], [-1, -1], [1, 1], [-1, 1]] as const) places.push(inFrame({ ...home, x: home.x + dx * by * size * 0.5, y: home.y + dy * by * size * 0.5 }))
    const place = best(places)
    return { words: write(stand(rows.rows, size, place, centred ? 'middle' : 'left')) }
  }

  return drawing.shapes.map((shape): Part => {
    if (shape.kind === 'box' || shape.kind === 'circle') return solid(shape)
    if (shape.kind === 'line' || shape.kind === 'arrow') return line(shape)
    if (shape.kind === 'label') return label(shape)
    const { points, closed } = bend(shape.points.map(spot)), rect = boundsOf(points)
    if (!closed) lines.push(points)
    // What closes is a thing with its name at it, as a lens, and what does not is a way.
    const of: Solid | undefined = closed || shape.id ? { ...rect, ...(shape.id && { id: shape.id }), round: false, titled: !closed, outline: points } : undefined
    if (of) solids.push(of)
    return { form: { is: 'curve', points, closed }, ...(shape.text && { words: named(shape.text, points, of) }) }
  })
}
const boundsOf = (points: readonly Point[]): Rect => {
  const [xs, ys] = [points.map(([x]) => x), points.map(([, y]) => y)], [x, y] = [Math.min(...xs), Math.min(...ys)]
  return { x, y, width: Math.max(...xs) - x, height: Math.max(...ys) - y }
}

/** A smooth line through the points. One that comes back to where it began goes on smoothly there. */
function bend(points: readonly Point[]): { points: Point[]; closed: boolean } {
  const all = boundsOf(points), [first, last] = [points[0]!, points.at(-1)!], closed = points.length > 3 && Math.hypot(first[0] - last[0], first[1] - last[1]) <= Math.hypot(all.width, all.height) * 0.06
  if (points.length < 3) return { points: [...points], closed }
  const ring = closed ? points.slice(0, -1) : points, count = ring.length, of = (at: number) => closed ? ring[(at + count) % count]! : ring[Math.min(Math.max(at, 0), count - 1)]!, out: Point[] = [ring[0]!]
  for (let at = 0; at < (closed ? count : count - 1); at++) {
    const [p0, p1, p2, p3] = [of(at - 1), of(at), of(at + 1), of(at + 2)]
    for (let step = 1; step <= 8; step++) {
      const t = step / 8, on = (axis: 0 | 1) => 0.5 * (2 * p1[axis] + (p2[axis] - p0[axis]) * t + (2 * p0[axis] - 5 * p1[axis] + 4 * p2[axis] - p3[axis]) * t * t + (3 * p1[axis] - p0[axis] - 3 * p2[axis] + p3[axis]) * t ** 3)
      out.push([on(0), on(1)])
    }
  }
  return { points: out, closed }
}
