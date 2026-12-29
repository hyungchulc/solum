// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { api, type Bootstrap, type Conversation } from './api'
import { HomeView } from './components/HomeView'
import { SettingsModal } from './components/SettingsModal'
import { chatNeedsConnection, connectionFailure, localModelFor, taskOfMessage } from './offline'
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
    // Auto follows the task override of the message's task, and a provider name such as "ollama" stands for its local models.
    expect(chatNeedsConnection(models, { model: 'auto', onDevice: false, priority: ['solum-local', 'ollama/small'], overrides: { coding: 'claude' }, task: 'coding' })).toBe(true)
    expect(chatNeedsConnection(models, { model: 'auto', onDevice: false, priority: ['solum-local', 'ollama/small'], overrides: { coding: 'claude' }, task: 'chat' })).toBe(false)
    expect(chatNeedsConnection(models, { model: 'auto', onDevice: false, priority: ['solum-local', 'ollama'], task: 'chat' })).toBe(false)
    expect(taskOfMessage('Please fix this TypeScript bug')).toBe('coding')
    expect(taskOfMessage('Compare the pros and cons of these two plans')).toBe('analysis')
    expect(taskOfMessage('x'.repeat(61))).toBe('chat')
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
    // Both keep the model that was shown when they were written; the second goes into the chat the first started.
    expect(send.mock.calls[0]!.slice(1)).toEqual(['claude', [], false, undefined])
    expect(send.mock.calls[1]!.slice(1)).toEqual(['claude', [], false, 'c1'])
    expect(await screen.findAllByText('Delivered')).toHaveLength(2)
    expect(screen.queryByRole('status')).toBeNull()
  })

  it('does not send a queued message again after an error answer, because the model may already have kept it', async () => {
    const send = vi.spyOn(api, 'chat').mockRejectedValueOnce(Object.assign(new Error('claude: fetch failed'), { status: 400 })).mockResolvedValue({ reply: 'At last', modelUsed: 'claude', contextSnippets: [], conversation: conversation() })
    view(dataOf('queue'))
    setOnline(false)
    write('Waiting')
    await click('Send message')
    setOnline(true)
    await waitFor(() => expect(send).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(screen.getByRole('alert').textContent).toBe('Solum did not answer whether this queued message was sent. It was not sent again; check the chat.'))
    expect(screen.queryByRole('status')).toBeNull()
    expect(box().value).toBe('Waiting')
    // Another reconnect does not replay it either, whatever the status was.
    setOnline(false); setOnline(true); await act(async () => {})
    expect(send).toHaveBeenCalledTimes(1)
  })

  it('keeps the message in the composer when the queue cannot be stored while offline', async () => {
    const send = vi.spyOn(api, 'chat')
    view(dataOf('queue'))
    setOnline(false)
    write('Keep me safe')
    const setItem = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('Quota exceeded') })
    await click('Send message')
    expect(screen.getByRole('alert').textContent).toBe('Solum could not keep the queued message on this computer, so it was not sent. Make room and try again.')
    expect(box().value).toBe('Keep me safe')
    expect(screen.queryByRole('status')).toBeNull()
    setItem.mockRestore()
    setOnline(true); await act(async () => {})
    expect(send).not.toHaveBeenCalled()
  })

  it('does not send a queued Auto message under a provider list or task overrides chosen after it was queued', async () => {
    const send = vi.spyOn(api, 'chat').mockResolvedValue({ reply: 'Never', modelUsed: 'claude', contextSnippets: [], conversation: conversation() })
    const refresh = vi.fn(async () => {})
    const { rerender } = render(<HomeView data={dataOf('queue', models, ['claude', 'solum-local'])} refresh={refresh} visible picked="" defaultModel="auto" selectModel={vi.fn()} />)
    setOnline(false)
    write('Ask Auto')
    await click('Send message')
    expect(screen.getByRole('status').textContent).toContain('Ask Auto')
    // The user changes Auto's provider priority while the message waits: it is not sent under the new routing.
    rerender(<HomeView data={dataOf('queue', models, ['solum-local', 'ollama/small'])} refresh={refresh} visible picked="" defaultModel="auto" selectModel={vi.fn()} />)
    setOnline(true)
    await waitFor(() => expect(screen.getByRole('alert').textContent).toBe('Auto’s provider list or per-task overrides changed after this message was queued, so it was not sent. Send it again to use the new Auto settings.'))
    expect(send).not.toHaveBeenCalled()
    expect(screen.queryByRole('status')).toBeNull()
    expect(box().value).toBe('Ask Auto')
  })

  it('lets the user remove queued messages, one at a time or all', async () => {
    const send = vi.spyOn(api, 'chat').mockResolvedValue({ reply: 'Only this one', modelUsed: 'claude', contextSnippets: [], conversation: conversation() })
    view(dataOf('queue'))
    setOnline(false)
    write('Forget me')
    await click('Send message')
    write('Keep me')
    await click('Send message')
    expect(screen.getByRole('status').textContent).toContain('2 messages are waiting for a connection')
    fireEvent.click(within(screen.getByRole('status')).getByRole('button', { name: 'Remove queued message: Forget me' }))
    expect(within(screen.getByRole('status')).getByText('Keep me')).toBeTruthy()
    expect(within(screen.getByRole('status')).queryByText('Forget me')).toBeNull()
    setOnline(true)
    await waitFor(() => expect(send).toHaveBeenCalledTimes(1))
    expect(send.mock.calls[0]![0]).toBe('Keep me')
    expect(screen.queryByRole('status')).toBeNull()
    // Removing all of them sends nothing.
    setOnline(false); write('Never mind'); await click('Send message')
    fireEvent.click(within(screen.getByRole('status')).getByRole('button', { name: 'Remove queued messages' }))
    expect(screen.queryByRole('status')).toBeNull()
    setOnline(true); await act(async () => {})
    expect(send).toHaveBeenCalledTimes(1)
  })

  it('keeps the chat, model and workspace a queued message was written in, and leaves a newer draft alone', async () => {
    const send = vi.spyOn(api, 'chat').mockResolvedValue({ reply: 'In the old chat', modelUsed: 'claude', contextSnippets: [], conversation: conversation('c1') })
    vi.spyOn(api, 'conversation').mockResolvedValue({ conversation: conversation('c1'), turns: [] })
    const refresh = vi.fn(async () => {})
    const { rerender } = render(<HomeView data={dataOf('queue')} refresh={refresh} visible picked="" defaultModel="claude" selectModel={vi.fn()} intent={{ id: 'c1' }} onIntentDone={vi.fn()} />)
    await waitFor(() => expect(api.conversation).toHaveBeenCalledWith('c1'))
    await act(async () => {})
    setOnline(false)
    write('Written in c1')
    await click('Send message')
    // The user moves to a new chat and switches the default model to a remote Ollama model, then writes something else.
    await click('New chat')
    rerender(<HomeView data={dataOf('queue')} refresh={refresh} visible picked="" defaultModel="ollama/small-remote" selectModel={vi.fn()} />)
    write('A newer unsent draft')
    setOnline(true)
    await waitFor(() => expect(send).toHaveBeenCalledTimes(1))
    expect(send.mock.calls[0]!.slice(0, 5)).toEqual(['Written in c1', 'claude', [], false, 'c1'])
    // The newer draft is still in the field, and the reply to the old chat is not put into the new one.
    expect(box().value).toBe('A newer unsent draft')
    expect(screen.queryByText('Written in c1')).toBeNull()
    expect(screen.queryByText('In the old chat')).toBeNull()
  })

  it('drops a web or tools consent that was taken back after the message was queued', async () => {
    const send = vi.spyOn(api, 'chat').mockResolvedValue({ reply: 'Plain', modelUsed: 'claude', contextSnippets: [], conversation: conversation() })
    vi.spyOn(api, 'mcpServers').mockResolvedValue({ servers: [{ name: 'Birds', enabled: true, tools: [{ name: 'look', mode: 'ask', readOnly: true }] }], grants: { chat: 'g1', meeting: 'm' } } as never)
    view(dataOf('queue'))
    const toolsBox = () => screen.getByRole('checkbox', { name: 'Use my tools' }) as HTMLInputElement
    await waitFor(() => expect(toolsBox().disabled).toBe(false))
    setOnline(false)
    fireEvent.click(screen.getByRole('checkbox', { name: 'Look it up on the web' }))
    fireEvent.click(toolsBox())
    expect((screen.getByRole('checkbox', { name: 'Look it up on the web' }) as HTMLInputElement).checked).toBe(true)
    write('With consent')
    await click('Send message')
    // The user takes both back while the message waits.
    fireEvent.click(screen.getByRole('checkbox', { name: 'Look it up on the web' }))
    fireEvent.click(toolsBox())
    setOnline(true)
    await waitFor(() => expect(send).toHaveBeenCalledTimes(1))
    // Neither the old web model nor the old tools grant goes along: only the five arguments of a plain chat call.
    expect(send.mock.calls[0]!.slice(0, 5)).toEqual(['With consent', 'claude', [], false, undefined])
    expect(send.mock.calls[0]!.length).toBe(5)
  })

  it('does not send a queued message again when solumd may have accepted it', async () => {
    const send = vi.spyOn(api, 'chat').mockRejectedValueOnce(new TypeError('Failed to fetch')).mockResolvedValue({ reply: 'Never', modelUsed: 'claude', contextSnippets: [], conversation: conversation() })
    view(dataOf('queue'))
    setOnline(false)
    write('Maybe sent')
    await click('Send message')
    setOnline(true)
    await waitFor(() => expect(send).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(screen.getByRole('alert').textContent).toBe('Solum did not answer whether this queued message was sent. It was not sent again; check the chat.'))
    // Out of the queue now: no banner, the text is back in the field to send on purpose, and another reconnect sends nothing.
    expect(screen.queryByRole('status')).toBeNull()
    expect(box().value).toBe('Maybe sent')
    setOnline(false); setOnline(true); await act(async () => {})
    expect(send).toHaveBeenCalledTimes(1)
  })

  it('does not send a queued message again when a 5xx answer may have come after it was kept', async () => {
    const send = vi.spyOn(api, 'chat').mockRejectedValueOnce(Object.assign(new Error('Bad gateway'), { status: 502 })).mockResolvedValue({ reply: 'Never', modelUsed: 'claude', contextSnippets: [], conversation: conversation() })
    view(dataOf('queue'))
    setOnline(false)
    write('Maybe kept')
    await click('Send message')
    setOnline(true)
    await waitFor(() => expect(send).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(screen.getByRole('alert').textContent).toBe('Solum did not answer whether this queued message was sent. It was not sent again; check the chat.'))
    expect(screen.queryByRole('status')).toBeNull()
    expect(box().value).toBe('Maybe kept')
    setOnline(false); setOnline(true); await act(async () => {})
    expect(send).toHaveBeenCalledTimes(1)
  })

  it('does not send queued messages after “When offline” is changed away from queueing', async () => {
    const send = vi.spyOn(api, 'chat').mockResolvedValue({ reply: 'Later', modelUsed: 'claude', contextSnippets: [], conversation: conversation() })
    const refresh = vi.fn(async () => {})
    const { rerender } = render(<HomeView data={dataOf('queue')} refresh={refresh} visible picked="" defaultModel="claude" selectModel={vi.fn()} />)
    setOnline(false)
    write('Held back')
    await click('Send message')
    // The user chooses "Just tell me" instead of queueing; the queued message is not sent on the old choice's word.
    rerender(<HomeView data={dataOf('tell')} refresh={refresh} visible picked="" defaultModel="claude" selectModel={vi.fn()} />)
    setOnline(true)
    await act(async () => { await Promise.resolve() })
    expect(send).not.toHaveBeenCalled()
    expect(screen.getByRole('status').textContent).toContain('Held back')
    expect(screen.getByRole('alert').textContent).toBe('Queued messages are waiting because “When offline” is no longer “Queue until online”. Switch it back or remove them.')
    // Choosing queueing again lets it go when the connection comes back.
    rerender(<HomeView data={dataOf('queue')} refresh={refresh} visible picked="" defaultModel="claude" selectModel={vi.fn()} />)
    setOnline(false); setOnline(true)
    await waitFor(() => expect(send).toHaveBeenCalledTimes(1))
  })

  it('sends a queued message with the on-device model when “Only on this computer” is switched on later', async () => {
    const send = vi.spyOn(api, 'chat').mockResolvedValue({ reply: 'From here', modelUsed: 'solum-local', contextSnippets: [], conversation: conversation() })
    view(dataOf('queue'), 'claude')
    setOnline(false)
    fireEvent.click(screen.getByRole('checkbox', { name: 'Look it up on the web' }))
    write('Stay here')
    await click('Send message')
    // The user turns "Only on this computer" on while the message waits.
    fireEvent.click(screen.getByRole('checkbox', { name: 'Only on this computer' }))
    setOnline(true)
    await waitFor(() => expect(send).toHaveBeenCalledTimes(1))
    // It goes to the on-device model with no web and no tools.
    expect(send.mock.calls[0]!.slice(0, 5)).toEqual(['Stay here', 'solum-local', [], true, undefined])
    expect(send.mock.calls[0]!.length).toBe(5)
  })

  it('holds a queued message when “Only on this computer” is switched on later and no on-device model can answer', async () => {
    const send = vi.spyOn(api, 'chat')
    const refresh = vi.fn(async () => {})
    const noLocal = dataOf('queue', models.filter(model => model.kind === 'cli' || model.id === 'auto'))
    view(noLocal, 'claude')
    setOnline(false)
    write('Nowhere to go')
    await click('Send message')
    fireEvent.click(screen.getByRole('checkbox', { name: 'Only on this computer' }))
    setOnline(true)
    await waitFor(() => expect(screen.getByRole('alert').textContent).toBe('You chose “Only on this computer”, and no on-device model is available to answer. Switch it off or choose an on-device model.'))
    expect(send).not.toHaveBeenCalled()
    expect(screen.getByRole('status').textContent).toContain('Nowhere to go')
  })

  it('sends nothing when the mark that the message may be leaving cannot be kept on this computer', async () => {
    const send = vi.spyOn(api, 'chat').mockResolvedValue({ reply: 'At last', modelUsed: 'claude', contextSnippets: [], conversation: conversation() })
    view(dataOf('queue'))
    setOnline(false)
    write('Keep the mark')
    await click('Send message')
    // Local storage refuses the write that marks the message as sending: nothing leaves on an unmarked queue.
    const setItem = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('Quota exceeded') })
    setOnline(true)
    await act(async () => { await Promise.resolve() })
    expect(send).not.toHaveBeenCalled()
    expect(screen.getByRole('alert').textContent).toBe('Solum could not keep the queued message on this computer, so it was not sent. Make room and try again.')
    expect(screen.getByRole('status').textContent).toContain('Keep the mark')
    setItem.mockRestore()
    setOnline(false); setOnline(true)
    await waitFor(() => expect(send).toHaveBeenCalledTimes(1))
  })

  it('keeps the queue across a remount and with its own workspace, and shows it only there', async () => {
    const send = vi.spyOn(api, 'chat').mockResolvedValue({ reply: 'Finally', modelUsed: 'claude', contextSnippets: [], conversation: conversation() })
    const first = view(dataOf('queue'))
    setOnline(false)
    write('For workspace key')
    await click('Send message')
    first.unmount()
    // Opened again (a remount): the queued message is still there, with its remove button.
    const again = view(dataOf('queue'))
    expect(screen.getByRole('status').textContent).toContain('For workspace key')
    again.unmount()
    // Another workspace does not show or send the queue of the first one.
    const other = dataOf('queue'); other.workspaceKey = 'key2'
    const elsewhere = view(other)
    expect(screen.queryByRole('status')).toBeNull()
    elsewhere.unmount()
    // Back in the first workspace: still queued, and sent once when the connection is back.
    view(dataOf('queue'))
    expect(screen.getByRole('status').textContent).toContain('For workspace key')
    setOnline(true)
    await waitFor(() => expect(send).toHaveBeenCalledTimes(1))
    expect(send.mock.calls[0]![4]).toBeUndefined()
  })

  it('sends nothing again for a queued message the app was sending when it stopped', async () => {
    const send = vi.spyOn(api, 'chat')
    // The last run left this item marked as sending: the request may have reached solumd.
    window.localStorage.setItem('solum.chat-queue.key', JSON.stringify([{ key: 1, delivery: { text: 'Left sending', files: [], workspaceKey: 'key', modelId: 'claude', onDevice: false, sending: true } }]))
    view(dataOf('queue'))
    await waitFor(() => expect(screen.getByRole('alert').textContent).toBe('A queued message may have been sent before Solum stopped. It was not sent again; check the chat.'))
    expect(screen.queryByRole('status')).toBeNull()
    expect(box().value).toBe('Left sending')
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
