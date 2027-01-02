// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { apiOf, showWorkspace, type AgentEntryPreview, type LocalAgentsState } from './api'
import { LocalAgents } from './components/LocalAgents'
import { initializeI18n } from './i18n'
import { WorkspaceApi } from './workspace'

/** Through the real calls of the app. The answers are those of solumd (`localAgents.test.ts` there). */
const ID = '743be33e-4ab0-49fa-8f34-1861eb5d8a6a', AT = '2026-12-31T10:00:00.000Z', LAUNCHER = '/Users/me/.solum/agents/solum-mcp'
let state: LocalAgentsState, preview: AgentEntryPreview, answer: () => Response
const program = (more: object = {}): LocalAgentsState['programs'][number] => ({ cli: 'claude', name: 'Claude Code', here: true, file: '/Users/me/.claude.json', entry: 'none', ...more })
const added = (more: object = {}) => program({ entry: 'ok', agent: { id: ID, name: 'Claude Code', cli: 'claude', createdAt: AT, ...more } })
const send = vi.fn(async (url: string, _init: RequestInit = {}) => url.endsWith('/forest-grants') ? Response.json({ grants: [], prompts: [] })
  : url.endsWith('/preview') ? Response.json({ preview }) : url.endsWith('/apply') || _init.method === 'POST' || _init.method === 'DELETE' ? answer() : Response.json(state))
const changes = () => send.mock.calls.filter(([, init]) => init?.method && init.method !== 'GET').map(([url, init]) => [init!.method, url.slice(5), init!.body && JSON.parse(init!.body as string), new Headers(init!.headers).get('x-solum-request')])
const settle = () => act(async () => { await new Promise(done => setTimeout(done, 25)) })
const refresh = vi.fn(async () => {})
const open = async (enabled = true) => { render(<WorkspaceApi value={apiOf('key')}><LocalAgents enabled={enabled} refresh={refresh} workspaceKey="w"/></WorkspaceApi>); await settle() }
const click = async (name: string | RegExp) => { fireEvent.click(screen.getByRole('button', { name })); await settle() }
const card = () => screen.getByRole('article', { name: 'Let other AI programs use your Solum' })

beforeEach(() => {
  state = { supported: true, programs: [program()], others: [] }
  preview = { action: 'add', cli: 'claude', id: ID, name: 'Claude Code', file: '/Users/me/.claude.json', commands: [`claude mcp add --scope user solum -- ${LAUNCHER} ${ID}`], notes: [], digest: 'd1' }
  vi.stubGlobal('fetch', send); showWorkspace('key'); act(() => initializeI18n().setPreference('en'))
})
afterEach(() => { cleanup(); showWorkspace(undefined); send.mockClear(); refresh.mockClear(); vi.unstubAllGlobals() })

it('says what the page is for, shows only the installed programs, and shows the exact change before anything is run', async () => {
  await open()
  expect(card().textContent).toContain('Claude Code, Codex and others can then read and suggest things here, as far as you allow it. To have them answer in Solum, go to Settings → Models.')
  expect(card().textContent).toContain('Solum is not added to it.')
  expect(card().querySelector('[data-letter="claude"]')).toBeTruthy()
  // A program that is not installed is not in the state and so not on the page.
  expect(screen.queryByText('Codex')).toBeNull()
  await click('Add Solum to Claude Code…')
  const question = screen.getByRole('group', { name: 'Add Solum to Claude Code?' })
  for (const words of [preview.commands[0]!, 'It changes /Users/me/.claude.json.', 'It can then read your records, meetings and screen captures in Solum', 'only after your yes under “Memory Forest access”', 'It is in no command.']) expect(question.textContent).toContain(words)
  expect(changes()).toEqual([['POST', 'local-agents/entries/preview', { action: 'add', cli: 'claude' }, '1']])
  answer = () => Response.json({ result: { ok: true }, state: { ...state, programs: [added()] } })
  await click('Add Solum')
  expect(changes()[1]).toEqual(['POST', 'local-agents/entries/apply', { action: 'add', cli: 'claude', id: ID, digest: 'd1' }, '1'])
  expect(document.activeElement!.textContent).toBe('Claude Code can use Solum from its next start on.')
  expect(card().textContent).toContain('Waiting for the first contact. Restart Claude Code if it is open, then ask it to use Solum.')
  expect(screen.queryByRole('group', { name: /Claude Code/ })).toBeNull()
})

it('runs nothing after Cancel, and nothing at all while there is a reason against it', async () => {
  await open(); await click('Add Solum to Claude Code…'); await click('Cancel')
  expect(changes()).toHaveLength(1)
  preview = { ...preview, commands: [], problem: { message: 'Solum does not find the command claude, which has to make this change.' } }
  await click('Add Solum to Claude Code…')
  expect(screen.getByRole('alert').textContent).toContain('does not find the command claude'); expect(screen.queryByText('Solum runs exactly this:')).toBeNull()
  expect((screen.getByRole('button', { name: 'Add Solum' }) as HTMLButtonElement).disabled).toBe(true)
})

it('takes one back, also when its settings could not be changed, and says what is left there', async () => {
  state.programs = [added({ lastSeenAt: AT })]
  await open(); expect(card().textContent).toContain('Connected, last seen at')
  preview = { ...preview, action: 'remove', commands: ['claude mcp remove --scope user solum'] }
  await click('End the access of Claude Code…')
  expect(screen.getByRole('group', { name: 'End the access of Claude Code?' }).textContent).toContain('claude mcp remove --scope user solum')
  answer = () => Response.json({ result: { ok: false, problem: { message: 'The command of the CLI has failed: Disk full' } }, state: { ...state, programs: [program({ entry: 'old' })] } })
  await click('End access')
  expect(document.activeElement!.textContent).toBe('Claude Code gets nothing more from Solum. Its settings still name Solum, which has no effect. The command of the CLI has failed: Disk full')
  expect(card().textContent).toContain('it is not let in'); expect(refresh).toHaveBeenCalled()
  screen.getByRole('button', { name: 'Add Solum to Claude Code…' }); screen.getByRole('button', { name: 'End the access of Claude Code…' })
})

it('looks again when the yes was for something that is no more', async () => {
  await open(); await click('Add Solum to Claude Code…')
  answer = () => Response.json({ error: 'Stale preview: something has changed since you looked at it. Nothing was written. Look at it again.' }, { status: 409 })
  state.programs = [added()]
  await click('Add Solum')
  expect(screen.getByRole('alert').textContent).toMatch(/^Stale preview/)
  expect(within(card()).getByText('Added')).toBeTruthy(); expect(screen.queryByRole('group', { name: /Claude Code/ })).toBeNull()
})

it('shows the exact lines for a program whose settings file Solum changes, and adds it there', async () => {
  state.programs = [program({ cli: 'grok', name: 'Grok CLI', file: '/Users/me/.grok/config.toml' })]
  preview = { action: 'add', cli: 'grok', id: ID, name: 'Grok CLI', file: '/Users/me/.grok/config.toml', commands: [], added: ['[mcp_servers.solum]', `command = "${LAUNCHER}"`, `args = ["${ID}"]`], notes: [], digest: 'd2' }
  await open()
  expect(card().querySelector('[data-logo="grok-cli"]')).toBeTruthy()
  await click('Add Solum to Grok CLI…')
  const question = screen.getByRole('group', { name: 'Add Solum to Grok CLI?' })
  expect(question.textContent).toContain('Solum writes exactly these lines into /Users/me/.grok/config.toml:')
  expect(question.textContent).toContain('+ [mcp_servers.solum]')
  expect(question.textContent).toContain('It changes /Users/me/.grok/config.toml. Solum keeps a copy of the file from before.')
  expect(changes()).toEqual([['POST', 'local-agents/entries/preview', { action: 'add', cli: 'grok' }, '1']])
  answer = () => Response.json({ result: { ok: true }, state: { ...state, programs: [program({ cli: 'grok', name: 'Grok CLI', file: '/Users/me/.grok/config.toml', entry: 'ok', agent: { id: ID, name: 'Grok CLI', cli: 'grok', createdAt: AT } })] } })
  await click('Add Solum')
  expect(changes()[1]).toEqual(['POST', 'local-agents/entries/apply', { action: 'add', cli: 'grok', id: ID, digest: 'd2' }, '1'])
})

it('shows Grok CLI and Grok Build as two rows with their own settings, and a program installed later appears without a restart', async () => {
  state.programs = [program(), program({ cli: 'grok', name: 'Grok CLI', file: '/Users/me/.grok/config.toml' }), program({ cli: 'grokBuild', name: 'Grok Build', file: '/Users/me/.cursor/mcp.json' })]
  await open()
  expect(card().querySelector('[data-logo="grok-cli"]')).toBeTruthy(); expect(card().querySelector('[data-logo="grok-build"]')).toBeTruthy()
  screen.getByRole('button', { name: 'Add Solum to Grok CLI…' }); screen.getByRole('button', { name: 'Add Solum to Grok Build…' })
  expect(card().textContent).toContain('/Users/me/.grok/config.toml'); expect(card().textContent).toContain('/Users/me/.cursor/mcp.json')
  // Installed while the page is open: the next look lists it.
  state.programs = [program()]
  cleanup(); showWorkspace('key'); send.mockClear(); await open()
  expect(screen.queryByRole('button', { name: 'Add Solum to Antigravity…' })).toBeNull()
  state.programs = [program(), program({ cli: 'antigravity', name: 'Antigravity', file: '/Users/me/.gemini/config/mcp_config.json' })]
  await act(async () => { window.dispatchEvent(new Event('focus')); await new Promise(done => setTimeout(done, 25)) })
  screen.getByRole('button', { name: 'Add Solum to Antigravity…' })
})

it('opens what an agent may read and do from its row in one press', async () => {
  state.programs = [added({ lastSeenAt: AT })]
  await open()
  expect(screen.queryByRole('region', { name: 'What Claude Code can read' })).toBeNull()
  fireEvent.click(screen.getByText('What Claude Code may read and do')); await settle()
  const rights = screen.getByRole('region', { name: 'What Claude Code can read' })
  expect(rights).toBeTruthy()
  expect(send.mock.calls.some(([url]) => url.endsWith('/forest-grants'))).toBe(true)
})

it('lets another agent in by a name, with its command and the lines to copy', async () => {
  await open(); fireEvent.click(screen.getByText('Another agent')); await settle()
  fireEvent.change(screen.getByRole('textbox', { name: 'Name of the agent' }), { target: { value: 'My script' } })
  answer = () => Response.json({ id: ID, state: { ...state, others: [{ id: ID, name: 'My script', createdAt: AT, command: `${LAUNCHER} ${ID}`, config: '{"mcpServers":{}}' }] } })
  await click('Let it in')
  expect(changes()).toEqual([['POST', 'local-agents', { name: 'My script' }, '1']])
  expect(screen.getByRole('list', { name: 'Other agents that you have let in' }).textContent).toContain(`${LAUNCHER} ${ID}`)
  await click('End the access of My script…'); expect(changes()).toHaveLength(1)
  answer = () => Response.json({ state })
  await click('End access')
  expect(changes()[1]).toEqual(['DELETE', `local-agents/${ID}`, undefined, '1'])
  expect(screen.queryByRole('list', { name: 'Other agents that you have let in' })).toBeNull()
})

it('says so when agents are switched off, and on a computer where it cannot be done', async () => {
  state = { ...state, supported: false, programs: [added()] }
  await open(false)
  expect(card().textContent).toContain('Access for agents is switched off in Settings'); expect(card().textContent).toContain('on Windows yet'); expect(within(card()).getByText('Switched off')).toBeTruthy()
  expect((screen.getByRole('button', { name: 'Let it in' }) as HTMLButtonElement).disabled).toBe(true)
})
