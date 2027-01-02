// @vitest-environment jsdom
import { act, cleanup, configure, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { spawn, type ChildProcess } from 'node:child_process'
import { once } from 'node:events'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { freePort } from '../../../scripts/testing/free-port.mjs'
import { api, showWorkspace, type Bootstrap } from './api'
import App from './App'
import { CHAT_DRAFT_KEY } from './chatDraft'
import { initializeI18n } from './i18n'
import { chooseIn, choicesIn, menuButton } from './menuTestFixture'
import { microphone } from './microphone'
import { runnable } from '../../../scripts/testing/stand-in.mjs'
import { surroundings } from '../../../scripts/testing/stoppable.mjs';

// The whole app against the real solumd, with a program that stands in for a model.
// Looking through the whole app by role is slow, and each answer comes from another process.
configure({ asyncUtilTimeout: 5000 })
const SECRET = 'zanzibar heron'
let dir: string, bin: string, daemon: ChildProcess, key: string, stored: string[]
const network = globalThis.fetch
/** Another window, or a script. */
const solumd = async <T,>(path: string, method = 'GET', body?: unknown, headers: Record<string, string> = {}) => (await fetch('/api/' + path, { method, headers: { 'Content-Type': 'application/json', ...headers }, body: body === undefined ? undefined : JSON.stringify(body) })).json() as Promise<T>

beforeEach(async () => {
  localStorage.clear()
  stored = []
  const set = Storage.prototype.setItem
  vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (this: Storage, name: string, value: string) { stored.push(value); set.call(this, name, value) })
  window.matchMedia = vi.fn(() => Object.assign(new EventTarget(), { matches: false })) as unknown as typeof window.matchMedia
  HTMLDialogElement.prototype.showModal = function () { this.open = true }
  HTMLDialogElement.prototype.close = function () { this.open = false }
  dir = mkdtempSync(join(tmpdir(), 'solum-incognito-app-')); bin = join(dir, 'bin')
  mkdirSync(bin)
  writeFileSync(join(bin, 'claude'), `#!${process.execPath}
    const fs = require("node:fs"), dir = ${JSON.stringify(bin)};
    const input = fs.readFileSync(0, "utf8");
    fs.appendFileSync(dir + "/asked", input + "\\n");
    while (fs.existsSync(dir + "/hold")) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10);
    // The decision whether to look on the web asks for JSON only; nothing has to be looked up here.
    // The decision whether to look on the web is asked with WebSearch as its only tool, and wants JSON. Nothing has to be looked up here.
    const result = process.argv.includes("WebSearch") ? JSON.stringify({ answer: "", pages: [] }) : "Heard you.";
    console.log(JSON.stringify({ type: "result", is_error: false, result }));`)
  runnable(join(bin, 'claude'))
  const port = await freePort()
  let log = ''
  daemon = spawn(process.execPath, ['--no-warnings', '--import', 'tsx', 'src/server.ts'], {
    cwd: join(import.meta.dirname, '../../../packages/daemon'), stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...surroundings, PATH: bin, HOME: dir, USERPROFILE: dir, TMPDIR: dir, TEMP: dir, SOLUM_WORKSPACE_DIR: join(dir, 'workspace'), SOLUM_PORT: String(port), OLLAMA_HOST: '127.0.0.1:1' },
  })
  for (const stream of [daemon.stdout!, daemon.stderr!]) stream.on('data', part => { log += part })
  await vi.waitFor(() => { if (!log.includes('listening on')) throw new Error('solumd is not ready: ' + log) }, { timeout: 15_000, interval: 50 })
  vi.stubGlobal('fetch', (path: string, init?: RequestInit) => network(`http://127.0.0.1:${port}${path}`, { ...init, signal: undefined }))
  await solumd('settings', 'PATCH', { general: { language: 'en', onboardingCompleted: true, defaultLandingView: 'Home' }, models: { routingMode: 'manual', defaultProvider: 'claude' } })
  key = (await solumd<Bootstrap>('bootstrap')).workspaceKey
  act(() => initializeI18n().setPreference('en'))
}, 20_000)
afterEach(async () => {
  cleanup(); showWorkspace(undefined)
  rmSync(join(bin, 'hold'), { force: true })
  if (daemon.exitCode === null && daemon.signalCode === null) { const gone = once(daemon, 'exit'); daemon.kill('SIGKILL'); await gone }
  vi.unstubAllGlobals(); vi.restoreAllMocks()
  // On Windows a program that has just ended still holds its folder for a moment.
  rmSync(dir, { recursive: true, force: true, maxRetries: 10 })
})

const open = async () => { render(<App/>); await screen.findByRole('heading', { name: 'Home', level: 1 }) }
const field = () => screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Message Solum' })
const type = (text: string) => fireEvent.change(field(), { target: { value: text } })
/** What is looked for has to be there before: nothing is drawn inside of `act`. */
const click = (element: HTMLElement) => act(async () => { fireEvent.click(element) })
const press = (name: string) => act(async () => { fireEvent.click(screen.getByRole('button', { name })) })
const ready = () => waitFor(() => expect(menuButton('Provider').disabled).toBe(false))
const send = async (text: string) => { await ready(); type(text); await waitFor(() => expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Send message' }).disabled).toBe(false)); await press('Send message') }
/** The answer is there, and everything has been looked up again. */
const answered = async () => { await screen.findByText('Heard you.'); await waitFor(() => expect(field().disabled).toBe(false)) }
const box = (name: string) => screen.getByRole<HTMLInputElement>('checkbox', { name })
const command = async (name: string) => {
  fireEvent.keyDown(document.body, { key: 'k', ctrlKey: true })
  const palette = await screen.findByRole('dialog', { name: 'Command palette' })
  fireEvent.change(within(palette).getByRole('combobox'), { target: { value: name } })
  await click(await within(palette).findByRole('option', { name: new RegExp('^' + name) }))
}
const bar = () => screen.queryByRole('region', { name: 'Incognito' })
/** Home is the incognito chat now. */
const inIncognitoHome = () => screen.findByText(/not stored\. It is gone when you leave incognito/)
const titles = async () => (await solumd<{ conversations: { title: string }[] }>('conversations')).conversations.map(({ title }) => title)
const refocus = () => act(async () => { window.dispatchEvent(new Event('focus')) })
const draft = () => localStorage.getItem(CHAT_DRAFT_KEY + key)
const sharedHome = () => solumd<{ draft: { value: string }; turns: { message: string }[] }>('home/conversation', 'GET', undefined, { 'X-Solum-Workspace': key, 'X-Solum-Request': '1' })
const homeDraft = async () => (await sharedHome()).draft.value

it('says on every page that Solum is incognito, keeps nothing of a chat, and shows what leaving has discarded', async () => {
  await open()
  await ready()
  type('From before')
  await waitFor(async () => expect(await homeDraft()).toBe('From before'))
  await command('Go incognito')
  await waitFor(() => expect(bar()?.textContent).toMatch(/^Incognito since .*Chats are not saved/))
  // Home is the chat that is only in the memory of solumd now, empty, and says so.
  await inIncognitoHome()
  expect(field().value).toBe('')
  expect(screen.queryByRole('button', { name: 'Build a live dashboard' })).toBeNull()
  // The Enter that ends a Korean syllable, as the web view of the Mac app tells it: not composing any more, but 229.
  type('메모')
  fireEvent.keyDown(field(), { key: 'Enter', keyCode: 229 })
  expect([field().value, field().disabled]).toEqual(['메모', false])
  await send(`About the ${SECRET}`)
  await answered()
  type(`More of the ${SECRET}`)
  expect(await titles()).toEqual([])
  await act(async () => { fireEvent.click(document.querySelector('.compact-usage')!) })
  expect(bar()).toBeTruthy()
  await click(await screen.findByRole('radio', { name: 'What leaves your computer' }))
  expect((await screen.findAllByText(/^Incognito: only the time, how long it took/)).length).toBeGreaterThan(0)

  await press('Leave incognito')
  await waitFor(() => expect(bar()!.textContent).toContain('Chats: 1 · Messages with their answers: 1 · Files: 0'))
  // Another window adds to it while the question is open. That is asked again, with the new numbers.
  await solumd('chat', 'POST', { message: 'Elsewhere', modelId: 'claude' })
  await press('Discard and leave')
  await waitFor(() => expect(bar()!.textContent).toMatch(/Chats: 2 .*Something has changed in incognito/))
  await press('Discard and leave')
  expect(await screen.findByText('You have left incognito. Discarded: Chats: 2 · Messages with their answers: 2 · Files: 0')).toBeTruthy()
  expect(bar()).toBeNull()
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Home' })) })
  // The shared conversation is back, with the draft that was there before the session and nothing of it.
  await waitFor(() => expect(field().value).toBe('From before'))
  expect([screen.queryByText('Heard you.'), await titles()]).toEqual([null, []])
  expect(stored.join()).not.toContain('heron')
  expect(stored.join()).not.toContain('incognito')
}, 20_000)

it('keeps the incognito chat out of the shared conversation and its draft, which go on afterwards', async () => {
  await open()
  await send('A saved one')
  await answered()
  await command('Go incognito')
  await inIncognitoHome()
  // The shared conversation is left as it was and is not shown while Solum is incognito.
  expect(field().value).toBe('')
  expect(screen.queryByText('A saved one')).toBeNull()
  await send(`The ${SECRET}`)
  await answered()
  type(`${SECRET} draft`)
  await waitFor(async () => {
    const home = await sharedHome()
    expect([home.draft.value, home.turns.map(({ message }) => message)]).toEqual(['', ['A saved one']])
  })
  expect(await titles()).toEqual(['A saved one'])
  await press('Leave incognito')
  await waitFor(() => expect(bar()!.textContent).toContain('Chats: 1 · Messages with their answers: 1'))
  await press('Discard and leave')
  await waitFor(() => expect(bar()).toBeNull())
  // Home is the shared conversation again: its turn and its draft, and none of the words of the session.
  await waitFor(() => expect(field().value).toBe(''))
  expect(await screen.findByText('A saved one')).toBeTruthy()
  expect(screen.getAllByText('Heard you.')).toHaveLength(1)
  expect(stored.join()).not.toContain('heron')
}, 20_000)

it('sends nothing to a program that keeps a history of its own, and says so before', async () => {
  await solumd('settings', 'PATCH', { models: { defaultProvider: 'grok' } })
  await open()
  await command('Go incognito')
  await inIncognitoHome()
  const sending = () => screen.getByRole<HTMLButtonElement>('button', { name: 'Send message' }).disabled
  expect(await screen.findByText('Grok CLI can keep a history of its own, and Solum cannot switch that off, so it gets nothing in incognito. Choose another model.')).toBeTruthy()
  type(`The ${SECRET}`)
  expect(sending()).toBe(true)
  // Another model that forgets its runs can be chosen.
  expect(choicesIn('Provider')).not.toContain('Codex')
  chooseIn('Provider', 'Claude Code')
  await waitFor(() => expect(screen.queryByText(/^Grok CLI can keep a history of its own/)).toBeNull())
  expect(sending()).toBe(false)
}, 20_000)

it('holds an attached file only in memory while Solum is incognito', async () => {
  await open()
  await command('Go incognito')
  await inIncognitoHome()
  const attach = (name: string) => act(async () => { fireEvent.change(document.querySelector('input[type=file]')!, { target: { files: [new File(['a'], name)] } }) })
  const held = async () => (await solumd<{ incognito: Bootstrap['incognito'] }>('incognito')).incognito.holds.files
  await attach('plan.txt')
  await screen.findByRole('button', { name: 'Remove plan.txt' })
  expect(await held()).toBe(1)
  // It is in no folder of the workspace.
  expect(existsSync(join(dir, 'workspace', 'uploads')) ? readFileSync(join(dir, 'workspace', 'uploads', 'plan.txt')) : null).toBeNull()
  await press('Leave incognito')
  await waitFor(() => expect(bar()!.textContent).toContain('Chats: 0 · Messages with their answers: 0 · Files: 1'))
  await press('Discard and leave')
  await waitFor(() => expect(bar()).toBeNull())
  await waitFor(async () => expect(await held()).toBe(0))
  expect(stored.join()).not.toContain('plan.txt')
}, 20_000)

it('follows another window into a session and out of it, also with an answer on its way', async () => {
  await open()
  await send('A saved one')
  await answered()
  const { incognito } = await solumd<{ incognito: Bootstrap['incognito'] }>('incognito', 'PUT', { reads: false })
  await refocus()
  await waitFor(() => expect(bar()).toBeTruthy())
  await inIncognitoHome()
  expect(field().value).toBe('')
  expect(screen.queryByText('A saved one')).toBeNull()
  writeFileSync(join(bin, 'hold'), '')
  await send(`Slow ${SECRET}`)
  await vi.waitFor(() => { if (!existsSync(join(bin, 'asked')) || !readFileSync(join(bin, 'asked'), 'utf8').includes('heron')) throw new Error('not yet') }, { timeout: 5000 })
  await solumd('incognito', 'DELETE', { mark: incognito.mark })
  await refocus()
  await waitFor(() => expect(bar()).toBeNull())
  await waitFor(() => expect(field().disabled).toBe(false))
  // Home is the shared conversation again; the answer that was on its way went nowhere.
  expect(await screen.findByText('A saved one')).toBeTruthy()
  expect(screen.getAllByText('Heard you.')).toHaveLength(1)
  expect([field().value, await titles()]).toEqual(['', ['A saved one']])
  expect(stored.join()).not.toContain('heron')
}, 20_000)

it('takes the microphone from who has it when Solum goes incognito and when it leaves that, also while nobody looks', async () => {
  await open()
  const ended = vi.fn(), listen = () => microphone.hold('captions', true, ended)
  listen(); await command('Go incognito')
  await waitFor(() => expect(bar()).toBeTruthy())
  expect(ended.mock.calls).toEqual([['incognito']])
  // Captions may listen in there after another press. Another window leaves it, and this one is hidden.
  await act(async () => { listen() }); expect(ended).toHaveBeenCalledTimes(1)
  vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden')
  const { incognito } = await solumd<{ incognito: Bootstrap['incognito'] }>('incognito')
  await solumd('incognito', 'DELETE', { mark: incognito!.mark })
  await waitFor(() => expect(ended.mock.calls).toEqual([['incognito'], ['incognito']]), { timeout: 15_000 })
  expect(microphone.used()).toBe(false)
}, 30_000)

it('is switched in Settings, which say what is kept, and asks before it ends', async () => {
  await open()
  await press('Refresh workspace')
  fireEvent.keyDown(document.body, { key: ',', metaKey: true })
  if (!screen.queryByRole('tab', { name: 'Privacy & Security' })) fireEvent.keyDown(document.body, { key: ',', ctrlKey: true })
  await click(await screen.findByRole('tab', { name: 'Privacy & Security' }))
  const all = () => screen.getByRole('switch', { name: 'Incognito for all of Solum' }), reads = () => screen.getByRole('switch', { name: 'Answers may use my memory and records' })
  // One sentence under the card, and the rest behind a line of its own.
  const group = screen.getByRole('heading', { name: 'Incognito' }).closest('section')!, kept = within(group).getByText('What is kept and what waits').closest('details')!
  expect([...group.querySelectorAll('.settings-hint')].map(hint => hint.textContent)).toEqual(['Nothing of what you ask is kept, and everything that runs by itself waits until you leave.'])
  expect(kept.open).toBe(false)
  expect(within(kept).getAllByRole('heading', { hidden: true }).map(heading => heading.textContent)).toEqual(['Not kept', 'Waits until you leave', 'Kept'])
  fireEvent.click(reads())
  await act(async () => { fireEvent.click(all()) })
  await waitFor(() => expect([all().getAttribute('aria-checked'), (reads() as HTMLButtonElement).disabled]).toEqual(['true', false]))
  expect((await solumd<{ incognito: Bootstrap['incognito'] }>('incognito')).incognito.session).toMatchObject({ reads: false })
  await act(async () => { fireEvent.click(reads()) })
  await waitFor(() => expect([reads().getAttribute('aria-checked'), (all() as HTMLButtonElement).disabled]).toEqual(['true', false]))
  await act(async () => { fireEvent.click(all()) })
  expect(await screen.findByText('Leave incognito and discard what is in it?')).toBeTruthy()
  expect((await solumd<{ incognito: Bootstrap['incognito'] }>('incognito')).incognito.session).toMatchObject({ reads: true })
}, 20_000)

it('is switched from the menu bar as from the palette, and leaving asks first', async () => {
  const tray = (on: boolean) => act(async () => { window.dispatchEvent(new CustomEvent('solum:tray-incognito', { detail: on })) })
  const session = async () => (await solumd<{ incognito: Bootstrap['incognito'] }>('incognito')).incognito.session
  await open()
  const { lease } = await solumd<{ lease: string }>('recording', 'POST', { title: 'Standup' })
  expect(lease).toBeTruthy()
  await tray(true)
  await waitFor(() => expect(bar()?.textContent).toMatch(/^Incognito since/))
  // What had to end is said here as well.
  await screen.findByText(/^The recording of the meeting was ended/)
  expect(await session()).toMatchObject({ reads: true })

  // Another window has changed what it may read. A late click, or a palette that is behind, begins nothing again.
  await solumd('incognito', 'PUT', { reads: false })
  await tray(true)
  expect(await session()).toMatchObject({ reads: false })

  // The question is in the page, so Settings do not lie over it, and nothing is discarded without a yes.
  fireEvent.keyDown(document.body, { key: ',', ctrlKey: true })
  await screen.findByRole('dialog', { name: 'Settings' })
  await tray(false)
  expect(await screen.findByText('Leave incognito and discard what is in it?')).toBeTruthy()
  expect(screen.queryByRole('dialog', { name: 'Settings' })).toBeNull()
  // By now the late click is through as well.
  expect(await session()).toMatchObject({ reads: false })
  await waitFor(() => expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Discard and leave' }).disabled).toBe(false))
  await press('Discard and leave')
  await waitFor(() => expect(bar()).toBeNull())
  expect(await session()).toBeUndefined()
  // One more click on the old menu asks nothing. It looks at what is on first; wait for that answer before another window begins.
  const lookups: Promise<unknown>[] = []
  const lookup = api.incognito
  const looked = vi.spyOn(api, 'incognito').mockImplementation(() => { const answer = lookup(); lookups.push(answer); return answer })
  await tray(false)
  await waitFor(() => expect(lookups).toHaveLength(1))
  await act(async () => { await lookups[0] })
  looked.mockRestore()
  expect(screen.queryByText('Leave incognito and discard what is in it?')).toBeNull()

  // The menu saw first that it began elsewhere, and wakes this window. A hidden one does not look by itself, so nothing else can have told it.
  vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden')
  await solumd('incognito', 'PUT', { reads: true })
  await act(async () => { window.dispatchEvent(new Event('solum:tray-refresh')) })
  await waitFor(() => expect(bar()?.textContent).toMatch(/^Incognito since/))
}, 30_000)

it('loses no click in the menu bar while the one before still looks everything up again', async () => {
  const tray = (on: boolean) => act(async () => { window.dispatchEvent(new CustomEvent('solum:tray-incognito', { detail: on })) })
  await open()
  // Going incognito has worked, and what all of the app shows comes late, as on a busy computer.
  const real = globalThis.fetch, late: (() => void)[] = []
  vi.stubGlobal('fetch', async (path: string, init?: RequestInit) => { if (path.startsWith('/api/bootstrap')) await new Promise<void>(resolve => late.push(resolve)); return real(path, init) })
  await tray(true)
  await waitFor(() => expect(bar()?.textContent).toMatch(/^Incognito since/))
  await waitFor(() => expect(late).toHaveLength(1))
  await tray(false)
  await act(async () => { late.splice(0).forEach(go => go()) })
  expect(await screen.findByText('Leave incognito and discard what is in it?')).toBeTruthy()
  expect(screen.queryByText('This is still running.')).toBeNull()
  // It only asks.
  expect((await solumd<{ incognito: Bootstrap['incognito'] }>('incognito')).incognito.session).toMatchObject({ reads: true })
}, 20_000)

it('says so when the click in the menu bar did not reach solumd', async () => {
  await open()
  const gone = once(daemon, 'exit')
  daemon.kill('SIGKILL'); await gone
  await act(async () => { window.dispatchEvent(new CustomEvent('solum:tray-incognito', { detail: true })) })
  expect((await screen.findAllByRole('alert')).some(({ textContent }) => textContent)).toBe(true)
  expect(bar()).toBeNull()
}, 20_000)

it('shows on every page that private mode is on, and leads to its settings', async () => {
  await open()
  expect(screen.queryByTitle(/^Private mode is on/)).toBeNull()
  await solumd('settings', 'PATCH', { privacy: { privateMode: true } })
  await press('Refresh workspace')
  const sign = await screen.findByTitle('Private mode is on. Press to see what it does.')
  expect(sign.textContent).toBe('Private mode')
  await click(sign)
  expect(await screen.findByRole('heading', { name: 'Private mode' })).toBeTruthy()
})
