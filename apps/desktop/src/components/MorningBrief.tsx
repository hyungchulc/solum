import { useEffect, useRef, useState } from 'react'
import { Check, Sunrise, X } from 'lucide-react'
import { assistantIdentity } from '../../../../packages/core/src/settings/assistantIdentity'
import type { Bootstrap, Brief, BriefItem } from '../api'
import { formatNumber, intlLocale, useI18n, type MessageKey } from '../i18n'
import { useApi } from '../workspace'
import { LineTitle } from './LineTitle'
import { noticePage, useWords, type NoticePage } from './NoticeCenter'
import { dateOf, errorMessage, shortDate } from './ui'
import { modelName } from '../modelChoice'

const parts = { today: 'Today', due: 'Due and overdue', waits: 'Waits for you', news: 'New since the last brief' } as const satisfies Record<BriefItem['part'], MessageKey>

/** What the job of the morning has put together, at the top of the first screen for the day that it is for. Every line leads to what it is about. */
export function MorningBrief({ data, open, go }: { data: Bootstrap; open: (recordId: string) => void; go: (page: NoticePage, recordId?: string) => void }) {
  const { t, locale } = useI18n(), api = useApi(), words = useWords(data.activeMemorySystem, assistantIdentity(data.settings.general).assistantName)
  const [brief, setBrief] = useState<Brief | null>(null), [error, setError] = useState(''), asked = useRef(0)
  const load = async () => {
    const mine = ++asked.current
    // Without an answer, the last one stays. The app says itself when solumd is out of reach.
    const next = await api.brief().catch(() => undefined)
    if (mine === asked.current && next !== undefined) setBrief(next)
  }
  // The data comes anew each minute, and with it what is done or decided since.
  useEffect(() => { void load(); return () => { ++asked.current } }, [api, data])
  const act = async (work: () => Promise<unknown>) => {
    setError('')
    try { await work() } catch (reason) { setError(errorMessage(reason)) }
    await load()
  }
  // With nothing left of what it had, it has done its work.
  if (!brief || brief.told > 0 && !brief.items.length) return null

  const time = (value: string) => new Date(value).toLocaleTimeString(intlLocale(locale), { hour: 'numeric', minute: '2-digit' })
  const title = ({ record, notice }: BriefItem) => record?.title ?? words(notice!).title
  const when = ({ part, record, when }: BriefItem) => {
    const value = record && (part === 'due' ? record.dueAt ?? record.startAt : record.startAt)
    if (part === 'today') return value && value.length > 10 && dateOf(value).toDateString() === new Date().toDateString() ? time(value) : t('All day')
    if (part === 'due') return when === 'today' ? value!.length > 10 ? time(value!) : t('Today') : when === 'overdue' ? `${t('Overdue')} · ${shortDate(value!, locale)}` : shortDate(value!, locale)
    return value ? shortDate(value, locale) : ''
  }
  const follow = ({ record, notice }: BriefItem) => {
    if (record) return open(record.id)
    if (notice!.kind === 'task_ended' || notice!.kind === 'task_waiting') return open(notice!.recordId)
    go(noticePage(notice!), notice!.kind === 'meeting_summary' ? notice!.recordId : notice!.kind === 'job_done' ? notice!.taskId : undefined)
  }
  return <section className="card first-card" style={{ gridColumn: '1 / -1' }} aria-label={t('This morning')}>
    <h3><Sunrise aria-hidden="true"/><span>{t('This morning')}</span></h3>
    {error && <p role="alert">{error}</p>}
    {!brief.told && <p className="muted">{t('Nothing is due and nothing waits for you today.')}</p>}
    {brief.overview && <p dir="auto">{brief.overview} <span className="muted">{t('Written by {model}. The list below is from your data.', { model: modelName(data.models, brief.model!, t) })}</span></p>}
    {(Object.keys(parts) as BriefItem['part'][]).map(part => ({ part, items: brief.items.filter(item => item.part === part) })).filter(({ items }) => items.length).map(({ part, items }) => <section key={part} aria-label={t(parts[part])}>
      <h4>{t(parts[part])}</h4>
      <ul className="first-list">{items.map(item => <li key={item.item} className="flex items-center gap-1">
        <button type="button" onClick={() => follow(item)}>
          {when(item) && <span className="first-when">{when(item)}</span>}
          <LineTitle title={title(item)} place={item.record?.place}/></button>
        {item.record?.type === 'task' && <button type="button" className="icon" aria-label={t('Mark as done: {title}', { title: title(item) })} title={t('Done')} onClick={() => void act(() => api.update(item.record!.id, { status: 'done' }))}><Check/></button>}
        <button type="button" className="icon" aria-label={t('Not needed: {title}', { title: title(item) })} title={t('Not needed')} onClick={() => void act(() => api.dropFromBrief(item.item))}><X/></button></li>)}</ul>
      {!!brief.more[part] && <p className="muted">{t('{count} more', { count: formatNumber(locale, brief.more[part]!) })}</p>}
    </section>)}
  </section>
}
