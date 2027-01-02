import { useId, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import {
  ANSWER_DRAWING_BOX, smoothAnswerPath,
  type AnswerDrawing as Drawing, type AnswerDrawingShape,
} from '../../../../packages/core/src/capture/answerDrawing'
import { useI18n, type MessageKey } from '../i18n'
import { pictureBoxOf, picturePoint, pictureRadius, type PictureBox } from '../pictureAnswer'

/**
 * Draws a drawn answer (issue 954) that `parseDrawnAnswer` and `sanitizeAnswerDrawing` have already made
 * safe: only the six known shapes, coordinates from 0 to 1, and no link, address, script or markup in a
 * label. This component makes every mark itself out of SVG lines, boxes, circles, curves and text — it
 * loads nothing and creates no link, image or script, so an unknown shape, a script or an address can
 * never get onto the screen through it.
 *
 * The picture itself is hidden from screen readers (`aria-hidden`), and beside it an ordered list of its
 * parts is read in their own words ("Line from 10%, 20% to 50%, 20%", ...), so VoiceOver reads the drawing
 * as a list of its parts in the order they were drawn. The same words are what a copied answer carries.
 *
 * Colours are the app's semantic tokens only (`--label-primary`, `--accent`, `--fill-subtle`, ...), so the
 * drawing follows light and dark appearances and every accent, and the label text scales with the text
 * size setting. Styles stay inline so this lane does not touch the shared style sheet or locale hot files
 * beyond the text keys it needs.
 *
 * A drawing whose `place` is `"picture"` stands on the picture itself ("this part here is the lens") instead
 * of in a card of its own: `PictureAnswerDrawing` lays its shapes over the shown picture in the picture's own
 * 0–1 coordinates, filling the same box the mark is drawn in, so they stay on the marked spot when the
 * picture is resized, zoomed or moved, and the answer card leaves them out of its own body. The parts in
 * words are still read from the card (`AnswerDrawingParts`), so VoiceOver reads both kinds of drawing as an
 * ordered list of its parts, and a copied answer carries the same words.
 */

type Translate = (key: MessageKey, params?: Record<string, string | number>) => string

const percent = (value: number): number => Math.round(value * 100)
const at = (value: number, size: number): number => Math.round(value * size)

/** One part of the drawing in words, numbered from 0 to 100 from the top left of the canvas. */
export function partDescription(shape: AnswerDrawingShape, t: Translate): string {
  switch (shape.kind) {
    case 'line':
      return t('Line from {x1}%, {y1}% to {x2}%, {y2}%', {
        x1: percent(shape.from.x), y1: percent(shape.from.y), x2: percent(shape.to.x), y2: percent(shape.to.y),
      })
    case 'arrow':
      return t('Arrow from {x1}%, {y1}% to {x2}%, {y2}%', {
        x1: percent(shape.from.x), y1: percent(shape.from.y), x2: percent(shape.to.x), y2: percent(shape.to.y),
      })
    case 'box':
      return t('Box at {x}%, {y}%, {width}% wide, {height}% tall', {
        x: percent(shape.x), y: percent(shape.y), width: percent(shape.width), height: percent(shape.height),
      })
    case 'circle':
      return t('Circle at {x}%, {y}% with radius {r}%', { x: percent(shape.x), y: percent(shape.y), r: percent(shape.r) })
    case 'curve': {
      const first = shape.points[0]!, last = shape.points[shape.points.length - 1]!
      return t('Curve from {x1}%, {y1}% to {x2}%, {y2}%', {
        x1: percent(first.x), y1: percent(first.y), x2: percent(last.x), y2: percent(last.y),
      })
    }
    case 'label':
      return t('Label “{text}” at {x}%, {y}%', { text: shape.text, x: percent(shape.x), y: percent(shape.y) })
  }
}

/** The parts of a drawing in words, in the order they are drawn. */
export function answerDrawingParts(drawing: Drawing, t: Translate): string[] {
  return drawing.shapes.map(shape => partDescription(shape, t))
}

const LINE = { stroke: 'var(--label-primary)', strokeWidth: 2, fill: 'none' } as const
const ACCENT_LINE = { stroke: 'var(--accent)', strokeWidth: 2, fill: 'none' } as const
const SHAPE_FILL = { fill: 'none', stroke: 'var(--label-primary)', strokeWidth: 2 } as const
/** A picture can have any colour, so what is drawn over it has an edge, as the line of the pen has. */
const EDGE = { stroke: 'var(--accent-contrast)', strokeWidth: 6, fill: 'none' } as const

/** A label begins where the model put it, or as far to the left of that as it needs to be read whole. `size` is in units of the drawing. */
function Label({ text, x, y, size, width, edge }: { text: string; x: number; y: number; size: number; width: number; edge?: boolean }) {
  const node = useRef<SVGTextElement>(null), [left, setLeft] = useState(x)
  useLayoutEffect(() => { setLeft(Math.max(0, Math.min(x, width - (node.current?.getComputedTextLength?.() ?? 0) - size / 2))) }, [text, x, size, width])
  return <text ref={node} x={left} y={y} style={{ fill: 'var(--label-primary)', fontSize: `calc(${size}px * var(--text-scale))`, fontWeight: 500, ...(edge && { ...EDGE, fill: 'var(--label-primary)', strokeWidth: 4, strokeLinejoin: 'round', paintOrder: 'stroke', fontWeight: 600 }) }}>{text}</text>
}

function Shape({ shape, marker }: { shape: AnswerDrawingShape; marker: string }) {
  const width = ANSWER_DRAWING_BOX.width, height = ANSWER_DRAWING_BOX.height
  switch (shape.kind) {
    case 'line':
      return <line x1={at(shape.from.x, width)} y1={at(shape.from.y, height)} x2={at(shape.to.x, width)} y2={at(shape.to.y, height)} vectorEffect="non-scaling-stroke" style={LINE} />
    case 'arrow':
      return <line x1={at(shape.from.x, width)} y1={at(shape.from.y, height)} x2={at(shape.to.x, width)} y2={at(shape.to.y, height)} vectorEffect="non-scaling-stroke" markerEnd={marker} style={ACCENT_LINE} />
    case 'box':
      return <rect x={at(shape.x, width)} y={at(shape.y, height)} width={at(shape.width, width)} height={at(shape.height, height)} rx={8} vectorEffect="non-scaling-stroke" style={{ ...SHAPE_FILL, fill: 'var(--fill-subtle)' }} />
    case 'circle':
      return <circle cx={at(shape.x, width)} cy={at(shape.y, height)} r={at(shape.r, Math.min(width, height))} vectorEffect="non-scaling-stroke" style={{ ...SHAPE_FILL, stroke: 'var(--accent)', fill: 'var(--accent-soft)' }} />
    case 'curve':
      return <path d={smoothAnswerPath(shape.points)} vectorEffect="non-scaling-stroke" strokeLinecap="round" strokeLinejoin="round" style={LINE} />
    case 'label':
      return <Label text={shape.text} x={at(shape.x, width)} y={at(shape.y, height)} size={21} width={width} />
  }
}

/** The parts of a drawing in words, hidden on screen: what VoiceOver reads and what a copied answer carries. */
export function AnswerDrawingParts({ drawing }: { drawing: Drawing }) {
  const { t } = useI18n()
  return <ol className="sr-only" aria-label={t('Parts of the drawing')}>
    {answerDrawingParts(drawing, t).map((part, index) => <li key={index}>{part}</li>)}
  </ol>
}

/** A drawn answer as a figure: the shapes in a square canvas, and an ordered list of its parts for screen readers. */
export function AnswerDrawing({ drawing }: { drawing: Drawing }) {
  const marker = `answer-drawing-arrow-${useId().replace(/[^a-zA-Z0-9_-]/g, '')}`
  const { width, height } = ANSWER_DRAWING_BOX
  return <figure className="answer-drawing" data-place={drawing.place} style={{ margin: '8px 0', maxWidth: 420 }}>
    <svg viewBox={`0 0 ${width} ${height}`} aria-hidden="true" focusable="false"
      style={{ display: 'block', width: '100%', height: 'auto', borderRadius: 'var(--radius-card)', border: '1px solid var(--separator)', background: 'var(--fill-subtle)' }}>
      <defs>
        <marker id={marker} viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
          <path d="M 0 0 L 10 5 L 0 10 z" style={{ fill: 'var(--accent)' }} />
        </marker>
      </defs>
      {drawing.shapes.map((shape, index) => <Shape key={index} shape={shape} marker={`url(#${marker})`} />)}
    </svg>
    <AnswerDrawingParts drawing={drawing}/>
  </figure>
}

/** The box the overlay falls back to until the picture has been measured: the drawing's own square box. */
const UNMEASURED: PictureBox = { width: ANSWER_DRAWING_BOX.width, height: ANSWER_DRAWING_BOX.height }

/** The layout size of the picture box the overlay fills, kept current as the picture is resized. */
function usePictureBox(node: RefObject<HTMLDivElement | null>): PictureBox {
  const [box, setBox] = useState<PictureBox>()
  useLayoutEffect(() => {
    const element = node.current
    if (!element) return
    const take = (next: PictureBox | undefined) => {
      if (!next) return
      setBox(now => (now && now.width === next.width && now.height === next.height ? now : next))
    }
    take(pictureBoxOf(element))
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(entries => {
      const rect = entries[0]?.contentRect
      take(rect && rect.width > 0 && rect.height > 0 ? { width: rect.width, height: rect.height } : pictureBoxOf(element))
    })
    observer.observe(element)
    return () => observer.disconnect()
  }, [node])
  return box ?? UNMEASURED
}

/** `marker` is missing for the edge of a shape, which lies under it. */
function PictureShape({ shape, marker, box }: { shape: AnswerDrawingShape; marker?: string; box: PictureBox }) {
  const look = <Style extends object>(style: Style) => marker ? style : EDGE
  switch (shape.kind) {
    case 'line': {
      const from = picturePoint(shape.from, box), to = picturePoint(shape.to, box)
      return <line x1={from.x} y1={from.y} x2={to.x} y2={to.y} vectorEffect="non-scaling-stroke" style={look(LINE)} />
    }
    case 'arrow': {
      const from = picturePoint(shape.from, box), to = picturePoint(shape.to, box)
      return <line x1={from.x} y1={from.y} x2={to.x} y2={to.y} vectorEffect="non-scaling-stroke" markerEnd={marker} style={look(ACCENT_LINE)} />
    }
    case 'box':
      return <rect x={shape.x * box.width} y={shape.y * box.height} width={shape.width * box.width} height={shape.height * box.height} rx={8} vectorEffect="non-scaling-stroke" style={look(SHAPE_FILL)} />
    case 'circle':
      return <circle cx={shape.x * box.width} cy={shape.y * box.height} r={pictureRadius(shape.r, box)} vectorEffect="non-scaling-stroke" style={look({ ...SHAPE_FILL, stroke: 'var(--accent)' })} />
    case 'curve':
      return <path d={smoothAnswerPath(shape.points, box)} vectorEffect="non-scaling-stroke" strokeLinecap="round" strokeLinejoin="round" style={look(LINE)} />
    case 'label':
      return marker ? <Label text={shape.text} x={shape.x * box.width} y={shape.y * box.height} size={15} width={box.width} edge /> : null
  }
}

/**
 * A drawn answer placed on the picture itself (`place: "picture"`): the shapes lie over the whole shown
 * picture (the full capture as it is displayed, not the cropped part sent to the model), in the picture's own
 * 0–1 coordinates as the mark does, inside a box that fills the picture and lets every pointer event through
 * to it. It is hidden from screen readers (the parts are read from the answer card with `AnswerDrawingParts`),
 * loads nothing, and is removed with the card that shows it.
 */
export function PictureAnswerDrawing({ drawing }: { drawing: Drawing }) {
  const overlay = useRef<HTMLDivElement>(null)
  const box = usePictureBox(overlay)
  const marker = `picture-answer-arrow-${useId().replace(/[^a-zA-Z0-9_-]/g, '')}`
  return <div ref={overlay} className="answer-on-picture" data-answer-on-picture="" aria-hidden="true"
    style={{ position: 'absolute', top: 0, right: 0, bottom: 0, left: 0, zIndex: 1, pointerEvents: 'none' }}>
    <svg viewBox={`0 0 ${box.width} ${box.height}`} preserveAspectRatio="none" aria-hidden="true" focusable="false"
      style={{ position: 'absolute', top: 0, left: 0, width: '100%', height: '100%', overflow: 'visible' }}>
      <defs>
        <marker id={marker} viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse" overflow="visible">
          <path d="M 0 0 L 10 5 L 0 10 z" style={{ fill: 'var(--accent)', stroke: 'var(--accent-contrast)', strokeWidth: 3, strokeLinejoin: 'round', paintOrder: 'stroke' }} />
        </marker>
      </defs>
      {drawing.shapes.map((shape, index) => <PictureShape key={'edge-' + index} shape={shape} box={box} />)}
      {drawing.shapes.map((shape, index) => <PictureShape key={index} shape={shape} marker={`url(#${marker})`} box={box} />)}
    </svg>
  </div>
}
