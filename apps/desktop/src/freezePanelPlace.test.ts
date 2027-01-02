import { describe, expect, it } from 'vitest'
import { freezeBoxOnScreen, placeFreezePanel } from './freezePanelPlace'

const frame = { left: 0, top: 0, width: 1440, height: 800 }
const area = { left: 0, top: 0, width: 1440, height: 800 }

describe('placing the frozen screen question beside the marked box', () => {
  it('maps a 0–1 region onto the shown picture, centered with bars where the shapes differ', () => {
    // A 1000×500 picture in a 1000×500 drawing area: the whole region is on screen as it is.
    const square = freezeBoxOnScreen({ x: 0.2, y: 0.4, width: 0.5, height: 0.2 }, frame, { left: 0, top: 0, width: 1000, height: 500 }, { width: 1000, height: 500 })
    expect(square).toEqual({ left: 200, top: 200, width: 500, height: 100 })
    // The same picture in a taller stage: it is centered at its own shape, leaving bars above and below.
    const tall = freezeBoxOnScreen({ x: 0.2, y: 0.4, width: 0.5, height: 0.2 }, { left: 0, top: 0, width: 1440, height: 800 }, { left: 0, top: 0, width: 1440, height: 800 }, { width: 1440, height: 720 })
    expect(tall).toEqual({ left: 288, top: 40 + 288, width: 720, height: 144 })
    // The frame's own place in the window is taken out: the result is relative to the overlay.
    const offset = freezeBoxOnScreen({ x: 0, y: 0, width: 1, height: 1 }, { left: 20, top: 30, width: 1000, height: 500 }, { left: 20, top: 30, width: 1000, height: 500 }, { width: 1000, height: 500 })
    expect(offset).toEqual({ left: 0, top: 0, width: 1000, height: 500 })
  })

  it('sits to the right of the box when it fits, centered on the box and inside the frame', () => {
    const spot = placeFreezePanel({ box: { left: 200, top: 300, width: 200, height: 100 }, panel: { width: 540, height: 120 }, frame: { width: 1440, height: 800 } })
    expect(spot).toEqual({ left: 412, top: 290, side: 'right' })
    // Near the top edge the panel is kept below the margin, not cut off.
    const top = placeFreezePanel({ box: { left: 200, top: 10, width: 100, height: 40 }, panel: { width: 540, height: 120 }, frame: { width: 1440, height: 800 } })
    expect(top).toEqual({ left: 312, top: 12, side: 'right' })
  })

  it('goes to the left of the box when the right side has no room, and under or over it when neither side does', () => {
    const left = placeFreezePanel({ box: { left: 1000, top: 300, width: 200, height: 100 }, panel: { width: 540, height: 120 }, frame: { width: 1440, height: 800 } })
    expect(left).toEqual({ left: 448, top: 290, side: 'left' })
    // A box in the middle of a narrow frame: neither side fits, so the panel goes under it, centered on the box.
    const under = placeFreezePanel({ box: { left: 300, top: 100, width: 300, height: 150 }, panel: { width: 540, height: 120 }, frame: { width: 1000, height: 700 } })
    expect(under).toEqual({ left: 180, top: 262, side: 'below' })
    // Near the bottom there is no room under: the panel goes above the box instead.
    const above = placeFreezePanel({ box: { left: 300, top: 520, width: 300, height: 100 }, panel: { width: 540, height: 120 }, frame: { width: 1000, height: 700 } })
    expect(above).toEqual({ left: 180, top: 388, side: 'above' })
  })

  it('keeps a panel that fits nowhere inside the frame without covering the box more than it must', () => {
    const spot = placeFreezePanel({ box: { left: 100, top: 250, width: 300, height: 100 }, panel: { width: 1000, height: 900 }, frame: { width: 800, height: 500 } })
    expect(spot.left).toBe(12)
    expect(spot.top).toBe(12)
    expect(spot.side).toBe('above')
    // The roomier side decides when neither has room for the whole panel: here below has more space.
    const lower = placeFreezePanel({ box: { left: 100, top: 100, width: 300, height: 100 }, panel: { width: 1000, height: 450 }, frame: { width: 800, height: 500 } })
    expect(lower).toEqual({ left: 12, top: 38, side: 'below' })
  })
})
