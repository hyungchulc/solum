import { UsagePart } from './WidgetUsage'
import { lazy, Suspense, useEffect, useId, useState, type ReactNode } from 'react'
import type { Bootstrap, WidgetValues } from '../api'
import { intlLocale, useI18n } from '../i18n'
import { timeLeft } from '../schedule'
import { ClockTime, dateOf, dayKey, longDate, shortDate, StatusDot } from './ui'
import { ExampleBadge } from './Examples'
import { LineTitle } from './LineTitle'

const DayCounts = lazy(() => import('./charts/EvilCharts').then(module => ({ default: module.DayCountChart })))
type Part = WidgetValues['parts'][number]
type Shown = Extract<Part, { records: unknown }>['records'][number]
/** What somebody can do in it. Without one of them, its box or button is there and does nothing, as in a look at a widget that is not saved. */
export interface WidgetActs { open?: (recordId: string) => unknown; checkOff?: (record: Shown) => unknown; writeNote?: () => unknown; ask?: (question: string) => unknown }

/** The time, as often as it is needed, while somebody can see it. */
function useTime(every: number) {
  const [now, setNow] = useState(() => new Date())
  useEffect(() => {
    const tick = () => { if (document.visibilityState !== 'hidden') setNow(new Date()) }
    const timer = setInterval(tick, every); document.addEventListener('visibilitychange', tick)
    return () => { clearInterval(timer); document.removeEventListener('visibilitychange', tick) }
  }, [every])
  return now
}

function useWhen() {
  const { t, locale } = useI18n()
  return (at: string) => {
    const day = dateOf(at), today = dayKey(day) === dayKey(new Date()), time = at.length > 10 ? day.toLocaleTimeString(intlLocale(locale), { hour: 'numeric', minute: '2-digit' }) : ''
    return today ? time || t('Today') : [shortDate(at, locale), time].filter(Boolean).join(' ')
  }
}

function Clock({ zone }: { zone?: string }) {
  const { locale } = useI18n(), now = useTime(1000)
  return <><ClockTime now={now} zone={zone} className="metric-value block"/>
    <p className="metric-hint">{now.toLocaleDateString(intlLocale(locale), { timeZone: zone, weekday: 'long', month: 'long', day: 'numeric' })}{zone && ' · ' + zone.replaceAll('_', ' ')}</p></>
}

function Countdown({ part: { to, record }, open }: { part: Extract<Part, { kind: 'countdown' }>; open?: WidgetActs['open'] }) {
  const { t, locale } = useI18n(), now = useTime(20_000)
  if (!to) return <p className="muted">{t('Nothing comes up.')}</p>
  const at = dateOf(to), midnight = (day: Date) => Date.UTC(day.getFullYear(), day.getMonth(), day.getDate()), days = (midnight(at) - midnight(now)) / 86_400_000, left = at.getTime() - now.getTime()
  const said = !days && to.length === 10 ? t('Today') : left > 0 && left < 86_400_000 && to.length > 10 ? timeLeft(left, locale, t) : !days ? t('now') : new Intl.RelativeTimeFormat(intlLocale(locale)).format(days, 'day')
  return <><p className="metric-value">{said}</p>
    {record && <p><Title record={record} open={open}/></p>}
    <p className="metric-hint">{to.length > 10 ? at.toLocaleString(intlLocale(locale), { dateStyle: 'medium', timeStyle: 'short' }) : longDate(to, locale)}</p></>
}

const Title = ({ record: { id, title, example }, open }: { record: Shown; open?: WidgetActs['open'] }) => open ? <button type="button" className="text-start hover:text-accent" dir="auto" onClick={() => void open(id)}>{title}{example && <ExampleBadge/>}</button> : <span dir="auto">{title}{example && <ExampleBadge/>}</span>

function Records({ part, acts, busy }: { part: Extract<Part, { records: unknown }>; acts: WidgetActs; busy: boolean }) {
  const { t } = useI18n(), when = useWhen(), boxes = part.kind === 'check_list'
  if (!part.records.length) return <p className="muted">{t('No matching records')}</p>
  return <><ul className="first-list" data-total={part.total}>{part.records.map(record => <li key={record.id} className="flex items-start gap-1">
    {boxes && record.check && <input type="checkbox" className="mt-2" checked={false} disabled={busy || !acts.checkOff} aria-label={t('Mark as done: {title}', { title: record.title })} title={t('Done')} onChange={() => void acts.checkOff?.(record)}/>}
    <button type="button" disabled={!acts.open} onClick={() => void acts.open?.(record.id)}>
      <LineTitle title={record.title} example={record.example}/>{record.at && <span className="first-meta">{when(record.at)}</span>}</button></li>)}</ul>
    {part.total > part.records.length && <p className="muted" data-more={part.total - part.records.length}>{t('{count} more', { count: part.total - part.records.length })}</p>}</>
}

/** What is on a button here is the person's own, so it can be a whole question. */
const BUTTON = 'btn wrap-anywhere'
function Buttons({ part, acts, busy }: { part: Extract<Part, { kind: 'buttons' }>; acts: WidgetActs; busy: boolean }) {
  const { t } = useI18n()
  return <div className="flex flex-wrap gap-2">{part.buttons.map((button, index) => {
    if (button.do === 'ask_home') return <button key={index} type="button" className={BUTTON} disabled={!acts.ask} title={button.question} onClick={() => void acts.ask?.(button.question)}>{button.label ?? button.question}</button>
    if (button.do === 'write_note') return <button key={index} type="button" className={BUTTON} disabled={!acts.writeNote} onClick={() => void acts.writeNote?.()}>{button.label ?? t('Write a note')}</button>
    const { record } = button
    return <button key={index} type="button" className={BUTTON} disabled={busy || !record || !acts.checkOff} title={record && t('Mark as done: {title}', { title: record.title })} aria-label={record && button.label ? `${button.label}: ${record.title}` : undefined}
      onClick={() => record && void acts.checkOff?.(record)}>{button.label ?? (record ? t('Mark as done: {title}', { title: record.title }) : t('Done'))}</button>
  })}</div>
}

function Body({ part, name, models, acts, busy }: { part: Part; name: string; models: Bootstrap['models']; acts: WidgetActs; busy: boolean }): ReactNode {
  const { t, locale } = useI18n()
  switch (part.kind) {
    case 'kpi': return <p className="metric-value">{new Intl.NumberFormat(intlLocale(locale)).format(part.value)}</p>
    case 'record_list': case 'check_list': return <Records part={part} acts={acts} busy={busy}/>
    case 'progress': return <div className="local-model-progress"><progress aria-label={name} max={part.total || 1} value={part.done}/><span className="muted">{t('{done} of {total} done', { done: part.done, total: part.total })}</span></div>
    case 'chart': return <div className={part.tone && 'status-' + part.tone}><Suspense fallback={<p role="status" className="muted">{t('Loading…')}</p>}><DayCounts label={name} days={part.days} line={part.style === 'line'}/></Suspense></div>
    case 'usage': return <UsagePart part={part} models={models}/>
    case 'clock': return <Clock zone={part.zone}/>
    case 'countdown': return <Countdown part={part} open={acts.open}/>
    case 'text': return <p className="whitespace-pre-wrap break-words" dir="auto">{part.text}</p>
    case 'buttons': return <Buttons part={part} acts={acts} busy={busy}/>
    // One that a later version made.
    default: return <p className="muted">{t('A newer version of Solum shows this part.')}</p>
  }
}

/** Draws what a widget says, the same in the chat before it is saved and on the first screen. It knows nothing but these values and what the models are called. */
export function WidgetView({ values, models, acts = {}, busy = false }: { values: WidgetValues; models: Bootstrap['models']; acts?: WidgetActs; busy?: boolean }) {
  const id = useId()
  return <div className="space-y-3">{values.parts.map((part, index) => {
    const title = part.title
    return <section key={index} aria-labelledby={title ? id + index : undefined} data-part={part.kind}>
      {(title || part.tone && part.kind !== 'chart') && <h4 id={id + index} className="flex items-center gap-2">{part.tone && part.kind !== 'chart' && <StatusDot tone={part.tone}/>}<span dir="auto">{title}</span></h4>}
      <Body part={part} name={title ?? values.title} models={models} acts={acts} busy={busy}/>
    </section>
  })}</div>
}
