// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { parseDrawnAnswer, sanitizeAnswerDrawing, type AnswerDrawing } from '../../../../packages/core/src/capture/answerDrawing'
import { DRAWING_ICONS } from '../../../../packages/core/src/capture/drawingLines'
import { DRAWN_ANSWERS } from './drawingTestFixture'
import { handOf, wordsOf } from './hand'
import { ICONS } from './icons'
import { letter, type Point } from './letters'
import { drawnUntil, planOf, usePen } from './pen'
import { arrange, cardOf, layersOf, type Form, type Part } from './place'

interface Rect { left: number; top: number; right: number; bottom: number }
const WIDTH = 600, LETTERS = 21
const point = (x: number, y: number) => ({ x, y })
const card = (height: number, ...shapes: object[]) => { const { drawing, dropped } = sanitizeAnswerDrawing({ place: 'card', height, shapes }); expect(dropped).toBe(0); return drawing }
const lines = (...all: string[]) => { const { drawing, dropped } = parseDrawnAnswer('```solum-drawing\n' + all.join('\n') + '\n```'); expect(dropped).toBe(0); return drawing! }
const placed = (drawing: AnswerDrawing, letters = LETTERS) => arrange(drawing, cardOf(drawing, WIDTH), letters)
const handsOf = (parts: readonly Part[]) => [...parts.map((part, index) => handOf(part, index)), ...parts.map((part, index) => wordsOf(part, index))]
const box = (id: string, x: number, y: number, text?: string, width = 0.2, height = 0.3) => ({ kind: 'box', id, x, y, width, height, ...(text && { text }) })
const arrow = (from: unknown, to: unknown, text?: string) => ({ kind: 'arrow', from, to, ...(text && { text }) })
const curve = (id: string, text: string, ...points: [number, number][]) => ({ kind: 'curve', id, text, points: points.map(([x, y]) => point(x, y)) })

/** As models really answer, in lines and as they did in JSON: words that are too long for their part, ends that are somewhere, a name that lies on a line. */
const ANSWERS: Readonly<Record<string, AnswerDrawing>> = {
  ...Object.fromEntries(Object.entries(DRAWN_ANSWERS).map(([name, text]) => [name, lines(text.trim())])),
  lens: card(0.6, { kind: 'circle', id: 'led', x: 0.12, y: 0.3, r: 0.14, text: 'RGB LED' }, box('dlp', 0.36, 0.65, 'DLP 거울칩', 0.2, 0.18), arrow('led', 'dlp', '색빛'), curve('lens', '렌즈', [0.68, 0.12], [0.73, 0.3], [0.68, 0.48], [0.63, 0.3], [0.68, 0.12]), arrow('dlp', 'lens', '영상'), { kind: 'line', id: 'screen', from: point(0.93, 0.05), to: point(0.93, 0.75), text: '스크린' }, arrow('lens', point(0.92, 0.08), '확대'), arrow(point(0.73, 0.3), 'screen')),
  compare: card(0.75, { kind: 'label', x: 0.04, y: 0.07, text: '프로젝터' }, box('a', 0.04, 0.14, 'LED와 칩', 0.22, 0.15), box('b', 0.4, 0.14, '렌즈', 0.2, 0.15), arrow('a', 'b', '빛'), { kind: 'label', x: 0.04, y: 0.5, text: '냉장고' }, box('in', 0.04, 0.58, '안쪽 증발', 0.22, 0.16), box('comp', 0.4, 0.58, '압축기', 0.2, 0.16), arrow('in', 'comp', '열 흡수'), box('out', 0.74, 0.58, '바깥 방열', 0.22, 0.16), arrow('comp', 'out', '뜨거운 냉매'), arrow(point(0.85, 0.76), point(0.15, 0.76), '팽창 후 순환')),
  loop: card(0.5, box('a', 0.05, 0.3, 'evaporator', 0.22, 0.4), box('b', 0.4, 0.31, 'compressor', 0.21, 0.38), box('c', 0.75, 0.29, 'condenser', 0.2, 0.42), arrow('a', 'b', 'vapour'), arrow('b', 'c', 'pressure'), arrow('c', 'a', 'liquid comes back'), arrow('a', 'b')),
}

const around = (points: readonly Point[]): Rect => { const xs = points.map(([x]) => x), ys = points.map(([, y]) => y); return { left: Math.min(...xs), top: Math.min(...ys), right: Math.max(...xs), bottom: Math.max(...ys) } }
const wordsIn = ({ words }: Part): Rect | undefined => words && around(wordsOf({ words }, 0).strokes.flatMap(({ points }) => points))
const apart = (a: Rect, b: Rect) => a.right <= b.left || b.right <= a.left || a.bottom <= b.top || b.bottom <= a.top
/** A line in short steps. */
const along = (points: readonly Point[]) => points.slice(1).flatMap(([x, y], at) => { const [px, py] = points[at]!, steps = Math.ceil(Math.hypot(x - px, y - py) / 2); return Array.from({ length: steps + 1 }, (_, step): Point => [px + (x - px) * step / (steps || 1), py + (y - py) * step / (steps || 1)]) })
const inside = ({ left, top, right, bottom }: Rect, [x, y]: Point, by = 0) => x > left + by && x < right - by && y > top + by && y < bottom - by
const round = (x: number, y: number, r: number) => Array.from({ length: 33 }, (_, at): Point => [x + r * Math.cos(at * Math.PI / 16), y + r * Math.sin(at * Math.PI / 16)])
const toSegment = ([x, y]: Point, [ax, ay]: Point, [bx, by]: Point) => { const dx = bx - ax, dy = by - ay, at = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy || 1))); return Math.hypot(x - ax - at * dx, y - ay - at * dy) }
/** Whether a point is in what these closed lines hold, without what lies in a hole of it. */
const holds = (outline: readonly (readonly Point[])[], [x, y]: Point) => outline.reduce((sum, line) => sum + line.filter(([ax, ay], at) => { const [bx, by] = line[(at || line.length) - 1]!; return ay > y !== by > y && x < ax + (bx - ax) * (y - ay) / (by - ay) }).length, 0) % 2 === 1
/** Every line that is seen of a part. An area has none. */
const edges = (form?: Form): readonly (readonly Point[])[] => !form || form.is === 'area' ? [] : form.is === 'line' ? [form.points] : form.is === 'lines' ? form.lines : form.is === 'circle' ? [round(form.x, form.y, form.r)] : form.is === 'dots' ? form.points.map(([x, y]) => round(x, y, form.r))
  : [[[form.x, form.y], [form.x + form.width, form.y], [form.x + form.width, form.y + form.height], [form.x, form.y + form.height], [form.x, form.y]]]
type Of<K extends Form['is']> = Extract<Form, { is: K }>
const form = <K extends Form['is']>(part: Part | undefined, _: K) => part!.form as Of<K>

describe('where everything in a drawing stands', () => {
  it.each(Object.entries(ANSWERS))('keeps what is drawn where it is while the rest of the answer arrives (%s)', (_, drawing) => {
    const whole = placed(drawing).map(part => part.form)
    for (let count = 1; count <= drawing.shapes.length; count++) {
      const parts = placed({ ...drawing, shapes: drawing.shapes.slice(0, count), open: true })
      expect(parts.map(part => part.form)).toEqual(whole.slice(0, count))
      // Where a name is free is known only when everything is there.
      expect(parts.some(part => part.words)).toBe(false)
    }
  })

  it.each(Object.entries(ANSWERS))('writes every word inside the card, over no other word, no line and no edge of a part (%s)', (_, drawing) => {
    const parts = placed(drawing), { width, height } = cardOf(drawing, WIDTH), words = parts.flatMap(part => wordsIn(part) ?? [])
    expect(words).toHaveLength(drawing.shapes.filter(shape => shape.kind !== 'dots' && shape.text).length)
    words.forEach((rect, at) => {
      expect(Math.min(rect.left, rect.top, width - rect.right, height - rect.bottom)).toBeGreaterThan(0)
      for (const other of words.slice(at + 1)) expect(apart(rect, other), `words ${JSON.stringify(rect)} on words ${JSON.stringify(other)}`).toBe(true)
      for (const part of parts) expect(edges(part.form).some(line => along(line).some(point => inside(rect, point, 1))), `words ${JSON.stringify(rect)} on ${JSON.stringify(part.form)}`).toBe(false)
    })
  })

  it('has a margin around what the model draws, so that there is room for a name at each side', () => {
    const drawing = lines('card 50', 'box a 0,0 100x50 gray'), { width, height } = cardOf(drawing, WIDTH), { x, y, width: wide, height: high } = form(placed(drawing)[0], 'box')
    expect([x, width - x - wide]).toEqual([16, 16])
    expect([y, height - y - high].map(Math.round)).toEqual([24, 24])
    expect(high / wide).toBeCloseTo(0.5)
  })

  it('writes a name into its part, and beside it with a thin line when it has no room near it', () => {
    const [wide, small] = placed(lines('card 50', 'box a 10,10 40x20 sky "a pane of glass"', 'box b 70,20 4x10 red "the small one"'))
    expect(inside(around([[wide!.form as Of<'box'>].map(({ x, y }): Point => [x, y])[0]!, [form(wide, 'box').x + form(wide, 'box').width, form(wide, 'box').y + form(wide, 'box').height]]), [(wordsIn(wide!)!.left + wordsIn(wide!)!.right) / 2, (wordsIn(wide!)!.top + wordsIn(wide!)!.bottom) / 2])).toBe(true)
    expect(wide!.pointer).toBeUndefined()
    expect(small!.pointer).toBeUndefined()
    // Everything near is taken by parts with edges of their own.
    const crowd = placed(lines('card 50', ...Array.from({ length: 25 }, (_, at) => `box c${at} ${20 + at % 5 * 12},${5 + Math.floor(at / 5) * 8} 10x6 gray${at === 12 ? ' "core"' : ''}`)))
    expect(crowd[12]!.words!.rows.map(({ text }) => text)).toEqual(['core'])
    const { pointer } = placed(lines('card 50', ...Array.from({ length: 25 }, (_, at) => `box c${at} ${20 + at % 5 * 12},${5 + Math.floor(at / 5) * 8} 10x6 gray${at === 12 ? ' "the core in the middle"' : ''}`)))[12]!
    expect(pointer).toBeDefined()
    const { x, y, width, height } = form(crowd[12], 'box'), [ex, ey] = pointer!.at(-1)!
    expect([ex >= x - 1, ex <= x + width + 1, ey >= y - 1, ey <= y + height + 1]).toEqual([true, true, true, true])
  })

  it('has the names of parts that are alike in the same place', () => {
    const parts = placed(lines('card 60', 'circle r 20,12 5 red "red"', 'circle g 20,32 5 green "green one"', 'circle b 20,52 5 blue "blue"', 'arrow r 80,12 red', 'arrow g 80,32 green', 'arrow b 80,52 blue'))
    const off = parts.slice(0, 3).map(part => part.words!.rows[0]!.y - form(part, 'circle').y)
    for (const one of off) expect(one).toBeCloseTo(off[0]!)
  })

  it('makes parts that are nearly alike alike, in one row and equally far apart', () => {
    const [a, b, c] = placed(lines('card 50', 'box a 5,15 20x20 gray', 'box b 40,15.5 21x19 gray', 'box c 76,15 20x21 gray')).map(part => form(part, 'box'))
    for (const other of [b!, c!]) for (const side of ['width', 'height', 'y'] as const) expect(other[side]).toBeCloseTo(a![side])
    expect(c!.x - b!.x).toBeCloseTo(b!.x - a!.x)
  })

  it('takes an arrow from outline to outline', () => {
    const [a, b, line] = placed(card(0.5, box('a', 0.05, 0.3), { kind: 'circle', id: 'b', x: 0.8, y: 0.45, r: 0.2 }, arrow('a', 'b'))), ends = form(line, 'line').points, from = form(a, 'box'), to = form(b, 'circle')
    expect(ends[0]![1]).toBeCloseTo(ends[1]![1])
    expect(Math.abs(ends[0]![0] - (from.x + from.width))).toBeLessThan(8)
    expect(Math.abs(to.r - Math.hypot(ends[1]![0] - to.x, ends[1]![1] - to.y))).toBeLessThan(8)
  })

  it('takes a line by way of its points, and around what stands between when it has none', () => {
    const wire = form(placed(lines('card 50', 'box a 10,20 10x20 gray', 'box b 80,20 10x20 gray', 'line a 15,5 85,5 b blue'))[2], 'line').points, xs = wire.map(([x]) => x)
    expect(Math.min(...wire.map(([, y]) => y))).toBeCloseTo(24 + 5 * 5.68, 0)
    expect(Math.max(...xs) - Math.min(...xs)).toBeCloseTo(70 * 5.68, 0)
    const parts = placed(ANSWERS.loop!), middle = form(parts[1], 'box'), rect = { left: middle.x, top: middle.y, right: middle.x + middle.width, bottom: middle.y + middle.height }
    expect(along(form(parts[5], 'line').points).some(point => inside(rect, point))).toBe(false)
  })

  it('draws a second line between two parts beside the first', () => {
    const [, , one, two, three] = placed(lines('card 50', 'box a 5,15 20x20 gray', 'circle b 80,25 10 gray', 'arrow a b red', 'arrow b a blue', 'line a b')).map(part => part.form as Of<'line'>), ys = [one, two, three].map(line => line!.points[0]![1]).sort((a, b) => a - b)
    expect(ys[1]! - ys[0]!).toBeGreaterThan(10)
    expect(ys[2]! - ys[1]!).toBeGreaterThan(10)
    for (const line of [one, two, three]) expect(line!.points[0]![1]).toBeCloseTo(line!.points.at(-1)![1])
  })

  it('goes exactly where the model says on the picture, because something is there', () => {
    const drawing: AnswerDrawing = { place: 'picture', shapes: [{ kind: 'circle', x: 0.5, y: 0.5, r: 0.1 }, { kind: 'arrow', from: point(0.1, 0.13), to: point(0.44, 0.47) }, { kind: 'box', x: 0.11, y: 0.2, width: 0.2, height: 0.1 }] }
    const [circle, line, rect] = arrange(drawing, { width: 1000, height: 500 }, 18).map(part => part.form)
    expect(circle).toMatchObject({ x: 500, y: 250, r: 50 })
    expect((line as Of<'line'>).points).toEqual([[100, 65], [440, 235]])
    expect(rect).toMatchObject({ x: 110, y: 100, width: 200, height: 50 })
  })

  it('writes no name where something covers the picture', () => {
    const drawing = lines('picture', 'circle lens 40,50 5 red "lens"', 'box vent 60,45 8x10 blue "vent"', 'arrow vent 64,20 orange "warm air"', 'text 70,70 purple "the wall"'), area = { width: 1000, height: 600 }, card: Rect = { left: 560, top: 250, right: 900, bottom: 560 }
    const lies = (words: Part['words']) => !apart(around(wordsOf({ words }, 0).strokes.flatMap(({ points }) => points)), card)
    expect(arrange(drawing, area, 18).filter(({ words }) => lies(words))).toHaveLength(2)
    const parts = arrange(drawing, area, 18, [{ x: card.left, y: card.top, width: card.right - card.left, height: card.bottom - card.top }])
    expect(parts.filter(({ words }) => words)).toHaveLength(4)
    expect(parts.filter(({ words }) => lies(words))).toEqual([])
  })

  it('draws what is around something that is there already under it', () => {
    const order = (...all: string[]) => layersOf(placed(lines('card 50', ...all)))
    expect(order('box lamp 40,20 10x10 yellow', 'box room 10,5 80x40 gray')).toEqual([1, 0])
    expect(order('box room 10,5 80x40 gray', 'box lamp 40,20 10x10 yellow')).toEqual([0, 1])
  })

  it('shows an area only in the part that it fills', () => {
    const [, water] = placed(lines('card 50', 'circle bowl 50,25 20 gray', 'area water 31,24 38x21 sky')), [edge] = form(water, 'area').of!
    expect(Math.max(...edge!.map(([, y]) => y))).toBeCloseTo(24 + 45 * 5.68, 0)
    expect(form(placed(lines('card 50', 'area water 31,24 38x21 sky'))[0], 'area').of).toBeUndefined()
  })
})

describe('what a hand draws', () => {
  const inkOf = (strokes: readonly { points: readonly Point[] }[]) => around(strokes.flatMap(({ points }) => points))
  it('colours a part in from edge to edge, and not over its edge', () => {
    const [part] = placed(lines('card 60', 'shape heart red M50 15 C50 5 30 5 30 20 C30 35 50 45 50 50 C50 45 70 35 70 20 C70 5 50 5 50 15 Z')), hand = handOf(part!, 0), color = hand.strokes.filter(({ pen }) => pen === 'marker'), all = inkOf(color), [edge] = [inkOf(hand.strokes.filter(({ pen }) => pen === 'line'))]
    expect(color.length).toBeGreaterThan(0)
    // Nothing that the marker leaves out is wider than the marker, and what goes over is cut at the outline.
    for (const side of ['left', 'top', 'right', 'bottom'] as const) expect(Math.abs(all[side] - edge![side])).toBeLessThan(hand.marker)
    expect(hand.within.map(outline => inkOf(outline.map(points => ({ points }))))).toEqual([edge])
    expect(hand.grounds).toHaveLength(1)
  })
  it('leaves no gap between the rows of its marker, whatever it colours in', () => {
    const coloured = Object.values(ANSWERS).flatMap(drawing => placed(drawing)).map((part, index) => handOf(part, index)).filter(({ within }) => within.length)
    expect(coloured.length).toBeGreaterThan(20)
    for (const { strokes, marker, within } of coloured) {
      const rows = strokes.filter(({ pen }) => pen === 'marker').map(({ points }) => points), { left, top, right, bottom } = around(within[0]!.flat())
      for (let x = left + 1; x < right; x += 3) for (let y = top + 1; y < bottom; y += 3) if (within.every(outline => holds(outline, [x, y])))
        expect(Math.min(...rows.flatMap(points => points.slice(1).map((to, at) => toSegment([x, y], points[at]!, to))))).toBeLessThanOrEqual(marker / 2)
    }
  })

  it('colours nothing in where the picture behind it is to be seen, except what only fills a space', () => {
    const [glass, air] = arrange(lines('picture', 'box glass 10,10 20x20 sky', 'area air 50,10 20x20 gray'), { width: 1000, height: 600 }, 18)
    expect(handOf(glass!, 0, false).strokes.map(({ pen }) => pen)).toEqual(['line'])
    expect(handOf(air!, 1, false).strokes.every(({ pen }) => pen === 'marker')).toBe(true)
  })
  it('draws a dashed line in pieces, and the head of an arrow whole', () => {
    const strokes = (line: string) => handOf(placed(lines('card 50', line))[0]!, 0).strokes
    expect(strokes('arrow 10,25 60,25 red')).toHaveLength(2)
    expect(strokes('arrow 10,25 60,25 red dashed').length).toBeGreaterThan(10)
    expect(strokes('line 10,25 60,25 red')).toHaveLength(1)
  })
  it('has the lines of every picture that the model knows', () => {
    expect(Object.keys(ICONS).sort()).toEqual([...DRAWING_ICONS].sort())
    for (const name of DRAWING_ICONS) {
      const [part] = placed(lines('card 50', `icon a ${name} 50,25 20 blue`)), { left, top, right, bottom } = around(form(part, 'lines').lines.flat()), size = 20 * 5.68
      expect(form(part, 'lines').lines.length, name).toBeGreaterThan(0)
      expect(Math.max(right - left, bottom - top), name).toBeGreaterThan(size * 0.5)
      expect(Math.max(right - left, bottom - top), name).toBeLessThan(size * 1.05)
    }
  })
})

describe('letters by hand', () => {
  it('has strokes for every syllable of Hangul, each within its square', () => {
    for (let code = 0xac00; code <= 0xd7a3; code++) {
      const sign = String.fromCharCode(code), { strokes, width } = letter(sign)!
      if (!strokes.length || strokes.flat().some(([x, y]) => !(x >= -1 && x <= width + 1 && y >= -1 && y <= 101))) throw new Error(sign)
    }
  })
  it('has strokes for Latin letters, digits, common signs, small ones over and under the line and numbers in a circle, and none for kana and Chinese', () => {
    for (const sign of 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789.,:;!?()+-=/%①⑫⁺⁻²₂−') expect(letter(sign)?.strokes.length, sign).toBeGreaterThan(0)
    for (const sign of 'あ光鏡') expect(letter(sign), sign).toBeUndefined()
  })
  it('draws the same answer the same way each time', () => {
    const hands = () => handsOf(placed(ANSWERS.battery!))
    expect(hands()).toEqual(hands())
  })
})

describe('the pen', () => {
  const plans = planOf(handsOf(placed(ANSWERS.battery!))), total = plans.at(-1)!.end
  let frames: ((time: number) => void)[], clock: number
  const pass = (ms: number) => act(() => { for (let gone = 0; gone < ms; gone += 20) { clock += 20; frames.splice(0).forEach(frame => frame(clock)) } })
  beforeEach(() => {
    frames = []; clock = 1000
    vi.stubGlobal('requestAnimationFrame', (frame: (time: number) => void) => frames.push(frame))
    vi.stubGlobal('cancelAnimationFrame', () => { frames = [] })
    vi.stubGlobal('matchMedia', () => ({ matches: false }))
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  })
  afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); document.documentElement.removeAttribute('data-reduced-motion') })

  it('draws one stroke after the other: the line of a part, its colour, then the next part, and the names at the end', () => {
    plans.forEach(({ start, end, line, thin, marker, letter: letters }, at) => {
      expect(start).toBeGreaterThanOrEqual(plans[at - 1]?.end ?? 0)
      const all = [...line, ...thin, ...marker, ...letters].sort((a, b) => a.from - b.from)
      all.slice(1).forEach((stroke, index) => expect(stroke.from).toBeGreaterThanOrEqual(all[index]!.from + all[index]!.ms))
      for (const strokes of [line, marker]) for (const { from, ms } of strokes) {
        expect(drawnUntil(strokes, start)).toBe('')
        const half = drawnUntil(strokes, from + ms / 2), whole = drawnUntil(strokes, end)
        expect(half).not.toBe(whole)
        expect(whole.startsWith(half.slice(0, half.lastIndexOf('L')))).toBe(true)
      }
    })
    const names = plans.slice(plans.length / 2)
    expect(names.some(({ letter: letters }) => letters.length)).toBe(true)
    expect(names.every(({ line, marker }) => !line.length && !marker.length)).toBe(true)
  })
  it('takes the time of a hand, goes faster when the model is far ahead, and waits for what is still to come', () => {
    const { result, rerender } = renderHook(({ total }) => usePen(total, true, 'one'), { initialProps: { total: 400 } })
    expect(result.current).toBe(0)
    pass(200)
    expect(result.current).toBeGreaterThan(150)
    expect(result.current).toBeLessThan(400)
    pass(400)
    expect(result.current).toBe(400)
    rerender({ total: 20_400 })
    pass(1000)
    expect(result.current).toBeGreaterThan(5000)
    expect(result.current).toBeLessThan(20_400)
    pass(8000)
    expect(result.current).toBe(20_400)
  })
  it('goes on where it was when the finished answer takes the place of the one that arrived', () => {
    const first = renderHook(() => usePen(total, true, 'two'))
    pass(300)
    const then = first.result.current
    first.unmount()
    const next = renderHook(() => usePen(total, false, 'two'))
    expect(next.result.current).toBe(then)
    pass(20_000)
    expect(next.result.current).toBe(total)
    next.unmount()
    // Looked at once more, it is an answer from before.
    expect(renderHook(() => usePen(total, false, 'two')).result.current).toBe(Infinity)
  })
  it('draws nothing in front of somebody who wants less motion, and shows an answer from before at once', () => {
    expect(renderHook(() => usePen(total, false, 'three')).result.current).toBe(Infinity)
    document.documentElement.setAttribute('data-reduced-motion', 'on')
    expect(renderHook(() => usePen(total, true, 'four')).result.current).toBe(Infinity)
    document.documentElement.setAttribute('data-reduced-motion', 'off')
    expect(renderHook(() => usePen(total, true, 'five')).result.current).toBe(0)
  })
})
