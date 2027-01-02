import { useEffect, useRef, useState } from 'react'
import type { Point } from './letters'
import type { Hand, Pen, PenStroke } from './hand'

/**
 * When the pen draws what. All times are those of a hand that is in no hurry; `usePen` goes faster when a model is far ahead of it, so that
 * the drawing is there soon after the last word of the answer.
 */
interface Timed { stroke: PenStroke; from: number; ms: number }
export interface Plan extends Record<Pen, Timed[]> {
  start: number
  end: number
  /** How wide the marker is, and the edges that it does not go over. */
  wide: number
  within: Hand['within']
  signs: (Hand['signs'][number] & { from: number })[]
  grounds: (Hand['grounds'][number] & { from: number })[]
}

/** Of the hand on its way to the next part, and between two strokes. */
const WAY = 90, LIFT = 9
/** Units in a millisecond, and what each stroke needs besides. */
const PENS: Record<Pen, { speed: number; least: number }> = { line: { speed: 1.5, least: 40 }, thin: { speed: 2.4, least: 10 }, letter: { speed: 1.9, least: 13 }, marker: { speed: 9, least: 60 } }
const SIGN = 60

export function planOf(hands: readonly Hand[]): Plan[] {
  let now = 0
  return hands.map(({ strokes, signs, grounds, marker, within }) => {
    const plan: Plan = { start: now, end: now, wide: marker, within, line: [], thin: [], letter: [], marker: [], signs: [], grounds: [] }
    for (let at = 0; at <= strokes.length; at++) {
      for (const ground of grounds) if (ground.after === at) plan.grounds.push({ ...ground, from: now })
      for (const sign of signs) if (sign.after === at) { plan.signs.push({ ...sign, from: now }); now += SIGN }
      const stroke = strokes[at]
      if (!stroke) break
      const { speed, least } = PENS[stroke.pen], ms = least + stroke.length / speed
      plan[stroke.pen].push({ stroke, from: now, ms })
      now += ms + LIFT
    }
    plan.end = now
    if (strokes.length || signs.length) now += WAY
    return plan
  })
}

const number = (value: number) => String(Math.round(value * 10) / 10)
export const path = (points: readonly Point[]) => points.map(([x, y], at) => (at ? 'L' : 'M') + number(x) + ' ' + number(y)).join('')
const whole = new WeakMap<PenStroke, string>()
/** The path of the strokes as far as they are drawn at this time. */
export function drawnUntil(strokes: readonly Timed[], now: number): string {
  let out = ''
  for (const { stroke, from, ms } of strokes) {
    if (now <= from) break
    if (now >= from + ms) {
      let all = whole.get(stroke)
      if (all === undefined) whole.set(stroke, all = path(stroke.points))
      out += all
      continue
    }
    // A hand begins and ends slower than it goes between.
    const t = (now - from) / ms, reach = t * t * (3 - 2 * t) * stroke.length, points: Point[] = [stroke.points[0]!]
    for (let at = 1, gone = 0; at < stroke.points.length; at++) {
      const [x1, y1] = stroke.points[at - 1]!, [x2, y2] = stroke.points[at]!, step = Math.hypot(x2 - x1, y2 - y1)
      if (gone + step >= reach) { const part = step ? (reach - gone) / step : 1; points.push([x1 + (x2 - x1) * part, y1 + (y2 - y1) * part]); break }
      points.push([x2, y2]); gone += step
    }
    out += path(points)
  }
  return out
}

/** As far behind the model as the pen may be when it is not to hurry, and the fastest that it goes. */
const BEHIND = 1100, FASTEST = 6
/** One frame that took longer, as while the window was hidden, is no reason to jump. */
const FRAME = 50

/** Nothing moves for somebody who has asked for that, in Solum or in the system. */
function still(): boolean {
  const asked = document.documentElement.getAttribute('data-reduced-motion')
  return asked === 'on' || asked !== 'off' && (typeof matchMedia !== 'function' || matchMedia('(prefers-reduced-motion: reduce)').matches) || typeof requestAnimationFrame !== 'function'
}

/** Where the pen is in a drawing that is being made, for the answer that takes the place of the one that arrived. */
const unfinished = new Map<string, number>()
const KEPT = 2000

/**
 * The time of the pen in a drawing that lasts `total` and may still grow. One that is not `live`, as in an answer from before, is there at once,
 * unless it is the same (`of`) that was not finished a moment ago.
 */
export function usePen(total: number, live: boolean, of: string): number {
  const [now, setNow] = useState(() => still() ? Infinity : unfinished.get(of) ?? (live ? 0 : Infinity)), at = useRef(now), most = useRef(total)
  most.current = total
  const moving = now < total
  useEffect(() => {
    if (!moving) return
    let last: number | undefined, next = requestAnimationFrame(function frame(time) {
      const passed = last === undefined ? 0 : Math.min(time - last, FRAME), left = most.current - at.current
      last = time
      at.current = Math.min(most.current, at.current + passed * Math.min(FASTEST, Math.max(1, left / BEHIND)))
      setNow(at.current)
      if (at.current < most.current) next = requestAnimationFrame(frame)
    })
    return () => cancelAnimationFrame(next)
  }, [moving])
  useEffect(() => {
    unfinished.delete(of)
    return () => {
      if (at.current >= most.current) return
      unfinished.set(of, at.current)
      setTimeout(() => unfinished.delete(of), KEPT)
    }
  }, [of])
  return now
}
