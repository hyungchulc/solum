import { Fragment, useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from 'react'
import { AppWindow, AudioLines, ChevronRight, History, Volume2, X } from 'lucide-react'
import { intlLocale, useI18n } from '../i18n'
import { isImeEvent } from '../commandPalette'
import { onWindowFocus } from '../windowFocus'
import './repriseSearchResults.css'

/** The shortest viewport a results list keeps, `max(44, contentHeight)` in MemorySearchResultsView.swift:10. */
export const MINIMUM_RESULTS_HEIGHT = 44
/** The 16px padding of the results stack on each side in MemorySearchResultsView.swift:25. */
export const RESULTS_PADDING = 16
/** A height difference of this much or less is not reported again, as `abs(contentHeight - height) > 1`. */
export const RESULTS_HEIGHT_TOLERANCE = 1

/**
 * The duration label of a recording, ported from `MemoryAudioPanel.timestamp` in Reprise
 * (`Sources/Reprise/MemoryAudioPanel.swift:220-225`): invalid or negative values say `0:00`, the value
 * stops at 99:59:59, an hour or longer is `h:mm:ss`, and below that `m:ss`.
 */
export function formatAudioTimestamp(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return '0:00'
  const value = Math.trunc(Math.min(seconds, 359_999))
  if (value >= 3600) {
    const hours = Math.floor(value / 3600)
    const minutes = Math.floor(value / 60) % 60
    return `${hours}:${String(minutes).padStart(2, '0')}:${String(value % 60).padStart(2, '0')}`
  }
  return `${Math.floor(value / 60)}:${String(value % 60).padStart(2, '0')}`
}

export interface RepriseSearchFieldProps {
  value: string
  onChange: (value: string) => void
  /** Whether the field should hold focus; focusing puts the caret at the end. */
  focused?: boolean
  onFocusChange?: (focused: boolean) => void
  /** The placeholder and the accessible label of the field, already translated by the caller. */
  placeholder: string
  /** Called on Return unless an input method is still composing text. */
  onSubmit: () => void
  className?: string
}

/**
 * The search field of Reprise's search overlay, from `Sources/Reprise/MemorySearchField.swift:5-95`.
 *
 * It handles Return itself, so a borderless panel cannot turn submit into select-all: the text is
 * committed, the caret goes to the end, the field leaves focus and `onSubmit` runs. While an input
 * method is composing text (marked text on macOS, `compositionstart` here), Return does nothing and
 * the composition goes on. When `focused` turns on, the field takes focus and the caret moves to the
 * end, also when the window becomes key again; turning it off leaves the field.
 */
export function RepriseSearchField({ value, onChange, focused = false, onFocusChange, placeholder, onSubmit, className }: RepriseSearchFieldProps) {
  const field = useRef<HTMLInputElement>(null)
  const composing = useRef(false)

  useEffect(() => {
    const node = field.current
    if (!node || typeof node.focus !== 'function') return
    const apply = () => {
      if (!focused) {
        if (document.activeElement === node && typeof node.blur === 'function') node.blur()
        return
      }
      if (document.activeElement !== node) node.focus()
      const end = node.value.length
      if (typeof node.setSelectionRange === 'function') node.setSelectionRange(end, end)
    }
    apply()
    if (!focused || typeof window === 'undefined') return
    return onWindowFocus(apply)
  }, [focused])

  const onKeyDown = (event: ReactKeyboardEvent<HTMLInputElement>) => {
    if (event.key !== 'Enter' || composing.current || isImeEvent(event)) return
    event.preventDefault()
    const node = event.currentTarget
    onChange(node.value)
    const end = node.value.length
    if (typeof node.setSelectionRange === 'function') node.setSelectionRange(end, end)
    onFocusChange?.(false)
    onSubmit()
  }

  return (
    <input
      ref={field}
      type="text"
      className={className ? 'reprise-search-field ' + className : 'reprise-search-field'}
      value={value}
      placeholder={placeholder}
      aria-label={placeholder}
      spellCheck={false}
      autoComplete="off"
      onChange={event => onChange(event.target.value)}
      onCompositionStart={() => { composing.current = true }}
      onCompositionEnd={() => { composing.current = false }}
      onFocus={() => { if (!focused) onFocusChange?.(true) }}
      onBlur={() => { if (focused) onFocusChange?.(false) }}
      onKeyDown={onKeyDown}
    />
  )
}

export interface RepriseSearchResultsProps {
  /** The id of the latest answer; when it changes, that answer is scrolled into view at the top. */
  latestID: string
  /** Whether older turns are in the history section; leaves room below a short follow-up. */
  hasHistory?: boolean
  /** The tallest the viewport grows, in pixels. */
  maxHeight: number
  /** The measured height of the padded content, when the caller owns it. Omitted, the component measures its own stack. */
  contentHeight?: number
  /** Called when the padded content height changes by more than a pixel. */
  onContentHeightChange?: (height: number) => void
  /** The earlier turns of the conversation. */
  history?: ReactNode
  /** The current question and answer, with its results. */
  latest: ReactNode
  className?: string
}

/**
 * The scrollable results of Reprise's memory search, from `Sources/Reprise/MemorySearchResultsView.swift:3-42`.
 *
 * The viewport is `min(maxHeight, max(44, contentHeight))`: a short follow-up stays compact, and a long
 * one fills up to the given height and scrolls. History comes first, then the latest answer, which keeps
 * at least the viewport minus its 32px of padding so a short follow-up can still rise to the top. When
 * the latest answer changes, the list scrolls so its top is at the top of the viewport; reading earlier
 * turns is not interrupted when the content only grows. Bounce is left on only while the content is
 * taller than the viewport, as `scrollBounceBehavior(.basedOnSize)`.
 */
export function RepriseSearchResults({
  latestID, hasHistory = false, maxHeight, contentHeight, onContentHeightChange, history, latest, className,
}: RepriseSearchResultsProps) {
  const [measured, setMeasured] = useState(0)
  const height = contentHeight ?? measured
  const viewportHeight = Math.min(maxHeight, Math.max(MINIMUM_RESULTS_HEIGHT, height))
  const controlled = contentHeight !== undefined
  const scroll = useRef<HTMLDivElement>(null)
  const stack = useRef<HTMLDivElement>(null)
  const latestSection = useRef<HTMLDivElement>(null)
  const heightRef = useRef(height)
  heightRef.current = height
  const notify = useRef(onContentHeightChange)
  notify.current = onContentHeightChange

  useEffect(() => {
    const node = stack.current
    if (!node) return
    const measure = (value: number) => {
      if (!Number.isFinite(value) || Math.abs(heightRef.current - value) <= RESULTS_HEIGHT_TOLERANCE) return
      if (!controlled) setMeasured(value)
      notify.current?.(value)
    }
    const rect = node.getBoundingClientRect()
    measure(rect.height || node.scrollHeight)
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(entries => {
      for (const entry of entries) {
        const border = entry.borderBoxSize?.[0]?.blockSize
        const box = border ?? entry.contentRect.height + 2 * RESULTS_PADDING
        measure(box)
      }
    })
    observer.observe(node)
    return () => observer.disconnect()
  }, [controlled])

  useEffect(() => {
    const view = scroll.current
    const target = latestSection.current
    if (!view || !target) return
    view.scrollTop = Math.max(0, target.offsetTop)
  }, [latestID])

  const overflowing = height > viewportHeight + RESULTS_HEIGHT_TOLERANCE
  return (
    <div
      ref={scroll}
      className={className ? 'reprise-search-results ' + className : 'reprise-search-results'}
      style={{ height: viewportHeight }}
      data-latest={latestID}
      data-scroll-bounce={overflowing ? 'always' : 'based-on-size'}
    >
      <div ref={stack} className="reprise-search-stack">
        <div id="search-history" className="reprise-search-history">{history}</div>
        <div
          ref={latestSection}
          id={latestID}
          className="reprise-search-latest"
          style={{ minHeight: hasHistory ? Math.max(0, viewportHeight - 2 * RESULTS_PADDING) : 0 }}
        >
          {latest}
        </div>
      </div>
    </div>
  )
}

export interface RepriseRecentSearchChipsProps {
  /** The recent queries, newest first, as `SearchHistory.queries` gives them. */
  queries: readonly string[]
  /** Called with the query whose chip was pressed. */
  onOpen: (query: string) => void
  /** When given, each chip gets a forget button that calls this with its query. */
  onForget?: (query: string) => void
  className?: string
}

/**
 * The recent-search capsule of Reprise's search overlay (`MemoryExplorerView.swift:461-471`): a clock
 * icon and one plain chip per saved query, newest first, each cut off at 160px with the full query in
 * its tooltip. It draws nothing when there is no recent search, as Reprise hides the capsule then.
 */
export function RepriseRecentSearchChips({ queries, onOpen, onForget, className }: RepriseRecentSearchChipsProps) {
  const { t } = useI18n()
  if (queries.length === 0) return null
  return (
    <div
      className={className ? 'reprise-recent-searches ' + className : 'reprise-recent-searches'}
      role="group"
      aria-label={t('Recent searches')}
      data-recent-searches=""
    >
      <History aria-hidden="true" />
      {queries.map(query => (
        <span key={query} className="reprise-recent-search">
          <button type="button" className="reprise-recent-search-open" title={query} onClick={() => onOpen(query)}>{query}</button>
          {onForget && (
            <button
              type="button"
              className="reprise-recent-search-forget"
              aria-label={t('Forget {query}', { query })}
              title={t('Forget {query}', { query })}
              onClick={() => onForget(query)}
            >
              <X aria-hidden="true" />
            </button>
          )}
        </span>
      ))}
    </div>
  )
}

export interface RepriseSearchFiltersProps {
  /** The apps that have memories, for the app filter. */
  apps: readonly string[]
  /** The chosen app, or null for all apps. */
  appFilter: string | null
  onAppFilterChange: (app: string | null) => void
  /** Whether only recordings (kind meeting) are shown, Reprise's Audio toggle. */
  audioOnly: boolean
  onAudioOnlyChange: (audioOnly: boolean) => void
  className?: string
}

/**
 * The app filter and recordings toggle above the search field (`MemoryExplorerView.swift:382-386`).
 * The app list offers all apps first, then every app with memories; a chosen app that is not in the
 * list stays shown. The toggle is a pressed button, as Reprise's `toggleStyle(.button)`.
 */
export function RepriseSearchFilters({
  apps, appFilter, onAppFilterChange, audioOnly, onAudioOnlyChange, className,
}: RepriseSearchFiltersProps) {
  const { t } = useI18n()
  const choices = useMemo(
    () => (appFilter !== null && !apps.includes(appFilter) ? [appFilter, ...apps] : apps),
    [apps, appFilter],
  )
  return (
    <div className={className ? 'reprise-search-filters ' + className : 'reprise-search-filters'} role="group" aria-label={t('Search')} data-search-filters="">
      <label className="reprise-search-app-filter">
        <AppWindow aria-hidden="true" />
        <select
          aria-label={t('Apps')}
          value={appFilter ?? ''}
          onChange={event => onAppFilterChange(event.target.value === '' ? null : event.target.value)}
        >
          <option value="">{t('All apps')}</option>
          {choices.map(app => <option key={app} value={app}>{app}</option>)}
        </select>
      </label>
      <button
        type="button"
        className="reprise-search-audio-toggle"
        aria-pressed={audioOnly}
        onClick={() => onAudioOnlyChange(!audioOnly)}
      >
        <AudioLines aria-hidden="true" />
        {t('Meetings')}
      </button>
    </div>
  )
}

/** One memory that a search found, the fields of a `Moment` that the result card draws. */
export interface RepriseSearchMatch {
  id: string
  appName: string
  windowTitle?: string
  /** Milliseconds since 1970, or an ISO date string. */
  timestamp: number | string
  /** `meeting` marks a recording, shown as a row above the picture grid. */
  kind?: string
  audioDuration?: number
  /** A picture to draw at the 1.6 ratio; a data URL or same-origin path. Without one the card keeps its blank frame. */
  thumbnailUrl?: string
}

export interface RepriseSearchResultGridProps {
  matches: readonly RepriseSearchMatch[]
  /** Citation label by moment id, drawn under the card in the accent color, two lines at most. */
  citations?: Readonly<Record<string, string>>
  selectedId?: string | null
  /** The recording open in the panel; its row is highlighted and shows the speaker instead of the chevron. */
  openRecordingId?: string | null
  /** The query, for the empty message `Nothing matches “{query}”.` when there is no match. */
  query?: string
  /** Shown instead when there is no match and no query. */
  empty?: ReactNode
  onOpen?: (match: RepriseSearchMatch) => void
  className?: string
}

/**
 * The matches under a search answer, from `MemoryExplorerView.swift:329-367`: the count, recordings
 * first as rows with a waveform, title, date, duration and open state separated by dividers, then the
 * other screens in a grid of cards at least 180px wide (12px apart, 14px between rows). A card shows
 * the picture at a 1.6 ratio with a 1px outline (2px accent when selected), the title, the app and
 * date, and the citation label in the accent color when one is given.
 */
export function RepriseSearchResultGrid({
  matches, citations = {}, selectedId, openRecordingId, query, empty, onOpen, className,
}: RepriseSearchResultGridProps) {
  const { t, locale } = useI18n()
  const dateFormat = useMemo(
    () => new Intl.DateTimeFormat(intlLocale(locale), { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }),
    [locale],
  )
  const when = (value: number | string) => {
    const time = typeof value === 'number' ? value : Date.parse(value)
    return Number.isFinite(time) ? dateFormat.format(time) : ''
  }
  const recordings = matches.filter(match => match.kind === 'meeting')
  const pictures = matches.filter(match => match.kind !== 'meeting')
  return (
    <div className={className ? 'reprise-search-matches ' + className : 'reprise-search-matches'} data-search-results="">
      {matches.length > 0 ? (
        <>
          <p className="reprise-search-count">{t('Results ({count})', { count: matches.length })}</p>
          {recordings.map(match => {
            const open = openRecordingId === match.id
            return (
              <Fragment key={match.id}>
                <button
                  type="button"
                  className="reprise-search-recording"
                  data-open={open ? 'true' : 'false'}
                  aria-current={open ? 'true' : undefined}
                  title={t('Open')}
                  onClick={() => onOpen?.(match)}
                >
                  <AudioLines className="reprise-search-recording-icon" aria-hidden="true" />
                  <span className="reprise-search-recording-text">
                    <span className="reprise-search-match-title">{match.windowTitle || t('Recording')}</span>
                    <span className="reprise-search-match-meta">{when(match.timestamp)}</span>
                  </span>
                  <span className="reprise-search-recording-tail">
                    {match.audioDuration !== undefined && <span className="reprise-search-duration">{formatAudioTimestamp(match.audioDuration)}</span>}
                    {open ? <Volume2 aria-hidden="true" /> : <ChevronRight aria-hidden="true" />}
                  </span>
                </button>
                <hr className="reprise-search-divider" />
              </Fragment>
            )
          })}
          <div className="reprise-search-grid">
            {pictures.map(match => {
              const selected = selectedId === match.id
              const label = citations[match.id]
              return (
                <button
                  key={match.id}
                  type="button"
                  className="reprise-search-card"
                  data-selected={selected ? 'true' : 'false'}
                  aria-current={selected ? 'true' : undefined}
                  title={t('Open')}
                  onClick={() => onOpen?.(match)}
                >
                  <span className="reprise-search-thumb">
                    {match.thumbnailUrl ? <img src={match.thumbnailUrl} alt="" loading="lazy" decoding="async" /> : null}
                  </span>
                  <span className="reprise-search-match-title">{match.windowTitle || match.appName}</span>
                  <span className="reprise-search-match-meta reprise-search-card-meta">
                    <span className="reprise-search-app">{match.appName}</span>
                    <span>{when(match.timestamp)}</span>
                  </span>
                  {label ? <span className="reprise-search-citation">{label}</span> : null}
                </button>
              )
            })}
          </div>
        </>
      ) : query ? (
        <p className="muted">{t('Nothing matches “{query}”.', { query })}</p>
      ) : empty !== undefined ? (
        <>{empty}</>
      ) : null}
    </div>
  )
}
