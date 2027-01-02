// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_SOLUM_SETTINGS } from '../../../packages/core/src/settings/settings'
import { api, type Bootstrap, type Brief, type OneDbRecord } from './api'
import App from './App'
import { todayOf } from './components/FirstScreen'
import { MorningBrief } from './components/MorningBrief'
import { mockHome } from './homeTestFixture'
import { initializeI18n } from './i18n'
import { chooseIn, chosenIn } from './menuTestFixture'
import { createDefaultDashboardLayout } from '../../../packages/core/src/settings/dashboardLayout'
import { bills, mockWidgets } from './widgetTestFixture'
import { ContextMenuLayer, installContextMenu } from './contextMenu'

const at = (hours: number, minutes = 0, day = 0) => new Date(2026, 11, 30 + day, hours, minutes)
const record = (id: string, extra: Partial<OneDbRecord> = {}) => ({
  id, type: 'event', title: id, body: '', status: 'todo', priority: 'medium', tags: [], properties: {}, provenance: 'user', attachments: [],
  createdAt: '2026-12-01T00:00:00Z', updatedAt: '2026-12-01T00:00:00Z', ...extra,
} as unknown as OneDbRecord)
const job = (id: string, enabled = true, type = 'own', lastStatus?: string) => ({ id, name: id, type, schedule: '0 3 * * *', owner: 'solum_daemon', enabled, description: '', ...(lastStatus ? { lastStatus } : {}) }) as unknown as Bootstrap['jobs'][number]

describe('what today has', () => {
  const today = (records: OneDbRecord[], jobs: Bootstrap['jobs'] = [], nextRuns = {}) => todayOf({ records, jobs, nextRuns }, at(12).getTime(), ({ name }) => name).map(({ title }) => title)
  it('shows only agenda records, even when other records have dates and titles', () => {
    const startAt = at(9).toISOString(), dueAt = at(10).toISOString()
    const others = (['capture', 'artifact', 'note', 'project', 'dashboard'] as const).map(type => record(type, {type, startAt, dueAt}))
    expect(today([...others, record('meeting', {startAt}), record('deadline', {type: 'task', dueAt})])).toEqual(['meeting', 'deadline'])
    expect(today(others)).toEqual([])
  })
  it('is by time, with what has none first', () => {
    expect(today([record('late', { startAt: at(18).toISOString() }), record('early', { startAt: at(9).toISOString() }), record('due', { type: 'task', dueAt: '2026-12-30' })])).toEqual(['due', 'early', 'late'])
  })
  it('leaves out another day, what is done and what is put away', () => {
    expect(today([record('tomorrow', { startAt: at(9, 0, 1).toISOString() }), record('done', { type: 'task', status: 'done', dueAt: '2026-12-30' }), record('away', { status: 'archived', startAt: at(9).toISOString() })])).toEqual([])
  })
  it('has one over several days until it ends', () => {
    expect(today([record('trip', { startAt: '2026-12-28', endAt: '2026-12-30' }), record('over', { startAt: '2026-12-27', endAt: '2026-12-29' }), record('night', { startAt: at(22, 0, -1).toISOString(), endAt: at(6).toISOString() })])).toEqual(['trip'])
  })
  it('has the person\'s jobs that will still run, and a job of Solum\'s only when it needs something', () => {
    expect(today([], [job('mine'), job('paused', false), job('solum', true, 'retrieval_eval'), job('failed', true, 'nightly_maintenance', 'error'), job('next week')],
      { mine: at(23).toISOString(), paused: at(20).toISOString(), solum: at(15).toISOString(), failed: at(16).toISOString(), 'next week': at(3, 0, 6).toISOString() })).toEqual(['failed', 'mine'])
  })
})

describe('the brief of the morning', () => {
  const day = new Date().toLocaleDateString('sv')
  const review = { item: 'record:e1', part: 'today' as const, record: { id: 'e1', type: 'event' as const, title: 'Review', startAt: `${day}T10:00:00`, place: 'Room 2' } }
  const rent = { item: 'record:t1', part: 'due' as const, when: 'overdue' as const, record: { id: 't1', type: 'task' as const, title: 'Pay the rent', dueAt: '2026-12-01' } }
  const failed = { item: 'notice:run:r1', part: 'news' as const, notice: { id: 'run:r1', at: '2026-12-30T00:00:00Z', seen: false, kind: 'job_done' as const, run: 'r1', job: { id: 'own-1', type: 'own' as const, name: 'Plan' } } }
  const brief = (extra: Partial<Brief> = {}): Brief => ({ day, at: `${day}T08:00:00`, items: [review, rent, failed], more: { due: 3 }, told: 6, ...extra })
  const data = { activeMemorySystem: 'memory-forest', models: [{ id: 'claude', name: 'Claude Code', kind: 'cli', available: true, note: '' }] } as unknown as Bootstrap
  const open = vi.fn(), go = vi.fn()
  const show = async (first: Brief | null) => { const get = vi.spyOn(api, 'brief').mockResolvedValue(first); const { rerender } = render(<MorningBrief data={data} open={open} go={go}/>); await act(async () => {}); return { get, again: async () => { rerender(<MorningBrief data={{ ...data }} open={open} go={go}/>); await act(async () => {}) } } }
  beforeEach(() => { open.mockClear(); go.mockClear(); act(() => initializeI18n().setPreference('en')) })
  afterEach(() => { cleanup(); vi.restoreAllMocks() })

  it('lists what the day has, and every line leads to its source', async () => {
    await show(brief())
    const lines = screen.getAllByRole('listitem').map(item => item.textContent)
    expect(lines).toEqual([expect.stringMatching(/^10:00\sAMReview · Room 2$/), expect.stringMatching(/^Overdue · Dec 1Pay the rent$/), expect.stringMatching(/^Plan has an answer$/)])
    expect(within(screen.getByRole('region', { name: 'Due and overdue' })).getByText('3 more')).toBeTruthy()
  })

  it('opens what a line is about', async () => {
    await show(brief())
    fireEvent.click(screen.getByText('Pay the rent')); fireEvent.click(screen.getByText('Plan has an answer'))
    expect([open.mock.calls, go.mock.calls]).toEqual([[['t1']], [['Scheduler', 'r1', 'own-1']]])
  })

  it('marks a task as done and drops what is not needed, and goes when nothing is left', async () => {
    const { get } = await show(brief({ items: [review, rent] }))
    const done = vi.spyOn(api, 'update').mockResolvedValue({} as never), drop = vi.spyOn(api, 'dropFromBrief').mockResolvedValue({ dropped: true })
    // An event is not a thing to do.
    expect(screen.queryByRole('button', { name: 'Mark as done: Review' })).toBeNull()
    get.mockResolvedValue(brief({ items: [review] })); fireEvent.click(screen.getByRole('button', { name: 'Mark as done: Pay the rent' })); await act(async () => {})
    expect([done.mock.calls, screen.queryByText('Pay the rent')]).toEqual([[['t1', { status: 'done' }]], null])
    drop.mockRejectedValueOnce(new Error('Out of reach')); fireEvent.click(screen.getByRole('button', { name: 'Not needed: Review' })); await act(async () => {})
    expect(screen.getByRole('alert').textContent).toBe('Out of reach'); expect(screen.getByText('Review')).toBeTruthy()
    get.mockResolvedValue(brief({ items: [] })); fireEvent.click(screen.getByRole('button', { name: 'Not needed: Review' })); await act(async () => {})
    expect(drop).toHaveBeenLastCalledWith('record:e1'); expect(screen.queryByRole('region', { name: 'This morning' })).toBeNull()
  })

  it('is one line for an empty day, nothing without a brief, and names the model that wrote', async () => {
    const { get, again } = await show(brief({ items: [], more: {}, told: 0 }))
    expect(screen.getByRole('region', { name: 'This morning' }).textContent).toBe('This morningNothing is due and nothing waits for you today.')
    get.mockResolvedValue(null); await again()
    expect(screen.queryByRole('region')).toBeNull()
    get.mockResolvedValue(brief({ overview: 'The review matters most.', model: 'claude' })); await again()
    expect(screen.getByText(/The review matters most\./).textContent).toMatch(/Written by Claude.*from your data\.$/)
    // While solumd is away, the last one stays.
    get.mockRejectedValue(new Error('Away')); await again()
    expect(screen.getByText(/The review matters most\./)).toBeTruthy()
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
      models: [{ id: 'quota', name: 'Quota', kind: 'builtin', available: true, note: '', takes: 'claude' }, { id: 'claude', name: 'Claude Code', kind: 'cli', available: true, note: '' }],
      records: [record('Write the letter', { type: 'task', status: 'in_progress' }), record('Buy bread', { type: 'task' }), record('Thoughts', { type: 'note' })],
      savedViews: [], captures: { total: 0, listed: 0 }, dashboards: [], evaluatedDashboards: [], activeMemorySystem: 'memory-forest', memoryStatuses: [], memoryProposals: [],
      jobs: [], runs: [], overlaps: [], channels: [], agentServices: [], grokBotBridge: { command: '' }, grokBotMcpConfig: { mcpServers: { solum: { type: 'http', url: '' } } },
      exclusionRules: { excludeApps: [], excludeNotifications: { apps: [], keywords: [] } }, audit: [],
    } as unknown as Bootstrap
    home = mockHome('key')
    vi.spyOn(api, 'bootstrap').mockImplementation(async () => structuredClone(data))
    vi.spyOn(api, 'dashboardLayout').mockRejectedValue(new Error('not there'))
    vi.spyOn(api, 'notices').mockResolvedValue({ notices: [], unchecked: [] })
    vi.spyOn(api, 'brief').mockResolvedValue(null)
    act(() => initializeI18n().setPreference('en'))
  })
  afterEach(() => { cleanup(); vi.useRealTimers(); vi.restoreAllMocks() })
  // The parts of the first screen are drawn once solumd has answered, or here once the read of the layout has failed and every part is there.
  const open = async () => { render(<App/>); await screen.findByRole('heading', { name: 'Dashboard', level: 1 }); await screen.findByRole('region', { name: 'Connections' }) }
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

  it('uses the same assistant name on the launcher and the open conversation', async () => {
    data.settings.general.assistantName = 'Orbit'
    await open()
    expect(launcher()).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Ask Orbit' }))
    expect(screen.getByRole('complementary', { name: 'Orbit' }).querySelector('strong')?.textContent).toBe('Orbit')
  })

  it('counts a task that is still in the inbox as an open one', async () => {
    data.records = [record('New here', { type: 'task', status: 'inbox' }), record('Over', { type: 'task', status: 'done' })]
    await open()
    expect(within(card('Tasks').getByRole('region', { name: 'Inbox' })).getByRole('button', { name: 'New here' })).toBeTruthy()
    expect([card('Tasks').queryByText('No open tasks.'), card('Tasks').queryByText('Over')]).toEqual([null, null])
  })

  it('counts all that a list of tasks stands for, and says how many more there are', async () => {
    data.records = [...['One', 'Two', 'Three', 'Four', 'Five'].map(title => record(title, { type: 'task' })), record('From the examples', { type: 'task', properties: { demo: true } })]
    await open()
    const todo = card('Tasks').getByRole('region', { name: 'To Do' })
    expect([within(todo).getByRole('heading').textContent, within(todo).getAllByRole('listitem').length]).toEqual(['To Do 6', 4])
    fireEvent.click(card('Tasks').getByRole('button', { name: '2 more' }))
    // All of them over the dashboard, each with its record over that, and the page that has them only by the button that says so.
    const all = within(await screen.findByRole('dialog', { name: 'Tasks' })); expect(all.getAllByRole('listitem')).toHaveLength(6)
    fireEvent.click(all.getByRole('button', { name: 'Five' })); fireEvent.click(within(await screen.findByRole('dialog', { name: 'Edit record' })).getByRole('button', { name: 'Close' }))
    await waitFor(() => expect(screen.getAllByRole('dialog')).toHaveLength(1)); expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Dashboard')
    fireEvent.click(all.getByRole('button', { name: 'Open in One DB' }))
    await screen.findByRole('heading', { name: 'One DB', level: 1 }); expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('opens what is pressed over the dashboard, and leaves that as it was', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true, now: at(12) })
    data.jobs = [job('Water the plants')]; data.nextRuns = { 'Water the plants': at(18).toISOString() }
    vi.spyOn(api, 'ownJobs').mockResolvedValue([]); vi.spyOn(api, 'jobRuns').mockResolvedValue({ runs: [] } as never)
    await open()
    const dashboard = document.querySelector<HTMLElement>('.first-screen')!; dashboard.scrollTop = 90
    const stays = () => expect([screen.getByRole('heading', { level: 1 }).textContent, document.querySelector('.first-screen') === dashboard, dashboard.scrollTop]).toEqual(['Dashboard', true, 90])
    const closes: ((dialog: HTMLElement) => void)[] = [dialog => fireEvent.click(within(dialog).getByRole('button', { name: 'Close' })), dialog => fireEvent(dialog, new Event('cancel', { cancelable: true })), dialog => fireEvent.mouseDown(dialog)]
    for (const [i, [part, line, name]] of ([['Tasks', 'Write the letter', 'Edit record'], ['Latest notes', 'Thoughts', 'Edit record'], ['Today', /Water the plants/, 'Job'], ['Usage', /Open usage dashboard/, 'Usage']] as const).entries()) {
      fireEvent.click(card(part).getByRole('button', { name: line }))
      const dialog = await screen.findByRole('dialog', { name }); stays()
      // A press inside of it is none beside it.
      fireEvent.mouseDown(within(dialog).getByRole('heading', { level: 2, name: name === 'Edit record' ? /Task|Note/ : name })); expect(dialog.isConnected).toBe(true)
      closes[i % closes.length]!(dialog)
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull()); stays()
    }
  })

  it('goes to another page only by the button that says so', async () => {
    await open()
    fireEvent.click(card('Usage').getByRole('button', { name: /Open usage dashboard/ }))
    fireEvent.click(within(await screen.findByRole('dialog', { name: 'Usage' })).getByRole('button', { name: 'Open Usage' }))
    await screen.findByRole('heading', { name: 'Usage', level: 1 }); expect(screen.queryByRole('dialog')).toBeNull()
    fireEvent.click(within(screen.getByRole('navigation', { name: 'Workspace navigation' })).getByRole('button', { name: 'Dashboard' }))
    fireEvent.click((await screen.findByRole('region', { name: 'Tasks' })).querySelector('.first-list button')!)
    fireEvent.click(within(await screen.findByRole('dialog', { name: 'Edit record' })).getByRole('button', { name: 'Open in One DB' }))
    await screen.findByRole('heading', { name: 'One DB', level: 1 })
    // There the same window stands over the list that it belongs to.
    const dialog = within(await screen.findByRole('dialog', { name: 'Edit record' }))
    expect([dialog.queryByRole('button', { name: 'Open in One DB' }), dialog.getByRole('button', { name: 'Next record' })]).toEqual([null, expect.anything()])
  })

  it('has the whole of a long title where the pointer rests', async () => {
    const title = 'Look for a cheaper phone plan that still has enough data for the train ride to work'
    data.records = [record(title, { type: 'task' }), record(title + ' (note)', { type: 'note' })]
    await open()
    expect([card('Tasks').getByText(title).title, card('Latest notes').getByText(title + ' (note)').title]).toEqual([title, title + ' (note)'])
  })

  it('never leaves the card of the notices empty', async () => {
    let fail: (reason: Error) => void = () => {}
    vi.spyOn(api, 'notices').mockReturnValue(new Promise((_, reject) => { fail = reject }))
    await open()
    expect(card('Notices').getByRole('status').textContent).toBe('Loading…')
    await act(async () => fail(new Error('Out of reach')))
    expect(card('Notices').getByRole('status').textContent).toBe('The notices could not be read. Solum tries it again.')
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

  it('floats the same Home conversation over the mounted dashboard, retaining scroll, model, draft and focus', async () => {
    await open()
    const dashboard = document.querySelector<HTMLElement>('.first-screen')!
    const initialCards = [...dashboard.querySelectorAll('[data-card-id]')]
    dashboard.scrollTop = 167
    expect(dashboard.contains(launcher())).toBe(false)
    expect(screen.queryByRole('textbox', { name: 'Message Solum' })).toBeNull()
    fireEvent.click(launcher()!)
    await waitFor(() => expect(document.activeElement).toBe(field()))
    expect(screen.getByRole('heading', { name: 'Dashboard', level: 1 })).toBeTruthy()
    expect(launcher()!.getAttribute('aria-expanded')).toBe('true')
    expect(document.querySelector('.first-screen')).toBe(dashboard)
    expect([...dashboard.querySelectorAll('[data-card-id]')]).toEqual(initialCards)
    expect(dashboard.scrollTop).toBe(167)
    chooseIn('Provider', 'Quota')
    await waitFor(() => expect(chosenIn('Provider')).toBe('Quota · Claude Code'))
    fireEvent.change(field(), { target: { value: 'Half a thought' } })
    const element = field()
    fireEvent.keyDown(field(), { key: 'Escape', isComposing: true })
    expect(launcher()!.getAttribute('aria-expanded')).toBe('true')
    fireEvent.keyDown(field(), { key: 'Escape' })
    await waitFor(() => expect(document.activeElement).toBe(launcher()))
    expect(launcher()!.getAttribute('aria-expanded')).toBe('false')
    fireEvent.click(launcher()!)
    expect(dashboard.scrollTop).toBe(167)
    expect(field()).toBe(element)
    fireEvent.click(screen.getByRole('button', { name: 'Open the whole chat' }))
    await screen.findByRole('heading', { name: 'Home', level: 1 })
    expect(field()).toBe(element)
    expect(field().value).toBe('Half a thought')
    expect(chosenIn('Provider')).toBe('Quota · Claude Code')
  })

  it('reserves the workspace inspector for Home, also while a task of the dashboard is open', async () => {
    data.settings.appearance.inspectorDefaultOpen = true
    await open()
    const inspector = document.getElementById('workspace-inspector')!
    const toggle = () => screen.queryByRole('button', { name: 'Toggle inspector' })
    expect(inspector.hidden).toBe(true); expect(toggle()).toBeNull()
    fireEvent.click(card('Tasks').getByRole('button', { name: 'Write the letter' }))
    const editor = await screen.findByRole('dialog')
    expect(within(editor).getByDisplayValue('Write the letter')).toBeTruthy()
    expect(inspector.hidden).toBe(true); expect(toggle()).toBeNull()
  })

  it('keeps the answer floating until the user explicitly expands the same conversation', async () => {
    await open()
    fireEvent.click(launcher()!)
    fireEvent.change(field(), { target: { value: 'Hello' } })
    await waitFor(() => expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Send message' }).disabled).toBe(false))
    fireEvent.keyDown(field(), { key: 'Enter' })
    const answer = await screen.findByText('Answer')
    expect(document.getElementById('chat-beside')!.contains(answer)).toBe(true)
    expect(screen.getByRole('heading', { name: 'Dashboard', level: 1 })).toBeTruthy()
    expect(launcher()!.getAttribute('aria-expanded')).toBe('true')
    fireEvent.click(screen.getByRole('button', { name: 'Open the whole chat' }))
    await screen.findByRole('heading', { name: 'Home', level: 1 })
    expect(screen.getByText('Answer')).toBe(answer)
    expect(home.ask).toHaveBeenCalledOnce()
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

  it('shows what a notice is about over the dashboard: a run, a place, and every record of several', async () => {
    const at = '2026-12-30T00:00:00Z', job = { id: 'nightly', type: 'memory_reindex', name: 'Nightly index' }, due = (at: number) => ({ id: data.records[at]!.id, type: 'task', due: '2026-12-30', title: data.records[at]!.title })
    vi.spyOn(api, 'notices').mockResolvedValue({ unchecked: [], notices: [{ id: 'n1', kind: 'job_failed', at, seen: false, summary: '', run: 'run-9', job }, { id: 'n2', kind: 'forest_ask', at, seen: true, agentId: 'a', agent: 'Camera' }, { id: 'n3', kind: 'due', when: 'now', at, seen: true, records: [due(0), due(1)] }] } as never)
    const run = vi.spyOn(api, 'jobRun').mockResolvedValue({ detail: { id: 'run-9', startedAt: at, run: { id: 'run-9', jobId: job.id, jobName: job.name, jobType: job.type, owner: 'solum_daemon', startedAt: at, finishedAt: at, status: 'error', summary: 'It stopped.', metrics: {} }, steps: [] } } as never)
    await open()
    const shows = async (line: number, name: string) => { fireEvent.click((await card('Notices').findAllByRole('listitem'))[line]!.querySelector('button')!); const dialog = await screen.findByRole('dialog', { name }); expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Dashboard'); return within(dialog) }
    const closes = async (dialog: Awaited<ReturnType<typeof shows>>) => { fireEvent.click(dialog.getByRole('button', { name: 'Close' })); await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull()) }
    const ran = await shows(0, 'What this run did'); expect(await ran.findByText('It stopped.')).toBeTruthy(); expect(run).toHaveBeenCalledWith('nightly', 'run-9'); await closes(ran)
    await closes(await shows(1, 'Security'))
    const several = await shows(2, '2 tasks and events are due'); expect(several.getAllByRole('listitem').map(item => item.textContent)).toEqual(['Write the letter', 'Buy bread'])
  })

  it('opens the one task that a notice says is due', async () => {
    vi.spyOn(api, 'notices').mockResolvedValue({ unchecked: [], notices: [{ id: 'due:now:1', kind: 'due', when: 'now', at: '2026-12-30T00:00:00Z', seen: true, records: [{ id: data.records[1]!.id, type: 'task', due: '2026-12-30', title: 'Buy bread' }] }] })
    await open()
    fireEvent.click(await card('Notices').findByRole('button', { name: 'A task is due' }))
    expect(await screen.findByRole('dialog', { name: 'Edit record' })).toBeTruthy()
    expect(screen.getByLabelText<HTMLInputElement>('Title').value).toBe('Buy bread')
  })

  it('takes a change of a widget into the chat, sends it with the message, and only with that one', async () => {
    const made = { id: 'w-1', widget: bills(), createdAt: '2026-12-01T00:00:00.000Z', updatedAt: '2026-12-01T00:00:00.000Z' }
    mockWidgets([made]); vi.mocked(api.dashboardLayout).mockResolvedValue({ layout: createDefaultDashboardLayout() })
    await open()
    fireEvent.click(await screen.findByRole('button', { name: 'Card options for Bills' })); fireEvent.click(await screen.findByRole('menuitem', { name: 'Edit Bills' })); fireEvent.click(screen.getByRole('button', { name: 'Change it in the chat' }))
    await waitFor(() => expect(document.activeElement).toBe(field()))
    expect(screen.getByText('Changes “Bills”')).toBeTruthy()
    fireEvent.change(field(), { target: { value: 'smaller' } }); fireEvent.keyDown(field(), { key: 'Enter' })
    await waitFor(() => expect(home.ask).toHaveBeenCalledOnce())
    expect(home.ask.mock.calls[0]![0]).toMatchObject({ message: 'smaller', widget: 'w-1' }); expect(screen.queryByText('Changes “Bills”')).toBeNull()
    await screen.findByText('Answer')
    fireEvent.change(field(), { target: { value: 'Thanks' } }); fireEvent.keyDown(field(), { key: 'Enter' })
    await waitFor(() => expect(home.ask).toHaveBeenCalledTimes(2)); expect(home.ask.mock.calls[1]![0]).not.toHaveProperty('widget')
  })

  it('puts the question of a widget behind what is in the field, and sends nothing', async () => {
    mockWidgets([{ id: 'w-1', widget: { version: 1, title: 'Ask', size: 'small', parts: [{ kind: 'buttons', buttons: [{ do: 'ask_home', question: 'What is next?' }] }] }, createdAt: '2026-12-01T00:00:00.000Z', updatedAt: '2026-12-01T00:00:00.000Z' }])
    await open()
    fireEvent.click(launcher()!); fireEvent.change(field(), { target: { value: 'Half a thought' } }); fireEvent.keyDown(field(), { key: 'Escape' })
    fireEvent.click(await screen.findByRole('button', { name: 'What is next?' }))
    await waitFor(() => expect(field().value).toBe('Half a thought\n\nWhat is next?')); expect(home.ask).not.toHaveBeenCalled()
  })

  it('gives a card on a right click Hide, Smaller and Larger, and saves what was chosen', async () => {
    const stop = installContextMenu({ development: false, onRefresh: vi.fn() })
    try {
      vi.spyOn(api, 'dashboardLayout').mockResolvedValue({ layout: createDefaultDashboardLayout() })
      const save = vi.spyOn(api, 'saveDashboardLayout').mockImplementation(async layout => ({ layout }))
      render(<><App/><ContextMenuLayer/></>)
      await screen.findByRole('region', { name: 'Today' })
      fireEvent.contextMenu(screen.getByRole('region', { name: 'Today' }))
      expect(screen.getAllByRole('menuitem').map(item => item.textContent)).toEqual(['Hide', 'Smaller', 'Larger'])
      const cardIn = (call: number) => (save.mock.calls[call]![0] as ReturnType<typeof createDefaultDashboardLayout>).cards.find(item => item.id === 'today-calendar')!
      fireEvent.click(screen.getByRole('menuitem', { name: 'Smaller' }))
      await waitFor(() => expect(save).toHaveBeenCalledTimes(1))
      expect(cardIn(0).span).toBe(1)
      // One step larger brings it back to the span of its kind, which is no longer written out.
      fireEvent.contextMenu(screen.getByRole('region', { name: 'Today' }))
      fireEvent.click(screen.getByRole('menuitem', { name: 'Larger' }))
      await waitFor(() => expect(save).toHaveBeenCalledTimes(2))
      expect(cardIn(1).span).toBeUndefined()
      // Hide takes it off the screen, and the layout keeps it as hidden.
      fireEvent.contextMenu(screen.getByRole('region', { name: 'Today' }))
      fireEvent.click(screen.getByRole('menuitem', { name: 'Hide' }))
      await waitFor(() => expect(screen.queryByRole('region', { name: 'Today' })).toBeNull())
      expect(cardIn(2).hidden).toBe(true)
    } finally { stop() }
  })
})
