// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { api, type Bootstrap, type Conversation } from './api'
import { HomeView } from './components/HomeView'
import { SettingsModal } from './components/SettingsModal'
import { chatNeedsConnection, connectionFailure, localModelFor } from './offline'
import { DEFAULT_SOLUM_SETTINGS, mergeSettings, validateSettingsPatch } from '../../../packages/core/src/settings/settings'
import type { SolumSettings } from '../../../packages/core/src/types'
import { initializeI18n } from './i18n'
import { initializeTheme } from './theme'

const models: Bootstrap['models'] = [
  { id: 'solum-local', name: 'Solum Local', kind: 'builtin', available: true, note: '' },
  { id: 'ollama/small', name: 'Small (Ollama)', kind: 'local', command: 'ollama', available: true, note: '' },
  { id: 'ollama/small-remote', name: 'Small Remote (Ollama)', kind: 'api', command: 'ollama', available: true, note: '' },
  { id: 'claude', name: 'Claude', kind: 'cli', command: 'claude', available: true, note: '' },
  { id: 'auto', name: 'Auto', kind: 'builtin', available: true, note: '' },
]
const conversation = (id = 'c1'): Conversation => ({ id, title: 'Chat', pinned: false, onDevice: false, createdAt: '', updatedAt: '' })
const dataOf = (offlineBehavior: SolumSettings['models']['offlineBehavior'] = 'tell', list: Bootstrap['models'] = models, providerPriority?: string[]): Bootstrap => ({
  ...structuredClone(DEFAULT_SOLUM_SETTINGS),
  settings: { ...structuredClone(DEFAULT_SOLUM_SETTINGS), models: { ...DEFAULT_SOLUM_SETTINGS.models, offlineBehavior, ...(providerPriority && { providerPriority }) } },
  workspaceDir: '/w', workspaceKey: 'key', evaluatedDashboards: [], savedViews: [], records: [], models: list,
} as unknown as Bootstrap)

let online = true
const setOnline = (value: boolean) => { online = value; act(() => { window.dispatchEvent(new Event(value ? 'online' : 'offline')) }) }

beforeEach(() => {
  online = true
  Object.defineProperty(window.navigator, 'onLine', { configurable: true, get: () => online })
  window.matchMedia = vi.fn(() => Object.assign(new EventTarget(), { matches: false, media: '' })) as unknown as typeof window.matchMedia
  HTMLDialogElement.prototype.showModal = function () { this.open = true }
  HTMLDialogElement.prototype.close = function () { this.open = false }
  localStorage.clear(); window.history.replaceState({}, '', '/')
  act(() => { initializeI18n().setPreference('en'); initializeTheme().syncFromSettings(DEFAULT_SOLUM_SETTINGS.appearance) })
  vi.spyOn(api, 'mcpServers').mockResolvedValue({ servers: [], grants: { chat: 'c', meeting: 'm' } })
})
afterEach(() => { cleanup(); vi.restoreAllMocks() })

const view = (data = dataOf(), defaultModel = 'claude') => render(<HomeView data={data} refresh={vi.fn(async () => {})} visible picked="" defaultModel={defaultModel} selectModel={vi.fn()} />)
const box = () => screen.getByRole('textbox', { name: 'Message Solum' }) as HTMLTextAreaElement
const write = (text: string) => fireEvent.change(box(), { target: { value: text } })
const click = (name: string) => act(async () => { fireEvent.click(screen.getByRole('button', { name })) })

describe('offline chat helpers', () => {
  const priority = ['claude', 'ollama', 'solum-local']
  it('tells which models need a connection', () => {
    expect(chatNeedsConnection(models, { model: 'claude', onDevice: false, priority })).toBe(true)
    expect(chatNeedsConnection(models, { model: 'ollama/small-remote', onDevice: false, priority })).toBe(true)
    expect(chatNeedsConnection(models, { model: 'solum-local', onDevice: false, priority })).toBe(false)
    expect(chatNeedsConnection(models, { model: 'ollama/small', onDevice: false, priority })).toBe(false)
    // The on-device switch keeps the request here, whatever model is picked.
    expect(chatNeedsConnection(models, { model: 'claude', onDevice: true, priority })).toBe(false)
    // Auto stays local only when every model of the list that is available runs here.
    expect(chatNeedsConnection(models, { model: 'auto', onDevice: false, priority })).toBe(true)
    expect(chatNeedsConnection(models, { model: 'auto', onDevice: false, priority: ['solum-local', 'ollama/small', 'codex'] })).toBe(false)
    expect(chatNeedsConnection(models, { model: 'no-such-model', onDevice: false, priority })).toBe(true)
  })
  it('picks the on-device model that answers instead', () => {
    expect(localModelFor(models)).toBe('solum-local')
    expect(localModelFor(models.filter(model => model.id !== 'solum-local'))).toBe('ollama/small')
    expect(localModelFor(models.filter(model => model.kind === 'cli' || model.id === 'auto'))).toBeUndefined()
    // A model that is not available does not answer.
    expect(localModelFor(models.map(model => model.id === 'solum-local' ? { ...model, available: false } : model))).toBe('ollama/small')
  })
  it('recognizes the errors that mean the network was the reason', () => {
    for (const message of ['claude: fetch failed', 'getaddrinfo ENOTFOUND api.anthropic.com', 'Error: ECONNREFUSED', 'Failed to fetch', 'network is unreachable']) expect(connectionFailure.test(message), message).toBe(true)
    for (const message of ['claude: rate limit reached', 'It used something else than a search of the web.', 'The claude command was not found on PATH.']) expect(connectionFailure.test(message), message).toBe(false)
  })
})

describe('When offline setting', () => {
  it('is a validated model setting with "just tell me" as the default', () => {
    expect(DEFAULT_SOLUM_SETTINGS.models.offlineBehavior).toBe('tell')
    for (const value of ['tell', 'local', 'queue']) expect(validateSettingsPatch({ models: { offlineBehavior: value } })).toEqual({ models: { offlineBehavior: value } })
    expect(() => validateSettingsPatch({ models: { offlineBehavior: 'sometimes' } })).toThrow(/models\.offlineBehavior/)
  })
  it('is chosen in Settings > Models and saved at once', async () => {
    let stored = structuredClone(DEFAULT_SOLUM_SETTINGS)
    const update = vi.spyOn(api, 'updateSettings').mockImplementation(async patch => { stored = mergeSettings(stored, patch); return { settings: structuredClone(stored) } })
    render(<SettingsModal data={dataOf()} initialTab="models" close={vi.fn()} onSettings={vi.fn()} />)
    const select = screen.getByRole('combobox', { name: 'When offline' }) as HTMLSelectElement
    expect([...select.options].map(option => option.textContent)).toEqual(['Just tell me', 'Use a local model', 'Queue until online'])
    expect(select.value).toBe('tell')
    fireEvent.change(select, { target: { value: 'queue' } })
    await waitFor(() => expect(update).toHaveBeenCalledWith({ models: { offlineBehavior: 'queue' } }))
    await waitFor(() => expect(document.querySelector('.settings-footer [role="status"]')?.textContent).toMatch(/Saved/))
    expect(stored.models.offlineBehavior).toBe('queue')
  })
})

describe('a chat message that needs a connection while offline', () => {
  it('just tells the user and keeps the message when that is chosen', async () => {
    const send = vi.spyOn(api, 'chat')
    view(dataOf('tell'))
    setOnline(false)
    write('Hello')
    await click('Send message')
    expect(screen.getByRole('alert').textContent).toBe('You’re offline, and Claude needs a connection. Switch to an on-device model, or choose what happens offline in Settings > Models.')
    expect(send).not.toHaveBeenCalled()
    expect(box().value).toBe('Hello')
  })

  it('lets an on-device model answer while offline without asking', async () => {
    const send = vi.spyOn(api, 'chat').mockResolvedValue({ reply: 'Here I am', modelUsed: 'solum-local', contextSnippets: [], conversation: conversation() })
    view(dataOf('tell'), 'solum-local')
    setOnline(false)
    write('Hello')
    await click('Send message')
    expect(send).toHaveBeenCalledExactlyOnceWith('Hello', undefined, [], false, undefined)
    expect(await screen.findByText('Here I am')).toBeTruthy()
    expect(screen.queryByText(/You were offline/)).toBeNull()
  })

  it('answers with the local model instead when that is chosen, and says so', async () => {
    const send = vi.spyOn(api, 'chat').mockResolvedValue({ reply: 'From here', modelUsed: 'solum-local', contextSnippets: [], conversation: conversation() })
    view(dataOf('local'))
    setOnline(false)
    write('Hello')
    await click('Send message')
    expect(send).toHaveBeenCalledExactlyOnceWith('Hello', 'solum-local', [], true, undefined)
    expect(await screen.findByText('From here')).toBeTruthy()
    expect(screen.getByText('You were offline, so this answer came from Solum Local on this computer.')).toBeTruthy()
    // The switch of the composer stays the one the user set; the answer says what was done.
    expect((screen.getByRole('checkbox', { name: 'Only on this computer' }) as HTMLInputElement).checked).toBe(false)
  })

  it('says there is no local model to answer instead when the workspace has none', async () => {
    const send = vi.spyOn(api, 'chat')
    view(dataOf('local', models.filter(model => model.kind === 'cli' || model.id === 'auto')))
    setOnline(false)
    write('Hello')
    await click('Send message')
    expect(screen.getByRole('alert').textContent).toBe('You’re offline, and no on-device model is available to answer instead. Switch to an on-device model, or choose what happens offline in Settings > Models.')
    expect(send).not.toHaveBeenCalled()
    expect(box().value).toBe('Hello')
  })

  it('queues messages when that is chosen, and sends them in order once the connection is back', async () => {
    const send = vi.spyOn(api, 'chat').mockResolvedValue({ reply: 'Delivered', modelUsed: 'claude', contextSnippets: [], conversation: conversation() })
    view(dataOf('queue'))
    setOnline(false)
    write('First')
    await click('Send message')
    write('Second')
    await click('Send message')
    expect(send).not.toHaveBeenCalled()
    expect(box().value).toBe('')
    expect(screen.getByRole('status').textContent).toContain('2 messages are waiting for a connection. They will be sent when you are back online.')
    // Still offline: nothing goes out, and a message that needs no connection does not pass the queue by itself.
    expect(send).not.toHaveBeenCalled()
    setOnline(true)
    await waitFor(() => expect(send).toHaveBeenCalledTimes(2))
    expect(send.mock.calls.map(call => call[0])).toEqual(['First', 'Second'])
    // The second goes into the chat that the first answer started.
    expect(send.mock.calls[0]!.slice(1)).toEqual([undefined, [], false, undefined])
    expect(send.mock.calls[1]!.slice(1)).toEqual([undefined, [], false, 'c1'])
    expect(await screen.findAllByText('Delivered')).toHaveLength(2)
    expect(screen.queryByRole('status')).toBeNull()
  })

  it('keeps a queued message when sending it fails, and tries again when the connection comes back', async () => {
    const send = vi.spyOn(api, 'chat').mockRejectedValueOnce(new Error('claude: fetch failed')).mockResolvedValue({ reply: 'At last', modelUsed: 'claude', contextSnippets: [], conversation: conversation() })
    view(dataOf('queue'))
    setOnline(false)
    write('Waiting')
    await click('Send message')
    setOnline(true)
    await waitFor(() => expect(send).toHaveBeenCalledTimes(1))
    expect(await screen.findByRole('status')).toBeTruthy()
    expect(screen.getByRole('status').textContent).toContain('1 messages are waiting for a connection')
    expect(screen.getByRole('alert').textContent).toBe('claude: fetch failed')
    // It is not tried again in a loop; the next time the connection comes back it goes out.
    expect(send).toHaveBeenCalledTimes(1)
    setOnline(false); setOnline(true)
    await waitFor(() => expect(send).toHaveBeenCalledTimes(2))
    expect(await screen.findByText('At last')).toBeTruthy()
    expect(screen.queryByRole('status')).toBeNull()
  })

  it('lets the user remove queued messages', async () => {
    const send = vi.spyOn(api, 'chat')
    view(dataOf('queue'))
    setOnline(false)
    write('Forget me')
    await click('Send message')
    expect(screen.getByRole('status').textContent).toContain('1 messages are waiting for a connection')
    fireEvent.click(within(screen.getByRole('status')).getByRole('button', { name: 'Remove queued messages' }))
    expect(screen.queryByRole('status')).toBeNull()
    setOnline(true)
    await act(async () => {})
    expect(send).not.toHaveBeenCalled()
  })
})

describe('a model that fails while the computer is offline', () => {
  it('says that the connection was the reason instead of the CLI error', async () => {
    let reject: (reason: Error) => void = () => {}
    const send = vi.spyOn(api, 'chat').mockImplementation(() => new Promise((_, no) => { reject = no }))
    view(dataOf('tell'))
    write('Hello')
    await click('Send message')
    expect(send).toHaveBeenCalledOnce()
    setOnline(false)
    await act(async () => { reject(new Error('claude: fetch failed')) })
    expect(await screen.findByRole('alert')).toBeTruthy()
    expect(screen.getByRole('alert').textContent).toBe('You’re offline, so Claude could not answer. Wait for the connection or switch to an on-device model.')
    expect(box().value).toBe('Hello')
  })

  it('shows the error as it is when the computer is online', async () => {
    vi.spyOn(api, 'chat').mockRejectedValue(new Error('claude: fetch failed'))
    view(dataOf('tell'))
    write('Hello')
    await click('Send message')
    expect((await screen.findByRole('alert')).textContent).toBe('claude: fetch failed')
  })
})
