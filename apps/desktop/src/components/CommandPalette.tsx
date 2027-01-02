import {Impact,memoryLocation,type Status} from './MemoryChoice'
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from 'react'
import {
  BarChart3, Bug, CalendarClock, Captions, CircleHelp, CornerDownLeft, Database, House, History, Keyboard, Languages, Moon, PanelLeft, PanelRight, Pencil, Play, Plug, Plus, Puzzle,
  RefreshCw, ScrollText, Search, Settings2, ShieldCheck, SquarePen, MessageCircleQuestion, MessageSquare, Mic, Sun, Users, Trees, ArrowRightLeft, BookOpen, VenetianMask
} from 'lucide-react'
import { useRecorder } from './RecordingBar'
import { type AppPluginInfo, type Bootstrap, type MemorySearchHit, type MemorySystemKind, type RecordSearchHit } from '../api'
import { useApi } from '../workspace'
import { formatDate, LOCALES, SUPPORTED_LOCALES, useI18n, type MessageKey, type SupportedLocale } from '../i18n'
import { settingsTabs, type SettingsTab } from './SettingsModal'
import { AssistantAvatar } from './AssistantIdentity'
import { LayoutDashboard } from 'lucide-react'
import { assistantIdentity } from '../../../../packages/core/src/settings/assistantIdentity'
import { helpTopics, type HelpPlace } from '../help'
import { jobName } from '../i18n/jobLabels'
import { pressed, shownKeys, speakKeys, type ShortcutId } from '../shortcuts'
import { errorMessage, memoryNames, recordTypes } from './ui'
import { StillIndexing } from './StillIndexing'
import {
  isImeEvent, rankItems, readRecent, rememberRecent, type PaletteGroup,
} from '../commandPalette'

export type PaletteMode = 'commands' | 'goto'

export interface PaletteActions {
  goToView: (view: string) => void
  openSettings: (tab: SettingsTab) => void
  openRecord: (id: string) => Promise<unknown>
  /** Opens the Timeline at a moment that the search found (issue 957). */
  openMoment: (hit: RecordSearchHit) => void
  newRecord: () => void
  quickCapture: () => void
  /** Only where the Mac app has its small window. With the keys that open it everywhere, when they are on. */
  quickAsk?: { open: () => void; keys?: string }
  /** Begins to listen in the chat. Only where speech can be recognized. */
  speak?: () => void
  timeline: () => void
  /** Only in the Mac app. */
  draw?: () => void
  /** Starts the recording of a meeting, or ends the one that is running. */
  meeting: () => void
  captions: () => void
  openMemoryPage: (hit: { path: string; title: string }) => void
  /** Begins it for all of Solum, or asks before it ends. */
  incognito: () => Promise<unknown> | void
  openSearch: () => void
  /** The page with everything that these words are in. Without words, with the searches of before. */
  searchAll: (query?: string) => void
  toggleTheme: () => Promise<unknown>
  switchLanguage: (language: SupportedLocale) => Promise<unknown>
  refresh: () => Promise<unknown>
  toggleSidebar: () => void
  toggleInspector: () => void
  openHelp: (place: HelpPlace) => void
  runJob: (id: string) => Promise<unknown>
  /** To the connection that was confirmed, and to no other one of that kind. */
  switchMemory: (kind: MemorySystemKind, instance?: string|{instance?:string;replace:string}) => Promise<unknown>
  /** What it answers opens in a window of its own. */
  runPlugin: (plugin: AppPluginInfo, command: string) => Promise<unknown>
  /** solumd has another memory by now than the one on the screen. */
  stale: () => Promise<unknown>
  /** What went wrong after the palette was closed. */
  failed: (message: string) => void
}

interface Item {
  id: string
  group: PaletteGroup
  title: string
  detail?: string
  keywords?: string[]
  icon: ReactNode
  shortcut?: ShortcutId
  /** Keys that are no row of the list, as this computer writes them. */
  keys?: string
  run: () => void | Promise<unknown>
  /** Changing the memory in use asks once more, as the Memory view does not switch on a stray key. */
  confirm?: true
  destination?: Status
  /** What a confirmation is about. With another one it is asked again. */
  target?: string
  /** Its name among the commands that are running. */
  flight?: string
  /** It does something or names private content, so it is never offered again on its own. */
  once?: true
}

const views = [
  { label: 'Home', icon: House }, { label: 'One DB', icon: Database }, { label: 'Memory', icon: Trees }, { label: 'Meetings', icon: Users },
  { label: 'Scheduler', icon: CalendarClock }, { label: 'Rules', icon: ScrollText }, { label: 'Connections', icon: Plug },
  { label: 'Usage', icon: BarChart3 }, { label: 'Security', icon: ShieldCheck }, { label: 'Dashboard', icon: LayoutDashboard },
] as const

const groupLabels = {
  recent: 'Recent', views: 'Views', settings: 'Settings', chats: 'Chats', records: 'One DB records', moments: 'Moments', memory: 'Memory pages', actions: 'Commands', help: 'Help', all: 'Search',
} satisfies Record<PaletteGroup, MessageKey>

const groupOrder: Record<PaletteMode, PaletteGroup[]> = {
  commands: ['recent', 'views', 'settings', 'actions', 'records', 'moments', 'memory', 'help', 'all'],
  goto: ['recent', 'views', 'settings', 'records', 'moments', 'memory', 'help', 'all'],
}

const perGroup = 6

/** What solumd found, and for what it was asked. Moments are found on their own, so that they push no record out (issue 957). */
interface Answer { scope: string; records?: RecordSearchHit[]; moments?: RecordSearchHit[]; indexing?: number; pages?: MemorySearchHit[]; problem?: string; over?: boolean }

/** A command together with what it would act on. */
const targetOf = (item: Item) => item.id + ' ' + (item.target ?? '')

export function CommandPalette({ data, running, mode, dark, actions, close }: {
  data: Bootstrap; running: ReadonlySet<string>; mode: PaletteMode; dark: boolean; actions: PaletteActions; close: () => void
}) {
  const api = useApi()
  const { t, locale } = useI18n()
  const dialog = useRef<HTMLDialogElement>(null)
  const input = useRef<HTMLInputElement>(null)
  const list = useRef<HTMLDivElement>(null)
  const composing = useRef(false)
  const [query, setQuery] = useState('')
  // null means the chosen result disappeared; only deliberate navigation can choose again.
  const [active, setActive] = useState<{ query: string; key: string | null }>()
  const [recent] = useState(() => readRecent())
  const [answer, setAnswer] = useState<Answer>()
  const [refusal, setRefusal] = useState('')
  const [asked, setAsked] = useState<string>()
  const [waiting, setWaiting] = useState(false)
  /** The state above is for the screen. Two keys can arrive before it is there. */
  const busy = useRef(false)
  const open = useRef(true)
  const term = query.trim()

  useLayoutEffect(() => {
    const element = dialog.current!
    if (!element.open) element.showModal()
    input.current?.focus()
    open.current = true
    return () => { open.current = false; element.close() }
  }, [])

  const memory = data.memoryStatuses.find(status => status.kind === data.activeMemorySystem)
  const memoryAllowed = !!memory?.instance && !memory.unavailableDir && !memory.problem && !data.activeMemorySystem.startsWith('custom:')
  // One DB has no capture (issue 957): what was on the screen is a moment, found in its own group below.
  const oneDbRecords = useMemo(() => data.records.filter(({ type }) => type !== 'capture'), [data.records])
  const recordTitles = useMemo(() => oneDbRecords.map(({ id, title, type, tags }) => ({ id, title, type, keywords: tags })), [oneDbRecords])
  const recordIds = useMemo(() => new Set(oneDbRecords.map(({ id }) => id)), [oneDbRecords])
  const newest = useMemo(() => data.records.reduce((latest, { updatedAt }) => updatedAt > latest ? updatedAt : latest, ''), [data.records])
  // An answer counts only for the words, the workspace and the memory it was asked for. So nothing of another one stays on
  // the screen, not even until the next search.
  const scope = JSON.stringify([term, data.workspaceKey, data.workspaceDir, data.activeMemorySystem, memory?.instance, memory?.rootDir, memory?.currentRevision, memoryAllowed, data.records.length, newest])
  const { records, moments, indexing, pages, problem: failure } = answer?.scope === scope ? answer : {} as Partial<Answer>
  const searching = !!term && !(answer?.scope === scope && answer.over)
  const problem = refusal || failure

  // Live navigation search of One DB records and memory pages, debounced, and never kept in the search history.
  useEffect(() => {
    setRefusal('')
    const controller = new AbortController()
    if (!term) return () => controller.abort()
    const timer = setTimeout(() => {
      // The two read-only navigation lanes settle independently. In particular,
      // a slow/unavailable memory must not hide the record results.
      let left = 3
      let problem: string | undefined
      const take = async <T,>(search: () => Promise<T>, read: (value?: T) => Partial<Answer>, onError?: (error: unknown) => void) => {
        if (controller.signal.aborted) return
        let value: T | undefined
        try { value = await search() } catch (error) {
          if (controller.signal.aborted) return
          problem ??= errorMessage(error)
          onError?.(error)
        }
        if (controller.signal.aborted) return
        const part = { ...read(value), problem, over: --left === 0 }
        setAnswer(now => ({ ...(now?.scope === scope ? now : { scope }), ...part }))
      }
      // Records and moments are searched apart: `captures: false` reads `records` only and `type: 'capture'` reads `moments` only (issue 957).
      void take(() => api.searchRecords(term, { captures: false }, controller.signal, false), value => ({ records: value?.hits ?? [], indexing: value?.indexing }))
      void take(() => api.searchRecords(term, { type: 'capture' }, controller.signal, false), value => ({ moments: (value?.hits ?? []).filter(hit => hit.type === 'capture') }))
      // Never search through a custom, errored, disconnected or unbound memory adapter from the palette.
      void take(
        () => memoryAllowed ? api.search(term, controller.signal, memory!.instance) : Promise.resolve([]),
        value => ({ pages: value ?? [] }),
        error => { if ((error as { status?: number })?.status === 409) void actions.stale().catch(() => {}) },
      )
    }, 180)
    return () => { clearTimeout(timer); controller.abort() }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scope])

  const recording = ['recording', 'paused'].includes(useRecorder().step)
  const identity=assistantIdentity(data.settings.general)
  const catalog = useMemo(() => {
    const items: Item[] = []
    for (const view of views) items.push({
      id: 'view:' + view.label, group: 'views', title: view.label==='Home'?identity.assistantName||t('Home'):t(view.label), keywords: [view.label,t(view.label)], icon: view.label==='Home'?<AssistantAvatar icon={identity.assistantIcon} size={18}/>:<view.icon />,
      run: () => actions.goToView(view.label),
    })
    for (const tab of settingsTabs) items.push({
      id: 'settings:' + tab.id, group: 'settings', title: t('Settings: {tab}', { tab: t(tab.title) }), keywords: [tab.title, 'settings', '설정', t(tab.title)],
      icon: <Settings2 />, ...(tab.id === 'general' ? { shortcut: 'settings' as const } : {}),
      run: () => actions.openSettings(tab.id),
    })
    const command = (item: Omit<Item, 'group'>) => items.push({ ...item, group: 'actions' })
    command({ id: 'action:new-record', title: t('New record'), keywords: ['new record', 'create', '새 기록', '추가'], icon: <Plus />, run: actions.newRecord })
    command({ id: 'action:quick-capture', title: t('Quick note'), keywords: ['quick note', 'note', 'task', '빠른 메모', '메모'], icon: <SquarePen />, shortcut: 'quickCapture', run: actions.quickCapture })
    if (actions.quickAsk) command({ id: 'action:quick-ask', title: t('Quick Ask'), keywords: ['quick ask', 'ask', 'question', '빠른 질문', '질문', 'クイック質問'], icon: <MessageCircleQuestion />, ...(actions.quickAsk.keys && { keys: actions.quickAsk.keys }), run: actions.quickAsk.open })
    if (actions.speak) command({ id: 'action:speak', title: t('Speak in the chat'), keywords: ['speak', 'voice', 'dictate', 'microphone', '말하기', '음성', '받아쓰기', '音声'], icon: <Mic />, ...(speakKeys(data.settings.general) && { shortcut: 'speak' as const }), run: actions.speak })
    command({ id: 'action:timeline', title: t('Timeline'), keywords: ['timeline', 'history', 'screen', 'rewind', '타임라인', '화면 기록'], icon: <History />, shortcut: 'timeline', run: actions.timeline })
    if (actions.draw) command({ id: 'action:draw', title: t('Draw and ask'), keywords: ['draw', 'ask', 'mark', 'screen', 'explain', '그리기', '질문', '화면', '描く', '質問', '画面'], icon: <Pencil />, shortcut: 'freeze', run: actions.draw })
    command({ id: 'action:captions', title: t('Live captions'), keywords: ['captions', 'subtitles', 'translate', 'listen', '자막', '번역'], icon: <Captions />, shortcut: 'captions', run: actions.captions }),
    command({ id: 'action:meeting', title: t(recording ? 'End the recording' : 'Record a meeting'), keywords: ['meeting', 'record', 'microphone', '회의', '녹음'], icon: <Mic />, shortcut: 'meeting', run: actions.meeting })
    // Never remembered as chosen last, because that would outlive it.
    const secret = ['incognito', 'private', '시크릿', '비공개', 'シークレット']
    command({ id: 'action:incognito', title: t(data.incognito?.session ? 'Leave incognito' : 'Go incognito'), keywords: secret, icon: <VenetianMask />, once: true, run: actions.incognito })
    command({ id: 'action:search', title: t('Ask {assistant}',{assistant:identity.assistantName||'Solum'}), keywords: ['search', 'find', 'memory', '검색', '메모리','chat'], icon: <Search />, run: actions.openSearch })
    command({ id: 'action:find', title: t('Search records and memory'), keywords: ['search', 'find', 'recent searches', 'bookmarks', '검색', '찾기', '북마크', '検索'], icon: <Search />, run: () => actions.searchAll() })
    command({ id: 'action:older-chats', title: t('Older chats'), keywords: ['older chats', 'chats', 'import', 'ChatGPT', 'Claude', '이전 채팅', '채팅', 'チャット'], icon: <MessageSquare />, run: () => actions.openSettings('advanced') })
    command({ id: 'action:theme', title: t(dark ? 'Switch to light theme' : 'Switch to dark theme'), keywords: ['theme', 'dark', 'light', '테마', '다크', '라이트'], icon: dark ? <Sun /> : <Moon />, run: actions.toggleTheme })
    for (const code of SUPPORTED_LOCALES) if (code !== locale) command({ id: 'action:language-' + code, title: t('Switch to {language}', { language: LOCALES[code].name }), keywords: ['language', '언어', '言語', new Intl.DisplayNames(['en'], { type: 'language' }).of(code)!], icon: <Languages />, run: () => actions.switchLanguage(code) })
    command({ id: 'action:settings', title: t('Open Settings'), keywords: ['settings', 'preferences', '설정'], icon: <Settings2 />, shortcut: 'settings', run: () => actions.openSettings('general') })
    command({ id: 'action:refresh', title: t('Refresh workspace'), keywords: ['refresh', 'reload', '새로고침'], icon: <RefreshCw />, run: actions.refresh })
    command({ id: 'action:sidebar', title: t('Toggle sidebar'), keywords: ['sidebar', '사이드바'], icon: <PanelLeft />, shortcut: 'sidebar', run: actions.toggleSidebar })
    command({ id: 'action:inspector', title: t('Toggle inspector'), keywords: ['inspector', '인스펙터'], icon: <PanelRight />, shortcut: 'inspector', run: actions.toggleInspector })
    const help = ['help', '도움말', 'ヘルプ']
    command({ id: 'action:help', title: t('Solum Help'), keywords: help, icon: <CircleHelp />, run: () => actions.openHelp(helpTopics[0].id) })
    command({ id: 'action:shortcuts', title: t('Keyboard shortcuts'), keywords: [...help, 'keyboard', 'shortcuts', 'keys', '단축키', '키보드', 'ショートカット'], icon: <Keyboard />, shortcut: 'help', run: () => actions.openHelp('shortcuts') })
    command({ id: 'action:report', title: t('Report a problem'), keywords: [...help, 'report', 'problem', 'bug', 'feedback', 'diagnostics', '문제', '신고', '진단', '問題', '診断'], icon: <Bug />, run: () => actions.openHelp('report') })
    for (const topic of helpTopics) items.push({
      id: 'help:' + topic.id.replace(':', '-'), group: 'help', title: t('Help: {topic}', { topic: t(topic.title) }), keywords: help, icon: <CircleHelp />, run: () => actions.openHelp(topic.id),
    })
    for (const job of data.jobs) {
      if (!job.enabled || job.owner !== 'solum_daemon') continue
      command({ id: 'action:run:' + job.id, title: t('Run now: {job}', { job: jobName(job.id, job.type, job.name, t) }), keywords: ['run', 'job', '실행', job.name], icon: <Play />, flight: 'job:' + job.id, once: true, run: () => actions.runJob(job.id) })
    }
    for (const plugin of data.appPlugins ?? []) for (const { id, title } of plugin.contributes.commands) command({
      id: 'plugin:' + plugin.id + ':' + id, title, detail: t('Plugin: {name}', { name: plugin.name }), keywords: ['plugin', '플러그인', 'プラグイン', plugin.name], icon: <Puzzle />,
      flight: 'plugin:' + plugin.id + ':' + id, once: true, run: () => actions.runPlugin(plugin, id),
    })
    for (const status of data.memoryStatuses) {
      if (status.kind === data.activeMemorySystem || status.unavailableDir) continue
      const name = status.name ?? t(memoryNames[status.kind] as MessageKey)
      command({
        id: 'action:memory:' + status.kind, title: t('Switch memory to {name}', { name }), keywords: ['memory', 'switch', '메모리', name],
        icon: <ArrowRightLeft />, confirm: true, destination:status, target: JSON.stringify([memory?.instance,status.instance ?? status.rootDir]), flight: 'memory', once: true,
        run: () => actions.switchMemory(status.kind, memory?.instance&&memory.connected!==false?{instance:status.instance,replace:memory.instance}:status.instance),
      })
    }
    return items
  }, [actions, dark, data.activeMemorySystem, data.appPlugins, data.incognito?.session, data.jobs, data.memoryStatuses, data.settings.general, identity.assistantName, identity.assistantIcon, locale, recording, t])

  /** Only a command that is still there can be confirmed. */
  const [approved,setApproved]=useState(false)
  const confirmationOf = (item: Item) => JSON.stringify([data.workspaceKey, term, mode, targetOf(item)])
  const pending = asked === undefined ? undefined : catalog.find(item => item.confirm && confirmationOf(item) === asked)
  const execute = async (item: Item) => {
    if (busy.current) return
    if (item.confirm && confirmationOf(item) !== asked) { setApproved(false); setRefusal(''); setAsked(confirmationOf(item)); return }
    if(item.confirm&&memory&&memory.connected!==false&&!approved)return
    if (!item.once) rememberRecent(item.id)
    busy.current = true
    setWaiting(true); setRefusal('')
    try {
      await item.run()
      if (open.current) close()
    } catch (failure) {
      if (open.current) setRefusal(errorMessage(failure))
      else actions.failed(errorMessage(failure))
      setAsked(undefined)
    } finally { busy.current = false; setWaiting(false) }
  }

  /** At the end, and only chosen on purpose. Nothing to show more of when there was nothing, unless a memory plugin was not asked. */
  const all: Item | undefined = !term || !searching && !records?.length && !moments?.length && !pages?.length && !failure && !data.activeMemorySystem.startsWith('custom:') ? undefined
    : { id: 'all', group: 'all', title: t('Show all results'), detail: term, icon: <Search />, shortcut: 'allResults', once: true, run: () => actions.searchAll(term) }

  const recordItem = (record: { id: string; title: string; detail?: string }): Item => ({
    id: 'record:' + record.id, group: 'records', title: record.title, detail: record.detail, icon: <SquarePen />,
    run: () => actions.openRecord(record.id),
  })
  /** A moment opens in the Timeline at its place, not in One DB (issue 957). */
  const momentItem = (hit: RecordSearchHit): Item => ({
    id: 'moment:' + hit.recordId, group: 'moments', title: hit.title,
    detail: [hit.app, Number.isFinite(Date.parse(hit.at)) ? formatDate(locale, new Date(hit.at)) : '', hit.excerpt].filter(Boolean).join(' · '), icon: <History />,
    once: true, run: () => actions.openMoment(hit),
  })
  const pageItem = (page: { path: string; title: string; detail?: string }): Item => ({
    id: 'memory:' + page.path, group: 'memory', title: page.title || page.path, detail: page.detail ?? page.path, icon: <BookIcon />, once: true,
    run: () => actions.openMemoryPage(page),
  })


  const sections = useMemo(() => {
    const byId = new Map(catalog.map(item => [item.id, item]))
    const found = new Map<PaletteGroup, Item[]>()
    const add = (group: PaletteGroup, items: Item[]) => found.set(group, items)

    if (!term) {
      const recents: Item[] = []
      for (const entry of recent) {
        const known = byId.get(entry)
        if (known && (known.group === 'actions' ? mode === 'commands' && !known.once : true)) recents.push({ ...known, group: 'recent' })
      }
      if (recents.length) add('recent', recents)
      add('views', catalog.filter(item => item.group === 'views'))
      if (mode === 'commands') add('actions', catalog.filter(item => item.group === 'actions'))
      else add('records', oneDbRecords.slice(0, perGroup).map(record => recordItem({ id: record.id, title: record.title, detail: t(recordTypes[record.type]) })))
    } else {
      const local = catalog.filter(item => mode === 'commands' || item.group !== 'actions')
      for (const group of ['views', 'settings', 'actions', 'help'] as const) {
        const matches = rankItems(term, local.filter(item => item.group === group))
        if (matches.length) add(group, matches.slice(0, group === 'actions' ? 8 : perGroup))
      }
      // Loaded titles and tags show immediately; bodies are searched only by the daemon.
      const recordHits: Item[] = records
        ? records.filter(hit => recordIds.has(hit.recordId)).slice(0, perGroup).map(hit => recordItem({ id: hit.recordId, title: hit.title, detail: hit.excerpt }))
        : rankItems(term, recordTitles)
          .slice(0, perGroup).map(record => recordItem({ id: record.id, title: record.title, detail: t(recordTypes[record.type]) }))
      if (recordHits.length) add('records', recordHits)
      const momentHits = (moments ?? []).slice(0, perGroup).map(momentItem)
      if (momentHits.length) add('moments', momentHits)
      const seen = new Set<string>()
      const pageHits = (pages ?? []).filter(hit => !seen.has(hit.path) && seen.add(hit.path)).slice(0, perGroup)
        .map(hit => pageItem({ path: hit.path, title: hit.title, detail: hit.path + (hit.excerpt && ' · ' + hit.excerpt) }))
      if (pageHits.length) add('memory', pageHits)
    }
    if (all) add('all', [all])
    return groupOrder[mode].filter(group => found.get(group)?.length).map(group => ({ group, items: found.get(group)! }))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [catalog, data.records, mode, moments, pages, recent, records, recordTitles, recordIds, t, term, !all])

  const flat = useMemo(() => sections.flatMap(section => section.items), [sections])
  const selectionQuery = JSON.stringify([term, mode])
  // A page at the same path after switching memory is a different source.
  // Bind every choice to the workspace; retain stable static command ids.
  const keyOf = (item: Item) => JSON.stringify([data.workspaceKey, item.group, item.id,
    item.group === 'memory' ? [data.activeMemorySystem, memory?.instance, memory?.rootDir, memory?.currentRevision] : null])
  const chosen = active?.query === selectionQuery ? active.key : undefined
  const index = chosen === undefined ? (flat.length && flat[0]!.group !== 'all' ? 0 : -1) : chosen === null ? -1 : flat.findIndex(item => keyOf(item) === chosen)
  const current = index >= 0 ? flat[index] : undefined
  const currentKey = current ? keyOf(current) : undefined
  const choose = (at: number) => { if (flat[at]) setActive({ query: selectionQuery, key: keyOf(flat[at]) }) }

  // Capture even the first presented result, not just arrow/mouse choices.
  // If it goes away, clear before paint and do not silently select a new row,
  // even if the old id later returns after another async result.
  useLayoutEffect(() => {
    if (chosen === undefined && currentKey) setActive({ query: selectionQuery, key: currentKey })
    else if (chosen !== undefined && chosen !== null && index < 0) setActive({ query: selectionQuery, key: null })
  }, [chosen, currentKey, index, selectionQuery])
  useEffect(() => { setAsked(undefined) }, [term, mode])
  useEffect(() => {
    list.current?.querySelector('[aria-selected="true"]')?.scrollIntoView?.({ block: 'nearest' })
  }, [index, flat.length])

  const onKeyDown = (event: ReactKeyboardEvent) => {
    if (isImeEvent(event) || composing.current) return
    if (pressed(event, 'next')) {
      event.preventDefault(); if (flat.length) choose((index + 1) % flat.length)
    } else if (pressed(event, 'previous')) {
      event.preventDefault(); if (flat.length) choose(index < 0 ? flat.length - 1 : (index - 1 + flat.length) % flat.length)
    } else if (pressed(event, 'first') && !query) {
      event.preventDefault(); choose(0)
    } else if (pressed(event, 'last') && !query) {
      event.preventDefault(); choose(flat.length - 1)
    } else if (pressed(event, 'allResults')) {
      event.preventDefault()
      if (all && !event.repeat) void execute(all)
    } else if (pressed(event, 'run')) {
      event.preventDefault()
      const next = pending ?? current
      if (next) void execute(next)
    } else if (pressed(event, 'close')) {
      event.preventDefault()
      if (pending) setAsked(undefined)
      else close()
    }
  }

  const optionId = (position: number) => 'command-palette-option-' + position
  const runs = (item: Item) => !!item.flight && running.has(item.flight)
  const title = t(mode === 'goto' ? 'Go to' : 'Command palette')

  return <dialog ref={dialog} className="command-palette" aria-label={title} data-mode={mode}
    onCancel={event => { event.preventDefault(); if (composing.current) return; if (pending) setAsked(undefined); else close() }}
    onMouseDown={event => { if (event.target === event.currentTarget) close() }} onKeyDown={onKeyDown}>
    <div className="command-palette-panel">
      <div className="command-palette-input">
        <Search className="command-palette-glyph" aria-hidden />
        <input ref={input} role="combobox" aria-expanded="true" aria-controls="command-palette-list" aria-autocomplete="list"
          aria-activedescendant={current ? optionId(index) : undefined} aria-label={title} autoComplete="off" spellCheck={false}
          placeholder={t(mode === 'goto' ? 'Go to a view, record, or memory page…' : 'Search views, records, memory, and commands…')}
          value={query} onChange={event => setQuery(event.target.value)}
          onCompositionStart={() => { composing.current = true }} onCompositionEnd={() => { composing.current = false }} />
        <kbd className="command-palette-key">{shownKeys(mode === 'goto' ? 'goto' : 'palette', data.settings.general)[0]}</kbd>
      </div>
      <div ref={list} id="command-palette-list" role="listbox" aria-label={t('Results')} className="command-palette-list">
        {sections.map(section => <div role="group" aria-label={t(groupLabels[section.group])} key={section.group} className="command-palette-group">
          <div className="command-palette-heading" aria-hidden>{t(groupLabels[section.group])}</div>
          {section.items.map(item => {
            const position = flat.indexOf(item), keys = item.keys ?? (item.shortcut && shownKeys(item.shortcut, data.settings.general)[0])
            return <div role="option" id={optionId(position)} key={section.group + item.id} aria-selected={position === index}
              className="command-palette-option" onMouseMove={() => { if (position !== index) choose(position) }}
              onMouseDown={event => event.preventDefault()} onClick={() => void execute(item)}>
              <span className="command-palette-icon" aria-hidden>{item.icon}</span>
              <span className="command-palette-text"><span className="command-palette-title">{item.title}</span>
                {runs(item) ? <span className="command-palette-detail">{t('Running…')}</span> : item.detail && <span className="command-palette-detail">{item.detail}</span>}</span>
              {keys && <kbd className="command-palette-key">{keys}</kbd>}
              {position === index && <CornerDownLeft className="command-palette-enter" aria-hidden />}
            </div>
          })}
        </div>)}
      </div>
      {!flat.some(item => item.group !== 'all') && <div className="command-palette-empty" role="status">
        {searching ? t('Searching…') : term ? t('Nothing matches “{query}”.', { query: term }) : t('Nothing to show yet.')}
        {!searching && term && <small>{t('Try another word, or the first consonants of a Korean word.')}</small>}
      </div>}
      {pending && <div className="command-palette-confirm" role="alertdialog" aria-label={pending.title}
        // The text field keeps the focus, so the keys go on working after Cancel.
        onMouseDown={event => event.preventDefault()}>
        {memory&&memory.connected!==false&&pending.destination?
          <Impact current={memory} to={pending.destination.name??memoryNames[pending.destination.kind]} place={memoryLocation(pending.destination)} checked={approved} change={setApproved}/>:
          <span>{pending.title}?</span>}
        <button className="btn" onClick={() => setAsked(undefined)}>{t('Cancel')}</button>
        <button className="btn primary" disabled={waiting||!!memory&&memory.connected!==false&&!approved} onClick={() => void execute(pending)}>{t('Switch')}</button>
      </div>}
      {!!indexing && <div className="px-3.5 py-2"><StillIndexing count={indexing} /></div>}
      {problem && <p className="command-palette-problem" role="alert">{problem}</p>}
      <footer className="command-palette-footer">
        <span><kbd className="command-palette-key">↑</kbd><kbd className="command-palette-key">↓</kbd>{t('Move')}</span>
        <span><kbd className="command-palette-key">↵</kbd>{t(pending ? 'Confirm' : 'Open')}</span>
        <span><kbd className="command-palette-key">esc</kbd>{t('Close')}</span>
        <span className="command-palette-status" aria-live="polite">{waiting ? t('Running…') : searching ? t('Searching…') : ''}</span>
      </footer>
    </div>
  </dialog>
}

function BookIcon() { return <BookOpen /> }
