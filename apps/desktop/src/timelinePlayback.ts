/**
 * Plays the Timeline on by itself, as Reprise does (MemoryExplorerView.swift:193-199): every 0.65 s the
 * selection moves one capture on, and the playback stops when the selection reaches the newest one of what is
 * loaded. The loop is a plain controller, without React or a browser, so the rules can be tested on their own.
 *
 * Reasons it stops: the user paused it, the loaded window's end was reached, the user scrolled or dragged,
 * a panel (a modal over the picture) opened, the window was hidden, or the system or the user asks for less
 * motion. The last one is never played: with `prefers-reduced-motion` the Timeline does not move by itself.
 */

/** Reprise sleeps 0.65 s between two captures (MemoryExplorerView.swift:195). */
export const PLAYBACK_INTERVAL_MS = 650

/** Which way the playback goes: to newer captures, as Reprise does, or to older ones. */
export type PlaybackDirection = 'older' | 'newer'

export type PlaybackState = 'stopped' | 'playing'

export type PlaybackStopReason = 'user' | 'end' | 'scroll' | 'drag' | 'modal' | 'hidden' | 'reduced-motion' | 'disposed'

/** The reasons by which something other than the user or the end of the window takes the playback over. */
export type PlaybackInterrupt = 'scroll' | 'drag' | 'modal' | 'hidden' | 'reduced-motion'

export interface PlaybackStatus {
  state: PlaybackState
  /** Why it last stopped, while it is stopped. */
  stoppedBy?: PlaybackStopReason
}

/** The timer the controller waits on. Tests give their own to move time without waiting. */
export interface PlaybackTimer {
  set(callback: () => void, ms: number): unknown
  clear(handle: unknown): void
}

const defaultTimer: PlaybackTimer = {
  set: (callback, ms) => setTimeout(callback, ms),
  clear: handle => clearTimeout(handle as ReturnType<typeof setTimeout>),
}

export interface TimelinePlaybackOptions {
  /**
   * Shows one frame further in the direction that is played, and says whether anything moved. Returning
   * false means the end of the loaded window was reached, and the playback stops by itself.
   */
  step: (direction: PlaybackDirection) => boolean
  /** How far apart two frames are. Reprise's 650 ms by default. */
  intervalMs?: number
  /** The direction that is played. Newer captures, as in Reprise. */
  direction?: PlaybackDirection
  /** Whether a frame further ahead is at hand already. Without one, playing at the edge stops before waiting. */
  canStep?: (direction: PlaybackDirection) => boolean
  /** Asked before playing and before every step. While motion is reduced, nothing moves by itself. */
  reducedMotion?: () => boolean
  timer?: PlaybackTimer
  onChange?: (status: PlaybackStatus) => void
}

export interface TimelinePlayback {
  status(): PlaybackStatus
  /** Starts playing. False when it did not start: at the end, without a frame ahead, or with motion reduced. */
  play(): boolean
  /** Stops on request. Only a playing Timeline is stopped; the reason is kept in the status. */
  pause(reason?: PlaybackStopReason): void
  /** Plays when stopped and stops when playing. Says whether it is playing afterwards. */
  toggle(): boolean
  /** Stops at once when something else that the user does takes over: a scroll, a drag, a modal, or hiding. */
  interrupt(reason: PlaybackInterrupt): void
  dispose(): void
}

export function createTimelinePlayback({
  step, intervalMs = PLAYBACK_INTERVAL_MS, direction = 'newer', canStep, reducedMotion = () => false, timer = defaultTimer, onChange,
}: TimelinePlaybackOptions): TimelinePlayback {
  let state: PlaybackState = 'stopped'
  let stoppedBy: PlaybackStopReason | undefined
  let waiting: unknown
  let disposed = false

  const snapshot = (): PlaybackStatus => ({ state, ...(stoppedBy !== undefined && { stoppedBy }) })
  const report = () => onChange?.(snapshot())
  const unschedule = () => {
    if (waiting !== undefined) { timer.clear(waiting); waiting = undefined }
  }
  const stop = (reason: PlaybackStopReason) => {
    unschedule()
    const was = state, already = stoppedBy
    state = 'stopped'
    stoppedBy = reason
    if (was === 'playing' || already !== reason) report()
  }
  const tick = () => {
    waiting = undefined
    if (disposed || state !== 'playing') return
    if (reducedMotion()) { stop('reduced-motion'); return }
    let moved = false
    try { moved = step(direction) } catch { moved = false }
    if (!moved) { stop('end'); return }
    waiting = timer.set(tick, Math.max(0, intervalMs))
  }
  const play = () => {
    if (disposed) return false
    if (state === 'playing') return true
    if (reducedMotion()) { stop('reduced-motion'); return false }
    if (canStep && !canStep(direction)) { stop('end'); return false }
    state = 'playing'
    stoppedBy = undefined
    report()
    waiting = timer.set(tick, Math.max(0, intervalMs))
    return true
  }
  const pause = (reason: PlaybackStopReason = 'user') => {
    if (state === 'playing') stop(reason)
  }
  return {
    status: snapshot,
    play,
    pause,
    toggle: () => (state === 'playing' ? (stop('user'), false) : play()),
    interrupt: reason => { if (state === 'playing') stop(reason) },
    dispose: () => {
      unschedule()
      disposed = true
      state = 'stopped'
      stoppedBy = 'disposed'
    },
  }
}

/** What a page says about motion: the user's choice in Solum, and the system setting when it is left to the system. */
export interface MotionEnvironment {
  /** `data-reduced-motion` of the document root: 'on', 'off' or 'system'. */
  choice?: string | null
  /** `matchMedia('(prefers-reduced-motion: reduce)')`. */
  query?: { matches: boolean } | null
}

/** Whether motion should be reduced: the explicit choice wins, otherwise the system setting. Safe without a DOM. */
export function reducedMotionPreferred({ choice, query }: MotionEnvironment = motionEnvironment()): boolean {
  if (choice === 'on') return true
  if (choice === 'off') return false
  return !!query?.matches
}

function motionEnvironment(): MotionEnvironment {
  if (typeof document === 'undefined') return {}
  const choice = document.documentElement?.dataset?.reducedMotion ?? null
  const query = typeof window !== 'undefined' && typeof window.matchMedia === 'function' ? window.matchMedia('(prefers-reduced-motion: reduce)') : null
  return { choice, query }
}
