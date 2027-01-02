import { useCallback, useEffect, useId, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode } from 'react'
import { CalendarDays, MoreHorizontal, Plus, Undo2, X } from 'lucide-react'
import { arrangeDashboard, moveDashboardCard, orderedDashboardCards, placeDashboardCards, setDashboardCardHidden, withWidgetCards, type DashboardCard, type DashboardCardKind, type DashboardLayout } from '../../../../packages/core/src/settings/dashboardLayout'
import { roundShare, sharesOfRow, type ArrangedCard } from '../../../../packages/core/src/settings/dashboardPlaces'
import { assistantIdentity } from '../../../../packages/core/src/settings/assistantIdentity'
import { isChoosing } from '../../../../packages/core/src/settings/settings'
import type { QuotaStatus } from '../../../../packages/core/src/models/quotaStatus'
import type { Bootstrap, Notice, OneDbRecord, SavedWidget } from '../api'
import { isFirstArrangement, useFirstScreenLayout } from '../firstScreenLayout'
import { intlLocale, useI18n, type MessageKey } from '../i18n'
import { everyModel, isLanguageModel } from '../modelChoice'
import { jobName } from '../i18n/jobLabels'
import { timeLeft } from '../schedule'
import { useWidgets, widgetsForChat } from '../widgets'
import { useApi } from '../workspace'
import { CardFace, CardList } from './CardFace'
import { useCardBoard, type BoardChange } from './cardBoard'
import { DashboardPicker } from './Dashboard'
import { FirstScreenUsage } from './FirstScreenUsage'
import { LiveActivity, type LiveActivityData } from './LiveActivity'
import { MenuButton, type MenuEntry } from './MenuButton'
import { modelLabel } from './ModelPicker'
import { MorningBrief } from './MorningBrief'
import { placeOf, pointAt, useWords, type NoticePage } from './NoticeCenter'
import { OpenPage } from './PageWindow'
import { StoppedCalendars } from './StoppedCalendars'
import { ClockTime, dateOf, errorMessage, memoryNames, Modal, shortDate, StatusDot } from './ui'
import { WidgetCard } from './WidgetCard'
import { AddWidget, WidgetForm } from './WidgetForms'
import { useContextMenu, type ContextMenuItem } from '../contextMenu'
import { isExample } from './Examples'
import { LineTitle } from './LineTitle'

const names = {
  'live-activity': 'What Solum is doing', 'today-calendar': 'Today', 'onedb-board': 'Tasks', notifications: 'Notices', notes: 'Latest notes', connections: 'Connections', usage: 'Usage', widget: 'Widget',
} as const satisfies Record<DashboardCardKind, MessageKey>
type Place = NoticePage | 'One DB' | 'Connections'
/** How soon something that changed by itself, such as a file of another app that became a record, is on the screen. */
const LOOK_MS = 60_000
const SHOWN = 8, NOTES = 4
const sameDay = (a: Date, b: Date) => a.toDateString() === b.toDateString()
/** By how many pixels an arrow key changes the size of a card, and with Shift. */
const STEP = 16, LONG_STEP = 64
/** The form of a widget is as high as it needs to be, and not narrower than this. */
const FORM_WIDTH = 340
const withRoomForForm = (card: ArrangedCard, row: number): ArrangedCard => {
  const width = Math.max(card.width, sharesOfRow({ left: 0, width: Math.min(FORM_WIDTH, row) }, row).width)
  return { id: card.id, width, ...(card.x !== undefined && { x: Math.min(card.x, roundShare(1 - width)) }) }
}

/** The time, with every second that somebody can see it. */
function useNow() {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const tick = () => { if (document.visibilityState !== 'hidden') setNow(Date.now()) }
    tick(); const timer = setInterval(tick, 1000); document.addEventListener('visibilitychange', tick)
    return () => { clearInterval(timer); document.removeEventListener('visibilitychange', tick) }
  }, [])
  return now
}

interface Entry { id: string; at?: number; end?: number; title: string; record?: OneDbRecord }
/**
 * What today has: events, what is due, and the jobs of the person that will run. Jobs of Solum itself stay in the
 * Scheduler, and are here only when one needs something (its last run failed). Without a time first, then by it.
 */
export function todayOf(data: Pick<Bootstrap, 'records' | 'jobs' | 'nextRuns'>, now: number, nameOf: (job: Bootstrap['jobs'][number]) => string): Entry[] {
  const day = new Date(now), entries: Entry[] = []
  for (const record of data.records) {
    if (record.type !== 'event' && record.type !== 'task') continue
    const value = record.startAt || record.dueAt
    if (!value || record.status === 'archived' || record.type === 'task' && record.status === 'done') continue
    const start = dateOf(value), end = record.startAt && record.endAt ? dateOf(record.endAt) : undefined
    // One over several days is also today's, up to its end.
    if (!sameDay(start, day) && !(end && start.getTime() < now && (record.endAt!.length === 10 ? sameDay(end, day) || end.getTime() > now : end.getTime() > now))) continue
    entries.push({ id: record.id, title: record.title, record, ...(value.length > 10 && sameDay(start, day) && { at: start.getTime() }), ...(end && record.endAt!.length > 10 && { end: end.getTime() }) })
  }
  for (const job of data.jobs) {
    // The person's own jobs, and any job that failed and needs something.
    if (!(job.type === 'own' || job.type === 'custom' || job.lastStatus === 'error')) continue
    const next = job.enabled && data.nextRuns[job.id] ? Date.parse(data.nextRuns[job.id]) : NaN
    if (Number.isFinite(next) && sameDay(new Date(next), day)) entries.push({ id: 'job:' + job.id, title: nameOf(job), at: next })
  }
  return entries.sort((a, b) => (a.at ?? 0) - (b.at ?? 0))
}

/** Opens a page, or the record or the run of a job that is meant on it, over this screen. */
type Go = (place: Place, id?: string, jobId?: string) => void

function Today({ data, open, go }: { data: Bootstrap; open: (id: string) => void; go: Go }) {
  const { t, locale } = useI18n(), now = useNow()
  // The list only changes with the data or the minute, and the time beside it each second.
  const minute = Math.floor(now / 60_000)
  const entries = useMemo(() => todayOf(data, minute * 60_000, job => jobName(job.id, job.type, job.name, t)), [data, minute, t])
  const time = (at: number) => new Date(at).toLocaleTimeString(intlLocale(locale), { hour: 'numeric', minute: '2-digit' })
  const over = (entry: Entry) => entry.at !== undefined && (entry.end ?? entry.at) < now
  const next = entries.find(entry => entry.at !== undefined && entry.at > now)
  // What is over makes room first, and of that what is over for longest.
  const extra = new Set([...entries.filter(entry => !over(entry)), ...entries.filter(over).reverse()].slice(SHOWN))
  const mark = entries.find(entry => entry.at !== undefined && !over(entry))
  // How long it is until then stands apart, so that it is still there when a small card cuts the title. A smaller one leaves the lead out.
  const [lead, between, after] = next ? t('Next: {what}, {when}', { what: '\n', when: '\n' }).split('\n') : []
  return <>
    <p className="first-clock"><span>{new Date(now).toLocaleDateString(intlLocale(locale), { weekday: 'long', month: 'long', day: 'numeric' })}</span><ClockTime now={new Date(now)}/></p>
    {next && <p className="first-next"><span><span className="first-lead">{lead}</span>{next.title}{between}</span><span>{timeLeft(next.at! - now, locale, t)}{after}</span></p>}
    <StoppedCalendars records={data.records} always fresh={data}/>
    {!entries.length && <div className="space-y-2"><p className="muted">{t('Events and what is due today will show here.')}</p>
      <button type="button" className="btn" onClick={() => go('Connections')}>{t('Connect a calendar')}</button></div>}
    <CardList items={entries} extra={entry => extra.has(entry)} marks={entry => ({ 'data-over': over(entry) || undefined, 'data-now': entry === mark || undefined, 'data-next': entry === next || undefined })}>{entry => <button type="button" onClick={() => entry.record ? open(entry.id) : go('Scheduler', undefined, entry.id.slice('job:'.length))}>
      <span className="first-when">{entry.at === undefined ? t('Today') : time(entry.at)}</span><LineTitle title={entry.title} example={entry.record && isExample(entry.record)}/></button>}</CardList>
  </>
}

function RecordLine({ record, open }: { record: OneDbRecord; open: (id: string) => void }) {
  const { locale } = useI18n(), at = record.dueAt ?? record.startAt
  return <button type="button" onClick={() => open(record.id)}><LineTitle title={record.title} example={isExample(record)}/>{at && <span className="first-meta muted">{shortDate(at, locale)}</span>}</button>
}

function Tasks({ data, card, open, newRecord }: { data: Bootstrap; card: DashboardCard; open: (id: string) => void; newRecord?: () => void }) {
  const { t } = useI18n()
  const board = card.boardId && data.evaluatedDashboards.find(({ dashboard }) => dashboard.id === card.boardId)
  const tasks = data.records.filter(record => record.type === 'task')
  // A new task is in the inbox until somebody sorts it, and it waits just the same.
  const groups = ([['in_progress', 'In Progress'], ['todo', 'To Do'], ['inbox', 'Inbox']] as const).map(([status, label]) => ({ label, items: tasks.filter(task => task.status === status) }))
  if (board) return <DashboardPicker boards={[board]} records={data.records} onRecordSelect={record => open(record.id)}/>
  if (groups.every(({ items }) => !items.length)) return <div className="space-y-2"><p className="muted">{t('Tasks you add will show here.')}</p>
    {newRecord && <button type="button" className="btn" onClick={newRecord}>{t('Write your first task')}</button>}</div>
  return <>{groups.filter(({ items }) => items.length).map(({ label, items }) => <section key={label} aria-label={t(label)}>
    <h4>{t(label)} <span className="muted">{items.length}</span></h4>
    <CardList items={items} extra={(_, at) => at >= SHOWN / 2} total={items.length}>{task => <RecordLine record={task} open={open}/>}</CardList>
  </section>)}</>
}

function Notices({ data, go, list }: { data: Bootstrap; go: Go; /** For one about several records. */ list: (title: string, ids: readonly string[]) => void }) {
  const { t } = useI18n(), api = useApi(), words = useWords(data.activeMemorySystem, assistantIdentity(data.settings.general).assistantName)
  const [notices, setNotices] = useState<Notice[]>(), [failed, setFailed] = useState(false)
  useEffect(() => {
    let live = true
    const look = () => { if (document.visibilityState !== 'hidden') void api.notices().then(({ notices }) => { if (live) setNotices(notices) }, () => { if (live) setFailed(true) }) }
    look(); const timer = setInterval(look, LOOK_MS)
    return () => { live = false; clearInterval(timer) }
  }, [api, data])
  if (!notices) return <p className="muted" role="status">{t(failed ? 'The notices could not be read. Solum tries it again.' : 'Loading…')}</p>
  if (!notices.length) return <p className="muted">{t('No notices.')}</p>
  return <CardList items={notices} extra={(_, at) => at >= NOTES} total={notices.length}>{notice => <button type="button" onClick={() => { if (notice.kind === 'due' && notice.records.length > 1) list(words(notice).title, notice.records.map(({ id }) => id)); else { pointAt(notice); go(...placeOf(notice)) } }}>
    {!notice.seen && <StatusDot tone="info" label={t('Not seen yet')}/>}<LineTitle title={words(notice).title}/></button>}</CardList>
}

type CardAct = MenuEntry & ContextMenuItem
/** One card on the first screen. It is moved by its surface, resized at its edges and its corner, and its menu has the rest. */
function FirstScreenCard({ card, name, place, count, editable, board, acts, form, running, icon, endSteps, children }: {
  card: DashboardCard; name: string; place: number; count: number; editable: boolean; board: ReturnType<typeof useCardBoard>['board']
  acts: () => CardAct[]; form?: ReactNode; running?: boolean; icon?: ReactNode; endSteps: () => void; children: ReactNode
}) {
  const { t } = useI18n(), context = useContextMenu(acts), describedBy = useId(), keys = useId()
  const resizes = (grip: 'end' | 'bottom' | 'corner') => (event: PointerEvent<HTMLElement>) => board.current?.stretch(event, card.id, grip)
  const step = (event: KeyboardEvent) => {
    const by = event.shiftKey ? LONG_STEP : STEP
    const size = { ArrowRight: { width: by }, ArrowLeft: { width: -by }, ArrowDown: { height: by }, ArrowUp: { height: -by } }[event.key]
    if (!size) return
    event.preventDefault(); board.current?.step(card.id, size)
  }
  return <section ref={context.ref} onContextMenu={context.onContextMenu} data-card-id={card.id} className="card first-card" data-kind={card.kind} data-running={running || undefined}
    onPointerDown={editable ? event => board.current?.grab(event, card.id) : undefined} aria-label={name} aria-describedby={describedBy}>
    <span id={describedBy} className="sr-only">{t('Card {name}, {place} of {count}', { name, place, count })}</span>
    <CardFace name={name} icon={icon} form={form} menu={editable && <MenuButton className="icon first-card-menu-button" label={t('Card options for {name}', { name })} entries={acts()} onChoose={id => void acts().find(act => act.id === id)?.run?.()}><MoreHorizontal aria-hidden="true"/></MenuButton>}>{children}</CardFace>
    {editable && !form && <>
      <span className="first-card-edge" data-edge="end" onPointerDown={resizes('end')}/>
      <span className="first-card-edge" data-edge="bottom" onPointerDown={resizes('bottom')}/>
      <button type="button" className="first-card-resize" aria-label={t('Resize {item}', { item: name })} aria-describedby={keys} title={t('Resize {item}', { item: name })} onPointerDown={resizes('corner')} onKeyDown={step} onBlur={endSteps}><span aria-hidden="true"/></button>
      <span id={keys} className="sr-only">{t('The arrow keys change the size, and with Shift in larger steps.')}</span>
    </>}
  </section>
}

/**
 * The first screen: what goes on now, what today has, and what waits. It only shows and leads on. Everything on it comes from what the
 * app has already, and it goes on by itself: the time each second, what runs with each look at it, and the rest within a minute.
 * Cards stand where the person puts them and are as large as they make them (see cardBoard.ts). A hidden one comes back from "Add a card".
 */
export function FirstScreen({ data, activity, quotas, refresh, open, go, openModelSettings, chooseMemory, writeNote, newRecord, askInChat, chatModel }: {
  chatModel?: string
  data: Bootstrap; activity: LiveActivityData; quotas?: QuotaStatus[]; refresh: () => Promise<unknown>
  open: (recordId: string) => void; go: Go; openModelSettings: () => void
  /** Opens Setup on its Workspace & Memory page, from the one-time line of a Setup that skipped it (issue 935). */
  chooseMemory: () => void
  /** Opens the quick note. */
  writeNote?: () => void
  /** Opens a new record, such as the first task. */
  newRecord?: () => void
  /** Opens the chat over this screen: with a question in its field, or for a change of this widget. */
  askInChat?: (what: { question: string } | { change: { id: string; title: string } }) => void
}) {
  const { t } = useI18n(), stored = useFirstScreenLayout(), api = useApi()
  // Whether a widget is there is known here, and where it stands and whether it is hidden in the layout.
  const { widgets, failed, look } = useWidgets(data, stored.layout?.cards.flatMap(card => card.hidden && card.widgetId ? [card.widgetId] : [])), widgetOf = (card: DashboardCard) => widgets?.find(({ id }) => id === card.widgetId)
  const layout = useMemo(() => stored.layout && widgets ? withWidgetCards(stored.layout, widgets.map(({ id }) => id)) : stored.layout, [stored.layout, widgets])
  const [adding, setAdding] = useState(false), [changing, setChanging] = useState<string>(), [said, setSaid] = useState('')
  const [last, setLast] = useState<{ said: string; undo?: () => Promise<unknown> }>()
  const [working, setWorking] = useState(false), [problem, setProblem] = useState('')
  useEffect(() => widgetsForChat.onRestore(owner => {
    if (owner !== api) return
    setLast(undefined)
    void stored.reload()
  }), [api, stored.reload])
  const [starting, setStarting] = useState(false)
  /** The records of one notice, over this screen. */
  const [several, setSeveral] = useState<{ title: string; ids: readonly string[] }>()
  /** The one-time line about the memory that Setup skipped (issue 935), and its own busy and error states. */
  const [closingMemory, setClosingMemory] = useState(false), [memoryProblem, setMemoryProblem] = useState('')
  const activeMemory = data.memoryStatuses.find(status => status.kind === data.activeMemorySystem)
  const memoryReminder = data.settings.general.onboardingCompleted && !data.settings.general.memoryChoiceOffered && !activeMemory?.connected
  const currentMemory = activeMemory && activeMemory.connected !== false && (activeMemory.name ?? memoryNames[data.activeMemorySystem])
  const closeMemoryReminder = () => {
    if (closingMemory) return
    setClosingMemory(true); setMemoryProblem('')
    void api.updateSettings({ general: { memoryChoiceOffered: true } }).then(() => refresh()).catch(error => setMemoryProblem(errorMessage(error))).finally(() => setClosingMemory(false))
  }
  async function showExamples() {
    if (starting) return
    setStarting(true); setProblem('')
    try { await api.seedExamples(); await refresh() }
    catch (error) { setProblem(errorMessage(error)) }
    finally { setStarting(false) }
  }
  const addCard = useRef<HTMLButtonElement>(null), undoes = useRef<HTMLButtonElement>(null), focusUndo = useRef(false)
  const sizeOf = useCallback((card: DashboardCard) => widgets?.find(({ id }) => id === card.widgetId)?.widget.size, [widgets])
  /** The card whose widget is changed by hand, as large as it is without the form. */
  const behindForm = useRef<ArrangedCard>(undefined)
  const { grid, marks, board, width, inOrder } = useCardBoard(
    useCallback((row: number) => {
      const now = layout && arrangeDashboard(layout, row, sizeOf), id = changing && layout?.cards.find(card => card.widgetId === changing)?.id
      behindForm.current = id ? now?.cards.find(card => card.id === id) : undefined
      return now && { ...now, cards: now.cards.map(card => card === behindForm.current ? withRoomForForm(card, row) : card) }
    }, [changing, layout, sizeOf]),
    change => keep(change),
  )
  const base = layout ? orderedDashboardCards(layout, width) : [], shown = base.filter(card => !card.hidden), hidden = base.filter(card => card.hidden)
  const empty = !!layout && !shown.length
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
  const notes = useMemo(() => data.records.filter(record => record.type === 'note' && record.status !== 'archived').sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)), [data.records])
  const answering = data.models.filter(model => model.available && !model.account && isLanguageModel(model,data.settings.memory?.embeddingModel))
  const chosen = chatModel && everyModel(data).find(item => item.id === chatModel && item.available && (isLanguageModel(item,data.settings.memory?.embeddingModel) || isChoosing(item.id)))
  const body = useCallback((card: DashboardCard): ReactNode => {
    switch (card.kind) {
      case 'today-calendar': return <Today data={data} open={open} go={go}/>
      case 'live-activity': return <LiveActivity activity={activity} models={data.homeModels ?? data.models} onOpenModelSettings={openModelSettings} onOpenRecord={open}/>
      case 'onedb-board': return <Tasks data={data} card={card} open={open} newRecord={newRecord}/>
      case 'notifications': return <Notices data={data} go={go} list={(title, ids) => setSeveral({ title, ids })}/>
      case 'notes': return notes.length ? <CardList items={notes} extra={(_, at) => at >= NOTES}>{note => <button type="button" onClick={() => open(note.id)}><LineTitle title={note.title} example={isExample(note)}/></button>}</CardList>
        : <div className="space-y-2"><p className="muted">{t('Notes you write will show here.')}</p>{writeNote && <button type="button" className="btn" onClick={() => writeNote()}>{t('Write your first note')}</button>}</div>
      case 'connections': return <>{chosen&&<p className="muted"><span className="first-lead">{t('Chat model')} · </span>{modelLabel(chosen.id,everyModel(data),t)}</p>}{(answering.length>0||!chosen)&&<p className="muted">{answering.length ? <><span className="first-lead">{t('AI that can answer: {names}', { names: '' })}</span>{[...new Set(answering.map(model => model.name))].slice(0, NOTES).join(', ')}</> : t('No AI is connected yet.')}</p>}<div className="flex flex-wrap gap-2 mt-2">{!answering.length&&!chosen&&<button type="button" className="btn" onClick={openModelSettings}>{t('Connect an AI')}</button>}<button type="button" className="btn" aria-label={t('Open: {title}', { title: t('Connections') })} onClick={() => go('Connections')}>{t('Open')}</button></div></>
      case 'usage': return <FirstScreenUsage data={data} live={quotas} open={() => go('Usage')}/>
      default: return null
    }
  }, [activity, answering, chosen, data, go, newRecord, notes, open, openModelSettings, quotas, t, writeNote])
  const editing = !!layout && (stored.status === 'ready' || stored.status === 'saving')
  /** The card whose size the arrow keys change now, and the layout before the first of them, so that one Undo takes all of them back. */
  const steps = useRef<{ id: string; before: DashboardLayout }>(undefined)
  /** Saves one change and keeps the way back to what was there before it. */
  const apply = async (next: DashboardLayout, word: string, before: DashboardLayout = layout!) => {
    if (!layout) return false
    setSaid(''); setProblem('')
    const saved = await stored.save(next)
    if (saved && next.cards.some((card, index) => card.hidden !== before.cards[index]?.hidden)) widgetsForChat.editedOnDashboard()
    if (saved) { setLast({ said: word, undo: () => stored.save(before) }); setSaid(word); return true }
    return false
  }
  const takeBack = async () => {
    if (!last?.undo || working) return
    steps.current = undefined
    setWorking(true); setProblem('')
    try { if (await last.undo()) { await look(); widgetsForChat.editedOnDashboard(); setLast(undefined); setSaid(t('That is taken back.')) } }
    catch (failure) { setProblem(errorMessage(failure)) }
    finally { setWorking(false) }
  }
  useEffect(() => {
    if (last?.undo && focusUndo.current) { focusUndo.current = false; undoes.current?.focus() }
  }, [last])
  const movedTo = (id: string, order: readonly string[]) => t('{item} is now at place {place} of {count}.', { item: nameOf(base.find(card => card.id === id)!), place: order.indexOf(id) + 1, count: order.length })
  /** Keeps what the person has done with the board. */
  function keep({ id, what, width, cards, size }: BoardChange) {
    const card = base.find(one => one.id === id)
    if (!layout || !editing || !card) return Promise.resolve(false)
    const before = what === 'stepped' && steps.current?.id === id ? steps.current.before : layout
    steps.current = what === 'stepped' ? { id, before } : undefined
    const { current: behind } = behindForm
    const next = placeDashboardCards(layout, cards.map(place => ({ ...place, ...(place.id === behind?.id && { width: behind.width, height: behind.height, x: place.id === id ? place.x : behind.x ?? place.x }), size: sizeOf(base.find(one => one.id === place.id)!) })), width)
    return apply(next, what === 'moved' ? movedTo(id, cards.map(({ id }) => id)) : what === 'fitted' ? t('{item} is as high as its content again.', { item: nameOf(card) }) : t('{item} is now {width} pixels wide and {height} high.', { item: nameOf(card), ...size }), before)
  }
  /** One place further in the order. Once somebody has put a card anywhere, it changes places with the next one. */
  const moveBy = (id: string, direction: -1 | 1) => {
    if (!layout || !editing) return
    if (shown.some(card => card.place || card.narrowPlace)) { board.current?.exchange(id, direction); return }
    const order = shown.map(card => card.id), to = order.indexOf(id) + direction
    if (!order[to]) return
    const at = base.findIndex(card => card.id === order[to])
    order.splice(to - direction, 1); order.splice(to, 0, id)
    void apply(moveDashboardCard(layout, id, at, width), movedTo(id, order))
  }
  const hideCard = (id: string) => {
    if (!layout || !editing) return
    const card = layout.cards.find(one => one.id === id); if (!card) return
    void apply(setDashboardCardHidden(layout, id, true), t('{item} is hidden.', { item: nameOf(card) })).then(saved => {
      if (saved) requestAnimationFrame(() => (addCard.current ?? document.querySelector<HTMLElement>('.first-footer .btn'))?.focus())
    })
  }
  const showCard = (id: string) => {
    if (!layout || !editing) return
    const card = layout.cards.find(one => one.id === id); if (!card) return
    void apply(setDashboardCardHidden(layout, id, false), t('{item} is shown again.', { item: nameOf(card) })).then(saved => {
      if (saved) requestAnimationFrame(() => document.querySelector<HTMLElement>(`[data-card-id="${id.replace(/["\\]/g, '\\$&')}"] .first-card-menu-button`)?.focus())
    })
  }
  const reset = () => {
    if (!layout || !editing) return
    const before = layout, word = t('The first screen is as it was at first.')
    steps.current = undefined; setSaid(''); setProblem('')
    void stored.reset().then(saved => { if (saved) { widgetsForChat.editedOnDashboard(); setLast({ said: word, undo: () => stored.save(before) }); setSaid(word) } })
  }
  /** Changes one of the person's own widgets, and keeps the way back. */
  const changeWidget = async (key: string, what: () => Promise<{ said: string; undo?: () => Promise<unknown> }>) => {
    if (working) return false
    setWorking(true); setProblem(''); setSaid('')
    try {
      const done = await what()
      await look()
      widgetsForChat.editedOnDashboard()
      if (key === 'remove') focusUndo.current = true
      setLast(done); setSaid(done.said); setChanging(undefined)
      return true
    } catch (failure) { setProblem(errorMessage(failure)); return false }
    finally { setWorking(false) }
  }
  const removeWidget = (made: SavedWidget) => changeWidget('remove', async () => {
    const { id, updatedAt, widget: { title } } = made, gone = await api.removeWidget(id, updatedAt)
    return { said: t('“{name}” is removed.', { name: title }), undo: () => api.addWidget(gone) }
  })
  /** What the menu of a card offers, from its button and on a right click. */
  const actsOf = (card: DashboardCard, at: number, own?: SavedWidget): CardAct[] => [
    { id: 'up', label: t('Move up'), disabled: !editing || !at, run: () => moveBy(card.id, -1) },
    { id: 'down', label: t('Move down'), disabled: !editing || at === shown.length - 1, run: () => moveBy(card.id, 1) },
    { id: 'fit', label: t('Fit to content'), disabled: !editing || !(width === 'narrow' && card.narrowPlace || card.place)?.height, run: () => board.current?.fit(card.id) },
    ...(own ? [{ id: 'edit', label: t('Edit'), apart: true, run: () => setChanging(changing === own.id ? undefined : own.id) }, { id: 'remove', label: t('Remove'), run: () => void removeWidget(own) }] : []),
    { id: 'hide', label: t('Hide'), disabled: !editing, apart: true, run: () => hideCard(card.id) },
    { id: 'reset', label: t('Reset the dashboard'), disabled: !editing || !layout || isFirstArrangement(layout), run: reset },
  ]
  return <div className="first-screen">
    {memoryReminder && <section className="card first-memory-choice" aria-label={t('Choose a memory')}>
      <div className="min-w-0">
        <p>{t('You have not chosen a memory yet.')}</p>
        {currentMemory && <p className="muted">{t('{name} is in use now.', { name: currentMemory })}</p>}
        {memoryProblem && <p role="alert">{memoryProblem}</p>}
      </div>
      <div className="actions">
        <button type="button" className="btn primary" onClick={chooseMemory}>{t('Choose a memory')}</button>
        <button type="button" className="btn" disabled={closingMemory} onClick={closeMemoryReminder}>{t('Do not show this again')}</button>
      </div>
    </section>}
    {!empty && <div className="first-brief"><MorningBrief data={data} open={open} go={go}/></div>}
    {!data.records.some(record => record.type !== 'capture') && !(data.examples?.count) && <section className="card space-y-3 example-empty">
      <p className="muted">{t('This workspace is empty. Add a record, or look around with examples you can remove whenever you like.')}</p>
      <button type="button" className="btn primary" disabled={starting} onClick={() => void showExamples()}>{t('Show me with examples')}</button>
      {problem && <p role="alert">{problem}</p>}</section>}
    {empty && <p className="muted">{t('Every part is hidden. Choose “Add a card” to show one again.')}</p>}
    <div ref={grid} className="first-grid">
      {inOrder(shown).map(card => {
        const at = shown.indexOf(card), own = card.kind === 'widget' ? widgetOf(card) : undefined
        return <FirstScreenCard key={card.id} card={card} name={nameOf(card)} place={at + 1} count={shown.length} editable={editing} board={board} acts={() => actsOf(card, at, own)} endSteps={() => { steps.current = undefined }}
          form={own && changing === own.id ? <WidgetForm key={own.id + own.updatedAt} made={own} models={data.models} busy={working} close={() => setChanging(undefined)} ask={inChat && (() => inChat({ change: { id: own.id, title: own.widget.title } }))}
            save={widget => changeWidget('change', async () => { const now = await api.changeWidget(own.id, { widget, seen: own.updatedAt, agreed: true }); return { said: t('“{name}” is changed.', { name: widget.title }), undo: () => api.changeWidget(own.id, { widget: own.widget, seen: now.updatedAt, agreed: true }) } })}/> : undefined}
          running={card.kind === 'live-activity' && activity.running > 0} icon={card.kind === 'today-calendar' ? <CalendarDays aria-hidden="true"/> : undefined}>
          {card.kind === 'widget' ? <WidgetCard made={own} models={data.models} failed={failed} look={look} refresh={refresh} acts={{ open, writeNote, ask: askInChat && (question => askInChat({ question })) }}/> : body(card)}
        </FirstScreenCard>
      })}
      <div ref={marks} aria-hidden="true"/>
    </div>
    {problem && <p role="alert">{problem}</p>}
    {layout && !editing && stored.status === 'loading' && <p role="status" className="sr-only">{t('Loading…')}</p>}
    {layout && <div className="first-footer">
      {editing && <button ref={addCard} type="button" className="btn" aria-haspopup="dialog" aria-expanded={adding} onClick={() => { setAdding(value => !value); setChanging(undefined) }}><Plus aria-hidden="true"/>{t('Add a card')}</button>}
      {editing && <button type="button" className="btn" disabled={isFirstArrangement(layout)} onClick={reset}>{t('Reset the dashboard')}</button>}
    </div>}
    {adding && editing && <section className="card first-add-panel" aria-label={t('Add a card')}>
      <div className="first-add-heading"><h3>{t('Add a card')}</h3><button type="button" className="icon" aria-label={t('Close')} title={t('Close')} onClick={() => setAdding(false)}><X/></button></div>
      <h4>{t('Hidden cards')}</h4>
      {hidden.length ? <ul className="first-add-list">{hidden.map(card => {
        const name = nameOf(card)
        return <li key={card.id}><span className="min-w-0" dir="auto">{name}</span>
          <button type="button" className="btn" aria-label={t('Show {item} on the first screen', { item: name })} onClick={() => showCard(card.id)}>{t('Show')}</button>
        </li>
      })}</ul> : <p className="muted">{t('Every card is on the screen.')}</p>}
      <AddWidget models={data.models} busy={working} ask={inChat && ((question = t('Make me a widget that shows') + ' ') => inChat({ question }))}
        add={widget => changeWidget('add', async () => { const { id, updatedAt } = await api.addWidget({ widget }); return { said: t('“{name}” is on the first screen.', { name: widget.title }), undo: () => api.removeWidget(id, updatedAt) } })}/>
    </section>}
    {stored.status === 'unverified' && <div className="space-y-2"><p role="alert" className="muted">{t('The arrangement could not be read or saved. Refresh before changing it.')}</p>
      <button type="button" className="btn" onClick={() => void stored.reload()}>{t('Refresh')}</button></div>}
    {several && <Modal size="list" reading title={several.title} close={() => setSeveral(undefined)} actions={<OpenPage page="One DB" go={() => go('One DB')}/>}>
      <div className="page first-whole"><ul className="first-list">{data.records.filter(({ id }) => several.ids.includes(id)).map(record => <li key={record.id}><RecordLine record={record} open={open}/></li>)}</ul></div>
    </Modal>}
    {(last || said) && <div className="first-status"><span role="status" className="muted">{said || last?.said}</span>
      {last?.undo && <button ref={undoes} type="button" className="btn" disabled={working || !editing} onClick={() => void takeBack()}><Undo2 aria-hidden="true"/>{t('Undo')}</button>}</div>}
  </div>
}

export type { SavedWidget }
