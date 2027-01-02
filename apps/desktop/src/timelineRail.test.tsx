// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AppArtwork } from './appArtwork'
import { MS_PER_POINT, TimelineAxis, timelineEntry, type TimelineEntry } from './repriseTimelineMath'
import { RAIL_DRAG_THRESHOLD_PX, TimelineRail } from './components/TimelineRail'

/** A local morning, so the five-minute labels read as morning times wherever the test runs. */
const base = new Date(2026, 11, 1, 9, 0, 0).getTime()
const s = (value: number) => Math.round(value * 1000)
const frame = (index: number, offsetMs: number, appName = index % 2 ? 'Safari' : 'Notes'): TimelineEntry =>
  timelineEntry({ id: 'f' + index, timestamp: base + offsetMs, appName, bundleID: appName === 'Safari' ? 'com.apple.Safari' : 'com.apple.Notes' })
const recording = (id: string, offsetMs: number, durationMs?: number): TimelineEntry =>
  timelineEntry({ id, timestamp: base + offsetMs, appName: 'Meeting', bundleID: '', kind: 'meeting', audioDurationMs: durationMs })
const every = (count: number, stepMs: number, from = 0) => Array.from({ length: count }, (_, i) => frame(i, from + i * stepMs))
const tickFormat = new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit' })
const rail = () => screen.getByRole('slider')

beforeEach(() => { vi.stubGlobal('PointerEvent', MouseEvent) })
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks() })

describe('TimelineRail', () => {
  it('marks every five minutes in the middle of the rail, with the time that moment holds', () => {
    // A capture every 30 seconds over twenty minutes, with the cursor at ten minutes.
    const entries = every(41, s(30))
    const { container } = render(<TimelineRail axis={new TimelineAxis(entries)} current={base + s(600)} width={600} locale="en-US" label="Timeline rail" valueText="10:00" />)
    const ticks = [...container.querySelectorAll('[data-rail-tick]')]
    expect(ticks.map((tick) => Number(tick.getAttribute('data-rail-tick')))).toEqual([0, s(300), s(600), s(900), s(1200)])
    expect(ticks.map((tick) => tick.querySelector('text')!.textContent)).toEqual([0, s(300), s(600), s(900), s(1200)].map((offset) => tickFormat.format(base + offset)))
    expect(ticks.map((tick) => Number(tick.querySelector('line')!.getAttribute('x1')))).toEqual([150, 225, 300, 375, 450])
    // Tick labels take the shared text size, not a fixed pixel size.
    expect(ticks[0]!.querySelector('text')!.getAttribute('font-size')).toBe('var(--text-xs)')
    expect(rail().getAttribute('aria-label')).toBe('Timeline rail')
    expect(rail().getAttribute('aria-valuetext')).toBe('10:00')
    expect(rail().getAttribute('aria-valuenow')).toBe(String(base + s(600)))
    expect(rail().getAttribute('aria-valuemin')).toBe(String(base))
    expect(rail().getAttribute('aria-valuemax')).toBe(String(base + s(1200)))
  })

  it('folds a long silence into 32 seconds of rail and marks it with a tick between the two moments', () => {
    // 30 s of Safari, a 30 minute silence, then 30 s of Notes: the cursor is on the start of the second run.
    const entries = [frame(0, 0, 'Safari'), frame(1, s(30), 'Safari'), frame(2, s(1830), 'Notes'), frame(3, s(1860), 'Notes')]
    const { container } = render(<TimelineRail axis={new TimelineAxis(entries)} current={base + s(1830)} width={600} locale="en-US" captureIntervalMs={3000} label="Timeline rail" />)
    const bars = [...container.querySelectorAll('[data-rail-segment]')]
    expect(bars.map((bar) => bar.getAttribute('data-rail-segment'))).toEqual(['Safari', 'Notes'])
    expect(bars.map((bar) => bar.hasAttribute('data-selected'))).toEqual([false, true])
    // Safari spans 30 s plus one capture interval past its last capture: the first 3 s of the folded silence's 32 s.
    const safariEnd = 30_000 + (3_000 / 1_800_000) * 32_000
    expect(Number(bars[0]!.getAttribute('x'))).toBeCloseTo(284.5, 5)
    expect(Number(bars[0]!.getAttribute('width'))).toBeCloseTo(safariEnd / MS_PER_POINT - 1, 5)
    // Notes starts where the folded silence ends, at the middle of the rail.
    expect(Number(bars[1]!.getAttribute('x'))).toBeCloseTo(300, 5)
    expect(Number(bars[1]!.getAttribute('width'))).toBeCloseTo(30_000 / MS_PER_POINT - 1, 5)
    expect(bars[1]!.getAttribute('rx')).toBe('3')
    const gaps = [...container.querySelectorAll('[data-rail-gap]')]
    expect(gaps).toHaveLength(1)
    expect(gaps[0]!.getAttribute('data-rail-gap')).toBe(String(s(1800)))
    expect(Number(gaps[0]!.getAttribute('x1'))).toBeCloseTo(294, 5)
    expect(Number(gaps[0]!.getAttribute('x2'))).toBeCloseTo(298, 5)
    // Only the first moment has a five-minute tick: nothing inside the folded silence is named as a time.
    const ticks = [...container.querySelectorAll('[data-rail-tick]')]
    expect(ticks.map((tick) => tick.querySelector('text')!.textContent)).toEqual([tickFormat.format(base)])
    // One line says where the cursor is.
    expect(container.querySelectorAll('[data-rail-center]')).toHaveLength(1)
    // A recording with no length is not drawn as an app bar.
    const { container: onlyRecording } = render(<TimelineRail axis={new TimelineAxis([recording('m', 0, 3000)])} current={base} width={600} locale="en-US" label="Timeline rail" />)
    expect(onlyRecording.querySelectorAll('[data-rail-segment]')).toHaveLength(0)
  })

  it('gives an app a badge in its own color in the middle of its run, never closer than 28 points to the last', () => {
    // Safari for five minutes, then Notes for five minutes, with the cursor at the end of Notes.
    const entries = [...every(31, s(10), 0).map((entry, i) => ({ ...entry, appName: 'Safari', bundleID: 'com.apple.Safari' })),
      ...Array.from({ length: 31 }, (_, i) => timelineEntry({ id: 'n' + i, timestamp: base + s(310) + i * s(10), appName: 'Notes', bundleID: 'com.apple.Notes' }))]
    const { container } = render(<TimelineRail axis={new TimelineAxis(entries)} current={base + s(610)} width={600} locale="en-US" captureIntervalMs={3000} label="Timeline rail" />)
    const icons = [...container.querySelectorAll<HTMLElement>('[data-app-mark]')]
    expect(icons.map((icon) => icon.getAttribute('data-app-mark'))).toEqual(['Safari', 'Notes'])
    expect(icons.map((icon) => icon.textContent)).toEqual(['S', 'N'])
    expect(icons.map((icon) => icon.classList.contains('timeline-app'))).toEqual([true, true])
    expect(icons[0]!.style.getPropertyValue('--app')).toBe('#356781')
    expect(icons[1]!.style.getPropertyValue('--app')).toBe('#806d36')
    // 185.75 and 262 in the middle of their bars: 76.25 points apart.
    expect(parseFloat(icons[0]!.style.left)).toBeCloseTo(185.75 - 11, 5)
    expect(parseFloat(icons[1]!.style.left)).toBeCloseTo(262 - 11, 5)
    expect(parseFloat(icons[1]!.style.left) - parseFloat(icons[0]!.style.left)).toBeGreaterThanOrEqual(28)

    // Three runs of a hundred seconds each: badges stay 25 points apart, so the middle one is left out.
    cleanup()
    const close = [...Array.from({ length: 10 }, (_, i) => timelineEntry({ id: 'a' + i, timestamp: base + i * s(10), appName: 'Safari', bundleID: 'com.apple.Safari' })),
      ...Array.from({ length: 10 }, (_, i) => timelineEntry({ id: 'b' + i, timestamp: base + s(100) + i * s(10), appName: 'Notes', bundleID: 'com.apple.Notes' })),
      ...Array.from({ length: 10 }, (_, i) => timelineEntry({ id: 'c' + i, timestamp: base + s(200) + i * s(10), appName: 'Code', bundleID: '' }))]
    const second = render(<TimelineRail axis={new TimelineAxis(close)} current={base + s(290)} width={600} locale="en-US" captureIntervalMs={3000} label="Timeline rail" />)
    expect([...second.container.querySelectorAll('[data-app-mark]')].map((icon) => icon.getAttribute('data-app-mark'))).toEqual(['Safari', 'Code'])
  })

  it('draws a lane for a recording and opens it at the moment clicked on it', () => {
    const entries = [frame(0, 0), recording('m', s(10), s(60)), frame(1, s(30)), frame(2, s(90))]
    const open = vi.fn()
    const { container, rerender } = render(<TimelineRail axis={new TimelineAxis(entries)} current={base + s(30)} width={600} locale="en-US" captureIntervalMs={3000}
      label="Timeline rail" recordingLabel={(segment) => 'Recording ' + segment.id} onOpenRecording={open} />)
    const lane = container.querySelector<HTMLButtonElement>('[data-rail-recording="m"]')!
    expect(lane.tagName).toBe('BUTTON')
    expect(parseFloat(lane.style.left)).toBeCloseTo(281, 5)
    expect(parseFloat(lane.style.width)).toBeCloseTo(29, 5)
    expect(lane.getAttribute('aria-label')).toBe('Recording m')
    expect(lane.querySelector('svg')).not.toBeNull()
    // Too narrow for the app name.
    expect(lane.textContent).toBe('')
    // A click names the moment under the pointer: 14 points into the lane is its start, ten seconds in.
    vi.spyOn(lane, 'getBoundingClientRect').mockReturnValue({ left: 100, right: 129, top: 42, bottom: 64, width: 29, height: 22, x: 100, y: 42, toJSON: () => ({}) } as DOMRect)
    fireEvent.click(lane, { detail: 1, clientX: 114 })
    expect(open).toHaveBeenCalledWith('m', base + s(10))
    // A keyboard press has no pointer: the lane opens from its start.
    fireEvent.click(lane, { detail: 0 })
    expect(open).toHaveBeenLastCalledWith('m', undefined)
    rerender(<TimelineRail axis={new TimelineAxis(entries)} current={base + s(30)} width={600} locale="en-US" captureIntervalMs={3000}
      label="Timeline rail" openRecordingId="m" onOpenRecording={open} />)
    expect(container.querySelector('[data-rail-recording="m"]')!.hasAttribute('data-open')).toBe(true)

    // A long recording shows the name of its app, and a recording with no length still has a 28 point lane.
    cleanup()
    const continuous = [...Array.from({ length: 7 }, (_, i) => frame(i, i * s(250))), recording('long', s(250), s(600))]
    const long = render(<TimelineRail axis={new TimelineAxis(continuous)} current={base + s(750)} width={600} locale="en-US" captureIntervalMs={3000} label="Timeline rail" openRecordingId="long" onOpenRecording={open} />)
    const wide = long.container.querySelector<HTMLButtonElement>('[data-rail-recording="long"]')!
    expect(parseFloat(wide.style.width)).toBeGreaterThan(100)
    expect(wide.textContent).toContain('Meeting')
    expect(wide.hasAttribute('data-open')).toBe(true)
    cleanup()
    const short = render(<TimelineRail axis={new TimelineAxis([frame(0, 0), recording('m', s(20))])} current={base + s(20)} width={600} locale="en-US" captureIntervalMs={3000} label="Timeline rail" />)
    expect(parseFloat(short.container.querySelector<HTMLButtonElement>('[data-rail-recording="m"]')!.style.width)).toBeCloseTo(28, 5)
  })

  it('drags the rail by recorded time, and treats a movement under three points as a tap on the point tapped', () => {
    // A capture every 30 seconds over twenty minutes, with the cursor at ten minutes.
    const entries = every(41, s(30))
    const scrub = vi.fn()
    render(<TimelineRail axis={new TimelineAxis(entries)} current={base + s(600)} width={600} locale="en-US" onScrub={scrub} label="Timeline rail" />)
    expect(RAIL_DRAG_THRESHOLD_PX).toBe(3)
    // Dragging left goes forward: three points is 12 seconds, ten points 40 seconds.
    fireEvent.pointerDown(rail(), { button: 0, clientX: 300, pointerId: 1 })
    fireEvent.pointerMove(rail(), { clientX: 297, pointerId: 1 })
    expect(scrub).toHaveBeenLastCalledWith(base + s(612))
    fireEvent.pointerMove(rail(), { clientX: 290, pointerId: 1 })
    expect(scrub).toHaveBeenLastCalledWith(base + s(640))
    // Letting go after a drag does not tap.
    scrub.mockClear()
    fireEvent.pointerUp(rail(), { clientX: 290, pointerId: 1 })
    expect(scrub).not.toHaveBeenCalled()
    // Dragging right goes back; each move is measured from where the drag began.
    fireEvent.pointerDown(rail(), { button: 0, clientX: 300, pointerId: 1 })
    fireEvent.pointerMove(rail(), { clientX: 310, pointerId: 1 })
    expect(scrub).toHaveBeenLastCalledWith(base + s(560))

    // A press and release without a real drag is a tap: the point tapped, measured from the middle.
    scrub.mockClear()
    fireEvent.pointerDown(rail(), { button: 0, clientX: 300, pointerId: 1 })
    fireEvent.pointerMove(rail(), { clientX: 302, pointerId: 1 })
    expect(scrub).not.toHaveBeenCalled()
    fireEvent.pointerUp(rail(), { clientX: 302, pointerId: 1 })
    expect(scrub).toHaveBeenCalledTimes(1)
    expect(scrub).toHaveBeenLastCalledWith(base + s(608))
    scrub.mockClear()
    fireEvent.pointerDown(rail(), { button: 0, clientX: 300, pointerId: 1 })
    fireEvent.pointerUp(rail(), { clientX: 340, pointerId: 1 })
    expect(scrub).toHaveBeenLastCalledWith(base + s(760))
    // A right click never scrubs.
    scrub.mockClear()
    fireEvent.pointerDown(rail(), { button: 2, clientX: 300, pointerId: 1 })
    fireEvent.pointerUp(rail(), { clientX: 340, pointerId: 1 })
    expect(scrub).not.toHaveBeenCalled()
  })

  it('says what a silence was to somebody who points at its mark', () => {
    const entries = [frame(0, 0), frame(1, s(30)), frame(2, s(90)), frame(3, s(1890))], pause = { from: base + s(40), until: base + s(80), reason: 'paused' as const }
    const { container } = render(<TimelineRail axis={new TimelineAxis(entries)} current={base + s(60)} width={600} label="Timeline rail" pauses={[pause]} gapText={({ ms, pause }) => ms / 1000 + ' ' + (pause?.reason ?? 'unknown')}/>)
    const marks = [...container.querySelectorAll<HTMLElement>('.timeline-rail-gap')]
    expect(marks.map(({ title }) => title)).toEqual(['1800 unknown', '40 paused'])
    // The mark is larger than its line, and in the middle of it.
    expect(parseFloat(marks[1]!.style.left)).toBe(294)
  })

  it('shows the icon of an app and its colors when the computer has them, and the letters otherwise', () => {
    const known: Record<string, AppArtwork> = { 'com.apple.Safari': { icon: 'data:image/png;base64,AAAA', colors: ['rgb(1 2 3)', 'rgb(4 5 6)'] } }
    const entries = Array.from({ length: 41 }, (_, i) => frame(i, i * s(30), i < 20 ? 'Safari' : 'Notes'))
    const { container } = render(<TimelineRail axis={new TimelineAxis(entries)} current={base + s(600)} width={600} label="Timeline rail" artwork={bundleId => known[bundleId]}/>)
    const [safari, notes] = [...container.querySelectorAll<HTMLElement>('[data-app-mark]')]
    expect([safari!.tagName, safari!.getAttribute('src'), safari!.getAttribute('alt')]).toEqual(['IMG', known['com.apple.Safari']!.icon, ''])
    expect([notes!.tagName, notes!.textContent]).toEqual(['SPAN', 'N'])
    const colors = [...container.querySelectorAll('linearGradient')].map(one => [...one.querySelectorAll('stop')].map(stop => stop.getAttribute('stop-color')))
    expect(colors).toEqual([['rgb(1 2 3)', 'rgb(4 5 6)'], Array(2).fill('color-mix(in srgb, #806d36, var(--letter-bar))')])
  })

  it('keeps the cursor inside the slider values when it is beyond the entries', () => {
    render(<TimelineRail axis={new TimelineAxis([frame(0, 0), frame(1, s(30))])} current={base - s(60)} width={600} label="Timeline rail" />)
    expect(rail().getAttribute('aria-valuemin')).toBe(String(base - s(60)))
    expect(rail().getAttribute('aria-valuemax')).toBe(String(base + s(30)))
  })
})
