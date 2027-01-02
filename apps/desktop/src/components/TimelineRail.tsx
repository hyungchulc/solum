import { useEffect, useId, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent, type MouseEvent, type PointerEvent } from 'react'
import { AudioWaveform } from 'lucide-react'
import { appLook } from '../../../../packages/core/src/timeline/timeline'
import {
  MS_PER_POINT, RAIL_HEIGHT_PX, TimelineAxis, buildTimelineSegments, railGaps, railIcons, railRecordings, railSegments, railTicks, timelineEntry,
  type TimelineEntryInit, type TimelineSegment,
} from '../repriseTimelineMath'

/** A drag shorter than this is still a tap (Reprise DragGesture(minimumDistance: 3)). */
export const RAIL_DRAG_THRESHOLD_PX = 3

export interface TimelineRailProps {
  /** The captures and recordings to draw, in any order. */
  entries: readonly TimelineEntryInit[]
  /** The moment in the middle of the rail, in epoch milliseconds. */
  current: number
  /** The width of the rail in points, when the caller knows it. Otherwise the rail measures itself. */
  width?: number
  /** The locale of the five-minute labels. */
  locale?: string
  /** The capture interval that ends an app run after its last capture, in milliseconds. */
  captureIntervalMs?: number
  /** Called with the moment that a drag or a tap on the rail chose. */
  onScrub?: (at: number) => void
  /** Called with the width of the rail whenever it changes (Reprise setTimelineViewport). */
  onWidth?: (width: number) => void
  /** A recording lane was chosen: its id, and the moment clicked on it, or undefined for a keyboard press. */
  onOpenRecording?: (id: string, at: number | undefined) => void
  /** The recording whose panel is open now. */
  openRecordingId?: string
  /** One keyboard step along the rail: -1 is earlier, 1 is later. */
  onStep?: (direction: -1 | 1) => void
  /** What a screen reader reads for the rail and for its current value; the caller translates both. */
  label?: string
  valueText?: string
  /** What a screen reader reads for a recording lane; the caller translates it. */
  recordingLabel?: (segment: TimelineSegment) => string
  /** The role of the rail itself. A second slider inside the Timeline would clash with its strip, so there it is a group. */
  railRole?: 'slider' | 'group'
  /** Colors for an app run, in order. One color when the app has only one (Reprise TimelineArtwork.palette). */
  look?: (segment: Pick<TimelineSegment, 'appName' | 'bundleID' | 'kind'>) => readonly string[]
}

/**
 * The timeline rail of Reprise (Sources/Reprise/MemoryTimeRail.swift): five-minute ticks, a bar
 * for every app run in the app's color, a badge for the app, a diagonal mark where a long silence
 * is folded, a lane for every recording, and a line in the middle where the cursor is. Dragging or
 * tapping the rail scrubs through recorded time; the wheel is handled by whoever owns it.
 */
export function TimelineRail({
  entries, current, width: givenWidth, locale, captureIntervalMs = 3_000, onScrub, onWidth, onOpenRecording,
  openRecordingId, onStep, label, valueText, recordingLabel, look, railRole = 'slider',
}: TimelineRailProps) {
  const gradientBase = useId().replace(/[^a-zA-Z0-9_-]/g, '')
  const host = useRef<HTMLDivElement>(null)
  const [measured, setMeasured] = useState(0)
  const width = givenWidth ?? measured

  useEffect(() => {
    if (givenWidth !== undefined) return
    const element = host.current
    if (!element) return
    const update = () => setMeasured(element.clientWidth)
    update()
    if (typeof ResizeObserver !== 'undefined') {
      const observer = new ResizeObserver(update)
      observer.observe(element)
      return () => observer.disconnect()
    }
    window.addEventListener('resize', update)
    return () => window.removeEventListener('resize', update)
  }, [givenWidth])

  const widthReport = useRef(onWidth)
  widthReport.current = onWidth
  useEffect(() => { if (width > 0) widthReport.current?.(width) }, [width])

  const normalized = useMemo(() => entries.map(timelineEntry), [entries])
  const axis = useMemo(() => new TimelineAxis(normalized), [normalized])
  const segments = useMemo(() => buildTimelineSegments(normalized, captureIntervalMs), [normalized, captureIntervalMs])
  const ticks = useMemo(() => (width > 0 ? railTicks(axis, current, width) : []), [axis, current, width])
  const bars = useMemo(() => (width > 0 ? railSegments(axis, segments, current, width) : []), [axis, segments, current, width])
  const gaps = useMemo(() => (width > 0 ? railGaps(axis, current, width) : []), [axis, current, width])
  const icons = useMemo(() => railIcons(bars, width), [bars, width])
  const lanes = useMemo(() => (width > 0 ? railRecordings(axis, segments, current, width) : []), [axis, segments, current, width])

  const tickFormat = useMemo(() => new Intl.DateTimeFormat(locale, { hour: 'numeric', minute: '2-digit' }), [locale])
  const palette = (segment: TimelineSegment) => {
    const own = look?.(segment)
    return own && own.length ? own : [appLook(segment.appName, segment.bundleID).color]
  }

  const axisRef = useRef(axis), currentRef = useRef(current), widthRef = useRef(width), scrubRef = useRef(onScrub)
  axisRef.current = axis
  currentRef.current = current
  widthRef.current = width
  scrubRef.current = onScrub
  const drag = useRef<{ x: number; origin: number; far: number } | undefined>(undefined)

  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (event.button !== undefined && event.button !== 0) return
    drag.current = { x: event.clientX, origin: currentRef.current, far: 0 }
    event.currentTarget.setPointerCapture?.(event.pointerId)
  }
  const onPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    const from = drag.current
    if (!from) return
    const dx = event.clientX - from.x
    from.far = Math.max(from.far, Math.abs(dx))
    if (Math.abs(dx) < RAIL_DRAG_THRESHOLD_PX) return
    // The rail follows the pointer: dragging it to the left goes forward in time.
    scrubRef.current?.(axisRef.current.moving(from.origin, -dx * MS_PER_POINT))
  }
  const onPointerUp = (event: PointerEvent<HTMLDivElement>) => {
    const from = drag.current
    drag.current = undefined
    if (!from) return
    if (from.far >= RAIL_DRAG_THRESHOLD_PX) return
    // A tap: the point tapped, measured from the middle like Reprise SpatialTapGesture.
    const rect = event.currentTarget.getBoundingClientRect()
    const x = event.clientX - rect.left
    scrubRef.current?.(axisRef.current.moving(from.origin, (x - widthRef.current / 2) * MS_PER_POINT))
  }
  const onPointerCancel = () => { drag.current = undefined }

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'ArrowLeft') { event.preventDefault(); onStep?.(-1) }
    else if (event.key === 'ArrowRight') { event.preventDefault(); onStep?.(1) }
  }

  const openRecording = (event: MouseEvent<HTMLButtonElement>, segment: TimelineSegment, left: number) => {
    if (!onOpenRecording) return
    if (event.detail === 0) { onOpenRecording(segment.id, undefined); return }
    const rect = event.currentTarget.getBoundingClientRect()
    const x = left + (event.clientX - rect.left)
    onOpenRecording(segment.id, axisRef.current.dateAt(axisRef.current.positionOf(currentRef.current) + (x - widthRef.current / 2) * MS_PER_POINT))
  }

  const first = axis.entries[0], last = axis.entries[axis.entries.length - 1]
  const markStroke = 'var(--label-secondary)'

  return (
    <div ref={host} className="timeline-rail" data-timeline-rail="" role={railRole} tabIndex={0}
      aria-label={label}
      {...(railRole === 'slider' ? {
        'aria-valuetext': valueText, 'aria-valuenow': current,
        'aria-valuemin': first ? Math.min(first.timestamp, current) : current, 'aria-valuemax': last ? Math.max(last.timestamp, current) : current,
      } : {})}
      style={{ position: 'relative', width: '100%', height: RAIL_HEIGHT_PX, overflow: 'hidden', touchAction: 'none', userSelect: 'none', cursor: 'grab' }}
      onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={onPointerUp} onPointerCancel={onPointerCancel} onKeyDown={onKeyDown}>
      <svg width={width} height={RAIL_HEIGHT_PX} viewBox={`0 0 ${Math.max(1, width)} ${RAIL_HEIGHT_PX}`} aria-hidden="true" focusable="false"
        style={{ position: 'absolute', inset: 0, display: 'block', pointerEvents: 'none' }}>
        <defs>
          {bars.map((bar, index) => {
            const colors = palette(bar.segment), opacity = bar.selected ? 1 : 0.75
            return <linearGradient key={bar.segment.id + ' ' + index} id={`${gradientBase}-bar-${index}`} x1="0" x2="1" y1="0" y2="0">
              {colors.map((color, stop) => <stop key={stop} offset={colors.length === 1 ? 0 : stop / (colors.length - 1)} stopColor={color} stopOpacity={opacity}/>)}
              {colors.length === 1 && <stop offset="1" stopColor={colors[0]} stopOpacity={opacity}/>}
            </linearGradient>
          })}
        </defs>
        {ticks.map(tick => <g key={tick.position} data-rail-tick={tick.position}>
          <line x1={tick.x} x2={tick.x} y1={70} y2={73} stroke={markStroke} strokeOpacity={0.35} strokeWidth={1}/>
          <text x={tick.x} y={84} textAnchor="middle" dominantBaseline="central" fill="var(--label-primary)" fillOpacity={0.85}
            fontFamily="var(--font-sans)" fontSize="var(--text-xs)" fontWeight={500}>{tickFormat.format(tick.at)}</text>
        </g>)}
        {bars.map((bar, index) => <rect key={bar.segment.id + ' ' + index} data-rail-segment={bar.segment.appName} data-selected={bar.selected || undefined}
          x={bar.x} y={25} width={bar.width} height={6} rx={3} fill={`url(#${gradientBase}-bar-${index})`}/>)}
        {gaps.map(mark => <line key={mark.index} data-rail-gap={mark.index} x1={mark.x - 2} x2={mark.x + 2} y1={33} y2={23}
          stroke={markStroke} strokeOpacity={0.45} strokeWidth={1}/>)}
        <rect data-rail-center x={width / 2 - 1} y={0} width={2} height={RAIL_HEIGHT_PX} fill="var(--label-primary)" fillOpacity={0.95}/>
      </svg>
      {icons.map(({ segment, x }) => {
        const { letters, color } = appLook(segment.appName, segment.bundleID)
        return <span key={'icon ' + segment.id} className="timeline-app" aria-hidden="true" data-rail-icon={segment.appName}
          style={{ position: 'absolute', left: x - 11, top: 17, width: 22, height: 22, minWidth: 22, pointerEvents: 'none', '--app': color } as CSSProperties}>{letters}</span>
      })}
      {lanes.map(({ segment, left, right }) => {
        const open = segment.id === openRecordingId, description = recordingLabel?.(segment)
        return <button key={'lane ' + segment.id} type="button" data-rail-recording={segment.id} data-open={open || undefined}
          aria-label={description} title={description} onClick={event => openRecording(event, segment, left)}
          style={{ position: 'absolute', left, top: 42, width: right - left, height: 22, display: 'flex', alignItems: 'center', justifyContent: 'center',
            gap: 4, padding: 0, borderRadius: 5, overflow: 'hidden', whiteSpace: 'nowrap', cursor: 'pointer', color: 'var(--accent)', font: 'var(--type-caption)',
            border: '1px solid color-mix(in srgb, var(--accent) 70%, transparent)',
            background: open ? 'color-mix(in srgb, var(--accent) 25%, transparent)' : 'var(--accent-soft)' }}>
          <AudioWaveform aria-hidden="true" style={{ width: 12, height: 12, flexShrink: 0 }}/>
          {right - left > 100 && <span>{segment.appName}</span>}
        </button>
      })}
    </div>
  )
}
