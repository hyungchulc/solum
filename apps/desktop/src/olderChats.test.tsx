// @vitest-environment jsdom
import { act, cleanup, configure, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { spawn, type ChildProcess } from 'node:child_process'
import { once } from 'node:events'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, type AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { apiOf, showWorkspace, type Bootstrap, type Conversation } from './api'
import App from './App'
import { OlderChats } from './components/OlderChats'
import { SchedulerView } from './components/SchedulerView'
import { initializeI18n } from './i18n'
import { WorkspaceApi } from './workspace'
import { runnable } from '../../../scripts/testing/stand-in.mjs'
import { surroundings } from '../../../scripts/testing/stoppable.mjs';

// The app against the real solumd, with a program that stands in for a model.
configure({ asyncUtilTimeout: 5000 })
let dir: string, daemon: ChildProcess, data: Bootstrap
const network = globalThis.fetch
const solumd = async <T,>(path: string, method = 'GET', body?: unknown, headers: Record<string, string> = {}) => (await fetch('/api/' + path, { method, headers: { 'Content-Type': 'application/json', ...headers }, body: body === undefined ? undefined : JSON.stringify(body) })).json() as Promise<T>
const saved = async (q = '') => (await solumd<{ conversations: Conversation[]; shared?: string }>('conversations?q=' + encodeURIComponent(q)))
const say = async (message: string) => (await solumd<{ conversation: Conversation }>('chat', 'POST', { message, modelId: 'claude', attachmentIds: [], onDevice: false })).conversation.id

beforeEach(async () => {
  localStorage.clear()
  window.matchMedia = vi.fn(() => Object.assign(new EventTarget(), { matches: false })) as unknown as typeof window.matchMedia
  HTMLDialogElement.prototype.showModal = function () { this.open = true }
  HTMLDialogElement.prototype.close = function () { this.open = false }
  dir = mkdtempSync(join(tmpdir(), 'solum-older-chats-')); const bin = join(dir, 'bin')
  mkdirSync(bin)
  writeFileSync(join(bin, 'claude'), `#!${process.execPath}\nrequire("node:fs").readFileSync(0, "utf8"); console.log(JSON.stringify({ type: "result", is_error: false, result: "Heard you." }));`)
  runnable(join(bin, 'claude'))
  const message = (sender: string, text: string) => ({ sender, text })
  writeFileSync(join(dir, 'conversations.json'), JSON.stringify([{ uuid: 'a', name: 'Bird walk', created_at: '2024-01-02T03:04:05Z', updated_at: '2024-01-02T03:04:05Z',
    chat_messages: Array.from({ length: 60 }, (_, index) => [message('human', index ? `Question ${index}` : 'Where does the heron live?'), message('assistant', index ? `Answer ${index}` : 'By the **river**.')]).flat() }]))
  const free = createServer().listen(0, '127.0.0.1')
  await once(free, 'listening')
  const { port } = free.address() as AddressInfo
  await new Promise(done => free.close(done))
  let log = ''
  daemon = spawn(process.execPath, ['--no-warnings', '--import', 'tsx', 'src/server.ts'], {
    cwd: join(import.meta.dirname, '../../../packages/daemon'), stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...surroundings, PATH: bin, HOME: dir, USERPROFILE: dir, TMPDIR: dir, TEMP: dir, SOLUM_WORKSPACE_DIR: join(dir, 'workspace'), SOLUM_PORT: String(port), OLLAMA_HOST: '127.0.0.1:1' },
  })
  for (const stream of [daemon.stdout!, daemon.stderr!]) stream.on('data', part => { log += part })
  await vi.waitFor(() => { if (!log.includes('listening on')) throw new Error('solumd is not ready: ' + log) }, { timeout: 15_000, interval: 50 })
  vi.stubGlobal('fetch', (path: string, init?: RequestInit) => network(`http://127.0.0.1:${port}${path}`, { ...init, signal: undefined }))
  await solumd('settings', 'PATCH', { general: { language: 'en', onboardingCompleted: true, defaultLandingView: 'Home' }, models: { routingMode: 'manual', defaultProvider: 'claude' } })
  data = await solumd<Bootstrap>('bootstrap')
  act(() => initializeI18n().setPreference('en'))
}, 20_000)
afterEach(async () => {
  cleanup(); showWorkspace(undefined)
  const gone = once(daemon, 'exit')
  daemon.kill('SIGKILL'); await gone
  vi.unstubAllGlobals(); vi.restoreAllMocks()
  // Windows keeps a folder for a moment after the last program in it has ended.
  rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 })
})

const press = async (name: string | RegExp, inside: HTMLElement = document.body) => { const button = await within(inside).findByRole('button', { name }); await act(async () => { fireEvent.click(button) }) }
const list = () => screen.findByRole('region', { name: 'Older chats' })
const names = () => [...document.querySelectorAll('button.chat-open > span')].map(({ textContent }) => textContent)
const search = async (text: string) => fireEvent.change(within(await list()).getByRole('searchbox'), { target: { value: text } })
const show = (key = data.workspaceKey) => { showWorkspace(key); return render(<WorkspaceApi value={apiOf(key)}><OlderChats data={data}/></WorkspaceApi>) }

it('imports chats and lets one read, find, rename and delete them, without the one that Home shows', async () => {
  await say('An early question'); const home = await say('What Home goes on with')
  render(<App/>); await screen.findByRole('heading', { name: 'Home', level: 1 })
  await waitFor(async () => expect((await saved()).shared).toBe(home))
  // From the command window to the place.
  fireEvent.keyDown(window, { key: 'k', ctrlKey: true })
  fireEvent.change(await waitFor(() => { const field = document.querySelector('dialog.command-palette input'); if (!field) throw new Error('No command window.'); return field }), { target: { value: 'older chats' } })
  await act(async () => { fireEvent.click(await screen.findByRole('option', { name: /Older chats/ })) })
  const settings = await screen.findByRole('dialog', { name: 'Settings' })

  await press('Import chats', settings)
  const importing = await screen.findByRole('dialog', { name: 'Import chats' })
  fireEvent.change(within(importing).getByRole('textbox'), { target: { value: join(dir, 'conversations.json') } })
  await press('Show what would happen', importing); await press('Import 1', importing)
  expect((await within(importing).findByText(/^Imported\. New chats: 1/)).textContent).toContain('under Older chats')
  await press('Close', importing)

  await press('Show older chats', settings)
  await waitFor(() => expect(names()).toEqual(['An early question', 'Bird walk']))
  // Escape in here is not for Settings below.
  fireEvent.keyDown(await list(), { key: 'Escape' }); expect(screen.getByRole('dialog', { name: 'Settings' })).toBe(settings)
  await search('no such words'); await screen.findByText('No matching chats.')
  await search('heron live'); await waitFor(() => expect(names()).toEqual(['Bird walk']))

  await press(/^Bird walk/)
  const chat = await screen.findByRole('region', { name: 'Bird walk' })
  expect(within(chat).getByText('Where does the heron live?')).toBeTruthy(); expect(within(chat).getByText('river').tagName).toBe('STRONG')
  expect(within(chat).getByText(/^Claude · Jan 2, 2024 · This chat can only be read/)).toBeTruthy()
  expect(within(chat).queryByRole('textbox')).toBeNull(); expect(within(chat).queryByText('Question 59')).toBeNull()
  await press('Show more', chat); expect(within(chat).getByText('Answer 59')).toBeTruthy()
  await press('Back', chat); expect(names()).toEqual(['Bird walk'])
  expect(document.activeElement?.textContent).toContain('Bird walk')

  await press('Rename Bird walk'); const field = await screen.findByRole('textbox', { name: 'Name of the chat' })
  // It only leaves the field, and the end of a Korean or Japanese word leaves nothing.
  fireEvent.keyDown(field, { key: 'Escape', isComposing: true }); expect(field.isConnected).toBe(true)
  expect(fireEvent.keyDown(field, { key: 'Escape' })).toBe(false); expect(field.isConnected).toBe(false)
  await press('Rename Bird walk'); fireEvent.change(await screen.findByRole('textbox', { name: 'Name of the chat' }), { target: { value: 'Herons' } })
  await press('Save'); await waitFor(() => expect(names()).toEqual(['Herons']))

  await press('Delete Herons'); await press('Cancel'); expect((await saved()).conversations).toHaveLength(3)
  await press('Delete Herons'); await press('Delete'); await waitFor(() => expect(names()).toEqual([]))
  await search(''); await waitFor(() => expect(names()).toEqual(['An early question']))
  expect((await saved()).conversations.map(({ id }) => id)).toContain(home); expect((await saved('heron')).conversations).toEqual([])
}, 40_000)

it('says what appears here while there is nothing', async () => {
  show(); await press('Show older chats')
  expect(await screen.findByText('Chats from before Home was one conversation, and those that you import, appear here.')).toBeTruthy()
  expect(screen.queryByText('The chat on Home')).toBeNull()
})

it('goes on showing saved chats in incognito, and imports none', async () => {
  await say('Saved before')
  await solumd('incognito', 'PUT', { reads: true }); data = await solumd<Bootstrap>('bootstrap'); expect(data.incognito?.session).toBeTruthy()
  await say('Only in memory')
  show(); expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Import chats' }).disabled).toBe(true)
  await press('Show older chats'); await waitFor(() => expect(names()).toEqual(['Saved before']))
  expect(within(await list()).getByRole<HTMLButtonElement>('button', { name: 'Import chats' }).disabled).toBe(true)
  await press(/^Saved before/); expect(await screen.findByText('Heard you.')).toBeTruthy()
})

it('shows and deletes nothing of another workspace that has been opened meanwhile', async () => {
  await say('Here only')
  show(); await press('Show older chats'); await waitFor(() => expect(names()).toEqual(['Here only']))
  await press('Delete Here only')
  cleanup(); show('another-workspace'); await press('Show older chats')
  expect((await within(await list()).findByRole('alert')).textContent).toBeTruthy(); expect(names()).toEqual([])
  await expect(apiOf('another-workspace').deleteConversation((await saved()).conversations[0]!.id)).rejects.toMatchObject({ status: 409 })
  expect((await saved()).conversations).toHaveLength(1)
})

it('says so when a chat was deleted in another window', async () => {
  const id = await say('Gone soon'); await say('Stays')
  show(); await press('Show older chats'); await waitFor(() => expect(names()).toEqual(['Stays', 'Gone soon']))
  await solumd('conversations/' + id, 'DELETE')
  await press(/^Gone soon/); expect((await screen.findByRole('alert')).textContent).toContain('Chat'); await press('Back')
  await press('Rename Gone soon'); await press('Save')
  await waitFor(() => expect(names()).toEqual(['Stays'])); await waitFor(async () => expect((await list()).querySelector('[role="alert"]')).toBeTruthy())
})

it('opens the chat of an answer that was rated down, at that answer', async () => {
  const id = await say('Where does the heron live?')
  // More than are shown at once.
  for (let index = 0; index < 55; index++) await solumd('chat', 'POST', { message: 'Question ' + index, modelId: 'solum-local', conversationId: id, attachmentIds: [], onDevice: false })
  const { turns } = await solumd<{ turns: { id: number; message: string }[] }>('conversations/' + id)
  await solumd(`conversations/${id}/answers/${turns.find(({ message }) => message === 'Question 52')!.id}/rating`, 'PUT', { rating: 'down' })
  const seen: (string | null)[] = []; Element.prototype.scrollIntoView = function () { seen.push(this.textContent) }
  try {
    showWorkspace(data.workspaceKey); render(<WorkspaceApi value={apiOf(data.workspaceKey)}><SchedulerView data={data} refresh={async () => {}}/></WorkspaceApi>)
    fireEvent.click(await screen.findByRole('radio', { name: 'Answer Eval' }))
    await press('Answers rated down'); await press(/^Open the chat “/)
    const chat = await screen.findByRole('dialog', { name: 'Chat' }); expect(screen.queryByRole('dialog', { name: 'Answers rated down' })).toBeNull()
    expect(await within(chat).findByText('Question 52')).toBeTruthy(); expect(within(chat).queryByText('Question 53')).toBeNull()
    expect(seen.at(-1)).toContain('Question 52')
    // It can be the chat on Home, where one can go on, and there is no list behind it.
    expect([within(chat).queryByText(/can only be read/), within(chat).queryByRole('button', { name: 'Back' })]).toEqual([null, null])
    await press('Show more', chat); expect(within(chat).getByText('Question 54')).toBeTruthy()
    await press('Close', chat); expect(screen.queryByRole('dialog', { name: 'Chat' })).toBeNull()
  } finally { delete (Element.prototype as Partial<Element>).scrollIntoView }
}, 40_000)
