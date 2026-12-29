// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_SOLUM_SETTINGS } from '../../../packages/core/src/settings/settings'
import { api, type Bootstrap, type OneDbRecord } from './api'
import App from './App'
import { initializeTheme } from './theme'
import { initializeI18n } from './i18n'
import {
  choseongOf, isImeEvent, paletteShortcut, rankItems, readRecent, recentStorageKey, rememberRecent, scoreText,
} from './commandPalette'

describe('command palette matching', () => {
  it('ranks exact, prefix, word start, substring and fuzzy matches in that order', () => {
    const items = [{ title: 'Memory settings' }, { title: 'Memory' }, { title: 'Search memory' }, { title: 'Memo' }, { title: 'My every move' }]
    expect(rankItems('memo', items).map(item => item.title).slice(0, 4)).toEqual(['Memo', 'Memory', 'Memory settings', 'Search memory'])
    expect(scoreText('memo', 'Memo')).toBeGreaterThan(scoreText('memo', 'Memory')!)
    expect(scoreText('memo', 'Search memory')).toBeGreaterThan(scoreText('memo', 'My every move')!)
    expect(scoreText('zzz', 'Memory')).toBeNull()
  })
  it('matches Korean titles by substring and by choseong', () => {
    expect(choseongOf('메모리 검색')).toBe('ㅁㅁㄹ ㄱㅅ')
    expect(choseongOf('설정')).toBe('ㅅㅈ')
    const items = [{ title: '메모리' }, { title: '설정' }, { title: '스케줄러' }, { title: '회의 기록' }]
    expect(rankItems('메모', items).map(item => item.title)).toEqual(['메모리'])
    expect(rankItems('ㅁㅁㄹ', items).map(item => item.title)).toEqual(['메모리'])
    expect(rankItems('ㅅㅈ', items).map(item => item.title)).toEqual(['설정'])
    expect(rankItems('ㅅㅋㅈㄹ', items).map(item => item.title)).toEqual(['스케줄러'])
    expect(rankItems('기록', items).map(item => item.title)).toEqual(['회의 기록'])
  })
  it('matches keywords and every word of a multi-word query', () => {
    const items = [{ title: 'Scheduler', keywords: ['스케줄러'] }, { title: 'Switch to dark theme' }]
    expect(rankItems('스케줄', items).map(item => item.title)).toEqual(['Scheduler'])
    expect(rankItems('dark switch', items).map(item => item.title)).toEqual(['Switch to dark theme'])
  })
  it('keeps the original order when nothing is typed', () => {
    const items = [{ title: 'B' }, { title: 'A' }]
    expect(rankItems('  ', items)).toEqual(items)
  })
})

describe('command palette shortcuts and IME', () => {
  const key = (init: Partial<KeyboardEvent> & { key: string }) => ({ metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, ...init })
  it('uses Cmd on Apple platforms and Ctrl elsewhere', () => {
    expect(paletteShortcut(key({ key: 'k', metaKey: true }), true)).toBe('commands')
    expect(paletteShortcut(key({ key: 'p', metaKey: true }), true)).toBe('goto')
    expect(paletteShortcut(key({ key: 'k', ctrlKey: true }), true)).toBeNull()
    expect(paletteShortcut(key({ key: 'k', ctrlKey: true }), false)).toBe('commands')
    expect(paletteShortcut(key({ key: 'P', ctrlKey: true }), false)).toBe('goto')
    expect(paletteShortcut(key({ key: 'k', metaKey: true }), false)).toBeNull()
    expect(paletteShortcut(key({ key: 'k', metaKey: true, shiftKey: true }), true)).toBeNull()
    expect(paletteShortcut(key({ key: 'k', metaKey: true, altKey: true }), true)).toBeNull()
    expect(paletteShortcut(key({ key: 'j', metaKey: true }), true)).toBeNull()
    // Korean input can report a different key; the physical code still identifies it.
    expect(paletteShortcut(key({ key: 'ㅏ', code: 'KeyK', ctrlKey: true }), false)).toBe('commands')
  })
  it('recognizes composition from isComposing and keyCode 229', () => {
    expect(isImeEvent({ isComposing: true })).toBe(true)
    expect(isImeEvent({ keyCode: 229 })).toBe(true)
    expect(isImeEvent({ nativeEvent: { isComposing: true } })).toBe(true)
    expect(isImeEvent({ nativeEvent: { keyCode: 229 } })).toBe(true)
    expect(isImeEvent({ keyCode: 13 })).toBe(false)
  })
})

describe('recent palette items', () => {
  it('keeps the latest ids first, without duplicates, and survives bad storage', () => {
    localStorage.clear()
    rememberRecent('view:Home'); rememberRecent('view:One DB')
    expect(rememberRecent('view:Home')).toEqual(['view:Home', 'view:One DB'])
    for (let i = 0; i < 10; i++) rememberRecent('action:' + i)
    expect(readRecent()).toHaveLength(6)
    for (const bad of ['{broken', '{}', '[1,null,{"id":"view:Home"}]']) { localStorage.setItem(recentStorageKey, bad); expect(readRecent()).toEqual([]) }
  })
  it('keeps no record, chat or memory page, and drops what an earlier draft stored', () => {
    localStorage.clear()
    localStorage.setItem('solum.commandPalette.recent', '[{"id":"memory:x","title":"Secret"}]')
    for (const id of ['memory:02-ltm/secret.md', 'record:r1', 'chat:c1']) expect(rememberRecent(id)).toEqual([])
    expect(localStorage.length).toBe(0)
  })
})

const record = (id: string, title: string, body = ''): OneDbRecord => ({
  id, type: 'note', title, body, status: 'inbox', priority: 'medium', tags: [], properties: {}, provenance: 'user', attachments: [],
  createdAt: '2026-12-01T00:00:00Z', updatedAt: '2026-12-01T00:00:00Z',
} as unknown as OneDbRecord)

function fixture(): Bootstrap {
  return {
    settings: { ...structuredClone(DEFAULT_SOLUM_SETTINGS), general: { ...DEFAULT_SOLUM_SETTINGS.general, onboardingCompleted: true } }, workspaceDir: '/workspace/solum', workspaceKey: 'key', databaseRights: 'private', nextRuns: {}, schedulerTimeZone: 'UTC',
    budget: { limitUsd: 0, spentUsd: 0, callsWithoutCost: 0, since: '2026-12-01T00:00:00Z', resetsAt: '2027-01-01T00:00:00Z', warning: false, usedUp: false },
    models: [{ id: 'auto', name: 'Auto', kind: 'builtin', available: true, note: '' }],
    records: [record('r1', 'Weekly planning', 'Plan the week'), record('r2', '회의 준비', '회의 안건')],
    savedViews: [], captures: {total:0,listed:0}, dashboards: [], evaluatedDashboards: [], activeMemorySystem: 'memory-forest',
    memoryStatuses: [
      { kind: 'memory-forest', rootDir: '/f', fileCount: 1, pendingProposals: 0, currentRevision: '1', instance: 'f' },
      { kind: 'llm-wiki', rootDir: '/w', fileCount: 1, pendingProposals: 0, currentRevision: '1', instance: 'w' },
    ],
    memoryProposals: [],
    jobs: [
      { id: 'nightly', name: 'Nightly index', type: 'memory_reindex', schedule: '0 3 * * *', owner: 'solum_daemon', enabled: true, description: '' },
      { id: 'paused', name: 'Paused job', type: 'memory_reindex', schedule: '0 3 * * *', owner: 'solum_daemon', enabled: false, description: '' },
    ],
    runs: [], overlaps: [], channels: [], agentServices: [],
    grokBotBridge: { command: 'ssh …' }, grokBotMcpConfig: { mcpServers: { solum: { type: 'http', url: 'http://localhost:47821/mcp' } } },
    exclusionRules: { excludeApps: [], excludeNotifications: { apps: [], keywords: [] } }, audit: [],
    repriseStatus: { enabled: false, capturing: false, stage: 'staged', platform: 'linux', platformSupported: true, nativeBackendAvailable: false, requiredPermissions: [], note: 'Staged', config: { enabled: false, captureScreen: true, captureAudio: false, intervalSeconds: 10 } },
  } as unknown as Bootstrap
}

const mac = () => Object.defineProperty(navigator, 'platform', { value: 'MacIntel', configurable: true })
const press = (init: KeyboardEventInit & { key: string }, target: Element | Window = window) =>
  fireEvent.keyDown(target, { metaKey: true, ...init })

async function openApp() {
  render(<App />)
  await screen.findByRole('heading', { name: 'Home' })
}
const palette = () => screen.queryByRole('dialog', { name: /Command palette|Go to|명령 팔레트|^이동$/ })
async function openPalette(init: KeyboardEventInit & { key: string } = { key: 'k' }) {
  press(init)
  return screen.findByRole('dialog', { name: /Command palette|Go to|명령 팔레트|^이동$/ })
}
const options = () => within(screen.getByRole('listbox', { name: /Results|결과/ })).getAllByRole('option')
const selected = () => options().find(option => option.getAttribute('aria-selected') === 'true')!
const input = () => within(palette() as HTMLElement).getByRole('combobox')

beforeEach(() => {
  mac()
  window.matchMedia = vi.fn(() => Object.assign(new EventTarget(), { matches: false })) as unknown as typeof window.matchMedia
  HTMLDialogElement.prototype.showModal = function () { this.open = true }
  HTMLDialogElement.prototype.close = function () { this.open = false }
  Element.prototype.scrollIntoView = vi.fn()
  localStorage.clear(); window.history.replaceState({}, '', '/')
  act(() => { initializeTheme().syncFromSettings(DEFAULT_SOLUM_SETTINGS.appearance); initializeI18n().syncFromSettings({ ...DEFAULT_SOLUM_SETTINGS.general, language: 'en' }) })
  vi.spyOn(api, 'bootstrap').mockImplementation(async () => fixture())
  vi.spyOn(api, 'searchRecords').mockImplementation(async query => ({ hits: query.includes('plan') ? [{ recordId: 'r1', type: 'note', title: 'Weekly planning', at: '', excerpt: 'Plan the week', inText: true, score: 1 }] : [] }))
  vi.spyOn(api, 'conversations').mockResolvedValue({ conversations: [] })
  vi.spyOn(api, 'memoryPages').mockImplementation(async (instance) => ({ instance, readOnly: false, listed: true, pages: [], dailyNotes: [], dailyFolder: '05-daily' }))
  vi.spyOn(api, 'memoryPage').mockImplementation(async (instance, path) => ({ instance, path, title: 'Memory notes', layer: 'wiki', content: '# About memory', seen: '', readOnly: false, listed: true, links: [], backlinks: [], backlinkCount: 0 }))
  vi.spyOn(api, 'search').mockImplementation(async query => query.includes('memo') ? [{ path: 'wiki/memory.md', title: 'Memory notes', layer: 'wiki', line: 3, excerpt: 'About memory', score: 1, system: 'memory-forest' }] : [])
})
afterEach(() => { cleanup(); vi.restoreAllMocks() })

describe('command palette in the app', () => {
  it('opens with Cmd+K from a text field, toggles closed, and restores focus', async () => {
    await openApp()
    const composer = screen.getByRole('textbox', { name: 'Message Solum' })
    composer.focus()
    const dialog = await openPalette()
    expect(within(dialog).getByRole('combobox')).toBe(document.activeElement)
    expect(within(dialog).getByRole('listbox')).toBeTruthy()
    expect(within(dialog).getByRole('group', { name: 'Views' })).toBeTruthy()
    expect(within(dialog).getByRole('group', { name: 'Commands' })).toBeTruthy()
    press({ key: 'k' })
    await waitFor(() => expect(palette()).toBeNull())
    await waitFor(() => expect(document.activeElement).toBe(composer))
  })

  it('moves focus to the heading of a view chosen in the palette, and keeps the search field focused for the search command', async () => {
    await openApp()
    await openPalette()
    fireEvent.click(await within(await screen.findByRole('group', { name: 'Views' })).findByRole('option', { name: /^Security/ }))
    await waitFor(() => expect(palette()).toBeNull())
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('heading', { name: 'Security', level: 1 })))
    await openPalette()
    fireEvent.change(input(), { target: { value: 'Search records' } })
    fireEvent.click(await within(await screen.findByRole('group', { name: 'Commands' })).findByRole('option', { name: /^Search records/ }))
    await waitFor(() => expect(palette()).toBeNull())
    expect(await screen.findByRole('heading', { name: 'Search', level: 1 })).toBeTruthy()
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('searchbox', { name: 'Search or ask' })))
  })

  it('opens from the toolbar button and closes with Escape', async () => {
    await openApp()
    fireEvent.click(screen.getByRole('button', { name: /Open command palette/ }))
    const dialog = await screen.findByRole('dialog', { name: 'Command palette' })
    fireEvent.keyDown(within(dialog).getByRole('combobox'), { key: 'Escape' })
    await waitFor(() => expect(palette()).toBeNull())
  })

  it('does not open while an IME composition is active', async () => {
    await openApp()
    press({ key: 'k', isComposing: true })
    press({ key: 'k', keyCode: 229 })
    expect(palette()).toBeNull()
  })

  it('opens go-to mode with Cmd+P, listing views without commands', async () => {
    await openApp()
    const dialog = await openPalette({ key: 'p' })
    expect(dialog.getAttribute('aria-label')).toBe('Go to')
    expect(within(dialog).queryByRole('group', { name: 'Commands' })).toBeNull()
    expect(within(dialog).getByRole('group', { name: 'One DB records' })).toBeTruthy()
  })

  it('moves with the arrow keys, wraps, and opens the chosen view with Enter', async () => {
    await openApp()
    const dialog = await openPalette()
    const box = within(dialog).getByRole('combobox')
    expect(selected().textContent).toContain('Home')
    fireEvent.keyDown(box, { key: 'ArrowDown' })
    expect(selected().textContent).toContain('Search')
    fireEvent.keyDown(box, { key: 'ArrowUp' })
    fireEvent.keyDown(box, { key: 'ArrowUp' })
    expect(selected()).toBe(options()[options().length - 1])
    fireEvent.change(box, { target: { value: 'sched' } })
    expect(selected().textContent).toContain('Scheduler')
    fireEvent.keyDown(box, { key: 'Enter' })
    await waitFor(() => expect(palette()).toBeNull())
    expect(screen.getByRole('heading', { name: 'Scheduler', level: 1 })).toBeTruthy()
    // The jump is remembered and shown first next time.
    await openPalette()
    expect(within(screen.getByRole('group', { name: 'Recent' })).getAllByRole('option')[0].textContent).toContain('Scheduler')
  })

  it('opens a settings tab from the palette', async () => {
    await openApp()
    await openPalette()
    fireEvent.change(input(), { target: { value: 'settings: appearance' } })
    const match = options().find(option => option.textContent?.includes('Settings: Appearance'))!
    fireEvent.click(match)
    await screen.findByRole('dialog', { name: 'Settings' })
    expect(palette()).toBeNull()
  })

  it('searches One DB records live without saving history, and opens the record', async () => {
    await openApp()
    await openPalette()
    fireEvent.change(input(), { target: { value: 'plan' } })
    await waitFor(() => expect(api.searchRecords).toHaveBeenCalled())
    expect(vi.mocked(api.searchRecords).mock.calls[0][3]).toBe(false)
    const hit = await within(await screen.findByRole('group', { name: 'One DB records' })).findByRole('option', { name: /Weekly planning/ })
    fireEvent.click(hit)
    await waitFor(() => expect(palette()).toBeNull())
    expect(await screen.findByRole('heading', { name: 'One DB', level: 1 })).toBeTruthy()
    await waitFor(() => expect(screen.getByRole('dialog')).toBeTruthy())
    expect(within(screen.getByRole('dialog')).getByDisplayValue('Weekly planning')).toBeTruthy()
  })

  it('does not go through the text of every record with each key', async () => {
    let read = 0
    const many = Array.from({ length: 50 }, (_, index) => Object.defineProperty(record('n' + index, '메모 ' + index), 'body', { enumerable: true, get: () => { read++; return '회의 안건' } }))
    vi.mocked(api.bootstrap).mockImplementation(async () => ({ ...fixture(), records: [...many, record('r2', '회의 준비')] }))
    vi.mocked(api.searchRecords).mockImplementation(async () => ({ hits: [{ recordId: 'n7', type: 'note', title: '메모 7', at: '', excerpt: '회의 안건', inText: true, score: 1 }] }))
    await openApp()
    await openPalette()
    read = 0
    for (const value of ['ㅎ', '호', '회', '회의']) fireEvent.change(input(), { target: { value } })
    expect(read).toBe(0)
    // By its title at once, and by its text from solumd.
    const records = () => within(screen.getByRole('group', { name: 'One DB records' })).getAllByRole('option').map(option => option.textContent)
    expect(records()).toEqual([expect.stringContaining('회의 준비')])
    await waitFor(() => expect(records()).toEqual([expect.stringContaining('메모 7')]))
  })

  it('shows records and chats while the memory still looks, and what it finds after that', async () => {
    const chat = { id: 'c2', title: 'Trip to Oslo', pinned: false, onDevice: false, createdAt: '', updatedAt: '' }
    vi.mocked(api.conversations).mockImplementation(async query => ({ conversations: query ? [chat] : [] }) as never)
    let found = (_: never) => {}
    vi.mocked(api.search).mockImplementation(() => new Promise(done => { found = done }))
    await openApp()
    await openPalette()
    fireEvent.change(input(), { target: { value: 'oslo plan' } })
    expect(await screen.findByRole('option', { name: /Trip to Oslo/ })).toBeTruthy()
    expect(await screen.findByRole('option', { name: /Plan the week/ })).toBeTruthy()
    // It is not over yet.
    expect(screen.getByText('Searching…')).toBeTruthy()
    act(() => found([{ path: 'wiki/oslo.md', title: 'Oslo', layer: 'wiki', line: 1, excerpt: '', score: 1, system: 'memory-forest' }] as never))
    expect(await screen.findByRole('option', { name: /wiki\/oslo.md/ })).toBeTruthy()
    expect(screen.queryByText('Searching…')).toBeNull()
  })

  it('keeps what was chosen with the arrow keys when more is found above it', async () => {
    const chat = { id: 'c2', title: 'planning trip', pinned: false, onDevice: false, createdAt: '', updatedAt: '' }
    let found = (_: never) => {}
    vi.mocked(api.conversations).mockImplementation(query => query ? new Promise(done => { found = done }) : Promise.resolve({ conversations: [] }))
    vi.mocked(api.bootstrap).mockImplementation(async () => ({ ...fixture(), records: [record('r1', 'Weekly planning'), record('r3', 'planning poker')] }))
    vi.mocked(api.searchRecords).mockResolvedValue({ hits: ['r3', 'r1'].map(id => ({ recordId: id, type: 'note', title: id === 'r1' ? 'Weekly planning' : 'planning poker', at: '', excerpt: '', inText: false, score: 1 })) })
    await openApp()
    await openPalette()
    fireEvent.change(input(), { target: { value: 'planning' } })
    await waitFor(() => expect(api.conversations).toHaveBeenLastCalledWith('planning', expect.anything()))
    fireEvent.keyDown(input(), { key: 'ArrowDown' })
    expect(selected().textContent).toContain('Weekly planning')
    act(() => found({ conversations: [chat] } as never))
    expect(await screen.findByRole('option', { name: /planning trip/ })).toBeTruthy()
    expect(selected().textContent).toContain('Weekly planning')
  })

  it('searches memory pages and opens the Memory view on the page', async () => {
    await openApp()
    await openPalette()
    fireEvent.change(input(), { target: { value: 'memo' } })
    const hit = await within(await screen.findByRole('group', { name: 'Memory pages' })).findByRole('option', { name: /Memory notes/ })
    fireEvent.click(hit)
    expect(await screen.findByRole('heading', { name: 'Memory', level: 1 })).toBeTruthy()
    // That page, and not another one of the same title.
    expect(await screen.findByRole('heading', { name: 'About memory', level: 3 })).toBeTruthy()
    expect(api.memoryPage).toHaveBeenCalledExactlyOnceWith('f', 'wiki/memory.md')
  })

  it('lists the newest chats, finds others, and opens one in Home', async () => {
    const chat = (id: string, title: string) => ({ id, title, pinned: false, onDevice: false, createdAt: '', updatedAt: '' })
    vi.mocked(api.conversations).mockImplementation(async query => ({ conversations: [query ? chat('c2', 'Trip to Oslo') : chat('c1', 'Budget')] as never }))
    const read = vi.spyOn(api, 'conversation').mockResolvedValue({ conversation: chat('c2', 'Trip to Oslo'), turns: [] } as never)
    await openApp()
    press({ key: 'p' })
    expect(await screen.findByRole('option', { name: 'Budget' })).toBeTruthy()
    fireEvent.change(input(), { target: { value: 'oslo' } })
    fireEvent.click(await screen.findByRole('option', { name: 'Trip to Oslo' }))
    await waitFor(() => expect(palette()).toBeNull())
    expect(await screen.findByRole('heading', { name: 'Trip to Oslo' })).toBeTruthy()
    expect(read).toHaveBeenCalledWith('c2')
    expect(localStorage.getItem(recentStorageKey)).toBeNull()
    await openPalette()
    fireEvent.change(input(), { target: { value: 'new chat' } })
    fireEvent.keyDown(input(), { key: 'Enter' })
    await waitFor(() => expect(screen.queryByRole('heading', { name: 'Trip to Oslo' })).toBeNull())
  })

  it('finds Korean views by choseong', async () => {
    await openApp()
    act(() => initializeI18n().setPreference('ko'))
    press({ key: 'k' })
    const dialog = await screen.findByRole('dialog', { name: '명령 팔레트' })
    fireEvent.change(within(dialog).getByRole('combobox'), { target: { value: 'ㅅㅈ' } })
    expect(options()[0].textContent).toContain('설정')
  })

  it('runs quick actions: new record, theme and language', async () => {
    const update = vi.spyOn(api, 'updateSettings').mockImplementation(async patch => ({ settings: { ...structuredClone(DEFAULT_SOLUM_SETTINGS), ...patch } as never }))
    await openApp()
    await openPalette()
    fireEvent.change(input(), { target: { value: 'dark theme' } })
    fireEvent.keyDown(input(), { key: 'Enter' })
    await waitFor(() => expect(update).toHaveBeenCalledWith({ appearance: { theme: 'dark' } }))

    await openPalette()
    fireEvent.change(input(), { target: { value: 'korean' } })
    fireEvent.click(options().find(option => option.textContent?.includes('Switch to 한국어'))!)
    await waitFor(() => expect(update).toHaveBeenCalledWith({ general: { language: 'ko' } }))
    act(() => initializeI18n().setPreference('en'))

    await openPalette()
    fireEvent.change(input(), { target: { value: 'new record' } })
    fireEvent.keyDown(input(), { key: 'Enter' })
    expect(await screen.findByRole('heading', { name: 'One DB', level: 1 })).toBeTruthy()
    await waitFor(() => expect(screen.getByRole('dialog')).toBeTruthy())
  })

  it('runs an enabled scheduler job through the same route as the Scheduler view', async () => {
    const run = vi.spyOn(api, 'run').mockResolvedValue({} as never)
    await openApp()
    await openPalette()
    fireEvent.change(input(), { target: { value: 'run now' } })
    expect(options().some(option => option.textContent?.includes('Paused job'))).toBe(false)
    fireEvent.click(options().find(option => option.textContent?.includes('Nightly index'))!)
    await waitFor(() => expect(run).toHaveBeenCalledWith('nightly'))
  })

  it('asks before switching memory', async () => {
    const swap = vi.spyOn(api, 'switchMemory').mockResolvedValue({} as never)
    await openApp()
    await openPalette()
    fireEvent.change(input(), { target: { value: 'switch memory' } })
    fireEvent.click(options().find(option => option.textContent?.includes('LLM Wiki'))!)
    expect(swap).not.toHaveBeenCalled()
    const confirm = await screen.findByRole('alertdialog')
    fireEvent.click(within(confirm).getByRole('button', { name: 'Switch' }))
    await waitFor(() => expect(swap).toHaveBeenCalledWith('llm-wiki', 'w'))
  })

  it('stores nothing of a workspace', async () => {
    await openApp()
    for (const [query, name] of [['plan', /Weekly planning/], ['memo', /Memory notes/]] as const) {
      await openPalette()
      fireEvent.change(input(), { target: { value: query } })
      fireEvent.click(await screen.findByRole('option', { name }))
      await waitFor(() => expect(palette()).toBeNull())
      const form = screen.queryByRole('dialog')
      if (form) fireEvent.click(within(form).getByRole('button', { name: 'Close' }))
    }
    expect(localStorage.getItem(recentStorageKey)).toBeNull()
    expect(JSON.stringify({ ...localStorage })).not.toMatch(/r1|planning|Plan the week|memory\.md|About memory/)
  })

  it('offers no command in go-to mode, also not one that was used last', async () => {
    vi.spyOn(api, 'run').mockResolvedValue({} as never)
    await openApp()
    for (const query of ['run now', 'toggle sidebar']) {
      await openPalette()
      fireEvent.change(input(), { target: { value: query } })
      fireEvent.keyDown(input(), { key: 'Enter' })
      await waitFor(() => expect(palette()).toBeNull())
    }
    await openPalette()
    // A job never comes back on its own either.
    expect(within(screen.getByRole('group', { name: 'Recent' })).getAllByRole('option').map(option => option.textContent)).toEqual([expect.stringContaining('Toggle sidebar')])
    press({ key: 'p' })
    expect((await screen.findByRole('dialog', { name: 'Go to' })).textContent).not.toMatch(/Toggle sidebar|Run now/)
    expect(screen.queryByRole('group', { name: 'Recent' })).toBeNull()
  })

  it('does one thing at a time, and says when it failed after the palette was closed', async () => {
    let fail!: (error: Error) => void
    const swap = vi.spyOn(api, 'switchMemory').mockImplementation(() => new Promise((_, reject) => { fail = reject }))
    const run = vi.spyOn(api, 'run').mockResolvedValue({} as never)
    await openApp()
    await openPalette()
    fireEvent.change(input(), { target: { value: 'switch memory' } })
    fireEvent.keyDown(input(), { key: 'Enter' })
    act(() => { for (let i = 0; i < 3; i++) fireEvent.keyDown(input(), { key: 'Enter' }) })
    expect(swap).toHaveBeenCalledTimes(1)
    fireEvent.change(input(), { target: { value: 'run now' } })
    fireEvent.keyDown(input(), { key: 'Enter' })
    expect(run).not.toHaveBeenCalled()
    fireEvent.keyDown(input(), { key: 'Escape' })
    await waitFor(() => expect(palette()).toBeNull())
    await act(async () => fail(new Error('The folder is gone')))
    expect(screen.getByText('The folder is gone')).toBeTruthy()
    await openPalette()
    expect(screen.queryByText('The folder is gone')).toBeNull()
  })

  it('confirms only a memory that can still be chosen', async () => {
    let memoryStatuses = fixture().memoryStatuses
    vi.mocked(api.bootstrap).mockImplementation(async () => ({ ...fixture(), memoryStatuses }))
    const swap = vi.spyOn(api, 'switchMemory').mockResolvedValue({} as never)
    await openApp()
    await openPalette()
    fireEvent.change(input(), { target: { value: 'switch memory' } })
    fireEvent.keyDown(input(), { key: 'Enter' })
    expect(screen.getByRole('alertdialog')).toBeTruthy()
    memoryStatuses = memoryStatuses.map(status => status.kind === 'llm-wiki' ? { ...status, unavailableDir: '/w' } : status)
    await act(async () => { window.dispatchEvent(new Event('focus')) })
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())
    fireEvent.keyDown(input(), { key: 'Enter' })
    expect(swap).not.toHaveBeenCalled()
  })

  it('starts a job once, also when the palette is closed and opened again meanwhile', async () => {
    let done!: () => void
    const run = vi.spyOn(api, 'run').mockImplementation(() => new Promise(resolve => { done = () => resolve({} as never) }))
    await openApp()
    const again = async () => {
      await openPalette()
      fireEvent.change(input(), { target: { value: 'run now' } })
      fireEvent.keyDown(input(), { key: 'Enter' })
    }
    await again()
    fireEvent.keyDown(input(), { key: 'Escape' })
    await waitFor(() => expect(palette()).toBeNull())
    await again()
    expect(run).toHaveBeenCalledTimes(1)
    // The job goes on in solumd, and the palette says so.
    expect(selected().textContent).toContain('Running…')
    expect((await screen.findByRole('alert')).textContent).toBe('This is still running.')
    // Going somewhere is not held up.
    fireEvent.change(input(), { target: { value: 'security' } })
    fireEvent.keyDown(input(), { key: 'Enter' })
    expect(await screen.findByRole('heading', { name: 'Security', level: 1 })).toBeTruthy()
    await act(async () => done())
    await again()
    await waitFor(() => expect(run).toHaveBeenCalledTimes(2))
  })

  it.each(['theme', 'korean'])('waits for solumd before it saves the %s again', async query => {
    let done!: () => void
    const update = vi.spyOn(api, 'updateSettings').mockImplementation(() => new Promise(resolve => { done = () => resolve({ settings: DEFAULT_SOLUM_SETTINGS } as never) }))
    await openApp()
    for (let i = 0; i < 2; i++) {
      await openPalette()
      fireEvent.change(input(), { target: { value: query } })
      fireEvent.keyDown(input(), { key: 'Enter' })
      await waitFor(() => expect(update).toHaveBeenCalled())
      fireEvent.keyDown(input(), { key: 'Escape' })
      await waitFor(() => expect(palette()).toBeNull())
    }
    expect(update).toHaveBeenCalledTimes(1)
    await act(async () => done())
  })

  it('shows nothing of another memory or workspace, also from an answer that comes late', async () => {
    let state = fixture()
    const seen = () => screen.queryByRole('option', { name: /Memory notes|Weekly planning/ })
    const become = async (next: Bootstrap) => { state = next; await act(async () => { window.dispatchEvent(new Event('focus')) }) }
    const memory = (kind: 'memory-forest' | 'llm-wiki', instance: string): Bootstrap =>
      ({ ...fixture(), records: [], activeMemorySystem: kind, memoryStatuses: fixture().memoryStatuses.map(status => status.kind === kind ? { ...status, instance } : status) })
    vi.mocked(api.bootstrap).mockImplementation(async () => state)
    state = memory('memory-forest', 'one')
    await openApp()
    await openPalette()
    const answers: (() => void)[] = []
    const hit = await api.search('memo', new AbortController().signal)
    vi.mocked(api.search).mockClear().mockImplementation(() => new Promise(resolve => { answers.push(() => resolve(hit)) }))
    fireEvent.change(input(), { target: { value: 'memo' } })
    await waitFor(() => expect(answers).toHaveLength(1))
    await act(async () => answers[0]!())
    expect(seen()).toBeTruthy()

    await become(memory('llm-wiki', 'two'))
    expect(seen()).toBeNull()
    await waitFor(() => expect(answers).toHaveLength(2))
    // Back again before it answers, and connected anew.
    await become(memory('memory-forest', 'three'))
    await act(async () => answers[1]!())
    expect(seen()).toBeNull()
    await waitFor(() => expect(answers).toHaveLength(3))
    await act(async () => answers[2]!())
    expect(seen()).toBeTruthy()
    expect(vi.mocked(api.search).mock.calls.map(call => call[2])).toEqual(['one', 'two', 'three'])

    await become({ ...memory('memory-forest', 'three'), workspaceDir: '/another', workspaceKey: 'another' })
    expect(seen()).toBeNull()
  })

  it('reads the workspace again when solumd uses another memory by now', async () => {
    await openApp()
    await openPalette()
    vi.mocked(api.bootstrap).mockClear()
    vi.mocked(api.search).mockRejectedValue(Object.assign(new Error('Another memory is in use now.'), { status: 409 }))
    fireEvent.change(input(), { target: { value: 'memo' } })
    expect((await screen.findByRole('alert')).textContent).toBe('Another memory is in use now.')
    expect(api.bootstrap).toHaveBeenCalledOnce()
  })

  it('asks again when the memory to confirm was connected anew', async () => {
    let instance = 'one'
    vi.mocked(api.bootstrap).mockImplementation(async () => ({ ...fixture(), memoryStatuses: fixture().memoryStatuses.map(status => ({ ...status, instance })) }))
    const swap = vi.spyOn(api, 'switchMemory').mockResolvedValue({} as never)
    await openApp()
    await openPalette()
    fireEvent.change(input(), { target: { value: 'switch memory' } })
    fireEvent.keyDown(input(), { key: 'Enter' })
    expect(screen.getByRole('alertdialog')).toBeTruthy()
    instance = 'two'
    await act(async () => { window.dispatchEvent(new Event('focus')) })
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())
    fireEvent.keyDown(input(), { key: 'Enter' })
    expect(swap).not.toHaveBeenCalled()
    fireEvent.keyDown(input(), { key: 'Enter' })
    await waitFor(() => expect(swap).toHaveBeenCalledWith('llm-wiki', 'two'))
  })

  it('stays closed over another dialog, whose text would be lost', async () => {
    await openApp()
    await openPalette()
    fireEvent.change(input(), { target: { value: 'new record' } })
    fireEvent.keyDown(input(), { key: 'Enter' })
    await waitFor(() => expect(palette()).toBeNull())
    expect(await screen.findByRole('dialog')).toBeTruthy()
    press({ key: 'k' }); press({ key: 'p' })
    expect(palette()).toBeNull()
  })

  it('lets go of the memory page once another view is chosen', async () => {
    await openApp()
    await openPalette()
    fireEvent.change(input(), { target: { value: 'memo' } })
    fireEvent.click(await screen.findByRole('option', { name: /Memory notes/ }))
    expect(await screen.findByRole('heading', { name: 'About memory', level: 3 })).toBeTruthy()
    for (const name of [/^Security/, /^Memory/]) fireEvent.click(within(screen.getByRole('navigation')).getByRole('button', { name }))
    expect(await screen.findByText('Choose a page, or open a search result, to read it here.')).toBeTruthy()
    expect(api.memoryPage).toHaveBeenCalledOnce()
  })

  it('keeps Enter and Escape for the Korean IME while it composes', async () => {
    await openApp()
    const dialog = await openPalette()
    const box = within(dialog).getByRole('combobox')
    fireEvent.change(box, { target: { value: 'sched' } })
    fireEvent.compositionStart(box)
    fireEvent.keyDown(box, { key: 'Enter', isComposing: true })
    fireEvent.keyDown(box, { key: 'Enter', keyCode: 229 })
    expect(palette()).toBeTruthy()
    expect(screen.getByRole('heading', { name: 'Home', level: 1 })).toBeTruthy()
    fireEvent.keyDown(box, { key: 'Escape', keyCode: 229 })
    expect(palette()).toBeTruthy()
    fireEvent.compositionEnd(box)
    fireEvent.keyDown(box, { key: 'Enter' })
    await waitFor(() => expect(palette()).toBeNull())
    expect(screen.getByRole('heading', { name: 'Scheduler', level: 1 })).toBeTruthy()
  })

  it('shows a clean empty state when nothing matches', async () => {
    await openApp()
    const dialog = await openPalette()
    fireEvent.change(input(), { target: { value: 'qqzzxx' } })
    await waitFor(() => expect(within(dialog).getByText(/Nothing matches/)).toBeTruthy())
    expect(within(screen.getByRole('listbox', { name: 'Results' })).queryAllByRole('option')).toHaveLength(0)
    fireEvent.keyDown(input(), { key: 'Enter' })
    expect(palette()).toBeTruthy()
  })
})
