import { memo, useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react'
import {
  ANSWER_DRAWING_BOX,
  type AnswerDrawing as Drawing, type AnswerDrawingEnd, type AnswerDrawingPoint, type AnswerDrawingShape,
} from '../../../../packages/core/src/capture/answerDrawing'
import { handOf } from '../drawing/hand'
import { drawnUntil, planOf, usePen, type Plan } from '../drawing/pen'
import { arrange, type Area, type Form } from '../drawing/place'
import { useI18n, type MessageKey } from '../i18n'
import { pictureBoxOf, type PictureBox } from '../pictureAnswer'

/**
 * Draws a drawn answer (issue 954) that `parseDrawnAnswer` and `sanitizeAnswerDrawing` have already made
 * safe: only the six known shapes, coordinates from 0 to 1, and no link, address, script or markup in its
 * words. This component makes every mark itself out of SVG paths — it loads nothing and creates no link,
 * image or script, so an unknown shape, a script or an address can never get onto the screen through it.
 *
 * It is drawn as somebody draws who explains something: stroke by stroke, with the words written by hand, and
 * already while the rest of the answer arrives. `drawing/place.ts` settles where everything stands, `hand.ts`
 * makes the strokes, and `pen.ts` when each of them comes. An answer from before is there at once, and so is
 * every one for somebody who wants less motion.
 *
 * The picture itself is hidden from screen readers (`aria-hidden`), and beside it an ordered list of its
 * parts is read in their own words ("Box “lamp”", "Arrow from “lamp” to “lens”", ...), so VoiceOver reads the
 * drawing as a list of its parts in the order they were drawn. The same words are what a copied answer carries.
 *
 * Colours are the app's semantic tokens only (`--label-primary`, `--accent`, `--fill-subtle`, ...), so the
 * drawing follows light and dark appearances and every accent, and the words scale with the text size setting.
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
/** What a line goes to, by its words, or where that is. */
type Named = (end: AnswerDrawingEnd) => { name?: string; at: AnswerDrawingPoint }
const namesOf = (shapes: readonly AnswerDrawingShape[]): Named => end => {
  if (typeof end !== 'string') return { at: end }
  const part = shapes.find(shape => shape.kind !== 'label' && shape.id === end), name = part?.text
  return { ...(name && { name }), at: part?.kind === 'circle' ? part : part?.kind === 'box' ? { x: part.x + part.width / 2, y: part.y + part.height / 2 } : part?.kind === 'curve' ? part.points[0]! : { x: 0, y: 0 } }
}

/** One part of the drawing in words: what it is called and joins, or else where it is, from 0 to 100 from the top left. */
export function partDescription(shape: AnswerDrawingShape, t: Translate, named: Named = namesOf([])): string {
  switch (shape.kind) {
    case 'line':
    case 'arrow': {
      const arrow = shape.kind === 'arrow', from = named(shape.from), to = named(shape.to), { text } = shape
      if (from.name && to.name) {
        const ends = { from: from.name, to: to.name }
        return text ? t(arrow ? 'Arrow “{text}” from “{from}” to “{to}”' : 'Line “{text}” from “{from}” to “{to}”', { text, ...ends }) : t(arrow ? 'Arrow from “{from}” to “{to}”' : 'Line from “{from}” to “{to}”', ends)
      }
      if (text) return t(arrow ? 'Arrow “{text}”' : 'Line “{text}”', { text })
      return t(arrow ? 'Arrow from {x1}%, {y1}% to {x2}%, {y2}%' : 'Line from {x1}%, {y1}% to {x2}%, {y2}%', {
        x1: percent(from.at.x), y1: percent(from.at.y), x2: percent(to.at.x), y2: percent(to.at.y),
      })
    }
    case 'box':
      return shape.text ? t('Box “{text}”', { text: shape.text }) : t('Box at {x}%, {y}%, {width}% wide, {height}% tall', {
        x: percent(shape.x), y: percent(shape.y), width: percent(shape.width), height: percent(shape.height),
      })
    case 'circle':
      return shape.text ? t('Circle “{text}”', { text: shape.text }) : t('Circle at {x}%, {y}% with radius {r}%', { x: percent(shape.x), y: percent(shape.y), r: percent(shape.r) })
    case 'curve': {
      if (shape.text) return t('Curve “{text}”', { text: shape.text })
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
  const named = namesOf(drawing.shapes)
  return drawing.shapes.map(shape => partDescription(shape, t, named))
}

/** Handwriting for the letters that `letters.ts` has no strokes of, as far as the system has one. */
const BY_FONT = "'Klee', 'Klee One', 'Hannotate SC', 'Hannotate TC', 'HanziPen SC', 'HanziPen TC', var(--font-sans)"
/** How wide the pen is for the parts and for the words, in units of the drawing. */
const CARD = { form: 2.6, words: 2.1, letters: 25 }, PICTURE = { form: 2.5, words: 1.9, letters: 18 }
/** A picture can have any colour, so what is drawn over it has an edge, as the line of the pen has. */
const EDGE = 4
const INK = 'var(--label-primary)', ACCENT = 'var(--accent)'

interface Look { form: number; words: number; ink: string; accent: string; fills: boolean; edge?: boolean }
/** One part as far as it is drawn. It is made again only while the pen is at it. */
const Drawn = memo(function Drawn({ plan, form, now, look }: { plan: Plan; form?: Form; now: number; look: Look }) {
  const { edge } = look, accent = form?.is === 'circle' || (form?.is === 'line' && form.head), pen = { fill: 'none', strokeLinecap: 'round', strokeLinejoin: 'round' } as const
  const line = drawnUntil(plan.form, now), words = drawnUntil(plan.words, now), by = edge ? 2 * EDGE : 0
  const ground = { opacity: now >= plan.formEnd ? 1 : 0, transition: 'opacity 180ms', stroke: 'none' }
  return <>
    {look.fills && !edge && form?.is === 'box' && <rect x={form.x} y={form.y} width={form.width} height={form.height} rx={10} style={{ ...ground, fill: 'var(--bg-elevated)' }}/>}
    {look.fills && !edge && form?.is === 'circle' && <circle cx={form.x} cy={form.y} r={form.r} style={{ ...ground, fill: 'var(--accent-soft)' }}/>}
    {look.fills && !edge && form?.is === 'curve' && form.closed && <path d={'M' + form.points.map(point => point.join(' ')).join('L') + 'Z'} style={{ ...ground, fill: 'var(--accent-soft)' }}/>}
    {line && <path className="drawn-form" d={line} style={{ ...pen, stroke: edge ? 'var(--accent-contrast)' : accent ? look.accent : look.ink, strokeWidth: look.form + by }}/>}
    {words && <path className="drawn-words" d={words} style={{ ...pen, stroke: edge ? 'var(--accent-contrast)' : look.ink, strokeWidth: look.words + by }}/>}
    {plan.signs.map((sign, index) => now > sign.from && <text key={index} x={sign.x} y={sign.y + sign.size * 0.86} style={{ fontFamily: BY_FONT, fontSize: sign.size, fontWeight: 500, fill: look.ink,
      ...(edge && { fill: 'var(--accent-contrast)', stroke: 'var(--accent-contrast)', strokeWidth: 2 * EDGE, strokeLinejoin: 'round' }) }}>{sign.text}</text>)}
  </>
})

/** Words in the size that the user reads best. */
const textScale = () => Number(getComputedStyle(document.documentElement).getPropertyValue('--text-scale')) || 1

/** What the pen draws in this area, and how far it is. */
function useDrawn(drawing: Drawing, { width, height }: Area, letters: number, live: boolean) {
  const all = JSON.stringify(drawing), onPicture = drawing.place === 'picture'
  // The same text comes again with each new piece of the answer, mostly without a new part.
  const { parts, plans } = useMemo(() => {
    const parts = arrange(JSON.parse(all) as Drawing, { width, height }, letters, onPicture)
    return { parts, plans: planOf(parts.map(handOf)) }
  }, [all, width, height, letters, onPicture])
  const now = usePen(plans.at(-1)?.end ?? 0, live, JSON.stringify([drawing.place, drawing.height, drawing.shapes[0]]))
  return (look: Look) => plans.map((plan, index) => <Drawn key={index} plan={plan} form={parts[index]!.form} look={look} now={Math.min(Math.max(now, plan.start), plan.end)}/>)
}

/** The parts of a drawing in words, hidden on screen: what VoiceOver reads and what a copied answer carries. */
export function AnswerDrawingParts({ drawing }: { drawing: Drawing }) {
  const { t } = useI18n()
  return <ol className="sr-only" aria-label={t('Parts of the drawing')}>
    {answerDrawingParts(drawing, t).map((part, index) => <li key={index}>{part}</li>)}
  </ol>
}

const ON_CARD: Look = { ...CARD, ink: INK, accent: ACCENT, fills: true }
/** A drawn answer as a figure: the shapes on a card, and an ordered list of its parts for screen readers. `live` draws it in front of the user. */
export function AnswerDrawing({ drawing, live = false }: { drawing: Drawing; live?: boolean }) {
  const { width } = ANSWER_DRAWING_BOX, height = Math.round(width * (drawing.height ?? 1)), [scale] = useState(textScale)
  const drawn = useDrawn(drawing, { width, height }, CARD.letters * scale, live)
  return <figure className="answer-drawing" data-place={drawing.place} style={{ margin: '8px 0', maxWidth: 480 }}>
    <svg viewBox={`0 0 ${width} ${height}`} aria-hidden="true" focusable="false"
      style={{ display: 'block', width: '100%', height: 'auto', borderRadius: 'var(--radius-card)', border: '1px solid var(--separator)', background: 'var(--fill-subtle)' }}>
      {drawn(ON_CARD)}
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

const ON_PICTURE: Look = { ...PICTURE, ink: ACCENT, accent: ACCENT, fills: false }, ITS_EDGE: Look = { ...ON_PICTURE, edge: true }
/**
 * A drawn answer placed on the picture itself (`place: "picture"`): the shapes lie over the whole shown
 * picture (the full capture as it is displayed, not the cropped part sent to the model), in the picture's own
 * 0–1 coordinates as the mark does, inside a box that fills the picture and lets every pointer event through
 * to it. It is hidden from screen readers (the parts are read from the answer card with `AnswerDrawingParts`),
 * loads nothing, and is removed with the card that shows it.
 */
export function PictureAnswerDrawing({ drawing, live = false }: { drawing: Drawing; live?: boolean }) {
  const overlay = useRef<HTMLDivElement>(null), box = usePictureBox(overlay), [scale] = useState(textScale)
  const drawn = useDrawn(drawing, box, PICTURE.letters * scale, live)
  return <div ref={overlay} className="answer-on-picture" data-answer-on-picture="" aria-hidden="true"
    style={{ position: 'absolute', top: 0, right: 0, bottom: 0, left: 0, zIndex: 1, pointerEvents: 'none' }}>
    <svg viewBox={`0 0 ${box.width} ${box.height}`} preserveAspectRatio="none" aria-hidden="true" focusable="false"
      style={{ position: 'absolute', top: 0, left: 0, width: '100%', height: '100%', overflow: 'visible' }}>
      <g>{drawn(ITS_EDGE)}</g>
      <g>{drawn(ON_PICTURE)}</g>
    </svg>
  </div>
}
