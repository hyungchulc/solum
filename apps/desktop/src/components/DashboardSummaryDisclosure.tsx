import { useCallback, useState, type ReactNode } from 'react'
import { useI18n } from '../i18n'
import { useApi } from '../workspace'
import { DashboardSummaryCards } from './DashboardSummaryCards'
import { Disclosure } from './ui'

/** No periodic/background calls. A visible, explicitly opened disclosure owns the workspace-bound read. */
export function DashboardSummaryDisclosure({ workspaceKey }: { workspaceKey: string }) {
  const { t } = useI18n()
  const api = useApi()
  const [open, setOpen] = useState(false)
  const load = useCallback((signal?: AbortSignal) => api.dashboardSummary(signal), [api])
  return <Disclosure title={t('Workspace summary')} onOpen={setOpen}>
    {open && <DashboardSummaryCards key={workspaceKey} workspaceKey={workspaceKey} loadSummary={load} includeConnections={false}/>}
  </Disclosure>
}

/** In a narrow window, the hidden inspector cannot be the only route to its dashboard. */
export function HomeDashboardFallback({ workspaceKey, children }: { workspaceKey: string; children: ReactNode }) {
  const {t}=useI18n()
  const [open,setOpen]=useState(false)
  return <div className="px-6 pb-4"><Disclosure title={t('Live Dashboard')} onOpen={setOpen}>
    {children}
    {open && <DashboardSummaryDisclosure key={workspaceKey} workspaceKey={workspaceKey}/>}
  </Disclosure></div>
}
