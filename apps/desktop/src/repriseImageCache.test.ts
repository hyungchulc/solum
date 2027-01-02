import { describe, expect, it } from 'vitest'
import {
  FULL_BYTE_LIMIT, FULL_COUNT_LIMIT, READER_COUNT_LIMIT, RepriseImageCache, RepriseLruCache, RepriseReaderPool,
  THUMBNAIL_BYTE_LIMIT, THUMBNAIL_COUNT_LIMIT, THUMBNAIL_MAX_PIXELS,
  cacheClassFor, decodedImageBytes, imageCacheKey, readerKeyFor, readerLimitFor, topCropRect, topCropRows,
} from './repriseImageCache'

describe('Reprise image cache limits and keys', () => {
  it('keeps the two cache sizes and six readers of Reprise MemoryImage.swift', () => {
    expect([FULL_BYTE_LIMIT, FULL_COUNT_LIMIT]).toEqual([96 * 1024 * 1024, 4])
    expect([THUMBNAIL_BYTE_LIMIT, THUMBNAIL_COUNT_LIMIT]).toEqual([8 * 1024 * 1024, 100])
    expect([THUMBNAIL_MAX_PIXELS, READER_COUNT_LIMIT]).toEqual([512, 6])
    const cache = new RepriseImageCache<string>()
    expect([cache.previews.byteLimit, cache.previews.countLimit]).toEqual([FULL_BYTE_LIMIT, FULL_COUNT_LIMIT])
    expect([cache.thumbnails.byteLimit, cache.thumbnails.countLimit]).toEqual([THUMBNAIL_BYTE_LIMIT, THUMBNAIL_COUNT_LIMIT])
    expect(cache.readers.countLimit).toBe(READER_COUNT_LIMIT)
  })

  it('puts pictures at 512px or less in the thumbnail cache and the rest in previews', () => {
    expect([cacheClassFor(400), cacheClassFor(512), cacheClassFor(513), cacheClassFor(2048)]).toEqual(['thumbnail', 'thumbnail', 'full', 'full'])
    expect(imageCacheKey('file:///captures/a.heic', 400)).toBe('file:///captures/a.heic:400:0')
    expect(imageCacheKey(new URL('file:///captures/a.heic'), 800, 0.1)).toBe('file:///captures/a.heic:800:0.1')
  })

  it('chooses a reader size of 1024 up to 1024px, 2048 up to 2048px and the full size above', () => {
    expect([readerLimitFor(400), readerLimitFor(1024), readerLimitFor(1025), readerLimitFor(2048), readerLimitFor(2049)]).toEqual([1024, 1024, 2048, 2048, 0])
    expect(readerKeyFor('/movies/a.mp4', 2048)).toBe('/movies/a.mp4|2048')
  })
})

describe('the byte and count bounded LRU cache', () => {
  it('evicts the least recently used picture when the byte cap is exceeded', () => {
    const cache = new RepriseLruCache<string>(10, 100)
    expect([cache.set('a', 'A', 4), cache.set('b', 'B', 4), cache.set('c', 'C', 4)]).toEqual([true, true, true])
    expect(cache.keys()).toEqual(['b', 'c'])
    expect([cache.size, cache.bytes]).toEqual([2, 8])
    expect(cache.get('a')).toBeUndefined()
    expect(cache.get('b')).toBe('B')
    cache.set('d', 'D', 4)
    expect(cache.keys()).toEqual(['b', 'd'])
    expect([cache.size, cache.bytes]).toEqual([2, 8])
  })

  it('evicts by count and lets a read make an entry the most recent', () => {
    const cache = new RepriseLruCache<string>(1000, 2)
    cache.set('a', 'A', 0)
    cache.set('b', 'B', 0)
    expect(cache.get('a')).toBe('A')
    expect(cache.keys()).toEqual(['b', 'a'])
    cache.set('c', 'C', 0)
    expect(cache.keys()).toEqual(['a', 'c'])
    expect(cache.get('b')).toBeUndefined()
    expect([cache.size, cache.bytes]).toEqual([2, 0])
  })

  it('applies whichever cap is hit first and keeps the cost right when a key is replaced', () => {
    const cache = new RepriseLruCache<string>(10, 2)
    cache.set('a', 'A', 6)
    cache.set('b', 'B', 3)
    expect([cache.bytes, cache.keys()]).toEqual([9, ['a', 'b']])
    // Replacing a counts its new cost and makes it the most recent.
    expect(cache.set('a', 'A2', 1)).toBe(true)
    expect([cache.bytes, cache.keys()]).toEqual([4, ['b', 'a']])
    cache.set('c', 'C', 6)
    expect(cache.keys()).toEqual(['a', 'c'])
    expect([cache.size, cache.bytes]).toEqual([2, 7])
  })

  it('does not keep a picture larger than the byte cap, and forgets an old one replaced by it', () => {
    const cache = new RepriseLruCache<string>(10, 5)
    cache.set('a', 'A', 6)
    expect(cache.set('big', 'BIG', 11)).toBe(false)
    expect([cache.keys(), cache.bytes]).toEqual([['a'], 6])
    expect(cache.set('a', 'TOO BIG', 11)).toBe(false)
    expect([cache.keys(), cache.bytes, cache.size]).toEqual([[], 0, 0])
    expect(new RepriseLruCache<string>(10, 0).set('a', 'A', 1)).toBe(false)
  })

  it('deletes, clears and rejects costs that are not a number of bytes', () => {
    const cache = new RepriseLruCache<string>(100, 5)
    cache.set('a', 'A', 3)
    cache.set('b', 'B', 4)
    expect(cache.delete('a')).toBe(true)
    expect(cache.delete('missing')).toBe(false)
    expect([cache.keys(), cache.bytes]).toEqual([['b'], 4])
    cache.clear()
    expect([cache.keys(), cache.bytes, cache.size]).toEqual([[], 0, 0])
    expect(() => cache.set('c', 'C', -1)).toThrow(RangeError)
    expect(() => cache.set('c', 'C', Number.NaN)).toThrow(RangeError)
    expect(() => new RepriseLruCache<string>(-1, 1)).toThrow(RangeError)
    expect(() => new RepriseLruCache<string>(1, -1)).toThrow(RangeError)
    expect(new RepriseLruCache<string>(1, 2.9).countLimit).toBe(2)
  })
})

describe('decoded picture cost and the top crop', () => {
  it('costs a decoded picture as bytes per row times height, 4 bytes per pixel by default', () => {
    expect(decodedImageBytes(400, 225)).toBe(400 * 225 * 4)
    expect(decodedImageBytes(100, 10, 512)).toBe(5120)
    expect([decodedImageBytes(0, 10), decodedImageBytes(10, 0), decodedImageBytes(-1, 10), decodedImageBytes(10, 10, 0)]).toEqual([0, 0, 0, 0])
  })

  it('cuts at most half the height from the top and rounds to the nearest row', () => {
    expect(topCropRows(1000, 0)).toBe(0)
    expect(topCropRows(1000, 0.1)).toBe(100)
    expect(topCropRows(1000, 0.8)).toBe(500)
    expect(topCropRows(1000, -0.5)).toBe(0)
    expect(topCropRows(1000)).toBe(0)
    expect(topCropRows(1000, Number.NaN)).toBe(0)
    expect(topCropRows(10, 0.25)).toBe(3)
    expect(topCropRows(9, 0.5)).toBe(5)
    expect(topCropRows(0, 0.1)).toBe(0)
  })

  it('gives the remaining rectangle below the cropped rows, or nothing when no row is cut', () => {
    expect(topCropRect(200, 1000, 0.1)).toEqual({ x: 0, y: 100, width: 200, height: 900 })
    expect(topCropRect(200, 1000, 0)).toBeNull()
    expect(topCropRect(200, 1000, -1)).toBeNull()
    expect(topCropRect(0, 1000, 0.1)).toBeNull()
  })
})

describe('the reader pool of recent movies', () => {
  it('reuses one reader per movie and size class', () => {
    const opened: number[] = []
    const pool = new RepriseReaderPool<{ limit: number; n: number }>(4)
    const open = (limit: number) => {
      opened.push(limit)
      return { limit, n: opened.length }
    }
    const first = pool.reader('/movies/a.mp4', 400, open)
    const same = pool.reader('/movies/a.mp4', 1000, open)
    expect(same).toBe(first)
    expect(opened).toEqual([1024])
    const large = pool.reader('/movies/a.mp4', 2000, open)
    const full = pool.reader('/movies/a.mp4', 4000, open)
    expect([large.limit, full.limit]).toEqual([2048, 0])
    expect([first, large, full].every(reader => opened.length === 3)).toBe(true)
    expect(pool.size).toBe(3)
    expect(pool.keys()).toEqual(['/movies/a.mp4|1024', '/movies/a.mp4|2048', '/movies/a.mp4|0'])
  })

  it('keeps at most six readers and evicts the least recently used one', () => {
    const pool = new RepriseReaderPool<number>()
    let next = 0
    const open = () => ++next
    for (const name of ['m0', 'm1', 'm2', 'm3', 'm4', 'm5']) pool.reader(name, 400, open)
    expect(pool.size).toBe(6)
    expect(pool.reader('m0', 400, open)).toBe(1)
    expect(pool.keys()).toEqual(['m1|1024', 'm2|1024', 'm3|1024', 'm4|1024', 'm5|1024', 'm0|1024'])
    expect(pool.reader('m6', 400, open)).toBe(7)
    expect(pool.size).toBe(6)
    expect(pool.keys()).toEqual(['m2|1024', 'm3|1024', 'm4|1024', 'm5|1024', 'm0|1024', 'm6|1024'])
    expect(pool.reader('m2', 400, () => 99)).toBe(3)
  })

  it('opens a reader without keeping it when the pool holds none, and can be cleared', () => {
    const none = new RepriseReaderPool<number>(0)
    expect([none.reader('/m', 400, () => 7), none.reader('/m', 400, () => 8)]).toEqual([7, 8])
    expect(none.size).toBe(0)
    const pool = new RepriseReaderPool<number>(2)
    pool.reader('/m', 400, () => 1)
    pool.clear()
    expect([pool.size, pool.keys()]).toEqual([0, []])
    expect(() => new RepriseReaderPool<number>(-1)).toThrow(RangeError)
  })
})

describe('the combined image cache', () => {
  it('keeps previews and thumbnails apart and includes the top crop in the key', () => {
    const cache = new RepriseImageCache<string>({ previewBytes: 100, previewCount: 10, thumbnailBytes: 100, thumbnailCount: 10, readerCount: 2 })
    expect(cache.set('file:///a.heic', 400, 0, 'thumb', 30)).toBe(true)
    expect(cache.set('file:///a.heic', 800, 0, 'full', 30)).toBe(true)
    expect(cache.thumbnails.keys()).toEqual(['file:///a.heic:400:0'])
    expect(cache.previews.keys()).toEqual(['file:///a.heic:800:0'])
    expect([cache.get('file:///a.heic', 400), cache.get('file:///a.heic', 800)]).toEqual(['thumb', 'full'])
    cache.set('file:///a.heic', 400, 0.05, 'cropped', 30)
    expect(cache.get('file:///a.heic', 400)).toBe('thumb')
    expect(cache.get('file:///a.heic', 400, 0.05)).toBe('cropped')
    expect(cache.delete('file:///a.heic', 400, 0.05)).toBe(true)
    expect(cache.get('file:///a.heic', 400, 0.05)).toBeUndefined()
    cache.clear()
    expect([cache.previews.size, cache.thumbnails.size, cache.readers.size]).toEqual([0, 0, 0])
  })

  it('evicts from the thumbnail cache on its own smaller limits and opens readers through the same cache', () => {
    const cache = new RepriseImageCache<string, number>({ thumbnailBytes: 10, thumbnailCount: 2, previewBytes: 1000, previewCount: 2, readerCount: 1 })
    cache.set('file:///t1', 400, 0, 'T1', 6)
    cache.set('file:///t2', 400, 0, 'T2', 6)
    expect(cache.thumbnails.keys()).toEqual(['file:///t2:400:0'])
    cache.set('file:///p1', 1024, 0, 'P1', 100)
    cache.set('file:///p2', 1024, 0, 'P2', 100)
    cache.set('file:///p3', 1024, 0, 'P3', 100)
    expect(cache.previews.keys()).toEqual(['file:///p2:1024:0', 'file:///p3:1024:0'])
    expect(cache.thumbnails.size).toBe(1)
    let next = 0
    const open = () => ++next
    expect(cache.reader('/movies/a.mp4', 400, open)).toBe(1)
    expect(cache.reader('/movies/a.mp4', 400, open)).toBe(1)
    expect(cache.reader('/movies/b.mp4', 400, open)).toBe(2)
    expect(cache.readers.size).toBe(1)
    expect(cache.reader('/movies/b.mp4', 400, () => 99)).toBe(2)
  })
})
