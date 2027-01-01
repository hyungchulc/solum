// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { DEFAULT_SOLUM_SETTINGS, mergeSettings } from '../../../packages/core/src/settings/settings'
import type { Api, SolumSettings } from './api'
import { QuickWriteSettings } from './components/QuickWriteSettings'
import { initializeI18n } from './i18n'
import { isNativeQuickWrite, nativeQuickWrite, quickWriteAccessibility, useQuickWriteShortcuts, type QuickWriteStatus } from './nativeQuickWrite'
import { requestSpeechPermission } from './speechPermission'
import { WorkspaceApi } from './workspace'

/** What the Mac app would get. */
const invoke = vi.fn(async (_: string, __?: Record<string, unknown>): Promise<unknown> => true)
vi.mock('./daemonConnection', async original => ({ ...await original<typeof import('./daemonConnection')>(), usesManagedDaemon: () => '__TAURI_INTERNALS__' in window }))
vi.mock('./devicePermissions', async original => ({
  ...await original<typeof import('./devicePermissions')>(),
  readDevicePermissions: async () => [{ id: 'accessibility', access: await quickWriteAccessibility() }, { id: 'microphone', state: 'unknown' }],
}))
vi.mock('./components/DevicePermissions', () => ({ DevicePermissionLink: () => <button type="button">Permissions of this computer</button> }))

const entry = { id: '1', at: '2026-12-30T01:00:00Z', kind: 'write' as const, app: 'Mail', request: 'say yes', result: 'Yes.' }
const api = { quickWrites: vi.fn(async () => ({ entries: [entry] })), forgetQuickWrites: vi.fn(async () => ({ removed: 1 })) }
const openApps = vi.fn(), change = vi.fn()
const idle: QuickWriteStatus = { dictate: 'inactive', write: 'inactive', type: 'inactive' }
function show(general: Partial<SolumSettings['general']> = {}, status = idle, quickAskShortcut?: string) {
  const settings = mergeSettings(DEFAULT_SOLUM_SETTINGS, { general })
  return render(<WorkspaceApi value={api as unknown as Api}><QuickWriteSettings settings={settings} busy={false} status={status} quickAskShortcut={quickAskShortcut} change={async (...changed) => { change(...changed); return true }} openApps={openApps}/></WorkspaceApi>)
}
const onMac = () => { vi.spyOn(navigator, 'platform', 'get').mockReturnValue('MacIntel'); Object.assign(window, { __TAURI_INTERNALS__: { invoke: (command: string, args: Record<string, unknown>) => invoke(command, args) } }) }
beforeEach(() => { act(() => initializeI18n().setPreference('en')); onMac() })
afterEach(() => { cleanup(); delete (window as { __TAURI_INTERNALS__?: object }).__TAURI_INTERNALS__; vi.clearAllMocks() })

it('only says that it is for the Mac app where it is not there', () => {
  delete (window as { __TAURI_INTERNALS__?: object }).__TAURI_INTERNALS__; show({ quickWrite: true })
  expect([isNativeQuickWrite(), screen.getByText(/It works in the Mac app for now/) !== null, screen.queryAllByRole('button').length, screen.queryAllByRole('switch').length, invoke.mock.calls]).toEqual([false, true, 0, 0, []])
})

it('is one switch until it is on, and nothing asks for a permission before a press', async () => {
  show(); expect(screen.getAllByRole('switch').map(item => [item.getAttribute('aria-label'), item.getAttribute('aria-checked')])).toEqual([['Quick write', 'false']])
  fireEvent.click(screen.getByRole('switch')); expect(change).toHaveBeenCalledExactlyOnceWith('quickWrite', true)
  cleanup(); invoke.mockImplementation(async command => command === 'quick_write_accessibility' ? { scope: 'none', pane: 'override' } : command === 'microphone_permission' ? 'granted' : true); show({ quickWrite: true })
  await screen.findByText('Not allowed'); expect(invoke.mock.calls.map(([command]) => command)).toEqual(['quick_write_accessibility', 'microphone_permission'])
  screen.getByText('System & App Protection Override')
  screen.getByText(/add it with “\+”.*Choose Apps.*Override System Protections/)
  screen.getByRole('button', { name: 'Permissions of this computer' })
  expect(screen.queryByRole('button', { name: 'Open System Settings' })).toBeNull()
  expect(screen.queryByRole('button', { name: 'Allow speech recognition' })).toBeNull()
  invoke.mockImplementation(async () => ({ scope: 'some', pane: 'override' })); fireEvent.focus(window); await screen.findByText('Only some apps')
  invoke.mockImplementation(async () => ({ scope: 'all', pane: 'override' })); fireEvent.focus(window); await screen.findByText('All apps')
  expect(screen.queryByText(/Choose Apps/)).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Open the list' })); expect(openApps).toHaveBeenCalled()
  fireEvent.change(screen.getByLabelText('Look at the text first'), { target: { value: 'long' } }); expect(change).toHaveBeenLastCalledWith('quickWritePreview', 'long')
})

it('names speech recognition and opens its settings page when only that is refused', async () => {
  invoke.mockImplementation(async command => command === 'microphone_permission' ? 'granted' : command === 'quick_write_accessibility' ? false : true)
  vi.mocked(requestSpeechPermission).mockResolvedValueOnce('denied')
  show({ quickWrite: true }); await screen.findByText('Allowed')
  fireEvent.click(screen.getByRole('button', { name: 'Allow speech recognition' }))
  await screen.findByText('Speech recognition is switched off for Solum. Switch it on in System Settings, and try again.')
  fireEvent.click(screen.getAllByRole('button', { name: 'Open System Settings' }).at(-1)!)
  await waitFor(() => expect(invoke).toHaveBeenLastCalledWith('quick_write_settings', { pane: 'speech' }))
})

it.each([['accessibility', 'Accessibility'], ['control', 'Device Control and Data Access']])('explains the older %s pane', async (pane, name) => {
  invoke.mockImplementation(async () => ({ scope: 'none', pane }))
  show({ quickWrite: true })
  await screen.findByText(name)
  screen.getByText(/Turn on Solum/)
  expect(screen.queryByText(/Choose Apps/)).toBeNull()
})

it('records three shortcuts, and refuses the one of Quick Ask', async () => {
  show({ quickWrite: true }, { ...idle, write: 'fallback', type: 'release_failed' }, 'Alt+Space')
  expect(screen.getAllByRole('alert').map(({ textContent }) => textContent)).toEqual(['macOS or another app has this shortcut. Choose another one.', 'The previous shortcut could not be released. Quit Solum to release it.'])
  fireEvent.click(screen.getByRole('button', { name: 'Dictate: ⌃⇧D' })); await act(async () => { fireEvent.keyDown(window, { key: ' ', code: 'Space', altKey: true }) })
  expect(change).not.toHaveBeenCalled(); screen.getByText('This is the shortcut of Quick Ask. Choose another one.')
  fireEvent.click(screen.getByRole('button', { name: 'Dictate: ⌃⇧D' })); await act(async () => { fireEvent.keyDown(window, { key: 'j', code: 'KeyJ', ctrlKey: true, altKey: true }) })
  expect(change).toHaveBeenCalledExactlyOnceWith('quickWriteDictateShortcut', 'Control+Alt+J'); expect(screen.queryByText('This is the shortcut of Quick Ask. Choose another one.')).toBeNull()
})

it('shows the list of what was inserted, and empties it', async () => {
  show({ quickWrite: true }); await screen.findByText('The last texts (1)'); expect(screen.getByText('Yes.').closest('li')!.textContent).toMatch(/Mail · Written by a modelsay yesYes\.$/)
  fireEvent.click(screen.getByRole('button', { name: 'Delete the list' })); await waitFor(() => expect(screen.queryByText('Yes.')).toBeNull()); expect(api.forgetQuickWrites).toHaveBeenCalledOnce()
})

it('has the Mac app listen only while it is on and the workspace is ready, and passes on nothing but keys', async () => {
  invoke.mockImplementation(async (_, args) => ({ active: !!args?.shortcut, reason: args?.shortcut ? 'active' : 'disabled' }))
  const Status = ({ on, ready }: { on: boolean; ready: boolean }) => <p>{Object.values(useQuickWriteShortcuts({ ...DEFAULT_SOLUM_SETTINGS.general, quickWrite: on }, ready)).join()}</p>
  const page = render(<Status on={false} ready/>); await screen.findByText('inactive,inactive,inactive'); await waitFor(() => expect(invoke).toHaveBeenCalledTimes(3))
  expect(invoke.mock.calls.map(([, args]) => args)).toEqual(['dictate', 'write', 'type'].map(action => ({ action, shortcut: null })))
  page.rerender(<Status on ready={false}/>); await act(async () => {}); expect(invoke).toHaveBeenCalledTimes(3)
  page.rerender(<Status on ready/>); await screen.findByText('active,active,active')
  expect(invoke.mock.calls.slice(3)).toEqual([['dictate', 'Control+Shift+D'], ['write', 'Control+Shift+W'], ['type', 'Control+Shift+T']].map(([action, shortcut]) => ['set_quick_write_shortcut', { action, shortcut }]))
  page.rerender(<Status on={false} ready/>); await screen.findByText('inactive,inactive,inactive')
})

it('asks the Mac app by the names that it has', async () => {
  invoke.mockImplementation(async () => []); await nativeQuickWrite.events(); await nativeQuickWrite.read(3, true); await nativeQuickWrite.show(3, 'preview'); await nativeQuickWrite.insert(3, 'a'); await nativeQuickWrite.copy('a'); await nativeQuickWrite.close(3)
  expect(invoke.mock.calls).toEqual([['quick_write_events', {}], ['quick_write_read', { ticket: 3, around: true }], ['quick_write_show', { ticket: 3, stage: 'preview' }], ['quick_write_insert', { ticket: 3, text: 'a' }], ['quick_write_copy', { text: 'a' }], ['quick_write_close', { ticket: 3 }]])
  await nativeQuickWrite.check(3)
  expect(invoke).toHaveBeenLastCalledWith('quick_write_read', { ticket: 3, around: false, checkOnly: true })
  for (const invalid of [true, false, null, { pane: 'control' }, { pane: 'other', scope: 'all' }]) {
    invoke.mockResolvedValueOnce(invalid)
    expect(await quickWriteAccessibility()).toBeUndefined()
  }
  invoke.mockRejectedValueOnce(new Error('no')); expect(await quickWriteAccessibility()).toBeUndefined()
})
