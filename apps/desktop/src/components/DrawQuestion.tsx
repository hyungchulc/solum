import { memo, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type FormEvent, type KeyboardEvent, type RefObject } from 'react'
import { ArrowUp, ArrowUpRight, Square } from 'lucide-react'
import type { ParsedDrawnAnswer } from '../../../../packages/core/src/capture/answerDrawing'
import { isImeEvent } from '../commandPalette'
import type { Place } from '../drawAsk'
import { homeReason } from '../homeError'
import { useI18n } from '../i18n'
import { closeMarkdown } from '../markdown/partial'
import { fixedKey, pressed } from '../shortcuts'
import type { MarkQuestion } from '../useMarkQuestion'
import { createVoice } from '../voice'
import { AnswerDrawing, AnswerDrawingParts, answerDrawingParts } from './AnswerDrawing'
import { AllowCall } from './ChatTools'
import { HomeModelControls } from './HomeModelControls'
import { CopyButton, Markdown } from './Markdown'
import { privateNow } from './PrivateModeChoice'
import { DictateButton, type DictateControl } from './VoiceInput'
import type { VoiceHost } from './voiceParts'

/** A shorter press of the space bar is no speaking, and no text begins with a space. */
const HOLD_MS = 350

/** Each new word of an answer draws only the answer again. */
const Written = memo(function Written({ text, writing }: { text: string; writing: boolean }) {
  return <div aria-live={writing ? 'off' : 'polite'} aria-busy={writing}><Markdown text={writing ? closeMarkdown(text) : text}/></div>
})

interface Props {
  question: MarkQuestion
  /** The answer, and its drawing when the model made one. One that lies over the picture is shown there, and here only in words. */
  drawn: ParsedDrawnAnswer
  place: Place
  away: boolean
  card: RefObject<HTMLFormElement | null>
  field: RefObject<HTMLTextAreaElement | null>
  microphone: RefObject<DictateControl | undefined>
  voice: VoiceHost
  ask: (text: string) => void
  toHome: () => void
}
/** The question beside what was marked, and its answer. Nothing else is there: no earlier messages, no model as long as it works, and no details before there is an answer. */
export function DrawQuestion({ question, drawn, place, away, card, field, microphone, voice, ask, toHome }: Props) {
  const { t, locale } = useI18n(), { text, setText, active, waiting, done, doing, sending, busy, blocked, choice, problem } = question
  const [speech] = useState(() => createVoice()), spoken = useSyncExternalStore(speech.watch, speech.get), speaks = spoken.step !== 'off', hold = useRef<ReturnType<typeof setTimeout>>(undefined), held = useRef(false)
  useEffect(() => { field.current?.focus({ preventScroll: true }) }, [field])
  // What took the focus from the field can be gone: the microphone, which gives it back only with words, the menu of the models, and what the answer asks first.
  const call = active?.phase === 'waiting' ? active.waiting : undefined
  useEffect(() => { if (!speaks && document.activeElement === document.body) field.current?.focus({ preventScroll: true }) }, [speaks, !!choice, !!call, field])
  useLayoutEffect(() => {
    const box = field.current
    if (!box) return
    box.style.height = 'auto'
    box.style.height = box.scrollHeight + 'px'
  }, [text, field])
  useEffect(() => {
    // The field has no focus while it listens, and macOS makes a sound for each key that nothing takes.
    const again = (event: globalThis.KeyboardEvent) => { if (event.key === ' ' && event.repeat && held.current) event.preventDefault() }
    const up = (event: globalThis.KeyboardEvent) => { if (event.key === ' ') { held.current = false; clearTimeout(hold.current); microphone.current?.letGo(event.timeStamp) } }
    window.addEventListener('keydown', again); window.addEventListener('keyup', up)
    return () => { clearTimeout(hold.current); window.removeEventListener('keydown', again); window.removeEventListener('keyup', up) }
  }, [microphone])

  // Without words it asks for an explanation, which is there then.
  const more = busy || !!done, nothing = !!done && !text.trim()
  const send = (value = text) => { if (!busy && !blocked && !(done && !value.trim())) ask(value) }
  const submit = (event: FormEvent) => { event.preventDefault(); send() }
  const key = (event: KeyboardEvent) => {
    if (isImeEvent(event)) return
    if (pressed(event, 'send')) { event.preventDefault(); if (!event.repeat) send(); return }
    if (event.key !== ' ' || text || sending || !microphone.current || event.shiftKey || event.altKey || event.ctrlKey || event.metaKey) return
    event.preventDefault()
    if (event.repeat) return
    const since = event.timeStamp
    held.current = true
    clearTimeout(hold.current)
    hold.current = setTimeout(() => microphone.current?.hold(since), HOLD_MS)
  }

  const words = drawn.hasDrawingBlock ? drawn.sentences : question.answer, picture = drawn.drawing
  const now = !busy ? '' : waiting ? t('Waiting') : active?.phase === 'waiting' ? t('Waiting for your approval') : active?.phase === 'cancelling' ? t('Stopping…')
    : words ? '' : t(doing?.kind === 'web' ? 'Searching the web…' : doing?.kind === 'reading' ? 'Reading…' : 'Thinking…')
  const ended = active?.phase === 'interrupted' ? active.end === 'stopped' ? t('Cancelled') : [t('Interrupted'), homeReason(active.problem, locale)].filter(Boolean).join(' · ')
    : done?.unfinished ? t(done.unfinished === 'stopped' ? 'Cancelled' : 'This answer is not complete.') : ''
  const said = now || ended, there = !busy && !!words, home = t('Continue in Home chat')
  // Where the answer is longer than its room, what is drawn is in sight.
  const answer = useRef<HTMLDivElement>(null), onCard = picture?.place === 'card'
  useEffect(() => { if (onCard && busy) answer.current?.querySelector('figure')?.scrollIntoView?.({ block: 'nearest' }) }, [onCard, place.height])
  return <form ref={card} className="draw-question" aria-label={t('Ask about the marked part')} data-away={away || undefined} data-up={place.top === undefined || undefined} onSubmit={submit}
    style={{ width: place.width, left: place.left, top: place.top, bottom: place.bottom, maxHeight: place.height }}>
    <div className="draw-question-field" data-seen={spoken.note === 'The words are in the message.' || undefined}>
      <textarea ref={field} rows={1} maxLength={16000} spellCheck={false} aria-label={t('Ask about the marked part')} placeholder={t(more ? 'Ask more about it' : 'Explain the part that I marked.')} readOnly={sending}
        value={text} onChange={event => setText(event.target.value)} onKeyDown={key}/>
      <DictateButton host={voice} field={field} draft={text} setDraft={setText} send={send} visible disabled={sending} onDevice={question.localOnly || !!privateNow(question.canonical)}
        voice={speech} control={microphone} allowVoiceElsewhere={false} refuseIncognito alive={false}/>
      {/* The second press of a double click is not one to stop. */}
      <button type={busy ? 'button' : 'submit'} className="icon primary" disabled={busy ? sending || question.stopping || active?.phase === 'cancelling' : !!blocked || nothing} aria-label={t(busy ? 'Stop' : 'Ask')} title={t(busy ? 'Stop' : 'Ask')}
        onClick={event => { if (busy && event.detail < 2) void question.stop() }}>{busy ? <Square aria-hidden="true"/> : <ArrowUp aria-hidden="true"/>}</button>
    </div>
    {(said || words || problem || blocked) && <div ref={answer} className="draw-question-answer" role="region" aria-label={t('Answer')} tabIndex={0}>
      {words && <Written text={words} writing={busy}/>}
      {picture && (picture.place === 'picture' ? <AnswerDrawingParts drawing={picture}/> : <AnswerDrawing drawing={picture} live/>)}
      {active && call && <AllowCall call={call} model={question.named(call.position?.model ?? call.picture?.model ?? active.modelId ?? '')} busy={question.deciding(active)} decide={decision => void question.decide(active, decision)}/>}
      {said && <p role="status" className={call ? 'sr-only' : 'muted'}>{said}</p>}
      {problem && <p role="alert">{problem}</p>}
      {blocked && <p role="status" className="muted">{blocked}</p>}
      {choice && <HomeModelControls {...choice} disabled={busy}/>}
      {there && <div className="draw-question-more">
        <CopyButton text={[words, ...(picture ? answerDrawingParts(picture, t) : [])].join('\n')} label={t('Copy answer')}/>
        <button type="button" className="icon" aria-label={home} title={home + ' (' + fixedKey('timelineHome') + ')'} onClick={toHome}><ArrowUpRight aria-hidden="true"/></button>
      </div>}
    </div>}
  </form>
}
