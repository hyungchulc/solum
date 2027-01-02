import { describe, expect, it, vi } from 'vitest'
import { TimelineAxis, timelineEntry, type TimelineEntry } from './repriseTimelineMath'
import {
  DEFAULT_HALF_SPAN_MS, SCRUB_INTERVAL_MS, TimelineScrubber, emptyScrubState, needsMomentWindow, needsTimelineOverview, type ScrubReads, type ScrubState,
} from './repriseTimelineScrub'

const screen = (id: string, timestamp: number, appName = 'Fixture'): TimelineEntry => timelineEntry({ id, timestamp, appName, bundleID: appName })
const meeting = (id: string, timestamp: number, audioDurationMs?: number): TimelineEntry =>
  timelineEntry({ id, timestamp, appName: 'Meeting', bundleID: '', kind: 'meeting', audioDurationMs })

/** A read that the test finishes when it wants to. */
function deferred<T>() {
  let resolve!: (value: T) => void, reject!: (error: unknown) => void
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no })
  return { promise, resolve, reject }
}
const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 0))

describe('what the scrub reads (Reprise needsMomentWindow and needsTimelineOverview)', () => {
  const window = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => screen('f' + (to - i), (to - i) * 1_000))
  const bounds = { oldest: 0, newest: 300_000 }

  it('asks for a window when the moment is outside it, or when the selection nears either end', () => {
    const moments = window(100, 299)
    expect(needsMomentWindow([], undefined, 0, bounds.oldest, bounds.newest)).toBe(true)
    expect(needsMomentWindow(moments, 'f200', 99_000, bounds.oldest, bounds.newest)).toBe(true)
    expect(needsMomentWindow(moments, 'f200', 300_001, bounds.oldest, bounds.newest)).toBe(true)
    expect(needsMomentWindow(moments, 'f200', 200_000, bounds.oldest, bounds.newest)).toBe(false)
    // Index 19 is inside the newest 20, and the window does not yet hold the newest moment.
    expect(needsMomentWindow(moments, 'f280', 280_000, bounds.oldest, 400_000)).toBe(true)
    expect(needsMomentWindow(moments, 'f279', 279_000, bounds.oldest, 400_000)).toBe(false)
    // Index 180 is the twentieth from the oldest end, which is not yet the oldest moment.
    expect(needsMomentWindow(moments, 'f119', 119_000, bounds.oldest, bounds.newest)).toBe(true)
    expect(needsMomentWindow(moments, 'f120', 120_000, bounds.oldest, bounds.newest)).toBe(false)
    // Nothing older to read once the window holds the oldest moment.
    expect(needsMomentWindow(moments, 'f100', 100_000, 100_000, 299_000)).toBe(false)
  })

  it('asks for an overview when it is empty, the moment is outside it, or the rail nears an edge that has more', () => {
    // Five minutes apart, so no silence is folded: twenty-five minutes of rail.
    const axis = new TimelineAxis([0, 300_000, 600_000, 900_000, 1_200_000, 1_500_000].map((timestamp) => screen('t' + timestamp, timestamp)))
    const halfSpan = 600_000
    expect(axis.extent).toBe(1_500_000)
    expect(needsTimelineOverview(new TimelineAxis([]), 0, halfSpan, 0, 1_500_000)).toBe(true)
    expect(needsTimelineOverview(axis, -1, halfSpan, -10, 1_500_000)).toBe(true)
    expect(needsTimelineOverview(axis, 2_000_000, halfSpan, 0, 3_000_000)).toBe(true)
    // Both ends are the library's ends: nothing more to read, however near the edge.
    expect(needsTimelineOverview(axis, 0, halfSpan, 0, 1_500_000)).toBe(false)
    expect(needsTimelineOverview(axis, 1_500_000, halfSpan, 0, 1_500_000)).toBe(false)
    // There is older history and the moment is closer to that edge than the half span plus 320 s (920 s).
    expect(needsTimelineOverview(axis, 900_000, halfSpan, -500_000, 1_500_000)).toBe(true)
    expect(needsTimelineOverview(axis, 950_000, halfSpan, -500_000, 1_500_000)).toBe(false)
    // Same at the other end: within 920 s of the newest end of the axis while the library has newer moments.
    expect(needsTimelineOverview(axis, 600_000, halfSpan, 0, 2_000_000)).toBe(true)
    expect(needsTimelineOverview(axis, 550_000, halfSpan, 0, 2_000_000)).toBe(false)
  })
})

describe('the scrub loop (Reprise AppModel.scrub)', () => {
  it('reads a window again only after choosing a capture, and ignores scrubs with nothing selected', async () => {
    const reads: ScrubReads = { window: vi.fn(async () => []), overview: vi.fn(async () => []), sleep: vi.fn(async () => undefined) }
    const state = emptyScrubState()
    const scrubber = new TimelineScrubber(state, reads)
    scrubber.scrub(5_000)
    expect(state.date).toBeUndefined()
    expect(reads.window).not.toHaveBeenCalled()
    await scrubber.idle()
  })

  it('clamps the cursor to the library and selects the nearest capture in the loaded window at once', async () => {
    const state: ScrubState = {
      date: 300_000, selectedId: 'f300', window: [screen('f300', 300_000), screen('f200', 200_000), screen('f100', 100_000)],
      axis: new TimelineAxis([screen('f100', 100_000), screen('f200', 200_000), screen('f300', 300_000)]), oldest: 100_000, newest: 300_000, halfSpan: DEFAULT_HALF_SPAN_MS,
    }
    const reads: ScrubReads = { window: vi.fn(async () => []), overview: vi.fn(async () => []), sleep: vi.fn(async () => undefined) }
    const scrubber = new TimelineScrubber(state, reads)
    scrubber.scrub(50_000)
    expect(state.date).toBe(100_000)
    expect(state.selectedId).toBe('f100')
    scrubber.scrub(999_999)
    expect(state.date).toBe(300_000)
    expect(state.selectedId).toBe('f300')
    // Everything is loaded and the axis holds the whole library: no read is due.
    await scrubber.idle()
    expect(reads.window).not.toHaveBeenCalled()
    expect(reads.overview).not.toHaveBeenCalled()
  })

  it('never chooses a recording for the cursor, preferring the earlier capture on a tie', async () => {
    const window = [meeting('m', 100_000, 60_000), screen('late', 110_000), screen('early', 90_000)]
    const state: ScrubState = { date: 110_000, selectedId: 'late', window, axis: new TimelineAxis(window), oldest: 0, newest: 200_000, halfSpan: DEFAULT_HALF_SPAN_MS }
    const reads: ScrubReads = { window: vi.fn(async () => []), overview: vi.fn(async () => []), sleep: vi.fn(async () => undefined) }
    const scrubber = new TimelineScrubber(state, reads)
    scrubber.scrub(100_000)
    expect(state.selectedId).toBe('early')
    await scrubber.idle()
  })

  it('has one reader consume the latest target while the gesture goes on, and loads older history before it ends', async () => {
    // Reprise TimelineNavigationTests.testContinuousInputLoadsOlderHistoryBeforeGestureEnds: 360 frames ten seconds apart.
    const all = Array.from({ length: 360 }, (_, i) => screen('frame-' + i, i * 10_000))
    const newestFirst = (frames: readonly TimelineEntry[]) => [...frames].reverse()
    const sorted = all
    const readWindow = vi.fn(async (around: number) => {
      const older = sorted.filter((entry) => entry.timestamp <= around).slice(-120)
      const newer = sorted.filter((entry) => entry.timestamp > around).slice(0, 120)
      return newestFirst([...older, ...newer])
    })
    const reads: ScrubReads = { window: readWindow, overview: vi.fn(async () => all), sleep: async () => { await Promise.resolve() } }
    const state: ScrubState = {
      date: 3_590_000, selectedId: 'frame-359', window: newestFirst(sorted.slice(-200)), axis: new TimelineAxis(all), oldest: 0, newest: 3_590_000, halfSpan: DEFAULT_HALF_SPAN_MS,
    }
    const scrubber = new TimelineScrubber(state, reads)
    let movedBeyondInitialWindow = false
    for (let index = 0; index < 85; index++) {
      scrubber.scrub(new TimelineAxis(all).moving(state.date!, -32_000))
      await tick()
      if (index < 80 && state.selectedId !== undefined && Number(state.selectedId.split('-')[1]) < 160) movedBeyondInitialWindow = true
    }
    const readsDuringGesture = readWindow.mock.calls.length
    expect(movedBeyondInitialWindow).toBe(true)
    expect(readsDuringGesture).toBeGreaterThan(0)
    await scrubber.idle()
    expect(state.date).toBe(870_000)
    expect(state.selectedId).toBe('frame-87')
    expect(state.window.some((entry) => entry.id === 'frame-87')).toBe(true)
    // The window was read once, the first time the selection came within twenty of the window's oldest end.
    expect(readWindow.mock.calls).toEqual([[1_766_000]])
  })

  it('keeps only the latest pending target while one read is still out', async () => {
    const all = Array.from({ length: 40 }, (_, i) => screen('f' + i, i * 10_000))
    const pending: ReturnType<typeof deferred<readonly TimelineEntry[]>>[] = []
    const calls: number[] = []
    const window = vi.fn((around: number) => {
      calls.push(around)
      const read = deferred<readonly TimelineEntry[]>()
      pending.push(read)
      return read.promise
    })
    const sleepResolves: (() => void)[] = []
    const sleep = vi.fn(() => new Promise<void>((resolve) => sleepResolves.push(resolve)))
    const reads: ScrubReads = { window, overview: vi.fn(async () => all), sleep }
    // Loaded window holds only the newest capture; the axis holds the whole library, so no overview is due.
    const state: ScrubState = {
      date: 390_000, selectedId: 'f39', window: [screen('f39', 390_000)], axis: new TimelineAxis(all), oldest: 0, newest: 390_000, halfSpan: DEFAULT_HALF_SPAN_MS,
    }
    const scrubber = new TimelineScrubber(state, reads)
    scrubber.scrub(200_000)
    await tick()
    expect(calls).toEqual([200_000])
    // Two more targets arrive while the first read is still out: only the last one waits.
    scrubber.scrub(150_000)
    scrubber.scrub(100_000)
    expect(state.date).toBe(100_000)
    const around = (at: number) => all.filter((entry) => Math.abs(entry.timestamp - at) <= 100_000).reverse()
    // This window does not hold the cursor's new moment, so it is not taken.
    pending[0]!.resolve([screen('f20', 200_000)])
    await tick()
    expect(sleep).toHaveBeenCalledWith(SCRUB_INTERVAL_MS)
    expect(sleep).toHaveBeenCalledWith(32)
    expect(state.window).toEqual([screen('f39', 390_000)])
    expect(calls).toEqual([200_000])
    // After the 32 ms pause the next read is for the latest target, not the one in between.
    sleepResolves.shift()!()
    await tick()
    expect(calls).toEqual([200_000, 100_000])
    expect(reads.overview).not.toHaveBeenCalled()
    pending[1]!.resolve(around(100_000))
    await tick()
    await tick()
    expect(state.window.some((entry) => entry.id === 'f10')).toBe(true)
    expect(state.selectedId).toBe('f10')
    sleepResolves.forEach((resolve) => resolve())
    await scrubber.idle()
    expect(calls).toEqual([200_000, 100_000])
  })

  it('drops a read that comes back after a selection was made by hand', async () => {
    // Reprise TimelineNavigationTests.testManualSelectionWinsOverPendingHistoryLoad.
    const all = Array.from({ length: 250 }, (_, i) => screen('frame-' + i, i * 10_000))
    const newestFirst = (frames: readonly TimelineEntry[]) => [...frames].reverse()
    const read = deferred<readonly TimelineEntry[]>()
    const window = vi.fn(() => read.promise)
    const sleep = vi.fn(async () => undefined)
    const reads: ScrubReads = { window, overview: vi.fn(async () => all), sleep }
    const state: ScrubState = {
      date: 2_490_000, selectedId: 'frame-249', window: newestFirst(all.slice(-200)), axis: new TimelineAxis(all), oldest: 0, newest: 2_490_000, halfSpan: DEFAULT_HALF_SPAN_MS,
    }
    const scrubber = new TimelineScrubber(state, reads)
    scrubber.scrub(50_000)
    await tick()
    expect(window).toHaveBeenCalledWith(50_000)
    // The owner chooses the newest capture by hand while that read is still out.
    scrubber.cancel()
    state.selectedId = 'frame-249'
    state.date = 2_490_000
    read.resolve(newestFirst(all.filter((entry) => entry.timestamp <= 300_000)))
    await tick()
    await tick()
    expect(state.selectedId).toBe('frame-249')
    expect(state.date).toBe(2_490_000)
    expect(state.window).toHaveLength(200)
    expect(sleep).not.toHaveBeenCalled()
  })

  it('reads the overview first when it is due, takes it only if it still holds the cursor, and reads the window after', async () => {
    const all = Array.from({ length: 50 }, (_, i) => screen('f' + i, i * 10_000))
    const overviewRead = deferred<readonly TimelineEntry[]>()
    const windowRead = deferred<readonly TimelineEntry[]>()
    const overview = vi.fn(() => overviewRead.promise)
    const window = vi.fn(() => windowRead.promise)
    const reads: ScrubReads = { window, overview, sleep: async () => undefined }
    const state: ScrubState = {
      date: 490_000, selectedId: 'f49', window: [screen('f49', 490_000)], axis: new TimelineAxis([]), oldest: 0, newest: 490_000, halfSpan: DEFAULT_HALF_SPAN_MS,
    }
    const scrubber = new TimelineScrubber(state, reads)
    scrubber.scrub(250_000)
    await tick()
    expect(overview).toHaveBeenCalledWith(250_000, DEFAULT_HALF_SPAN_MS + 1_600_000)
    expect(window).not.toHaveBeenCalled()
    overviewRead.resolve(all)
    await tick()
    expect(state.axis.entries).toHaveLength(50)
    expect(window).toHaveBeenCalledWith(250_000)
    windowRead.resolve(all.filter((entry) => Math.abs(entry.timestamp - 250_000) <= 100_000).reverse())
    await tick()
    await tick()
    expect(state.selectedId).toBe('f25')
    await scrubber.idle()
  })

  it('reports a failed read once for the current scrub and starts again on the next one', async () => {
    const all = Array.from({ length: 20 }, (_, i) => screen('f' + i, i * 10_000))
    const failure = new Error('No connection')
    const window = vi.fn().mockRejectedValueOnce(failure).mockResolvedValueOnce([...all].reverse())
    const errors: unknown[] = []
    const reads: ScrubReads = { window, overview: vi.fn(async () => all), error: (error) => errors.push(error), sleep: async () => undefined }
    const state: ScrubState = { date: 190_000, selectedId: 'f19', window: [], axis: new TimelineAxis(all), oldest: 0, newest: 190_000, halfSpan: DEFAULT_HALF_SPAN_MS }
    const scrubber = new TimelineScrubber(state, reads)
    scrubber.scrub(90_000)
    await scrubber.idle()
    expect(errors).toEqual([failure])
    scrubber.scrub(90_000)
    await scrubber.idle()
    expect(errors).toEqual([failure])
    expect(window).toHaveBeenCalledTimes(2)
    expect(state.window).toHaveLength(20)
  })

  it('sets the half span from the rail width and reads a wider overview when the viewport grows', async () => {
    // A capture every five minutes over five and a half hours: recorded time without a fold except at the very end.
    const everyFive = Array.from({ length: 67 }, (_, i) => screen('s' + i, i * 300_000))
    const axis = new TimelineAxis(everyFive)
    const overview = vi.fn(async () => everyFive)
    const window = vi.fn(async () => [screen('a', 5_000_000)])
    const reads: ScrubReads = { window, overview, sleep: async () => undefined }
    const state: ScrubState = { date: 5_000_000, selectedId: 'a', window: [screen('a', 5_000_000)], axis, oldest: -1_000, newest: 19_800_000, halfSpan: DEFAULT_HALF_SPAN_MS }
    expect(needsTimelineOverview(axis, 5_000_000, state.halfSpan, state.oldest, state.newest)).toBe(false)
    const scrubber = new TimelineScrubber(state, reads)
    scrubber.setViewport(4_000)
    expect(state.halfSpan).toBe(8_000_000)
    expect(overview).toHaveBeenCalledWith(5_000_000, 9_600_000)
    await scrubber.idle()
    expect(window).toHaveBeenCalledWith(5_000_000)
    // The same width again changes nothing and reads nothing new.
    overview.mockClear()
    scrubber.setViewport(4_000)
    await scrubber.idle()
    expect(overview).not.toHaveBeenCalled()
    // A narrow rail never takes less than 320 points of half span: 320 * 4 s / 2.
    scrubber.setViewport(100)
    expect(state.halfSpan).toBe(640_000)
    await scrubber.idle()
  })

  it('stops reading once disposed, and never reports that read as an error', async () => {
    const read = deferred<readonly TimelineEntry[]>()
    const errors: unknown[] = []
    const reads: ScrubReads = { window: vi.fn(() => read.promise), overview: vi.fn(async () => []), error: (error) => errors.push(error), sleep: async () => undefined }
    const state: ScrubState = { date: 190_000, selectedId: 'f19', window: [], axis: new TimelineAxis([]), oldest: 0, newest: 190_000, halfSpan: DEFAULT_HALF_SPAN_MS }
    const scrubber = new TimelineScrubber(state, reads)
    scrubber.scrub(90_000)
    await tick()
    scrubber.dispose()
    read.reject(new Error('closed'))
    await tick()
    await tick()
    expect(errors).toEqual([])
    expect(state.window).toEqual([])
  })
})
