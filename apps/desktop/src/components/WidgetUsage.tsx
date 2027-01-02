import { useState } from 'react'
import type { Bootstrap } from '../api'
import type { UsageCounts, WidgetUsage } from '../../../../packages/core/src/widgets/usage'
import { USAGE_GROUPS, USAGE_PERIODS } from '../../../../packages/core/src/widgets/description'
import { formatNumber, useI18n, type MessageKey } from '../i18n'
import { requestsText, unreportedText } from '../limits'
import { countedName } from '../modelChoice'
import { shortDate } from './ui'

const PERIODS = { today: 'Today', this_week: 'This week', this_month: 'This month', last_7_days: 'Last 7 days', last_30_days: 'The last 30 days' } as const satisfies Record<WidgetUsage['period'], MessageKey>
const GROUPS = { total: 'Summary', model: 'Model', day: 'Date' } as const satisfies Record<WidgetUsage['groupBy'], MessageKey>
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

/** In place of a number that nobody has reported. A zero would say that it was counted. */
export function NotReported() {
  const { t } = useI18n()
  return <span className="relative"><span aria-hidden="true">–</span><span className="sr-only">{t('Not reported')}</span></span>
}

/** Only what Solum estimates carries a word. A number without one is what the provider has reported. In a column it stands before the number, so that the digits stay in line. */
function Tokens({ counts, compact, marked = true }: { counts: UsageCounts; compact?: boolean; marked?: boolean }) {
  const { t, locale } = useI18n(), count = formatNumber(locale, counts.tokens)
  const mark = marked && !!counts.estimatedCalls && <span className={'muted text-xs ' + (compact ? 'me-1' : 'ms-1')}>{t('Estimated')}</span>
  return compact ? <>{mark} {count}</> : <>{t('{count} tokens', { count })} {mark}</>
}

export function UsageSummary({ total, marked }: { total: UsageCounts; marked?: boolean }) {
  const { t, locale } = useI18n()
  if (!total.calls) return <p className="muted">{t('No requests yet.')}</p>
  return <p>{total.unknownCalls < total.calls && <><strong><Tokens counts={total} marked={marked}/></strong>{' · '}</>}{requestsText(locale, total.calls, total.failures)}</p>
}

const FOLDED = 5
export function UsagePart({ part: { total, rows, period, groupBy }, models }: { part: WidgetUsage; models: Bootstrap['models'] }) {
  const { t, locale } = useI18n(), [expanded, setExpanded] = useState(false)
  const label = t(groupBy === 'day' ? 'Daily usage over time' : 'Usage by model')
  return <div className="min-w-0 space-y-2 tabular-nums">
    <h4 className="muted">{t(PERIODS[period])}</h4>
    <UsageSummary total={total}/>
    {!!rows.length && <div className="table-wrap" role="region" tabIndex={0} aria-label={label}>
      <table className="w-full text-xs" aria-label={label}>
        <thead><tr className="muted"><th scope="col" className="text-start">{t(GROUPS[groupBy])}</th><th scope="col" className="text-end">{t('Requests')}</th><th scope="col" className="text-end">{t('Tokens')}</th></tr></thead>
        <tbody>{(expanded ? rows : rows.slice(0, FOLDED)).map(row => <tr key={row.label}>
          <th scope="row" className="wrap-anywhere"><bdi>{groupBy === 'day' ? shortDate(row.label, locale) : countedName(models, row.label, t)}</bdi></th><td className="whitespace-nowrap ps-3 text-end">{formatNumber(locale, row.calls)}</td><td className="whitespace-nowrap ps-3 text-end">{row.unknownCalls === row.calls ? <NotReported/> : <Tokens counts={row} compact/>}</td>
        </tr>)}</tbody>
      </table>
    </div>}
    {rows.length > FOLDED && <button type="button" className="btn" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>{t(expanded ? 'Show less' : 'Show more')}</button>}
    <p className="muted text-xs">{t('Counted by Solum from its own requests. Use outside Solum is not in it.')} {unreportedText(locale, { tokens: total.unknownCalls })}</p>
  </div>
}
