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
const server: Permission = { id: 'mcp:m', revision: 'r-mcp:m', kind: 'mcp-server', name: 'Mail', level: 'on', server: 'm', place: 'npx mail', toolsOff: 3, secrets: ['KEY'], since: at, tracked: true }
const tool = (name: string, more: Partial<Permission> = {}): Permission => ({ id: `mcp:m:${name}`, revision: `r-mcp:m:${name}`, kind: 'mcp-tool', name: `Mail: ${name}`, tool: name, server: 'm', digest: 'd-' + name, level: 'ask', readOnly: true, since: at, tracked: true, ...more })
const agents: Permission = { id: 'agents', revision: 'r-agents', kind: 'agents', name: '', level: 'on', since: at, before: true, tracked: true }
let permissions: Permission[], failed: { id: string; error: string }[], entries: PermissionLogEntry[], webSearchedAt: string | undefined
/** What solumd answers. The real api.ts asks it. */
const send = vi.fn(async (url: string, init: RequestInit = {}) => {
  const path = url.replace('/api/', ''), body = init.body ? JSON.parse(init.body as string) : undefined
  const list = () => ({ recordedSince: '2026-12-01T00:00:00Z', permissions, webSearchedAt })
  if (path === 'permissions') return Response.json(list())
  if (path === 'permissions/revoke') {
    const ids = (body.items as { id: string }[]).map(({ id }) => id)
    permissions = permissions.filter(({ id, server }) => failed.some(item => item.id === id) || !ids.includes(id) && !ids.includes(`mcp:${server}`))
    return Response.json({ ...list(), failed })
  }
  if (path.startsWith('permissions/log')) return Response.json(path.includes('before') ? { entries: [{ ...entries[0], number: 1 }] } : { entries, next: 2 })
  if (path.startsWith('mcp/servers/')) { permissions = permissions.map(item => item.tool === body.tool ? { ...item, level: body.mode } : item); return Response.json({ server: {} }) }
  return Response.json({ error: 'Not for this test.' }, { status: 404 })
})
const sent = (path: string) => send.mock.calls.filter(([url]) => url === '/api/' + path).map(([, init]) => init!.body ? JSON.parse(init!.body as string) : undefined)
const refresh = vi.fn(async () => {})
const open = async (shown = data) => { render(<WorkspaceApi value={apiOf('key')}><PermissionCenter data={shown} refresh={refresh}/></WorkspaceApi>); await waitFor(() => expect(screen.queryByText('Loading…')).toBeNull()) }
const click = (name: string | RegExp) => act(async () => { fireEvent.click(screen.getByRole('button', { name })) })
const frame = () => act(async () => { await new Promise(done => requestAnimationFrame(() => done(undefined))) })
const text = () => document.body.textContent!

beforeEach(() => {
  permissions = [server, tool('send', { level: 'free', readOnly: false, description: 'Sends a mail', exact: 1, lastUsed: '2026-12-03T10:00:00Z' }), tool('find'), agents, { id: 'capture', revision: 'r-capture', kind: 'capture', name: '', level: 'on', tracked: false }]
  failed = []; webSearchedAt = undefined; entries = [{ number: 2, at, event: 'denied', subject: 'mcp:m:send', name: 'Mail: send', by: 'user' }, { number: 3, at, event: 'used', subject: 'agents', name: 'db_query', by: 'mcp_http' }]
  vi.stubGlobal('fetch', send); showWorkspace('key'); act(() => initializeI18n().setPreference('en'))
  window.matchMedia = vi.fn(() => Object.assign(new EventTarget(), { matches: false })) as unknown as typeof window.matchMedia
  HTMLDialogElement.prototype.showModal = function () { this.open = true }; HTMLDialogElement.prototype.close = function () { this.open = false }
})
afterEach(() => { cleanup(); showWorkspace(undefined); send.mockClear(); refresh.mockClear(); vi.unstubAllGlobals(); vi.restoreAllMocks(); vi.useRealTimers() })

it('lists the whisper.cpp that may turn recordings into text, with its path and a way to take it back', async () => {
  permissions = [{ id: 'speech-program', revision: 'r', kind: 'speech-program', name: 'whisper.cpp', level: 'on', place: '/opt/tools/whisper-cli', tracked: false }]
  await open(); expect(text()).toContain('as long as it is the same file'); expect(text()).toContain('/opt/tools/whisper-cli'); expect(text()).toContain('until you say yes to a program again')
  fireEvent.click(screen.getByRole('button', { name: 'Take back: whisper.cpp' })); await waitFor(() => expect(sent('permissions/revoke')).toHaveLength(1)); expect(sent('permissions/revoke')).toEqual([{ items: [{ id: 'speech-program', revision: 'r' }] }])
})
it('lists the search of the web in Home while it is allowed, and says of a meeting, tools, speech and jobs what is so', async () => {
  permissions = [{ id: 'web', revision: 'r', kind: 'web', name: '', level: 'on', tracked: true }]
  await open()
  const items = () => [...screen.getByRole('heading', { name: 'What has no standing permission' }).parentElement!.querySelectorAll('li')].map(({ textContent }) => textContent!.trim())
  expect(text()).toContain('When your message needs it, Claude Code and Codex search the web in Home. The words of the search leave this computer.')
  expect(text()).toContain('Since when is not known · No search is in the list of what was sent.')
  expect(items()).toEqual(['Search of the web in a meeting: only where you switch it on, and only until that ends.', 'Your tools: each call asks first, unless you have let the tool run by itself.', 'Speech recognition: only while you let it listen. It asks first when the sound could leave this computer.',
    'Jobs of the scheduler: a job sends something only through a model, a messenger or a plugin that you have chosen for it.'])
  // Switched off, it is not in the list any more, and the last search is said where that of a meeting is.
  webSearchedAt = '2026-12-03T10:00:00Z'; await click('Take back: Search of the web')
  await waitFor(() => expect(sent('permissions/revoke')).toEqual([{ items: [{ id: 'web', revision: 'r' }] }]))
  expect(text()).not.toContain('When your message needs it'); expect(items()[0]).toMatch(/only until that ends\. Last recorded use: Dec 3, 2026/)
  cleanup(); await open({ ...data, settings: { ...DEFAULT_SOLUM_SETTINGS, general: { ...DEFAULT_SOLUM_SETTINGS.general, voiceElsewhere: true } } })
  expect(items()[2]).toBe('Speech recognition: only while you let it listen. You have allowed one that may send the sound to its maker.')
})
it('says in plain words what may do what, since when, and when it was used only where that is known', async () => {
  await open()
  for (const words of ['Solum starts this program with all your rights', 'It gets these secrets of yours: KEY', 'Tools that are off: 3', 'Runs by itself', 'It may change something.', 'Only the exact call you allowed goes without a question. Any other call asks again.', 'In the words of the server: Sends a mail', 'Asks each time', 'Memory pages need your yes for each agent',
    'Since when is not known · Solum does not write down when it is used', 'Solum keeps pictures and text of the whole screen in use, unless you pause it.']) expect(text()).toContain(words)
  expect(text()).toMatch(/Last recorded use: Dec 3, 2026/); expect(text()).toMatch(/Already so on Dec 2, 2026.*, when this log began · No use recorded since (Nov 30|Dec 1)/)
  expect([...document.querySelectorAll('h3')].map(({ textContent }) => textContent)).toEqual(['Tools of MCP servers', 'Other agents over MCP', 'This computer', 'What has no standing permission'])
})

it('takes one back at once, puts the focus where the outcome is said, and lets a tool ask again', async () => {
  await open()
  await click('Ask each time again: Mail: send'); await frame()
  expect(sent('mcp/servers/m')).toEqual([{ tool: 'send', digest: 'd-send', mode: 'ask' }]); expect(screen.queryByText('Runs by itself')).toBeNull()
  await click('Take back: Mail: send'); await frame()
  expect(sent('permissions/revoke')).toEqual([{ items: [{ id: 'mcp:m:send', revision: 'r-mcp:m:send' }] }]); expect(refresh).toHaveBeenCalled()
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
  permissions = [...permissions, { id: 'backup', revision: 'r-backup', kind: 'backup', name: '', level: 'on', place: '/b', tracked: true }]; failed = [{ id: 'agents', error: 'Busy' }]
  await act(async () => { window.dispatchEvent(new Event('focus')) })
  expect(question()!.textContent).not.toContain('Scheduled backups')
  await click('Take all of it back')
  expect(sent('permissions/revoke')).toEqual([{ items: [{ id: 'mcp:m', revision: 'r-mcp:m' }, { id: 'agents', revision: 'r-agents' }, { id: 'capture', revision: 'r-capture' }] }]); expect(off).toHaveBeenCalledExactlyOnceWith(false)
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
  permissions = [server, ...Array.from({ length: 400 }, (_, index) => tool('tool-' + index)), { ...agents, place: '/Users/a/메모'.normalize('NFD') }]
  await open()
  const group = screen.getByText('Allowed tools of Mail: 400').closest('details')!; expect(group.open).toBe(false)
  fireEvent.change(screen.getByRole('searchbox', { name: 'Find a permission' }), { target: { value: 'tool-399' } })
  const found = screen.getByText('Allowed tools of Mail: 400').closest('details')!
  expect([found.open, within(found).getAllByRole('listitem').length, screen.queryByText('Read the workspace and propose')]).toEqual([true, 1, null])
  fireEvent.change(screen.getByRole('searchbox', { name: 'Find a permission' }), { target: { value: 'nowhere' } }); screen.getByText('Nothing here.')
  // The Finder keeps Korean in parts, and people type it whole.
  fireEvent.change(screen.getByRole('searchbox', { name: 'Find a permission' }), { target: { value: '메모' } }); screen.getByText('Read the workspace and propose')
})

it('shows the record when it is asked for, by whom and in pages', async () => {
  await open(); expect(sent('permissions/log')).toEqual([])
  const details = screen.getByText('What was allowed, refused, taken back and used').closest('details')!
  details.open = true; fireEvent(details, new Event('toggle')); await screen.findByText('Mail: send', { selector: 'span' })
  expect([...details.querySelectorAll('li')].map(({ textContent }) => textContent!.replace(/^.*[AP]M/, ''))).toEqual(['RefusedMail: sendYou', 'UsedRead the workspace and propose: db_queryAn agent at the MCP address'])
  await click('Show more'); expect(details.querySelectorAll('li')).toHaveLength(3)
})

const call = (more: Partial<ToolCall> = {}): ToolCall => ({ id: '1', server: { id: 'm', name: 'Mail' }, tool: 'send', readOnly: false, input: { to: 'Kim' }, ...more })
it('shows each right of a paired device with the day since when, and in the record which one was given later or taken away', async () => {
  permissions = [{ id: 'device:d', revision: 'r-d', kind: 'device', name: 'Phone', level: 'on', may: ['note', 'done'], maySince: { note: at, done: '2026-12-05T10:00:00Z' }, since: at, tracked: true }, { id: 'device:e', revision: 'r-e', kind: 'device', name: 'Tablet', level: 'on', may: [], maySince: {}, since: at, tracked: true }]
  entries = [{ number: 2, at, event: 'granted', subject: 'device:d', name: 'Phone', capability: 'device_right', target: 'done', by: 'user' }, { number: 3, at, event: 'revoked', subject: 'device:d', name: 'Phone', capability: 'device_right', target: 'a newer one', by: 'user' }]
  await open()
  expect(text()).toMatch(/Write quick notes · Since Dec 2, 2026/); expect(text()).toMatch(/Check off tasks that are due today or overdue · Since Dec 5, 2026/); screen.getByText('It may do nothing now.')
  await act(async () => { const record = [...document.querySelectorAll('details')].find(({ textContent }) => textContent!.includes('What was allowed'))!; record.open = true; fireEvent(record, new Event('toggle')) })
  await screen.findByText('Phone may: Check off tasks that are due today or overdue'); screen.getByText('Phone may: a newer one')
})

it('allows a tool for good only after it has said what that means, and for another call only after another press', async () => {
  const decide = vi.fn(), page = render(<AllowCall call={call()} model="Claude" busy={false} decide={decide}/>)
  await click('Always allow this tool…'); expect(decide).not.toHaveBeenCalled(); expect(document.activeElement!.textContent).toBe('Always allow send of Mail?')
  expect(text()).toContain('It can send, change or delete something, and nobody can take that back.'); expect(screen.queryByRole('button', { name: 'Allow once' })).toBeNull()
  page.rerender(<AllowCall call={call({ id: '2', readOnly: true })} model="Claude" busy={false} decide={decide}/>); expect(screen.queryByRole('button', { name: 'Allow it always' })).toBeNull()
  await click('Always allow this tool…'); expect(text()).toContain('What it gets goes to its server.'); await click('Back'); await frame(); expect(document.activeElement!.textContent).toBe('Always allow this tool…')
  await click('Always allow this tool…'); await click('Allow it always'); expect(decide).toHaveBeenCalledExactlyOnceWith('always')
  page.rerender(<AllowCall call={call({ id: '3', readOnly: true, outside: true })} model="Claude" busy={false} decide={decide}/>); expect(text()).toContain('reaches outside')
  expect([alwaysOf(call(), 'always'), alwaysOf(call({ readOnly: true }), 'always'), alwaysOf(call({ readOnly: true, outside: true }), 'always'), alwaysOf(call(), true), alwaysOf(call(), 'always-to')]).toEqual([[{ warned: true, covers: 'any' }], [{ warned: false }], [{ warned: true, covers: 'any' }], [], [{ warned: true, covers: 'recipients' }]])
  cleanup(); render(<ToolsUsed steps={[{ server: 'Mail', tool: 'send', input: {}, outcome: 'failed', text: '', takenBack: true }]}/>); screen.getByText('You took the permission back while it ran, so Solum stopped it.')
})

it('offers a yes for whoever gets the call first, says when nobody can tell who gets it, and offers none where there is one already', async () => {
  const decide = vi.fn(), page = render(<AllowCall call={call({ to: ['mia@example.com', 'ben@example.com'] })} model="Claude" busy={false} decide={decide}/>)
  await click('Always allow this tool…'); expect(text()).toContain('only for calls that go to nobody but mia@example.com, ben@example.com, or for all'); expect(text()).toContain('one more short request before each such call')
  expect([...document.querySelectorAll('.actions button')].map(({ textContent }) => textContent)).toEqual(['Back', 'Always to mia@example.com, ben@example.com', 'Always, to anybody'])
  await click(/^Always to mia/); await click('Always, to anybody'); expect(decide.mock.calls).toEqual([['always-to'], ['always']])
  page.rerender(<AllowCall call={call({ id: '2' })} model="Claude" busy={false} decide={decide}/>)
  await click('Always allow this tool…'); expect(text()).toContain('Solum cannot tell who gets it, so it can also send to anybody.'); expect(screen.queryByRole('button', { name: 'Always, to anybody' })).toBeNull()
  for (const [doubt, words] of [['other', 'does not seem to come from'], ['unknown', 'could not find out whether'], ['again', 'was done already']] as const) {
    page.rerender(<AllowCall call={call({ id: doubt, doubt })} model="Claude" busy={false} decide={decide}/>); expect(text()).toContain(words)
    expect(screen.queryByRole('button', { name: 'Always allow this tool…' })).toBeNull(); screen.getByRole('button', { name: 'Allow once' })
  }
})

it('says in the list of what is allowed how far a yes for good goes', async () => {
  permissions = [server, tool('send', { level: 'free', readOnly: false, reach: ['mia@example.com'] }), tool('put', { level: 'free', readOnly: false, reach: 'any' })]
  await open(); expect(text()).toContain('to nobody but mia@example.com, when it fits'); expect(text()).toContain('whatever it is given and whoever gets it'); expect(text()).not.toContain('Only the exact call')
})

it('sends a yes for good with whether the user was warned, in the chat and in a meeting, and is reached from Settings', async () => {
  const api = apiOf('key')
  await Promise.allSettled([api.decideCall('1', true, { warned: true }), api.decideCall('2', false), api.decideTurnCall('3', true, undefined, { warned: false })])
  expect([sent('chat/calls/1'), sent('chat/calls/2'), sent('chat/calls/3')]).toEqual([[{ approved: true, always: true, warned: true }], [{ approved: false }], [{ approved: true, always: true, warned: false }]])
  const go = vi.fn(), settings = structuredClone(DEFAULT_SOLUM_SETTINGS)
  render(<SettingsModal data={{ workspaceKey: "key", settings, models: [], memoryStatuses: [], jobs: [], capture: { supported: false, state: "off", permission: "unknown" } } as unknown as Bootstrap} initialTab="privacy" close={vi.fn()} onSettings={vi.fn()} openPermissions={go}/>)
  await click('Look at it'); expect(go).toHaveBeenCalled()
})

const rule = (id: string, level: Permission['level'], more: Partial<Permission> = {}): Permission => ({ id: 'rule:' + id, revision: 'r-rule:' + id, kind: 'rule', name: 'Mail', subject: 'mcp_server', capability: 'read_files', place: '/notes', level, since: at, tracked: level === 'always', ...more })

it('shows rules with exactly what they cover, and never counts a refusal as something to take back with the rest', async () => {
  permissions = [rule('1', 'always', { lastUsed: '2026-12-03T10:00:00Z' }), rule('2', 'once', { subject: 'skill', name: 'Tidy', capability: 'run_commands', place: 'tidy up' }), rule('3', 'deny', { capability: 'send_messages', place: '*' })]
  entries = [{ number: 5, at, event: 'reset', subject: '', name: '', by: 'user' }, { number: 4, at, event: 'granted', subject: 'mcp_server:m', name: 'Mail', capability: 'send_messages', target: '*', level: 'deny', by: 'user' }, { number: 3, at, event: 'revoked', subject: 'skill:s', name: 'Tidy', capability: 'run_commands', target: 'tidy up', level: 'once', by: 'a script' }]
  await open()
  const rows = screen.getByText('Rules that you have set').parentElement!.querySelectorAll('ul.divide-y > li')
  expect([...rows].map(({ textContent }) => textContent)).toEqual([
    expect.stringMatching(/^MailRuns by itselfMCP server · Read files\/notes.*Solum asks again the next time.*Last recorded use/), expect.stringMatching(/^TidyAllowed onceSkill · Run a commandtidy up/), expect.stringMatching(/^MailRefusedMCP server · Send messagesWithout a limit/)])
  expect(rows[1]!.textContent).not.toMatch(/recorded|write down/)
  await click('Take everything back')
  expect([...screen.getByRole('group', { name: 'Take all of this back?' }).querySelectorAll('li strong')].map(({ textContent }) => textContent)).toEqual(['Mail', 'Tidy'])
  await click('Take all of it back')
  expect(sent('permissions/revoke')).toEqual([{ items: [{ id: 'rule:1', revision: 'r-rule:1' }, { id: 'rule:2', revision: 'r-rule:2' }] }]); expect(text()).toContain('Nothing may act or reach beyond this workspace')
  expect((screen.getByRole('button', { name: 'Take everything back' }) as HTMLButtonElement).disabled).toBe(true)
  fireEvent.click(screen.getByText('What was allowed, refused, taken back and used')); const log = screen.getByText('What was allowed, refused, taken back and used').closest('details')!; act(() => { log.open = true; fireEvent(log, new Event('toggle')) })
  await waitFor(() => expect([...log.querySelectorAll('li')].map(({ textContent }) => textContent!.replace(/^.*?[AP]M/, ''))).toEqual(['All rules were removedYou', 'Refused from now onMail · Send messages · Without a limitYou', 'Taken backTidy · Run a command · tidy upa script']))
  await click('Remove the refusal: Mail'); expect(sent('permissions/revoke').at(-1)).toEqual({ items: [{ id: 'rule:3', revision: 'r-rule:3' }] })
})

it('takes back the rest when this window cannot do its part, and looks again when solumd gives no answer', async () => {
  vi.spyOn(nativeNotices, 'enabled').mockReturnValue(true); vi.spyOn(nativeNotices, 'setEnabled').mockResolvedValue('unavailable')
  permissions = [agents]
  await open(); await click('Take everything back'); await click('Take all of it back')
  expect(sent('permissions/revoke')).toEqual([{ items: [{ id: 'agents', revision: 'r-agents' }] }]); expect(screen.getByRole('alert').textContent).toMatch(/^This could not be taken back:System notifications: It is still allowed/)
  expect(screen.getByRole('status').textContent).toBe('Taken back: 1')
  permissions = [agents]; await act(async () => { window.dispatchEvent(new Event('focus')) })
  send.mockImplementationOnce(async () => { permissions = []; throw new TypeError('Failed to fetch') })
  await click('Take back: Read the workspace and propose')
  await waitFor(() => expect(screen.queryByRole('button', { name: 'Take back: Read the workspace and propose' })).toBeNull())
  expect(screen.getAllByRole('alert')[0]!.textContent).not.toBe('')
})
