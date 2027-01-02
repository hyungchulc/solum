import { describe, expect, it } from 'vitest'
import { pictureBoxOf, picturePoint, pictureRadius } from './pictureAnswer'

describe('where a drawing that stands on the picture goes', () => {
  it('maps the drawing’s 0–1 coordinates onto the picture box: x by the width, y by the height', () => {
    const box = { width: 1000, height: 500 }
    expect(picturePoint({ x: 0.1, y: 0.2 }, box)).toEqual({ x: 100, y: 100 })
    expect(picturePoint({ x: 0.5, y: 0.5 }, box)).toEqual({ x: 500, y: 250 })
    expect(picturePoint({ x: 1, y: 1 }, box)).toEqual({ x: 1000, y: 500 })
  })

  it('keeps a circle round on a picture that is not square, following the picture’s shorter side', () => {
    expect(pictureRadius(0.2, { width: 1000, height: 500 })).toBe(100)
    expect(pictureRadius(0.2, { width: 500, height: 1000 })).toBe(100)
    // A square box (the drawing's own canvas) gives the same radius as before.
    expect(pictureRadius(0.2, { width: 600, height: 600 })).toBe(120)
  })

  it('measures the layout size of the picture, never the size a zoom has scaled it to', () => {
    // Zoomed to 150%: the shown rectangle is larger, the layout box is not.
    const zoomed = { clientWidth: 800, clientHeight: 500, getBoundingClientRect: () => ({ width: 1200, height: 750 }) }
    expect(pictureBoxOf(zoomed)).toEqual({ width: 800, height: 500 })
    // Where no layout size is given (as in jsdom), the shown rectangle stands in.
    expect(pictureBoxOf({ clientWidth: 0, clientHeight: 0, getBoundingClientRect: () => ({ width: 1000, height: 500 }) })).toEqual({ width: 1000, height: 500 })
    expect(pictureBoxOf({ clientWidth: 0, clientHeight: 0, getBoundingClientRect: () => ({ width: 0, height: 0 }) })).toBeUndefined()
    expect(pictureBoxOf(null)).toBeUndefined()
  })
})
