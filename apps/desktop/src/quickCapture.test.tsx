// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_SOLUM_SETTINGS, mergeSettings } from '../../../packages/core/src/settings/settings'
import type { SolumSettings } from '../../../packages/core/src/types'
import { api, showWorkspace } from './api'
import { NativeQuickCaptureWindow } from './components/NativeQuickCaptureWindow'
import App from './App'
import { mockHome } from './homeTestFixture'
import { quickCaptures } from './components/QuickCapture'
import { recorder } from './recorder'
import { SettingsModal } from './components/SettingsModal'
import { initializeTheme } from './theme'
import { initializeI18n } from './i18n'
import { nativeTimeline, nativeQuickCapture } from './nativeQuickCapture'

let stored: SolumSettings
const fixture = () => ({
  settings: structuredClone(stored), workspaceDir: '/workspace/solum', workspaceKey: 'key', databaseRights: 'private', nextRuns: {}, schedulerTimeZone: 'UTC',
  budget: { limitUsd: 0, spentUsd: 0, callsWithoutCost: 0, since: '2026-12-01T00:00:00Z', resetsAt: '2027-01-01T00:00:00Z', warning: false, usedUp: false },
  models: [], savedViews: [], captures: {total:0,listed:0}, records: [], dashboards: [], evaluatedDashboards: [], activeMemorySystem: 'memory-forest', memoryStatuses: [], memoryProposals: [],
  jobs: [], runs: [], overlaps: [], channels: [], agentServices: [], grokBotBridge: { command: 'ssh …' }, grokBotMcpConfig: { mcpServers: {} },
  exclusionRules: { excludeApps: [], excludeNotifications: { apps: [], keywords: [] } }, audit: [],
  capture: { supported: false, state: 'off', permission: 'unknown' },
}) as unknown as Awaited<ReturnType<typeof api.bootstrap>>

beforeEach(() => {
  mockHome(fixture().workspaceKey)
  stored = structuredClone(DEFAULT_SOLUM_SETTINGS); stored.general.onboardingCompleted = true
  window.matchMedia = vi.fn(() => Object.assign(new EventTarget(), { matches: false })) as unknown as typeof window.matchMedia
  HTMLDialogElement.prototype.showModal = function () { this.open = true }
  HTMLDialogElement.prototype.close = function () { this.open = false }
  localStorage.clear(); window.history.replaceState({}, '', '/')
  act(() => { initializeTheme().syncFromSettings(stored.appearance); initializeI18n().syncFromSettings({ ...stored.general, language: 'en' }) })
  vi.spyOn(api, 'bootstrap').mockImplementation(async () => fixture())
  vi.spyOn(api, 'updateSettings').mockImplementation(async patch => { stored = mergeSettings(stored, patch); return { settings: structuredClone(stored) } })
})
afterEach(() => { cleanup(); quickCaptures.clear(); showWorkspace(undefined); vi.unstubAllGlobals(); vi.restoreAllMocks() })

const pressCapture = (init: KeyboardEventInit = {}) => fireEvent.keyDown(window, { key: 'C', code: 'KeyC', ctrlKey: true, shiftKey: true, ...init })
const panel = () => screen.queryByRole('dialog', { name: 'Quick note' })
const text = () => screen.getByRole('textbox', { name: 'Note or task' }) as HTMLTextAreaElement
const write = (value: string) => fireEvent.change(text(), { target: { value } })
const button = (name: string) => within(panel()!).getByRole('button', { name })
const openApp = async () => { render(<App/>); await screen.findByRole('heading', { name: 'Home' }) }
const openCapture = async () => { await openApp(); pressCapture() }
const openShortcuts = () => { fireEvent.click(screen.getByRole('button', { name: /^Settings/ })); fireEvent.click(screen.getByRole('tab', { name: 'Shortcuts' })) }
/** A save that is answered when the test says so. */
const heldSave = () => {
  const answers: ((what: 'ok' | Error) => void)[] = []
  const create = vi.spyOn(api, 'create').mockImplementation(input => new Promise((resolve, reject) => {
    answers.push(what => what === 'ok' ? resolve({ record: { ...input, id: 'r' } as never }) : reject(what))
  }))
  return { create, answer: (what: 'ok' | Error) => act(async () => answers.shift()!(what)) }
}

describe('quick capture', () => {
  it('saves a task with its tags to the inbox and is ready for the next one', async () => {
    const { create, answer } = heldSave()
    await openCapture()
    expect(document.activeElement).toBe(text())
    fireEvent.click(screen.getByRole('radio', { name: 'Task' }))
    write('Call Sam #work\nAbout the invoice')
    fireEvent.change(screen.getByRole('textbox', { name: 'Tags' }), { target: { value: 'calls' } })
    // Enter twice before anything is drawn again.
    act(() => { fireEvent.keyDown(text(), { key: 'Enter' }); fireEvent.keyDown(text(), { key: 'Enter' }) })
    expect(create).toHaveBeenCalledExactlyOnceWith({ type: 'task', title: 'Call Sam', body: 'About the invoice', status: 'inbox', tags: ['work', 'calls'], provenance: 'user_direct' })
    expect(text().readOnly).toBe(true)
    await answer('ok')
    expect(within(panel()!).getByRole('status').textContent).toBe('Saved the task “Call Sam” in the inbox of One DB.')
    expect(api.bootstrap).toHaveBeenCalledTimes(2)
    pressCapture()
    expect([text().value, document.activeElement === text(), screen.getByRole('radio', { name: 'Task' }).getAttribute('aria-checked')]).toEqual(['', true, 'true'])
    fireEvent.keyDown(text(), { key: 'Enter' })
    expect(screen.getByRole('alert').textContent).toBe('Write something first.')
    expect(create).toHaveBeenCalledOnce()
  })

  it('opens by exactly its keys on this computer, and once for a key that is held down', async () => {
    vi.spyOn(navigator, 'platform', 'get').mockReturnValue('MacIntel')
    stored.general.quickCaptureShortcut = 'Control+Alt+N'
    await openApp()
    const press = (init: KeyboardEventInit) => fireEvent.keyDown(window, { key: 'n', code: 'KeyN', altKey: true, ...init })
    press({ metaKey: true }); press({ ctrlKey: true, shiftKey: true }); press({ ctrlKey: true, isComposing: true }); press({ ctrlKey: true, keyCode: 229 }); press({ ctrlKey: true, repeat: true })
    expect(panel()).toBeNull()
    press({ ctrlKey: true })
    write('Mine')
    for (let i = 0; i < 3; i++) press({ ctrlKey: true, repeat: true })
    expect(text().value).toBe('Mine')
  })

  it('shows the one line of help only the first time it is used', async () => {
    const { answer } = heldSave()
    await openCapture()
    expect(screen.getByText('Write something down without leaving your app.')).toBeTruthy()
    write('First note')
    fireEvent.keyDown(text(), { key: 'Enter' })
    await answer('ok')
    expect(screen.queryByText('Write something down without leaving your app.')).toBeNull()
    fireEvent.keyDown(panel()!, { key: 'Escape' })
    expect(panel()).toBeNull()
    pressCapture()
    expect(panel()).toBeTruthy()
    expect(screen.queryByText('Write something down without leaving your app.')).toBeNull()
  })
  it('keeps what is written until it is saved or discarded', async () => {
    await openCapture()
    write('Mine')
    // The shortcut again brings the focus back and nothing else.
    button('Close').focus(); pressCapture()
    expect([text().value, document.activeElement === text()]).toEqual(['Mine', true])
    fireEvent.keyDown(text(), { key: 'Escape' })
    expect(panel()).toBeNull()
    fireEvent.click(within(screen.getByRole('navigation')).getByRole('button', { name: /^Security/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Quick note' }))
    expect(text().value).toBe('Mine')
    fireEvent.click(button('Discard'))
    expect(text().value).toBe('')
    expect(within(panel()!).queryByRole('button', { name: 'Discard' })).toBeNull()
    fireEvent.click(button('Close')); pressCapture()
    expect(text().value).toBe('')
  })

  it('keeps it inside its workspace', async () => {
    await openCapture()
    write('Only for A')
    const change = async (dir: string, workspaceKey = dir) => {
      vi.mocked(api.bootstrap).mockImplementation(async () => ({ ...fixture(), workspaceDir: dir, workspaceKey }))
      await act(async () => { window.dispatchEvent(new Event('focus')) })
    }
    await change('/workspace/b')
    expect(text().value).toBe('')
    expect(document.body.textContent).not.toContain('Only for A')
    write('Only for B')
    await change('/workspace/solum', 'key')
    expect(text().value).toBe('Only for A')
    await change('/workspace/b')
    expect(text().value).toBe('Only for B')
  })

  it('offers what was written before a restore, and saves it there only when the user goes on with it', async () => {
    await openCapture()
    write('Before the restore')
    const refreshed = async (workspaceKey: string) => {
      vi.mocked(api.bootstrap).mockImplementation(async () => ({ ...fixture(), workspaceKey }))
      await act(async () => { window.dispatchEvent(new Event('focus')) })
    }
    // A restart alone keeps the key, and the text.
    await refreshed('key')
    expect(text().value).toBe('Before the restore')
    await refreshed('after')
    expect(text().value).toBe('')
    const offer = () => screen.queryByRole('group', { name: 'Written before the restore' })
    expect(offer()!.textContent).toContain('Before the restore')
    const create = vi.spyOn(api, 'create').mockResolvedValue({ record: { title: 'New' } } as Awaited<ReturnType<typeof api.create>>)
    write('New')
    fireEvent.click(button('Save'))
    await waitFor(() => expect(create).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ title: 'New' })))
    fireEvent.click(await within(panel()!).findByRole('button', { name: 'Write another' }))
    write('Also new')
    fireEvent.click(within(offer()!).getByRole('button', { name: 'Go on with it here' }))
    expect([text().value, offer()]).toEqual(['Also new\nBefore the restore', null])
    // Back in the state of before, nothing is there twice.
    await refreshed('key')
    expect([text().value, offer()!.textContent]).toEqual(['', expect.stringContaining('Also new')])
    fireEvent.click(within(offer()!).getByRole('button', { name: 'Discard' }))
    expect(offer()).toBeNull()
  })

  it('saves nothing in another workspace that solumd has open by now, and shows that one', async () => {
    await openCapture()
    write('Only for A')
    // solumd was started again elsewhere, and the app has not asked yet.
    vi.mocked(api.bootstrap).mockImplementation(async () => ({ ...fixture(), workspaceDir: '/workspace/b', workspaceKey: 'b' }))
    const create = vi.spyOn(api, 'create').mockRejectedValue(Object.assign(new Error('Another workspace.'), { status: 409 }))
    fireEvent.click(button('Save'))
    await waitFor(() => expect(text().value).toBe(''))
    expect(create).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ title: 'Only for A' }))
    expect(document.body.textContent).not.toContain('Only for A')
    vi.mocked(api.bootstrap).mockImplementation(async () => fixture())
    await act(async () => { window.dispatchEvent(new Event('focus')) })
    expect([text().value, text().readOnly, screen.getByRole('alert').textContent]).toEqual(['Only for A', false, 'Another workspace.'])
  })

  it('loses nothing when a save fails, also when it is closed by then', async () => {
    const { create, answer } = heldSave()
    await openCapture()
    write('Mine')
    fireEvent.click(button('Save'))
    await answer(new Error('No space left.'))
    expect(screen.getByRole('alert').textContent).toBe('No space left.')
    expect([text().value, text().readOnly]).toEqual(['Mine', false])
    fireEvent.click(button('Save'))
    fireEvent.click(button('Close'))
    pressCapture()
    // Still under way.
    expect([text().value, text().readOnly]).toEqual(['Mine', true])
    fireEvent.click(button('Close'))
    await answer(new Error('No space left.'))
    expect(screen.getByRole('alert').textContent).toContain('What you wrote in Quick note is not saved. It is still there. No space left.')
    pressCapture()
    expect([text().value, text().readOnly]).toEqual(['Mine', false])
    fireEvent.click(button('Save')); fireEvent.click(button('Close'))
    await answer('ok')
    pressCapture()
    expect(text().value).toBe('')
    expect(create).toHaveBeenCalledTimes(3)
  })

  it('does not save while Korean is being composed, and Shift+Enter starts a line', async () => {
    const { create } = heldSave()
    await openCapture()
    write('한글')
    fireEvent.keyDown(text(), { key: 'Enter', isComposing: true })
    fireEvent.keyDown(text(), { key: 'Enter', keyCode: 229 })
    fireEvent.keyDown(text(), { key: 'Enter', shiftKey: true })
    fireEvent.keyDown(text(), { key: 'Enter', repeat: true })
    expect(create).not.toHaveBeenCalled()
  })

  it('reads the clipboard only when asked, adds to what is there by then, and drops an answer that comes too late', async () => {
    const answers: ((clip: string) => void)[] = []
    const readText = vi.fn(() => new Promise<string>(resolve => answers.push(resolve)))
    Object.defineProperty(navigator, 'clipboard', { value: { readText }, configurable: true })
    await openCapture()
    expect(readText).not.toHaveBeenCalled()
    fireEvent.click(button('Paste from the clipboard'))
    write('Typed meanwhile')
    await act(async () => answers[0]!('Clip'))
    expect(text().value).toBe('Typed meanwhile\nClip')
    for (const end of ['Discard', 'Close']) {
      write('Mine')
      fireEvent.click(button('Paste from the clipboard'))
      fireEvent.click(button(end))
      await act(async () => answers.at(-1)!('Late'))
      if (!panel()) pressCapture()
      expect(text().value).toBe(end === 'Close' ? 'Mine' : '')
    }
    readText.mockRejectedValueOnce(new Error('denied'))
    fireEvent.click(button('Paste from the clipboard'))
    expect((await screen.findByRole('alert')).textContent).toContain('Paste with the keyboard instead.')
  })

  it('is over Settings, and Escape closes only it', async () => {
    await openApp()
    openShortcuts()
    pressCapture()
    fireEvent.keyDown(text(), { key: 'Escape' })
    expect(panel()).toBeNull()
    expect(screen.getByRole('button', { name: /^Quick note:/ })).toBeTruthy()
  })
})

describe('the shortcut of the timeline', () => {
  const press = (init: KeyboardEventInit = {}) => fireEvent.keyDown(document.activeElement!, { key: ' ', code: 'Space', ctrlKey: true, shiftKey: true, ...init })
  const timeline = () => screen.queryByRole('dialog', { name: 'Timeline' })
  beforeEach(() => {
    vi.spyOn(api, 'timeline').mockResolvedValue({ frames: [{ id: 'c', at: 0, app: 'Safari', title: 'A page', text: 'Text', bookmarked: false }], older: false, newer: false })
    vi.spyOn(api, 'timelineLines').mockResolvedValue({ lines: [] })
  })

  it('opens and closes it, and nothing is loaded before', async () => {
    await openApp()
    expect(api.timeline).not.toHaveBeenCalled()
    press(); expect(timeline()).toBeTruthy()
    await screen.findByText('A page')
    press({ repeat: true }); expect(timeline()).toBeTruthy()
    // Quick capture is over it, and only that one is closed.
    pressCapture(); fireEvent.keyDown(text(), { key: 'Escape' }); expect([panel(), !!timeline()]).toEqual([null, true])
    press(); expect(timeline()).toBeNull()
  })

  it('opens over another dialog without replacing its draft', async () => {
    await openCapture(); write('Not saved yet')
    press(); await screen.findByText('A page')
    fireEvent.keyDown(timeline()!, {key: 'Escape'})
    await waitFor(() => expect(timeline()).toBeNull())
    expect(text().value).toBe('Not saved yet')
  })

  /** Leads to a record that the app does not hold. */
  const openRecord = async () => {
    vi.spyOn(api, 'notices').mockResolvedValue({ notices: [{ id: 'task:c', at: '2026-12-01T00:00:00Z', seen: true, kind: 'task_ended', recordId: 'c', title: 'A task', outcome: 'done' }], unchecked: [] })
    await openApp()
    fireEvent.click(screen.getByRole('button', { name: /^Notices/ })); fireEvent.click(await screen.findByRole('button', { name: 'Open the record' }))
  }

  it('comes for a capture that something leads to, as One DB has no record of it (issue 957)', async () => {
    const record = { id: 'c', type: 'capture', title: 'A page', body: 'Text', status: 'inbox', priority: 'medium', tags: [], properties: {}, provenance: 'ocr', attachments: [], createdAt: '2026-12-01T00:00:00Z', updatedAt: '2026-12-01T00:00:00Z' }
    vi.spyOn(api, 'recordsOf').mockResolvedValue({ records: [record] as never })
    await openRecord()
    await screen.findByText('A page')
    expect(timeline()).toBeTruthy()
    expect(screen.queryByRole('heading', { name: 'One DB', level: 1 })).toBeNull()
  })

  it('opens no record of another workspace, also when it has the same id', async () => {
    let answer!: (response: Response) => void
    const asked: string[] = []
    vi.stubGlobal('fetch', (url: string, init: RequestInit) => {
      if (!url.includes('/api/records?')) return Promise.reject(new Error('Not in this test'))
      asked.push((init.headers as Record<string, string>)['X-Solum-Workspace']!)
      return new Promise<Response>(resolve => { answer = resolve })
    })
    await openRecord()
    await waitFor(() => expect(asked).toEqual(['key']))
    // Another workspace is shown before the answer is there, such as after a restore in the same folder.
    vi.mocked(api.bootstrap).mockImplementation(async () => ({ ...fixture(), workspaceKey: 'other' }))
    fireEvent.focus(window)
    await waitFor(() => expect(api.bootstrap).toHaveBeenCalledTimes(2))
    await act(async () => answer(new Response(JSON.stringify({ records: [{ id: 'c', type: 'note', title: 'Of the other one' }] }))))
    expect(await screen.findByText('Solum shows another workspace by now. Nothing was done.')).toBeTruthy()
    expect([screen.queryByRole('dialog'), screen.queryByText('Of the other one'), !!screen.getByRole('heading', { name: 'Home' })]).toEqual([null, null, true])
  })

  it('is not the one of quick capture', async () => {
    await openApp()
    openShortcuts()
    const recorder = screen.getByRole('button', { name: /^Timeline:/ })
    fireEvent.click(recorder); fireEvent.keyDown(recorder, { key: 'C', code: 'KeyC', ctrlKey: true, shiftKey: true })
    expect((await screen.findByRole('alert')).textContent).toContain('This is the shortcut of Quick note.')
    fireEvent.click(recorder); fireEvent.keyDown(recorder, { key: 'y', code: 'KeyY', ctrlKey: true, altKey: true })
    await waitFor(() => expect(stored.general.globalShortcut).toBe('CommandOrControl+Alt+Y'))
  })
})

describe('the shortcut of a meeting', () => {
  const press = () => fireEvent.keyDown(document.activeElement!, { key: 'M', code: 'KeyM', ctrlKey: true, shiftKey: true })

  it('starts a recording from any page and ends it, and opens the meeting', async () => {
    const start = vi.spyOn(recorder, 'start').mockResolvedValue(), stop = vi.spyOn(recorder, 'stop').mockReturnValue()
    vi.spyOn(api, 'recording').mockResolvedValue({ recording: null })
    await openApp(); press()
    const [, workspace, title, ended] = start.mock.calls[0]!
    expect([workspace, title]).toEqual(['key', expect.stringMatching(/^Meeting on .+/)])
    const state = { step: 'recording' as const, ms: 0, keptMs: 0, quiet: false, waiting: false }
    const get = vi.spyOn(recorder, 'get').mockReturnValue(state)
    press(); expect([start.mock.calls.length, stop.mock.calls.length]).toEqual([1, 1])
    get.mockRestore()
    // Without any sound there is no meeting.
    await act(async () => ended!(null)); expect(screen.getByRole('alert').textContent).toContain('Nothing was recorded')
    const met = { id: 'm', type: 'event', title: 'Weekly', body: '', status: 'inbox', priority: 'medium', tags: [], properties: { kind: 'meeting' }, provenance: 'user_direct', attachments: [], startAt: '2026-12-01T09:00:00Z', createdAt: '2026-12-01T00:00:00Z', updatedAt: '2026-12-01T00:00:00Z' }
    vi.mocked(api.bootstrap).mockImplementation(async () => ({ ...fixture(), records: [met] as never }))
    await act(async () => ended!(met as never))
    // Nobody is taken away from what they are doing by then.
    expect(screen.getByRole('heading', { name: 'Home', level: 1 })).toBeTruthy()
    fireEvent.click(within(screen.getByText('The recording of “Weekly” is kept.').parentElement!).getByRole('button', { name: 'Open' }))
    expect(within(screen.getByRole('dialog', { name: 'Meetings' })).getByRole('heading', { name: 'Weekly' })).toBeTruthy()
    expect(screen.getByRole('heading', { name: 'Home', level: 1 })).toBeTruthy()
  })
})

describe('the key for speaking on a page without a chat', () => {
  const speak = () => fireEvent.keyDown(document.activeElement!, { key: 'd', code: 'KeyD', ctrlKey: true })
  const heading = (name: string) => screen.queryByRole('heading', { name })
  const made: { start: ReturnType<typeof vi.fn> }[] = []
  class Engine { lang = ''; processLocally = false; static available = async () => 'available'; start = vi.fn(); abort = vi.fn(); stop = vi.fn(); constructor() { made.push(this) } }
  const listens = () => made.filter(({ start }) => start.mock.calls.length).length

  it('opens the chat there, which then listens, and never through a window in front', async () => {
    vi.stubGlobal('SpeechRecognition', Engine); await openApp()
    fireEvent.click(screen.getByRole('button', { name: 'Memory' })); await waitFor(() => expect(heading('Memory')).toBeTruthy())
    openShortcuts(); speak(); fireEvent.keyDown(window, { key: 'Escape' }); expect([heading('Home'), listens()]).toEqual([null, 0])
    speak(); await waitFor(() => expect(heading('Home')).toBeTruthy()); await waitFor(() => expect(listens()).toBe(1))
    fireEvent.keyDown(document.body, { key: 'Escape' })
  })

  it('does not leave the page where nothing can listen', async () => {
    await openApp()
    fireEvent.click(screen.getByRole('button', { name: 'Memory' })); await waitFor(() => expect(heading('Memory')).toBeTruthy())
    speak(); expect(heading('Memory')).toBeTruthy()
  })
})

describe('the shortcut in Settings', () => {
  const recorder = () => screen.getByRole('button', { name: /^Quick note:/ })
  const record = (init: KeyboardEventInit) => { fireEvent.click(recorder()); fireEvent.keyDown(recorder(), init) }

  it('is the next keys that are pressed, and works at once', async () => {
    await openApp()
    openShortcuts()
    expect(recorder().textContent).toBe('Ctrl+Shift+C')
    // The shortcut of now does not open anything while a new one is asked for.
    record({ key: 'C', code: 'KeyC', ctrlKey: true, shiftKey: true })
    expect(panel()).toBeNull()
    record({ key: 'n', code: 'KeyN', ctrlKey: true, altKey: true })
    await waitFor(() => expect(api.updateSettings).toHaveBeenCalledExactlyOnceWith({ general: { quickCaptureShortcut: 'CommandOrControl+Alt+N' } }))
    await waitFor(() => expect(recorder().textContent).toBe('Ctrl+Alt+N'))
    pressCapture()
    expect(panel()).toBeNull()
    fireEvent.keyDown(window, { key: 'n', code: 'KeyN', ctrlKey: true, altKey: true })
    expect(panel()).toBeTruthy()
  })

  it('stays as it was after Escape, Tab, a lone key, and keys that are taken', async () => {
    render(<SettingsModal data={fixture()} initialTab="shortcuts" close={vi.fn()} onSettings={vi.fn()}/>)
    record({ key: 'Escape' })
    expect(recorder().getAttribute('aria-pressed')).toBe('false')
    record({ key: 'Tab', code: 'Tab' })
    expect(recorder().getAttribute('aria-pressed')).toBe('false')
    record({ key: 'n', code: 'KeyN' })
    expect(screen.getByText(/^Hold Command/)).toBeTruthy()
    fireEvent.keyDown(recorder(), { key: 'c', code: 'KeyC', ctrlKey: true })
    expect((await screen.findByRole('alert')).textContent).toContain('already use this shortcut')
    expect(api.updateSettings).not.toHaveBeenCalled()
    expect(recorder().textContent).toBe('Ctrl+Shift+C')
  })
})

describe('native capture webview workspace binding', () => {
  it('sends its bootstrap key, retains hidden drafts and requires explicit transfer after restore', async () => {
    let key = 'native-before'
    vi.mocked(api.bootstrap).mockImplementation(async () => ({ ...fixture(), workspaceKey: key }))
    const request = vi.fn(async (_url: string, init: RequestInit) => {
      const input = JSON.parse(String(init.body))
      return new Response(JSON.stringify({ record: { ...input, id: 'native-record' } }))
    })
    vi.stubGlobal('fetch', request)
    render(<NativeQuickCaptureWindow/>)
    await screen.findByRole('textbox', { name: 'Note or task' })
    write('Before native restore')
    await act(async () => { window.dispatchEvent(new Event('solum:quick-capture-hide')) })
    expect(panel()).toBeNull()
    await act(async () => { window.dispatchEvent(new Event('solum:quick-capture-open')) })
    expect(text().value).toBe('Before native restore')
    key = 'native-after'
    await act(async () => { window.dispatchEvent(new Event('focus')) })
    expect(text().value).toBe('')
    fireEvent.click(button('Save'))
    expect(request).not.toHaveBeenCalled()
    fireEvent.click(button('Go on with it here'))
    expect(text().value).toBe('Before native restore')
    fireEvent.click(button('Save'))
    await within(panel()!).findByRole('button', { name: 'Done' })
    expect(request).toHaveBeenCalledTimes(1)
    expect(request.mock.calls[0]![1].headers).toMatchObject({ 'X-Solum-Workspace': 'native-after' })
  })
})

describe('device-local native timeline', () => {
  const press = () => fireEvent.keyDown(window, { key: ' ', code: 'Space', ctrlKey: true, shiftKey: true })
  const nativeEvent = () => act(() => { window.dispatchEvent(new Event('solum:native-timeline-toggle')) })
  const timeline = () => screen.queryByRole('dialog', { name: 'Timeline' })
  const settings = openShortcuts
  const setupTimeline = () => {
    vi.spyOn(api, 'timeline').mockResolvedValue({ frames: [], older: false, newer: false })
    vi.spyOn(api, 'timelineLines').mockResolvedValue({ lines: [] })
  }

  it('keeps browser behavior without any native registration or response to native events', async () => {
    setupTimeline()
    const register=vi.spyOn(nativeTimeline,'register')
    await openApp()
    expect(register).not.toHaveBeenCalled()
    nativeEvent(); expect(timeline()).toBeNull()
    press(); expect(timeline()).toBeTruthy()
    press(); expect(timeline()).toBeNull()
    settings(); expect(screen.queryByRole('switch',{name:'Timeline in every app'})).toBeNull()
  })

  it('opts in on this device only, avoids two toggles and keeps unrelated bindings untouched', async () => {
    vi.stubGlobal('__TAURI_INTERNALS__',{})
    setupTimeline()
    const register=vi.spyOn(nativeTimeline,'register').mockImplementation(async (key,report)=>{report(key?'active':'inactive')})
    const quick=vi.spyOn(nativeQuickCapture,'register').mockImplementation(async (key,report)=>{report(key?'active':'inactive')})
    await openApp()
    expect(register.mock.calls[0]?.[0]).toBeNull()
    expect(quick.mock.calls[0]?.[0]).toBeNull()
    nativeEvent(); expect(timeline()).toBeNull()
    settings()
    const toggle=()=>screen.getByRole('switch',{name:'Timeline in every app'})
    expect(toggle().getAttribute('aria-checked')).toBe('false')
    fireEvent.click(toggle())
    await waitFor(()=>expect(register.mock.calls.at(-1)?.[0]).toBe(stored.general.globalShortcut))
    expect(toggle().getAttribute('aria-checked')).toBe('true')
    expect(api.updateSettings).not.toHaveBeenCalled()
    expect(localStorage.getItem('solum.native-quick-capture.enabled')).toBeNull()
    nativeEvent(); expect(timeline()).toBeTruthy()
    nativeEvent(); expect(timeline()).toBeNull()
    expect(toggle().getAttribute('aria-checked')).toBe('true')
    fireEvent.keyDown(window,{key:'Escape'})
    nativeEvent(); expect(timeline()).toBeTruthy()
    press(); expect(timeline()).toBeTruthy()
    nativeEvent(); expect(timeline()).toBeNull()
    settings(); fireEvent.click(toggle())
    await waitFor(()=>expect(register.mock.calls.at(-1)?.[0]).toBeNull())
    expect(quick).toHaveBeenCalledTimes(1)
    fireEvent.keyDown(window,{key:'Escape'})
    nativeEvent(); expect(timeline()).toBeNull()
    press(); expect(timeline()).toBeTruthy()
  })
  it('reports failed rebind and keeps the new local chord without touching active quick capture', async () => {
    // Only the key of the Timeline is taken by another app.
    vi.stubGlobal('__TAURI_INTERNALS__',{invoke:async(command:string)=>{if(command==='set_freeze_shortcut')return {active:true,reason:'active'};throw new Error('Not in this test')}})
    setupTimeline()
    localStorage.setItem('solum.native-timeline.enabled','true')
    localStorage.setItem('solum.native-quick-capture.enabled','true')
    const register=vi.spyOn(nativeTimeline,'register').mockImplementation(async (key,report)=>{
      report(key===DEFAULT_SOLUM_SETTINGS.general.globalShortcut?'active':'fallback')
    })
    const quick=vi.spyOn(nativeQuickCapture,'register').mockImplementation(async (key,report)=>{report(key?'active':'inactive')})
    await openApp()
    expect(quick.mock.calls[0]?.[0]).toBe(stored.general.quickCaptureShortcut)
    settings()
    const recorder=screen.getByRole('button',{name:/^Timeline:/})
    fireEvent.click(recorder)
    fireEvent.keyDown(recorder,{key:'y',code:'KeyY',ctrlKey:true,altKey:true})
    await waitFor(()=>expect(register.mock.calls.at(-1)?.[0]).toBe('CommandOrControl+Alt+Y'))
    expect(screen.getByText('The global shortcut is unavailable. The shortcut still works in Solum.')).toBeTruthy()
    expect(quick).toHaveBeenCalledTimes(1)
    fireEvent.keyDown(window,{key:'Escape'})
    const warning = await screen.findByText(/couldn’t register the Timeline shortcut/)
    expect(warning.textContent).toContain('Another app may already use it.')
    const attempts = register.mock.calls.length
    fireEvent.click(within(warning.parentElement!).getByRole('button', {name:'Retry'}))
    await waitFor(() => expect(register).toHaveBeenCalledTimes(attempts + 1))
    nativeEvent(); expect(timeline()).toBeNull()
    press(); expect(timeline()).toBeNull()
    fireEvent.keyDown(window,{key:'y',code:'KeyY',ctrlKey:true,altKey:true})
    expect(timeline()).toBeTruthy()
  })

})
