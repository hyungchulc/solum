import { useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from 'react'
import {
  BarChart3, CalendarClock, CornerDownLeft, Database, House, Languages, Moon, PanelLeft, PanelRight, Play, Plug, Plus,
  RefreshCw, ScrollText, Search, Settings2, ShieldCheck, SquarePen, MessageSquarePlus, Sun, Trees, ArrowRightLeft, BookOpen,
} from 'lucide-react'
import { api, type Bootstrap, type MemorySearchHit, type MemorySystemKind, type OneDbRecord, type RecordSearchHit, type SettingsSection } from '../api'
import { useI18n, type MessageKey } from '../i18n'
import { settingsTabs } from './SettingsModal'
import { errorMessage, memoryNames, recordTypes } from './ui'
import {
  isApplePlatform, isImeEvent, rankItems, readRecent, rememberRecent, type PaletteGroup, type RecentEntry,
} from '../commandPalette'

export type PaletteMode = 'commands' | 'goto'

export interface PaletteActions {
  goToView: (view: string) => void
  openSettings: (tab: SettingsSection) => void
  openRecord: (id: string) => void
  newRecord: () => void
  openMemoryPage: (hit: { path: string; title: string }) => void
  newChat: () => void
  openSearch: () => void
  toggleTheme: () => void
  switchLanguage: () => void
  refresh: () => void
  toggleSidebar: () => void
  toggleInspector: () => void
  runJob: (id: string) => Promise<unknown>
  switchMemory: (kind: MemorySystemKind) => Promise<unknown>
}

interface Item {
  id: string
  group: PaletteGroup
  title: string
  detail?: string
  keywords?: string[]
  icon: ReactNode
  shortcut?: string
  run: () => void | Promise<unknown>
  /** Changing the memory in use asks once more, as the Memory view does not switch on a stray key. */
  confirm?: MessageKey
}

const views = [
  { label: 'Home', icon: House }, { label: 'Search', icon: Search }, { label: 'One DB', icon: Database }, { label: 'Memory', icon: Trees },
  { label: 'Scheduler', icon: CalendarClock }, { label: 'Rules', icon: ScrollText }, { label: 'Connections', icon: Plug },
  { label: 'Usage', icon: BarChart3 }, { label: 'Security', icon: ShieldCheck },
] as const

const groupLabels = {
  recent: 'Recent', views: 'Views', settings: 'Settings', records: 'One DB records', memory: 'Memory pages', actions: 'Commands',
} satisfies Record<PaletteGroup, MessageKey>

const groupOrder: Record<PaletteMode, PaletteGroup[]> = {
  commands: ['recent', 'views', 'settings', 'actions', 'records', 'memory'],
  goto: ['recent', 'views', 'settings', 'records', 'memory'],
}

const perGroup = 6
const apple = isApplePlatform()
const mod = apple ? '⌘' : 'Ctrl+'

export function CommandPalette({ data, mode, dark, actions, close }: {
  data: Bootstrap; mode: PaletteMode; dark: boolean; actions: PaletteActions; close: () => void
}) {
  const { t, locale } = useI18n()
  const dialog = useRef<HTMLDialogElement>(null)
  const input = useRef<HTMLInputElement>(null)
  const list = useRef<HTMLDivElement>(null)
  const composing = useRef(false)
  const [query, setQuery] = useState('')
  const [active, setActive] = useState(0)
  const [recent] = useState<RecentEntry[]>(() => readRecent())
  const [records, setRecords] = useState<RecordSearchHit[]>()
  const [pages, setPages] = useState<MemorySearchHit[]>()
  const [searching, setSearching] = useState(false)
  const [problem, setProblem] = useState('')
  const [pending, setPending] = useState<Item>()
  const [running, setRunning] = useState(false)
  const term = query.trim()

  useEffect(() => {
    const element = dialog.current!
    if (!element.open) element.showModal()
    input.current?.focus()
  }, [])

  // Live search of One DB records and memory pages, debounced, and never kept in the search history.
  useEffect(() => {
    setRecords(undefined); setPages(undefined); setProblem('')
    if (!term) { setSearching(false); return }
    const controller = new AbortController()
    setSearching(true)
    const timer = setTimeout(async () => {
      const [found, memory] = await Promise.allSettled([
        api.searchRecords(term, {}, controller.signal, false),
        api.search(term, controller.signal),
      ])
      if (controller.signal.aborted) return
      setRecords(found.status === 'fulfilled' ? found.value.hits : [])
      setPages(memory.status === 'fulfilled' ? memory.value : [])
      const failed = found.status === 'rejected' ? found.reason : memory.status === 'rejected' ? memory.reason : undefined
      if (failed) setProblem(errorMessage(failed))
      setSearching(false)
    }, 180)
    return () => { clearTimeout(timer); controller.abort() }
  }, [term])

  const remember = (item: Item) => rememberRecent({ id: item.id, title: item.title, group: item.group, ...(item.detail ? { detail: item.detail } : {}) })

  const execute = async (item: Item) => {
    if (item.confirm && pending?.id !== item.id) { setPending(item); return }
    remember(item)
    setRunning(true)
    try {
      await item.run()
      close()
    } catch (failure) {
      setProblem(errorMessage(failure))
      setPending(undefined)
    } finally { setRunning(false) }
  }

  const catalog = useMemo(() => {
    const items: Item[] = []
    for (const view of views) items.push({
      id: 'view:' + view.label, group: 'views', title: t(view.label), keywords: [view.label], icon: <view.icon />,
      run: () => actions.goToView(view.label),
    })
    for (const tab of settingsTabs) items.push({
      id: 'settings:' + tab.id, group: 'settings', title: t('Settings: {tab}', { tab: t(tab.title) }), keywords: [tab.title, 'settings', '설정', t(tab.title)],
      icon: <Settings2 />, ...(tab.id === 'general' ? { shortcut: mod + ',' } : {}),
      run: () => actions.openSettings(tab.id),
    })
    const command = (item: Omit<Item, 'group'>) => items.push({ ...item, group: 'actions' })
    command({ id: 'action:new-record', title: t('New record'), keywords: ['new record', 'create', '새 기록', '추가'], icon: <Plus />, run: actions.newRecord })
    command({ id: 'action:new-chat', title: t('New chat'), keywords: ['new chat', '새 채팅'], icon: <MessageSquarePlus />, run: actions.newChat })
    command({ id: 'action:search', title: t('Search records'), keywords: ['search', 'find', '검색'], icon: <Search />, run: actions.openSearch })
    command({ id: 'action:theme', title: t(dark ? 'Switch to light theme' : 'Switch to dark theme'), keywords: ['theme', 'dark', 'light', '테마', '다크', '라이트'], icon: dark ? <Sun /> : <Moon />, run: actions.toggleTheme })
    command({ id: 'action:language', title: t(locale === 'ko' ? 'Switch to English' : 'Switch to Korean'), keywords: ['language', 'english', 'korean', '언어', '한국어', '영어'], icon: <Languages />, run: actions.switchLanguage })
    command({ id: 'action:settings', title: t('Open Settings'), keywords: ['settings', 'preferences', '설정'], icon: <Settings2 />, shortcut: mod + ',', run: () => actions.openSettings('general') })
    command({ id: 'action:refresh', title: t('Refresh workspace'), keywords: ['refresh', 'reload', '새로고침'], icon: <RefreshCw />, run: actions.refresh })
    command({ id: 'action:sidebar', title: t('Toggle sidebar'), keywords: ['sidebar', '사이드바'], icon: <PanelLeft />, shortcut: mod + (apple ? '⌥' : 'Alt+') + 'S', run: actions.toggleSidebar })
    command({ id: 'action:inspector', title: t('Toggle inspector'), keywords: ['inspector', '인스펙터'], icon: <PanelRight />, shortcut: mod + (apple ? '⌥' : 'Alt+') + 'I', run: actions.toggleInspector })
    for (const job of data.jobs) {
      if (!job.enabled || job.owner !== 'solum_daemon') continue
      command({ id: 'action:run:' + job.id, title: t('Run now: {job}', { job: job.name }), keywords: ['run', 'job', '실행', job.name], icon: <Play />, run: () => actions.runJob(job.id) })
    }
    for (const status of data.memoryStatuses) {
      if (status.kind === data.activeMemorySystem || status.unavailableDir) continue
      const name = status.name ?? t(memoryNames[status.kind] as MessageKey)
      command({
        id: 'action:memory:' + status.kind, title: t('Switch memory to {name}', { name }), keywords: ['memory', 'switch', '메모리', name],
        icon: <ArrowRightLeft />, confirm: 'Switch memory to {name}', run: () => actions.switchMemory(status.kind),
      })
    }
    return items
  }, [actions, dark, data.activeMemorySystem, data.jobs, data.memoryStatuses, locale, t])

  const recordItem = (record: { id: string; title: string; detail?: string }): Item => ({
    id: 'record:' + record.id, group: 'records', title: record.title, detail: record.detail, icon: <SquarePen />,
    run: () => actions.openRecord(record.id),
  })
  const pageItem = (page: { path: string; title: string; detail?: string }): Item => ({
    id: 'memory:' + page.path, group: 'memory', title: page.title || page.path, detail: page.detail ?? page.path, icon: <BookIcon />,
    run: () => actions.openMemoryPage(page),
  })

  const sections = useMemo(() => {
    const byId = new Map(catalog.map(item => [item.id, item]))
    const found = new Map<PaletteGroup, Item[]>()
    const add = (group: PaletteGroup, items: Item[]) => found.set(group, items)

    if (!term) {
      const recents: Item[] = []
      for (const entry of recent) {
        const known = byId.get(entry.id)
        if (known) { recents.push({ ...known, group: 'recent' }); continue }
        if (entry.id.startsWith('record:')) {
          const id = entry.id.slice(7)
          if (data.records.some(record => record.id === id)) recents.push({ ...recordItem({ id, title: entry.title, detail: entry.detail }), group: 'recent' })
        } else if (entry.id.startsWith('memory:')) {
          const path = entry.id.slice(7)
          recents.push({ ...pageItem({ path, title: entry.title, detail: entry.detail }), group: 'recent' })
        }
      }
      if (recents.length) add('recent', recents)
      add('views', catalog.filter(item => item.group === 'views'))
      if (mode === 'commands') add('actions', catalog.filter(item => item.group === 'actions'))
      else add('records', data.records.slice(0, perGroup).map(record => recordItem({ id: record.id, title: record.title, detail: t(recordTypes[record.type]) })))
    } else {
      const local = catalog.filter(item => mode === 'commands' || item.group !== 'actions')
      for (const group of ['views', 'settings', 'actions'] as const) {
        const matches = rankItems(term, local.filter(item => item.group === group))
        if (matches.length) add(group, matches.slice(0, group === 'actions' ? 8 : perGroup))
      }
      // Records that are loaded already show at once; the ranked daemon search replaces them when it arrives.
      const recordHits: Item[] = records
        ? records.slice(0, perGroup).map(hit => recordItem({ id: hit.recordId, title: hit.title, detail: hit.excerpt }))
        : rankItems(term, data.records.map(record => ({ ...record, keywords: [record.body, ...record.tags] })))
          .slice(0, perGroup).map((record: OneDbRecord) => recordItem({ id: record.id, title: record.title, detail: t(recordTypes[record.type]) }))
      if (recordHits.length) add('records', recordHits)
      const seen = new Set<string>()
      const pageHits = (pages ?? []).filter(hit => !seen.has(hit.path) && seen.add(hit.path)).slice(0, perGroup)
        .map(hit => pageItem({ path: hit.path, title: hit.title, detail: hit.excerpt || hit.path }))
      if (pageHits.length) add('memory', pageHits)
    }
    return groupOrder[mode].filter(group => found.get(group)?.length).map(group => ({ group, items: found.get(group)! }))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [catalog, data.records, mode, pages, recent, records, t, term])

  const flat = useMemo(() => sections.flatMap(section => section.items), [sections])
  const index = Math.min(active, Math.max(flat.length - 1, 0))
  const current = flat[index]

  useEffect(() => { setActive(0); setPending(undefined) }, [term, mode])
  useEffect(() => {
    list.current?.querySelector('[aria-selected="true"]')?.scrollIntoView?.({ block: 'nearest' })
  }, [index, flat.length])

  const onKeyDown = (event: ReactKeyboardEvent) => {
    if (isImeEvent(event) || composing.current) return
    if (event.key === 'ArrowDown' || (event.key === 'Tab' && !event.shiftKey) || (event.ctrlKey && event.key === 'n')) {
      event.preventDefault(); if (flat.length) setActive((index + 1) % flat.length)
    } else if (event.key === 'ArrowUp' || (event.key === 'Tab' && event.shiftKey) ) {
      event.preventDefault(); if (flat.length) setActive((index - 1 + flat.length) % flat.length)
    } else if (event.key === 'Home' && !query) {
      event.preventDefault(); setActive(0)
    } else if (event.key === 'End' && !query) {
      event.preventDefault(); setActive(Math.max(flat.length - 1, 0))
    } else if (event.key === 'Enter') {
      event.preventDefault()
      if (pending) void execute(pending)
      else if (current && !running) void execute(current)
    } else if (event.key === 'Escape') {
      event.preventDefault()
      if (pending) setPending(undefined)
      else close()
    }
  }

  const optionId = (item: Item) => 'command-palette-option-' + item.id.replace(/[^\w-]/g, '_')
  const title = t(mode === 'goto' ? 'Go to' : 'Command palette')

  return <dialog ref={dialog} className="command-palette" aria-label={title} data-mode={mode}
    onCancel={event => { event.preventDefault(); if (composing.current) return; if (pending) setPending(undefined); else close() }}
    onMouseDown={event => { if (event.target === event.currentTarget) close() }} onKeyDown={onKeyDown}>
    <div className="command-palette-panel">
      <div className="command-palette-input">
        <Search className="command-palette-glyph" aria-hidden />
        <input ref={input} role="combobox" aria-expanded="true" aria-controls="command-palette-list" aria-autocomplete="list"
          aria-activedescendant={current ? optionId(current) : undefined} aria-label={title} autoComplete="off" spellCheck={false}
          placeholder={t(mode === 'goto' ? 'Go to a view, record, or memory page…' : 'Search views, records, memory, and commands…')}
          value={query} onChange={event => setQuery(event.target.value)}
          onCompositionStart={() => { composing.current = true }} onCompositionEnd={() => { composing.current = false }} />
        <kbd className="command-palette-key">{mode === 'goto' ? mod + 'P' : mod + 'K'}</kbd>
      </div>
      <div ref={list} id="command-palette-list" role="listbox" aria-label={t('Results')} className="command-palette-list">
        {sections.map(section => <div role="group" aria-label={t(groupLabels[section.group])} key={section.group} className="command-palette-group">
          <div className="command-palette-heading" aria-hidden>{t(groupLabels[section.group])}</div>
          {section.items.map(item => {
            const position = flat.indexOf(item)
            return <div role="option" id={optionId(item)} key={section.group + item.id} aria-selected={position === index}
              className="command-palette-option" onMouseMove={() => { if (position !== index) setActive(position) }}
              onMouseDown={event => event.preventDefault()} onClick={() => { if (!running) void execute(item) }}>
              <span className="command-palette-icon" aria-hidden>{item.icon}</span>
              <span className="command-palette-text"><span className="command-palette-title">{item.title}</span>
                {item.detail && <span className="command-palette-detail">{item.detail}</span>}</span>
              {item.shortcut && <kbd className="command-palette-key">{item.shortcut}</kbd>}
              {position === index && <CornerDownLeft className="command-palette-enter" aria-hidden />}
            </div>
          })}
        </div>)}
        {!flat.length && <div className="command-palette-empty" role="status">
          {searching ? t('Searching…') : term ? t('Nothing matches “{query}”.', { query: term }) : t('Nothing to show yet.')}
          {!searching && term && <small>{t('Try another word, or the first consonants of a Korean word.')}</small>}
        </div>}
      </div>
      {pending && <div className="command-palette-confirm" role="alertdialog" aria-label={pending.title}>
        <span>{pending.title}?</span>
        <button className="btn" onClick={() => setPending(undefined)}>{t('Cancel')}</button>
        <button className="btn primary" disabled={running} onClick={() => void execute(pending)}>{t('Switch')}</button>
      </div>}
      {problem && <p className="command-palette-problem" role="alert">{problem}</p>}
      <footer className="command-palette-footer">
        <span><kbd className="command-palette-key">↑</kbd><kbd className="command-palette-key">↓</kbd>{t('Move')}</span>
        <span><kbd className="command-palette-key">↵</kbd>{pending ? t('Confirm') : t('Open')}</span>
        <span><kbd className="command-palette-key">esc</kbd>{t('Close')}</span>
        <span className="command-palette-status" aria-live="polite">{searching ? t('Searching…') : ''}</span>
      </footer>
    </div>
  </dialog>
}

function BookIcon() { return <BookOpen /> }
