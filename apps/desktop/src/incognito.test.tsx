// @vitest-environment jsdom
import { act, cleanup, configure, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { spawn, type ChildProcess } from 'node:child_process'
import { once } from 'node:events'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, type AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { showWorkspace, type Bootstrap } from './api'
import App from './App'
import { CHAT_DRAFT_KEY } from './chatDraft'
import { initializeI18n } from './i18n'

// The whole app against the real solumd, with a program that stands in for a model.
// Looking through the whole app by role is slow, and each answer comes from another process.
configure({ asyncUtilTimeout: 5000 })
const SECRET = 'zanzibar heron'
let dir: string, bin: string, daemon: ChildProcess, key: string, stored: string[]
const network = globalThis.fetch
/** Another window, or a script. */
const solumd = async <T,>(path: string, method = 'GET', body?: unknown) => (await fetch('/api/' + path, { method, headers: { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) })).json() as Promise<T>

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
    fs.appendFileSync(dir + "/asked", fs.readFileSync(0, "utf8") + "\\n");
    while (fs.existsSync(dir + "/hold")) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10);
    console.log(JSON.stringify({ type: "result", is_error: false, result: "Heard you." }));`)
  chmodSync(join(bin, 'claude'), 0o755)
  const free = createServer().listen(0, '127.0.0.1')
  await once(free, 'listening')
  const { port } = free.address() as AddressInfo
  await new Promise(done => free.close(done))
  let log = ''
  daemon = spawn(process.execPath, ['--no-warnings', '--import', 'tsx', 'src/server.ts'], {
    cwd: join(import.meta.dirname, '../../../packages/daemon'), stdio: ['ignore', 'pipe', 'pipe'],
    env: { PATH: bin, HOME: dir, USERPROFILE: dir, TMPDIR: dir, SOLUM_WORKSPACE_DIR: join(dir, 'workspace'), SOLUM_PORT: String(port), OLLAMA_HOST: '127.0.0.1:1' },
  })
  for (const stream of [daemon.stdout!, daemon.stderr!]) stream.on('data', part => { log += part })
  await vi.waitFor(() => { if (!log.includes('listening on')) throw new Error('solumd is not ready: ' + log) }, { timeout: 15_000, interval: 50 })
  vi.stubGlobal('fetch', (path: string, init?: RequestInit) => network(`http://127.0.0.1:${port}${path}`, { ...init, signal: undefined }))
  await solumd('settings', 'PATCH', { general: { language: 'en', onboardingCompleted: true }, models: { routingMode: 'manual', defaultProvider: 'claude' } })
  key = (await solumd<Bootstrap>('bootstrap')).workspaceKey
  act(() => initializeI18n().setPreference('en'))
}, 20_000)
afterEach(async () => {
  cleanup(); showWorkspace(undefined)
  rmSync(join(bin, 'hold'), { force: true })
  const gone = once(daemon, 'exit')
  daemon.kill('SIGKILL'); await gone
  vi.unstubAllGlobals(); vi.restoreAllMocks()
  rmSync(dir, { recursive: true, force: true })
})

const open = async () => { render(<App/>); await screen.findByRole('heading', { name: 'Home', level: 1 }) }
const field = () => screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Message Solum' })
const type = (text: string) => fireEvent.change(field(), { target: { value: text } })
/** What is looked for has to be there before: nothing is drawn inside of `act`. */
const click = (element: HTMLElement) => act(async () => { fireEvent.click(element) })
const press = (name: string) => act(async () => { fireEvent.click(screen.getByRole('button', { name })) })
const send = async (text: string) => { type(text); await press('Send message') }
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
const titles = async () => (await solumd<{ conversations: { title: string }[] }>('conversations')).conversations.map(({ title }) => title)
const refocus = () => act(async () => { window.dispatchEvent(new Event('focus')) })
const draft = () => localStorage.getItem(CHAT_DRAFT_KEY + key)

it('says on every page that Solum is incognito, keeps nothing of a chat, and shows what leaving has discarded', async () => {
  await open()
  type('From before')
  await waitFor(() => expect(draft()).toBe('From before'))
  await command('Go incognito')
  await waitFor(() => expect(bar()?.textContent).toMatch(/^Incognito since .*Chats are not saved/))
  await waitFor(() => expect([draft(), field().value]).toEqual([null, 'From before']))
  expect([box('Incognito').checked, box('Incognito').disabled, box('Use my tools').disabled]).toEqual([true, true, true])
  expect(screen.queryByRole('button', { name: 'Build a live dashboard' })).toBeNull()
  await send(`About the ${SECRET}`)
  await answered()
  type(`More of the ${SECRET}`)
  expect(await titles()).toEqual([])
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Usage' })) })
  expect(bar()).toBeTruthy()
  await click(await screen.findByRole('radio', { name: 'What leaves your computer' }))
  expect(await screen.findByText(/^Incognito: only the time, how long it took/)).toBeTruthy()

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
  expect([field().value, screen.queryByText('Heard you.'), box('Incognito').checked, await titles()]).toEqual(['', null, false, []])
  expect(stored.join()).not.toContain('heron')
  expect(stored.join()).not.toContain('incognito')
}, 20_000)

it('keeps one chat out of everything, and offers it until it is ended', async () => {
  await open()
  await send('A saved one')
  await answered()
  expect(box('Incognito').disabled).toBe(true)
  await press('New chat')
  fireEvent.click(box('Incognito'))
  type(`The ${SECRET}`)
  expect(await screen.findByText(/^This chat is only in the memory of solumd, until you end it or Solum stops\./)).toBeTruthy()
  fireEvent.click(box('Use my memory and records'))
  await press('Send message')
  await answered()
  expect(bar()).toBeNull()
  expect(await titles()).toEqual(['A saved one'])
  // Another chat meanwhile. This one is still there, in the list and apart from the saved ones.
  await press('New chat')
  expect(box('Incognito').checked).toBe(false)
  await press('Chats')
  expect(await screen.findByRole('heading', { name: 'Incognito, not saved' })).toBeTruthy()
  await click(await screen.findByRole('button', { name: new RegExp(`^The ${SECRET}`) }))
  await answered()
  await press('End and discard')
  await press('Discard')
  expect(await screen.findByText('Discarded: Chats: 1 · Messages with their answers: 1 · Files: 0')).toBeTruthy()
  expect((await solumd<{ incognito: Bootstrap['incognito'] }>('incognito')).incognito.chats).toEqual([])
  expect(stored.join()).not.toContain('heron')
}, 20_000)

it('sends nothing to a program that keeps a history of its own, and says so before', async () => {
  await solumd('settings', 'PATCH', { models: { defaultProvider: 'grok' } })
  await open()
  type(`The ${SECRET}`)
  const sending = () => screen.getByRole<HTMLButtonElement>('button', { name: 'Send message' }).disabled
  expect(sending()).toBe(false)
  fireEvent.click(box('Incognito'))
  expect(await screen.findByText('Grok can keep a history of its own, and Solum cannot switch that off, so it gets nothing in incognito. Choose another model.')).toBeTruthy()
  expect(sending()).toBe(true)
}, 20_000)

it('never lets text that was written in incognito into a saved chat or into the draft', async () => {
  await open()
  await send('A saved one')
  await answered()
  await press('New chat')
  fireEvent.click(box('Incognito'))
  type(`The ${SECRET}`)
  await press('New chat')
  expect([box('Incognito').checked, field().value]).toEqual([true, `The ${SECRET}`])
  await press('Chats')
  await click(await screen.findByRole('button', { name: /^A saved one/ }))
  expect(await screen.findByText(/^This chat is saved, so it cannot go on in incognito\./)).toBeTruthy()
  expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Send message' }).disabled).toBe(true)
  expect(stored.join()).not.toContain('heron')
}, 20_000)

it('holds an attached file only for the chat that it was attached for', async () => {
  await open()
  fireEvent.click(box('Incognito'))
  const attach = (name: string) => act(async () => { fireEvent.change(document.querySelector('input[type=file]')!, { target: { files: [new File(['a'], name)] } }) })
  const held = async () => (await solumd<{ incognito: Bootstrap['incognito'] }>('incognito')).incognito.holds.files
  await attach('plan.txt')
  await screen.findByRole('button', { name: 'Remove plan.txt' })
  expect(await held()).toBe(1)
  fireEvent.click(box('Incognito'))
  expect(await screen.findByText(/^Files stay with the kind of chat/)).toBeTruthy()
  expect(screen.queryByRole('button', { name: 'Remove plan.txt' })).toBeNull()
  await waitFor(async () => expect(await held()).toBe(0))
}, 20_000)

it('follows another window into a session and out of it, also with an answer on its way', async () => {
  await open()
  await send('A saved one')
  await answered()
  const { incognito } = await solumd<{ incognito: Bootstrap['incognito'] }>('incognito', 'PUT', { reads: false })
  await refocus()
  await waitFor(() => expect(bar()).toBeTruthy())
  expect(screen.getByText(/^This chat is saved, so it cannot go on in incognito\./)).toBeTruthy()
  await act(async () => { fireEvent.click(screen.getAllByRole('button', { name: 'New chat' })[0]!) })
  expect([box('Use my memory and records').checked, box('Use my memory and records').disabled]).toEqual([false, true])
  writeFileSync(join(bin, 'hold'), '')
  await send(`Slow ${SECRET}`)
  await vi.waitFor(() => { if (!existsSync(join(bin, 'asked')) || !readFileSync(join(bin, 'asked'), 'utf8').includes('heron')) throw new Error('not yet') }, { timeout: 5000 })
  await solumd('incognito', 'DELETE', { mark: incognito.mark })
  await refocus()
  await waitFor(() => expect(bar()).toBeNull())
  await waitFor(() => expect(field().disabled).toBe(false))
  expect([field().value, await titles()]).toEqual(['', ['A saved one']])
  expect(stored.join()).not.toContain('heron')
}, 20_000)

it('is switched in Settings, which say what is kept, and asks before it ends', async () => {
  await open()
  await press('Refresh workspace')
  fireEvent.keyDown(document.body, { key: ',', metaKey: true })
  if (!screen.queryByRole('tab', { name: 'Privacy & Security' })) fireEvent.keyDown(document.body, { key: ',', ctrlKey: true })
  await click(await screen.findByRole('tab', { name: 'Privacy & Security' }))
  const all = () => screen.getByRole('switch', { name: 'Incognito for all of Solum' }), reads = () => screen.getByRole('switch', { name: 'Answers may use my memory and records' })
  expect(screen.getByText(/^Kept: what you save yourself, such as records/)).toBeTruthy()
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
