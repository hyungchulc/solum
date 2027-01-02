import { memo, useId, useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react'
import {
  ANSWER_DRAWING_BOX,
  type AnswerDrawing as Drawing, type AnswerDrawingEnd, type AnswerDrawingPoint, type AnswerDrawingShape,
} from '../../../../packages/core/src/capture/answerDrawing'
import { handOf, wordsOf } from '../drawing/hand'
import { drawnUntil, path, planOf, usePen, type Plan } from '../drawing/pen'
import { arrange, cardOf, layersOf, type Area, type Part } from '../drawing/place'
import type { Rect } from '../drawing/sheet'
import { useI18n, type MessageKey } from '../i18n'
import { pictureBoxOf, type PictureBox } from '../pictureAnswer'

/**
 * Draws a drawn answer (issue 954) that `parseDrawnAnswer` and `sanitizeAnswerDrawing` have already made
 * safe: only the known shapes and colors, coordinates from 0 to 1, and no link, address, script or markup in its
 * words. This component makes every mark itself out of SVG paths — it loads nothing and creates no link,
 * image or script, so an unknown shape, a script or an address can never get onto the screen through it.
 *
 * It is drawn as somebody draws who explains something: stroke by stroke in colors, already while the rest of the
 * answer arrives, and then the names by hand. `drawing/place.ts` settles where everything stands, `hand.ts`
 * makes the strokes, and `pen.ts` when each of them comes. An answer from before is there at once, and so is
 * every one for somebody who wants less motion.
 *
 * The picture itself is hidden from screen readers (`aria-hidden`), and beside it an ordered list of its
 * parts is read in their own words ("Box “lamp”", "Arrow from “lamp” to “lens”", ...), so VoiceOver reads the
 * drawing as a list of its parts in the order they were drawn. The same words are what a copied answer carries.
 *
 * Colours are the app's semantic tokens only (`--pen-…`, `--label-primary`, `--accent`, ...), so the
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
  return { ...(name && { name }), at: part ? placeOf(part) : { x: 0, y: 0 } }
}
/** Where a part is, by its middle or by where it begins. */
function placeOf(shape: AnswerDrawingShape): AnswerDrawingPoint {
  if (shape.kind === 'box' || shape.kind === 'area') return { x: shape.x + shape.width / 2, y: shape.y + shape.height / 2 }
  if (shape.kind === 'curve' || shape.kind === 'dots') return shape.points[0]!
  if (shape.kind === 'shape') { const all = shape.lines.flat(), [xs, ys] = [all.map(({ x }) => x), all.map(({ y }) => y)]; return { x: (Math.min(...xs) + Math.max(...xs)) / 2, y: (Math.min(...ys) + Math.max(...ys)) / 2 } }
  if ('from' in shape) return typeof shape.from === 'string' ? { x: 0, y: 0 } : shape.from
  return shape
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
    case 'area': case 'shape': case 'icon': case 'dots': {
      const { x, y } = placeOf(shape), at = { x: percent(x), y: percent(y) }, { text } = shape
      if (shape.kind === 'dots') return text ? t('“{text}” {count} times', { text, count: shape.points.length }) : t('{count} dots at {x}%, {y}%', { count: shape.points.length, ...at })
      if (shape.kind === 'area') return text ? t('Area “{text}”', { text }) : t('Area at {x}%, {y}%', at)
      if (shape.kind === 'icon') return text ? t('Picture of “{text}”', { text }) : t('Picture at {x}%, {y}%', at)
      return text ? t('Shape “{text}”', { text }) : t('Shape at {x}%, {y}%', at)
    }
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
const CARD = { form: 2.6, words: 2, thin: 1.4, letters: 21 }, PICTURE = { form: 2.5, words: 1.9, thin: 1.6, letters: 18 }
/** A picture can have any colour, so what is drawn over it has an edge, as the line of the pen has. */
const EDGE = 4
const INK = 'var(--label-primary)', ACCENT = 'var(--accent)', GROUND = 'var(--bg-elevated)'

interface Look { form: number; words: number; thin: number; ink: string; onCard: boolean; /** Only the edge around what is drawn, this wide. */ edge?: number }
const pen = { fill: 'none', strokeLinecap: 'round', strokeLinejoin: 'round' } as const
/** One part, or its words, as far as it is drawn. It is made again only while the pen is at it. */
const Drawn = memo(function Drawn({ plan, color, tint, now, look: { edge, onCard, ...look } }: { plan: Plan; color?: string; tint?: string; now: number; look: Look }) {
  const line = drawnUntil(plan.line, now), thin = drawnUntil(plan.thin, now), marker = edge ? '' : drawnUntil(plan.marker, now), fill = onCard ? { stroke: tint } : { stroke: color ?? look.ink, opacity: 0.3 }, words = drawnUntil(plan.letter, now), by = 2 * (edge ?? 0)
  const ink = color ?? look.ink, around = ink === ACCENT ? 'var(--accent-contrast)' : GROUND, edgeOf = (outline: Plan['within'][number]) => outline.map(points => path(points) + 'Z').join(''), within = useId()
  return <>
    {onCard && plan.grounds.map(({ outline, colored, from }, index) => {
      const d = edgeOf(outline), style = { opacity: now >= from ? 1 : 0, transition: 'opacity 180ms' }
      return <g key={index} style={style}><path className="drawn-ground" d={d} fillRule="evenodd" style={{ fill: GROUND }}/>{colored && tint && <path d={d} style={{ fill: tint }}/>}</g>
    })}
    {marker && tint && plan.within.reduceRight((inner, outline, index) => <g clipPath={`url(#${within}${index})`}>
      <clipPath id={within + index}><path d={edgeOf(outline)} clipRule="evenodd"/></clipPath>{inner}
    </g>, <path className="drawn-color" d={marker} style={{ ...pen, ...fill, strokeWidth: plan.wide }}/>)}
    {line && <path className="drawn-form" d={line} style={{ ...pen, stroke: edge ? around : ink, strokeWidth: look.form + by }}/>}
    {thin && <path className="drawn-pointer" d={thin} style={{ ...pen, stroke: edge ? around : ink, strokeWidth: look.thin + by }}/>}
    {words && <path className="drawn-words" d={words} style={{ ...pen, stroke: edge ? around : ink, strokeWidth: look.words + by }}/>}
    {plan.signs.map((sign, index) => now > sign.from && <text key={index} x={sign.x} y={sign.y + sign.size * 0.86} style={{ fontFamily: BY_FONT, fontSize: sign.size, fontWeight: 500, fill: ink,
      ...(edge && { fill: around, stroke: around, strokeWidth: 2 * edge, strokeLinejoin: 'round' }) }}>{sign.text}</text>)}
  </>
})

/** Words in the size that the user reads best. */
const textScale = () => Number(getComputedStyle(document.documentElement).getPropertyValue('--text-scale')) || 1

/** What a part without a color of its own has: what goes somewhere and what is round are in that of the app. */
const colorsOf = ({ form, color }: Part): { color?: string; tint?: string } => color === 'black' ? { color: INK, tint: 'var(--tint-black)' } : color ? { color: `var(--pen-${color})`, tint: `var(--tint-${color})` }
  : form?.is === 'circle' || form?.is === 'lines' ? { ...(form.is === 'circle' && { color: ACCENT }), tint: 'var(--accent-soft)' } : form?.is === 'area' ? { tint: 'var(--tint-gray)' } : form?.is === 'line' && form.head ? { color: ACCENT } : {}

/** What the pen draws in this area and how far it is, and where there is something in the end. All names are over all parts. */
function useDrawn(drawing: Drawing, { width, height }: Area, letters: number, live: boolean, covered?: readonly Rect[]) {
  const all = JSON.stringify(drawing), onCard = drawing.place === 'card'
  // The same text comes again with each new piece of the answer, mostly without a new part.
  const { parts, plans, order, ink } = useMemo(() => {
    const parts = arrange(JSON.parse(all) as Drawing, { width, height }, letters, covered)
    const plans = planOf([...parts.map((part, index) => handOf(part, index, onCard)), ...parts.map((part, index) => wordsOf(part, index))])
    return { parts, plans, order: [...layersOf(parts), ...parts.map((_, index) => parts.length + index)], ink: inkOf(plans) }
  }, [all, width, height, letters, onCard, covered])
  const now = usePen(plans.at(-1)?.end ?? 0, live, JSON.stringify([drawing.place, drawing.height, drawing.shapes[0]]))
  return { ink, drawn: (look: Look) => order.map(index => {
    const plan = plans[index]!, part = parts[index % parts.length]!, { color, tint } = index < parts.length ? colorsOf(part) : colorsOf({ color: part.words?.color ?? (onCard ? undefined : part.color) })
    return <Drawn key={index < parts.length ? index : `words ${index - parts.length}`} plan={plan} color={color} tint={tint} look={look} now={Math.min(Math.max(now, plan.start), plan.end)}/>
  }) }
}
function inkOf(plans: readonly Plan[]): Rect | undefined {
  const all = plans.flatMap(({ line, thin, marker, letter, signs }) => [...[line, thin, marker, letter].flat().flatMap(({ stroke }) => stroke.points), ...signs.flatMap(({ x, y, size }) => [[x, y], [x + size, y + size]] as const)])
  if (!all.length) return
  const [xs, ys] = [all.map(([x]) => x), all.map(([, y]) => y)], [x, y] = [Math.min(...xs), Math.min(...ys)]
  return { x, y, width: Math.max(...xs) - x, height: Math.max(...ys) - y }
}

/** The parts of a drawing in words, hidden on screen: what VoiceOver reads and what a copied answer carries. */
export function AnswerDrawingParts({ drawing }: { drawing: Drawing }) {
  const { t } = useI18n()
  return <ol className="sr-only" aria-label={t('Parts of the drawing')}>
    {answerDrawingParts(drawing, t).map((part, index) => <li key={index}>{part}</li>)}
  </ol>
}

const ON_CARD: Look = { ...CARD, ink: INK, onCard: true }, MARGIN = 20
/**
 * A drawn answer as a figure: the shapes on a card, and an ordered list of its parts for screen readers. `live` draws it in front of the user.
 * Of one that stood on a picture that is gone now, the card holds only what was drawn there, and not the empty rest of the picture.
 */
export function AnswerDrawing({ drawing, live = false }: { drawing: Drawing; live?: boolean }) {
  const card = cardOf(drawing, ANSWER_DRAWING_BOX.width), [scale] = useState(textScale), { drawn, ink } = useDrawn(drawing, card, CARD.letters * scale, live)
  const { x, y, width, height } = drawing.place === 'picture' && ink ? { x: ink.x - MARGIN, y: ink.y - MARGIN, width: ink.width + 2 * MARGIN, height: ink.height + 2 * MARGIN } : { x: 0, y: 0, ...card }
  return <figure className="answer-drawing" data-place={drawing.place} style={{ margin: '8px 0', maxWidth: Math.min(560, width) }}>
    <svg viewBox={[x, y, width, height].map(value => Math.round(value * 10) / 10).join(' ')} aria-hidden="true" focusable="false"
      style={{ display: 'block', width: '100%', height: 'auto', borderRadius: 'var(--radius-card)', border: '1px solid var(--separator)', background: GROUND }}>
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

/** Under a finished answer comes a row of buttons, and its card is that much higher then. */
const MORE = 44
/** Where these lie on the picture, in units of its box. It can be zoomed, so all of them are measured as they are shown. */
function coveredBy(over: readonly RefObject<Element | null>[], picture: Element, { width }: PictureBox): Rect[] {
  const all = picture.getBoundingClientRect(), by = width / all.width
  return over.flatMap(({ current }) => { const at = current?.getBoundingClientRect(); return at?.width && all.width ? [{ x: (at.left - all.left) * by, y: (at.top - all.top - MORE) * by, width: at.width * by, height: (at.height + 2 * MORE) * by }] : [] })
}

/** On a small picture of the screen, as in a chat, the pen and the words are finer, or they would cover what they are about. */
const fineness = ({ width }: PictureBox) => Math.min(1, Math.max(0.6, width / 1200)), LEAST_LETTERS = 0.8
/**
 * A drawn answer placed on the picture itself (`place: "picture"`): the shapes lie over the whole shown
 * picture (the full capture as it is displayed, not the cropped part sent to the model), in the picture's own
 * 0–1 coordinates as the mark does, inside a box that fills the picture and lets every pointer event through
 * to it. It is hidden from screen readers (the parts are read from the answer card with `AnswerDrawingParts`),
 * loads nothing, and is removed with the card that shows it. No name is written where something of `over` lies.
 */
export function PictureAnswerDrawing({ drawing, live = false, over }: { drawing: Drawing; live?: boolean; over?: readonly RefObject<Element | null>[] }) {
  const overlay = useRef<HTMLDivElement>(null), box = usePictureBox(overlay), [scale] = useState(textScale), [covered, setCovered] = useState<Rect[]>(), { open } = drawing
  // Once, when the names come: a name that has its place keeps it.
  useLayoutEffect(() => { if (!open && over) setCovered(coveredBy(over, overlay.current!, box)) }, [open, over, box])
  const fine = fineness(box), { drawn } = useDrawn(drawing, box, PICTURE.letters * Math.max(LEAST_LETTERS, fine) * scale, live, covered)
  const look: Look = { form: PICTURE.form * fine, words: PICTURE.words * fine, thin: PICTURE.thin * fine, edge: EDGE * fine, ink: ACCENT, onCard: false }
  return <div ref={overlay} className="answer-on-picture" data-answer-on-picture="" aria-hidden="true"
    style={{ position: 'absolute', top: 0, right: 0, bottom: 0, left: 0, zIndex: 1, pointerEvents: 'none' }}>
    <svg viewBox={`0 0 ${box.width} ${box.height}`} preserveAspectRatio="none" aria-hidden="true" focusable="false"
      style={{ position: 'absolute', top: 0, left: 0, width: '100%', height: '100%', overflow: 'visible' }}>
      <g>{drawn(look)}</g>
      <g>{drawn({ ...look, edge: undefined })}</g>
    </svg>
  </div>
}
