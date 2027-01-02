// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { spawn, type ChildProcess } from 'node:child_process'
import { once } from 'node:events'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer as createHttpServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { freePort } from '../../../scripts/testing/free-port.mjs'
import { apiOf, showWorkspace, type Api, type Bootstrap, type OwnJobSettings } from './api'
import { ChatAnswer } from './components/ChatAnswer'
import { SchedulerView } from './components/SchedulerView'
import { initializeI18n } from './i18n'
import { describeSchedule, readSchedule, writeSchedule } from './schedule'
import { WorkspaceApi } from './workspace'
import { runnable } from '../../../scripts/testing/stand-in.mjs'
import { surroundings } from '../../../scripts/testing/stoppable.mjs';

// The app's own code against the real solumd, with a program that stands in for a model.
let dir: string, bin: string, daemon: ChildProcess, api: Api, data: Bootstrap
const network = globalThis.fetch

beforeEach(async () => {
  localStorage.clear()
  act(() => initializeI18n().setPreference('en'))
  HTMLDialogElement.prototype.showModal = function () { this.open = true }
  HTMLDialogElement.prototype.close = function () { this.open = false }
  dir = mkdtempSync(join(tmpdir(), 'solum-own-app-')); bin = join(dir, 'bin')
  mkdirSync(bin)
  writeFileSync(join(bin, 'claude'), `#!${process.execPath}
    const fs = require("node:fs");
    fs.appendFileSync(${JSON.stringify(join(bin, 'asked'))}, fs.readFileSync(0, "utf8") + "\\n");
    console.log(JSON.stringify({ type: "result", is_error: false, result: "Have a good day." }));`)
  runnable(join(bin, 'claude'))
  const port = await freePort()
  let log = ''
  daemon = spawn(process.execPath, ['--no-warnings', '--import', 'tsx', 'src/server.ts'], {
    cwd: join(import.meta.dirname, '../../../packages/daemon'), stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...surroundings, PATH: bin, HOME: dir, USERPROFILE: dir, TMPDIR: dir, TEMP: dir, TZ: 'Europe/Stockholm', SOLUM_WORKSPACE_DIR: join(dir, 'workspace'), SOLUM_PORT: String(port), OLLAMA_HOST: '127.0.0.1:1' },
  })
  for (const stream of [daemon.stdout!, daemon.stderr!]) stream.on('data', part => { log += part })
  await vi.waitFor(() => { if (!log.includes('listening on')) throw new Error('solumd is not ready: ' + log) }, { timeout: 15_000, interval: 50 })
  vi.stubGlobal('fetch', (path: string, init?: RequestInit) => network(`http://127.0.0.1:${port}${path}`, { ...init, signal: undefined }))
  data = await (await fetch('/api/bootstrap')).json() as Bootstrap
  showWorkspace(data.workspaceKey)
  api = apiOf(data.workspaceKey)
}, 20_000)
afterEach(async () => {
  cleanup(); showWorkspace(undefined); vi.restoreAllMocks()
  const gone = once(daemon, 'exit')
  daemon.kill('SIGKILL'); await gone
  vi.unstubAllGlobals()
  rmSync(dir, { recursive: true, force: true })
})

function show() {
  let latest = 0
  // As in the app: what was asked for earlier and comes later is not taken.
  const refresh = async () => { const mine = ++latest, state = await api.bootstrap(); if (mine === latest) { data = state; view.rerender(ui()) } }
  const ui = () => <WorkspaceApi value={api}><SchedulerView data={data} refresh={refresh}/></WorkspaceApi>
  const view = render(ui())
}
const wish = (more: Partial<OwnJobSettings> = {}): OwnJobSettings => ({
  name: 'Plan of the day', prompt: 'Sort my plans for today.', modelId: 'claude', onDevice: false, schedule: '0 8 * * *', timeZone: 'Asia/Seoul', reads: { records: true, memory: false }, result: { note: true, notice: true }, ...more,
})
const asked = () => existsSync(join(bin, 'asked')) ? readFileSync(join(bin, 'asked'), 'utf8') : ''
const type = (name: string, value: string) => fireEvent.change(screen.getByLabelText(name), { target: { value } })
const section = () => screen.getByRole('region', { name: 'Your own jobs' })
const press = (name: string, within_: HTMLElement = document.body) => fireEvent.click(within(within_).getByRole('button', { name }))

it('makes, runs, changes, pauses and deletes a job of the user', async () => {
  show()
  expect(within(section()).getByText(/runs by itself at the times that you choose/)).toBeTruthy()
  press('New job')
  expect(document.activeElement).toBe(screen.getByLabelText('Name'))
  const save = screen.getByRole('button', { name: 'Save this job' }) as HTMLButtonElement
  expect(save.disabled).toBe(true)
  type('Name', 'Morning'); type('What to do each time', 'One kind sentence.'); type('Model', 'claude'); type('Time zone', 'Asia/Seoul')
  fireEvent.click(screen.getByLabelText('A notice at the bell'))
  fireEvent.click(screen.getByLabelText('A new note in One DB'))
  // Nowhere to put the answer.
  expect(await screen.findByText('Choose where the answer goes.')).toBeTruthy()
  expect(save.disabled).toBe(true)
  fireEvent.click(screen.getByLabelText('A new note in One DB'))
  const shown = await screen.findByRole('group', { name: 'What is saved' })
  expect(within(shown).getByText('Every day at 8:00 AM')).toBeTruthy()
  expect(within(shown).getByText('Asia/Seoul')).toBeTruthy()
  expect(shown.querySelectorAll('time')).toHaveLength(3)
  for (const time of shown.querySelectorAll('time')) expect(time.textContent).toMatch(/8:00\sAM$/)
  await waitFor(() => expect(save.disabled).toBe(false))
  expect(await api.ownJobs()).toEqual([])
  fireEvent.click(save)

  const job = await screen.findByRole('article', { name: 'Morning' })
  await within(job).findByText('One kind sentence.')
  expect(screen.queryByRole('dialog')).toBeNull()
  // Not a second time in the table of the others.
  expect(screen.getAllByRole('switch', { name: 'Enable Morning' })).toHaveLength(1)
  await waitFor(() => expect((within(job).getByRole('button', { name: 'Run Now' }) as HTMLButtonElement).disabled).toBe(false))
  press('Run Now', job)
  await within(job).findByText(/^Last run: /, undefined, { timeout: 10_000 })
  expect(asked()).toContain('One kind sentence.')
  press('Past runs', job)
  fireEvent.click(await screen.findByRole('button', { name: /^What the run from .* did$/ }))
  // Its answer first, and how that came about only behind "Details".
  const ran = within(await screen.findByRole('dialog', { name: 'What this run did' }))
  expect((await ran.findByText('Have a good day.')).closest('details')).toBeNull()
  expect(ran.getByText('Details').closest('details')!.open).toBe(false)
  for (const close of screen.getAllByRole('button', { name: 'Close' }).reverse()) fireEvent.click(close)

  press('Edit', job)
  type('Runs', 'workdays'); type('Time', '07:30')
  await waitFor(() => expect(within(screen.getByRole('group', { name: 'What is saved' })).getByText('Monday to Friday at 7:30 AM')).toBeTruthy())
  const change = screen.getByRole('button', { name: 'Save' }) as HTMLButtonElement
  await waitFor(() => expect(change.disabled).toBe(false))
  fireEvent.click(change)
  // In the job itself: the window for the change, which is still open for a moment, says it too.
  await within(job).findByText('Monday to Friday at 7:30 AM')
  expect(await api.ownJobs()).toMatchObject([{ schedule: '30 7 * * 1-5', version: 2, result: { note: true, notice: false } }])

  fireEvent.click(screen.getByRole('switch', { name: 'Enable Morning' }))
  await waitFor(() => expect(data.jobs.find(({ type }) => type === 'own')!.enabled).toBe(false))
  await waitFor(() => expect((within(section()).getByRole('button', { name: 'Delete' }) as HTMLButtonElement).disabled).toBe(false))
  press('Delete', section())
  press('Delete', screen.getByRole('group', { name: 'Delete Morning' }))
  await waitFor(() => expect(screen.queryByRole('article', { name: 'Morning' })).toBeNull())
  expect(await api.ownJobs()).toEqual([])
}, 40_000)

it('says with each run of a job in its history why it was not on time', async () => {
  const job = wish()
  await api.saveOwnJob(await api.previewOwnJob(job))
  const [{ id }] = await api.ownJobs()
  data = await api.bootstrap()
  const run = { id: 'one', jobId: id, jobName: job.name, jobType: 'own' as const, owner: 'solum_daemon' as const, startedAt: '2026-12-01T09:00:00Z', finishedAt: '2026-12-01T09:00:05Z', status: 'ok' as const, summary: 'claude answered with 10 characters.', metrics: {}, steps: 1 }
  vi.spyOn(api, 'jobRuns').mockResolvedValue({ runs: [{ ...run, late: { due: '2026-12-01T08:00:00Z', missed: 2, why: 'started', until: '2026-12-01T09:00:00Z' } }, { ...run, id: 'two' }] })
  show()
  await screen.findByText(job.prompt)
  press('Past runs', screen.getByRole('article', { name: job.name }))
  expect(await screen.findAllByText('claude answered with 10 characters.')).toHaveLength(2)
  expect(screen.getAllByText(/^Not on time\. Planned for .* Solum was not started until .* Earlier times without a run: 2\./)).toHaveLength(1)
})

const answer = (job: OwnJobSettings, pickChat = false) => ({ reply: 'This is the job as Solum would save it. Nothing is saved before your yes.', modelUsed: 'claude', context: [], tools: [{ server: 'Solum', tool: 'plan_job', input: {}, outcome: 'answered' as const, text: '', jobProposal: { id: 'one', job, ...(pickChat && { pickChat: true as const }) } }] })
const chat = (job: OwnJobSettings, more: object = {}, pickChat = false) => render(<WorkspaceApi value={api}><ChatAnswer answer={answer(job, pickChat)} modelName={id => id} models={data.models} {...more}/></WorkspaceApi>)

it('shows a proposed job with everything that it does, saves it by the button alone, and only once', async () => {
  const view = chat(wish())
  const card = screen.getByRole('region', { name: 'Proposed job' })
  await waitFor(() => expect(card.querySelectorAll('time')).toHaveLength(3))
  for (const text of ['Sort my plans for today.', 'Every day at 8:00 AM', 'Asia/Seoul', 'A new note in One DB', 'A notice at the bell']) expect(within(card).getByText(text)).toBeTruthy()
  expect(within(card).getByText(/runs only while this computer is awake/)).toBeTruthy()
  expect(await api.ownJobs()).toEqual([])
  press('Save this job', card)
  await within(card).findByText('Change, pause or delete it in the Scheduler.')
  expect(await api.ownJobs()).toMatchObject([{ proposalId: 'one', name: 'Plan of the day' }])
  view.unmount()
  chat(wish())
  await screen.findByText('Change, pause or delete it in the Scheduler.')
  expect(screen.queryByRole('button', { name: 'Save this job' })).toBeNull()
}, 20_000)

it('saves nothing by a yes to what has changed since, and shows it again', async () => {
  chat(wish())
  const card = screen.getByRole('region', { name: 'Proposed job' }), button = within(card).getByRole('button', { name: 'Save this job' }) as HTMLButtonElement
  await waitFor(() => expect(button.disabled).toBe(false))
  // The preview of before a time that has passed, or of another zone.
  const real = api.saveOwnJob
  vi.spyOn(api, 'saveOwnJob').mockImplementationOnce((preview, as) => real({ ...preview, yes: '0'.repeat(64) }, as))
  fireEvent.click(button)
  expect((await within(card).findByRole('alert')).textContent).toMatch(/^Stale yes/)
  expect(await api.ownJobs()).toEqual([])
}, 20_000)

it('says why a proposed time cannot be any more, and lets the user change the job first', async () => {
  chat(wish({ schedule: '@once 2020-01-01T08:00' }))
  const card = screen.getByRole('region', { name: 'Proposed job' })
  expect((await within(card).findByRole('alert')).textContent).toBe('That time is over or never comes. Choose another one.')
  expect((within(card).getByRole('button', { name: 'Save this job' }) as HTMLButtonElement).disabled).toBe(true)
  press('Change it first', card)
  const form = screen.getByRole('dialog')
  fireEvent.change(within(form).getByLabelText('Date'), { target: { value: '2099-01-01' } })
  const save = within(form).getByRole('button', { name: 'Save this job' }) as HTMLButtonElement
  await waitFor(() => expect(save.disabled).toBe(false))
  fireEvent.click(save)
  await waitFor(async () => expect(await api.ownJobs()).toMatchObject([{ proposalId: 'one', schedule: '@once 2099-01-01T08:00' }]))
}, 20_000)

/** A messenger with one chat, as BlueBubbles Server has it. Nothing is ever written there by the other side. */
async function messenger(use: (sent: string[]) => Promise<void>) {
  const sent: string[] = [], server = createHttpServer((req, res) => {
    let raw = ''
    req.on('data', part => { raw += part }).on('end', () => {
      if (req.url!.startsWith('/api/v1/message/text')) sent.push(JSON.parse(raw).message)
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ status: 200, data: req.url!.startsWith('/api/v1/chat/query') ? [{ guid: 'iMessage;-;me@example.com', displayName: '', participants: [{ address: 'me@example.com' }] }] : [] }))
    })
  }).listen(0, '127.0.0.1')
  await once(server, 'listening')
  try {
    const reply = await fetch('/api/channels/imessage', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Solum-Workspace': data.workspaceKey }, body: JSON.stringify({ url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, password: 'made up', chat: 'iMessage;-;me@example.com', people: ['me@example.com'] }) })
    expect(reply.status).toBe(200)
    await use(sent)
  } finally { server.closeAllConnections(); server.close() }
}

it('makes a job that waits for an event, ends by itself and writes to a chat, and shows all of that', () => messenger(async sent => {
  const day = (hours: number) => new Date(Date.now() + hours * 3_600_000).toISOString()
  await fetch('/api/records', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Solum-Workspace': data.workspaceKey }, body: JSON.stringify({ type: 'event', title: 'Weekly meeting', startAt: day(1), endAt: day(2) }) })
  show()
  press('New job')
  type('Name', 'After the meeting'); type('What to do each time', 'Write down my next steps.'); type('Model', 'claude'); type('Runs', 'event')
  expect((screen.getByLabelText('What happens') as HTMLSelectElement).selectedOptions[0].textContent).toBe('When an event has ended')
  expect(screen.getByText(/One for whole days does not count/)).toBeTruthy()
  type('Only when the title has', 'weekly'); type('How often', '60'); type('Last day', '2099-01-31'); type('How many times', '5'); type('When this is true', 'the project is over')
  const pick = await screen.findByLabelText('A chat in a messenger')
  fireEvent.change(pick, { target: { value: (await api.ownJobPlaces()).chats[0].id } })
  fireEvent.click(screen.getByLabelText('A notice at the bell'))
  const shown = await screen.findByRole('group', { name: 'What is saved' })
  await within(shown).findByText('iMessage · me@example.com · Read there by: me@example.com')
  for (const text of ['When an event has ended · Only with “weekly” in the title', 'At most once an hour. What comes in between is one run.', 'After Jan 31, 2099', 'Number of times: 5', 'When the model says that this is true: the project is over', 'What has happened: title, times, place and text']) expect(within(shown).getByText(text), text).toBeTruthy()
  expect(shown.querySelectorAll('time')).toHaveLength(1)
  expect(within(shown).getByText(/not sent later/)).toBeTruthy()
  const save = screen.getByRole('button', { name: 'Save this job' }) as HTMLButtonElement
  await waitFor(() => expect(save.disabled).toBe(false))
  fireEvent.click(save)
  const job = await screen.findByRole('article', { name: 'After the meeting' })
  await within(job).findByText(/^iMessage · me@example\.com/)
  expect(await api.ownJobs()).toMatchObject([{ schedule: '@event-ended', event: { about: 'weekly', everyMinutes: 60 }, stop: { until: '2099-01-31', runs: 5, when: 'the project is over' }, result: { note: true, notice: false, chat: expect.any(String) } }])
  press('Run Now', job)
  await within(job).findByText(/^Last run: /, undefined, { timeout: 10_000 })
  expect(sent).toEqual(['Have a good day.'])
  // Back to a time, nothing of the event stays.
  press('Edit', job)
  type('Runs', 'once')
  expect(screen.queryByLabelText('Last day')).toBeNull()
  await waitFor(() => expect((screen.getByRole('button', { name: 'Save' }) as HTMLButtonElement).disabled).toBe(false))
  press('Save')
  await waitFor(async () => expect((await api.ownJobs())[0]).toMatchObject({ version: 2, schedule: expect.stringMatching(/^@once /) }))
  expect((await api.ownJobs())[0]).not.toHaveProperty('event')
  expect((await api.ownJobs())[0]).not.toHaveProperty('stop')
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
}), 40_000)

it('shows a proposed watch in words before the yes, and lets the user change it first', async () => {
  const view = chat(wish({ watch: true }))
  const card = screen.getByRole('region', { name: 'Proposed job' })
  await waitFor(() => expect(card.querySelectorAll('time')).toHaveLength(3))
  expect(within(card).getByText('Only when there is something new. A run that finds nothing new stays silent.')).toBeTruthy()
  press('Change it first', card)
  const form = screen.getByRole('dialog')
  const box = within(form).getByLabelText('Only tell me when something changes') as HTMLInputElement
  expect(box.checked).toBe(true)
  fireEvent.click(box)
  await waitFor(() => expect(within(screen.getByRole('group', { name: 'What is saved' })).getByText('Every time it runs, whether or not anything has changed.')).toBeTruthy())
  const save = within(form).getByRole('button', { name: 'Save this job' }) as HTMLButtonElement
  await waitFor(() => expect(save.disabled).toBe(false))
  fireEvent.click(save)
  await waitFor(async () => expect(await api.ownJobs()).toMatchObject([{ proposalId: 'one' }]))
  expect((await api.ownJobs())[0]).not.toHaveProperty('watch')
  view.unmount()
}, 20_000)

it('says in words whether a job is a watch, and lets the user change it', async () => {
  const job = wish({ watch: true })
  await api.saveOwnJob(await api.previewOwnJob(job))
  data = await api.bootstrap()
  show()
  const card = await screen.findByRole('article', { name: job.name })
  await within(card).findByText('Only when there is something new. A run that finds nothing new stays silent.')
  press('Edit', card)
  const form = screen.getByRole('dialog')
  const box = within(form).getByLabelText('Only tell me when something changes') as HTMLInputElement
  expect(box.checked).toBe(true)
  fireEvent.click(box)
  await waitFor(() => expect(within(screen.getByRole('group', { name: 'What is saved' })).getByText('Every time it runs, whether or not anything has changed.')).toBeTruthy())
  const save = within(form).getByRole('button', { name: 'Save' }) as HTMLButtonElement
  await waitFor(() => expect(save.disabled).toBe(false))
  fireEvent.click(save)
  await waitFor(async () => expect((await api.ownJobs())[0]).not.toHaveProperty('watch'))
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  await within(card).findByText('Every time it runs, whether or not anything has changed.')
}, 30_000)

it('tells a watch that has looked many times since yesterday with nothing new', async () => {
  await api.saveOwnJob(await api.previewOwnJob(wish({ watch: true })))
  await api.saveOwnJob(await api.previewOwnJob(wish({ name: 'Hourly', prompt: 'Watch it every hour.', schedule: '0 * * * *', watch: true })))
  data = await api.bootstrap()
  const [daily, hourly] = await api.ownJobs()
  vi.spyOn(api, 'ownJobs').mockResolvedValue([{ ...daily!, silentRuns: 24 }, { ...hourly!, silentRuns: 1 }])
  show()
  const day = await screen.findByRole('article', { name: 'Plan of the day' })
  expect(await within(day).findByText('Looked 24 times since yesterday, nothing new.')).toBeTruthy()
  expect(await within(screen.getByRole('article', { name: 'Hourly' })).findByText('Looked once since yesterday, nothing new.')).toBeTruthy()
}, 30_000)

it('says why a job has ended, and switches it on only when that makes sense', async () => {
  await api.saveOwnJob(await api.previewOwnJob(wish({ stop: { runs: 1 } })))
  data = await api.bootstrap()
  const [job] = await api.ownJobs(), jobs = data.jobs.map(one => one.type === 'own' ? { ...one, enabled: false } : one)
  data = { ...data, jobs }
  const own = vi.spyOn(api, 'ownJobs').mockResolvedValue([{ ...job, answers: 1, ended: 'runs' }])
  show()
  expect(await screen.findByText(/^It has ended: it has run as many times as you wanted\./)).toBeTruthy()
  expect(screen.getByText('Number of times: 1, 1 so far')).toBeTruthy()
  own.mockRestore()
}, 20_000)

it('lets the user pick the chat of a proposed job, and saves nothing before that', () => messenger(async () => {
  const job = wish({ result: { note: false, notice: false } }), view = chat(job, {}, true)
  const card = screen.getByRole('region', { name: 'Proposed job' }), button = () => within(card).getByRole('button', { name: 'Save this job' }) as HTMLButtonElement
  const pick = await within(card).findByLabelText('A chat in a messenger') as HTMLSelectElement
  expect([...pick.options].map(({ textContent }) => textContent)).toEqual(['Choose the chat', 'iMessage · me@example.com'])
  expect(button().disabled).toBe(true)
  fireEvent.change(pick, { target: { value: pick.options[1].value } })
  await waitFor(() => expect(button().disabled).toBe(false))
  expect(within(card).getByText('iMessage · me@example.com · Read there by: me@example.com')).toBeTruthy()
  fireEvent.click(button())
  await within(card).findByText('Change, pause or delete it in the Scheduler.')
  expect(await api.ownJobs()).toMatchObject([{ result: { note: false, notice: false, chat: pick.options[1]?.value ?? expect.any(String) } }])
  view.unmount()
}), 30_000)

it('only points to Home where the conversation is shown small', () => {
  const home = vi.fn()
  chat(wish(), { onReviewHome: home })
  expect(screen.queryByRole('button', { name: 'Save this job' })).toBeNull()
  press('Look at it in Home')
  expect(home).toHaveBeenCalled()
})

it('reads and writes a single time and the days of the week', () => {
  const t = (key: string, params: Record<string, string | number> = {}) => key.replace(/\{(\w+)\}/g, (_, name: string) => String(params[name]))
  for (const schedule of ['@once 2099-01-01T08:00', '30 7 * * 1-5', '@event-begins', '@page-changed']) expect(writeSchedule(readSchedule(schedule))).toBe(schedule)
  expect(describeSchedule('@once 2099-01-01T08:00', 'en', t)).toMatch(/^Once, on Jan 1, 2099, 8:00\sAM$/)
})
