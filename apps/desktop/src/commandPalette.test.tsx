// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_SOLUM_SETTINGS } from '../../../packages/core/src/settings/settings'
import { api, type Bootstrap, type OneDbRecord } from './api'
import App from './App'
import { CommandPalette, type PaletteActions } from './components/CommandPalette'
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
    capture: { supported: false, state: 'off', permission: 'unknown' },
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
  vi.spyOn(api,'homeConversation').mockImplementation(async()=>({workspaceKey:fixture().workspaceKey,conversation:null,turns:[],queue:[],draft:{value:'',onDevice:false,attachmentIds:[],attachments:[],revision:0}}))
  vi.spyOn(api, 'memoryPages').mockImplementation(async (instance) => ({ instance, readOnly: false, listed: true, pages: [], dailyNotes: [], dailyFolder: '05-daily' }))
  vi.spyOn(api, 'memoryPage').mockImplementation(async (instance, path) => ({ instance, path, title: 'Memory notes', layer: 'wiki', content: '# About memory', seen: '', readOnly: false, listed: true, links: [], backlinks: [], backlinkCount: 0 }))
  vi.spyOn(api, 'search').mockImplementation(async query => query.includes('memo') ? [{ path: 'wiki/memory.md', title: 'Memory notes', layer: 'wiki', line: 3, excerpt: 'About memory', score: 1, system: 'memory-forest' }] : [])
})
afterEach(() => { cleanup(); vi.restoreAllMocks() })

it('goes from the notice of a task that ended to its record, and says so when that is gone', async () => {
  const task = (recordId: string) => ({ id: `task:${recordId}`, at: '2026-12-01T00:00:00Z', seen: true, kind: 'task_ended' as const, recordId, title: 'Weekly planning', outcome: 'done' as const })
  vi.spyOn(api, 'notices').mockResolvedValue({ notices: [task('r1'), task('gone')], unchecked: [] })
  vi.spyOn(api, 'recordsOf').mockResolvedValue({ records: [] } as never)
  await openApp()
  const open = async (at: number) => { fireEvent.click(screen.getByRole('button', { name: /^Notices/ })); fireEvent.click((await screen.findAllByRole('button', { name: 'Open the record' }))[at]!) }
  await open(1)
  expect(await screen.findByText('This record is no longer there.')).toBeTruthy()
  await open(0)
  expect(await screen.findByRole('dialog', { name: 'Edit record' })).toBeTruthy()
  expect(screen.queryByText('This record is no longer there.')).toBeNull()
  // The chat is still there behind it.
  expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Home')
})

it('goes from the notice of a job to that run, with what it did and why it was not on time', async () => {
  const until = '2026-12-01T09:00:00Z', job = { id: 'brief', type: 'brief' as const, name: 'Daily brief' }
  vi.spyOn(api, 'notices').mockResolvedValue({ notices: [{ id: 'late:started:' + until, at: until, seen: true, kind: 'jobs_late', jobs: [{ ...job, run: 'run-1', due: '2026-12-01T08:00:00Z' }], why: 'started', until }], unchecked: [] })
  const run = { id: 'run-1', jobId: 'brief', jobName: 'Daily brief', jobType: 'brief' as const, owner: 'solum_daemon' as const, startedAt: until, finishedAt: until, status: 'ok' as const, summary: '3 memory pages and 0 pending proposals.', metrics: {}, late: { due: '2026-12-01T08:00:00Z', why: 'started' as const, until } }
  const detail = vi.spyOn(api, 'jobRun').mockResolvedValue({ detail: { id: 'run-1', startedAt: until, run, steps: [] } })
  // A job without steps has no list of them, and is not asked for one.
  const steps = vi.spyOn(api, 'pipeline')
  await openApp()
  fireEvent.click(screen.getByRole('button', { name: /^Notices/ })); fireEvent.click(await screen.findByRole('button', { name: /^Open: / }))
  const dialog = await screen.findByRole('dialog', { name: 'What this run did' })
  expect(await within(dialog).findByText(/^Not on time\. Planned for .* Solum was not started until /)).toBeTruthy()
  expect(within(dialog).getByText('3 memory pages and 0 pending proposals.')).toBeTruthy()
  expect(detail).toHaveBeenCalledWith('brief', 'run-1'); expect(steps).not.toHaveBeenCalled()
  fireEvent.click(within(dialog).getByRole('button', { name: 'Close' }))
  expect(screen.queryByRole('dialog', { name: 'What this run did' })).toBeNull()
})

it('goes from the answer of a job of the user to that run, which has no list of steps to ask for', async () => {
  const at = '2026-12-01T09:00:00Z', job = { id: 'own-1', type: 'own' as const, name: 'Plan of the day' }
  vi.spyOn(api, 'notices').mockResolvedValue({ notices: [{ id: 'run:run-1', at, seen: true, kind: 'job_done', run: 'run-1', job }], unchecked: [] })
  const run = { id: 'run-1', jobId: 'own-1', jobName: job.name, jobType: 'own' as const, owner: 'solum_daemon' as const, startedAt: at, finishedAt: at, status: 'ok' as const, summary: 'claude answered with 10 characters.', metrics: {}, steps: 1, late: { due: '2026-12-01T08:00:00Z' } }
  const detail = vi.spyOn(api, 'jobRun').mockResolvedValue({ detail: { id: 'run-1', startedAt: at, run, steps: [{ kind: 'prompt', name: job.name, state: 'ok', summary: run.summary, metrics: {}, log: 'THE ANSWER', hasLog: true }] } } as never)
  const steps = vi.spyOn(api, 'pipeline').mockRejectedValue(new Error('No steps')), now = await api.bootstrap()
  vi.spyOn(api, 'bootstrap').mockResolvedValue({ ...now, jobs: [...now.jobs, { ...job, schedule: '@once 2026-12-01T09:00', owner: 'solum_daemon', enabled: false, description: '' }] })
  vi.spyOn(api, 'ownJobs').mockResolvedValue([])
  await openApp()
  fireEvent.click(screen.getByRole('button', { name: /^Notices/ })); fireEvent.click(await screen.findByRole('button', { name: /^Open: / }))
  const dialog = await screen.findByRole('dialog', { name: 'What this run did' })
  expect(await within(dialog).findByText('THE ANSWER')).toBeTruthy()
  expect(within(dialog).getByText(/^Not on time\. Planned for .* Solum does not know why\.$/)).toBeTruthy()
  expect(within(dialog).queryByRole('alert')).toBeNull()
  expect(detail).toHaveBeenCalledWith('own-1', 'run-1'); expect(steps).not.toHaveBeenCalledWith('own-1')
  // It lies over the page, and the way to all jobs is a button of its own.
  expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Home')
  fireEvent.click(within(dialog).getByRole('button', { name: 'Open Scheduler' }))
  expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Scheduler'); expect(screen.queryByRole('dialog')).toBeNull()
})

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

  it('moves focus to the heading of a view chosen in the palette, and focuses the same composer for Ask Solum', async () => {
    await openApp()
    await openPalette()
    fireEvent.click(await within(await screen.findByRole('group', { name: 'Views' })).findByRole('option', { name: /^Security/ }))
    await waitFor(() => expect(palette()).toBeNull())
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('heading', { name: 'Security', level: 1 })))
    await openPalette()
    fireEvent.change(input(), { target: { value: 'Ask Solum' } })
    fireEvent.click(await within(await screen.findByRole('group', { name: 'Commands' })).findByRole('option', { name: /^Ask Solum/ }))
    await waitFor(() => expect(palette()).toBeNull())
    expect(await screen.findByRole('heading', { name: 'Home', level: 1 })).toBeTruthy()
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('textbox', { name: 'Message Solum' })))
  })

  it('does not treat an app command palette query as a Home chat message',async()=>{
    const chat=vi.spyOn(api,'askHome')
    await openApp()
    await openPalette()
    fireEvent.change(input(),{target:{value:'quarterly budget'}})
    fireEvent.keyDown(input(),{key:'Enter',metaKey:true})
    // It opens all results, and leaves the message of Home alone.
    await screen.findByRole('heading',{name:'Search',level:1})
    expect((screen.getByRole('textbox',{name:'Message Solum',hidden:true}) as HTMLTextAreaElement).value).toBe('')
    expect(chat).not.toHaveBeenCalled()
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

  it('lists no capture among One DB records, finds a moment under Moments, and opens the Timeline there (#957)', async () => {
    const shot = { ...record('c1', 'Screen'), type: 'capture', startAt: '2026-12-01T09:00:00.000Z', properties: { appName: 'Notes' } } as OneDbRecord
    vi.mocked(api.bootstrap).mockImplementation(async () => ({ ...fixture(), records: [...fixture().records, shot] }))
    const at = '2026-12-01T09:00:00.000Z'
    vi.mocked(api.searchRecords).mockImplementation(async (_query, filters) => filters.type === 'capture'
      ? { hits: [{ recordId: 'c1', type: 'capture', title: 'Screen', at, app: 'Notes', excerpt: 'heron', inText: true, score: 1 }] }
      : { hits: [] })
    const timeline = vi.spyOn(api, 'timeline').mockResolvedValue({ frames: [{ id: 'c1', at: Date.parse(at), app: 'Notes', title: 'Screen', text: '', bookmarked: false }], older: false, newer: false })
    await openApp()
    await openPalette({ key: 'p' })
    const beforeTyping = within(screen.getByRole('group', { name: 'One DB records' })).getAllByRole('option').map(option => option.textContent).join(' ')
    expect(beforeTyping).not.toContain('Screen')
    fireEvent.change(input(), { target: { value: 'heron' } })
    const moment = await within(await screen.findByRole('group', { name: 'Moments' })).findByRole('option', { name: /Screen/ })
    fireEvent.click(moment)
    await waitFor(() => expect(palette()).toBeNull())
    expect(await screen.findByRole('dialog', { name: 'Timeline' })).toBeTruthy()
    await waitFor(() => expect(timeline).toHaveBeenCalledWith({ around: Date.parse(at) }))
  })

  it('moves with the arrow keys, wraps, and opens the chosen view with Enter', async () => {
    await openApp()
    const dialog = await openPalette()
    const box = within(dialog).getByRole('combobox')
    expect(selected().textContent).toContain('Home')
    fireEvent.keyDown(box, { key: 'ArrowDown' })
    expect(selected().textContent).toContain('One DB')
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

  it('searches One DB records live without saving history, and opens the record over the page', async () => {
    await openApp()
    await openPalette()
    fireEvent.change(input(), { target: { value: 'plan' } })
    await waitFor(() => expect(api.searchRecords).toHaveBeenCalled())
    expect(vi.mocked(api.searchRecords).mock.calls[0][3]).toBe(false)
    const hit = await within(await screen.findByRole('group', { name: 'One DB records' })).findByRole('option', { name: /Weekly planning/ })
    fireEvent.click(hit)
    await waitFor(() => expect(palette()).toBeNull())
    expect(within(await screen.findByRole('dialog', { name: 'Edit record' })).getByDisplayValue('Weekly planning')).toBeTruthy()
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Home')
  })

  it('reads local titles and tags, not every record body on each key', async () => {
    let read = 0
    const many = Array.from({ length: 50 }, (_, index) => Object.defineProperty(record('n' + index, '메모 ' + index), 'body', { enumerable: true, get: () => { read++; return '회의 안건' } }))
    vi.mocked(api.bootstrap).mockImplementation(async () => ({ ...fixture(), records: [...many, record('r2', '회의 준비')] }))
    let finish: ((value: Awaited<ReturnType<typeof api.searchRecords>>) => void)[] = []
    vi.mocked(api.searchRecords).mockImplementation(() => new Promise(resolve => { finish.push(resolve) }))
    await openApp(); await openPalette()
    read = 0
    for (const value of ['ㅎ', '호', '회', '회의']) fireEvent.change(input(), { target: { value } })
    expect(read).toBe(0)
    const labels = () => within(screen.getByRole('group', { name: 'One DB records' })).getAllByRole('option').map(option => option.textContent)
    expect(labels()).toEqual([expect.stringContaining('회의 준비')])
    await waitFor(() => expect(api.searchRecords).toHaveBeenCalled())
    await act(async () => { for (const done of finish.splice(0)) done({ hits: [{ recordId: 'n7', type: 'note', title: '메모 7', at: '', excerpt: '회의 안건', inText: true, score: 1 }] }) })
    expect(labels()).toEqual([expect.stringContaining('메모 7')])
    expect(read).toBe(0)
  })

  it('shows ranked records before slow memory, without searching chats or sending a Home turn', async () => {
    let finish!: (value: Awaited<ReturnType<typeof api.search>>) => void
    vi.mocked(api.search).mockImplementation(() => new Promise(resolve => { finish = resolve }))
    const chat = vi.spyOn(api, 'conversations'), ask = vi.spyOn(api, 'askHome')
    await openApp(); await openPalette()
    fireEvent.change(input(), { target: { value: 'plan' } })
    expect(await screen.findByRole('option', { name: /Plan the week/ })).toBeTruthy()
    expect(screen.getByText('Searching…')).toBeTruthy()
    expect(chat).not.toHaveBeenCalled(); expect(ask).not.toHaveBeenCalled()
    await act(async () => finish([{ path: 'wiki/plan.md', title: 'Plan page', layer: 'wiki', line: 1, excerpt: 'fixture', score: 1, system: 'memory-forest' }]))
    expect(await screen.findByRole('option', { name: /wiki\/plan.md/ })).toBeTruthy()
    expect(screen.queryByText('Searching…')).toBeNull()
  })

  it('keeps the selected record by identity after ranking changes its position', async () => {
    const items = [record('a', 'Planning alpha'), record('b', 'Planning beta'), record('c', 'Planning gamma')]
    vi.mocked(api.bootstrap).mockImplementation(async () => ({ ...fixture(), records: items }))
    let finish: ((value: Awaited<ReturnType<typeof api.searchRecords>>) => void)[] = []
    vi.mocked(api.searchRecords).mockImplementation(() => new Promise(resolve => { finish.push(resolve) }))
    await openApp(); await openPalette()
    fireEvent.change(input(), { target: { value: 'planning' } })
    const beta = await screen.findByRole('option', { name: /Planning beta/ })
    fireEvent.mouseMove(beta)
    expect(selected()).toBe(beta)
    await waitFor(() => expect(api.searchRecords).toHaveBeenCalled())
    await act(async () => { for (const done of finish.splice(0)) done({ hits: [items[2], items[1], items[0]].map(item => ({ recordId: item.id, type: 'note', title: item.title, at: '', excerpt: 'ranked', inText: true, score: 1 })) }) })
    expect(selected().textContent).toContain('Planning beta')
  })

  it('clears vanished selections and never opens another result until explicit navigation', async () => {
    const items = [record('a', 'Planning alpha'), record('b', 'Planning beta'), record('c', 'Planning gamma')]
    vi.mocked(api.bootstrap).mockImplementation(async () => ({ ...fixture(), records: items }))
    let pending: ((value: Awaited<ReturnType<typeof api.searchRecords>>) => void)[] = []
    let memory!: (value: Awaited<ReturnType<typeof api.search>>) => void
    vi.mocked(api.searchRecords).mockImplementation(() => new Promise(resolve => { pending.push(resolve) }))
    vi.mocked(api.search).mockImplementation(() => new Promise(resolve => { memory = resolve }))
    await openApp(); await openPalette()
    fireEvent.change(input(), { target: { value: 'planning' } })
    fireEvent.mouseMove(await screen.findByRole('option', { name: /Planning beta/ }))
    expect(selected().textContent).toContain('Planning beta')
    await waitFor(() => expect(api.searchRecords).toHaveBeenCalled())
    await act(async () => { for (const records of pending.splice(0)) records({ hits: [{ recordId: 'c', type: 'note', title: 'Planning gamma', at: '', excerpt: 'ranked', inText: false, score: 1 }] }) })
    expect(options().every(option => option.getAttribute('aria-selected') === 'false')).toBe(true)
    expect(input().hasAttribute('aria-activedescendant')).toBe(false)
    fireEvent.keyDown(input(), { key: 'Enter' })
    expect(palette()).toBeTruthy()
    await act(async () => memory([{ path: 'wiki/plan.md', title: 'Planning page', layer: 'wiki', line: 1, excerpt: '', score: 1, system: 'memory-forest' }]))
    expect(options().every(option => option.getAttribute('aria-selected') === 'false')).toBe(true)
    fireEvent.keyDown(input(), { key: 'Enter' })
    expect(palette()).toBeTruthy()
    fireEvent.keyDown(input(), { key: 'ArrowDown' })
    expect(selected().textContent).toContain('Planning gamma')
    fireEvent.keyDown(input(), { key: 'Enter' })
    await waitFor(() => expect(palette()).toBeNull())
    expect(within(await screen.findByRole('dialog', { name: 'Edit record' })).getByDisplayValue('Planning gamma')).toBeTruthy()
  })

  it.each(['unbound', 'unavailable', 'problem', 'custom'])('does not search %s memory from the navigation palette', async state => {
    const data = fixture()
    data.memoryStatuses = data.memoryStatuses.map(status => status.kind !== 'memory-forest' ? status : ({
      ...status, ...(state === 'unbound' ? { instance: undefined } : state === 'unavailable' ? { unavailableDir: '/fixture' } :
        state === 'problem' ? { problem: 'Unavailable' } : { kind: 'custom:fixture' }),
    } as typeof status))
    if (state === 'custom') data.activeMemorySystem = 'custom:fixture' as Bootstrap['activeMemorySystem']
    vi.mocked(api.bootstrap).mockResolvedValue(data)
    await openApp(); await openPalette()
    fireEvent.change(input(), { target: { value: 'plan' } })
    await waitFor(() => expect(api.searchRecords).toHaveBeenCalled())
    expect(await screen.findByRole('option', { name: /Plan the week/ })).toBeTruthy()
    expect(api.search).not.toHaveBeenCalled()
    expect(screen.queryByRole('group', { name: 'Memory pages' })).toBeNull()
  })

  it('invalidates pending memory when its status changes without an instance/revision change', async () => {
    let state = fixture()
    vi.mocked(api.bootstrap).mockImplementation(async () => state)
    let finish!: (value: Awaited<ReturnType<typeof api.search>>) => void
    vi.mocked(api.search).mockImplementation(() => new Promise(resolve => { finish = resolve }))
    await openApp(); await openPalette()
    fireEvent.change(input(), { target: { value: 'memo' } })
    await waitFor(() => expect(api.search).toHaveBeenCalledTimes(1))
    state = { ...state, memoryStatuses: state.memoryStatuses.map(status => status.kind === 'memory-forest' ? { ...status, unavailableDir: '/fixture' } : status) }
    await act(async () => { window.dispatchEvent(new Event('focus')) })
    await waitFor(() => expect(api.searchRecords).toHaveBeenCalledTimes(2))
    await act(async () => finish([{ path: 'wiki/stale.md', title: 'Stale page', layer: 'wiki', line: 1, excerpt: 'fixture', score: 1, system: 'memory-forest' }]))
    expect(screen.queryByRole('option', { name: /Stale page/ })).toBeNull()
    expect(api.search).toHaveBeenCalledTimes(1)
  })

  it('searches memory pages and opens that one over the page', async () => {
    await openApp()
    await openPalette()
    fireEvent.change(input(), { target: { value: 'memo' } })
    const hit = await within(await screen.findByRole('group', { name: 'Memory pages' })).findByRole('option', { name: /Memory notes/ })
    fireEvent.click(hit)
    // That page, and not another one of the same title.
    expect(await within(await screen.findByRole('dialog', { name: 'Memory' })).findByRole('heading', { name: 'Memory notes', level: 2 })).toBeTruthy()
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Home')
    expect(api.memoryPage).toHaveBeenCalledExactlyOnceWith('f', 'wiki/memory.md')
  })

  it('does not offer chat histories or New chat in the continuous workspace conversation',async()=>{
    const chat=vi.spyOn(api,'conversations')
    await openApp();await openPalette({key:'p'})
    expect(screen.queryByRole('group',{name:'Chats'})).toBeNull()
    fireEvent.change(input(),{target:{value:'Trip to Oslo'}})
    expect(screen.queryByRole('group',{name:'Chats'})).toBeNull()
    press({key:'p'});await openPalette()
    fireEvent.change(input(),{target:{value:'new chat'}})
    expect(screen.queryByRole('option',{name:/^New chat/})).toBeNull()
    expect(chat).not.toHaveBeenCalled()
  })

  it('uses configured name and icon for the canonical Home route, while Home remains a search alias',async()=>{
    const data=fixture();data.settings.general.assistantName='Aria QA';data.settings.general.assistantIcon='orbit'
    vi.spyOn(api,'bootstrap').mockResolvedValue(data)
    render(<App/>);await screen.findByRole('heading',{name:'Aria QA'})
    await openPalette()
    const home=within(screen.getByRole('group',{name:'Views'})).getByRole('option',{name:'Aria QA'})
    expect(home.querySelector('[data-assistant-icon="orbit"]')).toBeTruthy()
    fireEvent.change(input(),{target:{value:'Home'}})
    expect(within(screen.getByRole('group',{name:'Views'})).getByRole('option',{name:'Aria QA'})).toBeTruthy()
    fireEvent.change(input(),{target:{value:'Aria QA'}})
    fireEvent.click(within(screen.getByRole('group',{name:'Views'})).getByRole('option',{name:'Aria QA'}))
    await waitFor(()=>expect(palette()).toBeNull())
    expect(screen.getByRole('heading',{name:'Aria QA'})).toBeTruthy()
  })

  it('finds Korean views by choseong', async () => {
    await openApp()
    act(() => initializeI18n().setPreference('ko'))
    press({ key: 'k' })
    const dialog = await screen.findByRole('dialog', { name: '명령 팔레트' })
    fireEvent.change(within(dialog).getByRole('combobox'), { target: { value: 'ㅅㅈ' } })
    expect(options()[0].textContent).toContain('설정')
  })

  it('runs a command of a plugin, says whose it is, and shows what comes of it', async () => {
    const plugin = { id: 'reading-list', name: 'Reading list', contributes: { commands: [{ id: 'next', title: 'Make a task from the next entry' }], panels: [{ id: 'list', title: 'Books' }] } }
    vi.mocked(api.bootstrap).mockImplementation(async () => ({ ...fixture(), appPlugins: [plugin] }) as unknown as Bootstrap)
    const run = vi.spyOn(api, 'runPluginCommand').mockResolvedValueOnce({ outcome: { message: 'Made <b>one</b>' } }), open = vi.spyOn(api, 'openPluginPanel').mockResolvedValue({ view: { blocks: [] } })
    await openApp()
    await openPalette()
    const choose = async () => {
      fireEvent.change(input(), { target: { value: 'next entry' } })
      const [option] = options().filter(item => item.textContent?.includes('Make a task from the next entry'))
      expect(option!.textContent).toContain('Plugin: Reading list')
      await act(async () => { fireEvent.click(option!) })
    }
    await choose()
    expect(run).toHaveBeenCalledExactlyOnceWith('reading-list', 'next')
    const shown = await screen.findByRole('dialog', { name: 'Make a task from the next entry' })
    // As text, whatever it looks like.
    within(shown).getByText('Made <b>one</b>'); within(shown).getByText('From the plugin Reading list. Write no passwords here.')
    expect(palette()).toBeNull()
    await act(async () => { fireEvent.click(within(shown).getByRole('button', { name: 'Close' })) })
    run.mockResolvedValueOnce({ outcome: { panel: 'list' } })
    await openPalette(); await choose()
    await screen.findByRole('dialog', { name: 'Books' }); expect(open).toHaveBeenCalledExactlyOnceWith('reading-list', 'list', undefined)
    // Its ids belong to this workspace, so they are not kept in the browser.
    expect(JSON.stringify({ ...localStorage })).not.toContain('reading-list')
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
    expect(await screen.findByRole('dialog', { name: 'New Record' })).toBeTruthy()
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Home')
  })

  it('opens Quick Ask and begins to listen in the chat, each only where this computer can do it', async () => {
    const named = (name: string) => screen.queryAllByRole('option').find(option => option.textContent?.startsWith(name))
    const show = (more: Partial<PaletteActions>) => render(<CommandPalette data={fixture()} running={new Set()} mode="commands" dark={false} actions={more as PaletteActions} close={() => {}}/>)
    show({}); expect([named('Quick Ask'), named('Speak in the chat')]).toEqual([undefined, undefined]); cleanup()
    const open = vi.fn(), speak = vi.fn()
    show({ quickAsk: { open, keys: '⌥ Space' }, speak })
    expect([named('Quick Ask')!.textContent, named('Speak in the chat')!.textContent]).toEqual(['Quick Ask⌥ Space', 'Speak in the chat⌘D'])
    fireEvent.change(screen.getByRole('combobox'), { target: { value: '빠른 질문' } })
    await act(async () => { fireEvent.click(named('Quick Ask')!) })
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'voice' } })
    await act(async () => { fireEvent.click(named('Speak in the chat')!) })
    expect([open.mock.calls.length, speak.mock.calls.length]).toEqual([1, 1])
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
    const button = within(confirm).getByRole('button', { name: 'Switch' }) as HTMLButtonElement
    expect(button.disabled).toBe(true)
    fireEvent.click(within(confirm).getByRole('checkbox'))
    fireEvent.click(button)
    await waitFor(() => expect(swap).toHaveBeenCalledWith('llm-wiki', { instance: 'w', replace: 'f' }))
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
    expect(swap).not.toHaveBeenCalled()
    fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('checkbox'))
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
    expect(swap).not.toHaveBeenCalled()
    fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('checkbox'))
    fireEvent.keyDown(input(), { key: 'Enter' })
    await waitFor(() => expect(swap).toHaveBeenCalledWith('llm-wiki', { instance: 'two', replace: 'two' }))
  })

  it('does not carry a pending memory-switch confirmation into a replacement workspace', async () => {
    let state = fixture()
    vi.mocked(api.bootstrap).mockImplementation(async () => state)
    const swap = vi.spyOn(api, 'switchMemory').mockResolvedValue({} as never)
    await openApp(); await openPalette()
    fireEvent.change(input(), { target: { value: 'switch memory' } })
    fireEvent.keyDown(input(), { key: 'Enter' })
    expect(screen.getByRole('alertdialog')).toBeTruthy()
    state = { ...state, workspaceKey: 'replacement' }
    await act(async () => { window.dispatchEvent(new Event('focus')) })
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())
    if (palette()) fireEvent.keyDown(input(), { key: 'Enter' })
    expect(swap).not.toHaveBeenCalled()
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
    expect(await screen.findByRole('heading', { name: 'Memory notes', level: 2 })).toBeTruthy()
    for (const name of [/^Security/, /^Memory/]) fireEvent.click(within(screen.getByRole('navigation')).getByRole('button', { name }))
    expect(await screen.findByRole('heading', { name: 'Nothing is remembered yet' })).toBeTruthy()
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

// jsdom has no showModal, so this does what the HTML standard says: a dialog that closes while it is in the page gives the focus back.
describe('modal dialogs and the focus (#154)', () => {
  let closed: [name: string | null, inPage: boolean][]
  beforeEach(() => {
    closed = []
    const opener = new WeakMap<HTMLElement, HTMLElement>()
    HTMLDialogElement.prototype.showModal = function () {
      opener.set(this, document.activeElement as HTMLElement); this.open = true
      this.querySelector<HTMLElement>('button, input, textarea')?.focus()
    }
    HTMLDialogElement.prototype.close = function () {
      if (!this.open) return
      this.open = false; closed.push([this.getAttribute('aria-label'), this.isConnected])
      if (this.isConnected && !document.querySelector('dialog[open]')) opener.get(this)?.focus()
    }
  })
  const opened = (name: string) => screen.findByRole('dialog', { name })

  it('closes each one in the page and gives the focus back to its button, also the second time', async () => {
    await openApp()
    for (const [button, name] of [[/^Settings/, 'Settings'], ['Quick note', 'Quick note'], [/^Help: /, 'Solum Help'], [/Open command palette/, 'Command palette'], ['Timeline', 'Timeline'], [/^Settings/, 'Settings']] as const) {
      const from = screen.getByRole('button', { name: button })
      from.focus(); fireEvent.click(from)
      const dialog = await opened(name)
      await waitFor(() => expect([name, dialog.contains(document.activeElement)]).toEqual([name, true]))
      act(() => { dialog.dispatchEvent(new Event('cancel', { cancelable: true })) })
      await waitFor(() => expect(screen.queryByRole('dialog', { name })).toBeNull())
      expect(closed.at(-1)).toEqual([name, true])
      // The app asks for it once more in the next frame.
      await act(async () => { await new Promise(resolve => requestAnimationFrame(resolve)) })
      expect(document.activeElement).toBe(from)
    }
  })

  it('closes the palette in the page before it opens a record', async () => {
    await openApp()
    const composer = screen.getByRole('textbox', { name: 'Message Solum' })
    composer.focus()
    await openPalette()
    fireEvent.change(input(), { target: { value: 'plan' } })
    fireEvent.click(await within(palette()!).findByRole('option', { name: /Weekly planning/ }))
    const dialog = await opened('Edit record')
    await waitFor(() => expect(palette()).toBeNull())
    expect(closed).toEqual([['Command palette', true]])
    expect(dialog.contains(document.activeElement)).toBe(true)
    act(() => { dialog.dispatchEvent(new Event('cancel', { cancelable: true })) })
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Edit record' })).toBeNull())
    expect(closed.at(-1)).toEqual(['Edit record', true])
  })

  it('still moves the focus to the heading of a view that was chosen in the palette', async () => {
    await openApp()
    screen.getByRole('textbox', { name: 'Message Solum' }).focus()
    await openPalette()
    fireEvent.click(await within(await screen.findByRole('group', { name: 'Views' })).findByRole('option', { name: /^Security/ }))
    await waitFor(() => expect(palette()).toBeNull())
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('heading', { name: 'Security', level: 1 })))
  })
})
