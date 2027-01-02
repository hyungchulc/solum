/**
 * Reprise's scrub loop, brought over to Solum: what happens while the pointer, the wheel or the
 * rail keeps choosing moments without stopping (Reprise AppModel.swift scrub(to:),
 * needsMomentWindow, needsTimelineOverview, refreshTimelineOverview and setTimelineViewport).
 *
 * One reader consumes the latest target every SCRUB_INTERVAL_MS. Continuous input must not cancel
 * or postpone the read until the gesture stops, so a newer target replaces the pending one and
 * the loop picks it up at its next turn. Results that come back for an earlier generation are
 * dropped, so a selection made by hand during a read always wins.
 */
import {
  TimelineAxis, clampTimelineDate, halfSpanForWidth, nearestCapture, type TimelineEntry,
} from './repriseTimelineMath'

/** The pause between two reads while the scrub goes on (Reprise: Task.sleep(for: .milliseconds(32))). */
export const SCRUB_INTERVAL_MS = 32
/** How far past the edge of the rail a capture may be before a wider overview is read (Reprise: + 320 s). */
export const OVERVIEW_MARGIN_MS = 320_000
/** How much more than the rail shows the overview read covers on both sides (Reprise: span + 1 600 s). */
export const OVERVIEW_EXTRA_MS = 1_600_000
/** A capture this near to an end of the loaded window asks for the next window (Reprise: index < 20). */
export const EDGE_FRAMES = 20
/** Reprise's timelineHalfSpan before the rail has reported its width: 4 320 s of display time. */
export const DEFAULT_HALF_SPAN_MS = 4_320_000

/**
 * What a scrub reads and shows. The scrubber changes `date`, `selectedId`, `window` and `axis`
 * itself, as Reprise's AppModel does; everything else is given by whoever owns the Timeline.
 */
export interface ScrubState {
  /** The moment the cursor is at (Reprise `timelineDate`). */
  date?: number
  /** The selected capture (Reprise `selection?.id`). A scrub is ignored while there is none. */
  selectedId?: string
  /** The loaded captures, newest first, as Reprise keeps `moments`. Recordings are not in it. */
  window: readonly TimelineEntry[]
  /** The entries the rail draws for the whole overview (Reprise `timelineAxis`). */
  axis: TimelineAxis
  /** The oldest and newest moment of the whole library (Reprise `stats.oldest` and `stats.newest`). */
  oldest?: number
  newest?: number
  /** How far either side of the middle the rail shows, in display milliseconds (Reprise `timelineHalfSpan`). */
  halfSpan: number
}

export function emptyScrubState(): ScrubState {
  return { window: [], axis: new TimelineAxis([]), halfSpan: DEFAULT_HALF_SPAN_MS }
}

export interface ScrubReads {
  /** Reads captures around `at`, newest first (Reprise `store.timeline(around:)`). */
  window: (around: number) => Promise<readonly TimelineEntry[]>
  /** Reads the entries of the overview around `at` for a display span (Reprise `store.timelineOverview(around:span:)`). */
  overview: (around: number, span: number) => Promise<readonly TimelineEntry[]>
  /** A read failed while the scrub was still the current one. */
  error?: (error: unknown) => void
  /** The wait between two reads; SCRUB_INTERVAL_MS with a real timer when absent. */
  sleep?: (ms: number) => Promise<void>
}

/** Whether the moment is outside the loaded captures, or so near to an end that the next window is due. */
export function needsMomentWindow(window: readonly TimelineEntry[], selectedId: string | undefined, at: number, oldest?: number, newest?: number): boolean {
  const index = Math.max(0, window.findIndex((entry) => entry.id === selectedId))
  const first = window[0], last = window[window.length - 1]
  return window.length === 0 || at < (last?.timestamp ?? at) || at > (first?.timestamp ?? at)
    || (index < EDGE_FRAMES && first?.timestamp !== newest)
    || (index >= window.length - EDGE_FRAMES && last?.timestamp !== oldest)
}

/** Whether the overview should be read again around the moment (Reprise needsTimelineOverview). */
export function needsTimelineOverview(axis: TimelineAxis, at: number, halfSpan: number, oldest?: number, newest?: number): boolean {
  const first = axis.entries[0], last = axis.entries[axis.entries.length - 1]
  if (!first || !last) return true
  const position = axis.positionOf(at)
  const margin = halfSpan + OVERVIEW_MARGIN_MS
  return at < first.timestamp || at > last.timestamp
    || (first.timestamp !== oldest && position < margin)
    || (last.timestamp !== newest && axis.extent - position < margin)
}

/** Where the cursor lands inside a window that was read: the nearest capture to it, if any. */
const nearestIn = (window: readonly TimelineEntry[], at: number) => nearestCapture(window, at)

export class TimelineScrubber {
  private pending: number | undefined
  private running: Promise<void> | undefined
  /** Bumped whenever a scrub starts from rest; older reads compare against it and drop their result. */
  private generation = 0
  private disposed = false

  constructor(readonly state: ScrubState, private readonly reads: ScrubReads) {}

  /**
   * Moves the cursor to a moment (Reprise scrub(to:)). The nearest capture of the loaded window is
   * selected at once; a window or an overview that the moment needs is read by the one loop.
   */
  scrub(to: number): void {
    const state = this.state
    if (state.selectedId === undefined) return
    const target = clampTimelineDate(to, state.oldest, state.newest)
    if (this.running === undefined) this.generation++
    if (state.date !== target) state.date = target
    const nearest = nearestIn(state.window, target)
    if (nearest && state.selectedId !== nearest.id) state.selectedId = nearest.id
    this.pending = needsMomentWindow(state.window, state.selectedId, target, state.oldest, state.newest)
      || needsTimelineOverview(state.axis, target, state.halfSpan, state.oldest, state.newest) ? target : undefined
    if (this.pending === undefined || this.running !== undefined) return
    const generation = this.generation
    this.running = this.run(generation)
  }

  /** The rail reported its width (Reprise setTimelineViewport). A wider overview may be due. */
  setViewport(widthPx: number): void {
    const span = halfSpanForWidth(widthPx)
    // Reprise ignores a difference of a second or less.
    if (Math.abs(span - this.state.halfSpan) <= 1_000) return
    this.state.halfSpan = span
    if (this.state.date !== undefined && needsTimelineOverview(this.state.axis, this.state.date, this.state.halfSpan, this.state.oldest, this.state.newest)) {
      this.scrub(this.state.date)
    }
  }

  /**
   * Drops the running loop and what was waiting for it, as choosing a capture by hand does
   * (Reprise cancelNavigation). A read still out answers to an older generation and is ignored.
   */
  cancel(): void {
    this.generation++
    this.pending = undefined
    this.running = undefined
  }

  /** Stops the loop for good, as the Timeline closing does; any read still running is dropped. */
  dispose(): void {
    this.disposed = true
    this.cancel()
  }

  /** Resolves when no scrub is reading right now; for tests and for waiting on a quiet rail. */
  async idle(): Promise<void> {
    while (this.running) await this.running
  }

  private stale(generation: number): boolean {
    return this.disposed || generation !== this.generation
  }

  private async run(generation: number): Promise<void> {
    const sleep = this.reads.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)))
    const state = this.state
    try {
      while (this.pending !== undefined) {
        const requested = this.pending
        this.pending = undefined
        try {
          if (needsTimelineOverview(state.axis, requested, state.halfSpan, state.oldest, state.newest)) {
            await this.refreshOverview(requested, generation)
          }
          if (this.stale(generation)) return
          if (needsMomentWindow(state.window, state.selectedId, state.date ?? requested, state.oldest, state.newest)) {
            const window = await this.reads.window(state.date ?? requested)
            if (this.stale(generation)) return
            const current = state.date ?? requested
            const first = window[0], last = window[window.length - 1]
            const holdsCurrent = (last?.timestamp ?? current) <= current && current <= (first?.timestamp ?? current)
            if (requested === current || holdsCurrent) {
              state.window = window
              const nearest = nearestIn(window, current)
              if (nearest && nearest.id !== state.selectedId) state.selectedId = nearest.id
            }
          }
          await sleep(SCRUB_INTERVAL_MS)
        } catch (error) {
          if (!this.stale(generation)) this.reads.error?.(error)
          return
        }
      }
    } finally {
      if (generation === this.generation) this.running = undefined
    }
  }

  private async refreshOverview(around: number, generation: number): Promise<void> {
    const state = this.state
    try {
      const entries = await this.reads.overview(around, state.halfSpan + OVERVIEW_EXTRA_MS)
      if (this.stale(generation)) return
      const current = state.date ?? around
      const axis = new TimelineAxis(entries)
      const first = axis.entries[0], last = axis.entries[axis.entries.length - 1]
      if (current === around || ((first?.timestamp ?? current) <= current && current <= (last?.timestamp ?? current))) {
        state.axis = axis
      }
    } catch (error) {
      if (!this.stale(generation)) this.reads.error?.(error)
    }
  }
}
