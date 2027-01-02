/**
 * Reprise's capture thumbnail, from `Sources/Reprise/CaptureImageProcessor.swift:92-99` and the `resized`
 * helper at `:280-289`: the screen is shrunk so that its longer side is at most 400px, then encoded at quality
 * 0.6 (HEIC, with a JPEG at 0.7 when HEIC fails).
 *
 * Solum's Timeline already keeps 640px WebP copies of pictures in `thumbnails.ts`; this module is the
 * Reprise-sized thumbnail and shares only the CSP-safe data-URL reader with it. Canvas encoders cannot write
 * HEIC, so the browser keeps the same 400px and quality 0.6 with WebP and falls back to JPEG at 0.7.
 */
import { dataUrlBlob } from './thumbnails'
import { decodedImageBytes } from './repriseImageCache'

/** The longer side of the thumbnail, `maxDimension: 400` in CaptureImageProcessor.swift:92. */
export const THUMBNAIL_MAX_DIMENSION = 400
/** Quality 0.6 of Reprise's HEIC thumbnail (CaptureImageProcessor.swift:93). */
export const THUMBNAIL_QUALITY = 0.6
/** Quality 0.7 of Reprise's JPEG thumbnail when HEIC cannot be encoded (CaptureImageProcessor.swift:96). */
export const THUMBNAIL_FALLBACK_QUALITY = 0.7
/** The lossy format a canvas encodes, used in place of HEIC. */
export const THUMBNAIL_TYPE = 'image/webp'
/** The fallback format, matching Reprise's JPEG fallback. */
export const THUMBNAIL_FALLBACK_TYPE = 'image/jpeg'

export interface ThumbnailDimensions {
  width: number
  height: number
  /** Whether the picture was larger than `maxDimension` and had to be shrunk. */
  scaled: boolean
}

/**
 * The dimensions `resized(_:maxDimension:)` produces: a picture already no larger than `maxDimension` keeps
 * its size; otherwise both sides scale by `maxDimension / longest` and truncate, never below 1px.
 */
export function thumbnailDimensions(width: number, height: number, maxDimension = THUMBNAIL_MAX_DIMENSION): ThumbnailDimensions {
  if (!Number.isFinite(width) || !Number.isFinite(height) || width < 1 || height < 1) throw new RangeError('width and height must be at least 1')
  if (!Number.isFinite(maxDimension) || maxDimension < 1) throw new RangeError('maxDimension must be at least 1')
  const longest = Math.max(width, height)
  if (longest <= maxDimension) return { width, height, scaled: false }
  const scale = maxDimension / longest
  return {
    width: Math.max(1, Math.trunc(width * scale)),
    height: Math.max(1, Math.trunc(height * scale)),
    scaled: true,
  }
}

/** The bytes a decoded thumbnail costs in the image cache: `bytesPerRow * height` with 4-byte RGBA pixels. */
export function thumbnailByteCost(width: number, height: number): number {
  return decodedImageBytes(width, height)
}

export interface ThumbnailEstimate extends ThumbnailDimensions {
  /** The decoded RGBA bytes the thumbnail occupies, the value the cache counts. */
  decodedBytes: number
}

/**
 * The thumbnail's dimensions and the decoded bytes it will cost, so a caller can budget the cache before
 * encoding. The encoded file itself is smaller.
 */
export function estimateThumbnail(sourceWidth: number, sourceHeight: number, maxDimension = THUMBNAIL_MAX_DIMENSION): ThumbnailEstimate {
  const dimensions = thumbnailDimensions(sourceWidth, sourceHeight, maxDimension)
  return { ...dimensions, decodedBytes: thumbnailByteCost(dimensions.width, dimensions.height) }
}

/** The byte length of the payload of a `data:` address. */
export function dataUrlBytes(dataUrl: string): number {
  const comma = dataUrl.indexOf(',')
  if (comma < 0) return 0
  const head = dataUrl.slice(0, comma)
  const body = dataUrl.slice(comma + 1)
  if (!/;base64(?:;|$)/i.test(head)) return new TextEncoder().encode(decodeURIComponent(body)).length
  const padding = body.endsWith('==') ? 2 : body.endsWith('=') ? 1 : 0
  return Math.max(0, Math.floor(body.length * 3 / 4) - padding)
}

export interface ShrinkToThumbnailOptions {
  maxDimension?: number
  type?: string
  quality?: number
  fallbackType?: string
  fallbackQuality?: number
}

export interface ShrunkThumbnail {
  dataUrl: string
  width: number
  height: number
  scaled: boolean
  /** The encoded bytes of the data URL. */
  bytes: number
}

function isDataUrlOfType(dataUrl: string, type: string): boolean {
  const comma = dataUrl.indexOf(',')
  const head = (comma < 0 ? dataUrl : dataUrl.slice(0, comma)).split(';')[0].trim().toLowerCase()
  return head === `data:${type.toLowerCase()}`
}

/**
 * Shrinks a picture to a 400px thumbnail with `createImageBitmap` and a canvas, at quality 0.6. When the
 * canvas cannot write the first format (it silently returns PNG), the same canvas is encoded as the JPEG
 * fallback at 0.7. Returns null when the runtime has no `createImageBitmap` or canvas, so the caller can show
 * the original; a picture that cannot be read rejects, and the bitmap is closed either way.
 */
export async function shrinkToThumbnail(source: Blob | string, options: ShrinkToThumbnailOptions = {}): Promise<ShrunkThumbnail | null> {
  if (typeof document === 'undefined' || typeof createImageBitmap !== 'function') return null
  const {
    maxDimension = THUMBNAIL_MAX_DIMENSION,
    type = THUMBNAIL_TYPE,
    quality = THUMBNAIL_QUALITY,
    fallbackType = THUMBNAIL_FALLBACK_TYPE,
    fallbackQuality = THUMBNAIL_FALLBACK_QUALITY,
  } = options
  const bitmap = await createImageBitmap(typeof source === 'string' ? dataUrlBlob(source) : source)
  try {
    const { width, height, scaled } = thumbnailDimensions(bitmap.width, bitmap.height, maxDimension)
    const canvas = document.createElement('canvas')
    canvas.width = width
    canvas.height = height
    const context = canvas.getContext('2d')
    if (!context) throw new Error('The picture could not be drawn for its thumbnail.')
    context.drawImage(bitmap, 0, 0, width, height)
    let dataUrl = canvas.toDataURL(type, quality)
    if (!isDataUrlOfType(dataUrl, type)) dataUrl = canvas.toDataURL(fallbackType, fallbackQuality)
    return { dataUrl, width, height, scaled, bytes: dataUrlBytes(dataUrl) }
  } finally {
    bitmap.close()
  }
}
