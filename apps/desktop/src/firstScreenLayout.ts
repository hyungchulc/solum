import { useCallback, useEffect, useRef, useState } from 'react'
import { completeDashboardLayout, createDefaultDashboardLayout, readDashboardLayout, serializeDashboardLayout, type DashboardLayout } from '../../../packages/core/src/settings/dashboardLayout'
import { useApi } from './workspace'

/** Whether the parts are in the order of the start, with the user's own widgets behind them, and none is hidden. The rest of a layout is not arranged here. */
export const isFirstArrangement = ({ cards, narrowOrder }: DashboardLayout) => {
  if (narrowOrder?.some((id, index) => id !== cards[index]?.id)) return false
  const first = createDefaultDashboardLayout().cards
  return JSON.stringify(cards.slice(0, first.length)) === JSON.stringify(first) && cards.slice(first.length).every(card => card.kind === 'widget' && !card.hidden)
}

type State = { layout?: DashboardLayout; status: 'loading' | 'ready' | 'saving' | 'unverified' }

/**
 * How the first screen of this workspace is arranged. Until solumd has answered there is no layout, so that a hidden part does not load
 * anything first. Without an answer all parts are there, and nothing can be changed.
 *
 * A change is on the screen at once. When solumd does not take it, what it had before is there again.
 */
export function useFirstScreenLayout() {
  const api = useApi()
  const [state, setState] = useState<State>({ status: 'loading' })
  const reading = useRef<AbortController>(undefined), open = useRef(false), kept = useRef<DashboardLayout>(undefined)
  /** The newest change, and the one that is on its way. */
  const newest = useRef<DashboardLayout>(undefined), sending = useRef<Promise<unknown>>(undefined)
  const reload = useCallback(async () => {
    reading.current?.abort()
    const { signal } = reading.current = new AbortController()
    open.current = false
    setState(old => ({ ...old, status: 'loading' }))
    try {
      const layout = completeDashboardLayout(readDashboardLayout((await api.dashboardLayout(signal)).layout))
      if (signal.aborted) return false
      open.current = true; kept.current = layout
      setState({ layout, status: 'ready' })
      return true
    } catch {
      if (!signal.aborted) setState(({ layout }) => ({ layout: layout ?? createDefaultDashboardLayout(), status: 'unverified' }))
      return false
    }
  }, [api])
  useEffect(() => { void reload(); return () => reading.current?.abort() }, [reload])
  const change = useCallback(async (layout: DashboardLayout, send: () => Promise<{ layout: unknown }>) => {
    if (!open.current) return false
    const { signal } = reading.current!
    newest.current = layout
    setState({ layout: completeDashboardLayout(layout), status: 'saving' })
    // One at a time, so that they arrive in order. Of those that wait only the last one goes, because it has the others in it.
    while (sending.current) await sending.current
    if (newest.current !== layout) return open.current
    const answer = send()
    sending.current = answer.catch(() => undefined)
    try {
      const saved = readDashboardLayout((await answer).layout)
      if (serializeDashboardLayout(saved) !== serializeDashboardLayout(layout)) throw new Error('unverified layout')
      if (signal.aborted) return true
      kept.current = completeDashboardLayout(saved)
      if (newest.current === layout) setState({ layout: kept.current, status: 'ready' })
      return true
    } catch {
      if (signal.aborted) return false
      open.current = false; newest.current = undefined
      setState({ layout: kept.current, status: 'unverified' })
      return false
    } finally { sending.current = undefined }
  }, [])
  const save = useCallback((layout: DashboardLayout) => change(layout, () => api.saveDashboardLayout(layout)), [api, change])
  const reset = useCallback(() => change(createDefaultDashboardLayout(), () => api.resetDashboardLayout()), [api, change])
  return { ...state, reload, save, reset }
}
export type FirstScreenArrangement = ReturnType<typeof useFirstScreenLayout>
