// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_SOLUM_SETTINGS } from '../../../packages/core/src/settings/settings'
import { api, apiOf, showWorkspace, type Bootstrap, type Conversation, type ConversationTurn, type McpServerInfo, type ProfileShort, type ProfileView } from './api'
import { homeConversationFixture, homeTurnFixture, mockHome } from './homeTestFixture'
import { HomeView } from './components/HomeView'
import { ProfilesPanel } from './components/ProfilesPanel'

const models = [{ id: 'claude', name: 'Claude', kind: 'cli', available: true, note: '' }, { id: 'codex', name: 'Codex', kind: 'cli', available: true, note: '' }, { id: 'auto', name: 'Auto', kind: 'builtin', available: true, note: '' }, { id: 'solum-local', name: 'Solum Local', kind: 'builtin', available: true, note: '' }]
const short = (id: string, extra: Partial<ProfileShort> = {}): ProfileShort => ({ id, name: id, digest: 'd-' + id, defaultModel: 'claude', onDeviceOnly: false, webSearch: true, memory: {}, hasRules: false, folders: [], ...extra })
const none = short('default', { name: 'Default', digest: '' })
const boot = (profiles: ProfileShort[]) => ({ workspaceDir: '/w', workspaceKey: 'k', models, profiles, evaluatedDashboards: [], savedViews: [], records: [], memoryStatuses: [{ kind: 'memory-forest', rootDir: '/w/forest' }, { kind: 'llm-wiki', rootDir: '/w/wiki' }], settings: structuredClone(DEFAULT_SOLUM_SETTINGS) }) as unknown as Bootstrap
const server = (tools: [string, 'off' | 'ask'][]) => ({ id: 's1', name: 'Mail', enabled: true, secrets: [], offs: 0, check: { ok: true }, tools: tools.map(([name, mode]) => ({ name, mode, digest: name, readOnly: false, inputSchema: {} })) }) as unknown as McpServerInfo
const click = (name: string | RegExp) => act(async () => { fireEvent.click(screen.getByRole('button', { name })) })
const select = (name: string, value: string) => act(async () => { fireEvent.change(screen.getByRole('combobox', { name }), { target: { value } }) })

beforeEach(() => { vi.spyOn(api, 'mcpServers').mockResolvedValue({ servers: [], grants: { chat: 'c', meeting: 'm' } }) })
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); window.localStorage.clear() })

describe('the profile of the shared Home conversation', () => {
  const props = { refresh: vi.fn(async () => {}), visible: true, picked: '', defaultModel: 'claude', selectModel: vi.fn() }
  const picker = () => screen.queryByRole('combobox', { name: 'Project profile' }) as HTMLSelectElement | null
  const ready = () => waitFor(() => expect((screen.getByRole('combobox', { name: 'Chat model' }) as HTMLSelectElement).disabled).toBe(false))
  const write = async (text: string) => { await ready(); fireEvent.change(screen.getByRole('textbox', { name: 'Message Solum' }), { target: { value: text } }); await waitFor(() => expect((screen.getByRole('button', { name: 'Send message' }) as HTMLButtonElement).disabled).toBe(false)); await click('Send message') }

  it('is chosen in the Home composer, says what it changes, and goes along as the user saw it', async () => {
    const work = short('w', { name: 'Work', models: ['claude'], webSearch: false, memory: null, hasRules: true, folders: ['/projects/acme'] })
    const daemon = mockHome('k')
    const page = render(<HomeView {...props} data={boot([none])}/>)
    await ready(); expect(picker()).toBeNull()
    page.rerender(<HomeView {...props} data={boot([none, work])}/>)
    expect(picker()!.value).toBe('default')
    await write('Plain')
    expect(daemon.ask).toHaveBeenLastCalledWith(expect.objectContaining({ message: 'Plain', profile: { id: 'default', name: 'Default', digest: '' } }))
    // The profile of the next message: its default model and only the models that it uses.
    await select('Project profile', 'w')
    expect(picker()!.value).toBe('w')
    screen.getByText(/Only these models: Claude\. No search of the web\. Reads no memory\. Adds rules of its own\./)
    const codex = [...(screen.getByRole('combobox', { name: 'Chat model' }) as HTMLSelectElement).options].find(option => option.textContent?.startsWith('Codex'))!
    expect([codex.disabled, codex.textContent]).toEqual([true, 'Codex · Not in this profile'])
    expect((screen.getByRole('combobox', { name: 'Chat model' }) as HTMLSelectElement).value).toBe('claude')
    await write('Hello')
    expect(daemon.ask).toHaveBeenLastCalledWith(expect.objectContaining({ message: 'Hello', profile: { id: 'w', name: 'Work', digest: 'd-w' } }))
    expect(daemon.ask.mock.lastCall![0].web).toBeUndefined()
    // It stays for this workspace on this computer, also after a start.
    cleanup(); mockHome('k'); render(<HomeView {...props} data={boot([none, work])}/>)
    await ready(); expect(picker()!.value).toBe('w')
    cleanup(); mockHome('other'); render(<HomeView {...props} data={{ ...boot([none, work]), workspaceKey: 'other' }}/>)
    await ready(); expect(picker()!.value).toBe('default')
  })

  it('looks the tools up for this profile alone, and again when it has changed', async () => {
    const a = short('a', { name: 'A' }), b = short('b', { name: 'B' }), grants: Record<string, string> = { a: 'ga', b: 'gb' }
    vi.mocked(api.mcpServers).mockImplementation(async (id = '') => ({ servers: [server([[id === 'a' ? 'read' : 'write', 'ask']])], grants: { chat: grants[id] ?? 'g', meeting: '' } }))
    const daemon = mockHome('k'), page = render(<HomeView {...props} data={boot([none, a, b])}/>)
    await select('Project profile', 'a'); await ready()
    await write('One')
    expect(api.mcpServers).toHaveBeenCalledWith('a')
    expect(daemon.ask).toHaveBeenLastCalledWith(expect.objectContaining({ message: 'One', profile: { id: 'a', name: 'A', digest: 'd-a' }, tools: 'claude', toolsGrant: 'ga' }))
    await select('Project profile', 'b'); await ready()
    await write('Two')
    expect(api.mcpServers).toHaveBeenCalledWith('b')
    expect(daemon.ask).toHaveBeenLastCalledWith(expect.objectContaining({ message: 'Two', profile: { id: 'b', name: 'B', digest: 'd-b' }, tools: 'claude', toolsGrant: 'gb' }))
    // The grant is of a profile as it is: changed, it is looked up again and the old grant is not sent.
    const before = vi.mocked(api.mcpServers).mock.calls.length
    await select('Project profile', 'a'); await ready()
    await act(async () => { page.rerender(<HomeView {...props} data={boot([none, { ...a, digest: 'new' }, b])}/>) })
    await waitFor(() => expect(vi.mocked(api.mcpServers).mock.calls.length).toBeGreaterThan(before))
    expect(vi.mocked(api.mcpServers).mock.lastCall![0]).toBe('a')
  })

  it('keeps everything here when it says so', async () => {
    const daemon = mockHome('k'), here = short('h', { name: 'Here', onDeviceOnly: true })
    render(<HomeView {...props} data={boot([none, here])}/>)
    await select('Project profile', 'h')
    await waitFor(() => expect(screen.getByText(/^This Home chat stays on this computer/)).toBeTruthy())
    await write('Hi')
    expect(daemon.ask.mock.lastCall![0]).toMatchObject({ message: 'Hi', onDevice: true, modelId: 'auto' })
    expect(daemon.ask.mock.lastCall![0].web).toBeUndefined()
    expect(daemon.ask.mock.lastCall![0].tools).toBeUndefined()
    await select('Project profile', 'default')
    await waitFor(() => expect(screen.queryByText(/^This Home chat stays on this computer/)).toBeNull())
  })

  it('comes back with the profile of the conversation, and a deleted one sends nothing until another is chosen', async () => {
    const work = short('w', { name: 'Office' }), used = { id: 'w', name: 'Work', digest: 'old' }
    const daemon = mockHome('k', { conversation: homeConversationFixture('a', { profile: used }), turns: [homeTurnFixture('Before'), homeTurnFixture('Then', { reply: 'Then answer', profile: used })] })
    const page = render(<HomeView {...props} data={boot([none, work])}/>)
    await screen.findByText('Then answer')
    await waitFor(() => expect(picker()!.value).toBe('w'))
    screen.getByText(/Office · changed or deleted since/)
    screen.getByText(/What was written under another profile stays out\./)
    page.rerender(<HomeView {...props} data={boot([none])}/>)
    expect(picker()!.selectedOptions[0]!.textContent).toBe('Deleted profile: Work')
    expect(screen.getByRole('alert').textContent).toContain('This profile was deleted.')
    fireEvent.change(screen.getByRole('textbox', { name: 'Message Solum' }), { target: { value: 'More' } })
    await act(async () => {})
    expect([(screen.getByRole('button', { name: 'Send message' }) as HTMLButtonElement).disabled, daemon.ask.mock.calls.length]).toEqual([true, 0])
    await select('Project profile', 'default')
    await write('More')
    expect(daemon.ask).toHaveBeenLastCalledWith(expect.objectContaining({ message: 'More', profile: { id: 'default', name: 'Default', digest: '' } }))
  })

  it('looks at the profile again when solumd says that it has changed, and keeps what was written', async () => {
    const daemon = mockHome('k'); daemon.ask.mockRejectedValueOnce(Object.assign(new Error('Changed'), { status: 409 }))
    render(<HomeView {...props} data={boot([none, short('w')])}/>)
    await select('Project profile', 'w'); await write('Hello')
    await screen.findByText('Changed')
    expect((screen.getByRole('textbox', { name: 'Message Solum' }) as HTMLTextAreaElement).value).toBe('Hello')
  })

  it('names the profile on each message, also the default one', async () => {
    const send = vi.fn(async (_: string, __: RequestInit) => new Response('{}')); vi.stubGlobal('fetch', send); showWorkspace('k')
    const here = apiOf('k'), body = () => JSON.parse(send.mock.lastCall![1].body as string)
    await here.chat('Hi', undefined, []); expect(body().profile).toBeUndefined()
    await here.chat('Hi', undefined, [], false, undefined, undefined, undefined, undefined, undefined, undefined, short('w')); expect(body().profile).toEqual({ id: 'w', digest: 'd-w' })
    await here.askHome({ message: 'Hi', attachmentIds: [], expectedRevision: 1, profile: { id: 'default', name: 'Default', digest: '' } }); expect(body().profile).toEqual({ id: 'default', name: 'Default', digest: '' })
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
