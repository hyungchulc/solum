// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { sanitizeAnswerDrawing, type AnswerDrawing } from '../../../../packages/core/src/capture/answerDrawing'
import { handOf } from './hand'
import { letter, type Point } from './letters'
import { drawnUntil, planOf, usePen } from './pen'
import { arrange, type Part } from './place'

interface Rect { left: number; top: number; right: number; bottom: number }
const LETTERS = 25
const point = (x: number, y: number) => ({ x, y })
const card = (height: number, ...shapes: object[]) => { const { drawing, dropped } = sanitizeAnswerDrawing({ place: 'card', height, shapes }); expect(dropped).toBe(0); return drawing }
const areaOf = ({ height = 1 }: AnswerDrawing) => ({ width: 600, height: 600 * height })
const placed = (drawing: AnswerDrawing) => arrange(drawing, areaOf(drawing), LETTERS)
const box = (id: string, x: number, y: number, text?: string, width = 0.2, height = 0.3) => ({ kind: 'box', id, x, y, width, height, ...(text && { text }) })
const arrow = (from: unknown, to: unknown, text?: string) => ({ kind: 'arrow', from, to, ...(text && { text }) })
const curve = (id: string, text: string, ...points: [number, number][]) => ({ kind: 'curve', id, text, points: points.map(([x, y]) => point(x, y)) })

/** As models really answer: words that are too long for their part, ends that are somewhere, a name that lies on a line. */
const ANSWERS = {
  lens: card(0.6, { kind: 'circle', id: 'led', x: 0.12, y: 0.3, r: 0.14, text: 'RGB LED' }, box('dlp', 0.36, 0.65, 'DLP 거울칩', 0.2, 0.18), arrow('led', 'dlp', '색빛'), curve('lens', '렌즈', [0.68, 0.12], [0.73, 0.3], [0.68, 0.48], [0.63, 0.3], [0.68, 0.12]), arrow('dlp', 'lens', '영상'), { kind: 'line', id: 'screen', from: point(0.93, 0.05), to: point(0.93, 0.75), text: '스크린' }, arrow('lens', point(0.92, 0.08), '확대'), arrow(point(0.73, 0.3), 'screen')),
  compare: card(0.75, { kind: 'label', x: 0.04, y: 0.07, text: '프로젝터' }, box('a', 0.04, 0.14, 'LED와 칩', 0.22, 0.15), box('b', 0.4, 0.14, '렌즈', 0.2, 0.15), arrow('a', 'b', '빛'), { kind: 'label', x: 0.04, y: 0.5, text: '냉장고' }, box('in', 0.04, 0.58, '안쪽 증발', 0.22, 0.16), box('comp', 0.4, 0.58, '압축기', 0.2, 0.16), arrow('in', 'comp', '열 흡수'), box('out', 0.74, 0.58, '바깥 방열', 0.22, 0.16), arrow('comp', 'out', '뜨거운 냉매'), arrow(point(0.85, 0.76), point(0.15, 0.76), '팽창 후 순환')),
  loop: card(0.5, box('a', 0.05, 0.3, 'evaporator', 0.22, 0.4), box('b', 0.4, 0.31, 'compressor', 0.21, 0.38), box('c', 0.75, 0.29, 'condenser', 0.2, 0.42), arrow('a', 'b', 'vapour'), arrow('b', 'c', 'pressure'), arrow('c', 'a', 'liquid comes back'), arrow('a', 'b')),
}

const wordsIn = (part: Part): Rect | undefined => {
  if (!part.words) return
  const all = handOf({ words: part.words }, 0).words.flatMap(({ points }) => points), xs = all.map(([x]) => x), ys = all.map(([, y]) => y)
  return { left: Math.min(...xs), top: Math.min(...ys), right: Math.max(...xs), bottom: Math.max(...ys) }
}
const apart = (a: Rect, b: Rect) => a.right <= b.left || b.right <= a.left || a.bottom <= b.top || b.bottom <= a.top
/** The line of a part in short steps. */
const along = (points: readonly Point[]) => points.slice(1).flatMap(([x, y], at) => { const [px, py] = points[at]!, steps = Math.ceil(Math.hypot(x - px, y - py) / 2); return Array.from({ length: steps + 1 }, (_, step): Point => [px + (x - px) * step / (steps || 1), py + (y - py) * step / (steps || 1)]) })
const inside = ({ left, top, right, bottom }: Rect, [x, y]: Point) => x > left && x < right && y > top && y < bottom

describe('where everything in a drawing stands', () => {
  it.each(Object.entries(ANSWERS))('keeps what is drawn where it is while the rest of the answer arrives (%s)', (_, drawing) => {
    const whole = placed(drawing)
    for (let count = 1; count < drawing.shapes.length; count++) expect(placed({ ...drawing, shapes: drawing.shapes.slice(0, count) })).toEqual(whole.slice(0, count))
  })

  it.each(Object.entries(ANSWERS))('writes every word inside the card, over no other word, no line and no edge of a part (%s)', (_, drawing) => {
    const parts = placed(drawing), { width, height } = areaOf(drawing), words = parts.flatMap(part => wordsIn(part) ?? [])
    expect(words).toHaveLength(drawing.shapes.filter(shape => 'text' in shape).length)
    words.forEach((rect, at) => {
      expect(Math.min(rect.left, rect.top, width - rect.right, height - rect.bottom)).toBeGreaterThan(0)
      for (const other of words.slice(at + 1)) expect(apart(rect, other)).toBe(true)
      for (const { form } of parts) {
        const line = form?.is === 'line' || form?.is === 'curve' ? form.points : form?.is === 'box' ? [[form.x, form.y], [form.x + form.width, form.y], [form.x + form.width, form.y + form.height], [form.x, form.y + form.height], [form.x, form.y]] as Point[] : []
        expect(along(line).some(point => inside(rect, point)), `words ${JSON.stringify(rect)} on ${JSON.stringify(form)}`).toBe(false)
      }
    })
  })

  it('makes parts that are nearly alike alike, in one row and equally far apart', () => {
    const [a, b, c] = placed(ANSWERS.loop).map(({ form }) => form as { x: number; y: number; width: number; height: number })
    expect([b!.width, b!.height, b!.y]).toEqual([a!.width, a!.height, a!.y])
    expect([c!.width, c!.height, c!.y]).toEqual([a!.width, a!.height, a!.y])
    expect(c!.x - b!.x).toBeCloseTo(b!.x - a!.x)
  })

  it('takes an arrow from outline to outline, straight where the parts are beside each other', () => {
    const [a, b, line] = placed(card(0.5, box('a', 0.05, 0.3), { kind: 'circle', id: 'b', x: 0.8, y: 0.45, r: 0.2 }, arrow('a', 'b'))).map(({ form }) => form), ends = (line as { points: Point[] }).points
    const from = a as { x: number; width: number }, to = b as { x: number; y: number; r: number }
    expect(ends[0]![1]).toBe(ends[1]![1])
    expect(ends[0]![0] - (from.x + from.width)).toBeCloseTo(5, 0)
    expect(to.r + 5 - Math.hypot(ends[1]![0] - to.x, ends[1]![1] - to.y)).toBeCloseTo(0, 0)
  })

  it('takes an arrow back around what stands between, and a second one between two parts beside the first', () => {
    const parts = placed(ANSWERS.loop), lines = parts.slice(3).map(({ form }) => (form as { points: Point[] }).points), middle = parts[1]!.form as { x: number; y: number; width: number; height: number }
    const through = { left: middle.x, top: middle.y, right: middle.x + middle.width, bottom: middle.y + middle.height }
    expect(along(lines[2]!).some(point => inside(through, point))).toBe(false)
    expect(Math.abs(lines[3]![0]![1] - lines[0]![0]![1])).toBeGreaterThan(10)
  })

  it('goes exactly where the model says on the picture, because something is there', () => {
    const drawing: AnswerDrawing = { place: 'picture', shapes: [{ kind: 'circle', x: 0.5, y: 0.5, r: 0.1 }, { kind: 'arrow', from: point(0.1, 0.13), to: point(0.44, 0.47) }, { kind: 'box', x: 0.11, y: 0.2, width: 0.2, height: 0.1 }] }
    const [circle, line, rect] = arrange(drawing, { width: 1000, height: 500 }, 18, true).map(({ form }) => form)
    expect(circle).toMatchObject({ x: 500, y: 250, r: 50 })
    expect((line as { points: Point[] }).points).toEqual([[100, 65], [440, 235]])
    expect(rect).toMatchObject({ x: 110, y: 100, width: 200, height: 50 })
  })
})

describe('letters by hand', () => {
  it('has strokes for every syllable of Hangul, each within its square', () => {
    for (let code = 0xac00; code <= 0xd7a3; code++) {
      const sign = String.fromCharCode(code), { strokes, width } = letter(sign)!
      if (!strokes.length || strokes.flat().some(([x, y]) => !(x >= -1 && x <= width + 1 && y >= -1 && y <= 101))) throw new Error(sign)
    }
  })
  it('has strokes for Latin letters, digits, common signs and numbers in a circle, and none for kana and Chinese', () => {
    for (const sign of 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789.,:;!?()+-=/%①⑫') expect(letter(sign)?.strokes.length, sign).toBeGreaterThan(0)
    for (const sign of 'あ光鏡') expect(letter(sign), sign).toBeUndefined()
  })
  it('draws the same answer the same way each time', () => {
    const hands = () => placed(ANSWERS.lens).map(handOf)
    expect(hands()).toEqual(hands())
  })
})

describe('the pen', () => {
  const plans = planOf(placed(ANSWERS.lens).map(handOf)), total = plans.at(-1)!.end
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

  it('draws one stroke after the other: a part, then its words, then the next part', () => {
    plans.forEach(({ start, formEnd, end, form, words }, at) => {
      expect(start).toBeGreaterThanOrEqual(plans[at - 1]?.end ?? 0)
      const all = [...form, ...words]
      all.slice(1).forEach((stroke, index) => expect(stroke.from).toBeGreaterThanOrEqual(all[index]!.from + all[index]!.ms))
      for (const { from } of words) expect(from).toBeGreaterThanOrEqual(form.length ? formEnd - 9 : start)
      expect(drawnUntil(form, start)).toBe('')
      const half = drawnUntil(form, (start + formEnd) / 2), whole = drawnUntil(form, end)
      expect(half.length).toBeLessThan(whole.length)
      expect(whole.startsWith(half.slice(0, half.lastIndexOf('L')))).toBe(true)
    })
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
