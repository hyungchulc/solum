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
 * anything first. Without an answer all parts are there, and nothing can be changed. As in the sidebar, a change counts once solumd has it.
 */
export function useFirstScreenLayout() {
  const api = useApi()
  const [state, setState] = useState<State>({ status: 'loading' }), current = useRef<AbortController>(undefined)
  const ask = useCallback(async (status: State['status'], to: (signal: AbortSignal) => Promise<{ layout: unknown }>, sent?: DashboardLayout) => {
    current.current?.abort()
    const mine = current.current = new AbortController()
    setState(old => ({ ...old, status }))
    try {
      const saved = readDashboardLayout((await to(mine.signal)).layout)
      if (sent && serializeDashboardLayout(saved) !== serializeDashboardLayout(sent)) throw new Error('unverified layout')
      if (mine.signal.aborted) return false
      setState({ layout: completeDashboardLayout(saved), status: 'ready' })
      return true
    } catch {
      if (!mine.signal.aborted) setState(({ layout }) => ({ layout: layout ?? createDefaultDashboardLayout(), status: 'unverified' }))
      return false
    }
  }, [])
  const reload = useCallback(() => ask('loading', signal => api.dashboardLayout(signal)), [api, ask])
  useEffect(() => { void reload(); return () => current.current?.abort() }, [reload])
  const { status } = state
  const save = useCallback(async (layout: DashboardLayout) => status === 'ready' && ask('saving', signal => api.saveDashboardLayout(layout, signal), layout), [api, ask, status])
  const reset = useCallback(async () => status === 'ready' && ask('saving', signal => api.resetDashboardLayout(signal), createDefaultDashboardLayout()), [api, ask, status])
  return { ...state, reload, save, reset }
}
export type FirstScreenArrangement = ReturnType<typeof useFirstScreenLayout>
