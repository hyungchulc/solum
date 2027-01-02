/**
 * Reprise's continuous timeline, brought over to the Timeline of Solum. Ported from
 * Sources/RepriseCore/MemoryTimeline.swift, Sources/RepriseCore/TimelineSegment.swift and the
 * layout of Sources/Reprise/MemoryTimeRail.swift.
 *
 * Times here are epoch milliseconds like the rest of Solum's Timeline. Reprise measures the rail
 * in seconds: one point of the rail shows SECONDS_PER_POINT seconds of recorded time, and a
 * silence longer than GAP_THRESHOLD_MS is drawn as GAP_WIDTH_MS, so hours without a capture never
 * take room. `positions` are those display milliseconds: recorded time with every long silence
 * folded to one width. Nothing here touches the DOM, so the app and its tests share one copy.
 */

import { displayDuration, GAP_THRESHOLD_MS, GAP_WIDTH_MS, type RailCapture, type SpacePause } from '../../../packages/core/src/timeline/timeline'
export { displayDuration, GAP_THRESHOLD_MS, GAP_WIDTH_MS }

/** One point of the rail is this many seconds of recorded time (Reprise MemoryTimeline.secondsPerPoint). */
export const SECONDS_PER_POINT = 4
export const MS_PER_POINT = SECONDS_PER_POINT * 1000
/** The rail marks every five minutes (Reprise MemoryTimeRail: 300 s ticks). */
export const TICK_MS = 300_000
/** The height of the rail, in points (Reprise MemoryTimeRail .frame(height: 96)). */
export const RAIL_HEIGHT_PX = 96
/** A recording lane reaches at least this far either side of its start, so a click is possible. */
export const RAIL_RECORDING_REACH_PX = 14
/** Two app icons on the rail are at least this far apart (Reprise: iconX - lastIconX >= 28). */
export const RAIL_ICON_SPACING_PX = 28
/** An app bar is at least this wide, and its width is one point less than its span. */
export const RAIL_MIN_BAR_PX = 3
export const RAIL_BAR_GAP_PX = 1

/** A screen capture or a recording, as the timeline axis and the rail know it (Reprise TimelineEntry). */
export interface TimelineEntry {
  id: string
  /** Epoch milliseconds. */
  timestamp: number
  appName: string
  bundleID: string
  /** "screen" for a capture, "meeting" for a recording, like Reprise. */
  kind: string
  /** How long a recording ran, in milliseconds. Absent unless it is a finite positive length. */
  audioDurationMs?: number
}

export interface TimelineEntryInit {
  id: string
  timestamp: number
  appName?: string
  bundleID?: string
  kind?: string
  /** Only a recording has one: how long it ran, in milliseconds. */
  audioDurationMs?: number
}

/** Makes an entry, keeping a recording's duration only when it is a real positive length (Reprise TimelineEntry.init). */
export function timelineEntry(init: TimelineEntryInit): TimelineEntry {
  const duration = init.audioDurationMs
  return {
    id: init.id,
    timestamp: init.timestamp,
    appName: init.appName ?? '',
    bundleID: init.bundleID ?? '',
    kind: init.kind ?? 'screen',
    ...(typeof duration === 'number' && Number.isFinite(duration) && duration > 0 && { audioDurationMs: duration }),
  }
}

/** A capture of the Timeline as an entry of the continuous axis. */
export function entryOfCapture(capture: RailCapture): TimelineEntry {
  return timelineEntry({ id: capture.id, timestamp: capture.at, appName: capture.app, bundleID: capture.bundleId ?? '' })
}

/**
 * How far a wheel or trackpad gesture moves along the rail, in display milliseconds (Reprise
 * MemoryTimeline.scrollOffset). Native deltas already reflect the user's scrolling preference.
 * Down goes back; horizontal input moves the strip, with older memories on its left. A mouse
 * wheel, that is not precise, moves ten times as far.
 */
export function scrollOffset(x: number, y: number, precise: boolean): number {
  const delta = Math.abs(x) > Math.abs(y) ? -x : y
  return delta * MS_PER_POINT * (precise ? 1 : 10)
}

/** Keeps a moment between the oldest and the newest that the library holds (Reprise MemoryTimeline.clamp). */
export function clampTimelineDate(date: number, oldest?: number, newest?: number): number {
  let result = date
  if (oldest !== undefined) result = Math.max(oldest, result)
  if (newest !== undefined) result = Math.min(newest, result)
  return result
}

/**
 * The display axis of a set of entries: every entry's position on the rail, where captured time
 * is continuous and every silence longer than GAP_THRESHOLD_MS is folded to GAP_WIDTH_MS
 * (Reprise MemoryTimelineAxis).
 *
 * Positions and times map to each other in both directions in O(log N).
 */
export class TimelineAxis {
  /** Sorted by time, then by id, as Reprise stores them. */
  readonly entries: readonly TimelineEntry[]
  /** Display milliseconds of every entry, in the same order as `entries`. */
  readonly positions: readonly number[]
  /** Indices of entries that come after a folded silence. */
  readonly gapIndices: readonly number[]
  /** The last position: how much rail the whole axis takes. */
  readonly extent: number

  constructor(entries: readonly TimelineEntry[]) {
    const sorted = [...entries].sort((a, b) => (a.timestamp === b.timestamp ? compareId(a.id, b.id) : a.timestamp - b.timestamp))
    const positions: number[] = []
    const gaps: number[] = []
    for (let index = 0; index < sorted.length; index++) {
      const elapsed = index === 0 ? 0 : sorted[index]!.timestamp - sorted[index - 1]!.timestamp
      positions.push((positions[index - 1] ?? 0) + displayDuration(elapsed))
      if (elapsed > GAP_THRESHOLD_MS) gaps.push(index)
    }
    this.entries = sorted
    this.positions = positions
    this.gapIndices = gaps
    this.extent = positions[positions.length - 1] ?? 0
  }

  /**
   * Where a moment lies on the rail. Before the first entry and after the last one the rail goes
   * on at the same four seconds a point, so a scrub can pass the ends. Between two entries the
   * moment is placed in proportion to the recorded time, also across a folded silence.
   */
  positionOf(date: number): number {
    const entries = this.entries
    const first = entries[0], last = entries[entries.length - 1]
    if (!first || !last) return 0
    if (date <= first.timestamp) return date - first.timestamp
    if (date >= last.timestamp) return this.extent + date - last.timestamp
    const next = this.indexAfter(date)
    const previous = next - 1
    const duration = entries[next]!.timestamp - entries[previous]!.timestamp
    const fraction = (date - entries[previous]!.timestamp) / duration
    return this.positions[previous]! + fraction * (this.positions[next]! - this.positions[previous]!)
  }

  /**
   * The moment at a position on the rail. Inside a folded silence there is no recorded moment to
   * give: the nearer end is returned, or the end the move was heading to when `direction` is not
   * zero (Reprise MemoryTimelineAxis.date(at:direction:)).
   */
  dateAt(position: number, direction = 0): number | undefined {
    const entries = this.entries
    const first = entries[0], last = entries[entries.length - 1]
    if (!first || !last) return undefined
    if (position <= 0) return first.timestamp + position
    if (position >= this.extent) return last.timestamp + (position - this.extent)
    const next = this.upperBound((index) => this.positions[index]! < position)
    if (this.positions[next] === position) return entries[next]!.timestamp
    const previous = next - 1
    const duration = entries[next]!.timestamp - entries[previous]!.timestamp
    const fraction = (position - this.positions[previous]!) / (this.positions[next]! - this.positions[previous]!)
    if (duration > GAP_THRESHOLD_MS) {
      return direction < 0 || (direction === 0 && fraction < 0.5) ? entries[previous]!.timestamp : entries[next]!.timestamp
    }
    return entries[previous]!.timestamp + duration * fraction
  }

  /** Moves a moment by so many display milliseconds along the rail (Reprise moving(from:by:)). */
  moving(from: number, by: number): number {
    if (by === 0) return from
    return this.dateAt(this.positionOf(from) + by, by) ?? from + by
  }

  /** The index of the first entry that is later than a moment. How many there are, when none is. */
  indexAfter(date: number): number {
    return this.upperBound((index) => this.entries[index]!.timestamp <= date)
  }

  /** First index whose predicate turned false, as Reprise's upperBound. */
  private upperBound(isBefore: (index: number) => boolean): number {
    let low = 0, high = this.entries.length
    while (low < high) {
      const middle = (low + high) >> 1
      if (isBefore(middle)) low = middle + 1
      else high = middle
    }
    return low
  }
}

const compareId = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0)

/** One run of the same app on the rail, or one recording (Reprise TimelineSegment). */
export interface TimelineSegment {
  id: string
  start: number
  end: number
  appName: string
  bundleID: string
  kind: string
}

/**
 * App runs for the rail (Reprise TimelineSegment.make). Screen captures of the same app, window
 * kind and name that follow each other without a folded silence become one run. A run ends at the
 * next capture, or a capture interval past its last one when a silence follows. Recordings keep
 * their own time and identity and never merge into an app run.
 */
export function buildTimelineSegments(entries: readonly TimelineEntry[], captureIntervalMs: number): TimelineSegment[] {
  const ordered = entries.filter((entry) => entry.kind !== 'meeting').slice().sort((a, b) => a.timestamp - b.timestamp)
  const tail = Math.max(3_000, Math.min(60_000, Number.isFinite(captureIntervalMs) ? captureIntervalMs : 3_000))
  const segments: TimelineSegment[] = []
  const validDuration = (entry: TimelineEntry) => (typeof entry.audioDurationMs === 'number' && Number.isFinite(entry.audioDurationMs) && entry.audioDurationMs > 0 ? entry.audioDurationMs : undefined)
  for (let index = 0; index < ordered.length; index++) {
    const moment = ordered[index]!
    const next = index + 1 < ordered.length ? ordered[index + 1]!.timestamp : moment.timestamp + tail
    const end = next - moment.timestamp > GAP_THRESHOLD_MS ? moment.timestamp + tail : next
    const last = segments[segments.length - 1]
    if (last && last.bundleID === moment.bundleID && last.appName === moment.appName && last.kind === moment.kind && last.end >= moment.timestamp) {
      last.end = Math.max(last.end, end)
    } else {
      segments.push({ id: moment.id, start: moment.timestamp, end, appName: moment.appName, bundleID: moment.bundleID, kind: moment.kind })
    }
  }
  // Recordings overlap screen activity and retain their duration, never merge into an app run.
  for (const entry of entries) {
    if (entry.kind !== 'meeting') continue
    segments.push({ id: entry.id, start: entry.timestamp, end: entry.timestamp + (validDuration(entry) ?? tail), appName: entry.appName, bundleID: entry.bundleID, kind: entry.kind })
  }
  return segments.sort((a, b) => (a.start === b.start ? compareId(a.id, b.id) : a.start - b.start))
}

/** How far either side of the middle the rail shows, in display milliseconds, for a rail of this width. */
export function halfSpanForWidth(widthPx: number): number {
  return Math.max(320, widthPx) * MS_PER_POINT / 2
}

/** How far past the edge of the rail a capture may be before a wider overview is read (Reprise: + 320 s). */
export const OVERVIEW_MARGIN_MS = 320_000
/** How much more than the rail shows the overview covers on both sides (Reprise: span + 1 600 s). */
export const OVERVIEW_EXTRA_MS = 1_600_000

/** Whether the rail comes near to an end of what it knows while there is more there (Reprise needsTimelineOverview). */
export function needsTimelineOverview(axis: TimelineAxis, at: number, halfSpan: number, { older, newer }: { older: boolean; newer: boolean }): boolean {
  const position = axis.positionOf(at), margin = halfSpan + OVERVIEW_MARGIN_MS
  return older && position < margin || newer && axis.extent - position < margin
}

export interface RailTick {
  /** Display milliseconds from the first entry. */
  position: number
  /** The moment the tick names. */
  at: number
  /** Where on the rail, in points from its left edge. */
  x: number
}

/**
 * The five-minute ticks that a rail of `width` shows with `current` in its middle (Reprise
 * MemoryTimeRail). Only positions the axis really has are given, so a folded silence is never
 * named as a time that was not recorded.
 */
export function railTicks(axis: TimelineAxis, current: number, width: number): RailTick[] {
  const center = width / 2
  const currentPosition = axis.positionOf(current)
  const firstTick = Math.floor((currentPosition - center * MS_PER_POINT) / TICK_MS) * TICK_MS
  const count = Math.floor(width * MS_PER_POINT / TICK_MS + 2)
  const ticks: RailTick[] = []
  for (let index = 0; index < count; index++) {
    const position = firstTick + index * TICK_MS
    if (position < 0 || position > axis.extent) continue
    const at = axis.dateAt(position)
    if (at === undefined) continue
    ticks.push({ position, at, x: center + (position - currentPosition) / MS_PER_POINT })
  }
  return ticks
}

export interface RailSegmentLayout {
  segment: TimelineSegment
  start: number
  end: number
  /** Left edge in points from the left edge of the rail. */
  x: number
  /** Width in points; never narrower than RAIL_MIN_BAR_PX. */
  width: number
  /** Whether the cursor is inside the run. */
  selected: boolean
}

/** Where the app runs draw on a rail of `width` with `current` in its middle (Reprise MemoryTimeRail). */
export function railSegments(axis: TimelineAxis, segments: readonly TimelineSegment[], current: number, width: number): RailSegmentLayout[] {
  const center = width / 2
  const currentPosition = axis.positionOf(current)
  const layouts: RailSegmentLayout[] = []
  for (const segment of segments) {
    if (segment.kind === 'meeting') continue
    const start = axis.positionOf(segment.start)
    const end = Math.min(axis.extent, axis.positionOf(segment.end))
    const x = center + (start - currentPosition) / MS_PER_POINT
    const barWidth = Math.max(RAIL_MIN_BAR_PX, (end - start) / MS_PER_POINT - RAIL_BAR_GAP_PX)
    if (!(x + barWidth >= 0 && x < width)) continue
    layouts.push({ segment, start, end, x, width: barWidth, selected: current >= segment.start && current <= segment.end })
  }
  return layouts
}

export interface RailGapMark {
  /** Display milliseconds from the first entry. */
  position: number
  x: number
  /** How long nothing was captured. */
  ms: number
  /** Why, when Solum knows it. */
  pause?: SpacePause
}

/**
 * The diagonal mark in the middle of every silence that a rail of `width` shows: of every folded one, and of every pause that
 * Solum knows the reason of, however short it was.
 */
export function railGaps(axis: TimelineAxis, current: number, width: number, pauses: readonly SpacePause[] = []): RailGapMark[] {
  const { entries, positions } = axis
  const silences = new Map(axis.gapIndices.map((index): [number, Omit<RailGapMark, 'x'>] =>
    [index, { position: (positions[index - 1]! + positions[index]!) / 2, ms: entries[index]!.timestamp - entries[index - 1]!.timestamp }]))
  const marks = [...silences.values()]
  for (const pause of pauses) {
    const index = axis.indexAfter(pause.from), next = entries[index], folded = silences.get(index)
    // Before the oldest capture and after the newest one there is no silence to mark.
    if (!index || !next) continue
    const until = Math.min(pause.until ?? next.timestamp, next.timestamp)
    if (folded) folded.pause ??= pause
    else marks.push({ position: axis.positionOf((pause.from + until) / 2), ms: until - pause.from, pause })
  }
  const center = width / 2, currentPosition = axis.positionOf(current)
  return marks.map((mark) => ({ ...mark, x: center + (mark.position - currentPosition) / MS_PER_POINT })).filter(({ x }) => x >= 0 && x <= width)
}

export interface RailIcon {
  segment: TimelineSegment
  /** Middle of the icon on the rail, in points from its left edge. */
  x: number
}

/**
 * Where app icons go: in the middle of their bar, kept inside the rail, and never closer than
 * RAIL_ICON_SPACING_PX to the icon before (Reprise: `iconX - lastIconX >= 28`).
 */
export function railIcons(layouts: readonly RailSegmentLayout[], width: number): RailIcon[] {
  const icons: RailIcon[] = []
  let lastIconX = -40
  for (const layout of layouts) {
    const iconX = Math.min(width - 12, Math.max(12, layout.x + layout.width / 2))
    if (iconX - lastIconX >= RAIL_ICON_SPACING_PX) {
      icons.push({ segment: layout.segment, x: iconX })
      lastIconX = iconX
    }
  }
  return icons
}

export interface RailRecordingLayout {
  segment: TimelineSegment
  left: number
  right: number
}

/**
 * The lane of every recording on a rail of `width`: it spans the recording's whole time, reaches
 * at least RAIL_RECORDING_REACH_PX either side of its start, and stays inside the rail.
 */
export function railRecordings(axis: TimelineAxis, segments: readonly TimelineSegment[], current: number, width: number): RailRecordingLayout[] {
  const center = width / 2
  const currentPosition = axis.positionOf(current)
  const laneX = (at: number) => center + (axis.positionOf(at) - currentPosition) / MS_PER_POINT
  const lanes: RailRecordingLayout[] = []
  for (const segment of segments) {
    if (segment.kind !== 'meeting') continue
    const start = laneX(segment.start), end = laneX(segment.end)
    const left = Math.max(0, start - RAIL_RECORDING_REACH_PX)
    const right = Math.min(width, Math.max(start + RAIL_RECORDING_REACH_PX, end))
    if (right > left) lanes.push({ segment, left, right })
  }
  return lanes
}
