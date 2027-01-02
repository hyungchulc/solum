import { Fragment, useEffect, useState } from 'react'
import { ChevronRight, RefreshCw } from 'lucide-react'
import type { QuotaStatus } from '../../../../packages/core/src/models/quotaStatus'
import { withoutAccount } from '../../../../packages/core/src/models/accountIds'
import { apiChoice, apiKeyLabel, type ApiKeyInfo } from '../../../../packages/core/src/models/apiVendors'
import { LIMIT_NAMES } from '../../../../packages/core/src/models/limits'
import type { Bootstrap, ModelLimit, ModelUsageTotal, UsageReport } from '../api'
import { formatCurrency, formatMoment, formatNumber, useI18n, type SupportedLocale } from '../i18n'
import { inLocale } from '../i18n/said'
import { counted } from '../modelChoice'
import { cliName, cliOrder } from '../cliOrder'
import { ago, unreportedText, windowName } from '../limits'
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

type Translate = ReturnType<typeof useI18n>['t']
/** What is left of a window, or why nobody knows it. */
function readingOf(limit: ModelLimit, now: number, t: Translate, locale: SupportedLocale) {
  const quota = compactQuotaState(limit, now)
  const share = quota.kind === 'remaining' ? quota.percent : undefined
  const amount = share === undefined ? undefined : quotaPercent(locale, share)
  const state = amount ? amount.compact : quota.kind === 'reached' ? t('Limit reached')
    : quota.kind === 'reset' ? t('Started over since') : quota.kind === 'stale' ? t('Report is stale') : t('Not reported')
  return { quota, share, amount, state }
}

interface Stat { name?: string; figure?: string; note?: string; title?: string }
/** All texts of each column that another one follows. The widest gives the column its width in every line, so that the next one starts at the same point everywhere, in every language. */
const roomsOf = (lines: Stat[][]) => Array.from({ length: Math.max(0, ...lines.map(line => line.length - 1)) }, (_, column) =>
  [...new Set(lines.filter(line => line.length - 1 > column).map(line => { const { name, figure, note } = line[column]!; return [name, figure, note].filter(Boolean).join(' ') }))].join('\n'))
const Stats = ({ stats, rooms }: { stats: Stat[]; rooms: string[] }) => <span className="quota-stats">
  {stats.map(({ name, figure, note, title }, column) => <span className="quota-stat" key={column} data-room={rooms[column]} title={title}>
    {name}{name && figure && ' '}{figure && <b>{figure}</b>}{note && <> <small>{note}</small></>}
  </span>)}
</span>

function LimitWindow({ limit, name, only, now }: { limit: ModelLimit; name: string; /** The one model that this limit is for. */ only?: string; now: number }) {
  const { t, locale } = useI18n()
  const label = limit.window ? windowName(locale, limit.window) : t('Limit')
  const { quota, share, amount, state } = readingOf(limit, now, t, locale)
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

/** What a key was asked, or one of its models. */
function apiStats(totals: ModelUsageTotal[], marked: boolean, t: Translate, locale: SupportedLocale): Stat[] {
  const calls = totals.reduce((n, row) => n + row.calls, 0)
  if (!calls) return [{ name: t('No requests yet.') }]
  const priced = totals.filter(row => row.costUsd !== undefined), estimated = marked && totals.some(row => row.estimatedCalls)
  return [{ name: t('Requests'), figure: formatNumber(locale, calls) },
    totals.some(row => row.unknownCalls < row.calls)
      ? { name: t('Tokens'), figure: formatNumber(locale, totals.reduce((n, row) => n + row.inputTokens + row.outputTokens, 0)), ...(estimated && { note: t('Estimated') }) } : { name: t('No tokens reported') },
    priced.length ? { figure: t('{cost} reported', { cost: formatCurrency(locale, priced.reduce((n, row) => n + (row.costUsd ?? 0), 0)) }) } : { name: t('No cost reported') }]
}

const totalsOf = ({ slot }: ApiKeyInfo, report?: UsageReport) => report?.totals.filter(row => apiChoice(row.model)?.slot === slot)
function ApiRow({ info, report, statsOf, rooms }: { info: ApiKeyInfo; report?: UsageReport; statsOf: (totals: ModelUsageTotal[]) => Stat[]; rooms: string[] }) {
  const totals = totalsOf(info, report)
  const name = <strong dir="auto">{apiKeyLabel(info)}</strong>
  const stats = <Stats stats={totals ? statsOf(totals) : [{ name: '…' }]} rooms={rooms}/>
  return <li>{totals?.length
    ? <details><summary><ChevronRight aria-hidden="true"/>{name}{stats}</summary>
        <div className="usage-breakdown">
          {totals.map(row => <div className="api-model-row" key={row.model}>
            <span dir="auto">{apiChoice(row.model)?.model}</span><Stats stats={statsOf([row])} rooms={rooms}/>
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
  const registered = keys?.filter(key => key.hasKey), asked = registered?.flatMap(key => totalsOf(key, report) ?? []) ?? []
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
  const quotaStats = (windows: ModelLimit[]): Stat[] => windows.map(limit => {
    const { amount, state } = readingOf(limit, now, t, locale)
    return { name: limit.window ? t(LIMIT_NAMES[limit.window]) : t('Limit'), figure: state, title: amount?.text }
  })
  // With the room of a full limit as well, so that nothing moves when one starts over.
  const full = quotaPercent(locale, 100).compact, lines = rows.flatMap(({ groups }) => groups.map(({ windows }) => quotaStats(windows)))
  const rooms = roomsOf([...lines, ...lines.map(line => line.map(stat => ({ ...stat, figure: full })))])
  const statsOf = (totals: ModelUsageTotal[]) => apiStats(totals, data.settings.usage.showEstimatedBadges, t, locale)
  const apiRooms = roomsOf((registered ?? []).flatMap(key => { const totals = totalsOf(key, report) ?? []; return [statsOf(totals), ...totals.map(row => statsOf([row]))] }))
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
          if (!own.length && !status && !places.some(place => place.model === id))
            return <li className="subscription-quota-card" key={id}><div className="usage-flat-row"><span/><strong dir="auto">{name}</strong>
              <span className="quota-stats">{t('No quota reported')}</span>
            </div></li>
          return <li className="subscription-quota-card" key={id}>
            <details>
              <summary><ChevronRight aria-hidden="true"/><strong dir="auto">{name}</strong>
                {groups.filter(group => !group.name).map(({ windows }) => <Stats key="all" stats={quotaStats(windows)} rooms={rooms}/>)}
                {(!own.length || status?.failed) && <span className="quota-stats">{t(withoutQuota(status))}</span>}
                {groups.map(group => group.name && <Fragment key={group.name}>
                  <span className="quota-family" title={group.title ? quotaGroupName(locale, group.name, group.title) : groupLabel(group.name).full}>{groupLabel(group.name, group.title).short}</span>
                  <Stats stats={quotaStats(group.windows)} rooms={rooms}/>
                </Fragment>)}
              </summary>
              <div className="usage-breakdown">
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
      <p className="usage-note">{t('Counted by Solum from its own requests. Use outside Solum is not in it.')} {unreportedText(locale, {
        tokens: asked.reduce((n, row) => n + row.unknownCalls, 0), cost: asked.reduce((n, row) => n + row.callsWithoutCost, 0) })}</p>
      <ul className="usage-connections" aria-labelledby="usage-api">{registered.map(info =>
        <ApiRow key={info.slot} info={info} report={report} statsOf={statsOf} rooms={apiRooms}/>)}</ul>
    </section>}
  </>
}
