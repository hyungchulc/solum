// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_SOLUM_SETTINGS } from '../../../packages/core/src/settings/settings'
import { api, apiOf, showWorkspace, type Bootstrap, type Conversation, type ConversationTurn, type McpServerInfo, type ProfileShort, type ProfileView } from './api'
import { HomeView } from './components/HomeView'
import { ProfilesPanel } from './components/ProfilesPanel'

const models = [{ id: 'claude', name: 'Claude', kind: 'cli', available: true, note: '' }, { id: 'codex', name: 'Codex', kind: 'cli', available: true, note: '' }, { id: 'solum-local', name: 'Solum Local', kind: 'builtin', available: true, note: '' }]
const short = (id: string, extra: Partial<ProfileShort> = {}): ProfileShort => ({ id, name: id, digest: 'd-' + id, defaultModel: 'claude', onDeviceOnly: false, webSearch: true, memory: {}, hasRules: false, folders: [], ...extra })
const none = short('default', { name: 'Default', digest: '' })
const boot = (profiles: ProfileShort[]) => ({ workspaceDir: '/w', workspaceKey: 'k', models, profiles, evaluatedDashboards: [], savedViews: [], records: [], memoryStatuses: [{ kind: 'memory-forest', rootDir: '/w/forest' }, { kind: 'llm-wiki', rootDir: '/w/wiki' }], settings: structuredClone(DEFAULT_SOLUM_SETTINGS) }) as unknown as Bootstrap
const server = (tools: [string, 'off' | 'ask'][]) => ({ id: 's1', name: 'Mail', enabled: true, secrets: [], offs: 0, check: {}, tools: tools.map(([name, mode]) => ({ name, mode, digest: name, readOnly: false, inputSchema: {} })) }) as unknown as McpServerInfo
const click = (name: string | RegExp) => act(async () => { fireEvent.click(screen.getByRole('button', { name })) })
const select = (name: string, value: string) => act(async () => { fireEvent.change(screen.getByRole('combobox', { name }), { target: { value } }) })

beforeEach(() => { vi.spyOn(api, 'mcpServers').mockResolvedValue({ servers: [], grants: { chat: 'c', meeting: 'm' } }) })
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); window.localStorage.clear() })

describe('the profile of a chat', () => {
  const chat = (extra: Partial<Conversation> = {}): Conversation => ({ id: 'a', title: 'Chat a', pinned: false, onDevice: false, createdAt: '', updatedAt: '', ...extra })
  const turn = (message: string, extra: Partial<ConversationTurn> = {}): ConversationTurn => ({ message, reply: 'Re ' + message, modelUsed: 'claude', onDevice: false, context: [], files: [], createdAt: '', ...extra })
  const props = { refresh: vi.fn(async () => {}), visible: true, picked: '', defaultModel: 'solum-local', selectModel: vi.fn() }
  const reply = (extra: object = {}) => ({ reply: 'Yes', modelUsed: 'claude', contextSnippets: [], conversation: chat(), ...extra })
  const write = async (text: string) => { fireEvent.change(screen.getByRole('textbox', { name: 'Message Solum' }), { target: { value: text } }); await click('Send message') }
  const box = (name: string) => screen.getByRole('checkbox', { name }) as HTMLInputElement
  const picker = () => screen.queryByRole('combobox', { name: 'Project profile' }) as HTMLSelectElement | null
  const openChat = async () => { await click('Chats'); const row = await screen.findByRole('button', { name: /^Chat a/ }); await act(async () => { fireEvent.click(row) }) }

  it('is chosen next to the model, says what it changes, and goes along as the user saw it', async () => {
    const send = vi.spyOn(api, 'chat').mockResolvedValue(reply()), work = short('w', { name: 'Work', models: ['claude'], webSearch: false, memory: null, hasRules: true, folders: ['/projects/acme'] })
    const page = render(<HomeView {...props} data={boot([none])}/>)
    expect(picker()).toBeNull()
    page.rerender(<HomeView {...props} data={boot([none, work])}/>)
    expect(picker()!.value).toBe('default')
    await write('Plain'); expect(send).toHaveBeenLastCalledWith('Plain', undefined, [], false, undefined)
    await click('New chat'); props.selectModel.mockClear()
    // By its folder.
    await select('Project profile', 'folder:w:/projects/acme')
    expect(picker()!.value).toBe('w'); expect(props.selectModel).toHaveBeenCalledWith('')
    screen.getByText(/Only these models: Claude\. No search of the web\. Reads no memory\. Adds rules of its own\./)
    const options = [...(screen.getByRole('combobox', { name: 'Chat model' }) as HTMLSelectElement).options].map(({ textContent, disabled }) => [textContent, disabled])
    expect(options).toEqual([['Default of the profile: Claude', false], ['Claude', false], ['Codex · Not in this profile', true], ['Solum Local', false]])
    expect(box('Look it up on the web').disabled).toBe(true)
    await write('Hello'); expect(send).toHaveBeenLastCalledWith('Hello', undefined, [], false, undefined, undefined, undefined, undefined, undefined, work)
    // It stays for new chats and after a start, in this workspace only.
    cleanup(); render(<HomeView {...props} data={boot([none, work])}/>); expect(picker()!.value).toBe('w')
    cleanup(); render(<HomeView {...props} data={{ ...boot([none, work]), workspaceKey: 'other' }}/>); expect(picker()!.value).toBe('default')
  })

  it('takes no yes from another one along, and none from before it was changed', async () => {
    const a = short('a', { name: 'A' }), b = short('b', { name: 'B' }), grants: Record<string, string> = { a: 'ga', b: 'gb' }
    vi.mocked(api.mcpServers).mockImplementation(async (id = '') => ({ servers: [server([[id === 'a' ? 'read' : 'write', 'ask']])], grants: { chat: grants[id] ?? 'g', meeting: '' } }))
    const send = vi.spyOn(api, 'chat').mockResolvedValue(reply()), page = render(<HomeView {...props} data={boot([none, a, b])}/>)
    await select('Project profile', 'a')
    fireEvent.click(box('Look it up on the web')); fireEvent.click(box('Use my tools')); screen.getByText('Mail: read')
    await write('One'); expect(send).toHaveBeenLastCalledWith('One', undefined, [], false, undefined, 'claude', 'claude', 'ga', undefined, a)
    await select('Project profile', 'b')
    expect([box('Look it up on the web').checked, box('Use my tools').checked, screen.queryByText('Mail: read')]).toEqual([false, false, null])
    await select('Project profile', 'a')
    expect([box('Look it up on the web').checked, box('Use my tools').checked]).toEqual([false, false])
    fireEvent.click(box('Look it up on the web')); fireEvent.click(box('Use my tools'))
    await act(async () => { page.rerender(<HomeView {...props} data={boot([none, { ...a, digest: 'new' }, b])}/>) })
    expect([box('Look it up on the web').checked, box('Use my tools').checked]).toEqual([false, false])
  })

  it('keeps everything here when it says so, whatever the switch was', async () => {
    const send = vi.spyOn(api, 'chat').mockResolvedValue(reply()), here = short('h', { name: 'Here', onDeviceOnly: true })
    render(<HomeView {...props} data={boot([none, here])}/>)
    await select('Project profile', 'h')
    expect([box('Only on this computer').checked, box('Only on this computer').disabled]).toEqual([true, true])
    await write('Hi'); expect(send.mock.lastCall!.slice(3)).toEqual([true, undefined, undefined, undefined, undefined, undefined, here])
    await select('Project profile', 'default'); expect(box('Only on this computer').checked).toBe(false)
  })

  it('keeps back what waits in the chat when the profile lets nothing leave', async () => {
    const waits = { id: 1, message: 'Later', chosen: 'claude', web: false, files: [], state: 'waiting' as const, createdAt: '' }
    vi.spyOn(api, 'conversations').mockResolvedValue({ conversations: [chat()] }); vi.spyOn(api, 'conversation').mockResolvedValue({ conversation: chat(), turns: [turn('Before')], queue: [waits] })
    const hold = vi.spyOn(api, 'holdChat').mockResolvedValue({ queue: [{ ...waits, state: 'held' }] })
    render(<HomeView {...props} data={boot([none, short('a'), short('h', { onDeviceOnly: true })])}/>)
    await openChat(); await screen.findByText('Later')
    await select('Project profile', 'a'); expect(hold).not.toHaveBeenCalled()
    await select('Project profile', 'h'); expect(hold).toHaveBeenCalledExactlyOnceWith('a')
  })

  it('comes back with an earlier chat, and a deleted one sends nothing until another is chosen', async () => {
    const work = short('w', { name: 'Office' }), used = { id: 'w', name: 'Work', digest: 'old' }
    vi.spyOn(api, 'conversations').mockResolvedValue({ conversations: [chat({ profile: used })] })
    vi.spyOn(api, 'conversation').mockResolvedValue({ conversation: chat({ profile: used }), turns: [turn('Before'), turn('Then', { profile: used })] })
    const send = vi.spyOn(api, 'chat').mockResolvedValue(reply()), page = render(<HomeView {...props} data={boot([none, work])}/>)
    await openChat(); await screen.findByText('Re Then')
    expect(picker()!.value).toBe('w')
    screen.getByText(/Office · changed or deleted since/); screen.getByText(/What was written under another profile stays out\./)
    page.rerender(<HomeView {...props} data={boot([none])}/>)
    expect(picker()!.selectedOptions[0]!.textContent).toBe('Deleted profile: Work')
    expect(screen.getByRole('alert').textContent).toContain('This profile was deleted.')
    fireEvent.change(screen.getByRole('textbox', { name: 'Message Solum' }), { target: { value: 'More' } })
    fireEvent.keyDown(screen.getByRole('textbox', { name: 'Message Solum' }), { key: 'Enter' })
    expect([(screen.getByRole('button', { name: 'Send message' }) as HTMLButtonElement).disabled, send.mock.calls.length]).toEqual([true, 0])
    await select('Project profile', 'default'); await click('Send message')
    expect(send).toHaveBeenCalledExactlyOnceWith('More', undefined, [], false, 'a')
  })

  it('looks at the profile again when solumd says that it has changed, and keeps what was written', async () => {
    const refresh = vi.fn(async () => {}); vi.spyOn(api, 'chat').mockRejectedValue(Object.assign(new Error('Changed'), { status: 409 }))
    render(<HomeView {...props} refresh={refresh} data={boot([none, short('w')])}/>)
    await select('Project profile', 'w'); await write('Hello')
    expect(refresh).toHaveBeenCalledOnce(); screen.getByText('Changed')
    expect((screen.getByRole('textbox', { name: 'Message Solum' }) as HTMLTextAreaElement).value).toBe('Hello')
  })

  it('is always named to solumd, also the default one', async () => {
    const send = vi.fn(async (_: string, __: RequestInit) => new Response('{}')); vi.stubGlobal('fetch', send); showWorkspace('k')
    const here = apiOf('k'), body = () => JSON.parse(send.mock.lastCall![1].body as string)
    await here.chat('Hi', undefined, []); expect(body().profile).toEqual({ id: 'default' })
    await here.chat('Hi', undefined, [], false, undefined, undefined, undefined, undefined, undefined, short('w')); expect(body().profile).toEqual({ id: 'w', digest: 'd-w' })
    await here.unbindProfile('a b', '/x&y'); expect(send.mock.lastCall!.slice(0, 1)).toEqual(['/api/profiles/a%20b/folders?folder=%2Fx%26y'])
  })
})

describe('Settings, Profiles', () => {
  const view = (id: string, extra: Partial<ProfileView> = {}): ProfileView => ({ id, name: id, overrides: {}, values: extra.overrides ?? {}, sources: {}, version: 'v-' + id, folders: [], chats: 0, problems: [], createdAt: '', updatedAt: '', ...(id !== 'default' && { extends: 'default' }), ...extra })
  const usual = view('default', { name: 'Default' }), changed = vi.fn(async () => {})
  async function panel(profiles: ProfileView[], data = boot([none])) {
    vi.spyOn(api, 'profiles').mockResolvedValue({ profiles })
    const change = vi.spyOn(api, 'changeProfile').mockResolvedValue({ profiles })
    render(<ProfilesPanel data={data} settings={data.settings} changed={changed}/>)
    await screen.findByText('What Settings says.')
    return change
  }
  const row = (label: string) => within(screen.getByText(label, { selector: 'label' }).closest<HTMLElement>('.settings-row')!)

  it('shows where each setting comes from, changes one of them, and takes it back', async () => {
    const overrides = { models: { defaultProvider: 'claude', taskOverrides: { coding: 'codex' } }, harness: { global: 'Be kind.' } }
    const base = view('b', { name: 'Base', overrides: { privacy: { webSearch: false } }, sources: { 'privacy.webSearch': 'b' } })
    const work = view('w', { name: 'Work', extends: 'b', overrides, chats: 3, values: { ...overrides, privacy: { webSearch: false } }, sources: { 'models.defaultProvider': 'w', 'models.taskOverrides.coding': 'w', 'harness.global': 'w', 'privacy.webSearch': 'b' } })
    const change = await panel([usual, base, work])
    await click('Edit Work')
    row('Default provider').getByText('From the profile “Work”'); row('Search of the web').getByText('From the profile “Base”'); row('Routing mode').getByText('As in Settings')
    expect(row('Search of the web').queryByRole('button', { name: /^Reset/ })).toBeNull()
    expect((screen.getByRole('combobox', { name: 'Search of the web' }) as HTMLSelectElement).selectedOptions[0]!.textContent).toBe('Inherited: Never')
    expect((screen.getByRole('combobox', { name: 'Routing mode' }) as HTMLSelectElement).selectedOptions[0]!.textContent).toBe('Inherited: Manual')
    await select('Only on this computer', 'true')
    expect(change).toHaveBeenLastCalledWith(work, { overrides: { ...overrides, privacy: { onDeviceOnly: true } } }); expect(changed).toHaveBeenCalled()
    await click('Reset Coding'); expect(change).toHaveBeenLastCalledWith(work, { overrides: { models: { defaultProvider: 'claude' }, harness: { global: 'Be kind.' } } })
    await select('Add a model', 'codex'); expect(change).toHaveBeenLastCalledWith(work, { overrides: { ...overrides, allowedProviders: ['codex'] } })
    const rules = screen.getByRole('textbox', { name: 'Rules for Every model' }) as HTMLTextAreaElement
    expect(rules.value).toBe('Be kind.'); fireEvent.change(rules, { target: { value: 'Be brief.' } }); await click('Save rules')
    expect(change).toHaveBeenLastCalledWith(work, { overrides: { ...overrides, harness: { global: 'Be brief.' } } })
    await select('Based on', 'default'); expect(change).toHaveBeenLastCalledWith(work, { extends: 'default' })
  })

  it('chooses tools one by one from those that are on', async () => {
    vi.mocked(api.mcpServers).mockResolvedValue({ servers: [server([['read', 'ask'], ['write', 'ask'], ['drop', 'off']])], grants: { chat: '', meeting: '' } })
    const change = await panel([usual, view('w', { name: 'Work' })])
    await click('Edit Work')
    expect(screen.queryByText('Mail: drop')).toBeNull(); screen.getByText('All that are switched on')
    await act(async () => { fireEvent.click(screen.getByRole('checkbox', { name: 'Mail: write' })) })
    expect(change).toHaveBeenLastCalledWith(expect.anything(), { overrides: { enabledMcpServers: ['s1'], mcpTools: { s1: ['read'] } } })
    cleanup()
    const overrides = { enabledMcpServers: ['s1'], mcpTools: { s1: ['read'] } }, again = await panel([usual, view('w', { name: 'Work', overrides, sources: { enabledMcpServers: 'w', mcpTools: 'w' } })])
    await click('Edit Work'); screen.getByText('Tools: 1')
    await act(async () => { fireEvent.click(screen.getByRole('checkbox', { name: 'Mail: read' })) }); expect(again).toHaveBeenLastCalledWith(expect.anything(), { overrides: { enabledMcpServers: [], mcpTools: {} } })
    await click('Reset MCP servers and tools'); expect(again).toHaveBeenLastCalledWith(expect.anything(), { overrides: {} })
  })

  it('says what does not work here, and loads again after a refusal', async () => {
    const problems = [{ key: 'The memory {memory} is not connected here, so a chat with this profile is not sent.', params: { memory: 'team' } }] as ProfileView['problems']
    const change = await panel([usual, view('w', { name: 'Work', problems })])
    await click('Edit Work'); screen.getByText('The memory team is not connected here, so a chat with this profile is not sent.')
    change.mockRejectedValue(new Error('Changed somewhere else')); vi.mocked(api.profiles).mockClear(); await select('Read a memory', 'false')
    expect((await screen.findByRole('alert')).textContent).toBe('Changed somewhere else'); expect(api.profiles).toHaveBeenCalledOnce()
  })

  it('makes, copies, binds and deletes one, and says before that what happens to its chats', async () => {
    const work = view('w', { name: 'Work', chats: 3, folders: ['/projects/acme'] }), all = { profiles: [usual, work] }
    const make = vi.spyOn(api, 'createProfile').mockResolvedValue({ ...all, id: 'w' }), bind = vi.spyOn(api, 'bindProfile').mockResolvedValue(all), free = vi.spyOn(api, 'unbindProfile').mockResolvedValue(all), drop = vi.spyOn(api, 'deleteProfile').mockResolvedValue({ profiles: [usual] })
    await panel([usual, work]); screen.getByText('Chats: 3 · /projects/acme')
    fireEvent.change(screen.getByRole('textbox', { name: 'Name of the new profile' }), { target: { value: 'Work' } }); await click('Create'); expect(make).toHaveBeenLastCalledWith('Work')
    fireEvent.change(await screen.findByRole('textbox', { name: 'Whole path of a folder' }), { target: { value: '/projects/b' } }); await click('Add'); expect(bind).toHaveBeenCalledExactlyOnceWith('w', '/projects/b')
    await click('Remove /projects/acme'); expect(free).toHaveBeenCalledExactlyOnceWith('w', '/projects/acme')
    await click('Duplicate Work'); expect(make).toHaveBeenLastCalledWith('Copy of Work', 'w')
    await click('Delete Work'); expect(drop).not.toHaveBeenCalled()
    const ask = within(screen.getByRole('alertdialog')); ask.getByText(/^Its chats stay \(3\)/)
    await act(async () => { fireEvent.click(ask.getByRole('button', { name: 'Delete' })) }); expect(drop).toHaveBeenCalledExactlyOnceWith(work); expect(screen.queryByText('Chats: 3 · /projects/acme')).toBeNull()
  })

  it('imports a file only after it has shown all of it, and exports one', async () => {
    const preview = { name: 'Team', digest: 'x', overrides: { models: { defaultProvider: 'codex' }, enabledMcpServers: ['s1'], mcpTools: { s1: ['read'] }, privacy: { webSearch: false }, harness: { 'task:coding': 'Use tabs.' } }, notes: [{ key: 'Left out: there is no MCP server with the name {name} here.' as const, params: { name: 'Files' } }] }
    vi.mocked(api.mcpServers).mockResolvedValue({ servers: [server([['read', 'ask']])], grants: { chat: '', meeting: '' } })
    vi.spyOn(api, 'previewProfile').mockResolvedValue({ preview }); const make = vi.spyOn(api, 'importProfile').mockResolvedValue({ id: 'n', profiles: [usual, view('w', { name: 'Work' })] })
    await panel([usual, view('w', { name: 'Work' })])
    const give = () => act(async () => { fireEvent.change(document.querySelector('input[type=file]')!, { target: { files: [Object.assign(new File(['{}'], 'team.json'), { text: async () => '{"a":1}' })] } }) })
    await give(); const ask = within(await screen.findByRole('alertdialog'))
    for (const text of ['Codex', 'Mail: read', 'No', 'Use tabs.', 'Rules for Coding', 'Left out: there is no MCP server with the name Files here.']) ask.getByText(text)
    fireEvent.click(ask.getByRole('button', { name: 'Cancel' })); expect(make).not.toHaveBeenCalled()
    await give(); await act(async () => { fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Import' })) })
    expect(make).toHaveBeenCalledExactlyOnceWith('{"a":1}', 'x')
    vi.spyOn(api, 'exportProfile').mockResolvedValue({ name: 'Work/1', content: '{}' })
    const names: string[] = []; Object.assign(URL, { createObjectURL: () => 'blob:x', revokeObjectURL: vi.fn() })
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) { names.push(this.download) })
    await click('Export Work'); await waitFor(() => expect(names).toEqual(['Work_1.solum-profile.json']))
  })
})
