// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { spawn, type ChildProcess } from 'node:child_process'
import { once } from 'node:events'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, type AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { api as anyApi, apiOf, showWorkspace, type Api } from './api'
import App from './App'
import { NativeQuickCaptureWindow } from './components/NativeQuickCaptureWindow'
import { initializeI18n } from './i18n'

// The app's own code against the real solumd, over a made-up database that this test damages.
let dir: string, workspace: string, backups: string, port: number, daemon: ChildProcess|undefined, log: string
const network = globalThis.fetch

async function start() {
  log = ''
  daemon = spawn(process.execPath, ['--no-warnings', '--import', 'tsx', 'src/server.ts'], {
    cwd: join(import.meta.dirname, '../../../packages/daemon'), stdio: ['ignore', 'pipe', 'pipe'],
    env: { PATH: join(dir, 'bin'), HOME: dir, USERPROFILE: dir, TMPDIR: dir, SOLUM_WORKSPACE_DIR: workspace, SOLUM_PORT: String(port), OLLAMA_HOST: '127.0.0.1:1' },
  })
  for (const stream of [daemon.stdout!, daemon.stderr!]) stream.on('data', part => { log += part })
  await vi.waitFor(() => { if (!log.includes('listening on')) throw new Error('solumd is not ready: ' + log) }, { timeout: 15_000, interval: 50 })
}
/** Its exit code. */
async function stop(signal: NodeJS.Signals = 'SIGTERM') {
  if (!daemon) return
  const gone = once(daemon, 'exit')
  daemon.kill(signal)
  const [code] = await gone
  daemon = undefined
  return code as number|null
}
/** An intact header and a page that is garbage, as a bad disk leaves it. */
function damage(folder: string) {
  const file = join(folder, 'solum.db'), bytes = readFileSync(file)
  bytes.fill(0xff, 4096, 8192)
  writeFileSync(file, bytes)
  return bytes
}
const sent: string[] = []
async function opened(): Promise<Api> {
  const { workspaceKey } = await anyApi.bootstrap()
  showWorkspace(workspaceKey)
  return apiOf(workspaceKey)
}
const damagedFolder = () => readdirSync(workspace).find(name => name.startsWith('damaged-'))!

beforeEach(async () => {
  localStorage.clear()
  act(() => initializeI18n().setPreference('en'))
  HTMLDialogElement.prototype.showModal = function () { this.open = true }
  HTMLDialogElement.prototype.close = function () { this.open = false }
  window.matchMedia = vi.fn(() => Object.assign(new EventTarget(), { matches: false })) as unknown as typeof window.matchMedia
  dir = mkdtempSync(join(tmpdir(), 'solum-recovery-app-')); workspace = join(dir, 'workspace'); backups = join(dir, 'backups')
  mkdirSync(join(dir, 'bin')); mkdirSync(backups)
  const free = createServer().listen(0, '127.0.0.1')
  await once(free, 'listening')
  port = (free.address() as AddressInfo).port
  await new Promise(done => free.close(done))
  sent.length = 0
  vi.stubGlobal('fetch', (path: string, init?: RequestInit) => { if (init?.method && init.method !== 'GET') sent.push(init.method + ' ' + path); return network(`http://127.0.0.1:${port}${path}`, { ...init, signal: undefined }) })
  await start()
}, 20_000)
afterEach(async () => {
  cleanup(); showWorkspace(undefined)
  await stop('SIGKILL')
  vi.unstubAllGlobals()
  rmSync(dir, { recursive: true, force: true })
})

const words = 'correct horse battery staple'
const note = (api: Api, title: string) => api.create({ type: 'note', title, body: 'x', provenance: 'user_direct' })
const titles = async () => (await anyApi.bootstrap()).records.map(record => record.title).filter(title => ['Kept', 'Since', 'After the newest'].includes(title))
const button = (name: string|RegExp) => screen.getByRole<HTMLButtonElement>('button', { name })
/** Until what was pressed has ended. solumd checks and copies a backup meanwhile. */
const slow = { timeout: 15_000 }
/** A workspace with a backup, and a note that came after it. */
async function workspaceWithBackup(more: { encrypted?: boolean; folder?: string } = {}) {
  const api = await opened()
  await api.updateSettings({ advanced: { backupDir: more.folder ?? backups }, general: { onboardingCompleted: true } })
  await note(api, 'Kept')
  if (more.encrypted) await api.encryptBackups(words)
  const { backup } = await api.createBackup(more.encrypted ? (await api.backups()).encryption : undefined)
  await note(api, 'Since')
  return { api, backup }
}
async function show() {
  await start()
  sent.length = 0
  render(<App/>)
  await screen.findByRole('heading', { name: 'Solum found a damaged database' }, slow)
}

it('stands in for the app while solumd waits, and restores the encrypted backup only after a yes with its passphrase', async () => {
  const { backup } = await workspaceWithBackup({ encrypted: true })
  expect(await stop()).toBe(0)
  const damaged = damage(workspace)
  await show()
  const page = screen.getByRole('main')
  expect(document.activeElement).toBe(screen.getByRole('heading', { level: 1 }))
  expect(page.textContent).toContain('needs its passphrase, so Solum cannot restore it by itself')
  expect(page.textContent).toContain(`is kept in the folder ${damagedFolder()} of your workspace ${workspace}. Solum does not delete it. It was last changed on`)
  const list = await screen.findByRole('list', { name: 'Backups' })
  expect(list.textContent).toMatch(/\d:\d\d.*Yours.*Encrypted\. Only its passphrase shows what is in it\. Size: [\d.]+ \wB/)
  expect(list.textContent).not.toContain('Of another workspace')
  expect(screen.queryByText('Refresh workspace')).toBeNull()

  // The keyboard comes to the question and not to its yes, and goes back to where it was.
  const ask = button('Restore ' + backup.name)
  ask.focus(); fireEvent.click(ask)
  const question = screen.getByRole('group', { name: 'Restore this backup?' })
  expect(document.activeElement).toBe(question)
  expect(question.textContent).toMatch(/as it was in the backup from .*What came after that, up to .*, is missing\..*Files, recordings and memory pages of now are set aside.*Messengers, MCP servers, jobs/)
  const yes = () => within(screen.getByRole('group')).getByRole<HTMLButtonElement>('button', { name: 'Restore this backup' })
  expect(yes().disabled).toBe(true)
  fireEvent.keyDown(question, { key: 'Escape' })
  await waitFor(() => expect(document.activeElement).toBe(button('Restore ' + backup.name)))
  expect(screen.queryByRole('group')).toBeNull()
  expect(sent).toEqual([])

  fireEvent.click(button('Restore ' + backup.name))
  const type = (value: string) => fireEvent.change(screen.getByLabelText('Passphrase of this backup'), { target: { value } })
  type('not the right one'); fireEvent.click(yes())
  expect((await screen.findByRole('alert', undefined, slow)).textContent).toBe('This passphrase does not open this backup. Nothing was changed.')
  await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('group')))
  type(words); fireEvent.click(yes())
  await screen.findByRole('button', { name: 'Refresh workspace' }, slow)
  expect(screen.queryByRole('heading', { name: 'Solum found a damaged database' })).toBeNull()
  await waitFor(() => expect(document.activeElement?.id).toBe('main-content'))
  expect(await titles()).toEqual(['Kept'])
  expect(readFileSync(join(workspace, damagedFolder(), 'solum.db'))).toEqual(damaged)
  // solumd went on in the same process, and it still ends as it should.
  expect(await stop()).toBe(0)
}, 60_000)

it('starts with an empty workspace only after a yes of its own, and says so until the user has read it', async () => {
  const { backup } = await workspaceWithBackup()
  await stop()
  damage(join(backups, backup.name))
  const damaged = damage(workspace)
  await show()
  expect(screen.getByRole('main').textContent).toContain('found no undamaged backup that is surely of this workspace')
  // The one that is listed is damaged, which solumd finds before it changes anything.
  fireEvent.click(await screen.findByRole('button', { name: 'Restore ' + backup.name }))
  fireEvent.click(button('Restore this backup'))
  expect((await screen.findByRole('alert', undefined, slow)).textContent).toMatch(/^This backup is damaged: /)
  fireEvent.click(within(screen.getByRole('group')).getByRole('button', { name: 'Cancel' }))

  sent.length = 0
  fireEvent.click(button('Start with an empty workspace…'))
  const question = screen.getByRole('group', { name: 'Start with an empty workspace?' })
  expect(question.textContent).toMatch(/All your records, chats and settings are missing then\..*Files and memory pages in your workspace folder stay/)
  fireEvent.click(within(question).getByRole('button', { name: 'Cancel' }))
  await waitFor(() => expect(document.activeElement).toBe(button('Start with an empty workspace…')))
  expect(sent).toEqual([])
  fireEvent.click(button('Start with an empty workspace…'))
  fireEvent.click(button('Start with an empty workspace'))
  const notice = () => screen.queryByRole('region', { name: 'Damaged database' })
  await waitFor(() => expect(notice()).not.toBeNull(), slow)
  expect(notice()!.textContent).toMatch(/started with an empty workspace\.You chose that\. Your records, chats and settings are not here\./)
  expect(notice()!.textContent).toContain(`in the folder ${damagedFolder()} of your workspace ${workspace}`)
  expect(await titles()).toEqual([])
  expect(readFileSync(join(workspace, damagedFolder(), 'solum.db'))).toEqual(damaged)

  // Not read yet, so it is there again after a restart.
  cleanup(); await stop(); await start()
  render(<App/>)
  await waitFor(() => expect(notice()).not.toBeNull(), slow)
  fireEvent.click(within(notice()!).getByRole('button', { name: 'Got it' }))
  await waitFor(() => expect(notice()).toBeNull(), slow)
  expect(document.activeElement?.id).toBe('main-content')
  cleanup(); await stop(); await start()
  expect((await anyApi.bootstrap()).databaseRecovery).toMatchObject({ outcome: 'empty', chosen: 'empty', seenAt: expect.any(String) })
  render(<App/>)
  await screen.findByRole('button', { name: 'Refresh workspace' }, slow)
  expect(notice()).toBeNull()
}, 60_000)

it('tells after a recovery without a question which backup it was, what is missing and what is off', async () => {
  const { api, backup } = await workspaceWithBackup()
  // On since before the next backup, and solumd cannot read that from a damaged database.
  await api.toggleJob('backup', true)
  await new Promise(done => setTimeout(done, 1100))
  const { backup: newest } = await api.createBackup()
  await note(api, 'After the newest')
  await stop(); damage(workspace); await start()
  expect(newest.name > backup.name).toBe(true)
  render(<App/>)
  const notice = await screen.findByRole('region', { name: 'Damaged database' }, slow)
  await waitFor(() => expect(notice.textContent).toMatch(/Jobs: .*Workspace Backup/), slow)
  const aside = readdirSync(workspace).find(name => name.startsWith('before-restore-'))!
  expect(notice.textContent).toMatch(/restored a backup\.Everything is as it was in the backup from .*What came after that, up to .*, is missing\./)
  for (const part of [`the folder ${damagedFolder()} of your workspace ${workspace}`, `memory pages from before are in the folder ${aside} there`, 'Off now: messengers, MCP servers', 'may be on again']) expect(notice.textContent).toContain(part)
  expect((await titles()).sort()).toEqual(['Kept', 'Since'])

  // An older notice of this window does not take a newer one away.
  const { databaseRecovery } = await anyApi.bootstrap()
  await expect((await opened()).seeRecovery('2020-01-01T00:00:00.000Z')).rejects.toMatchObject({ status: 409 })
  fireEvent.click(within(notice).getByRole('button', { name: 'Got it' }))
  await waitFor(() => expect(screen.queryByRole('region', { name: 'Damaged database' })).toBeNull(), slow)
  expect((await anyApi.bootstrap()).databaseRecovery).toEqual({ ...databaseRecovery, seenAt: expect.any(String) })
}, 60_000)

it('says why a chosen backup is not in place, and lets the user try again or take it back', async () => {
  const { backup } = await workspaceWithBackup({ encrypted: true })
  await stop(); damage(workspace); await show()
  const through = globalThis.fetch
  // The copy in the workspace goes bad between the check and the exchange.
  vi.stubGlobal('fetch', async (path: string, init?: RequestInit) => {
    if (path === '/api/recovery/go-on') {
      const copy = readdirSync(join(workspace, 'restore')).find(name => name.startsWith('ready-'))
      if (copy) writeFileSync(join(workspace, 'restore', copy, 'solum.db'), 'garbage')
    }
    return through(path, init)
  })
  fireEvent.click(await screen.findByRole('button', { name: 'Restore ' + backup.name }))
  fireEvent.change(screen.getByLabelText('Passphrase of this backup'), { target: { value: words } })
  fireEvent.click(button('Restore this backup'))
  const waits = await screen.findByRole('group', { name: 'Restore' }, slow)
  expect(waits.textContent).toMatch(/It is ready, but not in place yet\..*The last try did not work, and nothing was changed\. This backup is damaged/)
  await waitFor(() => expect(button('Try again').disabled).toBe(false))
  // While it waits there is no other choice, because the next start would put it in place first.
  expect(screen.queryByRole('button', { name: 'Start with an empty workspace…' })).toBeNull()
  await expect((await waitingApi()).chooseEmpty()).rejects.toMatchObject({ status: 409 })
  fireEvent.click(button('Cancel the restore'))
  expect(await screen.findByRole('button', { name: 'Start with an empty workspace…' }, slow)).toBeTruthy()
  expect(readdirSync(workspace)).not.toContain('solum.db')
}, 60_000)

/** What another window would use. */
async function waitingApi() {
  const { workspaceKey } = await (await network(`http://127.0.0.1:${port}/api/bootstrap`)).json() as { workspaceKey: string }
  return apiOf(workspaceKey)
}

it('goes on into the app when another window has chosen, and finds a disk that was connected late', async () => {
  const away = join(dir, 'unplugged')
  await workspaceWithBackup()
  await stop(); damage(workspace); renameSync(backups, away)
  await show()
  expect(screen.getByRole('main').textContent).toContain('The folder for backups is not there. If it is on another disk')
  expect((await screen.findByRole('alert')).textContent).toContain('The folder for backups is not there.')
  renameSync(away, backups)
  fireEvent.click(button('Look again'))
  expect((await screen.findByRole('list', { name: 'Backups' })).textContent).toContain('Records: ')
  expect(screen.queryByRole('alert')).toBeNull()

  fireEvent.click(button('Start with an empty workspace…'))
  const other = await waitingApi(), found = await other.backups(), [backup] = found.backups
  if (!backup || 'problem' in backup) throw new Error('no backup')
  await other.restoreBackup(found, backup)
  expect(await other.openAfterChoice()).toEqual({ open: true })
  // This window still shows its question. Its yes was for the damaged workspace and does nothing to the one that is open.
  fireEvent.click(button('Start with an empty workspace'))
  await screen.findByRole('button', { name: 'Refresh workspace' }, slow)
  expect(await titles()).toEqual(['Kept'])
}, 60_000)

it('says it in the language of the app, and in the window for quick capture too', async () => {
  await workspaceWithBackup({ encrypted: true })
  await stop(); damage(workspace); await start()
  act(() => initializeI18n().setPreference('ko'))
  render(<App/>)
  await screen.findByRole('heading', { name: '데이터베이스가 손상되었습니다' }, slow)
  await screen.findByRole('list', { name: '백업' })
  fireEvent.click(button('빈 작업 공간으로 시작…'))
  // Only names and paths are not Korean.
  expect(screen.getByRole('main').textContent!.replaceAll(workspace, '').replaceAll(backups, '')).not.toMatch(/\b(the|your|is|not|Backup|Restore)\b/i)
  cleanup()
  render(<NativeQuickCaptureWindow/>)
  expect((await screen.findByRole('alert')).textContent).toBe('데이터베이스가 손상되었습니다. Solum이 기본 창에서 선택을 기다리고 있습니다.')
}, 60_000)
