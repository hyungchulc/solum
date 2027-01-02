import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react'
import { CalendarDays, MoreHorizontal, Plus, Undo2, X } from 'lucide-react'
import { DASHBOARD_CARD_DEFAULT_SPANS, moveDashboardCard, orderedDashboardCards, setDashboardCardHidden, setDashboardCardSpan, withWidgetCards, type DashboardCard, type DashboardCardKind, type DashboardLayout, type DashboardWidth } from '../../../../packages/core/src/settings/dashboardLayout'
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
import { DashboardPicker } from './Dashboard'
import { FirstScreenUsage } from './FirstScreenUsage'
import { LiveActivity, type LiveActivityData } from './LiveActivity'
import { modelLabel } from './ModelPicker'
import { MorningBrief } from './MorningBrief'
import { placeOf, pointAt, useWords, type NoticePage } from './NoticeCenter'
import { OpenPage } from './PageWindow'
import { StoppedCalendars } from './StoppedCalendars'
import { dateOf, errorMessage, memoryNames, Modal, shortDate, StatusDot } from './ui'
import { WidgetCard } from './WidgetCard'
import { AddWidget, WidgetForm } from './WidgetForms'
import { keepsNativeMenu, useContextMenu, type ContextMenuItems } from '../contextMenu'
import { isExample } from './Examples'
import { LineTitle } from './LineTitle'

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
/** The gap between cards, and the width of a narrow window where the grid has two columns (as in index.css). */
const GAP = 14
const NARROW_QUERY = '(max-width: 1100px)'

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

/** Whether the window is at the narrow two-column width. */
function useNarrow() {
  const [narrow, setNarrow] = useState(() => typeof window !== 'undefined' && !!window.matchMedia?.(NARROW_QUERY).matches)
  useEffect(() => {
    const media = window.matchMedia?.(NARROW_QUERY)
    if (!media) return
    const look = () => setNarrow(media.matches)
    look(); media.addEventListener?.('change', look)
    return () => media.removeEventListener?.('change', look)
  }, [])
  return narrow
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

/** Without `all`, which shows the rest in a window, it is that window and has everything. */
function Today({ data, now, open, go, all }: { data: Bootstrap; now: number; open: (id: string) => void; go: Go; all?: () => void }) {
  const { t, locale } = useI18n()
  // The list only changes with the data or the minute, and the time beside it each second.
  const minute = Math.floor(now / 60_000)
  const entries = useMemo(() => todayOf(data, minute * 60_000, job => jobName(job.id, job.type, job.name, t)), [data, minute, t])
  const time = (at: number) => new Date(at).toLocaleTimeString(intlLocale(locale), { hour: 'numeric', minute: '2-digit' })
  const over = (entry: Entry) => entry.at !== undefined && (entry.end ?? entry.at) < now
  const next = entries.find(entry => entry.at !== undefined && entry.at > now)
  // What is over makes room first.
  const listed = all && entries.length > SHOWN ? [...entries.filter(entry => !over(entry)), ...entries.filter(over)].slice(0, SHOWN).sort((a, b) => entries.indexOf(a) - entries.indexOf(b)) : entries
  const mark = listed.findIndex(entry => entry.at !== undefined && !over(entry))
  return <>
    {all && <p className="first-clock"><span>{new Date(now).toLocaleDateString(intlLocale(locale), { weekday: 'long', month: 'long', day: 'numeric' })}</span><time>{new Date(now).toLocaleTimeString(intlLocale(locale))}</time></p>}
    {all && next && <p className="muted">{t('Next: {what}, {when}', { what: next.title, when: timeLeft(next.at! - now, locale, t) })}</p>}
    <StoppedCalendars records={data.records} always fresh={data}/>
    {!entries.length && <div className="space-y-2"><p className="muted">{t('Events and what is due today will show here.')}</p>
      <button type="button" className="btn" onClick={() => go('Connections')}>{t('Connect a calendar')}</button></div>}
    <ul className="first-list">{listed.map((entry, i) => <li key={entry.id} data-over={over(entry) || undefined} data-now={i === mark || undefined}>
      <button type="button" onClick={() => entry.record ? open(entry.id) : go('Scheduler', undefined, entry.id.slice('job:'.length))}>
        <span className="first-when">{entry.at === undefined ? t('Today') : time(entry.at)}</span><LineTitle title={entry.title} example={entry.record && isExample(entry.record)}/></button></li>)}</ul>
    {all && entries.length > listed.length && <button type="button" className="btn" onClick={all}>{t('{count} more', { count: entries.length - listed.length })}</button>}
  </>
}

function RecordList({ records, open }: { records: OneDbRecord[]; open: (id: string) => void }) {
  const { locale } = useI18n()
  return <ul className="first-list">{records.map(record => <li key={record.id}><button type="button" onClick={() => open(record.id)}>
    <LineTitle title={record.title} example={isExample(record)}/>{(record.dueAt ?? record.startAt) && <span className="first-meta muted">{shortDate((record.dueAt ?? record.startAt)!, locale)}</span>}</button></li>)}</ul>
}

/** `all` as in `Today`. */
function Tasks({ data, card, open, all, newRecord }: { data: Bootstrap; card: DashboardCard; open: (id: string) => void; all?: () => void; newRecord?: () => void }) {
  const { t } = useI18n()
  const board = card.boardId && data.evaluatedDashboards.find(({ dashboard }) => dashboard.id === card.boardId)
  const tasks = data.records.filter(record => record.type === 'task')
  // A new task is in the inbox until somebody sorts it, and it waits just the same.
  const groups = ([['in_progress', 'In Progress'], ['todo', 'To Do'], ['inbox', 'Inbox']] as const).map(([status, label]) => ({ label, items: tasks.filter(task => task.status === status) }))
  if (board) return <DashboardPicker boards={[board]} records={data.records} onRecordSelect={record => open(record.id)}/>
  if (groups.every(({ items }) => !items.length)) return <div className="space-y-2"><p className="muted">{t('Tasks you add will show here.')}</p>
    {newRecord && <button type="button" className="btn" onClick={newRecord}>{t('Write your first task')}</button>}</div>
  const more = groups.reduce((sum, { items }) => sum + Math.max(0, items.length - SHOWN / 2), 0)
  return <>{groups.filter(({ items }) => items.length).map(({ label, items }) => <section key={label} aria-label={t(label)}>
    <h4>{t(label)} <span className="muted">{items.length}</span></h4>
    <RecordList records={all ? items.slice(0, SHOWN / 2) : items} open={open}/>
  </section>)}
  {all && !!more && <button type="button" className="btn" onClick={all}>{t('{count} more', { count: more })}</button>}</>
}

function Notices({ data, go, list }: { data: Bootstrap; go: Go; /** For one about several records. */ list: (title: string, ids: readonly string[]) => void }) {
  const { t } = useI18n(), api = useApi(), words = useWords(data.activeMemorySystem)
  const [notices, setNotices] = useState<Notice[]>(), [failed, setFailed] = useState(false)
  useEffect(() => {
    let live = true
    const look = () => { if (document.visibilityState !== 'hidden') void api.notices().then(({ notices }) => { if (live) setNotices(notices) }, () => { if (live) setFailed(true) }) }
    look(); const timer = setInterval(look, LOOK_MS)
    return () => { live = false; clearInterval(timer) }
  }, [api, data])
  if (!notices) return <p className="muted" role="status">{t(failed ? 'The notices could not be read. Solum tries it again.' : 'Loading…')}</p>
  if (!notices.length) return <p className="muted">{t('No notices.')}</p>
  return <ul className="first-list">{notices.slice(0, NOTES).map(notice => <li key={notice.id}><button type="button" onClick={() => { if (notice.kind === 'due' && notice.records.length > 1) list(words(notice).title, notice.records.map(({ id }) => id)); else { pointAt(notice); go(...placeOf(notice)) } }}>
    {!notice.seen && <StatusDot tone="info" label={t('Not seen yet')}/>}<LineTitle title={words(notice).title}/></button></li>)}</ul>
}

/** One card on the first screen: dragging its surface moves it, its menu offers every change, and its corner changes how many columns it spans. */
function FirstScreenCard({ card, name, place, count, span, narrow, rows, editable, dragging, onDragStart, onMenu, menuOpen, onMenuClose, onMove, onShrink, onGrow, onResizeStart, onHide, widget, onEditWidget, onRemoveWidget, widgetForm, running, icon, contextItems, children }: {
  card: DashboardCard; name: string; place: number; count: number; span: number; narrow: boolean; rows?: number; editable: boolean; dragging: boolean
  onDragStart: (event: ReactPointerEvent<HTMLElement>) => void
  onMenu: () => void; menuOpen: boolean; onMenuClose: () => void
  onMove: (direction: -1 | 1) => void; onShrink: () => void; onGrow: () => void
  onResizeStart: (event: ReactPointerEvent<HTMLElement>) => void; onHide: () => void
  widget?: SavedWidget; onEditWidget?: () => void; onRemoveWidget?: () => void; widgetForm?: ReactNode
  running?: boolean; icon?: ReactNode; contextItems: () => ContextMenuItems; children: ReactNode
}) {
  const { t } = useI18n()
  const context = useContextMenu(contextItems)
  const describedBy = useId(), menuRef = useRef<HTMLDivElement>(null), button = useRef<HTMLButtonElement>(null)
  // From the menu button to the first item, and back on Escape.
  useEffect(() => {
    if (!menuOpen) return
    menuRef.current?.querySelector<HTMLButtonElement>('button:enabled')?.focus()
  }, [menuOpen])
  const closeWithFocus = () => { onMenuClose(); button.current?.focus() }
  // A press anywhere else closes the menu.
  useEffect(() => {
    if (!menuOpen) return
    const outside = (event: PointerEvent) => { if (!(event.target as Element | null)?.closest?.('.first-card-menu, .first-card-menu-button')) onMenuClose() }
    document.addEventListener('pointerdown', outside)
    return () => document.removeEventListener('pointerdown', outside)
  }, [menuOpen, onMenuClose])
  return <section ref={context.ref} onContextMenu={context.onContextMenu} data-card-id={card.id} className="card first-card" data-kind={card.kind} data-dragging={dragging || undefined} data-running={running || undefined}
    onPointerDown={editable ? onDragStart : undefined} style={{ gridColumn: `span ${span}`, ...(rows ? { gridRowEnd: `span ${rows}` } : {}) }} aria-label={name} aria-describedby={describedBy}>
    <span id={describedBy} className="sr-only">{t('Card {name}, {place} of {count}', { name, place, count })}</span>
    <h3>
      {icon}<span className="first-card-name" dir="auto">{name}</span>
      {editable && <button ref={button} type="button" className="icon first-card-menu-button" aria-label={t('Card options for {name}', { name })} aria-haspopup="menu" aria-expanded={menuOpen} onClick={() => menuOpen ? closeWithFocus() : onMenu()}><MoreHorizontal/></button>}
    </h3>
    {menuOpen && <div ref={menuRef} role="menu" aria-label={t('Card options for {name}', { name })} className="first-card-menu"
      onKeyDown={event => { if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); closeWithFocus() } }}>
      <button type="button" role="menuitem" disabled={place === 1} aria-label={t('Move {item} up', { item: name })} onClick={() => { onMove(-1); closeWithFocus() }}>{t('Move up')}</button>
      <button type="button" role="menuitem" disabled={place === count} aria-label={t('Move {item} down', { item: name })} onClick={() => { onMove(1); closeWithFocus() }}>{t('Move down')}</button>
      {!narrow && <>
        <button type="button" role="menuitem" disabled={span <= 1} onClick={() => { onShrink(); closeWithFocus() }}>{t('Smaller')}</button>
        <button type="button" role="menuitem" disabled={span >= 4} onClick={() => { onGrow(); closeWithFocus() }}>{t('Larger')}</button>
      </>}
      <button type="button" role="menuitem" aria-label={t('Hide {item} on the first screen', { item: name })} onClick={onHide}>{t('Hide')}</button>
      {widget && <>
        <button type="button" role="menuitem" aria-label={t('Edit {item}', { item: name })} onClick={() => { onMenuClose(); onEditWidget?.() }}>{t('Edit')}</button>
        <button type="button" role="menuitem" aria-label={t('Remove {item}', { item: name })} onClick={() => { onMenuClose(); onRemoveWidget?.() }}>{t('Remove')}</button>
      </>}
    </div>}
    {widgetForm}
    {children}
    {editable && !narrow && <button type="button" className="icon first-card-resize" aria-label={t('Resize {item}', { item: name })} title={t('Resize {item}', { item: name })}
      onPointerDown={onResizeStart} onKeyDown={event => {
        if (event.key === 'ArrowLeft') { event.preventDefault(); onShrink() }
        else if (event.key === 'ArrowRight') { event.preventDefault(); onGrow() }
      }}><span aria-hidden="true"/></button>}
  </section>
}

/** Where the pointer puts the card that is being moved among the cards on the screen. */
export function droppedOrder(ids: readonly string[], id: string, x: number, y: number, boxes: readonly { id: string; left: number; top: number; right: number; bottom: number }[]): string[] | undefined {
  if (ids.length < 2 || !ids.includes(id)) return undefined
  let nearest: { id: string; distance: number; after: boolean } | undefined
  for (const box of boxes) {
    if (box.id === id) {
      if (x >= box.left && x <= box.right && y >= box.top && y <= box.bottom) return undefined
      continue
    }
    const cx = (box.left + box.right) / 2, cy = (box.top + box.bottom) / 2
    const distance = Math.hypot(x - cx, y - cy)
    const inside = x >= box.left && x <= box.right && y >= box.top && y <= box.bottom
    const after = inside ? y >= cy || (box.bottom - box.top < 40 && x >= cx) : y > cy || (y === cy && x > cx)
    if (inside) { nearest = { id: box.id, distance, after }; break }
    if (!nearest || distance < nearest.distance) nearest = { id: box.id, distance, after }
  }
  if (!nearest) return undefined
  const rest = ids.filter(one => one !== id)
  const at = rest.indexOf(nearest.id) + (nearest.after ? 1 : 0)
  const next = [...rest.slice(0, at), id, ...rest.slice(at)]
  return next.every((one, index) => one === ids[index]) ? undefined : next
}

/**
 * The first screen: what goes on now, what today has, and what waits. It only shows and leads on. Everything on it comes from what the
 * app has already, and it goes on by itself: the time each second, what runs with each look at it, and the rest within a minute.
 * Cards are moved where they are, by dragging their surface or using their menu, resized at their corner, hidden and brought back from "Add a card".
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
  const narrow = useNarrow(), width: DashboardWidth = narrow ? 'narrow' : 'wide'
  const [dragOrder, setDragOrder] = useState<string[] | undefined>(undefined), [draggingId, setDraggingId] = useState<string>()
  const [spanPreview, setSpanPreview] = useState<{ id: string; span: number }>()
  const [menu, setMenu] = useState<string>()
  const [adding, setAdding] = useState(false), [changing, setChanging] = useState<string>()
  const [confirm, setConfirm] = useState(false), [said, setSaid] = useState('')
  const [last, setLast] = useState<{ said: string; undo?: () => Promise<unknown> }>()
  const [working, setWorking] = useState(false), [problem, setProblem] = useState('')
  useEffect(() => widgetsForChat.onRestore(owner => {
    if (owner !== api) return
    setLast(undefined)
    void stored.reload()
  }), [api, stored.reload])
  const [starting, setStarting] = useState(false)
  /** All of what a card shows a part of, or the records of one notice, over this screen. */
  const [whole, setWhole] = useState<{ card: DashboardCard } | { title: string; ids: readonly string[] }>()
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
  const grid = useRef<HTMLDivElement>(null), addCard = useRef<HTMLButtonElement>(null), undoes = useRef<HTMLButtonElement>(null), focusUndo = useRef(false)
  const drag = useRef<AbortController | null>(null)
  useEffect(() => () => drag.current?.abort(), [])
  const [rows, setRows] = useState<Record<string, number>>({})
  const base = layout ? orderedDashboardCards(layout, width) : []
  const shown = useMemo(() => {
    const visible = base.filter(card => !card.hidden)
    if (!dragOrder) return visible
    const byId = new Map(visible.map(card => [card.id, card]))
    const ordered = dragOrder.flatMap(id => byId.get(id) ?? [])
    return ordered.length === visible.length ? ordered : visible
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [layout, width, dragOrder])
  const hidden = base.filter(card => card.hidden)
  const empty = !!layout && !shown.length
  const now = useNow(shown.some(({ kind }) => kind === 'today-calendar'))
  const nameOf = (card: DashboardCard) => card.label ?? widgetOf(card)?.widget.title ?? t(names[card.kind])
  const spanOf = (card: DashboardCard) => card.span ?? (card.kind === 'widget' ? WIDTHS[widgetOf(card)?.widget.size ?? 'medium'] : DASHBOARD_CARD_DEFAULT_SPANS[card.kind])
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
  // A card's height spans that many one-pixel rows, so cards fill the columns from above (masonry in the grid).
  const orderKey = shown.map(card => card.id).join(',')
  useLayoutEffect(() => {
    const element = grid.current
    if (!element || typeof ResizeObserver === 'undefined') return
    const measure = () => {
      const next: Record<string, number> = {}
      for (const card of element.querySelectorAll<HTMLElement>('[data-card-id]')) {
        const height = card.offsetHeight
        if (height > 0 && card.dataset.cardId) next[card.dataset.cardId] = Math.max(1, Math.ceil(height + GAP))
      }
      setRows(old => JSON.stringify(old) === JSON.stringify(next) ? old : next)
    }
    measure()
    const observer = new ResizeObserver(measure)
    for (const card of element.querySelectorAll('[data-card-id]')) observer.observe(card)
    return () => observer.disconnect()
  }, [orderKey, layout, narrow, spanPreview])
  const notes = useMemo(() => data.records.filter(record => record.type === 'note' && record.status !== 'archived').sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).slice(0, NOTES), [data.records])
  const answering = data.models.filter(model => model.available && !model.account && isLanguageModel(model,data.settings.memory?.embeddingModel))
  const chosen = chatModel && everyModel(data).find(item => item.id === chatModel && item.available && (isLanguageModel(item,data.settings.memory?.embeddingModel) || isChoosing(item.id)))
  const body = useCallback((card: DashboardCard): ReactNode => {
    switch (card.kind) {
      case 'live-activity': return <LiveActivity activity={activity} models={data.homeModels ?? data.models} onOpenModelSettings={openModelSettings} onOpenRecord={open}/>
      case 'onedb-board': return <Tasks data={data} card={card} open={open} all={() => setWhole({ card })} newRecord={newRecord}/>
      case 'notifications': return <Notices data={data} go={go} list={(title, ids) => setWhole({ title, ids })}/>
      case 'notes': return notes.length ? <ul className="first-list">{notes.map(note => <li key={note.id}><button type="button" onClick={() => open(note.id)}><LineTitle title={note.title} example={isExample(note)}/></button></li>)}</ul>
        : <div className="space-y-2"><p className="muted">{t('Notes you write will show here.')}</p>{writeNote && <button type="button" className="btn" onClick={() => writeNote()}>{t('Write your first note')}</button>}</div>
      case 'connections': return <>{chosen&&<p className="muted">{t('Chat model')} · {modelLabel(chosen.id,everyModel(data),t)}</p>}{(answering.length>0||!chosen)&&<p className="muted">{answering.length ? t('AI that can answer: {names}', { names: [...new Set(answering.map(model => model.name))].slice(0, NOTES).join(', ') }) : t('No AI is connected yet.')}</p>}<div className="flex flex-wrap gap-2 mt-2">{!answering.length&&!chosen&&<button type="button" className="btn" onClick={openModelSettings}>{t('Connect an AI')}</button>}<button type="button" className="btn" aria-label={t('Open: {title}', { title: t('Connections') })} onClick={() => go('Connections')}>{t('Open')}</button></div></>
      case 'usage': return <FirstScreenUsage data={data} live={quotas} open={() => go('Usage')}/>
      default: return null
    }
  }, [activity, answering, chosen, data, go, newRecord, notes, open, openModelSettings, quotas, t, writeNote])
  const busy = stored.status !== 'ready', editing = !!layout && (stored.status === 'ready' || stored.status === 'saving')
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
    setWorking(true); setProblem('')
    try { if (await last.undo()) { await look(); widgetsForChat.editedOnDashboard(); setLast(undefined); setSaid(t('That is taken back.')) } }
    catch (failure) { setProblem(errorMessage(failure)) }
    finally { setWorking(false) }
  }
  useEffect(() => {
    if (last?.undo && focusUndo.current) { focusUndo.current = false; undoes.current?.focus() }
  }, [last])
  const moveBy = (id: string, direction: -1 | 1) => {
    if (!layout || busy) return
    const all = orderedDashboardCards(layout, width), visible = all.filter(card => !card.hidden).map(card => card.id)
    const from = visible.indexOf(id), to = from + direction
    if (from < 0 || to < 0 || to >= visible.length) return
    const at = all.findIndex(card => card.id === visible[to])
    const card = all.find(one => one.id === id)!
    void apply(moveDashboardCard(layout, id, at, width), t('{item} is now at place {place} of {count}.', { item: nameOf(card), place: to + 1, count: visible.length }))
  }
  const spanBy = (id: string, direction: -1 | 1) => {
    if (!layout || busy || narrow) return
    const card = layout.cards.find(one => one.id === id); if (!card) return
    const span = Math.min(4, Math.max(1, spanOf(card) + direction))
    if (span === spanOf(card)) return
    void apply(setDashboardCardSpan(layout, id, span), t('{item} is now {columns} columns wide.', { item: nameOf(card), columns: span }))
  }
  const hideCard = (id: string) => {
    if (!layout || busy) return
    const card = layout.cards.find(one => one.id === id); if (!card) return
    setMenu(undefined)
    void apply(setDashboardCardHidden(layout, id, true), t('{item} is hidden.', { item: nameOf(card) })).then(saved => {
      if (saved) requestAnimationFrame(() => (addCard.current ?? document.querySelector<HTMLElement>('.first-footer .btn'))?.focus())
    })
  }
  const showCard = (id: string) => {
    if (!layout || busy) return
    const card = layout.cards.find(one => one.id === id); if (!card) return
    void apply(setDashboardCardHidden(layout, id, false), t('{item} is shown again.', { item: nameOf(card) })).then(saved => {
      if (saved) requestAnimationFrame(() => document.querySelector<HTMLElement>(`[data-card-id="${id.replace(/["\\]/g, '\\$&')}"] .first-card-menu-button`)?.focus())
    })
  }
  function dragStart(event: ReactPointerEvent<HTMLElement>, id: string) {
    const surface = grid.current
    if (!surface || !layout || busy || drag.current || event.defaultPrevented || event.button !== 0) return
    // Touch and pen scroll. Modified drags let the user select or extend text on a card.
    if (event.pointerType !== 'mouse' || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return
    const target = event.target
    if (!(target instanceof Element) || keepsNativeMenu(event.nativeEvent)) return
    const control = target.closest('button, a, input, select, textarea, label, summary, dialog, pre, code, [contenteditable], [tabindex], [draggable="true"], [role="menu"], [role="button"], [role="link"]')
    if (control && event.currentTarget.contains(control)) return
    const { pointerId, buttons: startButtons, clientX: startX, clientY: startY } = event
    // WebKit can start a text selection before the first pointermove.
    event.preventDefault()
    const original = shown.map(card => card.id)
    // Hit-test the original slots. Measuring the rearranged cards would move the drop target under a stationary pointer.
    const origin = surface.getBoundingClientRect()
    const boxes = Array.from(surface.querySelectorAll<HTMLElement>('[data-card-id]'), element => {
      const box = element.getBoundingClientRect()
      return { id: element.dataset.cardId!, left: box.left, top: box.top, right: box.right, bottom: box.bottom }
    }).filter(box => box.right > box.left && box.bottom > box.top)
    const stop = new AbortController(), { signal } = stop
    drag.current = stop
    let moved = false
    let preview = original
    const release = () => { stop.abort(); drag.current = null; setDragOrder(undefined); setDraggingId(undefined) }
    const orderAt = (x: number, y: number) => {
      const current = surface.getBoundingClientRect()
      return droppedOrder(original, id, x + origin.left - current.left, y + origin.top - current.top, boxes) ?? original
    }
    // The grid stays mounted when a preview moves its child cards.
    if (surface.setPointerCapture && surface.isConnected) surface.setPointerCapture(pointerId)
    signal.addEventListener('abort', () => {
      if (surface.hasPointerCapture?.(pointerId)) surface.releasePointerCapture(pointerId)
    }, { once: true })
    surface.addEventListener('lostpointercapture', gone => { if (gone.pointerId === pointerId) release() }, { signal })
    document.addEventListener('selectstart', select => select.preventDefault(), { signal })
    window.addEventListener('pointermove', move => {
      if (move.pointerId !== pointerId) return
      // WebKit can report a primary press and its drag with an empty buttons mask.
      if ((startButtons & 1) && !(move.buttons & 1)) { release(); return }
      const distance = Math.hypot(move.clientX - startX, move.clientY - startY)
      if (!moved && distance < 5) return
      if (!moved) {
        moved = true
        const selection = window.getSelection()
        if (selection?.anchorNode && surface.contains(selection.anchorNode)) selection.removeAllRanges()
        setDraggingId(id); setMenu(undefined)
      }
      move.preventDefault()
      const next = orderAt(move.clientX, move.clientY)
      if (!next.every((one, index) => one === preview[index])) { preview = next; setDragOrder(next) }
    }, { signal })
    window.addEventListener('pointerup', up => {
      if (up.pointerId !== pointerId) return
      release()
      if (!moved) return
      const order = orderAt(up.clientX, up.clientY)
      const pos = order.indexOf(id)
      if (pos === original.indexOf(id)) return
      const all = orderedDashboardCards(layout, width)
      const card = all.find(one => one.id === id)!
      // moveDashboardCard inserts after removal, including when hidden cards lie between visible neighbors.
      const remaining = all.filter(one => one.id !== id)
      const nextId = order[pos + 1]
      const at = nextId ? remaining.findIndex(one => one.id === nextId) : remaining.findIndex(one => one.id === order[pos - 1]) + 1
      void apply(moveDashboardCard(layout, id, at, width), t('{item} is now at place {place} of {count}.', { item: nameOf(card), place: pos + 1, count: order.length }))
    }, { signal })
    window.addEventListener('pointercancel', gone => { if (gone.pointerId === pointerId) release() }, { signal })
    window.addEventListener('blur', release, { signal })
    window.addEventListener('keydown', key => {
      if (key.key !== 'Escape') return
      if (moved) { key.preventDefault(); key.stopImmediatePropagation() }
      release()
    }, { signal, capture: true })
  }
  /** The corner of a card: drag it sideways to change how many of the four columns the card spans. */
  function resizeStart(event: ReactPointerEvent<HTMLElement>, id: string, startSpan: number) {
    if (!layout || busy || narrow || event.button) return
    event.preventDefault(); event.stopPropagation()
    const startX = event.clientX, gridWidth = grid.current?.clientWidth ?? 0, column = gridWidth > 0 ? (gridWidth - GAP * 3) / 4 : 100
    const stop = new AbortController(), { signal } = stop
    let final = startSpan
    const release = () => { stop.abort(); setSpanPreview(undefined) }
    window.addEventListener('pointermove', move => {
      if (move.pointerId !== event.pointerId) return
      if (!move.buttons) { release(); return }
      const span = Math.min(4, Math.max(1, startSpan + Math.round((move.clientX - startX) / (column + GAP))))
      if (span !== final) { final = span; setSpanPreview({ id, span }) }
    }, { signal })
    window.addEventListener('pointerup', up => {
      if (up.pointerId !== event.pointerId) return
      release()
      if (final === startSpan) return
      const card = layout.cards.find(one => one.id === id)
      if (card) void apply(setDashboardCardSpan(layout, id, final), t('{item} is now {columns} columns wide.', { item: nameOf(card), columns: final }))
    }, { signal })
    window.addEventListener('pointercancel', gone => { if (gone.pointerId === event.pointerId) release() }, { signal })
    window.addEventListener('keydown', key => { if (key.key === 'Escape') { key.preventDefault(); key.stopImmediatePropagation(); release() } }, { signal, capture: true })
  }
  const reset = () => {
    if (!layout || busy) return
    setConfirm(false); setSaid(''); setProblem('')
    void stored.reset().then(saved => { if (saved) { widgetsForChat.editedOnDashboard(); setLast(undefined); setSaid(t('The first screen is as it was at first.')) } })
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
  /** What a card offers on a right click: Hide, Smaller, Larger. */
  const cardMenu = (card: DashboardCard): ContextMenuItems => {
    const span = spanOf(card), ready = !!layout && !busy
    return [
      { id: 'hide', label: t('Hide'), disabled: !ready, run: () => hideCard(card.id) },
      { id: 'smaller', label: t('Smaller'), disabled: !ready || narrow || span <= 1, run: () => spanBy(card.id, -1) },
      { id: 'larger', label: t('Larger'), disabled: !ready || narrow || span >= 4, run: () => spanBy(card.id, 1) },
    ]
  }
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
    <div ref={grid} className="first-grid" data-masonry={Object.keys(rows).length ? true : undefined}>
      {shown.map((card, index) => {
        const name = nameOf(card), span = spanPreview?.id === card.id ? spanPreview.span : spanOf(card), own = card.kind === 'widget' ? widgetOf(card) : undefined
        return <FirstScreenCard key={card.id} card={card} name={name} place={index + 1} count={shown.length} span={span} narrow={narrow} rows={rows[card.id]}
          editable={editing} dragging={draggingId === card.id} onDragStart={event => dragStart(event, card.id)}
          onMenu={() => setMenu(card.id)} menuOpen={menu === card.id} onMenuClose={() => setMenu(undefined)}
          onMove={direction => moveBy(card.id, direction)} onShrink={() => spanBy(card.id, -1)} onGrow={() => spanBy(card.id, 1)}
          onResizeStart={event => resizeStart(event, card.id, span)} onHide={() => hideCard(card.id)}
          widget={own} onEditWidget={own ? () => setChanging(changing === own.id ? undefined : own.id) : undefined} onRemoveWidget={own ? () => void removeWidget(own) : undefined}
          widgetForm={own && changing === own.id ? <WidgetForm key={own.id + own.updatedAt} made={own} models={data.models} busy={working} close={() => setChanging(undefined)} ask={inChat && (() => inChat({ change: { id: own.id, title: own.widget.title } }))}
            save={widget => changeWidget('change', async () => { const now = await api.changeWidget(own.id, { widget, seen: own.updatedAt, agreed: true }); return { said: t('“{name}” is changed.', { name: widget.title }), undo: () => api.changeWidget(own.id, { widget: own.widget, seen: now.updatedAt, agreed: true }) } })}/> : undefined}
          running={card.kind === 'live-activity' && activity.running > 0} icon={card.kind === 'today-calendar' ? <CalendarDays aria-hidden="true"/> : undefined} contextItems={() => cardMenu(card)}>
          {card.kind === 'widget' ? <WidgetCard made={own} models={data.models} failed={failed} look={look} refresh={refresh} acts={{ open, writeNote, ask: askInChat && (question => askInChat({ question })) }}/> : card.kind === 'today-calendar' ? <Today data={data} now={now} open={open} go={go} all={() => setWhole({ card })}/> : body(card)}
        </FirstScreenCard>
      })}
    </div>
    {problem && <p role="alert">{problem}</p>}
    {layout && !editing && stored.status === 'loading' && <p role="status" className="sr-only">{t('Loading…')}</p>}
    {layout && <div className="first-footer">
      {editing && <button ref={addCard} type="button" className="btn" aria-haspopup="dialog" aria-expanded={adding} onClick={() => { setAdding(value => !value); setChanging(undefined) }}><Plus aria-hidden="true"/>{t('Add a card')}</button>}
      {editing && <button type="button" className="btn" disabled={confirm || isFirstArrangement(layout)} onClick={() => setConfirm(true)}>{t('Reset')}</button>}
    </div>}
    {confirm && <div role="group" aria-label={t('Reset')} className="card first-confirm" onKeyDown={event => { if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); setConfirm(false) } }}>
      <p>{t('Show every part again, in the order that Solum came with?')}</p>
      <div className="flex flex-wrap gap-2"><button type="button" className="btn primary" disabled={busy} onClick={reset}>{t('Reset')}</button><button type="button" className="btn" onClick={() => setConfirm(false)}>{t('Cancel')}</button></div>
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
    {whole && <Modal size="list" reading title={'card' in whole ? nameOf(whole.card) : whole.title} close={() => setWhole(undefined)} actions={<OpenPage page="One DB" go={() => go('One DB')}/>}>
      <div className="page first-whole">{'ids' in whole ? <RecordList records={data.records.filter(({ id }) => whole.ids.includes(id))} open={open}/>
        : whole.card.kind === 'today-calendar' ? <Today data={data} now={now} open={open} go={go}/> : <Tasks data={data} card={whole.card} open={open}/>}</div>
    </Modal>}
    {(last || said) && <div className="first-status"><span role="status" className="muted">{said || last?.said}</span>
      {last?.undo && <button ref={undoes} type="button" className="btn" disabled={working || busy} onClick={() => void takeBack()}><Undo2 aria-hidden="true"/>{t('Undo')}</button>}</div>}
  </div>
}

export type { SavedWidget }
