import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent } from 'react'
import { GripHorizontal, Mic, MicOff, Pause, Play, Settings2, Upload, X } from 'lucide-react'
import {
  CAPTION_COLORS, CAPTION_LANGUAGE_CODES, CAPTION_POSITIONS, CAPTION_RANGES, cueAt, DEFAULT_CAPTION_PREFS, parseCaptions,
  type CaptionCue, type CaptionPrefs,
} from '../../../../packages/core/src/captions/captions'
import { api } from '../api'
import { useI18n, type MessageKey } from '../i18n'

export const isMac = () => /Mac/.test(navigator.platform)

export function shortcutLabel(shortcut: string) {
  const mac = isMac()
  return shortcut.split('+').map(part => part === 'Mod' ? (mac ? '⌘' : 'Ctrl') : part === 'Cmd' ? '⌘' : part === 'Ctrl' ? (mac ? '⌃' : 'Ctrl')
    : part === 'Alt' ? (mac ? '⌥' : 'Alt') : part === 'Shift' ? (mac ? '⇧' : 'Shift') : part).join(mac ? '' : '+')
}

/** Whether a key press is this shortcut. Mod is Cmd on a Mac and Ctrl elsewhere. Never while Korean is being composed. */
export function matchesCaptionShortcut(event: KeyboardEvent, shortcut: string) {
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

/** Keys pressed while recording a shortcut, as "Mod+Shift+L". Null while only modifiers are down. */
export function captionShortcutFromEvent(event: KeyboardEvent): string | null {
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

const SPOKEN = [
  { value: '', label: 'App language' }, { value: 'en-US', label: 'English' }, { value: 'ko-KR', label: '한국어' },
  { value: 'ja-JP', label: '日本語' }, { value: 'zh-CN', label: '中文' }, { value: 'es-ES', label: 'Español' },
  { value: 'fr-FR', label: 'Français' }, { value: 'de-DE', label: 'Deutsch' }, { value: 'sv-SE', label: 'Svenska' },
] as const

const LANGUAGE_NAMES: Record<string, MessageKey> = {
  none: 'Off', en: 'English', ko: '한국어', ja: '日本語', zh: '中文', es: 'Español', fr: 'Français', de: 'Deutsch', sv: 'Svenska',
}

interface Line { id: number; text: string; translated?: string; pending?: boolean }

const clock = (ms: number) => {
  const total = Math.floor(ms / 1000)
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`
}

export function CaptionsOverlay({ open, close, prefs, savePrefs }: {
  open: boolean
  close: () => void
  prefs: CaptionPrefs
  savePrefs: (patch: Partial<CaptionPrefs>) => Promise<void>
}) {
  const { t, locale } = useI18n()
  const [lines, setLines] = useState<Line[]>([])
  const [interim, setInterim] = useState('')
  const [listening, setListening] = useState(false)
  const [status, setStatus] = useState('')
  const [problem, setProblem] = useState('')
  const [panel, setPanel] = useState(false)
  const [adding, setAdding] = useState(false)
  const [draft, setDraft] = useState('')
  const [cues, setCues] = useState<CaptionCue[]>([])
  const [playing, setPlaying] = useState(false)
  const [elapsed, setElapsed] = useState(0)
  const [shortcutDraft, setShortcutDraft] = useState<string>()
  const [drag, setDrag] = useState<{ x: number; y: number }>()
  const recognition = useRef<SpeechRecognitionLike | null>(null)
  const wantListening = useRef(false)
  const nextId = useRef(1)
  const composing = useRef(false)
  const prefsRef = useRef(prefs)
  prefsRef.current = prefs
  const translated = useRef(new Map<string, string>())
  const Recognition = useMemo(() => (typeof window === 'undefined' ? undefined : speechRecognition()), [])
  const timed = cues.some(cue => cue.startMs !== undefined)
  const duration = timed ? Math.max(...cues.map(cue => cue.endMs ?? cue.startMs ?? 0)) : 0

  const translate = useCallback(async (items: Line[]) => {
    const target = prefsRef.current.translateTo
    if (target === 'none' || !items.length) return
    const todo = items.filter(item => !translated.current.has(target + '\n' + item.text))
    const known = items.filter(item => translated.current.has(target + '\n' + item.text))
    if (known.length) setLines(now => now.map(line => {
      const hit = known.find(item => item.id === line.id)
      return hit ? { ...line, translated: translated.current.get(target + '\n' + hit.text) } : line
    }))
    if (!todo.length) return
    setLines(now => now.map(line => todo.some(item => item.id === line.id) ? { ...line, pending: true } : line))
    try {
      const result = await api.translateCaptions(todo.map(item => item.text), target)
      if (prefsRef.current.translateTo !== target) return
      todo.forEach((item, index) => translated.current.set(target + '\n' + item.text, result.lines[index]!))
      setLines(now => now.map(line => {
        const index = todo.findIndex(item => item.id === line.id)
        return index === -1 ? line : { ...line, translated: result.lines[index], pending: false }
      }))
      setProblem('')
    } catch (error) {
      setLines(now => now.map(line => todo.some(item => item.id === line.id) ? { ...line, pending: false } : line))
      setProblem((error as Error).message)
    }
  }, [])

  const addLines = useCallback((texts: string[]) => {
    const added = texts.map(text => ({ id: nextId.current++, text }))
    if (!added.length) return
    setLines(now => [...now, ...added].slice(-200))
    void translate(added)
  }, [translate])

  // When the target language changes, translate what is on screen again.
  const target = prefs.translateTo
  const shownKey = lines.map(line => line.id).join(',')
  useEffect(() => {
    if (!open || target === 'none') return
    setLines(now => now.map(line => ({ ...line, translated: undefined })))
    void translate(lines.slice(-prefs.lineCount).map(({ id, text }) => ({ id, text })))
    // Only when the target changes or captions open.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [target, open])
  void shownKey

  const stopListening = useCallback(() => {
    wantListening.current = false
    recognition.current?.stop()
    recognition.current = null
    setListening(false)
    setInterim('')
  }, [])

  const startListening = useCallback(() => {
    if (!Recognition) { setProblem(t('This app cannot listen to the microphone here. Add captions from a file or as text instead.')); return }
    setProblem('')
    setCues([]); setPlaying(false)
    const session = new Recognition()
    session.lang = prefsRef.current.spokenLanguage || (locale === 'ko' ? 'ko-KR' : 'en-US')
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
      if (finals.length) addLines(finals)
    }
    session.onerror = event => {
      if (event.error === 'no-speech' || event.error === 'aborted') return
      wantListening.current = false
      setProblem(event.error === 'not-allowed' || event.error === 'service-not-allowed'
        ? t('The microphone was not allowed. Allow it for Solum, or add captions from a file or as text.')
        : t('Listening stopped.') + ' ' + event.error)
    }
    session.onend = () => {
      // Browsers end a session after a pause. Keep listening until the user stops.
      if (wantListening.current && recognition.current === session) { try { session.start() } catch { /* Already started. */ } }
      else setListening(false)
    }
    recognition.current = session
    wantListening.current = true
    try { session.start(); setListening(true); setStatus('') } catch { setProblem(t('Listening could not start.')) }
  }, [Recognition, addLines, locale, t])

  useEffect(() => { if (!open) stopListening() }, [open, stopListening])
  useEffect(() => () => stopListening(), [stopListening])

  // Captions added from a file with times play by their times.
  useEffect(() => {
    if (!playing) return
    const started = performance.now() - elapsed
    const timer = window.setInterval(() => {
      const now = performance.now() - started
      setElapsed(now)
      if (now > duration + 500) setPlaying(false)
    }, 100)
    return () => window.clearInterval(timer)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [playing, duration])

  const playedIndex = timed ? cueAt(cues, elapsed) : -1
  const playedKey = useRef('')
  useEffect(() => {
    if (!timed) return
    const count = prefs.lineCount
    const from = Math.max(0, playedIndex - count + 1)
    const shown = playedIndex < 0 ? [] : cues.slice(from, playedIndex + 1).map((cue, index) => ({ id: -(from + index + 1), text: cue.text }))
    const key = shown.map(line => line.id).join(',')
    if (key === playedKey.current) return
    playedKey.current = key
    setLines(shown)
    void translate(shown)
  }, [playedIndex, timed, cues, prefs.lineCount, translate])

  function loadCaptions(text: string) {
    const parsed = parseCaptions(text)
    if (!parsed.length) { setProblem(t('No captions were found in that.')); return }
    stopListening()
    setProblem('')
    setCues(parsed)
    setAdding(false)
    setDraft('')
    playedKey.current = ''
    if (parsed.some(cue => cue.startMs !== undefined)) {
      setElapsed(0); setLines([]); setPlaying(true)
      setStatus(t('{count} captions added', { count: parsed.length }))
    } else {
      setPlaying(false)
      const shown = parsed.map(cue => ({ id: nextId.current++, text: cue.text }))
      setLines(shown.slice(-200))
      void translate(shown.slice(-prefs.lineCount))
      setStatus(t('{count} captions added', { count: parsed.length }))
    }
  }

  async function readFile(file: File | undefined) {
    if (!file) return
    loadCaptions(await file.text())
  }

  // Moving the captions by dragging the grip.
  const start = useRef<{ px: number; py: number; x: number; y: number } | undefined>(undefined)
  function onPointerDown(event: ReactPointerEvent<HTMLButtonElement>) {
    event.preventDefault()
    event.currentTarget.setPointerCapture?.(event.pointerId)
    start.current = { px: event.clientX, py: event.clientY, x: prefs.offsetX, y: prefs.offsetY }
  }
  function onPointerMove(event: ReactPointerEvent<HTMLButtonElement>) {
    if (!start.current) return
    setDrag({ x: start.current.x + event.clientX - start.current.px, y: start.current.y + event.clientY - start.current.py })
  }
  function onPointerUp() {
    if (!start.current) return
    start.current = undefined
    if (drag) void savePrefs({ offsetX: Math.round(drag.x), offsetY: Math.round(drag.y) })
    setDrag(undefined)
  }
  function nudge(dx: number, dy: number) {
    void savePrefs({ offsetX: prefs.offsetX + dx, offsetY: prefs.offsetY + dy })
  }

  if (!open) return null
  const offsetX = drag?.x ?? prefs.offsetX
  const offsetY = drag?.y ?? prefs.offsetY
  const visible = lines.slice(-prefs.lineCount)
  const showInterim = interim && !timed
  const style = {
    '--caption-size': prefs.fontSize + 'px',
    '--caption-bg-opacity': String(prefs.backgroundOpacity / 100),
    transform: `translate(calc(-50% + ${offsetX}px), ${offsetY}px)`,
  } as CSSProperties

  const number = (key: 'fontSize' | 'backgroundOpacity' | 'lineCount', label: MessageKey, step = 1) =>
    <label className="captions-field">{t(label)}
      <input className="field" type="range" min={CAPTION_RANGES[key][0]} max={CAPTION_RANGES[key][1]} step={step} value={prefs[key]}
        onChange={event => void savePrefs({ [key]: Number(event.target.value) })}/>
      <output>{prefs[key]}</output>
    </label>

  return <section className={'captions-overlay captions-' + prefs.position + ' captions-ink-' + prefs.color} style={style} role="region" aria-label={t('Live captions')}>
    <div className="captions-lines" aria-live="polite">
      {visible.length === 0 && !showInterim && <p className="captions-empty">{t(listening ? 'Listening…' : 'Captions appear here.')}</p>}
      {visible.map(line => <p className="captions-line" key={line.id}>
        <span>{line.translated ?? line.text}</span>
        {line.translated && line.translated !== line.text && <small>{line.text}</small>}
        {!line.translated && line.pending && <small>{t('Translating…')}</small>}
      </p>)}
      {showInterim && <p className="captions-line captions-interim"><span>{interim}</span></p>}
    </div>
    <div className="captions-bar">
      <button type="button" className="captions-grip" aria-label={t('Move captions')} title={t('Move captions')}
        onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={onPointerUp} onPointerCancel={onPointerUp}
        onKeyDown={event => {
          const moves: Record<string, [number, number]> = { ArrowLeft: [-16, 0], ArrowRight: [16, 0], ArrowUp: [0, -16], ArrowDown: [0, 16] }
          const move = moves[event.key]
          if (move) { event.preventDefault(); nudge(...move) }
        }}><GripHorizontal/></button>
      <button type="button" className="btn" aria-pressed={listening} disabled={!Recognition && !listening} onClick={() => listening ? stopListening() : startListening()}>
        {listening ? <MicOff/> : <Mic/>}{t(listening ? 'Stop listening' : 'Listen')}
      </button>
      {timed && <button type="button" className="btn" aria-pressed={playing} onClick={() => { if (!playing && elapsed > duration) setElapsed(0); setPlaying(value => !value) }}>
        {playing ? <Pause/> : <Play/>}{t(playing ? 'Pause' : 'Play')}<span className="captions-time">{clock(elapsed)}</span>
      </button>}
      <button type="button" className="btn" aria-expanded={adding} onClick={() => { setAdding(value => !value); setPanel(false) }}><Upload/>{t('Add captions')}</button>
      <button type="button" className="btn" aria-expanded={panel} aria-label={t('Caption settings')} title={t('Caption settings')} onClick={() => { setPanel(value => !value); setAdding(false) }}><Settings2/></button>
      <button type="button" className="icon" aria-label={t('Hide captions')} title={t('Hide captions')} onClick={close}><X/></button>
    </div>
    {adding && <div className="captions-panel">
      <label className="captions-field captions-wide">{t('Caption file (.srt, .vtt or .txt)')}
        <input type="file" accept=".srt,.vtt,.txt,text/plain,text/vtt" onChange={event => { void readFile(event.target.files?.[0]); event.target.value = '' }}/>
      </label>
      <label className="captions-field captions-wide">{t('Or paste captions or text')}
        <textarea className="field" rows={4} value={draft} onChange={event => setDraft(event.target.value)}
          onCompositionStart={() => { composing.current = true }} onCompositionEnd={() => { composing.current = false }}
          onKeyDown={event => {
            if (event.key === 'Enter' && (event.metaKey || event.ctrlKey) && !(event.nativeEvent.isComposing || composing.current || event.keyCode === 229)) { event.preventDefault(); loadCaptions(draft) }
          }}/>
      </label>
      <div className="captions-actions"><button type="button" className="btn" disabled={!draft.trim()} onClick={() => loadCaptions(draft)}>{t('Show these captions')}</button></div>
    </div>}
    {panel && <div className="captions-panel">
      <div className="captions-field">{t('Position')}
        <div className="segments" role="group" aria-label={t('Position')}>
          {CAPTION_POSITIONS.map(position => <button type="button" key={position} aria-pressed={prefs.position === position}
            onClick={() => void savePrefs({ position, offsetX: 0, offsetY: 0 })}>{t(position === 'top' ? 'Top' : position === 'center' ? 'Center' : 'Bottom')}</button>)}
        </div>
      </div>
      {number('fontSize', 'Text size')}
      <div className="captions-field">{t('Text color')}
        <div className="captions-colors" role="group" aria-label={t('Text color')}>
          {CAPTION_COLORS.map(value => <button type="button" key={value} className={'captions-color captions-color-' + value} aria-pressed={prefs.color === value}
            aria-label={t(value === 'white' ? 'White' : value === 'yellow' ? 'Yellow' : 'Black')} onClick={() => void savePrefs({ color: value })}/>)}
        </div>
      </div>
      {number('backgroundOpacity', 'Background opacity', 5)}
      {number('lineCount', 'Lines')}
      <label className="captions-field">{t('Translate to')}
        <select className="field" value={prefs.translateTo} onChange={event => void savePrefs({ translateTo: event.target.value as CaptionPrefs['translateTo'] })}>
          {CAPTION_LANGUAGE_CODES.map(code => <option key={code} value={code}>{t(LANGUAGE_NAMES[code]!)}</option>)}
        </select>
      </label>
      <label className="captions-field">{t('Spoken language')}
        <select className="field" value={prefs.spokenLanguage} onChange={event => void savePrefs({ spokenLanguage: event.target.value })}>
          {SPOKEN.map(item => <option key={item.value} value={item.value}>{item.value ? item.label : t(item.label)}</option>)}
        </select>
      </label>
      <div className="captions-field">{t('Show or hide shortcut')}
        <button type="button" className="btn captions-shortcut" aria-label={t('Show or hide shortcut')} onClick={() => setShortcutDraft('')} onKeyDown={event => {
          if (shortcutDraft === undefined) return
          event.preventDefault(); event.stopPropagation()
          if (event.key === 'Escape') { setShortcutDraft(undefined); return }
          if ((event.key === 'Backspace' || event.key === 'Delete') && !event.metaKey && !event.ctrlKey) { setShortcutDraft(undefined); void savePrefs({ shortcut: '' }); return }
          const next = captionShortcutFromEvent(event.nativeEvent)
          if (!next) return
          if (!next.split('+').slice(0, -1).some(part => part !== 'Shift')) { setShortcutDraft(next); return }
          setShortcutDraft(undefined)
          void savePrefs({ shortcut: next })
        }} onBlur={() => setShortcutDraft(undefined)}>
          {shortcutDraft === undefined ? (prefs.shortcut ? shortcutLabel(prefs.shortcut) : t('None')) : shortcutDraft ? shortcutLabel(shortcutDraft) : t('Press keys')}
        </button>
      </div>
      <p className="captions-note">{t('Translation uses the model chosen in Settings, through its official CLI. Captions stay on this computer until then.')}</p>
      <div className="captions-actions"><button type="button" className="btn" onClick={() => void savePrefs({ ...DEFAULT_CAPTION_PREFS })}>{t('Reset caption settings')}</button></div>
    </div>}
    {(problem || status) && <p className={'captions-status' + (problem ? ' captions-problem' : '')} role={problem ? 'alert' : 'status'}>{problem || status}</p>}
  </section>
}
