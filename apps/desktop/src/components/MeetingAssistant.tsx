import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Check, Mic, MicOff, Plus, Settings2, Sparkles, Trash2, X } from 'lucide-react'
import {
  ASSISTANT_RANGES, DEFAULT_ASSISTANT_PREFS, latestTurn, parseTranscript,
  type AssistantLine, type AssistantPrefs,
} from '../../../../packages/core/src/assistant/meetingAssistant'
import { api } from '../api'
import { useI18n } from '../i18n'

export const isMac = () => /Mac/.test(navigator.platform)

export function shortcutLabel(shortcut: string) {
  const mac = isMac()
  return shortcut.split('+').map(part => part === 'Mod' ? (mac ? '⌘' : 'Ctrl') : part === 'Cmd' ? '⌘' : part === 'Ctrl' ? (mac ? '⌃' : 'Ctrl')
    : part === 'Alt' ? (mac ? '⌥' : 'Alt') : part === 'Shift' ? (mac ? '⇧' : 'Shift') : part).join(mac ? '' : '+')
}

/** Whether a key press is this shortcut. Mod is Cmd on a Mac and Ctrl elsewhere. Never while Korean is being composed. */
export function matchesAssistantShortcut(event: KeyboardEvent, shortcut: string) {
  if (!shortcut || event.repeat || event.isComposing || event.keyCode === 229) return false
  const parts = shortcut.split('+')
  const key = parts.pop()!
  const want = { meta: false, ctrl: false, alt: parts.includes('Alt'), shift: parts.includes('Shift') }
  if (parts.includes('Mod')) { if (isMac()) want.meta = true; else want.ctrl = true }
  if (parts.includes('Cmd')) want.meta = true
  if (parts.includes('Ctrl')) want.ctrl = true
  if (event.metaKey !== want.meta || event.ctrlKey !== want.ctrl || event.altKey !== want.alt || event.shiftKey !== want.shift) return false
  const code = key === 'Space' ? 'Space' : /^[A-Z]$/.test(key) ? 'Key' + key : /^[0-9]$/.test(key) ? 'Digit' + key : key
  return event.code === code
}

/** Keys pressed while recording a shortcut, as "Mod+Shift+A". Null while only modifiers are down. */
export function assistantShortcutFromEvent(event: KeyboardEvent): string | null {
  const code = event.code
  const key = code === 'Space' ? 'Space' : /^Key[A-Z]$/.test(code) ? code.slice(3) : /^Digit[0-9]$/.test(code) ? code.slice(5) : /^F([1-9]|1[0-2])$/.test(code) ? code : null
  if (!key) return null
  const parts: string[] = []
  if (isMac() ? event.metaKey : event.ctrlKey) parts.push('Mod')
  if (isMac() && event.ctrlKey) parts.push('Ctrl')
  if (!isMac() && event.metaKey) parts.push('Cmd')
  if (event.altKey) parts.push('Alt')
  if (event.shiftKey) parts.push('Shift')
  return [...parts, key].join('+')
}

interface SpeechRecognitionLike {
  lang: string
  continuous: boolean
  interimResults: boolean
  start(): void
  stop(): void
  onresult: ((event: { resultIndex: number; results: ArrayLike<{ isFinal: boolean; 0: { transcript: string } }> }) => void) | null
  onerror: ((event: { error: string }) => void) | null
  onend: (() => void) | null
}
type SpeechRecognitionCtor = new () => SpeechRecognitionLike

export function speechRecognition(): SpeechRecognitionCtor | undefined {
  const w = window as unknown as { SpeechRecognition?: SpeechRecognitionCtor; webkitSpeechRecognition?: SpeechRecognitionCtor }
  return w.SpeechRecognition ?? w.webkitSpeechRecognition
}

interface Line extends AssistantLine { withheld?: boolean }
interface Answer { id: number; turn: string; text: string; modelUsed: string; lineIds: string[] }

const composingKey = (event: { nativeEvent: KeyboardEvent }) => event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229

export function MeetingAssistant({ open, close, prefs, savePrefs }: {
  open: boolean
  close: () => void
  prefs: AssistantPrefs
  savePrefs: (patch: Partial<AssistantPrefs>) => Promise<void>
}) {
  const { t, locale } = useI18n()
  const [lines, setLines] = useState<Line[]>([])
  const [answered, setAnswered] = useState<Set<string>>(new Set())
  const [answers, setAnswers] = useState<Answer[]>([])
  const [interim, setInterim] = useState('')
  const [listening, setListening] = useState(false)
  const [asking, setAsking] = useState(false)
  const [problem, setProblem] = useState('')
  const [status, setStatus] = useState('')
  const [panel, setPanel] = useState(false)
  const [draft, setDraft] = useState('')
  const [sourceApp, setSourceApp] = useState('')
  const [shortcutDraft, setShortcutDraft] = useState<string>()
  const [pauseDraft, setPauseDraft] = useState<string>()
  /** Changes whenever speech arrives, so the silence timer starts again. */
  const [heard, setHeard] = useState(0)
  const recognition = useRef<SpeechRecognitionLike | null>(null)
  const wantListening = useRef(false)
  const nextId = useRef(1)
  const nextAnswer = useRef(1)
  const linesRef = useRef(lines)
  linesRef.current = lines
  const answeredRef = useRef(answered)
  answeredRef.current = answered
  const answersRef = useRef(answers)
  answersRef.current = answers
  const prefsRef = useRef(prefs)
  prefsRef.current = prefs
  const sourceRef = useRef(sourceApp)
  sourceRef.current = sourceApp
  const askingRef = useRef(false)
  const Recognition = useMemo(() => (typeof window === 'undefined' ? undefined : speechRecognition()), [])

  const addTexts = useCallback((items: { text: string }[]) => {
    const added = items.map(item => ({ id: 'l' + nextId.current++, text: item.text.trim() })).filter(item => item.text)
    if (!added.length) return
    setLines(now => [...now, ...added].slice(-400))
    setHeard(value => value + 1)
    setStatus('')
  }, [])

  const addDraft = () => {
    const parsed = parseTranscript(draft)
    if (!parsed.length) { setProblem(t('No lines were found in that.')); return }
    setProblem('')
    addTexts(parsed.map(item => ({ text: item.speaker ? item.speaker + ': ' + item.text : item.text })))
    setDraft('')
  }

  const ask = useCallback(async (auto: boolean) => {
    if (askingRef.current) return
    const turn = latestTurn(linesRef.current.filter(line => !line.withheld), answeredRef.current)
    if (!turn.lines.length) { if (!auto) setStatus(t('There is no new turn to answer.')); return }
    askingRef.current = true
    setAsking(true)
    setProblem('')
    try {
      const result = await api.answerMeetingTurn({
        lines: linesRef.current.map(({ id, text, appName }) => ({ id, text, ...(appName && { appName }) })),
        answeredIds: [...answeredRef.current],
        earlierAnswers: answersRef.current.map(answer => answer.text),
        ...(sourceRef.current.trim() && { sourceApp: sourceRef.current.trim() }),
        language: locale === 'ko' ? 'ko' : 'en',
      })
      const withheld = new Set(result.withheldIds)
      if (withheld.size) setLines(now => now.map(line => withheld.has(line.id) ? { ...line, withheld: true } : line))
      setAnswered(now => new Set([...now, ...result.answeredIds, ...withheld]))
      setAnswers(now => [...now, { id: nextAnswer.current++, turn: turn.lines.map(line => line.text).join(' '), text: result.answer, modelUsed: result.modelUsed, lineIds: result.answeredIds }])
      setStatus('')
    } catch (error) {
      setProblem((error as Error).message)
      // A turn the privacy rules left out is not asked about again by itself.
      if (/privacy rules|excluded/.test((error as Error).message)) setAnswered(now => new Set([...now, ...turn.lines.map(line => line.id)]))
    } finally {
      askingRef.current = false
      setAsking(false)
    }
  }, [locale, t])

  // Auto-answer after the silence pause, counted from the last speech or the last change of the transcript.
  const pending = latestTurn(lines.filter(line => !line.withheld), answered).lines.length > 0
  useEffect(() => {
    if (!open || !prefs.autoAnswer || !pending || asking || interim) return
    const timer = window.setTimeout(() => { void ask(true) }, prefs.silencePauseMs)
    return () => window.clearTimeout(timer)
  }, [open, prefs.autoAnswer, prefs.silencePauseMs, pending, asking, interim, heard, lines.length, ask])

  const stopListening = useCallback(() => {
    wantListening.current = false
    recognition.current?.stop()
    recognition.current = null
    setListening(false)
    setInterim('')
  }, [])

  const startListening = useCallback(() => {
    if (prefsRef.current.keepOnDevice) { setProblem(t('Listening is off while answers stay on this computer, because speech recognition may send audio away. Add lines as text instead.')); return }
    if (!Recognition) { setProblem(t('This app cannot listen to the microphone here. Add lines as text instead.')); return }
    setProblem('')
    const session = new Recognition()
    session.lang = locale === 'ko' ? 'ko-KR' : 'en-US'
    session.continuous = true
    session.interimResults = true
    session.onresult = event => {
      let partial = ''
      const finals: string[] = []
      for (let index = event.resultIndex; index < event.results.length; index++) {
        const result = event.results[index]!
        const text = result[0].transcript.trim()
        if (!text) continue
        if (result.isFinal) finals.push(text); else partial += (partial ? ' ' : '') + text
      }
      setInterim(partial)
      if (partial) setHeard(value => value + 1)
      if (finals.length) addTexts(finals.map(text => ({ text })))
    }
    session.onerror = event => {
      if (event.error === 'no-speech' || event.error === 'aborted') return
      wantListening.current = false
      setProblem(event.error === 'not-allowed' || event.error === 'service-not-allowed'
        ? t('The microphone was not allowed. Allow it for Solum, or add lines as text.')
        : t('Assistant listening stopped.') + ' ' + event.error)
    }
    session.onend = () => {
      // Browsers end a session after a pause. Keep listening until the user stops.
      if (wantListening.current && recognition.current === session) { try { session.start() } catch { /* Already started. */ } }
      else setListening(false)
    }
    recognition.current = session
    wantListening.current = true
    try { session.start(); setListening(true) } catch { setProblem(t('Assistant listening could not start.')) }
  }, [Recognition, addTexts, locale, t])

  useEffect(() => { if (!open) stopListening() }, [open, stopListening])
  useEffect(() => { if (prefs.keepOnDevice && listening) stopListening() }, [prefs.keepOnDevice, listening, stopListening])
  useEffect(() => () => stopListening(), [stopListening])

  const clear = () => {
    setLines([]); setAnswered(new Set()); setAnswers([]); setProblem(''); setStatus(''); setInterim('')
  }

  if (!open) return null
  const answeredCount = lines.filter(line => answered.has(line.id) && !line.withheld).length

  return <section className="assistant-panel" role="dialog" aria-modal="false" aria-label={t('Meeting assistant')}>
    <header className="assistant-head">
      <Sparkles aria-hidden="true"/>
      <h2>{t('Meeting assistant')}</h2>
      <button type="button" className="icon" aria-label={t('Assistant settings')} aria-expanded={panel} title={t('Assistant settings')} onClick={() => setPanel(value => !value)}><Settings2/></button>
      <button type="button" className="icon" aria-label={t('Hide meeting assistant')} title={t('Hide meeting assistant')} onClick={close}><X/></button>
    </header>

    {panel ? <div className="assistant-settings">
      <label className="assistant-row"><span>{t('Answer after a silence')}</span>
        <input type="checkbox" checked={prefs.autoAnswer} onChange={event => void savePrefs({ autoAnswer: event.target.checked })}/>
      </label>
      <label className="assistant-row"><span>{t('Silence pause (seconds)')}</span>
        <input className="field" type="number" min={ASSISTANT_RANGES.silencePauseMs[0] / 1000} max={ASSISTANT_RANGES.silencePauseMs[1] / 1000} step={0.5}
          value={pauseDraft ?? String(prefs.silencePauseMs / 1000)}
          onChange={event => setPauseDraft(event.target.value)}
          onBlur={() => {
            if (pauseDraft === undefined) return
            const ms = Math.round(Number(pauseDraft) * 1000)
            setPauseDraft(undefined)
            if (Number.isFinite(ms) && ms !== prefs.silencePauseMs) void savePrefs({ silencePauseMs: ms })
          }}
          onKeyDown={event => { if (event.key === 'Enter' && !composingKey(event)) event.currentTarget.blur() }}/>
      </label>
      <label className="assistant-row"><span>{t('Keep answers on this computer')}</span>
        <input type="checkbox" checked={prefs.keepOnDevice} onChange={event => void savePrefs({ keepOnDevice: event.target.checked })}/>
      </label>
      <label className="assistant-row"><span>{t('Meeting app')}</span>
        <input className="field" value={sourceApp} maxLength={200} placeholder={t('Optional, such as Zoom')} onChange={event => setSourceApp(event.target.value)}/>
      </label>
      <div className="assistant-row"><span>{t('Assistant shortcut')}</span>
        <button type="button" className="btn assistant-shortcut" aria-label={t('Assistant shortcut')} onClick={() => setShortcutDraft('')} onKeyDown={event => {
          if (shortcutDraft === undefined) return
          event.preventDefault(); event.stopPropagation()
          if (event.key === 'Escape') { setShortcutDraft(undefined); return }
          if ((event.key === 'Backspace' || event.key === 'Delete') && !event.metaKey && !event.ctrlKey) { setShortcutDraft(undefined); void savePrefs({ shortcut: '' }); return }
          const next = assistantShortcutFromEvent(event.nativeEvent)
          if (!next) return
          if (!next.split('+').slice(0, -1).some(part => part !== 'Shift')) { setShortcutDraft(next); return }
          setShortcutDraft(undefined)
          void savePrefs({ shortcut: next })
        }} onBlur={() => setShortcutDraft(undefined)}>
          {shortcutDraft === undefined ? (prefs.shortcut ? shortcutLabel(prefs.shortcut) : t('No assistant shortcut')) : shortcutDraft ? shortcutLabel(shortcutDraft) : t('Press assistant keys')}
        </button>
      </div>
      <p className="assistant-note">{t('Answers use the model chosen in Settings, through its official CLI. Excluded apps and privacy keywords from Settings are left out before anything is sent.')}</p>
      <p className="assistant-note">{t('The shortcut works inside the Solum window. A global shortcut and a window over other apps come later.')}</p>
      <div className="assistant-actions"><button type="button" className="btn" onClick={() => void savePrefs({ ...DEFAULT_ASSISTANT_PREFS })}>{t('Reset assistant settings')}</button></div>
    </div> : <>
      <div className="assistant-transcript" aria-live="polite">
        {lines.length === 0 && !interim && <p className="assistant-empty">{t(listening ? 'Assistant listening…' : 'The meeting transcript appears here. Listen, or add lines below.')}</p>}
        {lines.map(line => <p key={line.id} className={'assistant-line' + (line.withheld ? ' assistant-withheld' : answered.has(line.id) ? ' assistant-answered' : '')}>
          <span>{line.text}</span>
          {line.withheld ? <small>{t('Left out by privacy rules')}</small> : answered.has(line.id) && <small><Check aria-hidden="true"/>{t('Answered')}</small>}
        </p>)}
        {interim && <p className="assistant-line assistant-interim"><span>{interim}</span></p>}
      </div>
      <div className="assistant-answers">
        {answers.map(answer => <article key={answer.id} className="assistant-answer">
          <p className="assistant-answer-turn">{answer.turn}</p>
          <p className="assistant-answer-text">{answer.text}</p>
          <small>{answer.modelUsed}</small>
        </article>)}
      </div>
      <div className="assistant-add">
        <textarea className="field" rows={2} aria-label={t('Add transcript lines')} placeholder={t('Add transcript lines')} value={draft}
          onChange={event => setDraft(event.target.value)}
          onKeyDown={event => {
            if (event.key === 'Enter' && (event.metaKey || event.ctrlKey) && !composingKey(event)) { event.preventDefault(); addDraft() }
          }}/>
        <button type="button" className="btn" disabled={!draft.trim()} onClick={addDraft}><Plus/>{t('Add lines')}</button>
      </div>
      <footer className="assistant-bar">
        <button type="button" className="btn" aria-pressed={listening} onClick={() => listening ? stopListening() : startListening()}>
          {listening ? <MicOff/> : <Mic/>}{t(listening ? 'Stop assistant listening' : 'Assistant listen')}
        </button>
        <button type="button" className="btn primary" disabled={asking || !pending} onClick={() => void ask(false)}><Sparkles/>{t(asking ? 'Answering…' : 'Answer latest turn')}</button>
        <button type="button" className="icon" aria-label={t('Clear meeting')} title={t('Clear meeting')} disabled={!lines.length && !answers.length} onClick={clear}><Trash2/></button>
      </footer>
      {answeredCount > 0 && <p className="assistant-note assistant-count">{t('{count} lines answered', { count: answeredCount })}</p>}
    </>}
    {(problem || status) && <p className={'assistant-status' + (problem ? ' assistant-problem' : '')} role={problem ? 'alert' : 'status'}>{problem || status}</p>}
  </section>
}

