import { useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent } from 'react'
import { GripVertical, X } from 'lucide-react'
import type { AnnotationRect } from '../../../../packages/core/src/capture/annotation'
import { parseDrawnAnswer } from '../../../../packages/core/src/capture/answerDrawing'
import { useApi } from '../workspace'
import { useI18n } from '../i18n'
import { isImeEvent } from '../commandPalette'
import { closeMarkdown } from '../markdown/partial'
import { CopyButton, Markdown } from './Markdown'
import { AnswerDrawing, AnswerDrawingParts, PictureAnswerDrawing, answerDrawingParts } from './AnswerDrawing'
import { AssistantAvatar, type Identity } from './AssistantIdentity'
import { errorMessage } from './ui'

/**
 * The answer to a question about a drawn part of the picture (issue 954), shown beside the mark over the
 * picture itself rather than only in the conversation column: first the sentences, then the drawn answer.
 *
 * It is placed next to the marked part (to its right or its left, above or below, whichever side has room),
 * and it can be moved (drag the handle or use the arrow keys on it), made larger, closed, copied (the
 * sentences plus the drawing's parts in words, never the raw `solum-drawing` block) and saved as a note.
 * The same mark can be asked about again, so a next question belongs to it.
 *
 * The drawn answer is the sanitized one from `parseDrawnAnswer`: only known shapes, no link, image or
 * script is ever created here, so an unknown shape, a script or an address can never get onto the screen.
 * While the answer is still coming, an unfinished `solum-drawing` block stays out of the text, and each part
 * of it is drawn as it comes, in the room that the drawing has from its first one, so nothing jumps.
 *
 * `mark` is the marked box from 0 to 1 of the picture; the card is rendered inside the picture's own box
 * (through a portal from the conversation), so its position follows the mark when the picture is zoomed or
 * moved. Styling is inline with the app's semantic tokens only.
 *
 * A drawing whose `place` is `"picture"` is laid over the picture itself instead of in the card body: the
 * shapes go in `PictureAnswerDrawing` in the picture's 0–1 coordinates (inside the same picture box as the
 * mark), so they stay on the marked spot when the picture is resized, zoomed or moved, and leave with the
 * card when it is closed or another capture is shown. The card keeps their parts in words for VoiceOver
 * (and for copying and saving as a note). A drawing with any other place stays in the card body as a figure.
 */

/** Where the card goes: next to the mark on the side of the picture that has more room. */
export function markAnswerPlacement(mark: AnnotationRect): { side: 'right' | 'left'; low: boolean } {
  const leftRoom = Math.min(Math.max(mark.x, 0), 1), rightRoom = 1 - Math.min(Math.max(mark.x + mark.width, 0), 1)
  return { side: rightRoom >= leftRoom ? 'right' : 'left', low: mark.y + mark.height / 2 > 0.5 }
}

const closest = (value: number) => Math.min(Math.max(value, 0), 1)
const STEP = 16

export interface MarkAnswerCardProps {
  /** The marked box, from 0 to 1 of the picture. */
  mark: AnnotationRect
  /** The question that was asked about it. */
  question: string
  /** The answer so far: the sentences, and a `solum-drawing` block when the model wrote one. */
  text: string
  /** True while the answer is still being written. */
  running?: boolean
  /** The turn was cut off before it ended. */
  incomplete?: boolean
  /** What the answer is doing now, such as "Thinking…", or how it ended when that was not by itself. */
  status?: string
  modelName?: string
  identity?: Identity
  /** The next question cannot be taken yet (the draft is saving, or a send is under way). */
  nextDisabled?: boolean
  /** Saving a note is left out for an answer that private mode covers, so it stays covered. */
  allowNote?: boolean
  onClose: () => void
  onNextQuestion: () => void | Promise<unknown>
}

/** The answer to a marked part, shown beside the mark. */
export function MarkAnswerCard({ mark, question, text, running = false, incomplete = false, status, modelName, identity, nextDisabled = false, allowNote = true, onClose, onNextQuestion }: MarkAnswerCardProps) {
  const { t } = useI18n()
  const api = useApi()
  const { side, low } = markAnswerPlacement(mark)
  const [offset, setOffset] = useState({ x: 0, y: 0 })
  const [expanded, setExpanded] = useState(false)
  const [saving, setSaving] = useState(false)
  const [saved, setSaved] = useState(false)
  const [saveError, setSaveError] = useState('')
  const drag = useRef<{ id: number; x: number; y: number; start: { x: number; y: number } }>(undefined)
  const handle = useRef<HTMLButtonElement>(null), card = useRef<HTMLElement>(null), [over] = useState([card])

  // Sentences first, the drawing after them. An unfinished block never shows as raw JSON.
  const drawn = parseDrawnAnswer(text)
  const shown = drawn.hasDrawingBlock ? drawn.sentences : text
  const pictureDrawing = drawn.drawing?.place === 'picture' ? drawn.drawing : undefined
  const cardDrawing = drawn.drawing && drawn.drawing.place !== 'picture' ? drawn.drawing : undefined
  const parts = drawn.drawing ? answerDrawingParts(drawn.drawing, t) : []
  const copyText = drawn.hasDrawingBlock ? [drawn.sentences, ...(parts.length ? [parts.join('\n')] : [])].filter(Boolean).join('\n\n') : text
  const noteTitle = (question.trim() || t('Answer about a marked part')).slice(0, 80)
  const canSave = !running && !saving && !saved && !!copyText.trim()

  const place: CSSProperties = side === 'right'
    ? { left: `calc(${closest(mark.x + mark.width) * 100}% + 10px)` }
    : { right: `calc(${(1 - closest(mark.x)) * 100}% + 10px)` }
  const style: CSSProperties = {
    ...place,
    ...(low ? { bottom: `calc(${(1 - closest(mark.y + mark.height)) * 100}% + 0px)` } : { top: `${closest(mark.y) * 100}%` }),
    position: 'absolute', zIndex: 2, pointerEvents: 'auto',
    width: expanded ? 'clamp(300px, 44%, 540px)' : 'clamp(220px, 28%, 340px)',
    maxHeight: expanded ? '85%' : '60%', overflow: 'auto',
    display: 'grid', gap: 6, padding: '10px 12px',
    borderRadius: 'var(--radius-card)', border: '1px solid var(--separator)',
    background: 'var(--bg-elevated)', color: 'var(--label-primary)',
    boxShadow: '0 12px 32px rgb(0 0 0 / 0.28)',
    transform: `translate(${offset.x}px, ${offset.y}px)`,
    transformOrigin: side === 'right' ? 'top left' : 'top right',
  }

  const down = (event: PointerEvent<HTMLButtonElement>) => {
    if (event.button) return
    drag.current = { id: event.pointerId, x: event.clientX, y: event.clientY, start: offset }
    event.currentTarget.setPointerCapture?.(event.pointerId)
  }
  const move = (event: PointerEvent<HTMLButtonElement>) => {
    const from = drag.current
    if (!from || from.id !== event.pointerId) return
    setOffset({ x: from.start.x + event.clientX - from.x, y: from.start.y + event.clientY - from.y })
  }
  const up = (event: PointerEvent<HTMLButtonElement>) => {
    if (drag.current?.id === event.pointerId) drag.current = undefined
  }
  const moveKey = (event: KeyboardEvent<HTMLButtonElement>) => {
    const by: Record<string, readonly [number, number]> = { ArrowLeft: [-STEP, 0], ArrowRight: [STEP, 0], ArrowUp: [0, -STEP], ArrowDown: [0, STEP] }
    if (event.key === 'Home') { event.preventDefault(); event.stopPropagation(); setOffset({ x: 0, y: 0 }); return }
    const step = by[event.key]
    if (!step) return
    event.preventDefault(); event.stopPropagation()
    setOffset(now => ({ x: now.x + step[0], y: now.y + step[1] }))
  }
  const cardKey = (event: KeyboardEvent<HTMLElement>) => {
    if (event.key !== 'Escape' || isImeEvent(event)) return
    // Closing the card comes before closing the conversation or the Timeline.
    event.preventDefault(); event.stopPropagation(); onClose()
  }
  const save = async () => {
    if (!canSave) return
    setSaving(true); setSaveError('')
    try {
      await api.create({ type: 'note', title: noteTitle, body: copyText, provenance: 'user_direct' })
      setSaved(true)
    } catch (problem) {
      setSaveError(errorMessage(problem))
    } finally {
      setSaving(false)
    }
  }
  const who = identity?.assistantName || modelName

  return <>
    {pictureDrawing && <PictureAnswerDrawing drawing={pictureDrawing} live={running} over={over}/>}
    <aside ref={card} className="mark-answer" role="region" aria-label={t('Answer beside the mark')} data-mark-answer="" data-drawing-place={drawn.drawing?.place} data-expanded={expanded || undefined} data-side={side}
    aria-busy={running || undefined} style={style} onKeyDown={cardKey}>
    <div className="mark-answer-head" style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
      <button ref={handle} type="button" className="icon mark-answer-move" aria-label={t('Move the answer')} title={t('Move the answer')}
        onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up} onKeyDown={moveKey}>
        <GripVertical aria-hidden="true" size={14}/>
      </button>
      {who && <span className="mark-answer-who" style={{ display: 'flex', alignItems: 'center', gap: 4, minWidth: 0, flex: 1, fontSize: 'calc(12px * var(--text-scale))', color: 'var(--label-secondary)' }}>
        {identity && <AssistantAvatar icon={identity.assistantIcon} size={14}/>}
        {identity?.assistantName && <strong dir="auto">{identity.assistantName}</strong>}
        {identity?.assistantName && modelName && <span aria-hidden="true">·</span>}
        {modelName && <span dir="auto">{modelName}</span>}
      </span>}
      <button type="button" className="icon" aria-label={t('Close the answer')} title={t('Close the answer')} onClick={onClose} style={{ marginLeft: who ? 0 : 'auto' }}>
        <X aria-hidden="true" size={14}/>
      </button>
    </div>
    {question.trim() && <p className="mark-answer-question muted" title={question} style={{ margin: 0, fontSize: 'calc(12px * var(--text-scale))', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{question}</p>}
    {shown && <div className="mark-answer-text" style={{ fontSize: 'calc(13px * var(--text-scale))' }} aria-live={running ? 'off' : 'polite'}>
      <Markdown text={running ? closeMarkdown(shown) : shown}/>
    </div>}
    {cardDrawing && <AnswerDrawing drawing={cardDrawing} live={running}/>}
    {pictureDrawing && <AnswerDrawingParts drawing={pictureDrawing}/>}
    {(running || status) && <p className="muted" role="status" aria-live="off" style={{ margin: 0 }}>{status ?? t('Answering…')}</p>}
    {incomplete && <p className="muted" style={{ margin: 0 }}>{t('This answer is not complete.')}</p>}
    <div className="mark-answer-actions" style={{ display: 'flex', flexWrap: 'wrap', gap: 6, alignItems: 'center' }}>
      <CopyButton text={copyText} label={t('Copy answer')}/>
      <button type="button" className="btn" aria-pressed={expanded} onClick={() => setExpanded(now => !now)}>{t(expanded ? 'Make smaller' : 'Enlarge')}</button>
      {allowNote && <button type="button" className="btn" disabled={!canSave} onClick={() => void save()}>{t('Save as note')}</button>}
      {!running && <button type="button" className="btn" disabled={nextDisabled} onClick={() => void onNextQuestion()}>{t('Ask another question about this part')}</button>}
    </div>
    {saved && <p role="status" className="muted" style={{ margin: 0 }}>{t('Saved as a note.')}</p>}
    {saveError && <p role="alert" style={{ margin: 0 }}>{saveError}</p>}
    </aside>
  </>
}

