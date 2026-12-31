// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { api, type Bootstrap, type OneDbRecord, type ProjectDetail } from './api'
import { DEFAULT_SOLUM_SETTINGS } from '../../../packages/core/src/settings/settings'
import { ChatAnswer } from './components/ChatAnswer'
import { OneDbView } from './components/OneDbView'
import { mockHome } from './homeTestFixture'
import { initializeI18n } from './i18n'

const at = '2026-12-30T01:00:00Z'
const record = (id: string, title: string, more: Partial<OneDbRecord> = {}): OneDbRecord => ({ id, title, type: 'project', body: '', status: 'todo', priority: 'medium', tags: [], properties: {}, provenance: 'user_direct', attachments: [], createdAt: at, updatedAt: at, ...more })
const garden = record('p1', '정원 앱'), jobs = record('p2', '구직'), old = record('p3', '옛날 일', { status: 'archived' }), task = record('t1', '화면 그리기', { type: 'task', partOf: ['p1'] })
const kept = { receiptId: 'k1', id: 'p1', title: '정원 앱', made: true as const }
const answer = (project: object) => ({ reply: 'An answer.', modelUsed: 'claude', context: [], tools: [{ server: 'Solum', tool: 'keep_project', input: {}, outcome: 'answered' as const, text: '', project: project as typeof kept }] })
const undo = () => screen.queryByRole('button', { name: 'Undo' })
beforeEach(() => {
  HTMLDialogElement.prototype.showModal = function () { this.open = true }
  HTMLDialogElement.prototype.close = function () { this.open = false }
})
afterEach(() => { cleanup(); vi.restoreAllMocks(); act(() => initializeI18n().setPreference('en')) })

it('shows under the answer which project it belongs to, opens it, and takes it back', async () => {
  const open = vi.fn(), place = vi.spyOn(api, 'placeInProject').mockResolvedValue({ project: { receiptId: 'k1', title: '정원 앱' }, removed: true })
  render(<ChatAnswer answer={answer(kept)} modelName={id => id} records={[garden, jobs, old]} visible onOpenRecord={open}/>)
  expect(screen.getByText('New project')).toBeTruthy()
  // Said once, and not among the tools.
  expect(screen.queryByText('Answer details')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: '정원 앱' })); expect(open).toHaveBeenCalledExactlyOnceWith('p1')
  await act(async () => { fireEvent.click(undo()!) })
  expect(place).toHaveBeenCalledExactlyOnceWith('k1', null)
  expect(screen.getByText('The project “정원 앱” was moved to the trash.')).toBeTruthy()
  expect(undo()).toBeNull()
})

it('moves it to another project, offers no archived one, and keeps what is so when that fails', async () => {
  const place = vi.spyOn(api, 'placeInProject').mockRejectedValueOnce(new Error('No connection.')).mockResolvedValue({ project: { receiptId: 'k1', id: 'p2', title: '구직' }, removed: false })
  const show = (project: object = kept) => <ChatAnswer answer={answer(project)} modelName={id => id} records={[garden, jobs, old]} visible/>
  const { rerender } = render(show()), choose = () => act(async () => { fireEvent.change(screen.getByLabelText('Move to another project'), { target: { value: 'p2' } }) })
  expect([...screen.getByLabelText('Move to another project').querySelectorAll('option')].map(({ textContent }) => textContent)).toEqual(['Move to another project', '구직'])
  await choose()
  expect(screen.getByRole('alert').textContent).toBe('No connection.'); expect(screen.getByText('정원 앱', { selector: 'strong' })).toBeTruthy()
  await choose()
  expect(place).toHaveBeenLastCalledWith('k1', 'p2'); expect(screen.getByText('구직', { selector: 'strong' })).toBeTruthy()
  // Another window took it out meanwhile. What the chat says now counts.
  rerender(show({ receiptId: 'k1', title: '구직' }))
  expect(screen.getByText('This message is in no project.')).toBeTruthy(); expect(screen.getByLabelText('Put it in a project')).toBeTruthy()
})

it('says that no second project with the same name was made, and that one is gone only when solumd says so', async () => {
  const { unmount } = render(<ChatAnswer answer={answer({ receiptId: 'k1', title: '정원 앱', same: true })} modelName={id => id} records={[garden]} visible/>)
  expect(screen.getByText('There is a project “정원 앱” already, so no other one was made.')).toBeTruthy(); expect(screen.getByLabelText('Put it in a project')).toBeTruthy()
  unmount()
  const look = vi.spyOn(api, 'project').mockRejectedValue(new Error('No connection.'))
  const second = render(<ChatAnswer answer={answer(kept)} modelName={id => id} records={[]} visible/>)
  await act(async () => { await Promise.resolve() }); expect(screen.queryByText(/not there/)).toBeNull(); second.unmount()
  look.mockRejectedValue(Object.assign(new Error('Project not found.'), { status: 404 }))
  render(<ChatAnswer answer={answer(kept)} modelName={id => id} records={[]} visible/>)
  expect(await screen.findByText('The project “정원 앱” is not there any more.')).toBeTruthy(); expect(undo()).toBeNull()
})

const detail: ProjectDetail = {
  project: garden, parts: [task], messages: [{ turnId: 3, receiptId: 'k1', message: '정원 앱 만들자', at }], lastActivityAt: at,
  sources: { records: [{ id: 't1', title: '화면 그리기', type: 'task' }], memory: [{ system: 'memory-forest', path: 'garden.md', title: '정원' }], web: [] },
  runs: [{ runId: 'r1', recordId: 't1', workers: 1, state: 'finished', at }], rules: { privateMode: false },
}
const openProject = (openHome?: () => void, incognito = {}) => {
  const data = { workspaceKey: 'key', records: [garden, jobs, task], savedViews: [], captures: { total: 0, listed: 0 }, evaluatedDashboards: [], settings: DEFAULT_SOLUM_SETTINGS, incognito } as unknown as Bootstrap
  return render(<OneDbView data={data} refresh={async () => {}} setSavedId={() => {}} intent={{ kind: 'record', record: garden }} openHome={openHome}/>)
}

it('shows in its record what happened, and puts it behind what is in the draft of Home without sending', async () => {
  vi.spyOn(api, 'project').mockResolvedValue(detail)
  const home = mockHome('key', { draft: { value: 'Half a thought', onDevice: false, attachmentIds: [], attachments: [], revision: 4 } }), openHome = vi.fn(), run = vi.spyOn(api, 'taskRun').mockRejectedValue(new Error('Not asked in this test.'))
  openProject(openHome)
  expect(await screen.findByText('화면 그리기 · Task execution finished')).toBeTruthy()
  expect(screen.getByText('Messages (1)')).toBeTruthy(); expect(screen.getByText('정원 앱 만들자')).toBeTruthy()
  expect(screen.getByText('Sources (2)')).toBeTruthy(); expect(screen.getByText('Memory · garden.md')).toBeTruthy()
  // The result is read when it is looked at.
  expect(run).not.toHaveBeenCalled()
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Go on with this in Home' })) })
  await waitFor(() => expect(openHome).toHaveBeenCalledOnce())
  expect(home.read().draft.value).toBe('Half a thought\nLet us go on with the project “정원 앱”: ')
  expect(home.ask).not.toHaveBeenCalled()
})

it('loses nothing when the draft was changed elsewhere, and offers nothing of Home in incognito or with unsaved changes', async () => {
  vi.spyOn(api, 'project').mockResolvedValue(detail)
  const home = mockHome(), openHome = vi.fn(), go = () => screen.queryByRole('button', { name: 'Go on with this in Home' }) as HTMLButtonElement | null
  home.save.mockRejectedValue(Object.assign(new Error('Another window changed the draft. Refresh it.'), { status: 409 }))
  const first = openProject(openHome)
  await act(async () => { fireEvent.click(go()!) })
  expect(await screen.findByText(/Another window changed the draft/)).toBeTruthy(); expect(openHome).not.toHaveBeenCalled()
  fireEvent.change(screen.getByLabelText('Title'), { target: { value: '다른 이름' } })
  expect(go()!.disabled).toBe(true)
  first.unmount()
  openProject(openHome, { session: { id: 's', reads: false } })
  await screen.findByText('Messages (1)'); expect(go()).toBeNull()
})
