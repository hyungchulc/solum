// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  THUMBNAIL_FALLBACK_QUALITY, THUMBNAIL_FALLBACK_TYPE, THUMBNAIL_MAX_DIMENSION, THUMBNAIL_QUALITY, THUMBNAIL_TYPE,
  dataUrlBytes, estimateThumbnail, shrinkToThumbnail, thumbnailByteCost, thumbnailDimensions,
} from './repriseThumbnail'

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('the Reprise thumbnail specification', () => {
  it('uses a 400px longer side and quality 0.6 with a 0.7 JPEG fallback', () => {
    expect(THUMBNAIL_MAX_DIMENSION).toBe(400)
    expect([THUMBNAIL_QUALITY, THUMBNAIL_FALLBACK_QUALITY]).toEqual([0.6, 0.7])
    expect([THUMBNAIL_TYPE, THUMBNAIL_FALLBACK_TYPE]).toEqual(['image/webp', 'image/jpeg'])
  })

  it('shrinks the longer side to 400px, truncates both sides and never goes below 1px', () => {
    expect(thumbnailDimensions(1280, 720)).toEqual({ width: 400, height: 225, scaled: true })
    expect(thumbnailDimensions(10, 6400)).toEqual({ width: 1, height: 400, scaled: true })
    expect(thumbnailDimensions(1000, 333)).toEqual({ width: 400, height: 133, scaled: true })
    expect(thumbnailDimensions(401, 1)).toEqual({ width: 400, height: 1, scaled: true })
    expect(thumbnailDimensions(800, 600, 200)).toEqual({ width: 200, height: 150, scaled: true })
  })

  it('leaves a picture no larger than 400px as it is', () => {
    expect(thumbnailDimensions(400, 300)).toEqual({ width: 400, height: 300, scaled: false })
    expect(thumbnailDimensions(8, 4)).toEqual({ width: 8, height: 4, scaled: false })
    expect(thumbnailDimensions(400, 400)).toEqual({ width: 400, height: 400, scaled: false })
  })

  it('rejects dimensions that are not at least one pixel', () => {
    expect(() => thumbnailDimensions(0, 100)).toThrow(RangeError)
    expect(() => thumbnailDimensions(100, -1)).toThrow(RangeError)
    expect(() => thumbnailDimensions(100, 100, 0)).toThrow(RangeError)
    expect(() => thumbnailDimensions(Number.NaN, 100)).toThrow(RangeError)
  })

  it('estimates the decoded bytes the thumbnail costs the image cache', () => {
    expect(thumbnailByteCost(400, 225)).toBe(400 * 225 * 4)
    expect(estimateThumbnail(1280, 720)).toEqual({ width: 400, height: 225, scaled: true, decodedBytes: 360_000 })
    expect(estimateThumbnail(8, 4)).toEqual({ width: 8, height: 4, scaled: false, decodedBytes: 128 })
    expect(estimateThumbnail(800, 600, 200)).toEqual({ width: 200, height: 150, scaled: true, decodedBytes: 120_000 })
  })

  it('counts the bytes of a data address, base64 or plain', () => {
    expect(dataUrlBytes('data:image/webp;base64,QUJD')).toBe(3)
    expect(dataUrlBytes('data:image/webp;base64,QUI=')).toBe(2)
    expect(dataUrlBytes('data:image/webp;base64,QQ==')).toBe(1)
    expect(dataUrlBytes('data:text/plain,hello%20world')).toBe(11)
    expect(dataUrlBytes('data:image/svg+xml,%3Csvg%2F%3E')).toBe(6)
    expect(dataUrlBytes('not a data address')).toBe(0)
    expect(dataUrlBytes('data:image/webp;base64,')).toBe(0)
  })
})

describe('shrinking a picture with createImageBitmap', () => {
  it('draws a large picture at 400px and encodes it at quality 0.6', async () => {
    const close = vi.fn()
    const bitmap = { width: 1280, height: 720, close }
    const createBitmap = vi.fn(async (_source: Blob) => bitmap)
    vi.stubGlobal('createImageBitmap', createBitmap)
    const draw = vi.fn()
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ drawImage: draw } as never)
    const encoded: unknown[] = []
    vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockImplementation(function (this: HTMLCanvasElement, type?: string, quality?: number) {
      encoded.push([this.width, this.height, type, quality])
      return 'data:image/webp;base64,QUJD'
    })
    const result = await shrinkToThumbnail('data:image/png;base64,AAAA')
    expect(result).toEqual({ dataUrl: 'data:image/webp;base64,QUJD', width: 400, height: 225, scaled: true, bytes: 3 })
    expect(encoded).toEqual([[400, 225, 'image/webp', 0.6]])
    expect(draw.mock.calls).toEqual([[bitmap, 0, 0, 400, 225]])
    expect(createBitmap).toHaveBeenCalledTimes(1)
    expect(createBitmap.mock.calls[0]![0]).toBeInstanceOf(Blob)
    expect(createBitmap.mock.calls[0]![0]).toHaveProperty('type', 'image/png')
    expect(close).toHaveBeenCalledTimes(1)
  })

  it('keeps a small picture at its own size and still re-encodes it at quality 0.6', async () => {
    const bitmap = { width: 8, height: 4, close: vi.fn() }
    vi.stubGlobal('createImageBitmap', vi.fn(async () => bitmap))
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ drawImage: vi.fn() } as never)
    const encoded: unknown[] = []
    vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockImplementation(function (this: HTMLCanvasElement, type?: string, quality?: number) {
      encoded.push([this.width, this.height, type, quality])
      return 'data:image/webp;base64,QQ=='
    })
    const result = await shrinkToThumbnail(new Blob(['x'], { type: 'image/png' }))
    expect(result).toEqual({ dataUrl: 'data:image/webp;base64,QQ==', width: 8, height: 4, scaled: false, bytes: 1 })
    expect(encoded).toEqual([[8, 4, 'image/webp', 0.6]])
    expect(bitmap.close).toHaveBeenCalledTimes(1)
  })

  it('falls back to JPEG at 0.7 when the canvas cannot write the first format', async () => {
    const bitmap = { width: 1280, height: 720, close: vi.fn() }
    vi.stubGlobal('createImageBitmap', vi.fn(async () => bitmap))
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ drawImage: vi.fn() } as never)
    const encoded: unknown[] = []
    vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockImplementation(function (this: HTMLCanvasElement, type?: string, quality?: number) {
      encoded.push([this.width, this.height, type, quality])
      return type === 'image/webp' ? 'data:image/png;base64,AAAA' : 'data:image/jpeg;base64,QQ=='
    })
    const result = await shrinkToThumbnail('data:image/png;base64,AAAA')
    expect(result).toEqual({ dataUrl: 'data:image/jpeg;base64,QQ==', width: 400, height: 225, scaled: true, bytes: 1 })
    expect(encoded).toEqual([
      [400, 225, 'image/webp', 0.6],
      [400, 225, 'image/jpeg', 0.7],
    ])
    expect(bitmap.close).toHaveBeenCalledTimes(1)
  })

  it('accepts its own size, format and quality choices without a fallback when they work', async () => {
    const bitmap = { width: 800, height: 600, close: vi.fn() }
    vi.stubGlobal('createImageBitmap', vi.fn(async () => bitmap))
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ drawImage: vi.fn() } as never)
    const encoded: unknown[] = []
    vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockImplementation(function (this: HTMLCanvasElement, type?: string, quality?: number) {
      encoded.push([this.width, this.height, type, quality])
      return 'data:image/jpeg;base64,QUI='
    })
    const result = await shrinkToThumbnail(new Blob(['x']), { maxDimension: 200, type: 'image/jpeg', quality: 0.7 })
    expect(result).toEqual({ dataUrl: 'data:image/jpeg;base64,QUI=', width: 200, height: 150, scaled: true, bytes: 2 })
    expect(encoded).toEqual([[200, 150, 'image/jpeg', 0.7]])
  })

  it('returns null when the runtime has no createImageBitmap, so the original can be shown', async () => {
    vi.stubGlobal('createImageBitmap', undefined)
    await expect(shrinkToThumbnail('data:image/png;base64,AAAA')).resolves.toBeNull()
  })

  it('closes the bitmap and rejects when the picture cannot be drawn, and closes it when no canvas context exists', async () => {
    const bitmap = { width: 1280, height: 720, close: vi.fn() }
    vi.stubGlobal('createImageBitmap', vi.fn(async () => bitmap))
    const getContext = vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ drawImage: () => { throw new Error('gone') } } as never)
    await expect(shrinkToThumbnail(new Blob(['x']))).rejects.toThrow('gone')
    expect(bitmap.close).toHaveBeenCalledTimes(1)
    getContext.mockReturnValue(null as never)
    await expect(shrinkToThumbnail(new Blob(['x']))).rejects.toThrow('could not be drawn')
    expect(bitmap.close).toHaveBeenCalledTimes(2)
  })

  it('rejects a picture that createImageBitmap cannot read without trying to draw it', async () => {
    vi.stubGlobal('createImageBitmap', vi.fn(async () => { throw new Error('Not a picture') }))
    const getContext = vi.spyOn(HTMLCanvasElement.prototype, 'getContext')
    await expect(shrinkToThumbnail(new Blob(['x']))).rejects.toThrow('Not a picture')
    expect(getContext).not.toHaveBeenCalled()
  })
})
