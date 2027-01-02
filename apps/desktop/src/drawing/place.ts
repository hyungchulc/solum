import type { AnswerDrawing, AnswerDrawingEnd, AnswerDrawingPoint, AnswerDrawingShape } from '../../../../packages/core/src/capture/answerDrawing'
import { outlinesOf, type DrawingColor } from '../../../../packages/core/src/capture/drawingLines'
import { ICONS } from './icons'
import { widthOf, type Point } from './letters'
import { Sheet, type Rect } from './sheet'

/**
 * Settles where everything of a drawn answer stands. What a model draws stands where it says, because parts lie in and at each other, as
 * the plates of a battery in its liquid. But it does not know how wide its words are. So it only says what belongs to what: a line that
 * goes to a part ends at its edge, and each name is put where it is free, into its part or beside it with a thin line.
 *
 * The forms come one by one while somebody looks, and nothing that is there moves. The words need to know all of them, so they are settled
 * when the model has written the last one. That is long before the hand is there.
 *
 * All is in units of the area: of the card, or of the picture as it is shown.
 */
export interface Area { width: number; height: number }
export interface Row { text: string; x: number; y: number }
/** `x` and `y` of a row are the left top of its letters, which are `size` high. Without a colour they have that of writing. */
export interface Words { rows: Row[]; size: number; color?: DrawingColor }
/** A line of `lines` that ends where it began is closed. An area is not seen outside of what it fills (`of`). */
export type Form =
  | { is: 'box'; x: number; y: number; width: number; height: number }
  | { is: 'area'; x: number; y: number; width: number; height: number; of?: Point[][] }
  | { is: 'circle'; x: number; y: number; r: number }
  | { is: 'lines'; lines: Point[][]; small?: true }
  | { is: 'line'; points: Point[]; head: boolean; dashed?: true }
  | { is: 'dots'; points: Point[]; r: number; sign?: string; size: number }
/** `pointer` goes from the words to what they name. */
export interface Part { form?: Form; color?: DrawingColor; words?: Words; pointer?: Point[] }

/** What a line can go to and a name belongs to. */
interface Solid extends Rect { index: number; id?: string; round: boolean; area?: true; outlines?: readonly (readonly Point[])[]; open?: boolean }
type Align = 'middle' | 'left' | 'right'
interface Folded { rows: string[]; width: number; height: number; letters: number }
interface Place extends Folded { x: number; y: number; align: Align; pointer?: Point[] }

/** From the middle of one row to the next, in letters. */
const ROW = 1.16
/** Of words to the edge of the part that they stand in, and to what they stand beside. */
const PAD = 7, NEAR = 7
/** Of the tip of an arrow to its part, and of its other end. */
const TIP = 5, START = 2
/** From a line to a second one between the same parts, and of a line to what it goes around. */
const BESIDE = 16, AROUND = 20
/** Parts that are nearly in a row, or nearly as large, are meant to be so. In hundredths of the width. */
const ALIKE = 1.3
const within = (value: number, from: number, to: number) => Math.min(Math.max(value, from), Math.max(from, to))
const right = (rect: Rect) => rect.x + rect.width, bottom = (rect: Rect) => rect.y + rect.height
const middle = (rect: Rect): Point => [rect.x + rect.width / 2, rect.y + rect.height / 2]
const grown = (rect: Rect, by: number): Rect => ({ x: rect.x - by, y: rect.y - by, width: rect.width + 2 * by, height: rect.height + 2 * by })
const holds = (outer: Rect, [x, y]: Point) => x > outer.x && y > outer.y && x < right(outer) && y < bottom(outer)
const far = ([x1, y1]: Point, [x2, y2]: Point) => Math.hypot(x2 - x1, y2 - y1)
export const isClosed = (line: readonly Point[]) => line.length > 3 && far(line[0]!, line.at(-1)!) < 0.5
export const boundsOf = (points: readonly Point[]): Rect => {
  const [xs, ys] = [points.map(([x]) => x), points.map(([, y]) => y)], [x, y] = [Math.min(...xs), Math.min(...ys)]
  return { x, y, width: Math.max(...xs) - x, height: Math.max(...ys) - y }
}

/** The words in at most `most` rows, so that the longest is as short as it can be. */
function fold(text: string, letters: number, most: number): Folded {
  // A text without spaces, as in Chinese and Japanese, can go on in the next row after any of its letters.
  const spaced = text.includes(' '), words = spaced ? text.split(' ') : /[\u2e80-\u9fff]/.test(text) ? [...text] : [text], join = spaced ? ' ' : ''
  let best = { rows: [text], width: widthOf(text, letters) }
  const split = (from: number, left: number, rows: string[]) => {
    if (left === 1 || from === words.length - 1) {
      const all = [...rows, words.slice(from).join(join)], width = Math.max(...all.map(row => widthOf(row, letters)))
      if (width < best.width - letters / 2) best = { rows: all, width }
      return
    }
    for (let to = from + 1; to < words.length; to++) split(to, left - 1, [...rows, words.slice(from, to).join(join)])
  }
  if (words.length <= 14) for (let rows = 2; rows <= Math.min(most, words.length); rows++) split(0, rows, [])
  return { ...best, letters, height: (1 + (best.rows.length - 1) * ROW) * letters }
}
/** The ways to write a text, the one that is read best first. */
const waysTo = (text: string, size: number, letters: readonly number[] = [1, 0.84]): Folded[] =>
  letters.flatMap(part => [1, 2, 3].map(most => ({ most, way: fold(text, size * part, most) })).filter(({ most, way }) => way.rows.length === most).map(({ way }) => way))
const written = ({ rows, letters, x, y, width, align }: Place, color?: DrawingColor): Words => ({
  size: letters, ...(color && { color }), rows: rows.map((text, index) => ({ text, y: y + index * ROW * letters, x: x + (align === 'left' ? 0 : (width - widthOf(text, letters)) * (align === 'right' ? 1 : 0.5)) })),
})

/** Where the line from `a` to `b` leaves the outlines for the last time. */
function met(outlines: readonly (readonly Point[])[], a: Point, b: Point): Point | undefined {
  let last = -1
  const [dx, dy] = [b[0] - a[0], b[1] - a[1]]
  for (const outline of outlines) for (let at = 1; at < outline.length; at++) {
    const [px, py] = outline[at - 1]!, [ex, ey] = [outline[at]![0] - px, outline[at]![1] - py], cross = dx * ey - dy * ex
    if (!cross) continue
    const t = ((px - a[0]) * ey - (py - a[1]) * ex) / cross, u = ((px - a[0]) * dy - (py - a[1]) * dx) / cross
    if (t >= 0 && t <= 1 && u >= 0 && u <= 1) last = Math.max(last, t)
  }
  return last < 0 ? undefined : [a[0] + dx * last, a[1] + dy * last]
}
/** The point of the outlines that is next to this one. */
function nearest(outlines: readonly (readonly Point[])[], [x, y]: Point): Point {
  let found: Point = outlines[0]![0]!, least = Infinity
  for (const outline of outlines) for (let at = 1; at < outline.length; at++) {
    const [px, py] = outline[at - 1]!, [dx, dy] = [outline[at]![0] - px, outline[at]![1] - py], t = within(((x - px) * dx + (y - py) * dy) / (dx * dx + dy * dy || 1), 0, 1), on: Point = [px + dx * t, py + dy * t], away = far(on, [x, y])
    if (away < least) { found = on; least = away }
  }
  return found
}

/** Whether the line from `a` to `b` goes through the rectangle. */
function crosses(a: Point, b: Point, rect: Rect): boolean {
  let from = 0, to = 1
  const [dx, dy] = [b[0] - a[0], b[1] - a[1]]
  for (const [step, room] of [[-dx, a[0] - rect.x], [dx, right(rect) - a[0]], [-dy, a[1] - rect.y], [dy, bottom(rect) - a[1]]] as const) {
    if (!step) { if (room < 0) return false; continue }
    if (step < 0) from = Math.max(from, room / step); else to = Math.min(to, room / step)
  }
  return from < to
}

/** A smooth line through the points. One that comes back to where it began goes on smoothly there. */
function bend(points: readonly Point[]): Point[] {
  const all = boundsOf(points), closed = points.length > 3 && far(points[0]!, points.at(-1)!) <= Math.hypot(all.width, all.height) * 0.06
  if (points.length < 3) return [...points]
  const ring = closed ? points.slice(0, -1) : points, count = ring.length, of = (at: number) => closed ? ring[(at + count) % count]! : ring[within(at, 0, count - 1)]!, out: Point[] = [ring[0]!]
  for (let at = 0; at < (closed ? count : count - 1); at++) {
    const [p0, p1, p2, p3] = [of(at - 1), of(at), of(at + 1), of(at + 2)]
    for (let step = 1; step <= 8; step++) {
      const t = step / 8, on = (axis: 0 | 1) => 0.5 * (2 * p1[axis] + (p2[axis] - p0[axis]) * t + (2 * p0[axis] - 5 * p1[axis] + 4 * p2[axis] - p3[axis]) * t * t + (3 * p1[axis] - p0[axis] - 3 * p2[axis] + p3[axis]) * t ** 3)
      out.push([on(0), on(1)])
    }
  }
  return out
}
/** A way around, with the corners that a hand makes. */
function rounded(points: readonly Point[], by = 11): Point[] {
  return points.flatMap((corner, at): Point[] => {
    const before = points[at - 1], after = points[at + 1]
    if (!before || !after) return [corner]
    const cut = (to: Point): Point => { const length = far(corner, to) || 1, part = Math.min(by, length / 2) / length; return [corner[0] + (to[0] - corner[0]) * part, corner[1] + (to[1] - corner[1]) * part] }, [p, q] = [cut(before), cut(after)]
    return [0, 0.25, 0.5, 0.75, 1].map((t): Point => [(1 - t) ** 2 * p[0] + 2 * t * (1 - t) * corner[0] + t * t * q[0], (1 - t) ** 2 * p[1] + 2 * t * (1 - t) * corner[1] + t * t * q[1]])
  })
}

/** The lines of a picture in a square of 24. */
function linesOf(icon: string): Point[][] {
  return (ICONS[icon] ?? []).flatMap(([tag, all]): Point[][] => {
    const n = (name: string) => Number(all[name] ?? 0), round = (x: number, y: number, rx: number, ry: number): Point[] => Array.from({ length: 33 }, (_, at): Point => [x + rx * Math.cos(at * Math.PI / 16 - 1.8), y + ry * Math.sin(at * Math.PI / 16 - 1.8)])
    if (tag === 'circle') return [round(n('cx'), n('cy'), n('r'), n('r'))]
    if (tag === 'ellipse') return [round(n('cx'), n('cy'), n('rx'), n('ry'))]
    if (tag === 'line') return [[[n('x1'), n('y1')], [n('x2'), n('y2')]]]
    if (tag === 'rect') {
      const [x, y, width, height] = [n('x'), n('y'), n('width'), n('height')], r = Math.min(n('rx') || n('ry'), width / 2, height / 2)
      return [...outlinesOf(`M${x + r} ${y}H${x + width - r}A${r} ${r} 0 0 1 ${x + width} ${y + r}V${y + height - r}A${r} ${r} 0 0 1 ${x + width - r} ${y + height}H${x + r}A${r} ${r} 0 0 1 ${x} ${y + height - r}V${y + r}A${r} ${r} 0 0 1 ${x + r} ${y}Z`) ?? []].map(line => [...line])
    }
    return (outlinesOf(tag === 'path' ? String(all.d) : 'M' + String(all.points)) ?? []).map(line => [...line])
  })
}

/** What is left free around the drawing on a card, so that names have room there. */
const EDGE = { x: 16, y: 24 }
/** How large the card of a drawing is. */
export const cardOf = ({ height = 1 }: AnswerDrawing, width: number): Area => ({ width, height: Math.round((width - 2 * EDGE.x) * height + 2 * EDGE.y) })

/** The drawing with its lines, and with its words as soon as all of it is there, where they belong and nothing that is `covered` hides them. */
export function arrange(drawing: AnswerDrawing, area: Area, size: number, covered: readonly Rect[] = []): Part[] {
  const { shapes } = drawing, onPicture = drawing.place === 'picture', solids: Solid[] = []
  const space: Rect = onPicture ? { x: 0, y: 0, ...area } : { x: EDGE.x, y: EDGE.y, width: area.width - 2 * EDGE.x, height: area.height - 2 * EDGE.y }, short = Math.min(space.width, space.height), unit = space.width / 100
  const spot = ({ x, y }: AnswerDrawingPoint): Point => [space.x + x * space.width, space.y + y * space.height]

  /** What is nearly as large as other parts is as large, and where it is nearly in a row with them, or nearly as far from the last as that is from the one before, it is so. */
  const alike = (rect: Rect): Rect => {
    const same = solids.filter(solid => !solid.outlines && Math.abs(solid.width - rect.width) <= ALIKE * unit && Math.abs(solid.height - rect.height) <= ALIKE * unit)
    if (onPicture || !same.length) return rect
    const { width, height } = same[0]!, at = middle(rect), all = same.map(middle), near = (value: number, others: readonly number[]) => others.filter(other => Math.abs(other - value) <= ALIKE * unit).sort((a, b) => Math.abs(a - value) - Math.abs(b - value))[0]
    const on = (axis: 0 | 1): number => {
      const row = all.filter(other => Math.abs(other[1 - axis]! - at[1 - axis]!) <= ALIKE * unit).map(other => other[axis]), next = row.length > 1 ? 2 * row.at(-1)! - row.at(-2)! : undefined
      return near(at[axis], all.map(other => other[axis])) ?? (next !== undefined && Math.abs(next - at[axis]) <= 2 * ALIKE * unit ? next : at[axis])
    }
    return { x: on(0) - width / 2, y: on(1) - height / 2, width, height }
  }
  /** What an area is in, which is the part before it that it fills at least to a large part. */
  const filled = (rect: Rect): Point[][] | undefined => {
    const shared = (of: Rect) => Math.max(0, Math.min(right(of), right(rect)) - Math.max(of.x, rect.x)) * Math.max(0, Math.min(bottom(of), bottom(rect)) - Math.max(of.y, rect.y))
    const found = solids.findLast(solid => !solid.open && !solid.area && holds(solid, middle(rect)) && shared(solid) > rect.width * rect.height * 0.6)
    return found && edgesOf(found)
  }
  const add = (shape: AnswerDrawingShape, index: number, rect: Rect, more: Partial<Solid> = {}) => { solids.push({ ...rect, index, round: false, ...('id' in shape && shape.id && { id: shape.id }), ...more }) }

  const find = (end: AnswerDrawingEnd) => typeof end === 'string' ? solids.find(solid => solid.id === end) : undefined
  /** Where a line that comes from `towards` meets the edge of a part, `gap` before it. */
  const edge = (of: Solid, towards: Point, gap: number): Point => {
    const on = of.outlines && (of.open ? nearest(of.outlines, towards) : met(of.outlines, middle(of), towards) ?? nearest(of.outlines, towards))
    // Straight down, up or to the side, where the line comes from there.
    const from: Point = on ?? [holds({ ...of, y: -1e6, height: 2e6 }, towards) ? towards[0] : middle(of)[0], holds({ ...of, x: -1e6, width: 2e6 }, towards) ? towards[1] : middle(of)[1]]
    const [dx, dy] = [towards[0] - from[0], towards[1] - from[1]], length = Math.hypot(dx, dy) || 1
    if (on) return [on[0] + dx / length * gap, on[1] + dy / length * gap]
    if (!of.round) { const reach = Math.min(dx ? (dx > 0 ? right(of) - from[0] : from[0] - of.x) * length / Math.abs(dx) : Infinity, dy ? (dy > 0 ? bottom(of) - from[1] : from[1] - of.y) * length / Math.abs(dy) : Infinity); return [from[0] + dx / length * (reach + gap), from[1] + dy / length * (reach + gap)] }
    const [x, y] = middle(of), [px, py] = [from[0] - x, from[1] - y], along = (px * dx + py * dy) / length, reach = Math.sqrt(Math.max(0, along ** 2 - px ** 2 - py ** 2 + (of.width / 2) ** 2)) - along
    return [from[0] + dx / length * (reach + gap), from[1] + dy / length * (reach + gap)]
  }
  /** Between two parts: straight across where they are beside or over each other, else from middle to middle. */
  const aims = (a: Solid, b: Solid): [Point, Point] => {
    for (const axis of [1, 0] as const) {
      const low = (rect: Rect) => axis ? rect.y : rect.x, high = (rect: Rect) => axis ? bottom(rect) : right(rect), least = Math.max(low(a), low(b)), most = Math.min(high(a), high(b))
      if (most - least < 4) continue
      const small = high(a) - low(a) < high(b) - low(b) ? a : b, on = within(middle(small)[axis], least + 3, most - 3), at = (rect: Rect): Point => axis ? [middle(rect)[0], on] : [on, middle(rect)[1]]
      return [at(a), at(b)]
    }
    return [middle(a), middle(b)]
  }
  /** The corners of a way around the parts between these two, over, under or beside them, where it is shortest. */
  const around = (a: Solid, b: Solid, [p, q]: readonly [Point, Point]): Point[] => {
    const between = solids.filter(solid => solid !== a && solid !== b && !solid.open && !solid.area && !holds(solid, middle(a)) && !holds(solid, middle(b)) && !holds(a, middle(solid)) && !holds(b, middle(solid)) && crosses(p, q, grown(solid, -4)))
    if (!between.length) return []
    const along = Math.abs(q[0] - p[0]) >= Math.abs(q[1] - p[1]) ? 0 : 1, all = [a, b, ...between], low = Math.min(...all.map(solid => along ? solid.x : solid.y)) - AROUND, high = Math.max(...all.map(solid => along ? right(solid) : bottom(solid))) + AROUND
    const by = [low, high].filter(at => at > 4 && at < (along ? area.width : area.height) - 4).sort((one, two) => Math.abs(one - p[1 - along]!) - Math.abs(two - p[1 - along]!))[0]
    return by === undefined ? [] : [a, b].map(solid => along ? [by, middle(solid)[1]] : [middle(solid)[0], by])
  }
  const joined = new Map<string, number>()
  /** Two parts that are joined already have the next line beside the first. */
  const beside = (a: Solid, b: Solid, [p, q]: readonly [Point, Point]): [Point, Point] => {
    const key = [a.index, b.index].sort((one, two) => one - two).join(' '), count = joined.get(key) ?? 0, length = (far(p, q) || 1) * (a.index < b.index ? 1 : -1), turn: Point = [(q[1] - p[1]) / length, (p[0] - q[0]) / length]
    joined.set(key, count + 1)
    const room = Math.min(...[a, b].map(solid => Math.abs(turn[0]) * solid.width / 2 + Math.abs(turn[1]) * solid.height / 2)) - 4, by = Math.min(BESIDE * Math.ceil(count / 2), room) * (count % 2 ? 1 : -1)
    const moved = ([x, y]: Point): Point => [x + turn[0] * by, y + turn[1] * by]
    return [moved(p), moved(q)]
  }
  const way = (shape: AnswerDrawingShape & { kind: 'line' | 'arrow' }): Point[] => {
    const [a, b] = [find(shape.from), find(shape.to)], at = (end: AnswerDrawingEnd, solid?: Solid): Point => solid ? middle(solid) : typeof end === 'string' ? [0, 0] : spot(end)
    const straight = a && b && !shape.via ? beside(a, b, aims(a, b)) : undefined, corners = a && b && straight ? around(a, b, straight) : (shape.via ?? []).map(spot), ends = straight && !corners.length ? straight : [at(shape.from, a), at(shape.to, b)] as const
    const all = [ends[0], ...corners, ends[1]], [start, tip] = shape.kind === 'arrow' ? [START, TIP] : [0, 0]
    if (a) all[0] = edge(a, corners[0] ?? ends[1], start)
    if (b) all[all.length - 1] = edge(b, corners.at(-1) ?? ends[0], tip)
    return all.length > 2 ? rounded(all) : all
  }

  const sign = size * 0.68
  const parts = shapes.map((shape, index): Part => {
    const color = shape.color && { color: shape.color }
    if (shape.kind === 'label') return {}
    if (shape.kind === 'line' || shape.kind === 'arrow') {
      const points = way(shape)
      if (shape.id) add(shape, index, boundsOf(points), { outlines: [points], open: true })
      return { ...color, form: { is: 'line', points, head: shape.kind === 'arrow', ...(shape.dashed && { dashed: true }) } }
    }
    if (shape.kind === 'box') {
      const [x, y] = spot(shape), rect = alike({ x, y, width: shape.width * space.width, height: shape.height * space.height })
      add(shape, index, rect)
      return { ...color, form: { is: 'box', ...rect } }
    }
    if (shape.kind === 'area') {
      const [x, y] = spot(shape), rect = { x, y, width: shape.width * space.width, height: shape.height * space.height }, of = filled(rect)
      add(shape, index, rect, { area: true })
      return { ...color, form: { is: 'area', ...rect, ...(of && { of }) } }
    }
    if (shape.kind === 'circle') {
      const [cx, cy] = spot(shape), r = shape.r * short, rect = alike({ x: cx - r, y: cy - r, width: 2 * r, height: 2 * r }), [x, y] = middle(rect)
      add(shape, index, rect, { round: true })
      return { ...color, form: { is: 'circle', x, y, r: rect.width / 2 } }
    }
    if (shape.kind === 'icon') {
      const at = spot(shape), high = shape.size * short, all = linesOf(shape.icon), own = boundsOf(all.flat()), rect = alike({ x: at[0] - own.width / 48 * high, y: at[1] - own.height / 48 * high, width: own.width / 24 * high, height: own.height / 24 * high }), by = high / 24
      const lines = all.map(line => line.map(([x, y]): Point => [rect.x + (x - own.x) * by, rect.y + (y - own.y) * by]))
      add(shape, index, rect)
      return { ...color, form: { is: 'lines', lines, small: true } }
    }
    if (shape.kind === 'dots') {
      const points = shape.points.map(spot), wide = shape.text ? widthOf(shape.text, sign) : 0, r = shape.text ? Math.max(sign * 0.72, wide / 2 + 3.5) : Math.max(3.6, unit * 0.75)
      if (shape.id) add(shape, index, grown(boundsOf(points), r))
      return { ...color, form: { is: 'dots', points, r, size: sign, ...(shape.text && { sign: shape.text }) } }
    }
    const lines = shape.kind === 'curve' ? [bend(shape.points.map(spot))] : shape.kind === 'shape' ? shape.lines.map(line => line.map(spot)) : []
    add(shape, index, boundsOf(lines.flat()), { outlines: lines, open: !lines.some(isClosed) })
    return { ...color, form: { is: 'lines', lines } }
  })
  // The words stand where they are free of everything, so they wait for the last part.
  return drawing.open ? parts : named(drawing, parts, solids, area, size, spot, covered)
}

const boundsIn = (form: Form): Rect => form.is === 'circle' ? { x: form.x - form.r, y: form.y - form.r, width: 2 * form.r, height: 2 * form.r } : form.is === 'lines' ? boundsOf(form.lines.flat()) : form.is === 'line' || form.is === 'dots' ? boundsOf(form.points) : form
/**
 * Which part lies over which, from the lowest. Each lies over those before it, as on paper. But what is drawn around things that are there
 * already, as a housing around its parts, lies under them.
 */
export function layersOf(parts: readonly Part[]): number[] {
  const order: number[] = [], all = parts.map(({ form }) => form && boundsIn(form))
  parts.forEach(({ form }, index) => {
    const own = form && form.is !== 'line' && form.is !== 'dots' ? all[index]! : undefined, room = own && grown(own, 3)
    const first = room ? order.findIndex(other => { const rect = all[other]; return rect && rect.x >= room.x && rect.y >= room.y && right(rect) <= right(room) && bottom(rect) <= bottom(room) && (parts[other]!.form!.is === 'area' || rect.width * rect.height < own.width * own.height * 0.85) }) : -1
    order.splice(first < 0 ? order.length : first, 0, index)
  })
  return order
}

interface Found extends Place { cost: number }
/** What a name belongs to, and so what it may stand near. */
interface Named { index: number; text: string; shape: AnswerDrawingShape; solid: Solid }
const SIDES = ['below', 'above', 'right', 'left'] as const
/** Words that cost more than this lie on something, and then they stand elsewhere with a line to what they name. */
const TOO_MUCH = 5
const NONE: Found = { rows: [], width: 0, height: 0, letters: 0, x: 0, y: 0, align: 'middle', cost: Infinity }
const least = (places: Iterable<Found>) => { let found = NONE; for (const place of places) if (place.cost < found.cost) found = place; return found }

/** The names of the parts and what goes along the lines, each where it is free. */
function named({ shapes, place }: AnswerDrawing, parts: Part[], solids: readonly Solid[], area: Area, size: number, spot: (point: AnswerDrawingPoint) => Point, covered: readonly Rect[]): Part[] {
  const sheet = new Sheet(area), frame = grown({ x: 0, y: 0, ...area }, -10), all = [...parts], of = (index: number) => solids.find(solid => solid.index === index), onPicture = place === 'picture'
  for (const index of layersOf(parts)) {
    const { form } = parts[index]!
    if (!form) continue
    if (form.is === 'line') {
      sheet.draw(form.points)
      if (form.head) { const [x, y] = form.points.at(-1)!; sheet.fill({ x: x - 6, y: y - 6, width: 12, height: 12 }) }
      continue
    }
    if (form.is === 'dots') { for (const [x, y] of form.points) sheet.fill({ x: x - form.r, y: y - form.r, width: 2 * form.r, height: 2 * form.r }); continue }
    const rect = of(index)!, lines = form.is === 'lines' ? form.lines : edgesOf(rect)
    if (form.is === 'area') { sheet.tint(lines, index, form.of); continue }
    // What stands on the picture can be seen through.
    if (form.is === 'lines' && form.small) sheet.ground([ringOf(rect)], index)
    else if (!onPicture) sheet.ground(lines.filter(isClosed), index)
    lines.forEach(line => sheet.draw(line))
  }
  covered.forEach(rect => sheet.write(rect))

  const inFrame = (rect: Rect) => ({ x: within(rect.x, frame.x, right(frame) - rect.width), y: within(rect.y, frame.y, bottom(frame) - rect.height) })
  const write = (index: number, found: Place) => {
    const color = shapes[index]!.kind === 'line' || shapes[index]!.kind === 'arrow' || shapes[index]!.kind === 'label' ? shapes[index]!.color : undefined
    all[index] = { ...all[index], words: written(found, color), ...(found.pointer && { pointer: found.pointer }) }
    for (const row of all[index]!.words!.rows) sheet.write({ x: row.x, y: row.y, width: widthOf(row.text, found.letters), height: found.letters })
    if (found.pointer) sheet.draw(found.pointer)
  }
  /** The parts around this point. Words of what is in them may stand in them too. */
  const around = (point: Point, index: number) => new Set(solids.filter(solid => solid.index !== index && !solid.open && holds(solid, point)).map(solid => solid.index))

  const isHolder = (rect: Solid) => solids.some(solid => solid.index !== rect.index && !solid.open && solid.width * solid.height < rect.width * rect.height * 0.64 && holds(rect, middle(solid)))
  /** Where the words of these parts stand in them, all in the same place of their part. What holds other parts has its name at its top. */
  const inside = (group: readonly Named[], letters: readonly number[], isFree = (at: Rect, index: number) => sheet.isIn(at, index)): Place[] | undefined => {
    const rooms = group.map(({ solid }) => solid.round ? grown(solid, -solid.width * 0.1) : grown(solid, -PAD)), atTop = group.some(({ solid }) => isHolder(solid))
    for (const part of letters) {
      const ways = group.map(({ text }, at) => waysTo(text, size, [part]).find(way => way.width <= rooms[at]!.width && way.height <= rooms[at]!.height))
      if (!ways.every(way => way !== undefined)) continue
      const [dx, dy] = [Math.min(...ways.map((way, at) => rooms[at]!.width - way.width)) / 2, Math.min(...ways.map((way, at) => rooms[at]!.height - way.height)) / 2], steps = (reach: number, by: number) => [0, ...Array.from({ length: Math.floor(reach / by) }, (_, at) => [(at + 1) * by, -(at + 1) * by]).flat()]
      const offsets = steps(dy, 5).flatMap(down => steps(dx, 6).map(aside => ({ aside, down, far: (atTop ? down + dy : Math.abs(down)) + Math.abs(aside) * 0.7 }))).sort((a, b) => a.far - b.far)
      const at = (way: Folded, room: Rect, { aside, down }: { aside: number; down: number }): Place => ({ ...way, align: 'middle', x: room.x + (room.width - way.width) / 2 + aside, y: room.y + (room.height - way.height) / 2 + down })
      const found = offsets.find(offset => ways.every((way, index) => isFree(grown(at(way, rooms[index]!, offset), 2), group[index]!.index)))
      if (found) return ways.map((way, index) => at(way, rooms[index]!, found))
    }
    return undefined
  }
  /** In the middle of one side of its part. */
  const beside = ({ index, text, solid }: Named, side: typeof SIDES[number]): Found => {
    const [x, y] = middle(solid), holders = around([x, y], index), edge = solid.outlines && edgeOf(solid)
    /** How far the part itself goes to this side where the words are, and not only its widest place. */
    const reach = (axis: 0 | 1, half: number, most: boolean, all: number) => {
      const there = edge?.filter(point => Math.abs(point[1 - axis]! - (axis ? x : y)) <= half).map(point => point[axis])
      return there?.length ? most ? Math.max(...there) : Math.min(...there) : all
    }
    return least(waysTo(text, size, [0.94]).map(way => {
      const [w, h] = [way.width / 2, way.height / 2], home = side === 'below' ? [x - w, reach(1, w, true, bottom(solid)) + NEAR - 1] : side === 'above' ? [x - w, reach(1, w, false, solid.y) - NEAR - way.height] : side === 'right' ? [reach(0, h + 4, true, right(solid)) + NEAR + 1, y - h] : [reach(0, h + 4, false, solid.x) - NEAR - 1 - way.width, y - h]
      const at = { ...way, ...inFrame({ x: home[0]!, y: home[1]!, width: way.width, height: way.height }) }
      return { ...at, align: side === 'right' ? 'left' as const : side === 'left' ? 'right' as const : 'middle' as const, cost: sheet.cost(grown(at, 1), index, holders) + SIDES.indexOf(side) * 0.4 + way.rows.length * 0.8 + far([home[0]!, home[1]!], [at.x, at.y]) * 0.12 }
    }))
  }
  /** Anywhere near, and with a thin line to what it names when it is not right beside it. */
  const pointed = (index: number, text: string, target: readonly Point[], into: number, near = 18): Found => {
    const points = target.length > 48 ? target.filter((_, at) => at % Math.ceil(target.length / 48) === 0) : target, holders = around(points[points.length >> 1]!, index)
    let found = NONE
    for (const way of waysTo(text, size, [0.94])) for (let y = frame.y; y <= bottom(frame) - way.height; y += 8) for (let x = frame.x; x <= right(frame) - way.width; x += 8) {
      const at = { ...way, x, y }, start = (to: Point): Point => [within(to[0], x - 4, right(at) + 4), within(to[1], y - 2, bottom(at) + 3)]
      let end = points[0]!, away = Infinity
      for (const point of points) { const step = far(start(point), point); if (step < away) { away = step; end = point } }
      const needs = away > near, base = way.rows.length * 0.8 + (needs ? 2 + away * 0.045 : 0.4 + Math.abs(away - 4) * 0.08)
      if (away > 200 || away < 1 || base >= found.cost) continue
      const cost = base + sheet.cost(grown(at, 2), index, holders)
      if (cost >= found.cost) continue
      const from = start(end), all = cost + (needs ? sheet.cross(from, end, index) : 0), deep: Point = [end[0] + (end[0] - from[0]) / away * into, end[1] + (end[1] - from[1]) / away * into]
      if (all < found.cost) found = { ...at, align: from[0] >= right(at) ? 'right' : from[0] <= x ? 'left' : 'middle', cost: all, ...(needs && { pointer: [from, deep] }) }
    }
    return found
  }
  /** Words at a line: over it, or to its right if it stands, as near to its middle as they are free. */
  const along = (index: number, text: string, points: readonly Point[], isThing: boolean): Found => {
    const length = points.reduce((sum, point, at) => at ? sum + far(points[at - 1]!, point) : 0, 0)
    const at = (part: number): readonly [Point, Point] => {
      let left = part * length
      for (let to = 1; to < points.length; to++) {
        const [p, q] = [points[to - 1]!, points[to]!], step = far(p, q)
        if (left > step && to < points.length - 1) { left -= step; continue }
        const on = step ? Math.min(1, left / step) : 0, turn: Point = [-(q[1] - p[1]) / (step || 1), (q[0] - p[0]) / (step || 1)], up = Math.abs(turn[1]) > 0.35 ? -Math.sign(turn[1]) : Math.sign(turn[0])
        return [[p[0] + (q[0] - p[0]) * on, p[1] + (q[1] - p[1]) * on], [turn[0] * up, turn[1] * up]]
      }
      return [points[0]!, [0, -1]]
    }
    const places: Found[] = [], stops = Math.max(2, Math.min(16, Math.ceil(length / 24))), holders = around(at(0.5)[0], index)
    for (const way of waysTo(text, size, [0.94, 0.8])) {
      const put = (x: number, y: number, align: Align, more: number) => { const rect = { ...way, ...inFrame({ x: x - way.width / 2, y: y - way.height / 2, width: way.width, height: way.height }) }; places.push({ ...rect, align, cost: sheet.cost(grown(rect, 1), index, holders) + more + way.rows.length * 0.7 + (way.letters < size * 0.9 ? 1 : 0) }) }
      for (let stop = 1; stop < stops; stop++) for (const side of [1, -1]) for (const away of [0, 9]) {
        const part = stop / stops, [[x, y], [nx, ny]] = at(part), off = way.width / 2 * Math.abs(nx) + way.height / 2 * Math.abs(ny) + NEAR - 1 + away, stands = Math.abs(nx) > 0.9
        put(x + nx * off * side, y + ny * off * side, stands ? nx * side > 0 ? 'left' : 'right' : 'middle', Math.abs(part - 0.5) * 2.6 + (side < 0 ? 0.25 : 0) + away * 0.12)
      }
      // A line that is a thing, as a wall, can have its name at its end.
      if (isThing) for (const [end, other] of [[points.at(-1)!, points.at(-2)!], [points[0]!, points[1]!]] as const) {
        const step = far(end, other) || 1, [ux, uy] = [(end[0] - other[0]) / step, (end[1] - other[1]) / step], off = Math.abs(ux) * way.width / 2 + Math.abs(uy) * way.height / 2 + NEAR
        put(end[0] + ux * off, end[1] + uy * off, 'middle', 0.2)
      }
    }
    return least(places)
  }
  /** Where the model has put these words, or as near to it as they are free. */
  const near = (index: number, text: string, [x, y]: Point, centred: boolean): Found => {
    const holders = around([x, y], index), ways = waysTo(text, size, [0.94])
    const search = (from: number, to: number) => {
      const places: Found[] = []
      for (const way of ways) for (let by = from; by <= to; by++) for (let turn = 0; turn < (by ? 12 : 1); turn++) {
        const home = { x: x - (centred ? way.width / 2 : 0) + Math.cos(turn * Math.PI / 6) * by * 7, y: y - way.height / 2 + Math.sin(turn * Math.PI / 6) * by * 7, width: way.width, height: way.height }, rect = { ...way, ...inFrame(home) }
        places.push({ ...rect, align: centred ? 'middle' : 'left', cost: sheet.cost(grown(rect, 2), index, holders) + by * 0.3 + way.rows.length * 0.6 + far([rect.x, rect.y], [home.x, home.y]) * 0.05 })
      }
      return least(places)
    }
    const found = search(0, 12)
    return found.cost < TOO_MUCH ? found : least([found, search(13, 60)])
  }

  const later: (() => void)[] = [], texts = shapes.flatMap((shape, index) => shape.text && shape.kind !== 'dots' ? [{ shape, index, text: shape.text }] : [])
  // Parts that are alike have their names in the same place. First what has only one place, and last what can be anywhere.
  const groups = new Map<string, Named[]>()
  for (const { shape, index, text } of texts) {
    const solid = of(index), key = solid && `${shape.kind} ${Math.round(solid.width / 6)} ${Math.round(solid.height / 6)}`
    if (solid && key && !solid.open && shape.kind !== 'area') groups.set(key, [...groups.get(key) ?? [], { index, text, shape, solid }])
  }
  const outside: Named[][] = []
  const put = (group: readonly Named[], places: readonly Place[]) => group.forEach(({ index }, at) => write(index, places[at]!))
  const into = (group: readonly Named[]) => onPicture || group[0]!.shape.kind === 'icon' ? undefined : inside(group, [1, 0.84])
  for (const group of groups.values()) {
    const found = into(group)
    if (found) put(group, found); else outside.push(group)
  }
  for (const group of outside) {
    const sides = SIDES.map(side => { const places = group.map(one => beside(one, side)); return { places, cost: Math.max(...places.map(({ cost }) => cost)) } }), best = sides.reduce((a, b) => b.cost < a.cost ? b : a)
    if (best.cost < TOO_MUCH) { put(group, best.places); continue }
    for (const one of group) {
      const within = group.length > 1 && into([one])
      if (within) { put([one], within); continue }
      const alone = least(SIDES.map(side => beside(one, side)))
      if (alone.cost < TOO_MUCH) write(one.index, alone)
      else later.push(() => write(one.index, pointed(one.index, one.text, edgeOf(one.solid), Math.min(7, one.solid.width / 2, one.solid.height / 2))))
    }
  }
  // Words that stand for themselves have a place from the model. What is at a line can be anywhere along it.
  for (const { shape, index, text } of texts) if (shape.kind === 'label') write(index, near(index, text, spot(shape), !!shape.centred))
  for (const { shape, index, text } of texts) {
    const form = parts[index]!.form, points = form?.is === 'line' ? form.points : form?.is === 'lines' && of(index)?.open ? form.lines.reduce((long, line) => line.length > long.length ? line : long) : undefined
    if (!points) continue
    const found = along(index, text, points, shape.kind !== 'arrow')
    if (found.cost < TOO_MUCH) write(index, found)
    else later.push(() => { const all = steps(points), other = pointed(index, text, all.slice(Math.floor(all.length * 0.2), Math.ceil(all.length * 0.8)), 0, 30); write(index, other.cost < found.cost ? other : found) })
  }
  later.forEach(settle => settle())
  for (const { shape, index, text } of texts) if (shape.kind === 'area') {
    const solid = of(index)!, found = onPicture ? undefined : inside([{ index, text, shape, solid }], [1, 0.88], (at, index) => sheet.isTinted(at, index))?.[0]
    write(index, found ?? pointed(index, text, sheet.freeOf(index) ?? edgeOf(solid), 0, 0))
  }
  return all
}
/** The closed lines around a part. */
const edgesOf = (solid: Solid): Point[][] => solid.outlines ? solid.outlines.map(line => [...line]) : [solid.round ? Array.from({ length: 33 }, (_, at): Point => [solid.x + solid.width / 2 * (1 + Math.cos(at * Math.PI / 16)), solid.y + solid.height / 2 * (1 + Math.sin(at * Math.PI / 16))]) : ringOf(solid)]
const ringOf = (rect: Rect): Point[] => [[rect.x, rect.y], [right(rect), rect.y], [right(rect), bottom(rect)], [rect.x, bottom(rect)], [rect.x, rect.y]]
/** Points all along a line, and not only where it turns. */
const steps = (points: readonly Point[], by = 12): Point[] => points.flatMap((point, at): Point[] => { const last = points[at - 1]; if (!last) return [point]; const count = Math.max(1, Math.round(far(last, point) / by)); return Array.from({ length: count }, (_, step) => [last[0] + (point[0] - last[0]) * (step + 1) / count, last[1] + (point[1] - last[1]) * (step + 1) / count]) })
/** Points all around a part, along its longest line. */
const edgeOf = (solid: Solid): Point[] => steps(edgesOf(solid).reduce((long, line) => line.length > long.length ? line : long))
