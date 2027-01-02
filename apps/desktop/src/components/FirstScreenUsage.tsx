import { useEffect, useState } from 'react'
import type { QuotaStatus } from '../../../../packages/core/src/models/quotaStatus'
import type { Bootstrap, UsageReport } from '../api'
import { groupUsage } from '../../../../packages/core/src/widgets/usage'
import { UsageSummary } from './WidgetUsage'
import { useI18n } from '../i18n'
import { useApi } from '../workspace'
import { CompactUsage } from './CompactUsage'
import { dayKey } from './ui'

const LOOK_MS = 60_000
/** What the last seven days held, from the daily totals that Solum has counted itself. */
function weekOf(daily: UsageReport['daily'], today = new Date()) {
  const from = dayKey(new Date(today.getFullYear(), today.getMonth(), today.getDate() - 6))
  const until = dayKey(today)
  const rows = daily.filter(({ date }) => date >= from && date <= until).map(row => ({ ...row, day: row.date }))
  return groupUsage(rows, 'last_7_days', 'total').total
}

/**
 * The Usage card of the first screen: the week that the sidebar does not show, and the same remaining quotas as the
 * sidebar, drawn without a card of its own inside the card.
 */
export function FirstScreenUsage({ data, live, open }: { data: Bootstrap; live?: QuotaStatus[]; open: () => void }) {
  const { t } = useI18n(), api = useApi()
  const [week, setWeek] = useState<ReturnType<typeof weekOf>>()
  useEffect(() => {
    let alive = true
    const controller = new AbortController()
    const look = async () => {
      if (document.visibilityState === 'hidden') return
      try { const report = await api.usage(controller.signal); if (alive) setWeek(weekOf(report.daily)) } catch { /* The week is extra; the quotas of the sidebar stay. */ }
    }
    void look()
    const timer = setInterval(() => void look(), LOOK_MS)
    return () => { alive = false; controller.abort(); clearInterval(timer) }
  }, [api, data.recordsRevision, data.workspaceKey])
  return <>
    {week && <div className="first-week">
      <h4>{t('Last 7 days')}</h4>
      <UsageSummary total={week} marked={data.settings.usage.showEstimatedBadges}/>
    </div>}
    <CompactUsage data={data} live={live} current={false} open={open}/>
  </>
}
