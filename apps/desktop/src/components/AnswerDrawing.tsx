import { useId } from 'react'
import {
  ANSWER_DRAWING_BOX, smoothAnswerPath,
  type AnswerDrawing as Drawing, type AnswerDrawingShape,
} from '../../../../packages/core/src/capture/answerDrawing'
import { useI18n, type MessageKey } from '../i18n'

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
      return <text x={at(shape.x, width)} y={at(shape.y, height)} style={{ fill: 'var(--label-primary)', fontSize: 'calc(13px * var(--text-scale))', fontWeight: 500 }}>{shape.text}</text>
  }
}

/** A drawn answer as a figure: the shapes in a square canvas, and an ordered list of its parts for screen readers. */
export function AnswerDrawing({ drawing }: { drawing: Drawing }) {
  const { t } = useI18n()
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
    <ol className="sr-only" aria-label={t('Parts of the drawing')}>
      {answerDrawingParts(drawing, t).map((part, index) => <li key={index}>{part}</li>)}
    </ol>
  </figure>
}
