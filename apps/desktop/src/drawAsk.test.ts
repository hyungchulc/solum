import { describe, expect, it } from 'vitest'
import { besideMark, isAbout, questionWidth } from './drawAsk'

const display = { width: 1728, height: 1117 }, edges = { top: 37, right: 0, bottom: 0, left: 0 }
const WIDTH = questionWidth(display.width)
/** The picture of a display without the strip of its menu bar. */
const picture = { width: 3456, height: 2160 }
const place = (x: number, y: number, width: number, height: number, more: Partial<typeof edges> = {}) => besideMark({ x, y, width, height }, picture, display, { ...edges, ...more })

describe('the place of the question', () => {
  it('is to the right of the mark, with its field at the height where the mark begins', () => {
    const at = place(0.25, 0.25, 0.125, 0.125)
    expect(at.left).toBe(0.375 * 1728 + 12)
    // The picture ends at the lower edge of the display and begins under the menu bar.
    expect(at.top).toBe(37 + 0.25 * 1080)
    expect(at.bottom).toBeUndefined()
    expect(at.top! + at.height).toBe(1117 - 72)
  })
  it('is to the left of a mark at the right edge, and grows upward from one in the lower half', () => {
    const at = place(0.75, 0.75, 0.2, 0.125)
    expect(at.left).toBe(0.75 * 1728 - 12 - WIDTH)
    expect(at.top).toBeUndefined()
    expect(1117 - at.bottom!).toBe(37 + 0.875 * 1080)
    expect(1117 - at.bottom! - at.height).toBe(37 + 12)
  })
  it('is as wide as a part of the display, within limits, and has that width from the beginning', () => {
    expect([1024, 1440, 1728, 2056, 3440].map(questionWidth)).toEqual([440, 440, 518, 560, 560])
    expect(place(0.25, 0.25, 0.125, 0.125).width).toBe(518)
  })
  it('goes under a wide mark, or over it where there is more room', () => {
    const under = place(0.05, 0.1, 0.9, 0.2)
    expect(under.top).toBe(37 + 0.3 * 1080 + 12)
    expect(under.left).toBeCloseTo((1728 - WIDTH) / 2)
    expect(1117 - place(0.05, 0.6, 0.9, 0.3).bottom!).toBe(37 + 0.6 * 1080 - 12)
  })
  it.each([[0, 0, 1, 1], [0.01, 0.02, 0.98, 0.9], [0.9, 0.97, 0.1, 0.03], [0, 0, 0.02, 0.02], [0.45, 0, 0.1, 1]])('never leaves the room that the menu bar, the Dock and the hint leave (%s %s %s %s)', (...box) => {
    for (const dock of [{}, { bottom: 80 }, { left: 90 }, { right: 90 }]) {
      const at = place(...box as [number, number, number, number], dock), all = { ...edges, ...dock }
      const top = at.top ?? 1117 - at.bottom! - at.height, bottom = at.bottom === undefined ? at.top! + at.height : 1117 - at.bottom
      expect(at.left).toBeGreaterThanOrEqual(all.left)
      expect(at.left + WIDTH).toBeLessThanOrEqual(1728 - all.right)
      expect(top).toBeGreaterThanOrEqual(all.top)
      expect(bottom).toBeLessThanOrEqual(1117 - all.bottom - 60)
      expect(at.height).toBeGreaterThanOrEqual(220)
    }
  })
  it('takes a picture without the strip of a menu bar as it lies, over the whole display', () => {
    expect(besideMark({ x: 0.25, y: 0.25, width: 0.1, height: 0.1 }, { width: 3456, height: 2234 }, display, { ...edges, top: 0 }).top).toBeCloseTo(0.25 * 1117)
  })
})

it('knows its question in the conversation also when it has joined another message, and no other one', () => {
  expect(isAbout('What is this?', { message: 'What is this?' })).toBe(true)
  expect(isAbout('What is this?', { message: 'Sum up my day.\n\nWhat is this? ' })).toBe(true)
  expect(isAbout('What is this?', { message: 'Sum up my day.', additions: [{ message: 'What is this?' }] })).toBe(true)
  expect(isAbout('What is this?', { message: 'What is this? I mean the lamp.' })).toBe(false)
})
