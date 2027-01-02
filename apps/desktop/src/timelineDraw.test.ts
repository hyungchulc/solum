// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cutOut, nudge, pointInPicture, regionOf, roundTheBox, smoothPath, wholePicture } from './timelineDraw'

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals() })
const rounded = (value: object) => JSON.parse(JSON.stringify(value, (_, part) => typeof part === 'number' ? Math.round(part * 1000) / 1000 : part))

describe('drawing on a picture of the timeline', () => {
  it('counts from the picture and not from its box, which has bars beside or above it', () => {
    const wide = { width: 1600, height: 800 }, box = { left: 100, top: 50, width: 800, height: 600 }
    // 800 by 400 in the middle, so 100 stay free above and below.
    expect(pointInPicture({ x: 100, y: 150 }, box, wide)).toEqual({ x: 0, y: 0 })
    expect(pointInPicture({ x: 500, y: 350 }, box, wide)).toEqual({ x: 0.5, y: 0.5 })
    expect(pointInPicture({ x: 900, y: 550 }, box, wide)).toEqual({ x: 1, y: 1 })
    expect(pointInPicture({ x: 500, y: 60 }, box, wide)).toEqual({ x: 0.5, y: 0 })
    // 300 by 600 in the middle, so 250 stay free at the left and right.
    expect(pointInPicture({ x: 425, y: 50 }, box, { width: 400, height: 800 })).toEqual({ x: 0.25, y: 0 })
  })

  it('takes the box around all lines, also around a straight one and at the edge', () => {
    expect(regionOf([])).toBeUndefined()
    expect(rounded(regionOf([[{ x: 0.2, y: 0.3 }, { x: 0.5, y: 0.4 }], [{ x: 0.4, y: 0.7 }]])!)).toEqual({ x: 0.2, y: 0.3, width: 0.3, height: 0.4 })
    expect(rounded(regionOf([[{ x: 0.2, y: 1 }, { x: 0.6, y: 1 }]])!)).toEqual({ x: 0.2, y: 0.98, width: 0.4, height: 0.02 })
  })

  it('moves and resizes a box by keys and stays in the picture', () => {
    const box = { x: 0.35, y: 0.35, width: 0.3, height: 0.3 }
    expect(rounded(nudge(box, 'ArrowRight', false))).toEqual({ x: 0.37, y: 0.35, width: 0.3, height: 0.3 })
    expect(rounded(nudge(box, 'ArrowUp', true))).toEqual({ x: 0.35, y: 0.35, width: 0.3, height: 0.28 })
    let far = box
    for (let i = 0; i < 60; i++) far = nudge(nudge(far, 'ArrowRight', false), 'ArrowDown', true)
    expect(rounded(far)).toEqual({ x: 0.7, y: 0.35, width: 0.3, height: 0.65 })
    for (let i = 0; i < 60; i++) far = nudge(nudge(far, 'ArrowLeft', true), 'ArrowUp', true)
    expect(rounded(far)).toEqual({ x: 0.7, y: 0.35, width: 0.02, height: 0.02 })
  })

  it('draws around the box of the arrow keys, so that it marks exactly that box', () => {
    const line = roundTheBox({ x: 0.25, y: 0.5, width: 0.5, height: 0.25 }), region = regionOf([line])!
    expect(line[0]!.x).toBeCloseTo(line.at(-1)!.x)
    for (const [side, value] of Object.entries({ x: 0.25, y: 0.5, width: 0.5, height: 0.25 })) expect(region[side as keyof typeof region]).toBeCloseTo(value)
  })

  it('draws a line without corners', () => {
    expect(smoothPath([{ x: 0, y: 0 }, { x: 0.5, y: 0 }, { x: 1, y: 1 }], { width: 100, height: 100 })).toBe('M0 0Q50 0 75 50L100 100')
  })

  it('cuts the part out of the original picture, and goes without it when that fails', () => {
    const image = Object.defineProperties(document.createElement('img'), { naturalWidth: { value: 4000 }, naturalHeight: { value: 2000 } }), drawImage = vi.fn()
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ drawImage } as never)
    const url = vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue('data:image/jpeg;base64,/9j/')
    expect(cutOut(image, { x: 0.25, y: 0.5, width: 0.5, height: 0.5 })).toBe('/9j/')
    expect(drawImage).toHaveBeenCalledWith(image, 1000, 1000, 2000, 1000, 0, 0, 1280, 640)
    // A web view that has no JPEG gives a PNG instead.
    url.mockReturnValue('data:image/png;base64,AAAA')
    expect(cutOut(image, { x: 0, y: 0, width: 1, height: 1 })).toBeUndefined()
    expect(cutOut(document.createElement('img'), { x: 0, y: 0, width: 1, height: 1 })).toBeUndefined()
  })

  it('takes the whole picture with the lines on it, small enough to go beside the marked part, and leaves it out when that fails (#954)', () => {
    const image = Object.defineProperties(document.createElement('img'), { naturalWidth: { value: 4000 }, naturalHeight: { value: 2000 } }), drawn: unknown[] = []
    image.style.setProperty('--accent', '#2563EB'); image.style.setProperty('--accent-contrast', '#FFFFFF')
    const context = { drawImage: (...of: unknown[]) => { drawn.push(of) }, stroke: (path: { d: string }) => { drawn.push([context.strokeStyle, context.lineWidth, path.d]) }, strokeStyle: '', lineWidth: 0 }
    vi.stubGlobal('Path2D', class { constructor(readonly d: string) {} })
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(context as never)
    const url = vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue('data:image/jpeg;base64,/9j/')
    expect(wholePicture(image, [[{ x: 0, y: 0.5 }, { x: 1, y: 0.5 }]])).toBe('/9j/')
    // The whole picture from its own top-left corner, at most 1280 pixels long, and on it the line as it was seen.
    expect(drawn).toEqual([[image, 0, 0, 4000, 2000, 0, 0, 1280, 640], ['#FFFFFF', 7, 'M0 320L1280 320'], ['#2563EB', 4, 'M0 320L1280 320']])
    // A web view that has no JPEG gives a PNG instead: no whole picture goes.
    url.mockReturnValue('data:image/png;base64,AAAA')
    expect(wholePicture(image, [])).toBeUndefined()
    // Over the bound that the daemon and the models accept: no whole picture goes.
    url.mockReturnValue(`data:image/jpeg;base64,${'A'.repeat(2_000_004)}`)
    expect(wholePicture(image, [])).toBeUndefined()
    // A picture without its own size cannot be cut.
    expect(wholePicture(document.createElement('img'), [])).toBeUndefined()
  })
})
