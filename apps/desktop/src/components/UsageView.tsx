import { useCallback, useEffect, useRef, useState } from 'react'
import { ArrowRight, RefreshCw } from 'lucide-react'
import { api, type TaskCategory, type UsageDashboardSnapshot, type UsageProvenance } from '../api'
import { formatCurrency, formatDate, formatNumber, useI18n, type MessageKey } from '../i18n'
import { MetricWidget, SegmentedControl, StatusPill, errorMessage, type StatusTone, type ViewProps } from './ui'
import { ProviderBreakdownBarChart, QuotaRadialGauge, UsageTrendAreaChart } from './charts/EvilCharts'

const taskNames: Record<TaskCategory, MessageKey> = { chat: 'Chat', coding: 'Coding', analysis: 'Analysis', quick_lookup: 'Quick Lookup', local_private: 'Local & Private' }
const healthNames = { ready: 'Ready', warning: 'Warning', cooldown: 'Cooldown', exhausted: 'Exhausted', unavailable: 'Unavailable' } as const
const healthTones: Record<keyof typeof healthNames, StatusTone> = { ready: 'success', warning: 'warning', cooldown: 'warning', exhausted: 'destructive', unavailable: 'neutral' }

function ProvenanceBadge({ provenance, show }: { provenance: UsageProvenance; show: boolean }) {
  const { t } = useI18n()
  return show ? <span className="usage-provenance">{t(provenance === 'measured' ? 'Measured' : 'Estimated')}</span> : null
}

export function UsageView({ data, refresh, openModelSettings }: ViewProps & { openModelSettings: () => void }) {
  const { t, locale } = useI18n()
  const [snapshot, setSnapshot] = useState<UsageDashboardSnapshot>()
  const [busy, setBusy] = useState(false)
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
      if (!controller.signal.aborted) setSnapshot(result)
    } catch (failure) {
      if (!controller.signal.aborted) setError(errorMessage(failure))
    } finally { if (!controller.signal.aborted) setBusy(false) }
  }, [])
  useEffect(() => { void load(); return () => pending.current?.abort() }, [load, data.settings, data.usageSummary])
  const showBadges = data.settings.usage.showEstimatedBadges
  const providerName = (id: string) => snapshot?.providers.find(p => p.providerId === id)?.name ?? id
  return <div className="usage-view">
    <header className="usage-toolbar"><div><h2>{t('Usage overview')}</h2><p>{t('Understand your usage and every routing choice.')}</p></div>
      <div className="usage-actions"><button className="btn routing-mode-pill" onClick={openModelSettings} aria-label={t('Open model routing settings')}>{t(data.settings.models.routingMode === 'auto' ? 'Auto' : 'Manual')}<ArrowRight/></button>
        <button className="btn" disabled={busy} onClick={() => { void load(); void refresh() }}><RefreshCw className={busy ? 'animate-spin' : ''}/>{t('Refresh')}</button></div>
    </header>
    {!data.settings.usage.trackUsage && <p className="usage-note">{t('Usage tracking is paused. Totals include previously recorded activity.')}</p>}
    {error && <p role="alert">{t('Couldn’t load usage.')} {error}</p>}
    {!snapshot && !error && <p role="status">{t('Loading usage…')}</p>}
    {snapshot && <>
      <div className="usage-kpis">
        {([
          ['Monthly Requests', formatNumber(locale, snapshot.totalRequestsMonth)],
          ['Total Tokens', formatNumber(locale, snapshot.totalTokensMonth)],
          ['Monthly Spend', <span className="usage-spend" key="spend">{formatCurrency(locale, snapshot.totalCostUsdMonth)}<QuotaRadialGauge percent={snapshot.budgetUsedPct} label={t('Budget used')} warningThreshold={snapshot.quotaWarningThresholdPct}/></span>],
          ['Auto Fallbacks', formatNumber(locale, snapshot.autoFallbackCount)],
        ] as const).map(([label, value]) => <div className="usage-kpi" key={label}>
          <MetricWidget label={t(label)} value={value} hint={label === 'Monthly Spend' ? snapshot.monthlyBudgetUsd > 0 ? t('of {budget} budget', { budget: formatCurrency(locale, snapshot.monthlyBudgetUsd) }) : t('No budget cap') : undefined}/>
          <ProvenanceBadge provenance={snapshot.overallProvenance} show={showBadges}/>
        </div>)}
      </div>
      <p className="usage-note">{t('CLI quotas and unreported costs are estimates, not provider billing.')} {t('Resets {date}', { date: formatDate(locale, snapshot.resetAt) })}</p>
      {snapshot.warningTriggered && <p className="usage-warning" role="status">{t('A provider or budget needs attention. Auto routing uses healthy alternatives.')}</p>}
      <div className="usage-charts">
        <section className="usage-panel"><div className="usage-panel-heading"><h3>{t('Daily usage over time')}</h3><SegmentedControl label={t('Usage metric')} value={metric} onChange={setMetric} options={[{ value: 'tokens', label: t('Tokens') }, { value: 'requests', label: t('Requests') }]}/></div><UsageTrendAreaChart data={snapshot.dailySeries} metric={metric}/></section>
        <section className="usage-panel"><div className="usage-panel-heading"><h3>{t('Usage by provider')}</h3><span className="usage-note">{t('Input tokens')} / {t('Output tokens')}</span></div><ProviderBreakdownBarChart providers={snapshot.providers}/></section>
      </div>
      <section aria-label={t('Provider Quotas & Health')}><h3 className="usage-section-title">{t('Provider Quotas & Health')}</h3>
        <div className="provider-quota-grid">{snapshot.providers.map(provider => <article className="usage-panel provider-quota-card" key={provider.providerId}>
          <div className="usage-panel-heading"><h4>{provider.name}</h4><StatusPill tone={healthTones[provider.health]}>{t(healthNames[provider.health])}</StatusPill></div>
          <div className="usage-panel-heading"><strong>{t('{percent}% remaining', { percent: Math.round(provider.remainingPct) })}</strong><ProvenanceBadge provenance={provider.provenance} show={showBadges}/></div>
          <progress aria-label={t('{provider} quota remaining', { provider: provider.name })} max={100} value={provider.remainingPct}/>
          <p>{provider.monthlyLimitRequests ? t('{used} / {limit} requests', { used: formatNumber(locale, provider.requestsMonth), limit: formatNumber(locale, provider.monthlyLimitRequests) }) : t('Local · no request cap')}</p>
          <p>{t('Resets {date}', { date: formatDate(locale, provider.resetAt) })}</p>
          {provider.cooldownUntil && <p>{t('Cooldown until {time}', { time: new Date(provider.cooldownUntil).toLocaleString(locale === 'ko' ? 'ko-KR' : 'en-US') })}</p>}
          {provider.command && <code className="usage-cli">{provider.command}</code>}
        </article>)}</div>
      </section>
      <section className="usage-panel" aria-label={t('Auto-Routing Decision Feed')}><h3>{t('Auto-Routing Decision Feed')}</h3>
        {!snapshot.recentDecisions.length ? <p className="usage-note">{t('Routing decisions appear after your next message.')}</p> : <ol className="routing-feed">{snapshot.recentDecisions.map(decision => <li key={decision.id}>
          <div className="routing-feed-header"><span className="usage-provenance">{t(taskNames[decision.taskCategory])}</span><strong>{providerName(decision.selectedProvider)}</strong>
            {decision.fallbackFrom && <StatusPill tone="warning">{t('Fallback from {provider}', { provider: providerName(decision.fallbackFrom) })}</StatusPill>}
            <time dateTime={decision.createdAt}>{new Date(decision.createdAt).toLocaleString(locale === 'ko' ? 'ko-KR' : 'en-US')}</time></div>
          <p>{decision.reason}</p>
        </li>)}</ol>}
      </section>
    </>}
  </div>
}
