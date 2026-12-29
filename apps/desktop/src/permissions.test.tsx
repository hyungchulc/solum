// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { DEFAULT_SOLUM_SETTINGS } from '../../../packages/core/src/settings/settings'
import { apiOf, showWorkspace, type Bootstrap, type Permission, type PermissionLogEntry, type ToolCall } from './api'
import { AllowCall, alwaysOf, ToolsUsed } from './components/ChatTools'
import { PermissionCenter } from './components/PermissionCenter'
import { SettingsModal } from './components/SettingsModal'
import { initializeI18n } from './i18n'
import { nativeNotices } from './nativeNotices'
import { WorkspaceApi } from './workspace'

const at = '2026-12-02T10:00:00Z', data = { models: [{ id: 'claude', name: 'Claude Code' }] } as unknown as Bootstrap
const server: Permission = { id: 'mcp:m', kind: 'mcp-server', name: 'Mail', level: 'on', server: 'm', place: 'npx mail', toolsOff: 3, secrets: ['KEY'], since: at, tracked: true }
const tool = (name: string, more: Partial<Permission> = {}): Permission => ({ id: `mcp:m:${name}`, kind: 'mcp-tool', name: `Mail: ${name}`, tool: name, server: 'm', digest: 'd-' + name, level: 'ask', readOnly: true, since: at, tracked: true, ...more })
const agents: Permission = { id: 'agents', kind: 'agents', name: '', level: 'on', since: at, before: true, tracked: true }
let permissions: Permission[], failed: { id: string; error: string }[], entries: PermissionLogEntry[]
/** What solumd answers. The real api.ts asks it. */
const send = vi.fn(async (url: string, init: RequestInit = {}) => {
  const path = url.replace('/api/', ''), body = init.body ? JSON.parse(init.body as string) : undefined
  const list = () => ({ recordedSince: '2026-12-01T00:00:00Z', permissions })
  if (path === 'permissions') return Response.json(list())
  if (path === 'permissions/revoke') {
    permissions = permissions.filter(({ id, server }) => failed.some(item => item.id === id) || !body.ids.includes(id) && !body.ids.includes(`mcp:${server}`))
    return Response.json({ ...list(), failed })
  }
  if (path.startsWith('permissions/log')) return Response.json(path.includes('before') ? { entries: [{ ...entries[0], number: 1 }] } : { entries, next: 2 })
  if (path.startsWith('mcp/servers/')) { permissions = permissions.map(item => item.tool === body.tool ? { ...item, level: body.mode } : item); return Response.json({ server: {} }) }
  return Response.json({ error: 'Not for this test.' }, { status: 404 })
})
const sent = (path: string) => send.mock.calls.filter(([url]) => url === '/api/' + path).map(([, init]) => init!.body ? JSON.parse(init!.body as string) : undefined)
const refresh = vi.fn(async () => {})
const open = async () => { render(<WorkspaceApi value={apiOf('key')}><PermissionCenter data={data} refresh={refresh}/></WorkspaceApi>); await waitFor(() => expect(screen.queryByText('Loading…')).toBeNull()) }
const click = (name: string | RegExp) => act(async () => { fireEvent.click(screen.getByRole('button', { name })) })
const frame = () => act(async () => { await new Promise(done => requestAnimationFrame(() => done(undefined))) })
const text = () => document.body.textContent!

beforeEach(() => {
  permissions = [server, tool('send', { level: 'free', readOnly: false, description: 'Sends a mail', lastUsed: '2026-12-03T10:00:00Z' }), tool('find'), agents, { id: 'capture', kind: 'capture', name: '', level: 'on', tracked: false }]
  failed = []; entries = [{ number: 2, at, event: 'deny', subject: 'mcp:m:send', name: 'Mail: send', by: 'user' }, { number: 3, at, event: 'use', subject: 'agents', name: 'db_query', by: 'mcp_http' }]
  vi.stubGlobal('fetch', send); showWorkspace('key'); act(() => initializeI18n().setPreference('en'))
  window.matchMedia = vi.fn(() => Object.assign(new EventTarget(), { matches: false })) as unknown as typeof window.matchMedia
  HTMLDialogElement.prototype.showModal = function () { this.open = true }; HTMLDialogElement.prototype.close = function () { this.open = false }
})
afterEach(() => { cleanup(); showWorkspace(undefined); send.mockClear(); refresh.mockClear(); vi.unstubAllGlobals(); vi.restoreAllMocks(); vi.useRealTimers() })

it('says in plain words what may do what, since when, and when it was used only where that is known', async () => {
  await open()
  for (const words of ['Solum starts this program with all your rights', 'It gets these secrets of yours: KEY', 'Tools that are off: 3', 'Runs by itself', 'It may change something.', 'In the words of the server: Sends a mail', 'Asks each time', 'propose changes to memory',
    'Since when is not known · Solum does not write down when it is used', 'This version records nothing yet']) expect(text()).toContain(words)
  expect(text()).toMatch(/Last recorded use: Dec 3, 2026/); expect(text()).toMatch(/Already so on Dec 2, 2026.*, when this record began · No use recorded since (Nov 30|Dec 1)/)
  expect([...document.querySelectorAll('h3')].map(({ textContent }) => textContent)).toEqual(['Tools of MCP servers', 'Other agents over MCP', 'This computer', 'What has no standing permission'])
})

it('takes one back at once, puts the focus where the outcome is said, and lets a tool ask again', async () => {
  await open()
  await click('Ask each time again: Mail: send'); await frame()
  expect(sent('mcp/servers/m')).toEqual([{ tool: 'send', digest: 'd-send', mode: 'ask' }]); expect(screen.queryByText('Runs by itself')).toBeNull()
  await click('Take back: Mail: send'); await frame()
  expect(sent('permissions/revoke')).toEqual([{ ids: ['mcp:m:send'] }]); expect(refresh).toHaveBeenCalled()
  expect([document.activeElement!.getAttribute('role'), document.activeElement!.textContent]).toEqual(['status', 'Taken back: 1 (Mail: send)'])
  expect(screen.queryByRole('button', { name: 'Take back: Mail: send' })).toBeNull(); screen.getByRole('button', { name: 'Take back: Mail: find' })
})

it('takes back everything only after a list, only what was on it, and says what could not be', async () => {
  vi.spyOn(nativeNotices, 'enabled').mockReturnValueOnce(true).mockReturnValueOnce(true).mockReturnValueOnce(true).mockReturnValue(false); const off = vi.spyOn(nativeNotices, 'setEnabled').mockResolvedValue('disabled')
  await open(); await click('Take everything back')
  const question = () => screen.queryByRole('group', { name: 'Take all of this back?' })
  expect(document.activeElement!.textContent).toBe('Take all of this back?'); expect(sent('permissions/revoke')).toEqual([])
  expect([...question()!.querySelectorAll('li strong')].map(({ textContent }) => textContent)).toEqual(['Mail', 'Read the workspace and propose', 'Capture of the screen', 'System notifications'])
  expect(question()!.textContent).toContain('allowed tools: 2')
  fireEvent.keyDown(document.activeElement!, { key: 'Escape' }); await frame()
  expect([question(), document.activeElement!.textContent]).toEqual([null, 'Take everything back'])
  await click('Take everything back')
  // Another window allows something meanwhile. The user has not seen it in the question.
  permissions = [...permissions, { id: 'backup', kind: 'backup', name: '', level: 'on', place: '/b', tracked: true }]; failed = [{ id: 'agents', error: 'Busy' }]
  await act(async () => { window.dispatchEvent(new Event('focus')) })
  expect(question()!.textContent).not.toContain('Scheduled backups')
  await click('Take all of it back')
  expect(sent('permissions/revoke')).toEqual([{ ids: ['mcp:m', 'agents', 'capture'] }]); expect(off).toHaveBeenCalledExactlyOnceWith(false)
  expect(screen.getByRole('alert').textContent).toBe('This could not be taken back:Read the workspace and propose: Busy'); expect(screen.getByRole('status').textContent).toBe('Taken back: 3')
  screen.getByRole('button', { name: 'Take back: Scheduled backups' })
})

it('follows what another window does, and never shows or changes another workspace', async () => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
  await open(); permissions = [agents]
  await act(async () => { vi.advanceTimersByTime(10_000) }); await waitFor(() => expect(text()).not.toContain('Mail'))
  act(() => showWorkspace('another')); send.mockClear()
  await click('Take back: Read the workspace and propose')
  expect(send).not.toHaveBeenCalled(); expect(screen.getByRole('alert').textContent).toContain('Nothing was done')
})

it('stays usable with hundreds of tools, by a search that opens what it finds', async () => {
  permissions = [server, ...Array.from({ length: 400 }, (_, index) => tool('tool-' + index)), agents]
  await open()
  const group = screen.getByText('Allowed tools of Mail: 400').closest('details')!; expect(group.open).toBe(false)
  fireEvent.change(screen.getByRole('searchbox', { name: 'Find a permission' }), { target: { value: 'tool-399' } })
  const found = screen.getByText('Allowed tools of Mail: 400').closest('details')!
  expect([found.open, within(found).getAllByRole('listitem').length, screen.queryByText('Read the workspace and propose')]).toEqual([true, 1, null])
  fireEvent.change(screen.getByRole('searchbox', { name: 'Find a permission' }), { target: { value: 'nowhere' } }); screen.getByText('Nothing here.')
})

it('shows the record when it is asked for, by whom and in pages', async () => {
  await open(); expect(sent('permissions/log')).toEqual([])
  const details = screen.getByText('What was allowed, refused, taken back and used').closest('details')!
  details.open = true; fireEvent(details, new Event('toggle')); await screen.findByText('Mail: send', { selector: 'span' })
  expect([...details.querySelectorAll('li')].map(({ textContent }) => textContent!.replace(/^.*[AP]M/, ''))).toEqual(['RefusedMail: sendYou', 'UsedRead the workspace and propose: db_queryAn agent at the MCP address'])
  await click('Show more'); expect(details.querySelectorAll('li')).toHaveLength(3)
})

const call = (more: Partial<ToolCall> = {}): ToolCall => ({ id: '1', server: { id: 'm', name: 'Mail' }, tool: 'send', readOnly: false, input: { to: 'Kim' }, ...more })
it('allows a tool for good only after it has said what that means, and for another call only after another press', async () => {
  const decide = vi.fn(), page = render(<AllowCall call={call()} model="Claude" busy={false} decide={decide}/>)
  await click('Always allow this tool…'); expect(decide).not.toHaveBeenCalled(); expect(document.activeElement!.textContent).toBe('Always allow send of Mail?')
  expect(text()).toContain('It can send, change or delete something, and nobody can take that back.'); expect(screen.queryByRole('button', { name: 'Allow once' })).toBeNull()
  page.rerender(<AllowCall call={call({ id: '2', readOnly: true })} model="Claude" busy={false} decide={decide}/>); expect(screen.queryByRole('button', { name: 'Allow it always' })).toBeNull()
  await click('Always allow this tool…'); expect(text()).toContain('What it gets goes to its server.'); await click('Back'); await frame(); expect(document.activeElement!.textContent).toBe('Always allow this tool…')
  await click('Always allow this tool…'); await click('Allow it always'); expect(decide).toHaveBeenCalledExactlyOnceWith('always')
  page.rerender(<AllowCall call={call({ id: '3', readOnly: true, outside: true })} model="Claude" busy={false} decide={decide}/>); expect(text()).toContain('reaches outside')
  expect([alwaysOf(call(), 'always'), alwaysOf(call({ readOnly: true }), 'always'), alwaysOf(call({ readOnly: true, outside: true }), 'always'), alwaysOf(call(), true)]).toEqual([[{ warned: true }], [{ warned: false }], [{ warned: true }], []])
  cleanup(); render(<ToolsUsed steps={[{ server: 'Mail', tool: 'send', input: {}, outcome: 'failed', text: '', takenBack: true }]}/>); screen.getByText('You took the permission back while it ran, so Solum stopped it.')
})

it('sends a yes for good with whether the user was warned, in the chat and in a meeting, and is reached from Settings', async () => {
  const api = apiOf('key')
  await Promise.allSettled([api.decideCall('1', true, { warned: true }), api.decideCall('2', false), api.decideTurnCall('3', true, undefined, { warned: false })])
  expect([sent('chat/calls/1'), sent('chat/calls/2'), sent('chat/calls/3')]).toEqual([[{ approved: true, always: true, warned: true }], [{ approved: false }], [{ approved: true, always: true, warned: false }]])
  const go = vi.fn(), settings = structuredClone(DEFAULT_SOLUM_SETTINGS)
  render(<SettingsModal data={{ settings, models: [], memoryStatuses: [], jobs: [] } as unknown as Bootstrap} initialTab="privacy" close={vi.fn()} onSettings={vi.fn()} openPermissions={go}/>)
  await click('Look at it'); expect(go).toHaveBeenCalled()
})
