import { useEffect, useRef, useState } from 'react'
import type { SchedulerJob, SchedulerRunRecord } from '../../../packages/core/src/types'

const TICK = 10_000
/** At once, then after 10 s, 20 s, 40 s and so on, a little more than 20 minutes in all. A run that takes longer shows with a later refresh. */
export const ASKS = 8

/** What is due and not seen as run yet. solumd names the next time as soon as one has passed, so that says nothing about the run. */
export class DueRuns {
  private readonly due = new Map<string, number>()
  private asked = 0
  private nextAsk = 0
  private busy = false

  /** Asks again when it is time to, one request at a time. */
  check(now: number, nextRuns: Record<string, string>, jobs: readonly SchedulerJob[], runs: readonly SchedulerRunRecord[], refresh: () => Promise<unknown>) {
    const ran = (id: string, at: number) => runs.some(run => run.jobId === id && Date.parse(run.startedAt) >= at)
    for (const [id, time] of Object.entries(nextRuns)) {
      const at = Date.parse(time)
      if (at > now || this.due.get(id) === at || ran(id, at)) continue
      this.due.set(id, at)
      this.asked = 0; this.nextAsk = now
    }
    for (const [id, at] of this.due) if (!jobs.some(job => job.id === id && job.enabled) || ran(id, at)) this.due.delete(id)
    if (!this.due.size || this.busy || this.asked >= ASKS || now < this.nextAsk) return
    this.busy = true
    this.nextAsk = now + TICK * 2 ** this.asked++
    void refresh().catch(() => {}).finally(() => { this.busy = false })
  }
}

/** The time for a countdown. Runs that have come due are asked for until they are there. */
export function useClock(nextRuns: Record<string, string>, jobs: readonly SchedulerJob[], runs: readonly SchedulerRunRecord[], refresh: () => Promise<unknown>): number {
  const [now, setNow] = useState(Date.now)
  const latest = useRef({ nextRuns, jobs, runs, refresh })
  latest.current = { nextRuns, jobs, runs, refresh }
  const due = useRef<DueRuns>(undefined)
  useEffect(() => {
    due.current = new DueRuns()
    const timer = setInterval(() => {
      const at = Date.now(), { nextRuns, jobs, runs, refresh } = latest.current
      setNow(at)
      due.current!.check(at, nextRuns, jobs, runs, refresh)
    }, TICK)
    return () => clearInterval(timer)
  }, [])
  return now
}
