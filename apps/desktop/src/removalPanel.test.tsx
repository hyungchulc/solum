// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { apiOf, showWorkspace, type AddedEntry, type Place, type RemovalStep, type StoredPlaces } from './api'
import { RemovalPanel } from './components/RemovalPanel'
import { EXPORT_FIELD } from './components/ExportPanel'
import { initializeI18n } from './i18n'
import { WorkspaceApi } from './workspace'

const place = (kind: Place['kind'], path: string, more: Partial<Place> = {}): Place => ({ id: `${kind} ${path}`, kind, path, bytes: 0, owner: 'solum', items: [{ path, folder: true }], there: true, ...more })
const workspace = place('workspace', '/me/.solum', { bytes: 3_000_000, stays: ['thesis.docx'], parts: [{ kind: 'database', names: ['solum.db'], bytes: 2_000_000 }, { kind: 'passwords', names: ['credentials'], bytes: 50 }] })
const cache = place('app_data', '/me/Library/Caches/dev.solum.app', { bytes: 1000 })
const wiki = place('memory', '/me/wiki', { owner: 'yours', items: [], name: 'llm-wiki', there: false })
const list = (more: Partial<StoredPlaces> = {}): StoredPlaces => ({ places: [workspace, cache, place('backups', '/disk', { items: [], others: 2 }), wiki], digest: 'd1', platform: 'darwin', mcp: 'http://127.0.0.1:47821/mcp', added: { entries: [], digest: 'e0' }, ...more })
const steps: RemovalStep[] = [
  { kind: 'workspace', folders: [{ from: '/me/.solum', names: ['solum.db', 'credentials'] }], stays: ['thesis.docx'] },
  { kind: 'app_data', folders: [{ from: '/me/Library/Caches', names: ['dev.solum.app'] }], commands: ["mv -n '/me/Library/Caches/dev.solum.app' ~/.Trash/"] },
]

let answers: Record<string, () => [status: number, body: object]>, sent: { method: string; path: string; body?: unknown }[]
beforeEach(() => {
  localStorage.clear(); act(() => initializeI18n().setPreference('en'))
  sent = []
  answers = { 'GET removal': () => [200, list()], 'POST removal/plan': () => [200, { steps }] }
  vi.stubGlobal('fetch', async (url: string, { method, body }: RequestInit) => {
    const path = url.slice('/api/'.length), [status, answer] = answers[`${method} ${path}`]!()
    sent.push({ method: method!, path, ...(body !== undefined && { body: JSON.parse(body as string) }) })
    return new Response(JSON.stringify(answer), { status })
  })
  showWorkspace('key')
})
afterEach(() => { cleanup(); vi.unstubAllGlobals(); delete (window as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__; showWorkspace(undefined) })

const show = () => render(<WorkspaceApi value={apiOf('key')}><input id={EXPORT_FIELD} aria-label="the export"/><RemovalPanel workspace="/me/.solum"/></WorkspaceApi>)
const button = (name: string) => screen.getByRole('button', { name }) as HTMLButtonElement
const press = (name: string) => act(async () => { fireEvent.click(button(name)) })

it('looks only when asked to, leads to the export first, and says that it deletes nothing', async () => {
  show()
  expect(sent).toEqual([])
  expect(screen.getByText(/Solum deletes none of that\. You move things to the trash yourself/)).toBeTruthy()
  await press('Go to the export')
  expect(document.activeElement).toBe(screen.getByRole('textbox', { name: 'the export' }))
  await press('Look for everything')
  expect(sent).toEqual([{ method: 'GET', path: 'removal' }])
})

it('shows what is Solum’s to choose, nothing chosen yet, and what is the user’s apart from that', async () => {
  localStorage.setItem('solum.theme', 'dark'); localStorage.setItem('another.app', 'x')
  show()
  await press('Look for everything')
  const boxes = screen.getAllByRole('checkbox') as HTMLInputElement[]
  expect(boxes.map(({ checked }) => checked)).toEqual([false, false])
  expect(button('Show the plan').disabled).toBe(true)
  const box = screen.getByRole('checkbox', { name: 'The workspace, with everything that you have in Solum · 3 MB' })
  // What is read out for it is the rest.
  const mine = document.getElementById(box.getAttribute('aria-describedby')!)!.textContent
  expect(mine).toMatch(/\/me\/\.solum.*Records, chats, settings and logs: 2 MB.*Passwords and tokens.*so it stays: thesis\.docx/)
  const stays = within(screen.getByRole('region', { name: /^Yours, or not/ })).getAllByRole('listitem').map(item => item.textContent)
  expect(stays).toEqual([expect.stringMatching(/Backups of this workspace.*which stay: 2/), expect.stringMatching(/Your memory folder LLM Wiki.*\/me\/wiki.*not there now/)])
  // The language and the theme are of Solum, the other one is not.
  expect(screen.getByText(/^This browser: 2 settings.*delete the data of http:\/\/localhost/)).toBeTruthy()
  expect(screen.getByText(/has changed no configuration of other programs except when you added or removed an extension/)).toBeTruthy()
  expect(screen.getByText(/its address http:\/\/127\.0\.0\.1:47821\/mcp/)).toBeTruthy()
  cleanup()
  Object.assign(window, { __TAURI_INTERNALS__: {} }); answers['GET removal'] = () => [200, list()]
  vi.stubGlobal('fetch', async () => new Response(JSON.stringify(list())))
  show()
  await press('Look for everything')
  expect(screen.getByText(/^This window: 2 settings.*in the folders of the app/)).toBeTruthy()
})

it('makes the plan for exactly what was chosen, in the order of doing it, as text to take along', async () => {
  const copied: string[] = []
  Object.assign(navigator, { clipboard: { writeText: async (text: string) => { copied.push(text) } } })
  show()
  await press('Look for everything')
  for (const box of screen.getAllByRole('checkbox').reverse()) fireEvent.click(box)
  await press('Show the plan')
  expect(sent.at(-1)).toEqual({ method: 'POST', path: 'removal/plan', body: { workspace: '/me/.solum', digest: 'd1', ids: [workspace.id, cache.id] } })
  const plan = screen.getByRole('region', { name: 'Prepare to remove Solum' })
  expect(within(plan).getByRole('status').textContent).toContain('Solum does none of this')
  const items = [...plan.querySelector('ol')!.children].map(item => item.textContent!)
  expect(items.map(item => /^(Make sure|Disconnect|Quit|Open|Look into)/.exec(item)?.[0])).toEqual(['Make sure', 'Disconnect', 'Quit', 'Open', 'Open', 'Look into'])
  expect(items[3]).toMatch(/Open \/me\/\.solum.*solum\.db.*credentials.*Leave this where it is: thesis\.docx/)
  expect(items[3]).not.toContain('command')
  expect(items[4]).toContain("mv -n '/me/Library/Caches/dev.solum.app' ~/.Trash/")
  const buttons = within(plan).getAllByRole('button', { name: 'Copy' })
  await act(async () => { fireEvent.click(buttons.at(-1)!) })
  expect(copied[0]).toMatch(/^1\. Make sure[\s\S]*4\. Open \/me\/\.solum and move this to the trash:\n {3}- solum\.db\n {3}- credentials\n {3}Leave this[\s\S]*mv -n [\s\S]*6\. Look into the trash[\s\S]*In Finder/)
  // Another choice is another plan.
  fireEvent.click(screen.getAllByRole('checkbox')[1]!)
  expect(screen.queryByRole('region', { name: 'Prepare to remove Solum' })).toBeNull()
})

it('names what is not sure whose, and keeps a name with a line break in one line of the plan', async () => {
  const copied: string[] = []
  Object.assign(navigator, { clipboard: { writeText: async (text: string) => { copied.push(text) } } })
  const cut = place('unfinished_backups', '/disk', { items: [{ path: '/disk/.a.partial', folder: true }], unsure: ['.b.partial'] })
  answers['GET removal'] = () => [200, list({ places: [workspace, cut, place('app_data', '/cache', { items: [], stays: ['/cache/wiki'] })] })]
  answers['POST removal/plan'] = () => [200, { steps: [{ kind: 'unfinished_backups', folders: [{ from: '/disk', names: ['.a.partial'] }], stays: ['x\n5. rm -rf ~'], unsure: ['.b.partial'] }] }]
  show()
  await press('Look for everything')
  expect(screen.getAllByRole('checkbox')).toHaveLength(2)
  expect(screen.getByText('Not sure whose, so it stays: .b.partial')).toBeTruthy()
  expect(within(screen.getByRole('region', { name: /^Yours, or not/ })).getByText(/so it stays: \/cache\/wiki/)).toBeTruthy()
  fireEvent.click(screen.getAllByRole('checkbox')[1]!)
  await press('Show the plan')
  await act(async () => { fireEvent.click(within(screen.getByRole('region', { name: 'Prepare to remove Solum' })).getAllByRole('button', { name: 'Copy' }).at(-1)!) })
  expect(copied[0]).toContain('Leave this where it is: x\ufffd5. rm -rf ~, .b.partial')
  expect(copied[0]).not.toMatch(/^5\. rm/m)
})

it('says that nobody can open an encrypted backup without its passphrase, in the list and in the plan', async () => {
  const text = /Without that, nobody can open it, and Solum cannot either\./
  const plan = async (encrypted?: number) => {
    answers['GET removal'] = () => [200, list({ places: [workspace, place('backups', '/disk', { items: [{ path: '/disk/solum-backup-20300101-000000', folder: true }], ...(encrypted && { encrypted }) })] })]
    show()
    await press('Look for everything')
    const said = screen.queryByText(/^Encrypted ones among them/)?.textContent
    // Also when the backups stay: then they are what the user counts on.
    fireEvent.click(screen.getAllByRole('checkbox')[0]!)
    await press('Show the plan')
    const steps = [...screen.getByRole('region', { name: 'Prepare to remove Solum' }).querySelector('ol')!.children].map(item => item.textContent!)
    cleanup()
    return { said, steps }
  }
  const locked = await plan(2)
  expect(locked.said).toMatch(/^Encrypted ones among them: 2\. Each opens only with the passphrase that was set when it was made\./)
  expect(locked.said).toMatch(text)
  expect(locked.steps[1]).toMatch(text)
  const plain = await plan()
  expect(plain.said).toBeUndefined()
  expect(plain.steps.filter(step => text.test(step))).toEqual([])
})

it('shows no plan when something has changed, and starts a new list with no choice', async () => {
  show()
  await press('Look for everything')
  fireEvent.click(screen.getAllByRole('checkbox')[0]!)
  const key = 'Stale list: something is in another place since you looked. Look at the list again.'
  answers['POST removal/plan'] = () => [409, { error: key, text: { key } }]
  await press('Show the plan')
  expect(screen.getByRole('alert').textContent).toBe(key)
  expect(screen.queryByRole('region', { name: 'Prepare to remove Solum' })).toBeNull()
  answers['GET removal'] = () => [200, list({ digest: 'd2', platform: 'win32' })]
  await press('Look again')
  expect([screen.queryByRole('alert'), ...(screen.getAllByRole('checkbox') as HTMLInputElement[]).map(({ checked }) => checked)]).toEqual([null, false, false])
})

const entry = (name: string, program: string, file: string, more: Partial<AddedEntry> = {}): AddedEntry => ({ kind: 'server', name, programs: [program], file, goes: true, notes: [], ...more })
const why = (message: string) => [{ message, text: { key: message as 'Somebody else has changed it there, so it stays.' } }]
const added = () => screen.getByRole('region', { name: 'What Solum has added to other programs' })
const inClaude = entry('docs', 'Claude Code', '/me/.claude.json', { commands: ['claude mcp remove --scope user docs'] }), inCodex = entry('docs', 'Codex', '/me/.codex/config.toml')
const changed = entry('docs', 'Grok', '/me/.grok/config.toml', { goes: false, notes: why('Somebody else has changed it there, so it stays.') })
const skill = entry('notes', '', '/me/.agents/skills/notes', { kind: 'skill', programs: [] })

it('shows each entry with its program and file, takes out that list with one press, and says what is left and why', async () => {
  answers['GET removal'] = () => [200, list({ added: { entries: [inClaude, inCodex, changed, skill], digest: 'e1' } })]
  show()
  await press('Look for everything')
  const [goes, stays] = [...added().querySelectorAll('ul')].map(one => [...one.children].map(item => item.textContent))
  expect(goes).toEqual(['MCP server docs in Claude Code/me/.claude.jsonSolum runs this for it: claude mcp remove --scope user docs', 'MCP server docs in Codex/me/.codex/config.toml', 'Skill notes. No program on this computer reads it now./me/.agents/skills/notes'])
  expect(stays).toEqual(['MCP server docs in Grok/me/.grok/config.tomlSomebody else has changed it there, so it stays.'])
  // The workspace knows which entries are Solum's, so they have to go before it.
  fireEvent.click(screen.getAllByRole('checkbox')[0]!)
  await press('Show the plan')
  expect(screen.getByRole('region', { name: 'Prepare to remove Solum' }).textContent).toMatch(/Take out what Solum has added to other programs.*Quit Solum/)
  answers['POST removal/added'] = () => [200, { taken: [{ ...inClaude, ok: true, copy: '/me/.solum/config-copies/claude-1' }, { ...inCodex, ok: false, problem: why('It is not there any more.')[0] }, { ...skill, ok: true }] }]
  answers['GET removal'] = () => [200, list({ digest: 'd2', added: { entries: [inCodex, changed], digest: 'e2' } })]
  await press('Take all of these out')
  expect(sent.slice(-2)).toEqual([{ method: 'POST', path: 'removal/added', body: { workspace: '/me/.solum', digest: 'e1' } }, { method: 'GET', path: 'removal' }])
  const status = screen.getByRole('status').textContent
  expect(status).toContain('Taken out: MCP server docs in Claude Code; Skill notes')
  expect(status).toContain('Not taken out: MCP server docs in Codex. It is not there any more.')
  expect(status).toContain('/me/.solum/config-copies/claude-1')
  // The list is the one of now, and an old plan or choice is not for it.
  expect(added().querySelectorAll('li')).toHaveLength(2)
  expect(screen.queryByRole('region', { name: 'Prepare to remove Solum' })).toBeNull()
  expect((screen.getAllByRole('checkbox') as HTMLInputElement[]).some(({ checked }) => checked)).toBe(false)
})

it('shows the list again when something has changed since, and takes nothing out before a new press', async () => {
  answers['GET removal'] = () => [200, list({ added: { entries: [inCodex], digest: 'e1' } })]
  show()
  await press('Look for everything')
  const key = 'Stale list: what Solum has added to other programs, or a file of theirs, has changed since you looked. So nothing was taken out now. Look at the list again.'
  answers['POST removal/added'] = () => [409, { error: key, text: { key } }]
  answers['GET removal'] = () => [200, list({ added: { entries: [inClaude, inCodex], digest: 'e2' } })]
  await press('Take all of these out')
  expect(screen.getByRole('alert').textContent).toBe(key)
  expect(added().querySelectorAll('li')).toHaveLength(2)
  expect(sent.filter(({ path }) => path === 'removal/added')).toHaveLength(1)
  answers['POST removal/added'] = () => [200, { taken: [{ ...inClaude, ok: true }, { ...inCodex, ok: true }] }]
  answers['GET removal'] = () => [200, list()]
  await press('Take all of these out')
  expect(sent.at(-2)).toMatchObject({ body: { digest: 'e2' } })
  expect([screen.queryByRole('alert'), screen.queryByRole('region', { name: 'What Solum has added to other programs' })]).toEqual([null, null])
})
