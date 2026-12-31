import { useEffect, useLayoutEffect, useReducer, useRef, useState } from 'react'
import { AppWindow, CircleStop, GripVertical, LoaderCircle, MessageCircleQuestion, Mic, Square, X } from 'lucide-react'
import { captionsWindow, type OverlayAct, type OverlayView } from '../captionsOverlay'
import { formatNumber, initializeI18n, useI18n } from '../i18n'
import { initializeTheme } from '../theme'
import { Markdown } from './Markdown'

/** How long after a drag the window asks for its size again. */
const AFTER_DRAG_MS = 600

/** The small window above other apps. It draws what the page of the main window sends, and knows nothing else. */
export function CaptionsOverlay() {
  const { t, locale } = useI18n()
  const [view, setView] = useState<OverlayView | null>(null), [away, setAway] = useState(false)
  const box = useRef<HTMLElement>(null), height = useRef(0)
  useEffect(() => {
    let live = true, stop: (() => void) | undefined, look = ''
    void captionsWindow.watch(next => {
      if (!live) return
      if (next && look !== JSON.stringify([next.appearance, next.language])) {
        look = JSON.stringify([next.appearance, next.language])
        initializeTheme().syncFromSettings(next.appearance); initializeI18n().setPreference(next.language)
      }
      setView(next)
    }).then(ended => { if (!live) { ended(); return } stop = ended; void captionsWindow.act({ kind: 'ready' }).catch(() => {}) }).catch(() => {})
    return () => { live = false; stop?.() }
  }, [])
  const listen = view?.listen, there = !!view, [, measure] = useReducer((count: number) => count + 1, 0)
  // Its lines break elsewhere once the window has its real width.
  useEffect(() => {
    if (!there || typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(measure)
    observer.observe(box.current!)
    return () => observer.disconnect()
  }, [there])
  // Every start is another question, and so is every time that the window comes back.
  useEffect(() => setAway(false), [listen])
  // The window is as high as this, and comes up only now that there is something in it.
  useLayoutEffect(() => {
    if (!view) { height.current = 0; return }
    const needed = box.current!.offsetHeight
    if (height.current === needed && needed) return
    let timer: ReturnType<typeof setTimeout> | undefined, live = true
    const fit = () => void captionsWindow.fit(needed).then(done => { if (!live) return; if (done) height.current = needed; else timer = setTimeout(fit, AFTER_DRAG_MS) }).catch(() => {})
    fit()
    return () => { live = false; clearTimeout(timer) }
  })
  if (!view) return null

  const press = (action: OverlayAct) => () => void captionsWindow.act(action).catch(() => {})
  const { appearance: look, step, lines, interim, answer } = view, listening = step !== 'off'
  const open = <button className="btn" onClick={press({ kind: 'open' })}><AppWindow/>{t('Open Solum')}</button>
  return <main className="captions-window" onClickCapture={event => { /* A link would open in here. Solum shows the same answer. */ if ((event.target as Element).closest('a')) event.preventDefault() }}>
    <section ref={box} className="captions" aria-label={t('Live captions')}>
      <div className="captions-bar">
        <button className="icon captions-grip" tabIndex={-1} aria-label={t('Move the captions')} title={t('Move the captions')} onPointerDown={event => { if (event.button === 0) void captionsWindow.drag().catch(() => {}) }}><GripVertical/></button>
        <span role="status" className="muted">{view.playing ?? t(step === 'listening' ? 'Listening' : step === 'starting' ? 'Starting…' : 'Nobody listens.')}
          {view.translatedTo && <> · {t('Translated to {language}', { language: view.translatedTo })}{view.translating && <LoaderCircle className="animate-spin inline-block" size={12}/>}</>}</span>
        {listening && <button className="btn" onClick={press({ kind: 'stop' })}><CircleStop/>{t('Stop listening')}</button>}
        {view.translatedTo && <button className="btn" onClick={press({ kind: 'stopTranslating' })}><CircleStop/>{t('Stop translating')}</button>}
        <button className="btn" disabled={!view.ready} onClick={press({ kind: 'answer' })}><MessageCircleQuestion/>{t('Answer')}</button>
        <button className="icon" aria-label={t('Open Solum')} title={t('Open Solum')} onClick={press({ kind: 'open' })}><AppWindow/></button>
        <button className="icon" aria-label={t('Close')} title={t('Close')} onClick={press({ kind: 'close' })}><X/></button>
      </div>
      <div className="captions-lines" data-color={look.captionColor} style={{ fontSize: look.captionSize, ['--captions-backdrop' as string]: `${look.captionBackdrop}%` }}>
        {!lines.length && !interim && <p>{t(listening ? 'Say something.' : 'What is said appears here.')}</p>}
        {lines.map(({ id, text, other, apart }) => <p key={id}>{other ?? text}{other ? other !== text && <small>{text}</small> : other === null && <small>{t('Not sent, because of your excluded words')}</small>}{apart && <small>{t('Left out of answers and translations, because an app that you have excluded was in front')}</small>}</p>)}
        {interim && <p className="captions-interim">{interim}</p>}
      </div>
      {(view.asking || view.answerProblem !== undefined || answer) && <section className="captions-answers" aria-label={t('Answers')}>
        {view.asking && <p role="status" className="flex items-center gap-2">{!view.deciding && <LoaderCircle className="animate-spin" size={14}/>}{t(view.deciding ? 'It waits for you.' : 'Looking for an answer…')}
          {view.deciding && open}<button className="btn" onClick={press({ kind: 'stopAnswer' })}><Square/>{t('Stop')}</button></p>}
        {view.answerProblem !== undefined && <p role="alert">{view.answerProblem}</p>}
        {answer && <div aria-live="polite" key={answer.id}>
          <p className="muted">{t('About “{text}”', { text: answer.about })} · {answer.model}</p>
          <Markdown text={answer.text}/>
          {answer.leftOut > 0 && <p className="muted">{t('Sources that were not sent because of your excluded words: {count}.', { count: formatNumber(locale, answer.leftOut) })}</p>}
          {answer.withheld > 0 && <p className="muted">{t('Lines that were not sent because of your excluded words: {count}.', { count: formatNumber(locale, answer.withheld) })}</p>}
        </div>}
      </section>}
      {view.problem && <p role="alert">{t(view.problem)} {view.unseen && t('Listening can end while the window of Solum is covered or hidden. Keep a part of it on the screen.')} {open}</p>}
      {view.translationProblem !== undefined && <p role="alert">{view.translationProblem} {open}</p>}
      {listen === 'first' && <p className="captions-start"><span className="muted">{t('Start listening in Solum once. After that you can start here, until you quit Solum.')}</span>{open}</p>}
      {listen === 'never' && <p className="muted">{t('This app cannot recognize speech here.')} {t('Captions also follow the recording of a meeting that has a transcript.')}</p>}
      {(listen === 'here' || listen === 'away') && <div className="captions-start">
        {listen === 'here' ? <span className="muted">{t('The speech is recognized on this computer.')}</span>
          : <label className="flex items-start gap-2"><input type="checkbox" checked={away} onChange={event => setAway(event.target.checked)}/>
            {t('Send the sound away for this. The speech recognition of this app may send it to its maker, such as Apple or Google.')}</label>}
        {view.beside && <span className="muted">{t('A meeting is being recorded. The speech recognition of this computer opens the microphone once more beside that. When the recording then says that it hears nothing, stop listening.')}</span>}
        <button className="btn primary" disabled={listen === 'away' && !away} onClick={() => { setAway(false); press({ kind: 'listen', away: listen === 'away' })() }}><Mic/>{t('Listen')}</button>
      </div>}
    </section>
  </main>
}
