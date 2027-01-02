import { useState } from 'react'
import type { UsageCounts, WidgetUsage } from '../../../../packages/core/src/widgets/usage'
import { USAGE_GROUPS, USAGE_PERIODS } from '../../../../packages/core/src/widgets/description'
import { formatNumber, useI18n, type MessageKey } from '../i18n'

const PERIODS = { today: 'Today', this_week: 'This week', this_month: 'This month', last_7_days: 'Last 7 days', last_30_days: 'The last 30 days' } as const satisfies Record<WidgetUsage['period'], MessageKey>
const GROUPS = { total: 'Summary', model: 'Model', day: 'Day' } as const satisfies Record<WidgetUsage['groupBy'], MessageKey>
type Options = Pick<WidgetUsage, 'period' | 'groupBy'>

export function UsageOptions({ period, groupBy, change }: Options & { change: (settings: Options) => void }) {
  const { t } = useI18n()
  return <fieldset className="flex flex-wrap gap-2">
    <legend>{t('Usage')}</legend>
    <label className="min-w-0 flex-1">{t('Period')}<select className="field" value={period} onChange={event => change({ period: event.target.value as Options['period'], groupBy })}>
      {USAGE_PERIODS.map(item => <option key={item} value={item}>{t(PERIODS[item])}</option>)}
    </select></label>
    <label className="min-w-0 flex-1">{t('Group by')}<select className="field" value={groupBy} onChange={event => change({ period, groupBy: event.target.value as Options['groupBy'] })}>
      {USAGE_GROUPS.map(item => <option key={item} value={item}>{t(GROUPS[item])}</option>)}
    </select></label>
  </fieldset>
}

function Tokens({ counts, compact }: { counts: UsageCounts; compact?: boolean }) {
  const { t, locale } = useI18n()
  const count = formatNumber(locale, counts.tokens)
  if (counts.unknownCalls === counts.calls) return compact ? t('Unknown') : t('Tokens: {count}', { count: t('Unknown') })
  return <>{compact ? count : t('{count} tokens', { count })}
    {!!counts.estimatedCalls && <span className="muted text-xs"> {t('Estimated')}</span>}
    {!!counts.unknownCalls && <span className="muted text-xs"> {t('Incomplete')}</span>}</>
}

export function UsageSummary({ total }: { total: UsageCounts }) {
  const { t, locale } = useI18n()
  if (!total.calls) return <p className="muted">{t('No requests yet.')}</p>
  return <p><strong><Tokens counts={total}/></strong>{' · '}{t('{count} requests · {failed} failed', { count: formatNumber(locale, total.calls), failed: formatNumber(locale, total.failures) })}</p>
}

const FOLDED = 5
export function UsagePart({ part: { total, rows, period, groupBy } }: { part: WidgetUsage }) {
  const { t, locale } = useI18n(), [expanded, setExpanded] = useState(false)
  const label = t(groupBy === 'day' ? 'Daily usage over time' : 'Usage by model')
  return <div className="min-w-0 space-y-2 tabular-nums">
    <h4 className="muted">{t(PERIODS[period])}</h4>
    <UsageSummary total={total}/>
    {!!rows.length && <div className="table-wrap" role="region" tabIndex={0} aria-label={label}>
      <table className="w-full text-xs" aria-label={label}>
        <thead><tr className="muted"><th scope="col" className="text-start">{t(GROUPS[groupBy])}</th><th scope="col" className="text-end">{t('Requests')}</th><th scope="col" className="text-end">{t('Tokens')}</th></tr></thead>
        <tbody>{(expanded ? rows : rows.slice(0, FOLDED)).map(row => <tr key={row.label}>
          <th scope="row" className="py-1 text-start font-medium wrap-anywhere"><bdi>{row.label}</bdi></th><td className="whitespace-nowrap ps-3 text-end">{formatNumber(locale, row.calls)}</td><td className="whitespace-nowrap ps-3 text-end"><Tokens counts={row} compact/></td>
        </tr>)}</tbody>
      </table>
    </div>}
    {rows.length > FOLDED && <button type="button" className="btn" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>{t(expanded ? 'Show less' : 'Show more')}</button>}
    <p className="muted text-xs">{t('Counted by Solum from its own requests. Use outside Solum is not in it.')}</p>
  </div>
}
