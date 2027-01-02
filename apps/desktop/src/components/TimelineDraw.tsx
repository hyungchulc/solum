import { useEffect, useId, useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode, type RefObject } from 'react'
import type { AnnotationPoint, AnnotationRect } from '../../../../packages/core/src/capture/annotation'
import { isImeEvent } from '../commandPalette'
import { useI18n } from '../i18n'
import { pressed } from '../shortcuts'
import { cutOut, nudge, pointInPicture, regionOf, roundTheBox, smoothPath, wholePicture, type Mark } from '../timelineDraw'

export interface Drawing {
  /** Whether the part went along with the question. Until then the drawing stays. */
  use: (mark: Mark) => Promise<boolean>
  leave: () => void
}

/** The picture of the timeline, and over it what the user draws to mark a part. Nothing of the drawing is kept, only the box around it goes on. */
export function TimelineDraw({ image, drawing, children }: { image: RefObject<HTMLImageElement | null>; drawing?: Drawing; children: ReactNode }) {
  const { t } = useI18n(), hint = useId()
  const [strokes, setStrokes] = useState<AnnotationPoint[][]>([]), [box, setBox] = useState<AnnotationRect>(), [busy, setBusy] = useState(false)
  /** While a line is being drawn, nothing is said about where it is. */
  const [drawn, setDrawn] = useState(true)
  const surface = useRef<SVGSVGElement>(null), pointer = useRef<number>(undefined)
  const on = !!drawing
  useEffect(() => {
    setStrokes([]); setBox(undefined); setBusy(false); setDrawn(true); pointer.current = undefined
    if (on) surface.current?.focus()
  }, [on])

  const size = { width: image.current?.naturalWidth || 1600, height: image.current?.naturalHeight || 1000 }
  const region = box ?? regionOf(strokes)
  const pointOf = (event: PointerEvent) => pointInPicture({ x: event.clientX, y: event.clientY }, surface.current!.getBoundingClientRect(), size)
  const down = (event: PointerEvent) => {
    if (event.button || busy || pointer.current !== undefined) return
    pointer.current = event.pointerId
    surface.current!.setPointerCapture?.(event.pointerId)
    const point = pointOf(event)
    setDrawn(false); setBox(undefined); setStrokes(all => [...all, [point]])
  }
  const move = (event: PointerEvent) => {
    if (pointer.current === undefined || pointer.current !== event.pointerId) return
    const point = pointOf(event)
    setStrokes(all => {
      const line = all.at(-1), last = line?.at(-1)
      return !last || Math.hypot(point.x - last.x, point.y - last.y) < 0.002 ? all : [...all.slice(0, -1), [...line!, point]]
    })
  }
  const up = (event: PointerEvent) => {
    if (pointer.current === undefined || pointer.current !== event.pointerId) return
    pointer.current = undefined
    setDrawn(true)
    // A click draws nothing, and neither does a line that the system took away.
    setStrokes(all => event.type === 'pointercancel' || (all.at(-1)?.length ?? 0) < 2 ? all.slice(0, -1) : all)
  }
  const use = async () => {
    if (!region || busy || !drawing) return
    setBusy(true)
    const picture = image.current ? cutOut(image.current, region) : undefined
    // The whole picture goes beside the marked part, only together with it (issue 954).
    const whole = picture && image.current ? wholePicture(image.current, box ? [roundTheBox(box)] : strokes) : undefined
    if (!await drawing.use({ region, ...(picture && { picture }), ...(whole && { whole }) })) setBusy(false)
  }
  const key = (event: KeyboardEvent) => {
    // Escape goes on to the timeline, which leaves the drawing first.
    if (isImeEvent(event)) return
    const here = event.target === surface.current, move = pressed(event, 'moveBox'), resize = pressed(event, 'sizeBox')
    if (here && pressed(event, 'useMarked')) { event.preventDefault(); event.stopPropagation(); if (!event.repeat) void use(); return }
    if (!move && !resize && !pressed(event, 'oldest') && !pressed(event, 'newest')) return
    // Another capture would come into the middle, and the drawing would be gone.
    event.preventDefault(); event.stopPropagation()
    if (here && (move || resize) && !busy) setBox(region ? nudge(region, event.key, resize) : { x: 0.35, y: 0.35, width: 0.3, height: 0.3 })
  }
  const undo = () => { if (box) setBox(undefined); else setStrokes(all => all.slice(0, -1)) }
  const clear = () => { setBox(undefined); setStrokes([]) }
  const percent = (value: number) => Math.round(value * 100)

  return <>
    <div className="timeline-picture">
      {children}
      {on && <svg ref={surface} className="timeline-draw" viewBox={`0 0 ${size.width} ${size.height}`} tabIndex={0} role="application" aria-label={t('Picture of the screen to draw on')} aria-describedby={hint}
        onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up} onKeyDown={key}>
        {!box && strokes.map((points, index) => <g key={index}><path className="timeline-draw-edge" d={smoothPath(points, size)}/><path className="timeline-draw-line" d={smoothPath(points, size)}/></g>)}
        {region && <rect x={region.x * size.width} y={region.y * size.height} width={region.width * size.width} height={region.height * size.height}/>}
      </svg>}
    </div>
    {on && <div className="timeline-draw-tools" onKeyDown={key}>
      <p id={hint} className="muted">{t('Draw around what you want to ask about. By keyboard: the arrow keys move a box, with Shift they change its size, and Enter uses it.')}</p>
      <p role="status" className="sr-only">{region && drawn ? t('Marked: {left}% to {right}% from the left, {top}% to {bottom}% from the top.', {
        left: percent(region.x), right: percent(region.x + region.width), top: percent(region.y), bottom: percent(region.y + region.height) }) : ''}</p>
      <div className="actions">
        <button type="button" className="btn" disabled={!region || busy} onClick={undo}>{t('Undo')}</button>
        <button type="button" className="btn" disabled={!region || busy} onClick={clear}>{t('Clear the drawing')}</button>
        <button type="button" className="btn" title={t('Cancel') + ' (Esc)'} onClick={drawing.leave}>{t('Cancel')}</button>
        <button type="button" className="btn primary" disabled={!region || busy} onClick={() => void use()}>{t('Use this part')}</button>
      </div>
    </div>}
  </>
}
