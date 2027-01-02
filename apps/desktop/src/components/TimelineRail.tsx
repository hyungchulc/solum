import { useId, useMemo, useRef, type MouseEvent, type PointerEvent } from 'react'
import { AudioWaveform } from 'lucide-react'
import { appLook, type SpacePause } from '../../../../packages/core/src/timeline/timeline'
import type { AppArtwork } from '../appArtwork'
import {
  MS_PER_POINT, RAIL_HEIGHT_PX, buildTimelineSegments, railGaps, railIcons, railRecordings, railSegments, railTicks,
  type RailGapMark, type TimelineAxis, type TimelineSegment,
} from '../repriseTimelineMath'
import { AppMark } from './AppMark'

/** A drag shorter than this is still a tap (Reprise DragGesture(minimumDistance: 3)). */
export const RAIL_DRAG_THRESHOLD_PX = 3

export interface TimelineRailProps {
  /** The captures and recordings to draw. */
  axis: TimelineAxis
  /** The moment in the middle of the rail, in epoch milliseconds. */
  current: number
  /** The width of the rail in points. */
  width: number
  /** The locale of the five-minute labels. */
  locale?: string
  /** The capture interval that ends an app run after its last capture, in milliseconds. */
  captureIntervalMs?: number
  /** Called with the moment that a drag or a tap on the rail chose. */
  onScrub?: (at: number) => void
  /** A recording lane was chosen: its id, and the moment clicked on it, or undefined for a keyboard press. */
  onOpenRecording?: (id: string, at: number | undefined) => void
  /** The recording whose panel is open now. */
  openRecordingId?: string
  /** What a screen reader reads for the rail and for its current value; the caller translates both. */
  label?: string
  valueText?: string
  /** What a screen reader reads for a recording lane; the caller translates it. */
  recordingLabel?: (segment: TimelineSegment) => string
  /** The silences that Solum knows the reason of, and what the mark of a silence says to somebody who points at it. */
  pauses?: readonly SpacePause[]
  gapText?: (gap: RailGapMark) => string
  /** The icon of an app and the colors of its bars. Without it the app has its letters and one color. */
  artwork?: (bundleId: string) => AppArtwork | undefined
}

/**
 * The timeline rail of Reprise (Sources/Reprise/MemoryTimeRail.swift): five-minute ticks, a bar
 * for every app run in the app's colors, the icon of the app, a diagonal mark where a long silence
 * is folded, a lane for every recording, and a line in the middle where the cursor is. Dragging or
 * tapping the rail scrubs through recorded time; the wheel and the keys are handled by whoever owns it.
 */
export function TimelineRail({
  axis, current, width, locale, captureIntervalMs = 3_000, onScrub, onOpenRecording,
  openRecordingId, label, valueText, recordingLabel, pauses, gapText, artwork,
}: TimelineRailProps) {
  const gradientBase = useId().replace(/[^a-zA-Z0-9_-]/g, '')
  const segments = useMemo(() => buildTimelineSegments(axis.entries, captureIntervalMs), [axis, captureIntervalMs])
  const ticks = useMemo(() => railTicks(axis, current, width), [axis, current, width])
  const bars = useMemo(() => railSegments(axis, segments, current, width), [axis, segments, current, width])
  const gaps = useMemo(() => railGaps(axis, current, width, pauses), [axis, current, width, pauses])
  const icons = useMemo(() => railIcons(bars, width), [bars, width])
  const lanes = useMemo(() => railRecordings(axis, segments, current, width), [axis, segments, current, width])

  const tickFormat = useMemo(() => new Intl.DateTimeFormat(locale, { hour: 'numeric', minute: '2-digit' }), [locale])
  const colorsOf = ({ appName, bundleID }: TimelineSegment) => {
    const own = artwork?.(bundleID)?.colors
    return own?.length ? own : [`color-mix(in srgb, ${appLook(appName, bundleID).color}, var(--letter-bar))`]
  }

  const drag = useRef<{ x: number; origin: number; far: number } | undefined>(undefined)

  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (event.button !== undefined && event.button !== 0) return
    drag.current = { x: event.clientX, origin: current, far: 0 }
    event.currentTarget.setPointerCapture?.(event.pointerId)
  }
  const onPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    const from = drag.current
    if (!from) return
    const dx = event.clientX - from.x
    from.far = Math.max(from.far, Math.abs(dx))
    if (Math.abs(dx) < RAIL_DRAG_THRESHOLD_PX) return
    // The rail follows the pointer: dragging it to the left goes forward in time.
    onScrub?.(axis.moving(from.origin, -dx * MS_PER_POINT))
  }
  const onPointerUp = (event: PointerEvent<HTMLDivElement>) => {
    const from = drag.current
    drag.current = undefined
    if (!from) return
    if (from.far >= RAIL_DRAG_THRESHOLD_PX) return
    // A tap: the point tapped, measured from the middle like Reprise SpatialTapGesture.
    const rect = event.currentTarget.getBoundingClientRect()
    const x = event.clientX - rect.left
    onScrub?.(axis.moving(from.origin, (x - width / 2) * MS_PER_POINT))
  }
  const onPointerCancel = () => { drag.current = undefined }

  const openRecording = (event: MouseEvent<HTMLButtonElement>, segment: TimelineSegment, left: number) => {
    if (!onOpenRecording) return
    if (event.detail === 0) { onOpenRecording(segment.id, undefined); return }
    const rect = event.currentTarget.getBoundingClientRect()
    const x = left + (event.clientX - rect.left)
    onOpenRecording(segment.id, axis.dateAt(axis.positionOf(current) + (x - width / 2) * MS_PER_POINT))
  }

  const first = axis.entries[0], last = axis.entries[axis.entries.length - 1]
  const markStroke = 'var(--label-secondary)'

  return (
    <div className="timeline-rail" data-timeline-rail="" role="slider" tabIndex={0} aria-label={label} aria-valuetext={valueText} aria-valuenow={current}
      aria-valuemin={first ? Math.min(first.timestamp, current) : current} aria-valuemax={last ? Math.max(last.timestamp, current) : current}
      style={{ height: RAIL_HEIGHT_PX }}
      onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={onPointerUp} onPointerCancel={onPointerCancel}>
      <svg width={width} height={RAIL_HEIGHT_PX} viewBox={`0 0 ${Math.max(1, width)} ${RAIL_HEIGHT_PX}`} aria-hidden="true" focusable="false">
        <defs>
          {bars.map((bar, index) => {
            const colors = colorsOf(bar.segment), opacity = bar.selected ? 1 : 0.75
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
        {gaps.map(mark => <line key={mark.position} data-rail-gap={mark.ms} x1={mark.x - 2} x2={mark.x + 2} y1={33} y2={23}
          stroke={markStroke} strokeOpacity={0.45} strokeWidth={1}/>)}
      </svg>
      {icons.map(({ segment, x }) => <AppMark key={'icon ' + segment.id} app={segment.appName} bundleId={segment.bundleID} artwork={artwork} style={{ left: x - 11 }}/>)}
      {gapText && gaps.map(mark => <span key={'gap ' + mark.position} className="timeline-rail-gap" title={gapText(mark)} style={{ left: mark.x - 6 }}/>)}
      {lanes.map(({ segment, left, right }) => {
        const open = segment.id === openRecordingId, description = recordingLabel?.(segment)
        return <button key={'lane ' + segment.id} type="button" data-rail-recording={segment.id} data-open={open || undefined}
          aria-label={description} title={description} onClick={event => openRecording(event, segment, left)}
          style={{ left, width: right - left }}>
          <AudioWaveform aria-hidden="true"/>
          {right - left > 100 && <span>{segment.appName}</span>}
        </button>
      })}
      <span className="timeline-rail-now" data-rail-center=""/>
    </div>
  )
}
