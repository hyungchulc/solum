// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_SOLUM_SETTINGS } from '../../../packages/core/src/settings/settings'
import { api, type Bootstrap, type OneDbRecord } from './api'
import App from './App'
import { todayOf } from './components/FirstScreen'
import { mockHome } from './homeTestFixture'
import { initializeI18n } from './i18n'

const at = (hours: number, minutes = 0, day = 0) => new Date(2026, 11, 30 + day, hours, minutes)
const record = (id: string, extra: Partial<OneDbRecord> = {}) => ({
  id, type: 'event', title: id, body: '', status: 'todo', priority: 'medium', tags: [], properties: {}, provenance: 'user', attachments: [],
  createdAt: '2026-12-01T00:00:00Z', updatedAt: '2026-12-01T00:00:00Z', ...extra,
} as unknown as OneDbRecord)
const job = (id: string, enabled = true) => ({ id, name: id, type: 'memory_reindex', schedule: '0 3 * * *', owner: 'solum_daemon', enabled, description: '' }) as unknown as Bootstrap['jobs'][number]

describe('what today has', () => {
  const today = (records: OneDbRecord[], jobs: Bootstrap['jobs'] = [], nextRuns = {}) => todayOf({ records, jobs, nextRuns }, at(12).getTime(), ({ name }) => name).map(({ title }) => title)
  it('is by time, with what has none first', () => {
    expect(today([record('late', { startAt: at(18).toISOString() }), record('early', { startAt: at(9).toISOString() }), record('due', { type: 'task', dueAt: '2026-12-30' })])).toEqual(['due', 'early', 'late'])
  })
  it('leaves out another day, what is done and what is put away', () => {
    expect(today([record('tomorrow', { startAt: at(9, 0, 1).toISOString() }), record('done', { type: 'task', status: 'done', dueAt: '2026-12-30' }), record('away', { status: 'archived', startAt: at(9).toISOString() })])).toEqual([])
  })
  it('has one over several days until it ends', () => {
    expect(today([record('trip', { startAt: '2026-12-28', endAt: '2026-12-30' }), record('over', { startAt: '2026-12-27', endAt: '2026-12-29' }), record('night', { startAt: at(22, 0, -1).toISOString(), endAt: at(6).toISOString() })])).toEqual(['trip'])
  })
  it('has the jobs that will still run, and no paused one', () => {
    expect(today([], [job('backup'), job('paused', false), job('next week')], { backup: at(23).toISOString(), paused: at(20).toISOString(), 'next week': at(3, 0, 6).toISOString() })).toEqual(['backup'])
  })
})

describe('the first screen', () => {
  let data: Bootstrap, home: ReturnType<typeof mockHome>
  beforeEach(() => {
    window.matchMedia = vi.fn(() => Object.assign(new EventTarget(), { matches: false })) as unknown as typeof window.matchMedia
    HTMLDialogElement.prototype.showModal = function () { this.open = true }
    HTMLDialogElement.prototype.close = function () { this.open = false }
    Element.prototype.scrollIntoView = vi.fn()
    localStorage.clear()
    data = {
      settings: { ...structuredClone(DEFAULT_SOLUM_SETTINGS), general: { ...DEFAULT_SOLUM_SETTINGS.general, language: 'en', onboardingCompleted: true, defaultLandingView: 'Dashboard' }, models: { ...DEFAULT_SOLUM_SETTINGS.models, routingMode: 'manual', defaultProvider: 'claude' } }, workspaceDir: '/workspace/solum', workspaceKey: 'key', databaseRights: 'private', nextRuns: {}, schedulerTimeZone: 'UTC',
      budget: { limitUsd: 0, spentUsd: 0, callsWithoutCost: 0, since: '2026-12-01T00:00:00Z', resetsAt: '2027-01-01T00:00:00Z', warning: false, usedUp: false },
      models: [{ id: 'auto', name: 'Auto', kind: 'builtin', available: true, note: '' }, { id: 'claude', name: 'Claude Code', kind: 'cli', available: true, note: '' }],
      records: [record('Write the letter', { type: 'task', status: 'in_progress' }), record('Buy bread', { type: 'task' }), record('Thoughts', { type: 'note' })],
      savedViews: [], captures: { total: 0, listed: 0 }, dashboards: [], evaluatedDashboards: [], activeMemorySystem: 'memory-forest', memoryStatuses: [], memoryProposals: [],
      jobs: [], runs: [], overlaps: [], channels: [], agentServices: [], grokBotBridge: { command: '' }, grokBotMcpConfig: { mcpServers: { solum: { type: 'http', url: '' } } },
      exclusionRules: { excludeApps: [], excludeNotifications: { apps: [], keywords: [] } }, audit: [],
    } as unknown as Bootstrap
    home = mockHome('key')
    vi.spyOn(api, 'bootstrap').mockImplementation(async () => structuredClone(data))
    vi.spyOn(api, 'dashboardLayout').mockRejectedValue(new Error('not there'))
    vi.spyOn(api, 'notices').mockResolvedValue({ notices: [], unchecked: [] })
    act(() => initializeI18n().setPreference('en'))
  })
  afterEach(() => { cleanup(); vi.useRealTimers(); vi.restoreAllMocks() })
  const open = async () => { render(<App/>); await screen.findByRole('heading', { name: 'Dashboard', level: 1 }) }
  const card = (name: string) => within(screen.getByRole('region', { name }))
  const launcher = () => screen.queryByRole('button', { name: 'Ask Solum' })
  const field = () => screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Message Solum' })

  it('opens first, with what goes on, what today has, and what waits', async () => {
    await open()
    expect(card('Connections').getByText('AI that can answer: Claude Code')).toBeTruthy()
    for (const name of ['What Solum is doing', 'Today', 'Tasks', 'Notices', 'Latest notes', 'Connections']) expect(card(name)).toBeTruthy()
    expect(card('Tasks').getByRole('button', { name: 'Write the letter' })).toBeTruthy()
    expect(card('Latest notes').getByRole('button', { name: 'Thoughts' })).toBeTruthy()
    expect(within(screen.getByRole('navigation', { name: 'Workspace navigation' })).getByRole('button', { name: 'Dashboard' }).getAttribute('aria-current')).toBe('page')
  })

  it('goes on by itself: the time each second, and what is new within a minute', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true, now: at(12) })
    await open()
    const clock = () => screen.getByRole('region', { name: 'Today' }).querySelector('.first-clock time')!.textContent
    const before = clock()
    await act(() => vi.advanceTimersByTimeAsync(2000))
    expect(clock()).not.toBe(before)
    data.records.push(record('Call back', { type: 'task' }))
    await act(() => vi.advanceTimersByTimeAsync(60_000))
    expect(card('Tasks').getByRole('button', { name: 'Call back' })).toBeTruthy()
  })

  it('opens the one chat beside it, with the draft of Home, and gives the focus back', async () => {
    await open()
    expect(screen.queryByRole('textbox', { name: 'Message Solum' })).toBeNull()
    fireEvent.click(launcher()!)
    await waitFor(() => expect(document.activeElement).toBe(field()))
    expect(screen.getByRole('heading', { name: 'Dashboard', level: 1 })).toBeTruthy()
    fireEvent.change(field(), { target: { value: 'Half a thought' } })
    const element = field()
    fireEvent.keyDown(field(), { key: 'Escape', isComposing: true })
    expect(launcher()).toBeNull()
    fireEvent.keyDown(field(), { key: 'Escape' })
    await waitFor(() => expect(document.activeElement).toBe(launcher()))
    fireEvent.click(launcher()!)
    fireEvent.click(screen.getByRole('button', { name: 'Open the whole chat' }))
    await screen.findByRole('heading', { name: 'Home', level: 1 })
    expect(field()).toBe(element)
    expect(field().value).toBe('Half a thought')
  })

  it('sends with Enter and goes on in the whole chat', async () => {
    await open()
    fireEvent.click(launcher()!)
    fireEvent.change(field(), { target: { value: 'Hello' } })
    await waitFor(() => expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Send message' }).disabled).toBe(false))
    fireEvent.keyDown(field(), { key: 'Enter' })
    await screen.findByRole('heading', { name: 'Home', level: 1 })
    expect(await screen.findByText('Answer')).toBeTruthy()
    expect(home.ask).toHaveBeenCalledOnce()
    fireEvent.click(within(screen.getByRole('navigation', { name: 'Workspace navigation' })).getByRole('button', { name: 'Dashboard' }))
    expect(launcher()).toBeTruthy()
  })

  it('says over what today has that a calendar has stopped, and its notice leads to the card', async () => {
    const account = { id: 'k', kind: 'ics', name: 'Work', host: 'h', enabled: true, running: false, stopped: '2026-12-29T00:15:00Z', taskLists: [], calendars: [{ id: 'w', name: 'Team', chosen: true, syncedAt: '2026-12-29T00:00:00Z', events: 1, unread: 0, unreadNames: [], withheld: 0, tells: false, asks: [] }] }
    vi.spyOn(api, 'calendars').mockResolvedValue({ accounts: [account] } as never)
    vi.spyOn(api, 'notices').mockResolvedValue({ unchecked: [], notices: [{ id: 'stopped:1', kind: 'connection_stopped', at: account.stopped, since: account.stopped, seen: false, source: 'calendar', account: 'k', of: 'calendar', cause: 'sign_in', name: 'Work' }] } as never)
    await open()
    // Also when nothing is planned: what is missing is as wrong as what is old.
    expect(await card('Today').findByText(/^“Team” was last read .* What has changed there since is missing here\.$/)).toBeTruthy()
    fireEvent.click(await card('Notices').findByRole('button', { name: /Work no longer lets Solum in/ }))
    const shown = await screen.findByRole('article', { name: 'Work' })
    await waitFor(() => expect(document.activeElement).toBe(shown))
  })

  it('leads on to a task, and to where a notice is about', async () => {
    vi.spyOn(api, 'notices').mockResolvedValue({ unchecked: [], notices: [{ id: 'n1', kind: 'job_failed', at: '2026-12-30T00:00:00Z', seen: false, summary: '', job: { id: 'nightly', type: 'memory_reindex', name: 'Nightly index' } }] } as never)
    await open()
    fireEvent.click(await card('Notices').findByRole('button', { name: /Not seen yet/ }))
    await screen.findByRole('heading', { name: 'Scheduler', level: 1 })
  })

  it('opens the one task that a notice says is due', async () => {
    vi.spyOn(api, 'notices').mockResolvedValue({ unchecked: [], notices: [{ id: 'due:now:1', kind: 'due', when: 'now', at: '2026-12-30T00:00:00Z', seen: true, records: [{ id: data.records[1]!.id, type: 'task', due: '2026-12-30', title: 'Buy bread' }] }] })
    await open()
    fireEvent.click(await card('Notices').findByRole('button', { name: 'A task is due' }))
    expect(await screen.findByRole('dialog', { name: 'Edit record' })).toBeTruthy()
    expect(screen.getByLabelText<HTMLInputElement>('Title').value).toBe('Buy bread')
  })
})
