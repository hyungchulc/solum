/**
 * Reprise's image cache, ported from `Sources/Reprise/MemoryImage.swift:6-51`.
 *
 * Reprise keeps two `NSCache`s of decoded pictures: previews are capped at 96 MB and 4 pictures, thumbnails
 * (pictures asked for at 512px or less) at 8 MB and 100 pictures. Both caps count decoded bytes, the cost of a
 * picture being `bytesPerRow * height`, and the least recently used picture leaves first when either cap is
 * exceeded. A third pool keeps one frame reader per recently viewed movie and size class, at most 6 readers,
 * because scrubbing stays within one movie.
 *
 * Nothing here decodes or draws: callers look pictures up, store them with their byte cost, and open readers.
 */

/** Bytes of decoded previews Reprise keeps (`previews.totalCostLimit`). */
export const FULL_BYTE_LIMIT = 96 * 1024 * 1024
/** Number of previews Reprise keeps (`previews.countLimit`). */
export const FULL_COUNT_LIMIT = 4
/** Bytes of decoded thumbnails Reprise keeps (`thumbnails.totalCostLimit`). */
export const THUMBNAIL_BYTE_LIMIT = 8 * 1024 * 1024
/** Number of thumbnails Reprise keeps (`thumbnails.countLimit`). */
export const THUMBNAIL_COUNT_LIMIT = 100
/** At or below this size a picture is cached as a thumbnail, as `maxPixels <= 512` in MemoryImage.swift:18. */
export const THUMBNAIL_MAX_PIXELS = 512
/** Number of frame readers kept at once, as `readerOrder.count > 6` in MemoryImage.swift:47. */
export const READER_COUNT_LIMIT = 6

export interface LruCacheEntry<T> {
  value: T
  cost: number
}

/** A cache capped by both the byte cost it holds and the number of entries, least recently used first out. */
export class RepriseLruCache<T> {
  readonly byteLimit: number
  readonly countLimit: number
  private readonly entries = new Map<string, LruCacheEntry<T>>()
  private byteTotal = 0

  constructor(byteLimit: number, countLimit: number) {
    if (!Number.isFinite(byteLimit) || byteLimit < 0) throw new RangeError('byteLimit must be a finite number of at least 0')
    if (!Number.isFinite(countLimit) || countLimit < 0) throw new RangeError('countLimit must be a finite number of at least 0')
    this.byteLimit = byteLimit
    this.countLimit = Math.floor(countLimit)
  }

  /** How many entries are held. */
  get size(): number { return this.entries.size }

  /** The byte cost of everything held. */
  get bytes(): number { return this.byteTotal }

  /** The keys from least to most recently used. */
  keys(): string[] { return [...this.entries.keys()] }

  has(key: string): boolean { return this.entries.has(key) }

  /** Looks a picture up; a hit becomes the most recently used entry. */
  get(key: string): T | undefined {
    const entry = this.entries.get(key)
    if (!entry) return undefined
    this.entries.delete(key)
    this.entries.set(key, entry)
    return entry.value
  }

  /**
   * Stores a picture with its byte cost. An entry whose own cost is over the byte limit is not kept, as an
   * `NSCache` object larger than its `totalCostLimit` is evicted at once. Returns whether it was kept.
   */
  set(key: string, value: T, cost: number): boolean {
    if (!Number.isFinite(cost) || cost < 0) throw new RangeError('cost must be a finite number of at least 0')
    const previous = this.entries.get(key)
    if (previous) {
      this.entries.delete(key)
      this.byteTotal -= previous.cost
    }
    if (this.countLimit < 1 || cost > this.byteLimit) return false
    this.entries.set(key, { value, cost })
    this.byteTotal += cost
    this.trim()
    return true
  }

  delete(key: string): boolean {
    const entry = this.entries.get(key)
    if (!entry) return false
    this.remove(key, entry)
    return true
  }

  clear(): void {
    this.entries.clear()
    this.byteTotal = 0
  }

  private remove(key: string, entry: LruCacheEntry<T>): void {
    this.entries.delete(key)
    this.byteTotal -= entry.cost
  }

  private trim(): void {
    while (this.entries.size > 0 && (this.entries.size > this.countLimit || this.byteTotal > this.byteLimit)) {
      const oldest = this.entries.keys().next().value as string
      const entry = this.entries.get(oldest)!
      this.remove(oldest, entry)
    }
  }
}

/**
 * The cost Reprise gives a decoded picture in its cache: `bytesPerRow * height` (MemoryImage.swift:35).
 * Without an explicit row stride, a 4-byte RGBA pixel is assumed.
 */
export function decodedImageBytes(width: number, height: number, bytesPerRow?: number): number {
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) return 0
  const row = bytesPerRow === undefined ? width * 4 : bytesPerRow
  if (!Number.isFinite(row) || row <= 0) return 0
  return row * height
}

/**
 * Rows cut from the top of a picture: `Int((height * min(0.5, max(0, topCrop))).rounded())`
 * (MemoryImage.swift:30). The share is clamped between 0 and half the height.
 */
export function topCropRows(height: number, topCrop = 0): number {
  if (!Number.isFinite(height) || height <= 0) return 0
  const share = Number.isFinite(topCrop) ? topCrop : 0
  return Math.round(height * Math.min(0.5, Math.max(0, share)))
}

export interface TopCropRect {
  x: number
  y: number
  width: number
  height: number
}

/**
 * The part of a picture left after cutting `rows` from the top, or null when nothing is cut
 * (the `cgImage.cropping(to:)` rect of MemoryImage.swift:31-34).
 */
export function topCropRect(width: number, height: number, topCrop = 0): TopCropRect | null {
  const rows = topCropRows(height, topCrop)
  if (rows <= 0 || !Number.isFinite(width) || width <= 0 || height - rows <= 0) return null
  return { x: 0, y: rows, width, height: height - rows }
}

export type ImageCacheClass = 'full' | 'thumbnail'

/** Which of the two caches a picture belongs in: thumbnails at 512px or less, previews above. */
export function cacheClassFor(maxPixels: number): ImageCacheClass {
  return maxPixels <= THUMBNAIL_MAX_PIXELS ? 'thumbnail' : 'full'
}

/** The cache key of Reprise, `"\(url.absoluteString):\(maxPixels):\(topCrop)"`. */
export function imageCacheKey(url: string | URL, maxPixels: number, topCrop = 0): string {
  return `${typeof url === 'string' ? url : url.href}:${maxPixels}:${topCrop}`
}

/** The pixel size a frame reader decodes at: 1024 up to 1024px, 2048 up to 2048px, otherwise the full size. */
export function readerLimitFor(maxPixels: number): number {
  return maxPixels <= 1024 ? 1024 : maxPixels <= 2048 ? 2048 : 0
}

/** The reader key of Reprise, `"\(movie.path)|\(limit)"`. */
export function readerKeyFor(moviePath: string, limit: number): string {
  return `${moviePath}|${limit}`
}

/** One frame reader per recently viewed movie and size class, with the same 6-entry LRU as ImageCache.reader. */
export class RepriseReaderPool<R> {
  readonly countLimit: number
  private readonly readers = new Map<string, R>()
  private readonly order: string[] = []

  constructor(countLimit = READER_COUNT_LIMIT) {
    if (!Number.isFinite(countLimit) || countLimit < 0) throw new RangeError('countLimit must be a finite number of at least 0')
    this.countLimit = Math.floor(countLimit)
  }

  get size(): number { return this.readers.size }

  /** The reader keys from least to most recently used. */
  keys(): string[] { return [...this.order] }

  /**
   * Returns the reader for this movie and size class, opening one when none is cached and evicting the least
   * recently used reader past the limit. `open` receives the reader's pixel limit (0 for the full size).
   */
  reader(moviePath: string, maxPixels: number, open: (limit: number) => R): R {
    const limit = readerLimitFor(maxPixels)
    const key = readerKeyFor(moviePath, limit)
    if (this.readers.has(key)) {
      this.touch(key)
      return this.readers.get(key) as R
    }
    const reader = open(limit)
    if (this.countLimit < 1) return reader
    this.readers.set(key, reader)
    this.order.push(key)
    while (this.order.length > this.countLimit) {
      const oldest = this.order.shift() as string
      this.readers.delete(oldest)
    }
    return reader
  }

  clear(): void {
    this.readers.clear()
    this.order.length = 0
  }

  private touch(key: string): void {
    const at = this.order.indexOf(key)
    if (at >= 0) this.order.splice(at, 1)
    this.order.push(key)
  }
}

export interface RepriseImageCacheLimits {
  previewBytes?: number
  previewCount?: number
  thumbnailBytes?: number
  thumbnailCount?: number
  readerCount?: number
}

/**
 * The two image caches and the reader pool of Reprise's ImageCache, with the same defaults. Limits may be
 * lowered for tests.
 */
export class RepriseImageCache<T, R = unknown> {
  readonly previews: RepriseLruCache<T>
  readonly thumbnails: RepriseLruCache<T>
  readonly readers: RepriseReaderPool<R>

  constructor(limits: RepriseImageCacheLimits = {}) {
    this.previews = new RepriseLruCache<T>(limits.previewBytes ?? FULL_BYTE_LIMIT, limits.previewCount ?? FULL_COUNT_LIMIT)
    this.thumbnails = new RepriseLruCache<T>(limits.thumbnailBytes ?? THUMBNAIL_BYTE_LIMIT, limits.thumbnailCount ?? THUMBNAIL_COUNT_LIMIT)
    this.readers = new RepriseReaderPool<R>(limits.readerCount ?? READER_COUNT_LIMIT)
  }

  cacheFor(maxPixels: number): RepriseLruCache<T> {
    return cacheClassFor(maxPixels) === 'thumbnail' ? this.thumbnails : this.previews
  }

  get(url: string | URL, maxPixels: number, topCrop = 0): T | undefined {
    return this.cacheFor(maxPixels).get(imageCacheKey(url, maxPixels, topCrop))
  }

  set(url: string | URL, maxPixels: number, topCrop: number, image: T, cost: number): boolean {
    return this.cacheFor(maxPixels).set(imageCacheKey(url, maxPixels, topCrop), image, cost)
  }

  delete(url: string | URL, maxPixels: number, topCrop = 0): boolean {
    return this.cacheFor(maxPixels).delete(imageCacheKey(url, maxPixels, topCrop))
  }

  reader(moviePath: string, maxPixels: number, open: (limit: number) => R): R {
    return this.readers.reader(moviePath, maxPixels, open)
  }

  clear(): void {
    this.previews.clear()
    this.thumbnails.clear()
    this.readers.clear()
  }
}
