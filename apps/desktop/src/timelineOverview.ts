import { useEffect, useMemo, useRef, useState } from 'react'
import { thinned, type TimelineOverview, type TimelineWindow } from '../../../packages/core/src/timeline/timeline'
import { clampTimelineDate, entryOfCapture, halfSpanForWidth, needsTimelineOverview, OVERVIEW_EXTRA_MS, TimelineAxis } from './repriseTimelineMath'
import { useApi } from './workspace'

const NOTHING: TimelineOverview = { captures: [], older: false, newer: false }

/** What tells the rail of a moment: the part of the history that is loaded, the overview, or both where they meet. */
export function railSource({ frames }: TimelineWindow, overview: TimelineOverview | undefined, at: number): 'history' | 'overview' | 'both' {
  const first = frames[0], last = frames.at(-1), from = overview?.captures[0], until = overview?.captures.at(-1)
  if (!first || !last || !from || !until) return 'history'
  if (from.at <= last.at && until.at >= first.at) return 'both'
  return at >= from.at && at <= until.at ? 'overview' : 'history'
}

/** The loaded part knows every capture of its time, and the overview what comes before and after it. */
export function joinRail(history: TimelineWindow, overview: TimelineOverview): TimelineOverview {
  const first = history.frames[0]!, last = history.frames.at(-1)!
  const before = overview.captures.filter(({ at }) => at < first.at), after = overview.captures.filter(({ at }) => at > last.at)
  const pauses = [...new Map([...overview.pauses ?? [], ...history.pauses ?? []].map(pause => [pause.from, pause])).values()]
  return { captures: [...before, ...history.frames, ...after], older: (before.length ? overview : history).older, newer: (after.length ? overview : history).newer, pauses }
}

/**
 * The rail of the Timeline around a moment. It reaches much further than the captures that are loaded with their texts, so it asks
 * for a light overview as soon as it comes near to the end of what it knows (Reprise `refreshTimelineOverview`).
 */
export function useTimelineOverview(history: TimelineWindow | undefined, at: number, width: number) {
  const api = useApi()
  const [overview, setOverview] = useState<TimelineOverview>()
  const source = history && railSource(history, overview, at)
  const rail = useMemo(() => {
    const all = !history ? NOTHING : source === 'both' ? joinRail(history, overview!) : source === 'overview' ? overview! : { ...history, captures: history.frames }
    return { ...all, captures: thinned(all.captures) }
  }, [history, overview, source])
  const axis = useMemo(() => new TimelineAxis(rail.captures.map(entryOfCapture)), [rail])

  const halfSpan = halfSpanForWidth(width)
  const wanted = axis.entries.length > 0 && needsTimelineOverview(axis, at, halfSpan, rail)
  /** What is being read, or was read last: the same is not asked for twice. */
  const asked = useRef<string>(undefined), reading = useRef(false)
  useEffect(() => {
    const ask = JSON.stringify([at, halfSpan])
    if (!wanted || reading.current || asked.current === ask) return
    asked.current = ask
    reading.current = true
    // Without it the rail shows the captures that are loaded.
    void api.timelineOverview({ around: at, span: halfSpan + OVERVIEW_EXTRA_MS }).catch(() => undefined).then(next => {
      reading.current = false
      if (next) setOverview(next)
    })
  }, [api, at, halfSpan, wanted, rail])

  /** Keeps a moment on the rail. Where there is more than the rail knows, it may go past its end. */
  const within = (moment: number) => clampTimelineDate(moment, rail.older ? undefined : axis.entries[0]?.timestamp, rail.newer ? undefined : axis.entries.at(-1)?.timestamp)
  return { ...rail, axis, within }
}
