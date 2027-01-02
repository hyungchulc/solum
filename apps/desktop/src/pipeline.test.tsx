// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { execFileSync, spawn, type ChildProcess } from 'node:child_process'
import { once } from 'node:events'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { freePort } from '../../../scripts/testing/free-port.mjs'
import { apiOf, showWorkspace, type Api, type Bootstrap } from './api'
import { SchedulerView } from './components/SchedulerView'
import { initializeI18n } from './i18n'
import { layRows, pointer } from './rowPointer'
import { WorkspaceApi } from './workspace'
import { runnable } from '../../../scripts/testing/stand-in.mjs'
import { surroundings } from '../../../scripts/testing/stoppable.mjs';

// The app's own code against the real solumd, with a program that stands in for a model.
let dir: string, bin: string, daemon: ChildProcess, api: Api, data: Bootstrap
const network = globalThis.fetch
const NIGHTLY = 'nightly_maintenance'

beforeEach(async () => {
  localStorage.clear()
  act(() => initializeI18n().setPreference('en'))
  HTMLDialogElement.prototype.showModal = function () { this.open = true }
  HTMLDialogElement.prototype.close = function () { this.open = false }
  dir = mkdtempSync(join(tmpdir(), 'solum-pipeline-app-')); bin = join(dir, 'bin')
  mkdirSync(bin)
  writeFileSync(join(bin, 'claude'), `#!${process.execPath}
    const fs = require("node:fs"), dir = ${JSON.stringify(bin)};
    fs.appendFileSync(dir + "/asked", fs.readFileSync(0, "utf8") + "\\n");
    while (fs.existsSync(dir + "/hold")) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10);
    console.log(JSON.stringify({ type: "result", is_error: false, result: "Have a good day." }));`)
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
  data = await (await fetch('/api/bootstrap')).json() as Bootstrap
  showWorkspace(data.workspaceKey)
  api = apiOf(data.workspaceKey)
}, 20_000)
afterEach(async () => {
  cleanup(); showWorkspace(undefined); vi.restoreAllMocks()
  rmSync(join(bin, 'hold'), { force: true })
  const gone = once(daemon, 'exit')
  daemon.kill('SIGKILL'); await gone
  vi.unstubAllGlobals()
  // On Windows a stand-in that has just ended can hold its folder for a moment.
  rmSync(dir, { recursive: true, force: true, maxRetries: 10 })
})

it('keeps the nightly editor out of the first schedule and loads it from the job on request', async () => {
  const pipeline = vi.spyOn(api, 'pipeline')
  const history = vi.spyOn(api, 'jobRuns')
  render(<WorkspaceApi value={api}><SchedulerView data={data} refresh={async () => {}}/></WorkspaceApi>)
  const jobs = within(screen.getByRole('region', { name: 'All jobs' }))
  const button = jobs.getByRole('button', { name: 'Steps of Nightly Memory Maintenance' })
  expect(button.getAttribute('aria-expanded')).toBe('false')
  expect(pipeline).not.toHaveBeenCalled()
  expect(history).not.toHaveBeenCalled()
  expect(screen.queryByText('Offline retrieval benchmark')).toBeNull()
  // The three summary cards are the one place for the latest numbers, shown before any detail is opened.
  for (const name of ['Nightly Maintenance', 'Retrieval Eval', 'Answer Eval']) expect(screen.getByRole('heading', { name })).toBeTruthy()
  expect(screen.queryByRole('region', { name: 'Steps of Nightly Memory Maintenance' })).toBeNull()
  const row = within(button.closest('tr')!)
  row.getByText('Solum')
  row.getByText('Background service')
  row.getByText('Every day')
  row.getByText('2:00 AM')
  row.getByRole('button', { name: 'Change the schedule of Nightly Memory Maintenance' })
  row.getByRole('button', { name: 'Run Now' })
  fireEvent.click(button)
  await screen.findByRole('heading', { name: /Collect daily notes/ })
  expect(button.getAttribute('aria-expanded')).toBe('true')
  expect(pipeline).toHaveBeenCalledWith(NIGHTLY)
  fireEvent.click(button)
  expect(button.getAttribute('aria-expanded')).toBe('false')
  expect(screen.queryByRole('heading', { name: /Collect daily notes/ })).toBeNull()
  expect(data.runs).toHaveLength(0)
  fireEvent.click(screen.getByText('Evaluation & maintenance details'))
  await screen.findByText('Offline retrieval benchmark')
  expect(history).toHaveBeenCalled()
  // The opened details add history and reports only; the latest score is not repeated under the summary cards.
  expect(screen.getByRole('heading', { name: 'Score history' })).toBeTruthy()
  expect(screen.queryByText('Latest score:')).toBeNull()
  expect(screen.getAllByRole('heading', { name: 'Retrieval Eval' })).toHaveLength(1)
  expect(screen.getAllByRole('heading', { name: 'Answer Eval' })).toHaveLength(1)
})

async function show() {
  const refresh = async () => { data = await api.bootstrap(); view.rerender(ui()) }
  const ui = () => <WorkspaceApi value={api}><SchedulerView data={data} refresh={refresh}/></WorkspaceApi>
  const view = render(ui())
  fireEvent.click(screen.getByRole('button', { name: 'Steps of Nightly Memory Maintenance' }))
  await screen.findByRole('heading', { name: /Collect daily notes/ })
  return view
}
const names = () => screen.getAllByRole('button', { name: /^Move .* with the arrow keys/ }).map(item => item.getAttribute('aria-label')!.replace(/^Move (.*) with the arrow keys.*/, '$1'))
const card = (name: string) => screen.getByRole('switch', { name: 'Run ' + name }).closest('li')!
const stored = async () => (await api.pipeline(NIGHTLY)).pipeline
const DEFAULT = ['Remove old captures', 'Shrink old capture pictures', 'Remove the sound of old meetings', 'Empty the old trash', 'Collect daily notes', 'Leave out repeated lines', 'Propose highlights']
const spoken = () => screen.getAllByRole('status').map(item => item.textContent).join(' ')

it('shows what each step does, takes, gives and asks, before and after a run', async () => {
  // The first page of a new memory is no note of the user, and its lines are not read.
  await api.saveMemoryPage({ instance: data.memoryStatuses.find(({ kind }) => kind === data.activeMemorySystem)!.instance!, path: '05-daily/2026-01-02.md', content: '# 2026-01-02\n\n- Water the plants\n', seen: null })
  await show()
  expect(names()).toEqual(DEFAULT)
  const notes = within(card('Collect daily notes'))
  for (const text of [/^Reads the seven newest daily notes/, 'Daily notes of the memory in use', 'Lines for later steps, only while this runs', 'No model', 'This step has not run yet.']) expect(notes.getByText(text)).toBeTruthy()
  fireEvent.click(within(screen.getByRole('region', { name: 'Steps of Nightly Memory Maintenance' })).getByRole('button', { name: 'Run Now' }))
  await waitFor(() => expect(notes.getByText(/^Last run: /)).toBeTruthy())
  expect(notes.getByText('Done')).toBeTruthy()
  expect(notes.getByRole('list', { name: 'What it counted' }).textContent).toMatch(/Daily notes 2.*Lines read 1/)
  // Nothing was counted, so there is no number.
  const captures = within(card('Remove old captures'))
  expect(captures.queryByRole('list')).toBeNull(); expect(captures.getByText('Skipped')).toBeTruthy(); expect(captures.getByText(/^Skipped\. No number of days/)).toBeTruthy()
  fireEvent.click(notes.getByRole('button', { name: 'Log of Collect daily notes' }))
  const dialog = await screen.findByRole('dialog', { name: 'What this run did' })
  await waitFor(() => expect(within(dialog).getAllByRole('listitem').filter(item => item.parentElement!.tagName === 'OL').map(item => item.querySelector('strong')!.textContent)).toEqual(DEFAULT.map((name, index) => `${index + 1}. ${name}`)))
  fireEvent.click(within(dialog).getByRole('button', { name: 'Close' }))
  // The same from the list of runs.
  fireEvent.click(screen.getByRole('button', { name: /^Steps of the run from/, hidden: true }))
  expect(await within(await screen.findByRole('dialog')).findByText('1. Remove old captures')).toBeTruthy()
}, 30_000)

it('moves a step by drag and drop, by keys and by buttons, keeps the focus and says where it is', async () => {
  await show()
  layRows(() => card('Propose highlights').parentElement!)
  const save = vi.spyOn(api, 'savePipeline'), first = card('Remove old captures')
  // The packaged macOS window swallows HTML5 drags.
  expect(first.draggable).toBe(false)
  pointer('down', within(first).getByRole('heading'), 100, 20); pointer('move', window, 100, 330)
  expect([first.className.includes('opacity-70'), card('Empty the old trash').dataset.drop]).toEqual([true, 'before'])
  // Between two of them it is the lower one.
  pointer('move', window, 100, 395); expect(card('Collect daily notes').dataset.drop).toBe('before')
  pointer('move', window, 100, 370); expect([card('Collect daily notes').dataset.drop, card('Empty the old trash').dataset.drop]).toEqual([undefined, 'after'])
  expect(save).not.toHaveBeenCalled()
  pointer('up', window, 100, 370); pointer('up', window, 100, 370)
  await waitFor(() => expect(names().slice(0, 3)).toEqual(['Shrink old capture pictures', 'Remove the sound of old meetings', 'Empty the old trash']))
  expect([card('Empty the old trash').dataset.drop, card('Remove old captures').className.includes('opacity-70')]).toEqual([undefined, false])
  expect(save).toHaveBeenCalledOnce()
  expect(spoken()).toContain('Remove old captures is now number 4 of 7.')
  // Also to be seen, and nothing is there while there is nothing to say.
  expect(screen.getByText('Remove old captures is now number 4 of 7.').className).toBe('muted')

  const handle = () => screen.getByRole('button', { name: /^Move Remove old captures with/ })
  handle().focus(); fireEvent.keyDown(handle(), { key: 'ArrowUp' })
  await waitFor(() => expect(names()[2]).toBe('Remove old captures'))
  expect(document.activeElement).toBe(handle())
  const down = () => screen.getByRole('button', { name: 'Move Remove old captures down' })
  down().focus(); fireEvent.click(down())
  await waitFor(() => expect(names()[3]).toBe('Remove old captures'))
  expect(document.activeElement).toBe(down())
  const last = screen.getByRole('button', { name: 'Move Propose highlights down' })
  expect(last.getAttribute('aria-disabled')).toBe('true')
  fireEvent.click(last)
  await waitFor(() => expect(spoken()).toContain('Propose highlights is the last already.'))
  expect((await stored()).steps.map(({ kind }) => kind)).toEqual(['old_pictures', 'old_sound', 'old_trash', 'old_captures', 'collect_notes', 'leave_out_repeats', 'propose_highlights'])
  fireEvent.click(screen.getByRole('button', { name: 'Remove Empty the old trash' }))
  await waitFor(() => expect(names()).toHaveLength(6))
  expect(document.activeElement).toBe(handle())
}, 30_000)

it('saves nothing for a press, a control, or a drag that is cancelled, ends elsewhere or on itself', async () => {
  await show()
  layRows(() => card('Propose highlights').parentElement!)
  const save = vi.spyOn(api, 'savePipeline'), first = card('Remove old captures'), title = within(first).getByRole('heading')
  const marked = () => !!document.querySelector('[data-drop]'), escape = vi.fn()
  const lift = (from: Element = title, more = {}) => { pointer('down', from, 100, 20, more); pointer('move', window, 100, 370, more); return marked() }
  const end = () => { pointer('up', window, 100, 370); expect([marked(), first.className.includes('opacity-70')]).toEqual([false, false]) }
  pointer('down', title, 100, 20); pointer('move', window, 103, 20); expect(marked()).toBe(false); pointer('up', window, 103, 20)
  // The controls of a step stay what they are, and only the first button of a mouse drags.
  for (const control of [within(first).getByRole('switch'), within(first).getByRole('combobox'), within(first).getByRole('button', { name: /^Remove / })]) { expect(lift(control)).toBe(false); end() }
  expect(lift(title, { button: 2 })).toBe(false); end()

  window.addEventListener('keydown', escape)
  try {
    expect(lift()).toBe(true); fireEvent.keyDown(first, { key: 'Escape' }); expect([marked(), escape.mock.calls.length]).toEqual([false, 0]); end()
    fireEvent.keyDown(first, { key: 'Escape' }); expect(escape).toHaveBeenCalledOnce()
  } finally { window.removeEventListener('keydown', escape) }
  expect(lift()).toBe(true); pointer('cancel', window, 100, 370); end()
  expect(lift()).toBe(true); fireEvent.blur(window); end()
  // Let go where the window did not hear of it.
  expect(lift()).toBe(true); pointer('move', window, 100, 360, { buttons: 0 }); end()
  expect(lift()).toBe(true); pointer('move', window, 900, 370); expect(marked()).toBe(false); pointer('up', window, 900, 370); end()
  expect(lift()).toBe(true); pointer('up', window, 100, 60); end()
  // Where it is already, as the place before the next one.
  expect(lift()).toBe(true); pointer('up', window, 100, 110); end()
  expect(save).not.toHaveBeenCalled()
  expect([names(), (await stored()).version]).toEqual([DEFAULT, 1])
}, 30_000)

it('drags with a finger by the handle, scrolls with it elsewhere, and does not mind a second one', async () => {
  await show()
  layRows(() => card('Propose highlights').parentElement!)
  const save = vi.spyOn(api, 'savePipeline'), touch = { pointerType: 'touch', pointerId: 7 }, other = { pointerType: 'touch', pointerId: 8 }
  const marked = () => document.querySelector<HTMLElement>('[data-drop]')?.dataset.drop
  const handle = (name: string) => within(card(name)).getByRole('button', { name: /with the arrow keys/ })
  pointer('down', within(card('Remove old captures')).getByRole('heading'), 100, 20, touch); pointer('move', window, 100, 370, touch); expect(marked()).toBeUndefined()
  pointer('up', window, 100, 370, touch)
  pointer('down', handle('Remove old captures'), 20, 20, touch); pointer('move', window, 20, 370, touch); expect(marked()).toBe('after')
  pointer('down', handle('Propose highlights'), 20, 620, other); pointer('move', window, 20, 10, other); pointer('up', window, 20, 10, other); pointer('cancel', window, 20, 10, other)
  expect([marked(), save.mock.calls.length]).toEqual(['after', 0])
  // The page scrolls below a finger that stands still.
  document.elementFromPoint = () => document.body; fireEvent.scroll(document.body); expect(marked()).toBeUndefined()
  layRows(() => card('Propose highlights').parentElement!)
  pointer('up', window, 20, 370, touch)
  await waitFor(() => expect(names()[3]).toBe('Remove old captures'))
  expect(save).toHaveBeenCalledOnce()
}, 30_000)

it('goes by the steps as they are now when they change in the middle of a drag, also while the job runs', async () => {
  const { version, steps } = await stored()
  await api.savePipeline(NIGHTLY, version, [...steps, { kind: 'prompt', enabled: true, onFailure: 'continue', prompt: { name: 'Kind words', prompt: 'One kind sentence.', modelId: 'claude', onDevice: false } }])
  writeFileSync(join(bin, 'hold'), '')
  await show()
  layRows(() => card('Propose highlights').parentElement!)
  fireEvent.click(within(screen.getByRole('region', { name: 'Steps of Nightly Memory Maintenance' })).getByRole('button', { name: 'Run Now' }))
  await waitFor(() => expect(within(card('Kind words')).getByText('Running…')).toBeTruthy(), { timeout: 10_000 })
  const elsewhere = async (gone: string) => {
    const now = await stored()
    await api.savePipeline(NIGHTLY, now.version, now.steps.filter(({ kind }) => kind !== gone))
    await waitFor(() => expect(names()).toHaveLength(now.steps.length - 1), { timeout: 5000 })
  }
  // The one above goes, so others are below the pointer, and those are marked.
  pointer('down', within(card('Kind words')).getByRole('heading'), 100, 720); pointer('move', window, 100, 110)
  expect(card('Shrink old capture pictures').dataset.drop).toBe('before')
  await elsewhere('old_captures')
  expect([card('Shrink old capture pictures').dataset.drop, card('Remove the sound of old meetings').dataset.drop]).toEqual([undefined, 'before'])
  pointer('up', window, 100, 110)
  await waitFor(() => expect(names().slice(0, 3)).toEqual(['Shrink old capture pictures', 'Kind words', 'Remove the sound of old meetings']))
  expect((await stored()).steps.map(({ kind }) => kind)).toEqual(['old_pictures', 'prompt', 'old_sound', 'old_trash', 'collect_notes', 'leave_out_repeats', 'propose_highlights'])

  // The one that is held goes.
  pointer('down', within(card('Empty the old trash')).getByRole('heading'), 100, 320); pointer('move', window, 100, 10)
  expect(card('Shrink old capture pictures').dataset.drop).toBe('before')
  await elsewhere('old_trash')
  expect(document.querySelector('[data-drop]')).toBeNull()
  const save = vi.spyOn(api, 'savePipeline')
  pointer('up', window, 100, 10)
  expect(save).not.toHaveBeenCalled()
  // The next drag starts anew, and one that solumd refuses leaves the order as it was, with the reason.
  pointer('down', within(card('Leave out repeated lines')).getByRole('heading'), 100, 420); pointer('move', window, 100, 10); pointer('up', window, 100, 10)
  expect((await screen.findByRole('alert')).textContent).toContain('"Collect daily notes" has to be on and come first.')
  expect([names()[0], save.mock.calls.length]).toEqual(['Shrink old capture pictures', 1])
}, 40_000)

it('says why a step cannot go somewhere, and changes nothing then', async () => {
  await show()
  fireEvent.click(screen.getByRole('button', { name: 'Move Collect daily notes down' }))
  expect((await screen.findByRole('alert')).textContent).toBe('"Leave out repeated lines" works with what "Collect daily notes" reads. So "Collect daily notes" has to be on and come first.')
  expect([names(), (await stored()).version]).toEqual([DEFAULT, 1])
  act(() => initializeI18n().setPreference('ko'))
  fireEvent.click(screen.getByRole('switch', { name: '일일 메모 모으기 실행' }))
  await waitFor(() => expect(screen.getByRole('alert').textContent).toMatch(/^‘반복되는 줄 빼기’ 단계는 ‘일일 메모 모으기’ 단계가 읽은 내용으로/))
}, 30_000)

it('never writes over what another window has changed, and keeps what the user is writing', async () => {
  await show()
  const add = async (kind: string) => { fireEvent.click(screen.getByRole('button', { name: 'Add a step' })); fireEvent.click(await screen.findByRole('button', { name: 'Add ' + kind })) }
  await add('Workspace Backup')
  await waitFor(() => expect(names()).toHaveLength(8))
  // Off as a job, so there is nothing to say about that. The eval is on.
  expect(within(card('Workspace Backup')).queryByText(/^The same also runs/)).toBeNull()
  await add('Memory Retrieval Eval')
  await waitFor(() => expect(within(card('Memory Retrieval Eval')).getByText('The same also runs as a job of its own: Every day at 10:30 AM.')).toBeTruthy())
  await add('Your own prompt')
  const form = within(await screen.findByRole('dialog', { name: 'Add your own prompt' }))
  expect(within(form.getByLabelText('Model')).queryByRole('option', { name: 'Solum Local' })).toBeNull()
  fireEvent.change(form.getByLabelText('Name'), { target: { value: 'Kind words' } }); fireEvent.change(form.getByLabelText('Prompt'), { target: { value: 'One kind sentence.' } })
  fireEvent.change(form.getByLabelText('Model'), { target: { value: 'claude' } })
  expect(form.getByText('Each time it runs, Claude Code gets this prompt and nothing else of yours.')).toBeTruthy()
  const here = form.getByLabelText('Only on this computer'), submit = form.getByRole('button', { name: 'Add this step' }) as HTMLButtonElement
  fireEvent.click(here); expect([submit.disabled, form.getByRole('alert').textContent]).toEqual([true, 'This message may only go to a model on this computer. Choose one of those.'])
  fireEvent.click(here); expect(submit.disabled).toBe(false)
  // A press on Cancel does not lose it at once.
  fireEvent.click(form.getByRole('button', { name: 'Cancel' })); expect(form.getByText(/Press again to discard/)).toBeTruthy()
  // Another window removes a step.
  const { version, steps } = await stored()
  await api.savePipeline(NIGHTLY, version, steps.slice(1))
  fireEvent.click(form.getByRole('button', { name: 'Add this step' }))
  expect((await form.findByText(/^Stale steps/)).getAttribute('role')).toBe('alert')
  expect((form.getByLabelText('Prompt') as HTMLTextAreaElement).value).toBe('One kind sentence.')
  await waitFor(() => expect(names()[0]).toBe('Shrink old capture pictures'))
  fireEvent.click(form.getByRole('button', { name: 'Add this step' }))
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  expect(names().at(-1)).toBe('Kind words'); expect(names()).not.toContain('Remove old captures')

  // The other window changes the prompt while this one does.
  fireEvent.click(screen.getByRole('button', { name: 'Change Kind words' }))
  const change = within(await screen.findByRole('dialog', { name: 'Change your prompt' }))
  fireEvent.change(change.getByLabelText('Prompt'), { target: { value: 'Mine.' } })
  const now = await stored(), theirs = now.steps.map(step => step.prompt ? { ...step, prompt: { ...step.prompt, prompt: 'Theirs.' } } : step)
  await api.savePipeline(NIGHTLY, now.version, theirs)
  fireEvent.click(change.getByRole('button', { name: 'Save' }))
  expect((await change.findByText(/yours takes the place of this/)).parentElement!.textContent).toContain('Theirs.')
  expect((await stored()).steps.at(-1)!.prompt!.prompt).toBe('Theirs.')
  await api.savePipeline(NIGHTLY, now.version + 1, now.steps.filter(({ kind }) => kind !== 'prompt'))
  fireEvent.click(change.getByRole('button', { name: 'Save' }))
  await change.findByText(/^This step was removed somewhere else/)
  expect((change.getByRole('button', { name: 'Save' }) as HTMLButtonElement).disabled).toBe(true)
  expect((change.getByLabelText('Prompt') as HTMLTextAreaElement).value).toBe('Mine.')
}, 40_000)

it('goes back to the default once the user has seen what goes, and lets a run be watched and stopped', async () => {
  const { version, steps } = await stored()
  await api.savePipeline(NIGHTLY, version, [{ kind: 'prompt', enabled: true, onFailure: 'continue', prompt: { name: 'Kind words', prompt: 'One kind sentence.', modelId: 'claude', onDevice: false } }, ...steps.slice(3)])
  writeFileSync(join(bin, 'hold'), '')
  await show()
  const region = within(screen.getByRole('region', { name: 'Steps of Nightly Memory Maintenance' }))
  fireEvent.click(region.getByRole('button', { name: 'Run Now' }))
  await vi.waitFor(() => expect(existsSync(join(bin, 'asked'))).toBe(true), { timeout: 10_000 })
  await waitFor(() => expect(within(card('Kind words')).getByText('Running…')).toBeTruthy(), { timeout: 5000 })
  expect(region.getByText(/^It runs right now, with the steps that it began with/)).toBeTruthy()
  // Changes go on meanwhile, for the next run.
  fireEvent.click(region.getByRole('switch', { name: 'Run Propose highlights' }))
  await waitFor(() => expect(region.getByRole('switch', { name: 'Run Propose highlights' }).getAttribute('aria-checked')).toBe('false'))
  fireEvent.click(region.getByRole('button', { name: 'Stop' }))
  // Looked at in one go, because the run can be over a moment after that.
  await waitFor(() => expect(region.getByText('The run ends after the steps that are at work.').className).toBe('muted'))
  await waitFor(() => expect(within(card('Kind words')).getByText('Stopped')).toBeTruthy(), { timeout: 5000 })
  // It has ended, so that is no longer said.
  expect(region.queryByText('The run ends after the steps that are at work.')).toBeNull()
  // The list of all runs is read on its own.
  await waitFor(() => expect(data.runs[0]).toMatchObject({ status: 'stopped', steps: 5 }), { timeout: 5000 })

  fireEvent.click(region.getByRole('button', { name: 'Back to the default' }))
  const dialog = within(await screen.findByRole('dialog', { name: 'Back to the default' }))
  expect(dialog.getAllByRole('listitem').map(item => item.textContent)).toEqual(['Kind wordsOne kind sentence.', 'Remove old captures', 'Shrink old capture pictures', 'Remove the sound of old meetings', 'Propose highlights'])
  expect((await stored()).isDefault).toBe(false)
  fireEvent.click(dialog.getByRole('button', { name: 'Go back to the default' }))
  await waitFor(() => expect(names()).toEqual(DEFAULT))
  expect((await api.jobRuns(NIGHTLY, 10)).runs).toHaveLength(1)
  expect(readFileSync(join(bin, 'asked'), 'utf8')).toBe('One kind sentence.\n')
}, 40_000)

const python = process.platform === 'win32' ? '' : execFileSync('sh', ['-c', 'command -v python3 || true'], { encoding: 'utf8' }).trim()

it('names the memory the nightly run works on, follows a switch at once, and leaves a connected forest untouched for a night', async () => {
  const refresh = async () => { data = await api.bootstrap(); view.rerender(ui()) }
  const ui = () => <WorkspaceApi value={api}><SchedulerView data={data} refresh={refresh}/></WorkspaceApi>
  const view = render(ui())
  fireEvent.click(screen.getByRole('button', { name: 'Steps of Nightly Memory Maintenance' }))
  await screen.findByRole('heading', { name: /Collect daily notes/ })
  const ownLine = "Works on Solum's own memory. Your other memories stay as they are.", readLine = 'Solum only reads this memory. Its night work is done elsewhere, and these steps are left out.'
  screen.getByText(ownLine)
  // An Agent Memory Forest is one that Solum only reads.
  const root = join(realpathSync(dir), 'studio-forest')
  writeFileSync(join(bin, 'forest'), `#!${process.execPath}\n` + readFileSync(join(import.meta.dirname, '../../../packages/core/fixtures', 'forest.cjs'), 'utf8'))
  runnable(join(bin, 'forest'))
  for (const folder of ['.forest/setup', '05 daily']) mkdirSync(join(root, folder), { recursive: true })
  writeFileSync(join(root, 'forest.toml'), 'timezone = "Asia/Seoul"\n')
  writeFileSync(join(root, '05 daily/2026-12-28.md'), 'The kiln was painted.\n')
  writeFileSync(join(root, '.forest/setup/fern.json'), JSON.stringify({ name: 'Fern', answers: { main: 'yes', conversations: 'none', keeper: 'this' } }))
  const everything = () => Object.fromEntries(readdirSync(root, { recursive: true, encoding: 'utf8' }).filter(name => statSync(join(root, name)).isFile()).sort().map(name => [name, readFileSync(join(root, name)).toString('base64')]))
  const current = () => data.memoryStatuses.find(status => status.kind === data.activeMemorySystem && status.connected)?.instance
  await api.connect('memory-forest', root, current())
  await refresh()
  await screen.findByText(readLine)
  expect(screen.queryByText(ownLine)).toBeNull()
  // A night leaves not one byte in that folder different.
  const before = everything()
  const { run } = await api.run(NIGHTLY), { detail } = await api.jobRun(NIGHTLY, run.id)
  expect(detail.steps.every(step => step.state === 'skipped')).toBe(true)
  expect(detail.steps.find(step => step.kind === 'collect_notes')).toMatchObject({ state: 'skipped', summary: 'Skipped. The connected memory is maintained outside Solum.' })
  expect(everything()).toEqual(before)
  // Switching the memory changes the line at once.
  await api.switchMemory('llm-wiki', data.memoryStatuses.find(status => status.kind === 'llm-wiki')?.instance, current())
  await refresh()
  await screen.findByText(ownLine)
  expect(screen.queryByText(readLine)).toBeNull()
  await api.switchMemory('memory-forest', data.memoryStatuses.find(status => status.kind === 'memory-forest')?.instance, current())
  await refresh()
  await screen.findByText(readLine)
}, 40_000)

it.skipIf(!python)('adds a pass in the forest only by a yes to what is shown, and shows with the run what became of each page', async () => {
  const root = join(realpathSync(dir), 'forest'), fixtures = join(import.meta.dirname, '../../../packages/core/fixtures')
  for (const [name, file] of [['forest', 'forest.cjs'], ['claude', 'model.cjs']]) { writeFileSync(join(bin, name), `#!${process.execPath}\n` + readFileSync(join(fixtures, file), 'utf8')); runnable(join(bin, name)) }
  symlinkSync(python, join(bin, 'python3'))
  for (const folder of ['.forest/setup', '03 mtm', '04 stm']) mkdirSync(join(root, folder), { recursive: true })
  writeFileSync(join(root, 'forest.toml'), ''); writeFileSync(join(root, '04 stm/kiln.md'), 'Blue.\n'); writeFileSync(join(root, '.forest/setup/solum.json'), JSON.stringify({ name: 'Solum', answers: {} }))
  writeFileSync(join(root, '.forest/setup/fern.json'), JSON.stringify({ name: 'Fern', answers: { main: 'yes', conversations: 'none', keeper: 'this' } }))
  await show()
  const open = async () => { fireEvent.click(screen.getByRole('button', { name: 'Add a step' })); fireEvent.click(await screen.findByRole('button', { name: 'Add File the daily record of the forest' })); return within(await screen.findByRole('dialog', { name: 'File the daily record of the forest' })) }
  let form = await open()
  await form.findByText(/^Solum is not set up in a forest yet/)
  fireEvent.click(form.getByRole('button', { name: 'Cancel' }))

  const answers = { root, name: 'Solum', main: true, conversations: 'none', keeper: 'other' } as const
  await api.setUpForest(answers, (await api.previewForest(answers)).preview.digest)
  form = await open(); await form.findByText('Fern keeps this forest now, so Solum does not. Only one agent may do that.')
  expect((form.getByRole('button', { name: 'Add this step' }) as HTMLButtonElement).disabled).toBe(true)
  fireEvent.click(form.getByRole('button', { name: 'Cancel' }))
  const { preview } = await api.previewKeeper()
  await expect(api.keepForest(preview.digest)).rejects.toThrow('Taking that over needs a yes of its own')
  expect((await api.keepForest(preview.digest, 'fern')).keeper).toEqual({ name: 'Solum', self: true })

  form = await open()
  const model = await form.findByLabelText('Model')
  expect(within(model).getAllByRole('option').map(option => [option.textContent, (option as HTMLOptionElement).disabled])).toEqual([['Choose a model', true], ['Claude Code', false], ['Codex · Unavailable', true]])
  expect(form.getByText(/^Ollama: Ollama only answers/)).toBeTruthy()
  fireEvent.change(model, { target: { value: 'claude' } })
  const submit = form.getByRole('button', { name: 'Add this step' }) as HTMLButtonElement, shown = within(form.getByRole('group', { name: 'What you say yes to' }))
  expect(submit.disabled).toBe(true)
  for (const text of [root, 'Solum', 'Claude Code']) expect(shown.getByText(text)).toBeTruthy()
  fireEvent.click(shown.getByRole('checkbox', { name: 'Yes, Claude Code may do this in this forest each time the job runs.' }))
  fireEvent.click(submit)
  await waitFor(() => expect(names().at(-1)).toBe('File the daily record of the forest'))
  expect(within(card('File the daily record of the forest')).getByText('Claude Code')).toBeTruthy()

  writeFileSync(join(bin, 'act'), 'await write("04 stm/kiln.md", "Red.\\n"); end("I filed it.");')
  const region = within(screen.getByRole('region', { name: 'Steps of Nightly Memory Maintenance' }))
  fireEvent.click(region.getByRole('button', { name: 'Run Now' }))
  await waitFor(() => expect(within(card('File the daily record of the forest')).getByText('Added 1 pages, changed 1 and took out 0.')).toBeTruthy(), { timeout: 15_000 })
  expect(readFileSync(join(root, '04 stm/kiln.md'), 'utf8')).toBe('Red.\n')
  fireEvent.click(within(card('File the daily record of the forest')).getByRole('button', { name: /^Log of/ }))
  const run = within(await screen.findByRole('dialog', { name: 'What this run did' })), pages = within(await run.findByRole('list', { name: 'Pages' }))
  expect(pages.getAllByRole('listitem').map(item => item.querySelector('summary')!.textContent)).toEqual(['New 03 mtm/board.md', 'Changed 04 stm/kiln.md'])
  expect([...pages.getAllByRole('listitem')[1]!.querySelectorAll('.diff-line')].map(line => [line.getAttribute('data-mark'), line.textContent])).toEqual([['@', 'Line 1\n'], ['-', 'Blue.\n'], ['+', 'Red.\n']])
  expect(run.getByText('I filed it.')).toBeTruthy()
  fireEvent.click(run.getByRole('button', { name: /close/i }))

  // Somebody else keeps it by now. The step says so, and does nothing.
  writeFileSync(join(root, '.forest/setup/fern.json'), JSON.stringify({ name: 'Fern', answers: { main: 'yes', conversations: 'none', keeper: 'this' } }))
  cleanup(); await show()
  await waitFor(() => expect(within(card('File the daily record of the forest')).getByText(/^This step does nothing now/)).toBeTruthy())
}, 60_000)
