// @vitest-environment jsdom
import { setupTo } from './setupTestFlow'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { DEFAULT_SOLUM_SETTINGS } from '../../../packages/core/src/settings/settings'
import { api, apiOf, showWorkspace, type AgentHistorySource, type Bootstrap, type HistoryPagesPreview, type HistoryRun } from './api'
import { EarlierConversations } from './components/EarlierConversations'
import { OnboardingModal } from './components/OnboardingModal'
import { initializeI18n } from './i18n'
import { WorkspaceApi } from './workspace'

const source = (id: string, name: string, more: Partial<AgentHistorySource> = {}): AgentHistorySource =>
  ({ id, provider: id, name, kind: 'local', root: '/home/a/' + id, state: 'available', supported: true, files: 2, sessions: 2, bytes: 2048, since: '2026-10-01T00:00:00Z', until: '2026-12-01T00:00:00Z', ...more })
const preview = (more: Partial<HistoryPagesPreview> = {}): HistoryPagesPreview => ({
  receipt: 'r1', since: '2026-10-01T09:00:00Z', until: '2026-12-01T09:00:00Z', settingTerms: 0, shortened: 0, readOnly: false,
  counts: { records: 5, owner: 4, agent: 1, data: 7, sessions: 3, excluded: 2, private: 0, leftOut: 0, duplicates: 0, malformed: 0, unreadable: 0, redacted: 1, otherPeople: 3 },
  projects: [{ folder: '/home/a/app', name: 'app', records: 4, characters: 1200, sessions: 2, since: '2026-10-01T09:00:00Z', until: '2026-12-01T09:00:00Z', requests: 1 }, { folder: '/home/a/api', name: 'api', records: 1, characters: 300, sessions: 1, since: '2026-11-01T09:00:00Z', until: '2026-11-01T09:00:00Z', requests: 1 }], ...more,
})
const run = (more: Partial<HistoryRun> = {}): HistoryRun => ({
  receipt: 'r1', state: 'working', startedAt: '2026-12-30T01:00:00Z', memory: { kind: 'memory-forest', dir: '/f' }, maker: { modelId: 'claude', language: 'en' }, modelsUsed: [], records: 5, steps: 4, done: 1,
  pages: [{ name: 'app', folder: '/home/a/app', state: 'making' }], ...more,
})
const data = { workspaceKey: 'key', settings: structuredClone(DEFAULT_SOLUM_SETTINGS), models: [
  { id: 'solum-local', name: 'Solum Local', kind: 'builtin', available: true, note: '' }, { id: 'claude', name: 'Claude', kind: 'cli', available: true, note: '' },
  { id: 'ollama/small', name: 'Small', kind: 'local', available: true, note: '' }, { id: 'auto', name: 'Solum chooses', kind: 'builtin', available: true, note: '' },
] } as unknown as Bootstrap

/** A stand-in for solumd that answers by route, so that the requests of the real api.ts are what is tested. */
let answers: Record<string, (body: any) => unknown>, asked: { route: string; body: any; header: string | null }[]
const refresh = vi.fn(async () => {})
beforeEach(() => {
  act(() => initializeI18n().setPreference('en'))
  refresh.mockClear(); asked = []; showWorkspace('key')
  answers = { 'GET /api/agent-history': () => ({ runs: [] }), 'POST /api/agent-history/look': () => ({ sources: [source('claude-code:1', 'Claude Code'), source('codex:1', 'Codex', { state: 'missing' }), source('gemini', 'Gemini CLI', { state: 'unsupported' })] }), 'POST /api/agent-history/preview': () => ({ preview: preview() }) }
  vi.stubGlobal('fetch', vi.fn(async (input: string | Request, init: RequestInit = {}) => {
    const route = `${init.method ?? 'GET'} ${new URL(String(input), 'http://x').pathname}`, body = init.body ? JSON.parse(String(init.body)) : undefined
    asked.push({ route, body, header: new Headers(init.headers).get('X-Solum-Request') })
    try { return new Response(JSON.stringify(answers[route]!(body)), { headers: { 'Content-Type': 'application/json' } }) }
    catch (error) { return new Response(JSON.stringify({ error: (error as Error).message }), { status: 409, headers: { 'Content-Type': 'application/json' } }) }
  }))
})
afterEach(() => { cleanup(); showWorkspace(undefined); vi.unstubAllGlobals(); vi.restoreAllMocks() })

const button = (name: string) => screen.getByRole('button', { name }) as HTMLButtonElement
/** Presses a button once it is there and can be pressed: Finish setup settles for a moment after the last page appears (#935). */
const press = async (name: string) => {
  await waitFor(() => expect(button(name).disabled).toBe(false))
  await act(async () => fireEvent.click(button(name)))
}
const of = (route: string) => asked.filter(one => one.route === route)
const show = async () => { render(<WorkspaceApi value={apiOf('key')}><EarlierConversations data={data} refresh={refresh}/></WorkspaceApi>); await screen.findByRole('button', { name: 'Look for conversations' }) }
const preview1 = async () => { await show(); await press('Look for conversations'); fireEvent.click(screen.getByRole('checkbox', { name: /Claude Code/ })); await press('Show what would come in') }

it('looks for nothing by itself, and nothing is chosen for the user', async () => {
  await show()
  expect(asked.map(({ route }) => route)).toEqual(['GET /api/agent-history'])
  await press('Look for conversations')
  const [claude, codex, gemini] = within(screen.getByRole('group', { name: 'Which of these may Solum read?' })).getAllByRole('checkbox') as HTMLInputElement[]
  expect([claude, codex, gemini].map(box => [box!.checked, box!.disabled])).toEqual([[false, false], [false, true], [false, true]])
  expect(screen.getByText(/Solum cannot read this one yet/)).toBeTruthy()
  expect(button('Show what would come in').disabled).toBe(true)
})

it('shows what comes in and what stays out, and begins with exactly that and the model that was named', async () => {
  answers['POST /api/agent-history/start'] = () => { answers['GET /api/agent-history'] = () => ({ runs: [run()] }); return { runs: [run()] } }
  await show(); await press('Look for conversations')
  fireEvent.click(screen.getByRole('checkbox', { name: /Claude Code/ }))
  fireEvent.change(screen.getByRole('textbox', { name: 'Leave out messages with these words' }), { target: { value: 'secret , salary,' } })
  await press('Show what would come in')
  const choice = of('POST /api/agent-history/preview')[0]!.body
  expect(choice).toEqual({ sources: [{ id: 'claude-code:1' }], scope: { since: expect.stringMatching(/^\d{4}-\d\d-\d\d$/), excludeTerms: ['secret', 'salary'], excludeProjects: [] }, language: 'en' })
  const shown = screen.getByRole('group', { name: 'What would come in' })
  expect(shown.textContent).toContain('Conversations: 3 · Messages: 5')
  expect(within(shown).getAllByRole('listitem').map(item => item.textContent)).toEqual(['Outside of these days, in a folder that you left out, or with a word that you left out: 2', 'In the home folder of another person on this computer: 3', 'What tools were asked and answered: 7', 'Messages in which something that looks like a password or key is covered: 1'])
  // Without a model, until the user picks one.
  expect(shown.textContent).toContain('No model gets anything.')
  const pick = screen.getByRole('combobox', { name: 'Who writes the pages' })
  fireEvent.change(pick, { target: { value: 'ollama/small' } })
  expect(shown.textContent).toContain('A model on this computer reads the conversations, 1,500 characters. They stay here. Requests to the model: 2')
  fireEvent.change(pick, { target: { value: 'auto' } })
  expect(shown.textContent).toContain('Solum gives the conversations, 1,500 characters, to the models that it picks.')
  fireEvent.change(pick, { target: { value: 'claude' } })
  expect(shown.textContent).toContain('Claude gets the conversations, 1,500 characters.')
  await press('Propose these pages: 2')
  expect(of('POST /api/agent-history/start').map(({ body }) => body)).toEqual([{ ...choice, receipt: 'r1', modelId: 'claude', onDevice: false }])
  expect(asked.every(({ header }) => header === '1')).toBe(true)
  expect(await screen.findByText('Making the pages: step 1 of 4')).toBeTruthy()
  expect(screen.queryByRole('button', { name: 'Look for conversations' })).toBeNull()
})

it('keeps a model on this computer to this computer', async () => {
  answers['POST /api/agent-history/start'] = () => { answers['GET /api/agent-history'] = () => ({ runs: [run()] }); return { runs: [run()] } }
  await preview1()
  fireEvent.change(screen.getByRole('combobox', { name: 'Who writes the pages' }), { target: { value: 'ollama/small' } })
  await press('Propose these pages: 2')
  expect(of('POST /api/agent-history/start')[0]!.body).toMatchObject({ modelId: 'ollama/small', onDevice: true })
})

it('wants a new look after a folder was left out, and after something has changed', async () => {
  await preview1()
  fireEvent.click(screen.getByRole('checkbox', { name: /^api/ }))
  expect(screen.queryByRole('button', { name: /Propose these pages/ })).toBeNull()
  answers['POST /api/agent-history/preview'] = () => ({ preview: preview({ receipt: 'r2', projects: preview().projects.slice(0, 1) }) })
  await press('Show it with these folders')
  expect(of('POST /api/agent-history/preview')[1]!.body.scope.excludeProjects).toEqual(['/home/a/api'])
  expect((screen.getByRole('checkbox', { name: '/home/a/api' }) as HTMLInputElement).checked).toBe(false)
  answers['POST /api/agent-history/start'] = () => { throw new Error('Stale preview') }
  await press('Propose these pages: 1')
  expect(screen.getByRole('alert').textContent).toBe('Stale preview')
  expect(screen.queryByRole('group', { name: 'What would come in' })).toBeNull()
})

it('proposes nothing where Solum only reads', async () => {
  answers['POST /api/agent-history/preview'] = () => ({ preview: preview({ readOnly: true }) })
  await preview1()
  expect(screen.getByRole('alert').textContent).toMatch(/only reads the memory in use/)
  expect(screen.queryByRole('button', { name: /Propose these pages/ })).toBeNull()
})

const intoForest = (keeper: object = { self: false }, more: Partial<HistoryPagesPreview> = {}) => preview({ forest: { dir: '/f', name: 'Solum', folder: '06 istm/solum', keeper: keeper as { self: boolean } }, counts: { ...preview().counts, inForest: 2 }, ...more })
const forestRun = (more: Partial<HistoryRun> = {}) => run({ pages: [], steps: 5, done: 2, forest: { dir: '/f', name: 'Solum', folder: '06 istm/solum', key: 'k' }, ...more })

it('shows a connected forest word for word before the yes, and where it goes', async () => {
  answers['POST /api/agent-history/preview'] = () => ({ preview: intoForest({ self: false, name: 'Claude Code' }) })
  const message = (id: string, role: string, text: string) => ({ id, at: '2026-10-01T09:00:00Z', session: 'claude-code:s1', role, text, source: { place: 'claude-code:-app/s1.jsonl:1 in ~/app' } })
  answers['POST /api/agent-history/messages'] = ({ from }) => from ? { messages: [message('c', 'owner', 'Third')], total: 3 } : { messages: [message('a', 'owner', '<b>First</b>'), message('b', 'agent', 'Second')], total: 3 }
  answers['POST /api/agent-history/start'] = () => { answers['GET /api/agent-history'] = () => ({ runs: [forestRun()] }); return { runs: [forestRun()] } }
  await preview1()
  const shown = screen.getByRole('group', { name: 'What would come in' })
  expect(shown.textContent).toContain('in the folder of Solum and a file for each day: /f/06 istm/solum')
  expect(shown.textContent).toContain('Claude Code keeps this forest and makes pages from them. The model that it runs on reads them then. Every agent')
  expect(shown.textContent).toContain('A forest has no way to take a raw message out again')
  expect(shown.textContent).toContain('In this forest already, also from its own agents: 2')
  expect([screen.queryByRole('combobox', { name: 'Who writes the pages' }), screen.queryByRole('button', { name: /Propose these pages/ })]).toEqual([null, null])
  expect(of('POST /api/agent-history/messages')).toEqual([])
  await act(async () => fireEvent.click(screen.getAllByRole('button', { name: 'Read these messages' })[0]!))
  const list = screen.getByRole('list', { name: 'Messages for the forest' })
  expect(within(list).getAllByRole('listitem')[0]!.textContent).toBe('You · Oct 1, 2026 · claude-code:s1 · claude-code:-app/s1.jsonl:1 in ~/app<b>First</b>')
  await press('Show more: 1 left')
  expect(within(list).getAllByRole('listitem')).toHaveLength(3)
  expect(screen.queryByRole('button', { name: /Show more/ })).toBeNull()
  const choice = of('POST /api/agent-history/preview')[0]!.body
  expect(of('POST /api/agent-history/messages').map(({ body }) => body)).toEqual([0, 2].map(from => ({ sources: choice.sources, scope: choice.scope, receipt: 'r1', folder: '/home/a/app', from })))
  await press('Bring these messages into the forest: 5')
  expect(of('POST /api/agent-history/start').map(({ body }) => body)).toEqual([{ ...choice, receipt: 'r1' }])
  expect(await screen.findByText('Bringing in the messages: 2 of 5')).toBeTruthy()
})

it('names who gets to read them in a forest, and offers nothing without a word of the user', async () => {
  answers['POST /api/agent-history/preview'] = () => ({ preview: intoForest({ self: true, name: 'Solum' }) })
  await preview1()
  expect(screen.getByText(/Solum keeps this forest. Its next runs make pages/)).toBeTruthy()
  answers['POST /api/agent-history/preview'] = () => ({ preview: intoForest({ self: false }, { counts: { ...preview().counts, owner: 0 } }) })
  await press('Show what would come in')
  expect(screen.getByText(/Nobody keeps this forest/)).toBeTruthy()
  expect(screen.getByRole('alert').textContent).toMatch(/None of these messages is from you/)
  expect(screen.queryByRole('button', { name: /Bring these messages/ })).toBeNull()
})

it('goes on with a forest without asking for a model, and says before and after what cannot be taken back', async () => {
  answers['GET /api/agent-history'] = () => ({ runs: [forestRun({ state: 'failed', problem: { error: 'Busy' }, forest: { ...forestRun().forest!, unsure: true } })] })
  const finished = { runs: [forestRun({ state: 'done', done: 5 })] }
  answers['POST /api/agent-history/r1/go-on'] = () => { answers['GET /api/agent-history'] = () => finished; return finished }
  answers['DELETE /api/agent-history/r1'] = () => ({ runs: [], result: { removed: 0, kept: [], forest: { dir: '/f', name: 'Solum', folder: '06 istm/solum', messages: 5 } } })
  render(<WorkspaceApi value={apiOf('key')}><EarlierConversations data={data} refresh={refresh}/></WorkspaceApi>)
  expect((await screen.findByRole('alert')).textContent).toBe('Stopped. In the forest: 2 of 5 messages. Busy')
  await press('Take back what can be')
  expect(screen.getByRole('group', { name: 'Take back what can be' }).textContent).toMatch(/What is there stays.*: 2\. .*The last step was cut off, so some more can be there\./)
  await press('Cancel')
  await press('Go on')
  expect(of('POST /api/agent-history/r1/go-on')[0]!.body).toEqual({})
  expect(screen.getByText(/^In the forest: 5 messages\. Its agents find them .* Solum shows only its pages/)).toBeTruthy()
  await press('Take back what can be')
  expect(of('DELETE /api/agent-history/r1')).toEqual([])
  await act(async () => fireEvent.click(within(screen.getByRole('group', { name: 'Take back what can be' })).getByRole('button', { name: 'Take back what can be' })))
  expect(screen.getByText(/In the forest stay: 5 messages\. Only you can take them out/).textContent).toContain('/f/06 istm/solum')
})

it('goes on after a failure with the model that is named then, and takes everything back after a second question', async () => {
  answers['GET /api/agent-history'] = () => ({ runs: [run({ state: 'failed', problem: { error: 'Limit reached' } })] })
  const finished = { runs: [run({ state: 'done', done: 4, pages: [{ name: 'app', folder: '/home/a/app', path: '03-mtm/earlier-work/app.md', state: 'pending' }] })] }
  answers['POST /api/agent-history/r1/go-on'] = () => { answers['GET /api/agent-history'] = () => finished; return finished }
  answers['DELETE /api/agent-history/r1'] = () => ({ runs: [], result: { removed: 0, kept: ['03-mtm/earlier-work/app.md'] } })
  render(<WorkspaceApi value={apiOf('key')}><EarlierConversations data={data} refresh={refresh}/></WorkspaceApi>)
  expect((await screen.findByRole('alert')).textContent).toBe('Stopped after step 1 of 4. Limit reached')
  fireEvent.change(screen.getByRole('combobox', { name: 'Who writes the pages' }), { target: { value: 'solum-local' } })
  await press('Go on')
  expect(of('POST /api/agent-history/r1/go-on')[0]!.body).toEqual({ modelId: 'solum-local', onDevice: false })
  expect(screen.getByText('Waiting for your yes in Memory: 1 · Saved: 0')).toBeTruthy()
  // The review in Memory hears of the new page.
  await waitFor(() => expect(refresh).toHaveBeenCalled())
  await press('Take it all back')
  expect(of('DELETE /api/agent-history/r1')).toEqual([])
  await act(async () => fireEvent.click(within(screen.getByRole('group', { name: 'Take it all back' })).getByRole('button', { name: 'Take it all back' })))
  expect(of('DELETE /api/agent-history/r1')).toHaveLength(1)
  expect(screen.getByText(/These pages stay, because they were changed since or their earlier version is gone: 03-mtm\/earlier-work\/app\.md/)).toBeTruthy()
})

it('is offered once in Setup, and does nothing there', async () => {
  const connections = { clis: [], ollama: { installed: false, running: false, modelCount: 0, note: '' }, agents: [], inboxOpen: false, signInChecked: true }
  vi.spyOn(api, 'onboarding').mockResolvedValue({ connections }); vi.spyOn(api, 'onboardingSignIn').mockResolvedValue({ connections })
  vi.spyOn(api, 'installState').mockResolvedValue({ install: null })
  const setup = { ...data, memoryStatuses: [{ kind: 'memory-forest', rootDir: '/memory', fileCount: 0, pendingProposals: 0, currentRevision: '1', instance: 'existing', connected: true }], activeMemorySystem: 'memory-forest', exclusionRules: { excludeApps: [], excludeNotifications: { apps: [], keywords: [] } } } as unknown as Bootstrap
  const done = { ...setup, settings: { ...setup.settings, general: { ...setup.settings.general, onboardingCompleted: true } } }
  vi.spyOn(api, 'bootstrap').mockResolvedValueOnce(setup).mockResolvedValue(done); vi.spyOn(api, 'updateSettings').mockResolvedValue({ settings: done.settings })
  const complete = vi.fn()
  HTMLDialogElement.prototype.showModal = function () { this.open = true }; HTMLDialogElement.prototype.close = function () { this.open = false }
  render(<OnboardingModal data={setup} refresh={async () => {}} defaultModel="solum-local" firstRun close={() => {}} complete={complete}/>)
  setupTo('memory')
  fireEvent.click(screen.getByRole('checkbox', { name: /show me how earlier conversations can come into the memory/ }))
  await press('Finish setup')
  await waitFor(() => expect(complete).toHaveBeenCalledExactlyOnceWith(done, true))
  expect(asked.filter(({ route }) => route.includes('agent-history'))).toEqual([])
})
