import type { AnnotationPoint, AnnotationRect } from '../../../packages/core/src/capture/annotation'
import { computeAnnotationCropRect, fitCropWithinMaxEdge } from '../../../packages/core/src/capture/annotationCrop'

/** What was marked: where it is, from 0 to 1 of the picture, and that part of it as Base64 of a JPEG, when it could be cut out. */
export interface Mark { region: AnnotationRect; picture?: string }
interface Size { width: number; height: number }

/** An underline or a dot marks something too. */
const LEAST = 0.02, STEP = 0.02, MAX_EDGE = 1280
const within = (value: number, most = 1) => Math.min(Math.max(value, 0), most)

/** Where a pointer is in the picture, from 0 to 1. The picture is centered in its box, with bars at two sides where the box has another shape. */
export function pointInPicture({ x, y }: AnnotationPoint, box: Size & { left: number; top: number }, picture: Size): AnnotationPoint {
  const scale = Math.min(box.width / picture.width, box.height / picture.height) || 1
  const width = picture.width * scale, height = picture.height * scale
  return { x: within((x - box.left - (box.width - width) / 2) / width), y: within((y - box.top - (box.height - height) / 2) / height) }
}

/** The box around everything that was drawn. */
export function regionOf(strokes: readonly (readonly AnnotationPoint[])[]): AnnotationRect | undefined {
  const points = strokes.flat()
  if (!points.length) return undefined
  const side = (values: number[]): [start: number, size: number] => {
    const start = Math.min(...values), size = Math.max(...values) - start
    return size >= LEAST ? [start, size] : [within(start - (LEAST - size) / 2, 1 - LEAST), LEAST]
  }
  const [x, width] = side(points.map(point => point.x)), [y, height] = side(points.map(point => point.y))
  return { x, y, width, height }
}

/** One press of an arrow key: moves the box, or its right and lower edge. */
export function nudge({ x, y, width, height }: AnnotationRect, key: string, resize: boolean): AnnotationRect {
  const right = key === 'ArrowRight' ? STEP : key === 'ArrowLeft' ? -STEP : 0, down = key === 'ArrowDown' ? STEP : key === 'ArrowUp' ? -STEP : 0
  return resize ? { x, y, width: Math.max(LEAST, within(width + right, 1 - x)), height: Math.max(LEAST, within(height + down, 1 - y)) }
    : { x: within(x + right, 1 - width), y: within(y + down, 1 - height), width, height }
}

/** A line through the points without corners, for a `path` in a picture of this size. */
export function smoothPath(points: readonly AnnotationPoint[], { width, height }: Size): string {
  const at = ({ x, y }: AnnotationPoint) => `${Math.round(x * width)} ${Math.round(y * height)}`
  return points.map((point, index) => {
    const next = points[index + 1]
    return !index ? 'M' + at(point) : next ? `Q${at(point)} ${at({ x: (point.x + next.x) / 2, y: (point.y + next.y) / 2 })}` : 'L' + at(point)
  }).join('')
}

/** Without one, such as in a web view that cannot draw this picture, the text still goes along. */
export function cutOut(image: HTMLImageElement, region: AnnotationRect): string | undefined {
  try {
    const { x, y, width, height } = computeAnnotationCropRect(region, { width: image.naturalWidth, height: image.naturalHeight })
    const canvas = Object.assign(document.createElement('canvas'), fitCropWithinMaxEdge({ width, height }, MAX_EDGE))
    canvas.getContext('2d')!.drawImage(image, x, y, width, height, 0, 0, canvas.width, canvas.height)
    return /^data:image\/jpeg;base64,(.+)$/.exec(canvas.toDataURL('image/jpeg', 0.85))?.[1]
  } catch {
    return undefined
  }
}
