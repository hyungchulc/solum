import type { QuotaRow, QuotaStatus } from '../../../../packages/core/src/models/quotaStatus'
import { BarChart3 } from 'lucide-react'
import { useEffect, useState } from 'react'
import { LIMIT_NAMES, LIMIT_READING_FRESH_MS, LIMIT_WINDOW_MS } from '../../../../packages/core/src/models/limits'
import type { Bootstrap, ModelLimit } from '../api'
import { formatMoment, formatNumber, useI18n } from '../i18n'
import { ago } from '../limits'
import { counted, countedName } from '../modelChoice'
import { useQuotaPreview } from './useQuotaPreview'
import { groupLabel, quotaGroups,quotaPercent,quotaGroupName,withoutQuota } from '../quotaPresentation'

/** A missing, reset or stale reading is not a current quota. Never infer utilization from a limit error. */
export function compactQuotaState(limit: ModelLimit, now: number): { kind: 'remaining'; percent: number } | { kind: 'reset' | 'stale' | 'reached' | 'unknown' } {
  const at = Date.parse(limit.at), age = now - at
  const reset = limit.resetsAt === undefined ? undefined : Date.parse(limit.resetsAt)
  const length = limit.window && LIMIT_WINDOW_MS[limit.window]
  if (limit.over || (reset !== undefined && Number.isFinite(reset) && reset <= now) ||
    (reset === undefined && length !== undefined && age >= length)) return { kind: 'reset' }
  if (!Number.isFinite(age) || age < 0 || age >= LIMIT_READING_FRESH_MS || (reset !== undefined && !Number.isFinite(reset))) return { kind: 'stale' }
  if (limit.reached) return { kind: 'reached' }
  const used = limit.usedPct
  if (typeof used !== 'number' || !Number.isFinite(used) || used < 0 || used > 100) return { kind: 'unknown' }
  if (used === 100) return { kind: 'reached' }
  return { kind: 'remaining', percent: 100 - used }
}

/** The limit that is used up first, which is the one that a small card shows. */
const leastLeft = (windows: readonly QuotaRow[], now: number) => {
  const left = windows.map(limit => { const state = compactQuotaState(limit, now); return state.kind === 'remaining' ? state.percent : state.kind === 'reached' ? 0 : Infinity })
  return windows[left.indexOf(Math.min(...left))]
}

/** A new explicit check that cannot verify its account or a supported quota must not revive an earlier account's numbers.
 * Of a check and what solumd holds since, the newest number of a window counts, as it does for the order of Quota. */
export function quotaReadings(stored: QuotaRow[], status?: QuotaStatus): QuotaRow[] {
  if (!status) return stored
  if (status.signedIn !== true) return []
  // Before that, somebody else was signed in.
  if (!status.readings.length) return status.supported ? [] : stored.filter(({ at }) => !status.since || at >= status.since)
  return status.readings.map(row => !row.group && stored.find(({ window, at, usedPct, reached }) => window === row.window && at > row.at && (usedPct !== undefined || reached)) || row)
}

/** Show only actual readings for installed providers, in the user's preference order. An installed CLI is not necessarily signed in. */
const MAX_PREVIEW_LINES = 6;

function quotaProviders(data: Bootstrap, live?:QuotaStatus[]) {
  const priority = data.settings.models.providerPriority
  const rank = (id: string) => { const i = priority.indexOf(id); return i < 0 ? priority.length : i }
  const windows = Object.keys(LIMIT_NAMES)
  return counted(data.models).filter(model => model.kind === 'cli' && model.available)
    .map(model => ({ model, status:live?.find(x=>x.model===model.id), activity: data.providerActivity?.find(item=>item.model===model.id && Number.isFinite(Date.parse(item.at))), windows: (data.limits ?? []).filter(limit => limit.model === model.id && (!limit.window || Object.hasOwn(LIMIT_NAMES, limit.window)))
      .sort((a,b) => windows.indexOf(a.window ?? '') - windows.indexOf(b.window ?? '')) }))
    .map(item => ({ ...item, windows: quotaReadings(item.windows as QuotaRow[], item.status) }))
    .filter(({ windows, activity, status, model }) => (status ? status.signedIn : model.signedIn)!==false && (windows.length || activity || (status ? status.signedIn : model.signedIn)===true))
    .sort((a,b) => rank(a.model.id) - rank(b.model.id))
}

export function CompactUsage({ data, live, current, open }: { data: Bootstrap; live?:QuotaStatus[]; current: boolean; open: () => void }) {
  const { t, locale } = useI18n()
  const show = data.settings.usage.showCompactIndicator
  const all = show ? quotaProviders(data,live) : []
  // Keep full window groups together and the footer small; what is left out is counted below them and available in Usage.
  let lines = 0
  const listed = all.filter(({windows}) => (lines += Math.max(1, windows.length)) <= MAX_PREVIEW_LINES)
  const [dock, fit] = useQuotaPreview(all.length > listed.length)
  let room = fit, more = all.length - listed.length
  const providers = listed.map(item => {
    const groups = quotaGroups(item.windows), parts = Math.max(1, groups.length), shown = Math.min(parts, room)
    room -= shown
    more += shown ? parts - shown : 1
    return { ...item, groups, shown, least: leastLeft(item.windows, Date.now()) }
  })
  const [, tick] = useState(0)
  // Update local age/reset display even when no new answer has arrived. No polling of a provider or the daemon.
  useEffect(() => {
    if (!providers.length) return
    const timer = setInterval(() => tick(value => value + 1), 30_000)
    return () => clearInterval(timer)
  }, [providers.length])
  const now = Date.now()
  return <div className="usage-dock" ref={dock}><button type="button" className="compact-usage" aria-current={current ? 'page' : undefined} onClick={open}>
    <span className="compact-usage-heading"><BarChart3 aria-hidden="true"/>{t('Usage')}</span>
    {show && (providers.length ? <span className="compact-quota-list">{providers.map(({ model, windows, activity, status, groups, shown, least }) => <span className="compact-quota-provider" key={model.id} data-left-out={!shown || undefined}>
      <span className="compact-quota-name">{countedName(data.models,model.id,t)}</span>
      {status?.failed && windows.length>0 && <small className="compact-quota-reset">{t('The check failed')} · {t('Reported {ago}.',{ago:ago(locale,status.at,now)})}</small>}
      {!windows.length && <span className="compact-quota-line" title={activity ? t('Last activity {ago}.',{ago:ago(locale, activity.at, now)}) : undefined}><span>{t(withoutQuota(status))}</span></span>}
      {groups.map((group,index)=><span className="compact-quota-group" key={group.name??''} data-left-out={index>=shown || undefined}>{group.name&&<span className="compact-quota-group-name" title={quotaGroupName(locale,group.name,group.title)}>{groupLabel(group.name,group.title).short}</span>}{group.windows.map(limit => {
        const state = compactQuotaState(limit, now)
        const name = limit.window ? t(LIMIT_NAMES[limit.window]) : t('Limit')
        const amount=state.kind==='remaining'?quotaPercent(locale,state.percent):undefined
        const text = amount ? amount.compact
          : state.kind === 'reset' ? t('Started over since') : state.kind === 'stale' ? t('Report is stale')
          : state.kind === 'reached' ? t('Limit reached') : t('Not reported')
        const detail = [amount?.text, limit.group&&quotaGroupName(locale,limit.group,group.title), Number.isFinite(Date.parse(limit.at)) && t('Reported {ago}.',{ago:ago(locale, limit.at, now)}),
          limit.resetsAt && Number.isFinite(Date.parse(limit.resetsAt)) && t('Resets {time}.',{time:formatMoment(locale,limit.resetsAt)})].filter(Boolean).join(' ')
        return <span className="compact-quota-window" key={(limit.group ?? '')+':'+(limit.window ?? '')} title={detail || undefined} data-least={limit === least || undefined}>
          <span className="compact-quota-line"><span className="compact-quota-label">{name}</span><strong aria-hidden={amount&&amount.compact!==amount.text?true:undefined}>{text}</strong>{amount&&amount.compact!==amount.text&&<span className="sr-only">{amount.text}</span>}</span>
          {state.kind === 'remaining' && <progress aria-hidden="true" max={100} value={state.percent}/>}
          {(state.kind === 'remaining' || state.kind === 'reached') && limit.resetsAt && <small className="compact-quota-reset">{t('Resets {time}.',{time:formatMoment(locale,limit.resetsAt)})}</small>}
        </span>
      })}</span>)}
    </span>)}{more > 0 && <small className="compact-quota-more">{t('{count} more in Usage',{count:formatNumber(locale,more)})}</small>}</span> : <small>{t('No quota reported')}</small>)}
    <span className="sr-only">{t('Open usage dashboard')}</span>
  </button></div>
}
