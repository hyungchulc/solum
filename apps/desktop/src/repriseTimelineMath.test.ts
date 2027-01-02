import { describe, expect, it } from 'vitest'
import { nearestFrame } from '../../../packages/core/src/timeline/timeline'
import {
  GAP_THRESHOLD_MS, GAP_WIDTH_MS, MS_PER_POINT, RAIL_ICON_SPACING_PX, SECONDS_PER_POINT, TICK_MS, TimelineAxis, buildTimelineSegments,
  clampTimelineDate, displayDuration, entryOfCapture, halfSpanForWidth, needsTimelineOverview, railGaps, railIcons, railRecordings, railSegments, railTicks,
  scrollOffset, timelineEntry, type TimelineEntry,
} from './repriseTimelineMath'

const seconds = (value: number) => Math.round(value * 1000)
const screen = (id: string, timestamp: number, appName = 'Fixture', bundleID = appName): TimelineEntry =>
  timelineEntry({ id, timestamp, appName, bundleID })
const at = (value: number) => screen('f' + value, seconds(value))
const meeting = (id: string, timestamp: number, audioDurationMs?: number): TimelineEntry =>
  timelineEntry({ id, timestamp, appName: 'Meeting', bundleID: '', kind: 'meeting', audioDurationMs })

describe('the continuous axis (Reprise MemoryTimeline)', () => {
  it('moves four seconds a point, ten times as far for a mouse wheel, with horizontal input going back', () => {
    expect(SECONDS_PER_POINT).toBe(4)
    expect(MS_PER_POINT).toBe(4_000)
    // Reprise TimelineNavigationTests.testScrollAxesUseNativeDeltas, in milliseconds.
    expect(scrollOffset(0, -3, true)).toBe(-12_000)
    expect(scrollOffset(0, 3, true)).toBe(12_000)
    expect(scrollOffset(3, 1, true)).toBe(-12_000)
    expect(scrollOffset(-3, 1, true)).toBe(12_000)
    expect(scrollOffset(0, -1, false)).toBe(-40_000)
    // The larger axis wins; a tie goes to the vertical one.
    expect(scrollOffset(1, 5, true)).toBe(20_000)
    expect(scrollOffset(-4, 4, true)).toBe(16_000)
  })

  it('folds a silence longer than five minutes into thirty-two seconds of rail', () => {
    expect(GAP_THRESHOLD_MS).toBe(300_000)
    expect(GAP_WIDTH_MS).toBe(32_000)
    expect(displayDuration(0)).toBe(0)
    expect(displayDuration(-50)).toBe(0)
    expect(displayDuration(seconds(299))).toBe(seconds(299))
    expect(displayDuration(seconds(300))).toBe(seconds(300))
    expect(displayDuration(seconds(301))).toBe(32_000)
    expect(displayDuration(seconds(3600))).toBe(32_000)
  })

  it('keeps a moment between the oldest and the newest of the library', () => {
    expect(clampTimelineDate(50, 0, 100)).toBe(50)
    expect(clampTimelineDate(-50, 0, 100)).toBe(0)
    expect(clampTimelineDate(500, 0, 100)).toBe(100)
    expect(clampTimelineDate(50, undefined, undefined)).toBe(50)
    expect(clampTimelineDate(500, undefined, 100)).toBe(100)
  })

  it('lays entries on the rail in time order with every long silence folded', () => {
    // Reprise TimelineNavigationTests.testLongRecordingGapMovesDirectlyToAdjacentSession.
    const axis = new TimelineAxis([0, 32_760, 30, 32_730].map(at))
    expect(axis.positions).toEqual([0, 30_000, 62_000, 92_000])
    expect(axis.gapIndices).toEqual([2])
    expect(axis.extent).toBe(92_000)
    expect(axis.entries.map((entry) => entry.timestamp)).toEqual([0, 30_000, 32_730_000, 32_760_000])
  })

  it('orders entries with the same time by id and keeps an empty axis harmless', () => {
    const axis = new TimelineAxis([screen('b', 1_000), screen('a', 1_000), screen('c', 0)])
    expect(axis.entries.map((entry) => entry.id)).toEqual(['c', 'a', 'b'])
    expect(axis.positions).toEqual([0, 1_000, 1_000])
    const empty = new TimelineAxis([])
    expect(empty.extent).toBe(0)
    expect(empty.positionOf(123)).toBe(0)
    expect(empty.dateAt(0)).toBeUndefined()
    expect(empty.moving(123, 4_000)).toBe(4_123)
  })

  it('maps a moment to its position and back, in proportion to recorded time across a silence', () => {
    // 0, 10, 20, then a 480 s silence folded to 32 s, then 500 and 510.
    const axis = new TimelineAxis([0, 10, 20, 500, 510].map(at))
    expect(axis.positions).toEqual([0, 10_000, 20_000, 52_000, 62_000])
    expect(axis.gapIndices).toEqual([3])
    // Inside recorded time the position follows the time.
    expect(axis.positionOf(15_000)).toBe(15_000)
    expect(axis.dateAt(15_000)).toBe(15_000)
    // Across the folded silence the middle of the rail is halfway through the folding.
    expect(axis.positionOf(260_000)).toBe(36_000)
    expect(axis.positionOf(500_000)).toBe(52_000)
    expect(axis.positionOf(505_000)).toBe(57_000)
    // A position inside the folded silence gives the nearer end, or the one the move heads to.
    expect(axis.dateAt(30_000)).toBe(20_000)
    expect(axis.dateAt(45_000)).toBe(500_000)
    expect(axis.dateAt(36_000)).toBe(500_000)
    expect(axis.dateAt(36_000, -1)).toBe(20_000)
    expect(axis.dateAt(36_000, 1)).toBe(500_000)
    // Exact positions give their own moment.
    expect(axis.dateAt(0)).toBe(0)
    expect(axis.dateAt(20_000)).toBe(20_000)
    expect(axis.dateAt(52_000)).toBe(500_000)
    expect(axis.dateAt(62_000)).toBe(510_000)
    // Before the first and after the last the rail goes on at four seconds a point.
    expect(axis.positionOf(-5_000)).toBe(-5_000)
    expect(axis.dateAt(-5_000)).toBe(-5_000)
    expect(axis.positionOf(518_000)).toBe(70_000)
    expect(axis.dateAt(70_000)).toBe(518_000)
  })

  it('moves along the rail and snaps through a folded silence to the next recorded moment', () => {
    const axis = new TimelineAxis([0, 30, 32_730, 32_760].map(at))
    expect(axis.moving(seconds(32_730), -MS_PER_POINT)).toBe(seconds(30))
    expect(axis.moving(seconds(30), MS_PER_POINT)).toBe(seconds(32_730))
    expect(axis.moving(seconds(32_760), -80_000)).toBe(seconds(12))
    expect(axis.moving(seconds(10), 0)).toBe(seconds(10))
    // Outside the entries it moves by the offset itself.
    expect(axis.moving(seconds(32_760), 40_000)).toBe(seconds(32_800))
  })

  it('reverses at the bounds of sparse frames and finds either side in logarithmic time', () => {
    // Reprise TimelineNavigationTests.testCursorAccumulatesAcrossSparseFramesAndReversesAtBounds: the move itself.
    const sparse = new TimelineAxis([at(0), at(200)])
    let date = seconds(200), chosen = 'f200'
    const move = (pixels: number) => {
      const axisResult = sparse.moving(date, scrollOffset(0, pixels, true))
      date = clampTimelineDate(axisResult, seconds(0), seconds(200))
      chosen = sparse.entries[nearestFrame(sparse.entries.map(({ timestamp }) => ({ at: timestamp })), date)]!.id
    }
    for (let i = 0; i < 6; i++) move(-5)
    expect(date).toBe(seconds(80))
    expect(chosen).toBe('f0')
    move(-10_000)
    expect(date).toBe(0)
    expect(chosen).toBe('f0')
    move(2.5)
    expect(date).toBe(seconds(10))
    move(10_000)
    expect(date).toBe(seconds(200))
    move(-2.5)
    expect(date).toBe(seconds(190))
    expect(chosen).toBe('f200')

    // A hundred thousand entries still answer both ways exactly.
    const many = Array.from({ length: 120_000 }, (_, i) => screen('m' + i, i * 10_000))
    const big = new TimelineAxis(many)
    expect(big.positionOf(60_000 * 10_000 + 5_000)).toBe(60_000 * 10_000 + 5_000)
    expect(big.dateAt(big.positionOf(119_999 * 10_000))).toBe(119_999 * 10_000)
    expect(big.dateAt(100_000 * 10_000)).toBe(100_000 * 10_000)
  })

  it('turns a capture into a screen entry', () => {
    expect(entryOfCapture({ id: 'f1', at: 1_000, app: 'Safari', bundleId: 'com.apple.Safari' })).toEqual({
      id: 'f1', timestamp: 1_000, appName: 'Safari', bundleID: 'com.apple.Safari', kind: 'screen',
    })
    expect(entryOfCapture({ id: 'f2', at: 2_000, app: 'Notes' }).bundleID).toBe('')
    expect(timelineEntry({ id: 'm', timestamp: 0, kind: 'meeting', audioDurationMs: 0 }).audioDurationMs).toBeUndefined()
    expect(timelineEntry({ id: 'm', timestamp: 0, kind: 'meeting', audioDurationMs: Number.NaN }).audioDurationMs).toBeUndefined()
    expect(timelineEntry({ id: 'm', timestamp: 0, kind: 'meeting', audioDurationMs: -5 }).audioDurationMs).toBeUndefined()
    expect(timelineEntry({ id: 'm', timestamp: 0, kind: 'meeting', audioDurationMs: 12_000 }).audioDurationMs).toBe(12_000)
  })
})

describe('app runs on the rail (Reprise TimelineSegment.make)', () => {
  it('keeps a recording duration and identity apart from screen captures', () => {
    // Reprise TimelineSegmentTests.testAudioKeepsDurationAndSeparateIdentityAcrossScreenCaptures.
    const start = seconds(1_000)
    const entries = [meeting('audio', start, seconds(120)), meeting('audio-2', start + seconds(120), seconds(30)), screen('screen', start + seconds(3), 'App')]
    const segments = buildTimelineSegments(entries, seconds(3))
    const audio = segments.filter((segment) => segment.kind === 'meeting')
    expect(audio.map((segment) => segment.id)).toEqual(['audio', 'audio-2'])
    expect(audio[0]!.end - audio[0]!.start).toBe(seconds(120))
    expect(audio[1]!.end - audio[1]!.start).toBe(seconds(30))
    expect(segments.map((segment) => segment.id)).toEqual(['audio', 'screen', 'audio-2'])
  })

  it('merges app runs but not idle gaps or different apps', () => {
    // Reprise TimelineSegmentTests.testAppRunsMergeButIdleGapsAndDifferentAppsDoNot.
    const origin = seconds(1_000)
    const moment = (id: string, offset: number, bundle: string) => screen(id, origin + seconds(offset), bundle, bundle)
    const segments = buildTimelineSegments([moment('d', 900, 'A'), moment('c', 6, 'B'), moment('b', 3, 'A'), moment('a', 0, 'A')], seconds(3))
    expect(segments.map((segment) => segment.id)).toEqual(['a', 'c', 'd'])
    expect(segments[0]!.end - origin).toBe(seconds(6))
    expect(segments[1]!.end - origin).toBe(seconds(9))
    expect(segments[2]!.end - origin).toBe(seconds(903))
  })

  it('ends a run a capture interval past its last capture and clamps that interval to 3 to 60 seconds', () => {
    const entries = [screen('a', 0, 'A'), screen('b', seconds(1), 'A')]
    expect(buildTimelineSegments(entries, seconds(1))[0]!.end).toBe(seconds(1) + 3_000)
    expect(buildTimelineSegments(entries, seconds(120))[0]!.end).toBe(seconds(1) + 60_000)
    expect(buildTimelineSegments(entries, seconds(10))[0]!.end).toBe(seconds(1) + 10_000)
    expect(buildTimelineSegments(entries, Number.NaN)[0]!.end).toBe(seconds(1) + 3_000)
  })

  it('a different window kind or app name starts a new run, and a recording without a length gets the interval', () => {
    const entries = [screen('a', 0, 'A', 'same'), timelineEntry({ id: 'b', timestamp: 1_000, appName: 'A', bundleID: 'same', kind: 'other' }), screen('c', 2_000, 'A', 'same')]
    expect(buildTimelineSegments(entries, seconds(3)).map((segment) => segment.id)).toEqual(['a', 'b', 'c'])
    const noLength = buildTimelineSegments([meeting('m', 0)], seconds(5))[0]!
    expect(noLength.end).toBe(5_000)
    const endless = buildTimelineSegments([meeting('m', 0, Number.POSITIVE_INFINITY)], seconds(5))[0]!
    expect(endless.end).toBe(5_000)
  })
})

describe('the rail layout (Reprise MemoryTimeRail)', () => {
  it('marks every five minutes with its time and hides ticks inside a folded silence', () => {
    expect(TICK_MS).toBe(300_000)
    // A capture every 30 seconds over twenty minutes: recorded time without a fold.
    const axis = new TimelineAxis(Array.from({ length: 41 }, (_, i) => screen('s' + i, seconds(30 * i))))
    expect(axis.extent).toBe(seconds(1200))
    expect(railTicks(axis, seconds(600), 600)).toEqual([
      { position: 0, at: 0, x: 150 },
      { position: 300_000, at: 300_000, x: 225 },
      { position: 600_000, at: seconds(600), x: 300 },
      { position: 900_000, at: 900_000, x: 375 },
      { position: 1_200_000, at: seconds(1200), x: 450 },
    ])
    // 30 s, then a 30 min silence folded to 32 s, then 30 s: only the first moment has a tick.
    const folded = new TimelineAxis([screen('a', 0), screen('b', seconds(30)), screen('c', seconds(1830)), screen('d', seconds(1860))])
    expect(folded.positions).toEqual([0, 30_000, 62_000, 92_000])
    const ticks = railTicks(folded, seconds(1830), 600)
    expect(ticks).toHaveLength(1)
    expect(ticks[0]).toEqual({ position: 0, at: 0, x: 284.5 })
  })

  it('draws one bar per app run, wider runs wider, and only what the rail shows', () => {
    const entries = [screen('a', 0, 'A'), screen('b', seconds(10), 'A'), screen('c', seconds(20), 'A'), screen('d', seconds(30), 'B')]
    const axis = new TimelineAxis(entries)
    const segments = buildTimelineSegments(entries, seconds(3))
    const bars = railSegments(axis, segments, seconds(20), 600)
    expect(bars.map((bar) => ({ id: bar.segment.id, width: bar.width, selected: bar.selected }))).toEqual([
      { id: 'a', width: 6.5, selected: true },
      { id: 'd', width: 3, selected: false },
    ])
    expect(bars[0]!.x).toBe(295)
    expect(bars[1]!.x).toBe(302.5)
    // Recording segments never draw as app bars.
    expect(railSegments(axis, buildTimelineSegments([meeting('m', seconds(10), seconds(5))], seconds(3)), seconds(20), 600)).toEqual([])
    // A run far behind the rail is left out.
    expect(railSegments(axis, segments, seconds(20) + 10_000_000, 600)).toEqual([])
  })

  it('marks the middle of every folded silence that the rail shows', () => {
    const axis = new TimelineAxis([screen('a', 0), screen('b', seconds(30)), screen('c', seconds(1830)), screen('d', seconds(1860))])
    expect(railGaps(axis, seconds(1830), 600)).toEqual([{ position: 46_000, x: 296, ms: seconds(1800) }])
    expect(railGaps(axis, 0, 600)).toEqual([{ position: 46_000, x: 311.5, ms: seconds(1800) }])
    // Out of sight, out of the rail.
    expect(railGaps(axis, seconds(1860), 20)).toEqual([])
  })

  it('marks every pause that has a reason, also one too short to be folded', () => {
    const axis = new TimelineAxis([screen('a', 0), screen('b', seconds(30)), screen('c', seconds(90)), screen('d', seconds(1890)), screen('e', seconds(1920))])
    const short = { from: seconds(40), until: seconds(80), reason: 'paused' as const }, long = { from: seconds(100), until: seconds(1880), reason: 'incognito' as const }
    expect(railGaps(axis, seconds(60), 600, [short, long])).toEqual([
      // The long one is folded, and is one mark.
      { position: 106_000, x: 311.5, ms: seconds(1800), pause: long },
      { position: 60_000, x: 300, ms: seconds(40), pause: short },
    ])
    // One that goes on, or that was before the oldest capture, has nothing on its other side.
    expect(railGaps(axis, seconds(60), 600, [{ from: seconds(1930) }, { from: -5_000, until: -1_000 }])).toHaveLength(1)
  })

  it('needs a wider overview only where there is more, as soon as the rail comes near to the end of what it knows', () => {
    // Six captures five minutes apart, and a rail that shows ten minutes to either side.
    const axis = new TimelineAxis([0, 300, 600, 900, 1200, 1500].map(at)), halfSpan = seconds(600)
    const wants = (moment: number, ends: { older: boolean; newer: boolean }) => needsTimelineOverview(axis, seconds(moment), halfSpan, ends)
    expect([wants(900, { older: true, newer: false }), wants(950, { older: true, newer: false })]).toEqual([true, false])
    expect([wants(600, { older: false, newer: true }), wants(550, { older: false, newer: true })]).toEqual([true, false])
    expect([0, 750, 1500].some((moment) => wants(moment, { older: false, newer: false }))).toBe(false)
  })

  it('places app badges in the middle of a bar, inside the rail and at least 28 points apart', () => {
    const layout = (id: string, x: number, width: number) => ({
      segment: { id, start: 0, end: 1, appName: 'A', bundleID: 'A', kind: 'screen' }, start: 0, end: 0, x, width, selected: false,
    })
    expect(RAIL_ICON_SPACING_PX).toBe(28)
    expect(railIcons([layout('a', 0, 10), layout('b', 100, 10), layout('c', 110, 10), layout('d', 595, 10)], 600)).toEqual([
      { segment: layout('a', 0, 10).segment, x: 12 },
      { segment: layout('b', 100, 10).segment, x: 105 },
      { segment: layout('d', 595, 10).segment, x: 588 },
    ])
  })

  it('gives a recording a lane over its whole time, at least 28 wide, clipped to the rail', () => {
    const entries = [screen('a', 0), meeting('m', seconds(10), seconds(60)), screen('b', seconds(30)), screen('c', seconds(90))]
    const axis = new TimelineAxis(entries)
    const segments = buildTimelineSegments(entries, seconds(3))
    expect(railRecordings(axis, segments, seconds(30), 600)).toEqual([{ segment: segments.find((segment) => segment.kind === 'meeting')!, left: 281, right: 310 }])
    // A recording of no length still has a lane to click.
    const short = new TimelineAxis([screen('a', 0), meeting('m', seconds(50), 250)])
    expect(railRecordings(short, buildTimelineSegments(short.entries, seconds(3)), seconds(30), 600).map(({ left, right }) => [left, right])).toEqual([[291, 319]])
    // One far away is left out; one that starts just off the left edge shows its end.
    const continuous = [meeting('m', 0, 1_000), ...Array.from({ length: 42 }, (_, i) => screen('s' + i, 1_000 + i * seconds(250)))]
    const far = new TimelineAxis(continuous)
    expect(railRecordings(far, buildTimelineSegments(far.entries, seconds(3)), 1_000 + 41 * seconds(250), 600)).toEqual([])
    const edge = new TimelineAxis([screen('a', 0), meeting('m', seconds(299), seconds(30)), screen('b', seconds(300))])
    const lane = railRecordings(edge, buildTimelineSegments(edge.entries, seconds(3)), 1_519_000, 600)[0]!
    expect(lane.left).toBe(0)
    expect(lane.right).toBe(9)
  })

  it('half of the rail span follows its width, never below 320 points', () => {
    expect(halfSpanForWidth(2000)).toBe(4_000_000)
    expect(halfSpanForWidth(600)).toBe(1_200_000)
    expect(halfSpanForWidth(100)).toBe(640_000)
  })
})
