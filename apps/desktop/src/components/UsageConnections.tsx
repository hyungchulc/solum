import { useEffect, useState } from 'react'
import { ChevronRight, RefreshCw } from 'lucide-react'
import type { QuotaStatus } from '../../../../packages/core/src/models/quotaStatus'
import { withoutAccount } from '../../../../packages/core/src/models/accountIds'
import { apiChoice, apiKeyLabel, type ApiKeyInfo } from '../../../../packages/core/src/models/apiVendors'
import { LIMIT_NAMES } from '../../../../packages/core/src/models/limits'
import type { Bootstrap, ModelLimit, ModelUsageTotal, UsageReport } from '../api'
import { formatCurrency, formatMoment, formatNumber, useI18n } from '../i18n'
import { inLocale } from '../i18n/said'
import { counted } from '../modelChoice'
import { cliName, cliOrder } from '../cliOrder'
import { ago, windowName } from '../limits'
import { groupLabel, quotaGroups, quotaPercent, quotaGroupName, quotaName, withoutQuota } from '../quotaPresentation'
import { compactQuotaState, quotaReadings } from './CompactUsage'
import { useModelKeys } from './ModelKeys'

type Props = {
  data: Bootstrap
  report?: UsageReport
  live?: QuotaStatus[]
  busy: boolean
  refresh: () => void
  error: string
}

function LimitWindow({ limit, name, only, now, brief }: { limit: ModelLimit; name: string; /** The one model that this limit is for. */ only?: string; now: number; brief?: boolean }) {
  const { t, locale } = useI18n()
  const label = limit.window ? windowName(locale, limit.window) : t('Limit')
  const quota = compactQuotaState(limit, now)
  const share = quota.kind === 'remaining' ? quota.percent : undefined
  const amount = share === undefined ? undefined : quotaPercent(locale, share)
  const state = amount ? amount.compact : quota.kind === 'reached' ? t('Limit reached')
    : quota.kind === 'reset' ? t('Started over since') : quota.kind === 'stale' ? t('Report is stale') : t('Not reported')
  if (brief) return <span className="quota-stat" title={amount?.text}>
    {limit.window ? t(LIMIT_NAMES[limit.window]) : label} <b>{state}</b>
  </span>
  const reset = limit.resetsAt && Number.isFinite(Date.parse(limit.resetsAt)) && t('Resets {time}.', { time: formatMoment(locale, limit.resetsAt) })
  const reported = Number.isFinite(Date.parse(limit.at)) && t('Reported {ago}.', { ago: ago(locale, limit.at, now) })
  return <div className="limit-window">
    <div className="usage-panel-heading"><span className="limit-name">{only ? `${label} · ${only}` : label}</span><strong title={amount?.text}>{state}</strong></div>
    {share !== undefined && <progress max={100} value={share} aria-label={`${name}, ${label}`} aria-valuetext={amount?.text ?? state}/>}
    <p>{[quota.kind === 'reset' ? t('How much is used now comes with the next answer.') : reset,
      quota.kind === 'reached' && reset && t('That is a forecast: it can start over sooner.'), reported].filter(Boolean).join(' ')}</p>
    {limit.room && share !== undefined && <p><strong>{share > 0 && share < 1 || share > 99 && share < 100
      ? t('Resets soon with quota remaining.') : t('Resets soon with {percent}% left.', { percent: formatNumber(locale, Math.round(share)) })}</strong></p>}
  </div>
}

function connections({ data, report, live }: Props) {
  const programs = counted(data.models).filter(model => model.kind === 'cli' && !model.provider && (model.installed ?? model.available))
  const byId = new Map(programs.map(model => [model.id, model]))
  const ids = new Set([...byId.keys(), ...(live ?? []).map(status => status.model)])
  const limits = report?.limits ?? data.limits ?? []
  const rows = [...ids].flatMap(id => {
    const base = withoutAccount(id)
    const program = byId.get(id) ?? byId.get(base)
    if (!program) return []
    const status = live?.find(row => row.model === id)
    // A usage-only login can be absent from the picker. Never inherit another login's authentication.
    const signedIn = status?.signedIn ?? byId.get(id)?.signedIn
    const stored = limits.filter(limit => limit.model === id)
    const own = quotaReadings(base === 'agy' && !status ? stored.filter(limit => 'group' in limit) : stored, status)
    const activity = data.providerActivity?.some(item => item.model === id && Number.isFinite(Date.parse(item.at)))
    if (signedIn === false || !signedIn && !(own.length || activity)) return []
    const label = byId.get(base)?.name ?? program.name
    return [{ id, base, label, status, own, groups: quotaGroups(own), order: cliOrder(base, label) }]
  })
  return { installed: programs.length, rows: rows.sort((a, b) => a.order - b.order || a.base.localeCompare(b.base)) }
}

function ApiTotals({ totals }: { totals: ModelUsageTotal[] }) {
  const { t, locale } = useI18n()
  const number = (n: number) => formatNumber(locale, n)
  const calls = totals.reduce((n, row) => n + row.calls, 0)
  if (!calls) return <span className="quota-stat">{t('No requests yet.')}</span>
  const tokens = totals.reduce((n, row) => n + row.inputTokens + row.outputTokens, 0)
  const unknown = totals.reduce((n, row) => n + row.unknownCalls, 0)
  const estimated = totals.some(row => row.estimatedCalls)
  const priced = totals.filter(row => row.costUsd !== undefined)
  const cost = priced.reduce((n, row) => n + (row.costUsd ?? 0), 0)
  const partial = totals.some(row => row.callsWithoutCost || row.costUsd === undefined)
  return <>
    <span className="quota-stat">{t('Requests')} <b>{number(calls)}</b></span>
    <span className="quota-stat">{t('Tokens')} <b>{unknown === calls ? t('Not reported') : number(tokens)}</b>
      {unknown < calls && (unknown > 0 || estimated) && <small>{t(unknown ? 'Incomplete' : 'Estimated')}</small>}
    </span>
    <span className="quota-stat">{priced.length
      ? <><b>{t('{cost} reported', { cost: formatCurrency(locale, cost) })}</b>{partial && <small>{t('Incomplete')}</small>}</>
      : t('No cost reported')}</span>
  </>
}

function ApiRow({ info, report }: { info: ApiKeyInfo; report?: UsageReport }) {
  const totals = report?.totals.filter(row => apiChoice(row.model)?.slot === info.slot)
  const label = apiKeyLabel(info)
  const name = <strong dir="auto">{label}</strong>
  const stats = <span className="quota-stats">{totals ? <ApiTotals totals={totals}/> : '…'}</span>
  return <li>{totals?.length
    ? <details><summary><ChevronRight aria-hidden="true"/>{name}{stats}</summary>
        <div className="usage-breakdown">
          {totals.map(row => <div className="api-model-row" key={row.model}>
            <span dir="auto">{apiChoice(row.model)?.model}</span><span className="quota-stats"><ApiTotals totals={[row]}/></span>
          </div>)}
        </div>
      </details>
    : <div className="usage-flat-row"><span/>{name}{stats}</div>}
  </li>
}

export function UsageConnections(props: Props) {
  const { data, report, busy, refresh, error } = props
  const { t, locale } = useI18n()
  const { keys, error: keyError } = useModelKeys()
  const registered = keys?.filter(key => key.hasKey)
  const { installed, rows } = connections(props)
  const places = data.settings.models.routingMode.includes('quota')
    ? report?.quota?.filter(({ model }) => data.models.some(({ id, available }) => id === model && available)) ?? [] : []
  const [, tick] = useState(0)
  const now = Date.now()
  useEffect(() => {
    if (!rows.length) return
    const timer = setInterval(() => tick(value => value + 1), 30_000)
    return () => clearInterval(timer)
  }, [rows.length])
  return <>
    {!!installed && <section aria-labelledby="provider-limits">
      <div className="usage-panel-heading"><h3 id="provider-limits">{t('Limits of your subscriptions')}</h3>
        <button type="button" className="btn" disabled={busy} onClick={refresh}>
          <RefreshCw aria-hidden="true" className={busy ? 'animate-spin' : ''}/>{t('Refresh subscription quotas')}
        </button>
      </div>
      {error && <p role="alert">{error}</p>}
      {!rows.length && !busy && !error && <p className="usage-note">{t('No account connected')}</p>}
      {!!rows.length && <ul className="usage-connections" aria-labelledby="provider-limits">
        {rows.map(({ id, base, label, status, own, groups }) => {
          const raw = quotaName(data.models, id, status, t)
          const name = raw.startsWith(label) ? cliName(base, label) + raw.slice(label.length) : raw
          const asks = data.models.some(model => model.id === id && model.available)
          const measured = own.some(limit => ['remaining','reached'].includes(compactQuotaState(limit, now).kind))
          if (!own.length && !status && !places.some(place => place.model === id))
            return <li className="subscription-quota-card" key={id}><div className="usage-flat-row"><span/><strong dir="auto">{name}</strong>
              <span className="quota-snapshot">{t('No quota reported')}</span>
            </div></li>
          return <li className="subscription-quota-card" key={id}>
            <details>
              <summary><ChevronRight aria-hidden="true"/><strong dir="auto">{name}</strong>
                <span className="quota-snapshot">
                  {groups.map(group => <span className="quota-stats" key={group.name ?? ''}>
                    {group.name && <span className="quota-family" title={group.title ? quotaGroupName(locale, group.name, group.title) : groupLabel(group.name).full}>{groupLabel(group.name, group.title).short}</span>}
                    {group.windows.map(limit => <LimitWindow key={limit.window ?? ''} brief limit={limit} name={name} now={now}/>)}
                  </span>)}
                  {(!own.length || status?.failed) && <span>{t(withoutQuota(status))}</span>}
                </span>
              </summary>
              <div className="usage-breakdown">
                {data.settings.usage.showEstimatedBadges && measured && <span className="usage-provenance">{t('Measured')}</span>}
                {groups.map(group => {
                  const { full, short } = groupLabel(group.name ?? ''), heading = group.title ?? (full !== short ? full : undefined)
                  return <div className="subscription-quota-group" key={group.name ?? ''}>
                    {heading && <h4>{heading}</h4>}
                    {group.title && <p>{full}</p>}
                    <div className="quota-windows">{group.windows.map(limit => <LimitWindow key={limit.window ?? ''} limit={limit} only={heading ? undefined : full}
                      name={group.name ? `${name}, ${group.title ?? quotaGroupName(locale, group.name)}` : name} now={now}/>)}</div>
                  </div>
                })}
                {!asks && status && <p>{t('Solum asks it for nothing but its usage.')}</p>}
                {!own.length && status && Number.isFinite(Date.parse(status.at)) && <p>{t('Last checked {time}', { time: ago(locale, status.at, now) })}</p>}
                {places.map(({ model, reserve, why }, place) => model === id && <p className="subscription-quota-routing" key="quota">
                  <strong>{t('Number {place} for Quota now.', { place: place + 1 })}</strong> {inLocale(why, locale)} {t('Reserve: {reserve}%.', { reserve })}
                </p>)}
              </div>
            </details>
          </li>
        })}
      </ul>}
    </section>}
    {keyError && <p role="alert">{t('Your own API keys')} · {keyError}</p>}
    {!!registered?.length && <section aria-labelledby="usage-api">
      <div className="usage-panel-heading"><h3 id="usage-api">{t('Your own API keys')}</h3>
        {report && <span className="usage-note">{t('Last {days} days', { days: report.days })}</span>}
      </div>
      <p className="usage-note">{t('Counted by Solum from its own requests. Use outside Solum is not in it.')}</p>
      <ul className="usage-connections" aria-labelledby="usage-api">{registered.map(info =>
        <ApiRow key={info.slot} info={info} report={report}/>)}</ul>
    </section>}
  </>
}
