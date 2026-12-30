import type { QuotaStatus } from '../../../../packages/core/src/models/quotaStatus'
import { useCallback, useEffect, useRef, useState } from 'react'
import { ArrowRight, ChevronRight, RefreshCw } from 'lucide-react'
import { type Bootstrap, type ModelCall, type ModelLimit, type ModelUsageTotal, type UsageReport } from '../api'
import { useApi } from '../workspace'
import { intlLocale, formatCurrency, formatDate, formatMoment, formatNumber, useI18n, type MessageKey } from '../i18n'
import { inLocale, whyText } from '../i18n/said'
import { counted, countedName, MODE_NAMES } from '../modelChoice'
import { withoutAccount } from '../../../../packages/core/src/models/accountIds'
import { ago, hitText, windowName } from '../limits'
import { compactQuotaState, quotaReadings } from './CompactUsage'
import { quotaGroups,quotaPercent,quotaGroupName,quotaName,withoutQuota } from '../quotaPresentation'
import { dateOf, dayKey, MetricWidget, SegmentedControl, StatusPill, errorMessage, type StatusTone, type ViewProps } from './ui'
import { BudgetGauge, ModelBreakdownBarChart, UsageTrendAreaChart } from './charts/EvilCharts'

const taskNames: Record<string, MessageKey> = { chat: 'Chat', coding: 'Coding', analysis: 'Analysis', quick_lookup: 'Quick Lookup', incognito: 'Incognito' }
const outcomes: Record<ModelCall['status'], { label: MessageKey; tone: StatusTone }> = {
  ok: { label: 'Answered', tone: 'success' }, limit: { label: 'Limit reached', tone: 'warning' },
  error: { label: 'Failed', tone: 'destructive' }, stopped: { label: 'Stopped', tone: 'neutral' },
}

type Source = 'Measured' | 'Estimated' | 'Incomplete'
/** The weakest source wins, so a total is never shown as better than its worst part. */
const sourceOf = (totals: Pick<ModelUsageTotal, 'estimatedCalls' | 'unknownCalls'>[]): Source =>
  totals.some(total => total.unknownCalls) ? 'Incomplete' : totals.some(total => total.estimatedCalls) ? 'Estimated' : 'Measured'

const sum = (totals: ModelUsageTotal[], value: (total: ModelUsageTotal) => number) => totals.reduce((all, total) => all + value(total), 0)
const tokensOf = (total: ModelUsageTotal) => total.inputTokens + total.outputTokens

/** One point for each day, also for the days without a request. */
export function dailyPoints({ days, daily }: Pick<UsageReport, 'days' | 'daily'>, today = new Date()) {
  return Array.from({ length: days }, (_, index) => {
    const date = dayKey(new Date(today.getFullYear(), today.getMonth(), today.getDate() - days + 1 + index))
    const models = daily.filter(day => day.date === date)
    return { date, tokens: sum(models, tokensOf), requests: sum(models, total => total.calls) }
  })
}

function SourceBadge({ source, show }: { source: Source; show: boolean }) {
  const { t } = useI18n()
  return show ? <span className="usage-provenance">{t(source)}</span> : null
}

/** Remaining allowance is the primary metric. Use the same conservative freshness rule as the sidebar. */
function LimitWindow({ limit, name, now }: { limit: ModelLimit; name: string; now: number }) {
  const { t, locale } = useI18n()
  const label = limit.window ? windowName(locale, limit.window) : t('Limit')
  const quota = compactQuotaState(limit, now)
  const share = quota.kind === 'remaining' ? quota.percent : undefined
  const amount=share===undefined?undefined:quotaPercent(locale,share)
  const state = amount ? amount.compact
    : quota.kind === 'reached' ? t('Limit reached') : quota.kind === 'reset' ? t('Started over since')
    : quota.kind === 'stale' ? t('Report is stale') : t('Not reported')
  return <div className="limit-window">
    <div className="usage-panel-heading"><span className="limit-name">{label}</span><strong title={amount?.text}>{state}</strong></div>
    {share !== undefined && <progress max={100} value={share} aria-label={`${name}, ${label}`} aria-valuetext={amount?.text??state}/>}
    <p>{quota.kind === 'reset' ? t('How much is used now comes with the next answer.')
      : limit.resetsAt && Number.isFinite(Date.parse(limit.resetsAt)) ? t('Resets {time}.', { time: formatMoment(locale, limit.resetsAt) }) : t('When it resets was not reported.')}{quota.kind === 'reached' && limit.resetsAt && ` ${t('That is a forecast: it can start over sooner.')}`} {Number.isFinite(Date.parse(limit.at)) && t('Reported {ago}.', { ago: ago(locale, limit.at, now) })}</p>
    {limit.room && share !== undefined && <p><strong>{share>0&&share<1||share>99&&share<100?t('Resets soon with quota remaining.'):t('Resets soon with {percent}% left.', { percent: formatNumber(locale, Math.round(share)) })}</strong></p>}
  </div>
}

function ProviderLimits({ limits, models, priority, showBadges, quota, live, busy, refresh, error }: { limits: ModelLimit[]; models: Bootstrap['models']; priority: string[]; showBadges: boolean; quota:NonNullable<UsageReport["quota"]>; live?:QuotaStatus[]; busy:boolean; refresh:()=>void; error:string }) {
  const { t,locale } = useI18n()
  const places=quota.filter(({ model }) => models.some(({ id,available })=>id===model&&available))
  const [,tick]=useState(0)
  const now=Date.now()
  // The free models of a program report a limit only once it is reached.
  const ids = [...new Set([...counted(models).filter(model => (model.id === model.command || model.account) && model.kind === 'cli' && model.available).map(model => model.id), ...limits.map(limit => limit.model),
    // Solum does not ask these for answers. They stand here because their subscriptions are asked for their usage.
    ...(live??[]).filter(status => models.some(({ id }) => id === withoutAccount(status.model))).map(status => status.model)])]
  useEffect(()=>{if(!ids.length) return;const timer=setInterval(()=>tick(value=>value+1),30_000);return ()=>clearInterval(timer)},[ids.length])
  if (!ids.length) return null
  const rank=(id:string)=>{const i=priority.indexOf(id);return i<0?priority.length:i}
  const cards=ids.map(id=>{
    const status=live?.find(x=>x.model===id)
    const own=quotaReadings(limits.filter(limit=>limit.model===id),status)
    return {id,status,own,groups:quotaGroups(own)}
  }).sort((a,b)=>Number(b.status?.signedIn===true)-Number(a.status?.signedIn===true)||Number(b.own.length>0)-Number(a.own.length>0)||rank(a.id)-rank(b.id))
  return <section aria-labelledby="provider-limits">
    <div className="usage-panel-heading"><h3 id="provider-limits">{t('Limits of your subscriptions')}</h3>
      <button type="button" className="btn" disabled={busy} onClick={refresh}><RefreshCw aria-hidden="true" className={busy?'animate-spin':''}/>{t('Refresh subscription quotas')}</button>
    </div>
    {error&&<p role="alert">{error}</p>}
    <ul className="provider-quota-grid subscription-quota-grid" aria-labelledby="provider-limits">{cards.map(({id,status,own,groups}) => {
      const name = quotaName(models, id, status, t), asks = models.some(model => model.id === id && model.available)
      const measured=own.some(limit=>['remaining','reached'].includes(compactQuotaState(limit,now).kind))
      return <li className="usage-panel provider-quota-card subscription-quota-card" key={id}>
        <div className="usage-panel-heading"><strong>{name}</strong><SourceBadge source="Measured" show={showBadges && measured}/></div>
        {groups.map(group=><div className="subscription-quota-group" key={group.name??''}>{group.name&&<h4 className="subscription-quota-group-name" title={quotaGroupName(locale,group.name)}>{quotaGroupName(locale,group.name)}</h4>}{group.windows.map(limit=><LimitWindow key={limit.window??''} limit={limit} name={group.name?`${name}, ${quotaGroupName(locale,group.name)}`:name} now={now}/>)}</div>)}
        {(!own.length || status?.failed) && <p>{t(withoutQuota(status))}</p>}
        {!asks && status && <p>{t('Solum asks it for nothing but its usage.')}</p>}
        {places.map(({ model, reserve, why }, place) => model === id && <p className="subscription-quota-routing" key="quota"><strong>{t('Number {place} for Quota now.', { place: place + 1 })}</strong> {inLocale(why, locale)} {t('Reserve: {reserve}%.', { reserve })}</p>)}
      </li>
    })}</ul>
    <p className="usage-note">{t('These are reported values from answers or an automatic or manual quota check. Solum never buys or turns on paid extra use.')}</p>
  </section>
}

export function UsageView({ data, refresh, openModelSettings, live, onQuotaStatus, quotaCheck }: ViewProps & { openModelSettings: () => void; live?:QuotaStatus[]; onQuotaStatus?:(results:QuotaStatus[])=>void; quotaCheck?:{busy:boolean;error:string;refresh:()=>void} }) {
  const api = useApi()
  const { t, locale } = useI18n()
  const [report, setReport] = useState<UsageReport>()
  const [busy, setBusy] = useState(false)
  const [quotaBusy,setQuotaBusy] = useState(false)
  const [quotaError,setQuotaError] = useState('')
  const quotaPending=useRef<AbortController|undefined>(undefined)
  useEffect(()=>()=>quotaPending.current?.abort(),[])
  async function checkQuotas() {
    if (quotaPending.current) return
    const controller=new AbortController(); quotaPending.current=controller; setQuotaBusy(true); setQuotaError('')
    try { const results=await api.subscriptionQuotas(controller.signal); if (!controller.signal.aborted) onQuotaStatus?.(results) }
    catch (failure) { if (!controller.signal.aborted) setQuotaError(errorMessage(failure)) }
    finally { quotaPending.current=undefined; if (!controller.signal.aborted) setQuotaBusy(false) }
  }
  const [error, setError] = useState('')
  const [metric, setMetric] = useState<'tokens' | 'requests'>('tokens')
  const pending = useRef<AbortController | undefined>(undefined)
  const load = useCallback(async () => {
    pending.current?.abort()
    const controller = new AbortController()
    pending.current = controller
    setBusy(true); setError('')
    try {
      const result = await api.usage(controller.signal)
      if (!controller.signal.aborted) setReport(result)
    } catch (failure) {
      if (!controller.signal.aborted) setError(errorMessage(failure))
    } finally { if (!controller.signal.aborted) setBusy(false) }
  }, [])
  // The settings hold the budget, its reset day and the warning mark.
  // A check can change whom Quota would ask, and by which number.
  const checked = live?.map(({ model, asked }) => `${model} ${asked ?? ''}`).join()
  useEffect(() => { void load(); return () => pending.current?.abort() }, [load, data.settings, checked])

  const showBadges = data.settings.usage.showEstimatedBadges
  const modelName = (id: string) => countedName(data.models, id, t)
  const number = (value: number) => formatNumber(locale, value)
  const money = (value: number) => formatCurrency(locale, value)
  const kpis = ({ days, totals, budget }: UsageReport) => [
    { label: t('Requests in {days} days', { days }), value: number(sum(totals, total => total.calls)) },
    { label: t('Tokens in {days} days', { days }), value: number(sum(totals, tokensOf)), source: sourceOf(totals) },
    {
      label: t('Reported spend'), source: budget.callsWithoutCost ? 'Incomplete' as const : 'Measured' as const,
      value: <span className="usage-spend">{money(budget.spentUsd)}{budget.limitUsd > 0 && <BudgetGauge percent={budget.spentUsd / budget.limitUsd * 100} label={t('Budget used')} warning={budget.warning}/>}</span>,
      hint: budget.limitUsd > 0 ? t('of {budget} budget', { budget: money(budget.limitUsd) }) : t('No budget cap'),
    },
    { label: t('Failed requests in {days} days', { days }), value: number(sum(totals, total => total.failures)) },
  ]

  return <div className="usage-view">
    <header className="usage-toolbar"><div><h2>{t('Usage overview')}</h2><p>{t('Understand your usage and every routing choice.')}</p></div>
      <div className="usage-actions"><button className="btn routing-mode-pill" onClick={openModelSettings}>{t(MODE_NAMES[data.settings.models.routingMode])}<ArrowRight/><span className="sr-only">{t('Open model routing settings')}</span></button></div>
    </header>
    <ProviderLimits limits={report?.limits??data.limits??[]} models={data.models} priority={data.settings.models.providerPriority} showBadges={showBadges} quota={data.settings.models.routingMode.includes("quota")&&report?.quota||[]} live={live}
      busy={quotaCheck?.busy??quotaBusy} refresh={quotaCheck?.refresh??(()=>void checkQuotas())} error={quotaCheck?.error??quotaError}/>
    {error && <p role="alert">{t('Couldn’t load usage.')} {error}</p>}
    {report && (report.budget.warning || report.budget.usedUp) && <p className="usage-warning" role="status">
      {t(report.budget.usedUp ? 'The budget is used up. Auto now asks only models on this computer.' : 'You reached your warning mark for this budget.')}</p>}
    {/* What Solum has counted itself. What is left of a subscription is above, and comes from the provider. */}
    <details className="disclosure usage-history"><summary><ChevronRight/><h3>{t('Usage history')}</h3></summary><div className="disclosure-content">
    <div className="usage-panel-heading"><p className="usage-note">{t('Counted by Solum from its own requests. Use outside Solum is not in it.')}</p><button className="btn" disabled={busy} onClick={() => { void load(); void refresh() }}><RefreshCw className={busy ? 'animate-spin' : ''}/>{t('Refresh')}</button></div>
    {!report && !error && <p role="status">{t('Loading usage…')}</p>}
    {report && <>
      <div className="usage-kpis">{kpis(report).map(({ label, value, hint, source }) => <div className="usage-kpi" key={label}>
        <MetricWidget label={label} value={value} hint={hint}/>
        {source && <SourceBadge source={source} show={showBadges}/>}
      </div>)}</div>
      <div className="usage-note">
        <p>{t('Budget period: {from} to {to}', { from: formatDate(locale, report.budget.since), to: formatDate(locale, report.budget.resetsAt) })}</p>
        {report.budget.callsWithoutCost > 0 && <p>{t('{count} requests reported no cost, so the real spend can be higher. Models on this computer are free.', { count: number(report.budget.callsWithoutCost) })}</p>}
        {sum(report.totals, total => total.unknownCalls) > 0 && <p>{t('{count} requests reported no usage and are missing from the tokens.', { count: number(sum(report.totals, total => total.unknownCalls)) })}</p>}
      </div>
      {/* Two empty charts say less than the line below. */}
      {!!report.totals.length && <div className="usage-charts">
        <section className="usage-panel"><div className="usage-panel-heading"><h3>{t('Daily usage over time')}</h3><SegmentedControl label={t('Usage metric')} value={metric} onChange={setMetric} options={[{ value: 'tokens', label: t('Tokens') }, { value: 'requests', label: t('Requests') }]}/></div><UsageTrendAreaChart data={dailyPoints(report)} metric={metric}/></section>
        <section className="usage-panel"><div className="usage-panel-heading"><h3>{t('Usage by model')}</h3><span className="usage-note">{t('Input tokens')} / {t('Output tokens')}</span></div><ModelBreakdownBarChart totals={report.totals.map(total => ({ ...total, name: modelName(total.model) }))}/></section>
      </div>}
      <section aria-label={t('Models')}><h3 className="usage-section-title">{t('Models')}</h3>
        {!!report.budget.models.length && <ul className="provider-quota-grid" aria-label={t('Soft limits for Auto')}>{report.budget.models.map(limit => <li className="usage-panel provider-quota-card" key={limit.model}>
          <div className="usage-panel-heading"><strong>{modelName(limit.model)}</strong><SourceBadge source="Estimated" show={showBadges}/></div>
          <div className="flex items-center gap-3"><BudgetGauge percent={limit.usedTokens / limit.limitTokens * 100} label={t('Limit of {model} used', { model: modelName(limit.model) })}/>
            <p>{t('{used} of {limit} tokens. Starts over on {date}.', { used: number(limit.usedTokens), limit: number(limit.limitTokens), date: formatDate(locale, report.budget.resetsAt) })}<br/>{t('Counted by Solum from its own requests. Use outside Solum is not in it.')}{limit.incomplete && <><br/>{t('Incomplete: some requests reported no tokens, so they are estimated or missing.')}</>}{limit.usedUp && <><br/>{t('Limit reached. Auto passes over it.')}</>}</p></div>
        </li>)}</ul>}
        {report.budget.caps?.map(cap => <p className="usage-note" key={`${cap.period} ${cap.model ?? ''}`}>{t(cap.period === 'day' ? '{name}: {used} of {limit} tokens today.' : '{name}: {used} of {limit} tokens in this budget period.', { name: cap.model ? modelName(cap.model) : t('All models together'), used: number(cap.usedTokens), limit: number(cap.limitTokens) })} {cap.usedUp && t('Limit reached. Auto passes over it.')} {cap.incomplete && t('Incomplete: some requests reported no tokens, so they are estimated or missing.')}</p>)}
        {!report.totals.length && <p className="usage-note">{t('No requests yet.')}</p>}
        <div className="provider-quota-grid">{report.totals.map(total => <article className="usage-panel provider-quota-card" key={total.model}>
          <div className="usage-panel-heading"><h4>{modelName(total.model)}</h4><SourceBadge source={sourceOf([total])} show={showBadges}/></div>
          <div className="usage-panel-heading"><strong>{t('{count} tokens', { count: number(tokensOf(total)) })}</strong></div>
          <p>{t('{count} requests · {failed} failed', { count: number(total.calls), failed: number(total.failures) })}</p>
          <p>{total.costUsd === undefined ? t('No cost reported') : t('{cost} reported', { cost: money(total.costUsd) })}</p>
        </article>)}</div>
      </section>
      <section className="usage-panel" aria-label={t('Recent requests')}><h3>{t('Recent requests')}</h3>
        {!report.calls.length ? <p className="usage-note">{t('Routing decisions appear after your next message.')}</p> : <ol className="routing-feed">{report.calls.map(call => <li key={call.id}>
          <div className="routing-feed-header"><span className="usage-provenance">{taskNames[call.task] ? t(taskNames[call.task]) : call.task}</span><strong>{modelName(call.model)}</strong>
            <StatusPill tone={outcomes[call.status].tone}>{t(outcomes[call.status].label)}</StatusPill>
            <time dateTime={call.at}>{dateOf(call.at).toLocaleString(intlLocale(locale))}</time></div>
          <p>{call.mode && <strong>{t(MODE_NAMES[call.mode])}: </strong>}{whyText(call,locale)}</p>{call.limit?.resetsAt ? <p>{hitText(locale, call.limit)}</p> : call.error && <p>{call.error}</p>}
        </li>)}</ol>}
      </section>
    </>}
    </div></details>
  </div>
}
