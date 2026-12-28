import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import { Bookmark, CalendarDays, ChevronLeft, ChevronRight, Mic, X } from 'lucide-react'
import {
  contextFrames, deriveAppIdentity, formatShortcut, jumpToDay, localDay, matchesShortcut, recordedDays, stepSeconds, transcriptsForFrame,
  type Timeline, type TimelineFrame,
} from '../../../../packages/core/src/timeline/timeline'
import { api } from '../api'
import { useI18n, type MessageKey } from '../i18n'

export const isMac = () => /Mac/.test(navigator.platform)
export const TIMELINE_TOGGLE_EVENT = 'solum:timeline-toggle'

const FRAME_WIDTH = 132
const FRAME_GAP = 8
const GAP_WIDTH = 112

export interface TimelineData extends Timeline { shortcut: string }

/** Widths and offsets of the scrubber, with every recording pause squeezed into one small pill. */
export function scrubberLayout(timeline: Pick<Timeline, 'items'>) {
  const offsets: number[] = []
  const placed: { item: Timeline['items'][number]; left: number; width: number }[] = []
  let x = 0
  for (const item of timeline.items) {
    const width = item.kind === 'gap' ? GAP_WIDTH : FRAME_WIDTH
    placed.push({ item, left: x, width })
    if (item.kind === 'frame') offsets[item.index] = x
    x += width + FRAME_GAP
  }
  return { placed, offsets, total: Math.max(0, x - FRAME_GAP) }
}

export function gapLabel(durationMs: number, t: (key: MessageKey, params?: Record<string, string | number>) => string) {
  const minutes = Math.round(durationMs / 60_000)
  if (minutes < 60) return t('{count} min pause', { count: Math.max(1, minutes) })
  const hours = Math.floor(minutes / 60), rest = minutes % 60
  return rest ? t('{hours} h {minutes} min pause', { hours, minutes: rest }) : t('{hours} h pause', { hours })
}

function AppIcon({ frame, size = 22 }: { frame: TimelineFrame; size?: number }) {
  const identity = deriveAppIdentity(frame.app, frame.bundleId)
  return <span className="timeline-app-icon" style={{ '--app-accent': identity.accentColor, width: size, height: size } as CSSProperties} aria-hidden="true">{identity.monogram}</span>
}

const accentStyle = (app: string, bundleId?: string) => ({ '--app-accent': deriveAppIdentity(app, bundleId).accentColor }) as CSSProperties

/** A stand-in for the captured screen, drawn from what was read on it, since captures keep their text. */
function FramePicture({ frame, large }: { frame: TimelineFrame; large?: boolean }) {
  const lines = frame.text.split('\n').map(line => line.trim()).filter(Boolean)
  return <div className={'timeline-picture' + (large ? ' large' : '')} style={accentStyle(frame.app, frame.bundleId)}>
    <div className="timeline-picture-bar"><AppIcon frame={frame} size={large ? 22 : 14}/><span>{frame.title}</span></div>
    <div className="timeline-picture-body">
      {lines.slice(0, large ? 14 : 5).map((line, index) => <p key={index}>{line}</p>)}
    </div>
  </div>
}

export function TimelineOverlay({ shortcut, open, close }: { shortcut: string; open: boolean; close: () => void }) {
  const { t, locale } = useI18n()
  const mac = isMac()
  const [data, setData] = useState<TimelineData>()
  const [error, setError] = useState('')
  const [index, setIndex] = useState(0)
  const [dayNote, setDayNote] = useState('')
  const root = useRef<HTMLDialogElement>(null)
  const scrubber = useRef<HTMLDivElement>(null)
  const dragging = useRef(false)
  const scrubbing = useRef(false)
  const placedOnce = useRef(false)
  const [viewport, setViewport] = useState({ left: 0, width: 1400 })
  const selectedId = useRef<string | undefined>(undefined)

  // Prefetch while closed, keep the selected frame across toggles, and refresh on each open.
  useEffect(() => {
    const controller = new AbortController()
    api.timeline(controller.signal).then(result => {
      if (controller.signal.aborted) return
      setData(result); setError('')
      setIndex(Math.max(0, selectedId.current ? result.frames.findIndex(frame => frame.id === selectedId.current) : result.frames.length - 1))
    }).catch(failure => { if (!controller.signal.aborted) setError((failure as Error).message) })
    return () => controller.abort()
  }, [open])

  useLayoutEffect(() => {
    const element = root.current
    if (!element || !open) return
    const previous = document.activeElement as HTMLElement | null
    element.showModal()
    element.focus({ preventScroll: true })
    return () => { element.close(); placedOnce.current = false; previous?.focus({ preventScroll: true }) }
  }, [open])

  const frames = data?.frames ?? []
  const current = frames[index]
  selectedId.current = current?.id
  const layout = useMemo(() => data ? scrubberLayout(data) : { placed: [], offsets: [], total: 0 }, [data])

  // Put the current frame in the middle before the browser paints, so opening never shows a scroll from the start.
  useLayoutEffect(() => {
    const element = scrubber.current
    if (!open || !element || !frames.length) return
    if (dragging.current || scrubbing.current) { scrubbing.current = false; return }
    const center = (layout.offsets[index] ?? 0) + FRAME_WIDTH / 2
    const left = center // The track has half a viewport of padding on each side.
    setViewport({ left, width: element.clientWidth || 1400 })
    if (!placedOnce.current) {
      element.scrollLeft = left
      placedOnce.current = true
      return
    }
    const reduce = document.documentElement.dataset.reducedMotion === 'true' || window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
    if (typeof element.scrollTo === 'function') element.scrollTo({ left, behavior: reduce ? 'auto' : 'smooth' })
    else element.scrollLeft = left
  }, [open, index, layout, frames.length])

  const clamp = useCallback((next: number) => Math.min(Math.max(next, 0), Math.max(0, frames.length - 1)), [frames.length])
  const step = (delta: number) => setIndex(value => clamp(value + delta))
  const jump = (seconds: number) => { scrubbing.current = false; setIndex(value => clamp(stepSeconds(frames, value, seconds))) }

  useEffect(() => {
    if (!open) return
    const onKey = (event: KeyboardEvent) => {
      if (matchesShortcut(event, shortcut, mac)) return
      const target = event.target as HTMLElement | null
      const inField = target && (target.tagName === 'INPUT' || target.tagName === 'SELECT' || target.tagName === 'TEXTAREA')
      if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); close(); return }
      if (inField || target?.isContentEditable || event.isComposing || event.metaKey || event.ctrlKey || event.altKey) return
      const moves: Record<string, () => void> = {
        ArrowLeft: () => event.shiftKey ? jump(-30) : step(-1),
        ArrowRight: () => event.shiftKey ? jump(30) : step(1),
        ArrowUp: () => jump(-30),
        ArrowDown: () => jump(30),
        Home: () => setIndex(0),
        End: () => setIndex(clamp(frames.length - 1)),
      }
      const move = moves[event.key]
      scrubbing.current = false
      if (move) { event.preventDefault(); event.stopPropagation(); move() }
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  })

  const pick = useCallback((clientX: number) => {
    const element = scrubber.current
    if (!element || !frames.length) return
    const x = clientX - element.getBoundingClientRect().left + element.scrollLeft - element.clientWidth / 2
    let best = 0, distance = Infinity
    layout.offsets.forEach((left, frameIndex) => {
      const d = Math.abs(left + FRAME_WIDTH / 2 - x)
      if (d < distance) { distance = d; best = frameIndex }
    })
    setIndex(best)
  }, [frames.length, layout])

  useEffect(() => {
    const element = scrubber.current
    if (!open || !element) return
    const wheel = (event: WheelEvent) => {
      event.preventDefault()
      scrubbing.current = true
      element.scrollLeft += (event.deltaX || event.deltaY) * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? element.clientWidth : 1)
      pick(element.getBoundingClientRect().left + element.clientWidth / 2)
    }
    element.addEventListener('wheel', wheel, { passive: false })
    return () => element.removeEventListener('wheel', wheel)
  }, [open, pick])

  const timeFormat = new Intl.DateTimeFormat(locale === 'ko' ? 'ko-KR' : 'en-US', { hour: 'numeric', minute: '2-digit', second: '2-digit' })
  const shortTime = new Intl.DateTimeFormat(locale === 'ko' ? 'ko-KR' : 'en-US', { hour: 'numeric', minute: '2-digit' })
  const dayFormat = new Intl.DateTimeFormat(locale === 'ko' ? 'ko-KR' : 'en-US', { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' })
  const days = useMemo(() => recordedDays(frames), [frames])
  const segments = data ? transcriptsForFrame(data, index) : []
  const context = contextFrames(frames, index)
  const visible = layout.placed.filter(({ left, width }) => left + width >= viewport.left - viewport.width && left <= viewport.left + viewport.width)
  const appName = (app: string) => app || t('Unknown app')

  return <dialog className="timeline-overlay" role="dialog" aria-modal="true" aria-label={t('Timeline')} ref={root} onCancel={event => { event.preventDefault(); close() }} tabIndex={-1} data-testid="timeline-overlay">
    <header className="timeline-top">
      <div className="timeline-title">
        <h2>{t('Timeline')}</h2>
        {current && <span className="timeline-when"><strong>{dayFormat.format(current.at)}</strong><span>{timeFormat.format(current.at)}</span></span>}
      </div>
      <div className="timeline-tools">
        <label className="timeline-date">
          <CalendarDays aria-hidden="true"/>
          <span>{t('Jump to date')}</span>
          <input type="date" aria-label={t('Jump to date')} disabled={!frames.length} value={current ? localDay(current.at) : ''}
            min={days[0]} max={days[days.length - 1]}
            onChange={event => {
              const day = event.target.value
              if (!day) return
              const next = jumpToDay(frames, day)
              if (next < 0) return
              setIndex(next)
              setDayNote(localDay(frames[next]!.at) === day ? '' : t('Nothing was recorded on that day. Showing the nearest moment.'))
            }}/>
        </label>
        <div className="timeline-steps" role="group" aria-label={t('Move by 30 seconds')}>
          <button type="button" className="btn" onClick={() => jump(-30)} disabled={!frames.length} aria-keyshortcuts="Shift+ArrowLeft" title={t('Back 30 seconds') + ' (⇧←)'}><ChevronLeft/>{t('−30 s')}</button>
          <button type="button" className="btn" onClick={() => jump(30)} disabled={!frames.length} aria-keyshortcuts="Shift+ArrowRight" title={t('Forward 30 seconds') + ' (⇧→)'}>{t('+30 s')}<ChevronRight/></button>
        </div>
        <button type="button" className="icon" aria-label={t('Close timeline')} title={t('Close timeline') + ' (Esc)'} onClick={close}><X/></button>
      </div>
    </header>
    <p className="timeline-note" role="status">{dayNote}</p>

    <section className="timeline-stage" aria-label={t('Current frame')}>
      {error ? <p role="alert" className="timeline-empty">{t('Couldn’t load the timeline.')} {error}</p>
        : !data ? <p role="status" className="timeline-empty">{t('Loading timeline…')}</p>
        : !current ? <div className="timeline-empty"><h3>{t('No screen captures yet')}</h3><p>{t('Frames appear here once screen capture has recorded something.')}</p></div>
        : <div className="timeline-context">
          {context.left.map((frame, offset) => { const i = index - context.left.length + offset; return <button type="button" key={frame.id} className="timeline-side" data-frame-id={frame.id} data-side={i < index ? "left" : "right"} style={{ '--depth': index - i } as CSSProperties}
            aria-label={t('Show frame from {time}', { time: timeFormat.format(frame.at) })} onClick={() => setIndex(i)}><FramePicture frame={frame}/></button>})}
          <figure data-frame-id={current.id} className="timeline-current" aria-live="polite">
            <FramePicture frame={current} large/>
            <figcaption>
              <AppIcon frame={current}/>
              <span className="timeline-app-name">{appName(current.app)}</span>
              <span className="muted">{current.title}</span>
              {current.bookmarked && <span className="timeline-bookmark"><Bookmark aria-hidden="true"/>{t('Bookmarked')}</span>}
              <span className="timeline-position">{t('{index} of {total}', { index: index + 1, total: frames.length })}</span>
            </figcaption>
          </figure>
          {context.right.map((frame, offset) => { const i = index + 1 + offset; return <button type="button" key={frame.id} className="timeline-side" data-frame-id={frame.id} data-side={i < index ? "left" : "right"} style={{ '--depth': i - index } as CSSProperties}
            aria-label={t('Show frame from {time}', { time: timeFormat.format(frame.at) })} onClick={() => setIndex(i)}><FramePicture frame={frame}/></button>})}
        </div>}
    </section>

    {data && frames.length > 0 && <div className="timeline-scrubber" ref={scrubber} role="listbox" aria-label={t('Timeline scrubber')} aria-activedescendant={'timeline-frame-' + index} tabIndex={0}
      onScroll={event => setViewport({ left: event.currentTarget.scrollLeft, width: event.currentTarget.clientWidth || 1400 })}
      onPointerDown={event => { dragging.current = true; event.currentTarget.setPointerCapture?.(event.pointerId); pick(event.clientX) }}
      onPointerMove={event => { if (dragging.current) pick(event.clientX) }}
      onPointerUp={() => { dragging.current = false }} onPointerCancel={() => { dragging.current = false }}>
      <div className="timeline-track" style={{ width: layout.total }}>
        {visible.map(({ item, left, width }) => item.kind === 'gap'
          ? <div key={'gap-' + item.after} className="timeline-gap" style={{ left, width }} role="separator" aria-label={gapLabel(item.durationMs, t)} title={shortTime.format(item.from) + ' – ' + shortTime.format(item.to)}>
              <span>{gapLabel(item.durationMs, t)}</span>
            </div>
          : (() => {
            const frame = frames[item.index]!
            const previous = frames[item.index - 1]
            const newApp = !previous || previous.app !== frame.app || frame.at - previous.at > 60_000
            return <button type="button" key={frame.id} id={'timeline-frame-' + item.index} role="option" aria-selected={item.index === index} tabIndex={-1}
              className={'timeline-thumb' + (item.index === index ? ' current' : '')} style={{ ...accentStyle(frame.app, frame.bundleId), left, width }}
              aria-label={appName(frame.app) + ' ' + timeFormat.format(frame.at)} onClick={() => setIndex(item.index)}>
              {newApp && <span className="timeline-thumb-app"><AppIcon frame={frame} size={18}/><span>{appName(frame.app)}</span></span>}
              <span className="timeline-thumb-lines" aria-hidden="true"><i/><i/><i/></span>
              <time>{shortTime.format(frame.at)}</time>
            </button>
          })())}
      </div>
    </div>}

    <section className="timeline-transcript" aria-label={t('Transcript')}>
      <h3><Mic aria-hidden="true"/>{t('Transcript')}</h3>
      {segments.length
        ? <ol>{segments.map(segment => <li key={segment.id}>
            <time>{shortTime.format(segment.at)}</time>
            {(segment.speaker || segment.app) && <span className="timeline-speaker" style={accentStyle(segment.app)}>{segment.speaker || segment.app}</span>}
            <p>{segment.text}</p>
          </li>)}</ol>
        : <p className="timeline-transcript-empty">{t('No transcript for this moment.')}</p>}
    </section>
    <footer className="timeline-hints">
      <span><kbd>←</kbd><kbd>→</kbd> {t('Previous or next frame')}</span>
      <span><kbd>⇧←</kbd><kbd>⇧→</kbd> {t('Move by 30 seconds')}</span>
      <span><kbd>{formatShortcut(shortcut, mac)}</kbd> {t('Close timeline')}</span>
    </footer>
  </dialog>
}
