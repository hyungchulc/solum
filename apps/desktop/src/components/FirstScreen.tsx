import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { flushSync } from 'react-dom'
import { CalendarDays } from 'lucide-react'
import { DASHBOARD_CARD_DEFAULT_SPANS, setDashboardCardHidden, setDashboardCardSpan, withWidgetCards, type DashboardCard, type DashboardCardKind } from '../../../../packages/core/src/settings/dashboardLayout'
import type { QuotaStatus } from '../../../../packages/core/src/models/quotaStatus'
import type { Bootstrap, Notice, OneDbRecord } from '../api'
import { useFirstScreenLayout } from '../firstScreenLayout'
import { intlLocale, useI18n, type MessageKey } from '../i18n'
import { jobName } from '../i18n/jobLabels'
import { timeLeft } from '../schedule'
import { useWidgets } from '../widgets'
import { useApi } from '../workspace'
import { CompactUsage } from './CompactUsage'
import { DashboardPicker } from './Dashboard'
import { FirstScreenEditor } from './FirstScreenEditor'
import { LiveActivity, type LiveActivityData } from './LiveActivity'
import { MorningBrief } from './MorningBrief'
import { pointAt, useWords, noticePage, type NoticePage } from './NoticeCenter'
import { StoppedCalendars } from './StoppedCalendars'
import { dateOf, errorMessage, shortDate, StatusDot } from './ui'
import { WidgetCard } from './WidgetCard'
import { ContextMenuArea, type ContextMenuItem } from '../contextMenu'
import { ExampleBadge, isExample } from './Examples'

const names = {
  'live-activity': 'What Solum is doing', 'today-calendar': 'Today', 'onedb-board': 'Tasks', notifications: 'Notices', notes: 'Latest notes', connections: 'Connections', usage: 'Usage', widget: 'Widget',
} as const satisfies Record<DashboardCardKind, MessageKey>
/** Columns of the grid. */
const WIDTHS = { small: 1, medium: 2, large: 4 } as const
type Place = NoticePage | 'One DB' | 'Connections'
/** How soon something that changed by itself, such as a file of another app that became a record, is on the screen. */
const LOOK_MS = 60_000
const SHOWN = 8, NOTES = 4
const sameDay = (a: Date, b: Date) => a.toDateString() === b.toDateString()

/** The time, with every second that somebody can see it. */
function useNow(visible: boolean) {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (!visible) return
    const tick = () => { if (document.visibilityState !== 'hidden') setNow(Date.now()) }
    tick(); const timer = setInterval(tick, 1000); document.addEventListener('visibilitychange', tick)
    return () => { clearInterval(timer); document.removeEventListener('visibilitychange', tick) }
  }, [visible])
  return now
}

interface Entry { id: string; at?: number; end?: number; title: string; record?: OneDbRecord }
/** What today has: events, what is due, and jobs that will run. Without a time first, then by it. */
export function todayOf(data: Pick<Bootstrap, 'records' | 'jobs' | 'nextRuns'>, now: number, nameOf: (job: Bootstrap['jobs'][number]) => string): Entry[] {
  const day = new Date(now), entries: Entry[] = []
  for (const record of data.records) {
    const value = record.startAt || record.dueAt
    if (!value || record.status === 'archived' || record.type === 'task' && record.status === 'done') continue
    const start = dateOf(value), end = record.startAt && record.endAt ? dateOf(record.endAt) : undefined
    // One over several days is also today's, up to its end.
    if (!sameDay(start, day) && !(end && start.getTime() < now && (record.endAt!.length === 10 ? sameDay(end, day) || end.getTime() > now : end.getTime() > now))) continue
    entries.push({ id: record.id, title: record.title, record, ...(value.length > 10 && sameDay(start, day) && { at: start.getTime() }), ...(end && record.endAt!.length > 10 && { end: end.getTime() }) })
  }
  for (const job of data.jobs) {
    const next = job.enabled && data.nextRuns[job.id] ? Date.parse(data.nextRuns[job.id]) : NaN
    if (Number.isFinite(next) && sameDay(new Date(next), day)) entries.push({ id: 'job:' + job.id, title: nameOf(job), at: next })
  }
  return entries.sort((a, b) => (a.at ?? 0) - (b.at ?? 0))
}

function Today({ data, now, open, go }: { data: Bootstrap; now: number; open: (id: string) => void; go: (place: Place) => void }) {
  const { t, locale } = useI18n()
  // The list only changes with the data or the minute, and the time beside it each second.
  const minute = Math.floor(now / 60_000)
  const entries = useMemo(() => todayOf(data, minute * 60_000, job => jobName(job.id, job.type, job.name, t)), [data, minute, t])
  const time = (at: number) => new Date(at).toLocaleTimeString(intlLocale(locale), { hour: 'numeric', minute: '2-digit' })
  const over = (entry: Entry) => entry.at !== undefined && (entry.end ?? entry.at) < now
  const next = entries.find(entry => entry.at !== undefined && entry.at > now)
  // What is over makes room first.
  const listed = entries.length > SHOWN ? [...entries.filter(entry => !over(entry)), ...entries.filter(over)].slice(0, SHOWN).sort((a, b) => entries.indexOf(a) - entries.indexOf(b)) : entries
  const mark = listed.findIndex(entry => entry.at !== undefined && !over(entry))
  return <>
    <p className="first-clock"><span>{new Date(now).toLocaleDateString(intlLocale(locale), { weekday: 'long', month: 'long', day: 'numeric' })}</span><time>{new Date(now).toLocaleTimeString(intlLocale(locale))}</time></p>
    {next && <p className="muted">{t('Next: {what}, {when}', { what: next.title, when: timeLeft(next.at! - now, locale, t) })}</p>}
    <StoppedCalendars records={data.records} always fresh={data}/>
    {!entries.length && <div className="space-y-2"><p className="muted">{t('Events and what is due today will show here.')}</p>
      <button type="button" className="btn" onClick={() => go('Connections')}>{t('Connect a calendar')}</button></div>}
    <ul className="first-list">{listed.map((entry, i) => <li key={entry.id} data-over={over(entry) || undefined} data-now={i === mark || undefined}>
      <button type="button" onClick={() => entry.record ? open(entry.id) : go('Scheduler')}>
        <span className="first-when">{entry.at === undefined ? t('Today') : time(entry.at)}</span><span className="min-w-0 flex items-center gap-1.5" dir="auto"><span className="truncate">{entry.title}</span>{entry.record && isExample(entry.record) && <ExampleBadge/>}</span></button></li>)}</ul>
    {entries.length > listed.length && <button type="button" className="btn" onClick={() => go('One DB')}>{t('{count} more', { count: entries.length - listed.length })}</button>}
  </>
}

function Tasks({ data, card, open, go, newRecord }: { data: Bootstrap; card: DashboardCard; open: (id: string) => void; go: (place: Place) => void; newRecord?: () => void }) {
  const { t, locale } = useI18n()
  const board = card.boardId && data.evaluatedDashboards.find(({ dashboard }) => dashboard.id === card.boardId)
  const tasks = data.records.filter(record => record.type === 'task')
  // A new task is in the inbox until somebody sorts it, and it waits just the same.
  const groups = ([['in_progress', 'In Progress'], ['todo', 'To Do'], ['inbox', 'Inbox']] as const).map(([status, label]) => ({ label, items: tasks.filter(task => task.status === status) }))
  if (board) return <DashboardPicker boards={[board]} records={data.records} onRecordSelect={record => open(record.id)}/>
  if (groups.every(({ items }) => !items.length)) return <div className="space-y-2"><p className="muted">{t('Tasks you add will show here.')}</p>
    <button type="button" className="btn" onClick={() => newRecord ? newRecord() : go('One DB')}>{t('Write your first task')}</button></div>
  return <>{groups.filter(({ items }) => items.length).map(({ label, items }) => <section key={label} aria-label={t(label)}>
    <h4>{t(label)} <span className="muted">{items.filter(task => !isExample(task)).length}</span></h4>
    <ul className="first-list">{items.slice(0, SHOWN / 2).map(task => <li key={task.id}><button type="button" onClick={() => open(task.id)}>
      <span className="min-w-0 flex-1 flex items-center gap-1.5" dir="auto"><span className="truncate">{task.title}</span>{isExample(task) && <ExampleBadge/>}</span>{task.dueAt && <span className="muted">{shortDate(task.dueAt, locale)}</span>}</button></li>)}</ul>
  </section>)}</>
}

function Notices({ data, open, go }: { data: Bootstrap; open: (recordId: string) => void; go: (place: Place, recordId?: string) => void }) {
  const { t } = useI18n(), api = useApi(), words = useWords(data.activeMemorySystem)
  const [notices, setNotices] = useState<Notice[]>()
  useEffect(() => {
    let live = true
    const look = () => { if (document.visibilityState !== 'hidden') void api.notices().then(({ notices }) => { if (live) setNotices(notices) }, () => undefined) }
    look(); const timer = setInterval(look, LOOK_MS)
    return () => { live = false; clearInterval(timer) }
  }, [api, data])
  if (!notices) return null
  if (!notices.length) return <p className="muted">{t('No notices.')}</p>
  return <ul className="first-list">{notices.slice(0, NOTES).map(notice => <li key={notice.id}><button type="button" onClick={() => { pointAt(notice); if (notice.kind === 'due' && notice.records.length === 1) open(notice.records[0]!.id); else go(noticePage(notice), 'recordId' in notice ? notice.recordId as string : notice.kind === 'job_done' ? notice.taskId : undefined) }}>
    {!notice.seen && <StatusDot tone="info" label={t('Not seen yet')}/>}<span className="min-w-0" dir="auto">{words(notice).title}</span></button></li>)}</ul>
}

/**
 * The first screen: what goes on now, what today has, and what waits. It only shows and leads on. Everything on it comes from what the
 * app has already, and it goes on by itself: the time each second, what runs with each look at it, and the rest within a minute.
 */
export function FirstScreen({ data, activity, quotas, refresh, open, go, openModelSettings, writeNote, newRecord, askInChat, chat }: {
  data: Bootstrap; activity: LiveActivityData; quotas?: QuotaStatus[]; refresh: () => Promise<unknown>
  open: (recordId: string) => void; go: (place: Place, recordId?: string) => void; openModelSettings: () => void
  /** Opens the quick note. */
  writeNote?: () => void
  /** Opens a new record, such as the first task. */
  newRecord?: () => void
  /** Opens the chat beside this screen: with a question in its field, or for a change of this widget. */
  askInChat?: (what: { question: string } | { change: { id: string; title: string } }) => void
  /** The button for the chat. */
  chat: ReactNode
}) {
  const { t } = useI18n(), api = useApi(), stored = useFirstScreenLayout()
  const [starting, setStarting] = useState(false), [problem, setProblem] = useState('')
  async function showExamples() {
    if (starting) return
    setStarting(true); setProblem('')
    try { await api.seedExamples(); await refresh() }
    catch (error) { setProblem(errorMessage(error)) }
    finally { setStarting(false) }
  }
  // Whether a widget is there is known here, and where it stands and whether it is hidden in the layout.
  const { widgets, failed, look } = useWidgets(data, stored.layout?.cards.flatMap(card => card.hidden && card.widgetId ? [card.widgetId] : [])), widgetOf = (card: DashboardCard) => widgets?.find(({ id }) => id === card.widgetId)
  const layout = useMemo(() => stored.layout && widgets ? withWidgetCards(stored.layout, widgets.map(({ id }) => id)) : stored.layout, [stored.layout, widgets]), arrangement = { ...stored, layout }
  const shown = layout?.cards.filter(card => !card.hidden) ?? [], empty = !!layout && !shown.length
  const now = useNow(shown.some(({ kind }) => kind === 'today-calendar'))
  const [arranging, setArranging] = useState(false), arrange = useRef<HTMLButtonElement>(null)
  const nameOf = (card: DashboardCard) => card.label ?? widgetOf(card)?.widget.title ?? t(names[card.kind])
  // In incognito, the chat keeps nothing, so a widget is changed by hand there.
  const inChat = data.incognito?.session ? undefined : askInChat
  const latest = useRef(refresh); latest.current = refresh
  // What a task or a job has made is there when it ends, and not only with the next look.
  const running = activity.running + activity.waiting, before = useRef(running)
  useEffect(() => { if (running < before.current) void latest.current(); before.current = running }, [running])
  useEffect(() => {
    if (empty) return
    const timer = setInterval(() => { if (document.visibilityState !== 'hidden') void latest.current() }, LOOK_MS)
    return () => clearInterval(timer)
  }, [empty])
  const notes = useMemo(() => data.records.filter(record => record.type === 'note' && record.status !== 'archived').sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).slice(0, NOTES), [data.records])
  const answering = data.models.filter(model => model.available && model.id !== 'solum-local' && model.kind !== 'builtin')
  const body = useCallback((card: DashboardCard): ReactNode => {
    switch (card.kind) {
      case 'live-activity': return <LiveActivity activity={activity} models={data.homeModels ?? data.models} onOpenModelSettings={openModelSettings}/>
      case 'onedb-board': return <Tasks data={data} card={card} open={open} go={go} newRecord={newRecord}/>
      case 'notifications': return <Notices data={data} open={open} go={go}/>
      case 'notes': return notes.length ? <ul className="first-list">{notes.map(note => <li key={note.id}><button type="button" onClick={() => open(note.id)}><span className="min-w-0 flex items-center gap-1.5" dir="auto"><span className="truncate">{note.title}</span>{isExample(note) && <ExampleBadge/>}</span></button></li>)}</ul>
        : <div className="space-y-2"><p className="muted">{t('Notes you write will show here.')}</p>{writeNote && <button type="button" className="btn" onClick={() => writeNote()}>{t('Write your first note')}</button>}</div>
      case 'connections': return <><p className="muted">{answering.length ? t('AI that can answer: {names}', { names: [...new Set(answering.map(model => model.name))].slice(0, NOTES).join(', ') }) : t('No AI is connected yet.')}</p><button type="button" className="btn" onClick={() => go('Connections')}>{t('Open Connections')}</button></>
      case 'usage': return <CompactUsage data={data} live={quotas} current={false} open={() => go('Usage')}/>
      default: return null
    }
  }, [activity, answering, data, go, newRecord, notes, open, openModelSettings, quotas, t, writeNote])
  // Its button is at the end, and what it opens is at the top, where it stays while the cards below it change.
  const done = () => { flushSync(() => setArranging(false)); arrange.current?.focus({ preventScroll: true }) }
  /** What a card offers on a right click: Hide, Smaller, Larger. */
  const cardMenu = (card: DashboardCard): ContextMenuItem[] => {
    const ready = stored.status === 'ready' && !!layout
    const span = card.span ?? (card.kind === 'widget' ? WIDTHS[widgetOf(card)?.widget.size ?? 'medium'] : DASHBOARD_CARD_DEFAULT_SPANS[card.kind])
    return [
      { id: 'hide', label: t('Hide'), disabled: !ready, run: () => { if (layout) void stored.save(setDashboardCardHidden(layout, card.id, true)) } },
      { id: 'smaller', label: t('Smaller'), disabled: !ready || span <= 1, run: () => { if (layout) void stored.save(setDashboardCardSpan(layout, card.id, Math.max(1, span - 1))) } },
      { id: 'larger', label: t('Larger'), disabled: !ready || span >= 4, run: () => { if (layout) void stored.save(setDashboardCardSpan(layout, card.id, Math.min(4, span + 1))) } },
    ]
  }
  return <div className="first-screen">
    {arranging && <FirstScreenEditor arrangement={arrangement} nameOf={nameOf} done={done} widgets={{ all: widgets ?? [], look, ask: inChat }}/>}
    {empty && <p className="muted">{t('Every part is hidden. Under “Arrange the first screen”, the eye shows one again.')}</p>}
    {data.records.length === 0 && !(data.examples?.count) && <section className="card space-y-3 example-empty">
      <p className="muted">{t('This workspace is empty. Add a record, or look around with examples you can remove whenever you like.')}</p>
      <button type="button" className="btn primary" disabled={starting} onClick={() => void showExamples()}>{t('Show me with examples')}</button>
      {problem && <p role="alert">{problem}</p>}</section>}
    <div className="first-grid"><MorningBrief data={data} open={open} go={go}/>{shown.map(card => <ContextMenuArea as="section" key={card.id} className="card first-card" data-kind={card.kind} data-running={card.kind === 'live-activity' && activity.running > 0 || undefined}
      style={{ gridColumn: `span ${card.span ?? (card.kind === 'widget' ? WIDTHS[widgetOf(card)?.widget.size ?? 'medium'] : DASHBOARD_CARD_DEFAULT_SPANS[card.kind])}` }} aria-label={nameOf(card)} items={() => cardMenu(card)}>
      <h3>{card.kind === 'today-calendar' && <CalendarDays aria-hidden="true"/>}<span dir="auto">{nameOf(card)}</span></h3>
      {card.kind === 'widget' ? <WidgetCard made={widgetOf(card)} failed={failed} look={look} refresh={refresh} acts={{ open, writeNote, ask: askInChat && (question => askInChat({ question })) }}/> : card.kind === 'today-calendar' ? <Today data={data} now={now} open={open} go={go}/> : body(card)}
    </ContextMenuArea>)}</div>
    {layout && !arranging && <div className="flex justify-end mt-4"><button ref={arrange} type="button" className="btn" onClick={() => setArranging(true)}>{t('Arrange the first screen')}</button></div>}
    {chat}
  </div>
}
