// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react'
import type { ReactNode } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { RailCapture, TimelineFrame, TimelineOverview, TimelineWindow } from '../../../packages/core/src/timeline/timeline'
import type { Api } from './api'
import { joinRail, railSource, useTimelineOverview } from './timelineOverview'
import { WorkspaceApi } from './workspace'

/** One capture a minute, of two apps in turn, named by its minute. */
const capture = (minute: number): RailCapture => ({ id: 'c' + minute, at: minute * 60_000, app: minute % 2 ? 'Safari' : 'Notes' })
const part = (from: number, until: number) => Array.from({ length: until - from + 1 }, (_, i) => capture(from + i))
const loaded = (from: number, until: number, more: Partial<TimelineWindow> = {}): TimelineWindow =>
  ({ frames: part(from, until).map((one): TimelineFrame => ({ ...one, title: '', text: '', bookmarked: false })), older: true, newer: false, ...more })
const light = (from: number, until: number, more: Partial<TimelineOverview> = {}): TimelineOverview => ({ captures: part(from, until), older: true, newer: false, ...more })
const minutes = (rail: TimelineOverview) => rail.captures.map(({ at }) => at / 60_000)

describe('what the rail knows', () => {
  it('is what is loaded, the overview, or both where they meet', () => {
    const history = loaded(100, 120)
    expect(railSource(history, undefined, 0)).toBe('history')
    expect(railSource(history, light(0, 110), 50 * 60_000)).toBe('both')
    expect(railSource(history, light(0, 300), 50 * 60_000)).toBe('both')
    // Somebody went far away: the overview of the time before says nothing about it, and the other way round.
    expect(railSource(history, light(0, 50), 110 * 60_000)).toBe('history')
    expect(railSource(history, light(0, 50), 20 * 60_000)).toBe('overview')
    expect(railSource(loaded(5, 4), light(0, 50), 20 * 60_000)).toBe('history')
  })
  it('has every capture that is loaded, and of the overview what comes before and after', () => {
    const joined = joinRail(loaded(3, 5, { older: true, newer: true, pauses: [{ from: 200, until: 300 }] }), light(1, 8, { older: false, newer: true, pauses: [{ from: 100, until: 150 }, { from: 200, until: 300 }] }))
    expect([minutes(joined), joined.older, joined.newer, joined.pauses]).toEqual([[1, 2, 3, 4, 5, 6, 7, 8], false, true, [{ from: 100, until: 150 }, { from: 200, until: 300 }]])
    // An overview that ends within what is loaded says nothing about what comes after it.
    expect([joinRail(loaded(3, 8, { newer: false }), light(1, 5, { newer: true })).newer, joinRail(loaded(3, 8, { older: false }), light(5, 9)).older]).toEqual([false, false])
  })
})

describe('the overview', () => {
  const timelineOverview = vi.fn<Api['timelineOverview']>(), api = { timelineOverview } as unknown as Api
  const wrapper = ({ children }: { children: ReactNode }) => <WorkspaceApi value={api}>{children}</WorkspaceApi>
  const history = loaded(1000, 1060)
  const rail = (at = 1060) => renderHook(({ at }) => useTimelineOverview(history, at * 60_000, 1000), { wrapper, initialProps: { at } })
  /** Ten minutes to either side are 150 points, so a rail of 1000 shows 33 minutes of each. */
  const SPAN = 1000 * 4000 / 2 + 1_600_000
  afterEach(() => { cleanup(); timelineOverview.mockReset() })

  it('is asked for where the rail comes near to the end of what is loaded, and one at a time', async () => {
    const answers: ((overview: TimelineOverview) => void)[] = []
    timelineOverview.mockImplementation(() => new Promise(resolve => { answers.push(resolve) }))
    const page = rail()
    // An hour is loaded before the newest capture, which is enough.
    expect(timelineOverview).not.toHaveBeenCalled()
    page.rerender({ at: 1030 }); page.rerender({ at: 1029 }); page.rerender({ at: 1028 })
    expect(timelineOverview.mock.calls).toEqual([[{ around: 1030 * 60_000, span: SPAN }]])
    await act(async () => answers[0]!(light(970, 1060)))
    // That one is enough for where somebody is by now.
    expect([page.result.current.axis.entries[0]!.id, timelineOverview.mock.calls.length]).toEqual(['c970', 1])
    page.rerender({ at: 1005 })
    expect(timelineOverview.mock.lastCall).toEqual([{ around: 1005 * 60_000, span: SPAN }])
  })
  it('that cannot be read leaves what is loaded, and is not asked for again at the same place', async () => {
    timelineOverview.mockRejectedValue(new Error('No connection'))
    const page = rail(1010); await act(async () => {})
    page.rerender({ at: 1010 }); await act(async () => {})
    expect([page.result.current.axis.entries.length, timelineOverview.mock.calls.length]).toEqual([61, 1])
    page.rerender({ at: 1011 }); await act(async () => {})
    expect(timelineOverview).toHaveBeenCalledTimes(2)
  })
  it('keeps a moment on the rail only where the history ends', () => {
    timelineOverview.mockReturnValue(new Promise(() => {}))
    const { within } = rail().result.current
    expect([within(1100 * 60_000), within(10 * 60_000)]).toEqual([1060 * 60_000, 10 * 60_000])
  })
})
