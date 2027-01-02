// @vitest-environment jsdom
import { setupTo } from './setupTestFlow'
import { act, cleanup, configure, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { spawn, type ChildProcess } from 'node:child_process'
import { once } from 'node:events'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { freePort } from '../../../scripts/testing/free-port.mjs'
import { ModelCompanies, OFFICIAL, refusing, TEST_KEYS } from '../../../packages/core/src/models/apiKeys.testServer'
import { surroundings } from '../../../scripts/testing/stoppable.mjs'
import { apiOf, showWorkspace, type Api, type Bootstrap } from './api'
import { OnboardingModal } from './components/OnboardingModal'
import { initializeI18n } from './i18n'
import { WorkspaceApi } from './workspace'

// The app's own code against the real solumd, with one server of this computer in the place of the model companies (#516).
configure({ asyncUtilTimeout: 5_000 })
const KEY = TEST_KEYS['openai-api'], network = globalThis.fetch
let dir: string, daemon: ChildProcess, companies: ModelCompanies, api: Api, data: Bootstrap, said: string

beforeEach(async () => {
  act(() => initializeI18n().setPreference('en'))
  dir = mkdtempSync(join(tmpdir(), 'solum-setup-key-')); mkdirSync(join(dir, 'bin')); said = ''
  companies = await new ModelCompanies().open()
  const port = await freePort()
  // Any other address outside of this computer is an error, so no test can reach a company.
  const stand = `const real = fetch, official = ${JSON.stringify(OFFICIAL)}; globalThis.fetch = (to, init) => { const url = new URL(to), found = Object.entries(official).find(([, origin]) => origin === url.origin);
    return found ? real(${JSON.stringify(companies.address)} + url.pathname + url.search, { ...init, headers: { ...init.headers, "x-test-vendor": found[0] } }) : url.hostname === "127.0.0.1" ? real(to, init) : Promise.reject(new Error("not here")) }`
  daemon = spawn(process.execPath, ['--no-warnings', '--import', 'tsx', '--import', 'data:text/javascript,' + encodeURIComponent(stand), 'src/server.ts'], {
    cwd: join(import.meta.dirname, '../../../packages/daemon'), stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...surroundings, SOLUM_CREDENTIALS: 'file', PATH: join(dir, 'bin'), HOME: dir, USERPROFILE: dir, TMPDIR: dir, SOLUM_WORKSPACE_DIR: join(dir, 'workspace'), SOLUM_PORT: String(port), OLLAMA_HOST: '127.0.0.1:1' },
  })
  for (const stream of [daemon.stdout!, daemon.stderr!]) stream.on('data', part => { said += part })
  await vi.waitFor(() => { if (!said.includes('listening on')) throw new Error('solumd is not ready: ' + said) }, { timeout: 15_000, interval: 50 })
  vi.stubGlobal('fetch', async (path: string, init?: RequestInit) => {
    const answer = await network(`http://127.0.0.1:${port}${path}`, { ...init, signal: undefined })
    said += await answer.clone().text()
    return answer
  })
  data = await (await fetch('/api/bootstrap')).json() as Bootstrap
  showWorkspace(data.workspaceKey)
  api = apiOf(data.workspaceKey)
}, 20_000)
afterEach(async () => {
  cleanup(); showWorkspace(undefined)
  const gone = once(daemon, 'exit')
  daemon.kill('SIGKILL'); await gone
  await companies.close()
  vi.unstubAllGlobals()
  rmSync(dir, { recursive: true, force: true, maxRetries: 10 })
})

function open() {
  const complete = vi.fn(), refresh = async () => { data = await api.bootstrap(); view.rerender(ui()) }
  const ui = () => <WorkspaceApi value={api}><OnboardingModal data={data} refresh={refresh} defaultModel="solum-local" firstRun close={() => {}} complete={complete}/></WorkspaceApi>
  const view = render(ui())
  setupTo('models')
  return { complete, view }
}
const button = (name: string) => screen.getByRole<HTMLButtonElement>('button', { name })
const company = () => within(screen.getByRole('article', { name: 'OpenAI API' }))
const tile = (name: RegExp) => screen.queryByRole<HTMLInputElement>('radio', { name })
/** Not one that Setup shows while it still looks for programs. */
const looked = () => screen.findByText(/No AI on this computer is signed in yet/, undefined, { timeout: 10_000 })
async function choose() {
  fireEvent.click(screen.getByText('Use an API key of your own'))
  fireEvent.change(await screen.findByLabelText('Company of the key'), { target: { value: 'openai-api' } })
}
/** Once nothing is under way, as in a window, where it takes no press before that. */
async function start(model: string) {
  await waitFor(() => expect(screen.getByLabelText<HTMLSelectElement>('Model to start with').disabled).toBe(false), { timeout: 5_000 })
  fireEvent.change(screen.getByLabelText('Model to start with'), { target: { value: model } })
  await waitFor(() => expect(tile(new RegExp(`^${model.replaceAll('.', '\\.')} \\(OpenAI API\\)`))?.checked).toBe(true), { timeout: 5_000 })
}
async function save(key = KEY) {
  fireEvent.change(screen.getByLabelText('Your key for OpenAI API', { selector: 'input' }), { target: { value: key } })
  fireEvent.click(screen.getByRole('checkbox', { name: /OpenAI API bills me for each use of this key/ }))
  fireEvent.click(button('Save and check the key'))
}
const files = (folder: string): string[] => readdirSync(folder, { withFileTypes: true }).flatMap(entry => entry.isDirectory() ? files(join(folder, entry.name)) : entry.isFile() ? [join(folder, entry.name)] : [])

it('goes on with a model of the company whose key was put in, and has the key nowhere but in its folder', async () => {
  const { complete, view } = open(); await looked()
  // Who does not need it sees one closed line, and nothing was asked.
  expect(screen.getByText('Use an API key of your own').closest('details')!.open).toBe(false)
  expect(screen.queryByLabelText('Company of the key')).toBeNull()
  await choose()
  expect(company().getByRole('link', { name: 'Make a key at OpenAI API' }).getAttribute('href')).toBe('https://platform.openai.com/api-keys')
  await save()
  const models = await screen.findByLabelText<HTMLSelectElement>('Model to start with')
  expect([...models.options].map(({ value }) => value)).toEqual(['', 'gpt-6.3-astra', 'gpt-4o'])
  // Nothing is chosen for the person, because each has a price of its own.
  expect(models.value).toBe(''); expect(screen.queryByRole('radio', { checked: true })).toBeNull(); expect(data.models.some(({ kind }) => kind === 'api')).toBe(false)
  await start('gpt-4o')
  // Another choice takes the place of the first.
  await start('gpt-6.3-astra')
  expect(tile(/^gpt-4o/)).toBeNull(); expect(models.value).toBe('gpt-6.3-astra')
  expect(companies.got.map(({ method, path }) => [method, path])).toEqual([['GET', '/v1/models']])
  await waitFor(() => expect(button('Next').disabled).toBe(false))
  setupTo('memory')
  const memory = screen.getByRole<HTMLInputElement>('radio', { name: /^Memory Forest/ })
  if (!memory.checked) fireEvent.click(memory)
  await waitFor(() => expect(button('Finish setup').disabled).toBe(false)); fireEvent.click(button('Finish setup'))
  await waitFor(() => expect(complete).toHaveBeenCalled(), { timeout: 10_000 })
  const now = await api.bootstrap()
  expect(now.settings.models).toMatchObject({ routingMode: 'manual', defaultProvider: 'openai-api/gpt-6.3-astra' })
  expect(view.container.innerHTML).not.toContain(KEY)
  // Not in what solumd has answered or logged.
  expect(said).not.toContain(KEY.slice(3))
  expect(files(dir).filter(file => readFileSync(file).includes(KEY)).map(file => file.slice(join(dir, 'workspace').length + 1).split(/[\\/]/)[0])).toEqual(['credentials-models'])
}, 40_000)

it('does not go on over a key that is not saved, says what is wrong with one, and lets it go again', async () => {
  open(); await looked()
  await choose()
  const field = screen.getByLabelText('Your key for OpenAI API', { selector: 'input' })
  fireEvent.change(field, { target: { value: KEY } })
  expect(button('Next').disabled).toBe(true); screen.getByText('Save your API key or cancel it before you go on.')
  fireEvent.click(company().getByRole('button', { name: 'Cancel' }))
  await waitFor(() => expect(button('Next').disabled).toBe(false))
  fireEvent.click(button('Add a key for OpenAI API'))
  // The key of another company is refused before anybody is asked.
  await save(TEST_KEYS['anthropic-api'])
  expect((await screen.findByRole('alert')).textContent).toMatch(/looks like a key for Anthropic API/)
  expect(companies.got).toEqual([])
  companies.onList = refusing(401, { error: { message: `Incorrect API key provided: ${KEY}` } })
  fireEvent.change(screen.getByLabelText('Your key for OpenAI API', { selector: 'input' }), { target: { value: KEY } })
  fireEvent.click(button('Save and check the key'))
  await waitFor(() => expect(screen.getByRole('alert').textContent).toMatch(/does not accept your key/))
  // It is saved and offers no model, so Setup stays with what it had.
  expect(company().getByText('Key not checked yet')).toBeTruthy(); expect(screen.queryByLabelText('Model to start with')).toBeNull()
  companies.onList = undefined
  fireEvent.click(button('Check the key for OpenAI API'))
  await start('gpt-4o')
  await waitFor(() => expect(button('Remove the key for OpenAI API').disabled).toBe(false))
  fireEvent.click(button('Remove the key for OpenAI API')); fireEvent.click(button('Remove the key'))
  await waitFor(() => expect(screen.queryByRole('radio', { checked: true })).toBeNull())
  expect(tile(/^gpt-4o/)).toBeNull(); expect((await api.modelKeys()).some(({ hasKey }) => hasKey)).toBe(false)
  expect(said).not.toContain(KEY.slice(3))
}, 40_000)

it('keeps the configured key but does not select its model when Setup was left before its end', async () => {
  const first = open(); await looked()
  await choose(); await save()
  await start('gpt-4o')
  first.view.unmount(); data = await api.bootstrap()
  open()
  fireEvent.click(screen.getByText('Use an API key of your own'))
  await waitFor(() => expect(tile(/^gpt-4o/)?.checked).toBe(false), { timeout: 10_000 })
  expect((await api.bootstrap()).settings.models.defaultProvider).toBe('solum-local')
}, 40_000)
