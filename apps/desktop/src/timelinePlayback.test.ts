import { describe, expect, it, vi } from 'vitest'
import { createTimelinePlayback, PLAYBACK_INTERVAL_MS, reducedMotionPreferred, type PlaybackDirection, type PlaybackStatus, type PlaybackTimer } from './timelinePlayback'

/** A timer moved by hand: no test waits 0.65 s, and every due task is kept in order. */
function manualClock() {
  let now = 0, next = 1
  const tasks = new Map<number, { at: number; callback: () => void }>()
  const timer: PlaybackTimer = {
    set(callback, ms) { const id = next++; tasks.set(id, { at: now + ms, callback }); return id },
    clear(handle) { tasks.delete(handle as number) },
  }
  const advance = (ms: number) => {
    const until = now + ms
    for (;;) {
      const due = [...tasks].filter(([, task]) => task.at <= until).sort((a, b) => a[1].at - b[1].at)[0]
      if (!due) break
      const [id, task] = due
      tasks.delete(id)
      now = task.at
      task.callback()
    }
    now = until
  }
  return { timer, advance, pending: () => tasks.size }
}

describe('timeline playback', () => {
  it('moves one capture back every 0.65 s, as Reprise does', () => {
    const clock = manualClock()
    const directions: PlaybackDirection[] = []
    const playback = createTimelinePlayback({ step: direction => { directions.push(direction); return true }, timer: clock.timer })
    expect(PLAYBACK_INTERVAL_MS).toBe(650)
    expect(playback.play()).toBe(true)
    expect(playback.status()).toEqual({ state: 'playing' })
    clock.advance(649)
    expect(directions).toEqual([])
    clock.advance(1)
    expect(directions).toEqual(['older'])
    clock.advance(650)
    clock.advance(650)
    expect(directions).toEqual(['older', 'older', 'older'])
    expect(clock.pending()).toBe(1)
  })

  it('can play to the newer side as well', () => {
    const clock = manualClock()
    const directions: PlaybackDirection[] = []
    const playback = createTimelinePlayback({ direction: 'newer', step: direction => { directions.push(direction); return true }, timer: clock.timer })
    playback.play()
    clock.advance(650)
    clock.advance(650)
    expect(directions).toEqual(['newer', 'newer'])
  })

  it('stops by itself at the end of the loaded window and leaves no timer behind', () => {
    const clock = manualClock()
    const steps = vi.fn(() => true)
    const seen: PlaybackStatus[] = []
    const playback = createTimelinePlayback({ step: steps, timer: clock.timer, onChange: status => seen.push(status) })
    steps.mockReturnValueOnce(true).mockReturnValueOnce(false)
    playback.play()
    clock.advance(650)
    expect(playback.status()).toEqual({ state: 'playing' })
    clock.advance(650)
    expect(playback.status()).toEqual({ state: 'stopped', stoppedBy: 'end' })
    expect(clock.pending()).toBe(0)
    clock.advance(6500)
    expect(steps).toHaveBeenCalledTimes(2)
    expect(seen.at(-1)).toEqual({ state: 'stopped', stoppedBy: 'end' })
  })

  it('does not start at the end of what is loaded', () => {
    const clock = manualClock()
    const step = vi.fn(() => true)
    const playback = createTimelinePlayback({ step, canStep: () => false, timer: clock.timer })
    expect(playback.play()).toBe(false)
    expect(playback.status()).toEqual({ state: 'stopped', stoppedBy: 'end' })
    expect(clock.pending()).toBe(0)
    expect(step).not.toHaveBeenCalled()
  })

  it('stops at once on a scroll, a drag, a modal or a hidden window, each with its reason', () => {
    for (const reason of ['scroll', 'drag', 'modal', 'hidden'] as const) {
      const clock = manualClock()
      const step = vi.fn(() => true)
      const playback = createTimelinePlayback({ step, timer: clock.timer })
      playback.play()
      playback.interrupt(reason)
      expect(playback.status()).toEqual({ state: 'stopped', stoppedBy: reason })
      expect(clock.pending()).toBe(0)
      clock.advance(5000)
      expect(step).not.toHaveBeenCalled()
      // The user can play again after whatever took over is done.
      expect(playback.play()).toBe(true)
      expect(playback.status()).toEqual({ state: 'playing' })
      playback.dispose()
    }
  })

  it('toggles on request, and playing twice keeps one timer', () => {
    const clock = manualClock()
    const step = vi.fn(() => true)
    const playback = createTimelinePlayback({ step, timer: clock.timer })
    expect(playback.toggle()).toBe(true)
    expect(playback.toggle()).toBe(false)
    expect(playback.status()).toEqual({ state: 'stopped', stoppedBy: 'user' })
    expect(clock.pending()).toBe(0)
    expect(playback.play()).toBe(true)
    expect(playback.play()).toBe(true)
    expect(clock.pending()).toBe(1)
    clock.advance(650)
    expect(step).toHaveBeenCalledTimes(1)
  })

  it('does not move by itself while motion is reduced, and stops when that starts mid-play', () => {
    const clock = manualClock()
    const step = vi.fn(() => true)
    let reduced = true
    const playback = createTimelinePlayback({ step, reducedMotion: () => reduced, timer: clock.timer })
    expect(playback.play()).toBe(false)
    expect(playback.status()).toEqual({ state: 'stopped', stoppedBy: 'reduced-motion' })
    expect(clock.pending()).toBe(0)
    reduced = false
    expect(playback.play()).toBe(true)
    clock.advance(650)
    expect(step).toHaveBeenCalledTimes(1)
    reduced = true
    clock.advance(650)
    expect(step).toHaveBeenCalledTimes(1)
    expect(playback.status()).toEqual({ state: 'stopped', stoppedBy: 'reduced-motion' })
    expect(clock.pending()).toBe(0)
  })

  it('stops when a step throws instead of spinning on', () => {
    const clock = manualClock()
    const playback = createTimelinePlayback({ step: () => { throw new Error('gone') }, timer: clock.timer })
    playback.play()
    clock.advance(650)
    expect(playback.status()).toEqual({ state: 'stopped', stoppedBy: 'end' })
    expect(clock.pending()).toBe(0)
  })

  it('reports each change to those who show it, and nothing after dispose', () => {
    const clock = manualClock()
    const seen: PlaybackStatus[] = []
    const playback = createTimelinePlayback({ step: () => true, timer: clock.timer, onChange: status => seen.push(status) })
    playback.play()
    playback.pause()
    playback.play()
    clock.advance(650)
    playback.dispose()
    expect(seen).toEqual([
      { state: 'playing' },
      { state: 'stopped', stoppedBy: 'user' },
      { state: 'playing' },
    ])
    expect(clock.pending()).toBe(0)
    expect(playback.play()).toBe(false)
  })
})

describe('reduced motion preference', () => {
  it('lets the explicit choice win and follows the system setting when it is left to the system', () => {
    expect(reducedMotionPreferred({ choice: 'on', query: { matches: false } })).toBe(true)
    expect(reducedMotionPreferred({ choice: 'off', query: { matches: true } })).toBe(false)
    expect(reducedMotionPreferred({ choice: 'system', query: { matches: true } })).toBe(true)
    expect(reducedMotionPreferred({ choice: 'system', query: { matches: false } })).toBe(false)
    expect(reducedMotionPreferred({ choice: null, query: null })).toBe(false)
    expect(reducedMotionPreferred({ query: { matches: true } })).toBe(true)
  })

  it('reads the document choice and the media query without a DOM', () => {
    // Under jsdom there is no matchMedia unless a test gives one; the helper must not throw.
    expect(typeof reducedMotionPreferred()).toBe('boolean')
  })
})
