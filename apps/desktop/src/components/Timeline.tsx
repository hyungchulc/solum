import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent } from 'react'
import { Bookmark, ChevronLeft, ChevronRight, X } from 'lucide-react'
import {
  appLook, frameOfDay, LINE_MS, linesAt, moveStrip, nearestFrame, stripAround, type StripSizes, type TimelineFrame, type TimelineWindow,
} from '../../../../packages/core/src/timeline/timeline'
import { formatShortcut } from '../../../../packages/core/src/shortcuts/shortcuts'
import { isApplePlatform, isImeEvent } from '../commandPalette'
import { useI18n } from '../i18n'
import { createThumbnails } from '../thumbnails'
import { useApi } from '../workspace'
import { errorMessage } from './ui'

const SIZES: StripSizes = { step: 136, gap: 116, gapMs: 5 * 60_000 }
/** More is loaded when the frame in the middle is this near to an end. And this many are held at most. */
const MARGIN = 60, KEPT = 1500
const JUMP_MS = 30_000

/** The part of the history that is loaded, the frame in the middle and how far the strip is moved away from it. */
interface Place { history: TimelineWindow; index: number; shift: number }

/** Adds a part at one end, and lets go of what is far away at the other. The same frame stays in the middle. */
export function joinHistory({ history, index, shift }: Place, part: TimelineWindow, side: 'older' | 'newer', kept = KEPT): Place {
  const older = side === 'older'
  let frames = older ? [...part.frames, ...history.frames] : [...history.frames, ...part.frames]
  const next = { older: older ? part.older : history.older, newer: older ? history.newer : part.newer }
  if (older) index += part.frames.length
  if (frames.length > kept) {
    if (older) { frames = frames.slice(0, kept); next.newer = true }
    else { index -= frames.length - kept; frames = frames.slice(-kept); next.older = true }
  }
  const from = next.older ? frames[0]!.at - LINE_MS : -Infinity, to = next.newer ? frames.at(-1)!.at + LINE_MS : Infinity
  const lines = new Map([...history.lines, ...part.lines].filter(({ at }) => at >= from && at <= to).map(line => [line.id, line]))
  return { history: { frames, lines: [...lines.values()].sort((a, b) => a.at - b.at), ...next }, index: Math.max(0, index), shift }
}

const localDay = (time: number) => {
  const date = new Date(time)
  return [String(date.getFullYear()).padStart(4, '0'), date.getMonth() + 1, date.getDate()].map(part => String(part).padStart(2, '0')).join('-')
}

function AppMark({ frame }: { frame: Pick<TimelineFrame, 'app' | 'bundleId'> }) {
  const { letters, color } = appLook(frame.app, frame.bundleId)
  return <span className="timeline-app" style={{ '--app': color } as CSSProperties} aria-hidden="true">{letters}</span>
}

type Thumbnail = ReturnType<typeof createThumbnails>
/** The kept picture of a frame, or what was read on the screen. A small copy comes first. */
function FramePicture({ frame, thumbnail, large }: { frame: TimelineFrame; thumbnail: Thumbnail; large?: boolean }) {
  const api = useApi()
  const [url, setUrl] = useState('')
  const { picture } = frame
  useEffect(() => {
    if (!picture) return
    const stop = new AbortController()
    let sharp = false
    const show = (next: string, full: boolean) => { if (!stop.signal.aborted && (full || !sharp)) { sharp ||= full; setUrl(next) } }
    // One that is only passed by is not loaded. Without a picture the text stays.
    const wait = setTimeout(() => {
      thumbnail(picture, stop.signal).then(next => show(next, false)).catch(() => undefined)
      if (large) api.picture(picture, stop.signal).then(({ dataUrl }) => show(dataUrl, true)).catch(() => undefined)
    }, 120)
    return () => { clearTimeout(wait); stop.abort() }
  }, [api, large, picture, thumbnail])
  if (url) return <img src={url} alt="" draggable={false}/>
  return <span className="timeline-text">{large ? frame.text : frame.text.slice(0, 160)}</span>
}

/** Everything that was captured, over the whole window. It is loaded in parts, and only while this is open. */
export function Timeline({ shortcut, close, openRecord }: { shortcut: string; close: () => void; openRecord: (id: string) => void }) {
  const { t, locale } = useI18n()
  const api = useApi()
  const [thumbnail] = useState(() => createThumbnails(api))
  const [place, setPlace] = useState<Place>()
  const [problem, setProblem] = useState<{ error: unknown; again: () => void }>()
  const [note, setNote] = useState('')
  /** A date that is being typed. */
  const [day, setDay] = useState<string>()
  const [moving, setMoving] = useState(false)
  const [width, setWidth] = useState(1400)
  const dialog = useRef<HTMLDialogElement>(null), strip = useRef<HTMLDivElement>(null)
  const asked = useRef(0), adding = useRef(false), open = useRef(true)
  const drag = useRef<{ x: number; far: number } | undefined>(undefined)

  useLayoutEffect(() => {
    const element = dialog.current!
    const measure = () => setWidth(strip.current?.clientWidth || 1400)
    open.current = true
    element.showModal()
    strip.current?.focus()
    measure()
    window.addEventListener('resize', measure)
    return () => { open.current = false; element.close(); window.removeEventListener('resize', measure) }
  }, [])

  /** Goes to another part of the history. Only the last one that was asked for counts. */
  const goTo = useCallback((around: number | undefined, pick: (frames: TimelineFrame[]) => { index: number; note?: string }) => {
    const request = ++asked.current
    setProblem(undefined)
    api.timeline(around === undefined ? {} : { around }).then(history => {
      if (!open.current || request !== asked.current) return
      const { index, note = '' } = pick(history.frames)
      setPlace({ history, index: Math.max(0, index), shift: 0 })
      setNote(note)
    }).catch(error => { if (open.current && request === asked.current) setProblem({ error, again: () => goTo(around, pick) }) })
  }, [api])
  const goToNewest = useCallback(() => goTo(undefined, frames => ({ index: frames.length - 1 })), [goTo])
  useEffect(goToNewest, [goToNewest])

  const { frames = [], lines = [], older = false, newer = false } = place?.history ?? {}
  const index = place?.index ?? 0
  const current: TimelineFrame | undefined = frames[index]

  // The next part comes before its end is reached. After one that failed, the next one is only tried when somebody asks for it.
  useEffect(() => {
    const side = older && index < MARGIN ? 'older' : newer && index >= frames.length - MARGIN ? 'newer' : undefined
    if (!side || adding.current || problem) return
    const end = side === 'older' ? frames[0]! : frames.at(-1)!
    adding.current = true
    api.timeline(side === 'older' ? { before: end } : { after: end }).then(part => {
      adding.current = false
      // Not when another part of the history is on the screen by now.
      if (open.current) setPlace(now => now && (side === 'older' ? now.history.frames[0] : now.history.frames.at(-1))?.id === end.id ? joinHistory(now, part, side) : now && { ...now })
    }).catch(error => {
      adding.current = false
      if (open.current) setProblem({ error, again: () => setProblem(undefined) })
    })
  }, [api, frames, index, newer, older, place, problem])

  const select = (find: (index: number, frames: TimelineFrame[]) => number) => {
    setNote('')
    setPlace(now => {
      const all = now?.history.frames
      return all?.length ? { ...now!, shift: 0, index: Math.min(Math.max(find(now!.index, all), 0), all.length - 1) } : now
    })
  }
  /** At least one frame further, also when nothing was captured in between. */
  const jump = (ms: number) => select((from, all) => {
    const found = nearestFrame(all, all[from]!.at + ms)
    return ms < 0 ? Math.min(found, from - 1) : Math.max(found, from + 1)
  })
  const move = (pixels: number) => {
    setNote('')
    setPlace(now => now && { ...now, ...moveStrip(now.history.frames, now.index, now.shift + pixels, SIZES) })
  }
  const settle = () => { setMoving(false); setPlace(now => now && { ...now, shift: 0 }) }
  const goToDay = (value: string) => {
    setDay(value)
    const start = new Date(value + 'T00:00'), end = new Date(start)
    // Also while a year is being typed, which goes through the years 2 and 20.
    if (!(start.getFullYear() >= 1970)) return
    end.setDate(end.getDate() + 1)
    goTo(start.getTime(), found => {
      const { index, found: any } = frameOfDay(found, start.getTime(), end.getTime())
      return { index, note: any ? '' : t('Nothing was captured on that day. This is the nearest moment.') }
    })
  }

  useEffect(() => {
    const element = strip.current!
    let wait: ReturnType<typeof setTimeout>
    const wheel = (event: WheelEvent) => {
      event.preventDefault()
      const delta = Math.abs(event.deltaX) > Math.abs(event.deltaY) ? event.deltaX : event.deltaY
      setMoving(true)
      move(delta * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? element.clientWidth : 1))
      clearTimeout(wait)
      wait = setTimeout(settle, 160)
    }
    // React would add one that cannot keep the page from scrolling.
    element.addEventListener('wheel', wheel, { passive: false })
    return () => { clearTimeout(wait); element.removeEventListener('wheel', wheel) }
  }, [])

  const items = useMemo(() => place ? stripAround(place.history.frames, place.index, place.shift, width / 2, SIZES) : [], [place, width])
  const onPointerDown = (event: PointerEvent) => {
    if (event.button) return
    drag.current = { x: event.clientX, far: 0 }
    strip.current!.setPointerCapture?.(event.pointerId)
  }
  const onPointerMove = (event: PointerEvent) => {
    const from = drag.current
    if (!from) return
    const by = from.x - event.clientX
    drag.current = { x: event.clientX, far: from.far + Math.abs(by) }
    if (drag.current.far < 4) return
    setMoving(true)
    move(by)
  }
  const onPointerUp = (event: PointerEvent) => {
    const from = drag.current
    drag.current = undefined
    if (!from) return
    if (from.far >= 4) { settle(); return }
    // A click, not a move: the frame that is there.
    const box = strip.current!.getBoundingClientRect(), x = event.clientX - box.left - box.width / 2
    const near = items.filter(item => item.kind === 'frame').sort((a, b) => Math.abs(a.x - x) - Math.abs(b.x - x))[0]
    if (near && Math.abs(near.x - x) <= SIZES.step / 2) select(() => near.index)
  }
  const onKeyDown = (event: KeyboardEvent) => {
    if (isImeEvent(event)) return
    // Not for Settings or anything else behind this.
    if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); close(); return }
    if (event.metaKey || event.ctrlKey || event.altKey || (event.target as HTMLElement).closest('input') || !current) return
    const act = {
      ArrowLeft: () => event.shiftKey ? jump(-JUMP_MS) : select(at => at - 1), ArrowRight: () => event.shiftKey ? jump(JUMP_MS) : select(at => at + 1),
      Home: () => goTo(0, () => ({ index: 0 })), End: goToNewest,
    }[event.key]
    if (act) { event.preventDefault(); act() }
  }

  const time = new Intl.DateTimeFormat(locale, { hour: 'numeric', minute: '2-digit' })
  const full = new Intl.DateTimeFormat(locale, { weekday: 'short', year: 'numeric', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', second: '2-digit' })
  const span = (ms: number) => {
    const [amount, unit] = ms < 3_600_000 ? [ms / 60_000, 'minute'] : ms < 86_400_000 ? [ms / 3_600_000, 'hour'] : [ms / 86_400_000, 'day']
    return new Intl.NumberFormat(locale, { style: 'unit', unit: unit as string, unitDisplay: 'long', maximumFractionDigits: 0 }).format(amount as number)
  }
  const appName = (frame: Pick<TimelineFrame, 'app'>) => frame.app || t('Unknown app')
  const said = linesAt(lines, frames, index)

  return <dialog ref={dialog} className="timeline" aria-label={t('Timeline')} onKeyDown={onKeyDown} onCancel={event => { event.preventDefault(); close() }}>
    <header>
      <h2>{t('Timeline')}</h2>
      {current && <time dateTime={new Date(current.at).toISOString()}>{full.format(current.at)}</time>}
      <span className="timeline-tools">
        <input className="field" type="date" aria-label={t('Go to a day')} value={day ?? (current ? localDay(current.at) : '')} onChange={event => goToDay(event.target.value)} onBlur={() => setDay(undefined)}/>
        <button type="button" className="btn" onClick={() => jump(-JUMP_MS)} aria-disabled={!current} title={t('30 seconds back') + ' (⇧←)'}><ChevronLeft/>{t('30 s')}</button>
        <button type="button" className="btn" onClick={() => jump(JUMP_MS)} aria-disabled={!current} title={t('30 seconds on') + ' (⇧→)'}>{t('30 s')}<ChevronRight/></button>
        <button type="button" className="btn" onClick={goToNewest}>{t('Newest')}</button>
        <button type="button" className="icon" aria-label={t('Close')} title={t('Close') + ' (Esc)'} onClick={close}><X/></button>
      </span>
    </header>
    <p className="timeline-note" role="status">{note}</p>
    {!!problem && <div className="refresh-error" role="alert"><span>{t('The timeline could not be loaded.')} {errorMessage(problem.error)}</span><button type="button" className="btn" onClick={problem.again}>{t('Retry')}</button></div>}
    <div className="timeline-stage">
      {current ? <figure>
          <div className="timeline-screen"><FramePicture key={current.id} frame={current} thumbnail={thumbnail} large/></div>
          <figcaption><AppMark frame={current}/><strong>{appName(current)}</strong><span className="timeline-title">{current.title}</span>
            {current.bookmarked && <Bookmark role="img" aria-label={t('Bookmarked')}/>}
            <button type="button" className="btn" onClick={() => openRecord(current.id)}>{t('Open the record')}</button></figcaption>
        </figure>
        : place ? <div className="timeline-empty"><h3>{t('Nothing is captured yet')}</h3><p>{t('What Solum captures from the screen, or takes over from Reprise, appears here in the order of its time.')}</p></div>
        : !problem && <p role="status">{t('Loading the timeline…')}</p>}
    </div>
    <div ref={strip} className="timeline-strip" data-moving={moving || undefined} role="slider" tabIndex={0} aria-label={t('Captured moments')} aria-valuemin={0} aria-valuemax={Math.max(0, frames.length - 1)} aria-valuenow={index}
      aria-valuetext={current ? full.format(current.at) + ', ' + appName(current) + ', ' + current.title : ''}
      onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={onPointerUp} onPointerCancel={() => { drag.current = undefined; settle() }}>
      {items.map(item => {
        if (item.kind === 'gap') return <span key={'gap ' + frames[item.after]!.id} className="timeline-gap" style={{ '--x': item.x + 'px' } as CSSProperties}>{t('{time} without captures', { time: span(item.ms) })}</span>
        const frame = frames[item.index]!
        return <div key={frame.id} className="timeline-frame" data-current={item.index === index || undefined} style={{ '--x': item.x + 'px', '--app': appLook(frame.app, frame.bundleId).color } as CSSProperties} title={appName(frame)}>
          <div className="timeline-small"><FramePicture frame={frame} thumbnail={thumbnail}/></div>
          <span><AppMark frame={frame}/><time>{time.format(frame.at)}</time></span>
        </div>
      })}
    </div>
    <section className="timeline-said" aria-label={t('What was said')}>
      {said.length ? <ol>{said.map(line => <li key={line.id}><time>{time.format(line.at)}</time>{line.app && <strong>{line.app}</strong>}<p>{line.text}</p></li>)}</ol>
        : <p className="muted">{t('There is no transcript of this moment.')}</p>}
    </section>
    <footer className="muted"><span><kbd>←</kbd> <kbd>→</kbd> {t('one capture')}</span><span><kbd>⇧←</kbd> <kbd>⇧→</kbd> {t('30 seconds')}</span><span><kbd>{formatShortcut(shortcut, isApplePlatform())}</kbd> {t('Close')}</span></footer>
  </dialog>
}
