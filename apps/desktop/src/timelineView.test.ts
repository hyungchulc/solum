import { describe, expect, it } from 'vitest'
import { keepInside, moveView, PICTURE_AT_REST, ZOOM_STEPS, zoomStep } from './timelineView'

// A picture of 1512 by 982 points (a display at 2x), on the stage of the same size below its top edge.
const bounds = { picture: { width: 1512, height: 982 }, stage: { width: 1512, height: 982 } }

describe('the whole picture of the Timeline, zoomed and moved', () => {
  it('goes through the steps in and out, and never further than the first and the last', () => {
    expect(PICTURE_AT_REST).toEqual({ zoom: 1, x: 0, y: 0 })
    expect(zoomStep(PICTURE_AT_REST, 1).zoom).toBe(ZOOM_STEPS[1])
    expect(zoomStep(PICTURE_AT_REST, -1).zoom).toBe(1)
    const largest = zoomStep({ zoom: ZOOM_STEPS.at(-1)!, x: 0, y: 0 }, 1)
    expect(largest.zoom).toBe(ZOOM_STEPS.at(-1))
    expect(zoomStep({ zoom: 3, x: 0, y: 0 }, 1).zoom).toBe(4)
    expect(zoomStep({ zoom: 3, x: 0, y: 0 }, -1).zoom).toBe(2.5)
  })

  it('keeps the picture over the stage: the edges of a larger one never come inside it, and a smaller one stays whole', () => {
    // The whole picture is never moved.
    expect(keepInside({ zoom: 1, x: 40, y: -20 }, bounds)).toEqual({ zoom: 1, x: 0, y: 0 })
    expect(moveView(PICTURE_AT_REST, 30, 30, bounds)).toEqual({ zoom: 1, x: 0, y: 0 })
    // Twice its size: it holds 756 points free on each side, and no more.
    expect(keepInside({ zoom: 2, x: 5000, y: -5000 }, bounds)).toEqual({ zoom: 2, x: 756, y: -491 })
    expect(keepInside({ zoom: 2, x: -90, y: 120 }, bounds)).toEqual({ zoom: 2, x: -90, y: 120 })
    expect(moveView({ zoom: 2, x: 700, y: 0 }, 200, 0, bounds)).toEqual({ zoom: 2, x: 756, y: 0 })
    // A window of 600 × 400 in a stage of 1512 × 982, made twice its size: 1200 × 800, less than the stage, so it stays whole.
    const windowed = { picture: { width: 600, height: 400 }, stage: { width: 1512, height: 982 } }
    expect(keepInside({ zoom: 2, x: 5000, y: 5000 }, windowed)).toEqual({ zoom: 2, x: 156, y: 91 })
    // Without a measured box nothing moves off the middle.
    expect(keepInside({ zoom: 2, x: 300, y: 300 })).toEqual({ zoom: 2, x: 0, y: 0 })
  })
})
