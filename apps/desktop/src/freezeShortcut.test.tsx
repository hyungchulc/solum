// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { computerAbilities } from '../../../packages/core/src/onboarding/computer'
import { DEFAULT_SOLUM_SETTINGS, mergeSettings } from '../../../packages/core/src/settings/settings'
import type { SolumSettings } from '../../../packages/core/src/types'
import { api, showWorkspace } from './api'
import App from './App'
import { mockHome } from './homeTestFixture'
import { initializeTheme } from './theme'
import { initializeI18n } from './i18n'
import { nativeTimelineWindow } from './nativeTimelineWindow'

let stored: SolumSettings, computer: ReturnType<typeof computerAbilities>
const fixture = () => ({
  settings: structuredClone(stored), workspaceDir: '/workspace/solum', workspaceKey: 'key', databaseRights: 'private', nextRuns: {}, schedulerTimeZone: 'UTC',
  budget: { limitUsd: 0, spentUsd: 0, callsWithoutCost: 0, since: '2026-12-01T00:00:00Z', resetsAt: '2027-01-01T00:00:00Z', warning: false, usedUp: false },
  models: [], savedViews: [], captures: { total: 0, listed: 0 }, records: [], dashboards: [], evaluatedDashboards: [], activeMemorySystem: 'memory-forest', memoryStatuses: [], memoryProposals: [],
  jobs: [], runs: [], overlaps: [], channels: [], agentServices: [], grokBotBridge: { command: 'ssh …' }, grokBotMcpConfig: { mcpServers: {} },
  exclusionRules: { excludeApps: [], excludeNotifications: { apps: [], keywords: [] } }, audit: [], computer,
  incognito: { chats: [], holds: { chats: 0, turns: 0, files: 0, unanswered: 0 }, mark: ':0' },
  capture: { supported: false, state: 'off', permission: 'unknown' },
}) as unknown as Awaited<ReturnType<typeof api.bootstrap>>

const invoke = vi.fn()
const native = () => {
  vi.stubGlobal('__TAURI_INTERNALS__', { transformCallback: () => 1, invoke: async (command: string, args?: Record<string, unknown>) => command.startsWith('plugin:') ? 1 : invoke(command, args) })
  vi.stubGlobal('__TAURI_EVENT_PLUGIN_INTERNALS__', { unregisterListener: () => {} })
}
beforeEach(() => {
  mockHome('key')
  stored = structuredClone(DEFAULT_SOLUM_SETTINGS); stored.general.onboardingCompleted = true; computer = computerAbilities('darwin')
  window.matchMedia = vi.fn(() => Object.assign(new EventTarget(), { matches: false })) as unknown as typeof window.matchMedia
  HTMLDialogElement.prototype.showModal = function () { this.open = true }
  HTMLDialogElement.prototype.close = function () { this.open = false }
  localStorage.clear(); window.history.replaceState({}, '', '/')
  act(() => { initializeTheme().syncFromSettings(stored.appearance); initializeI18n().syncFromSettings({ ...stored.general, language: 'en' }) })
  vi.spyOn(api, 'bootstrap').mockImplementation(async () => fixture())
  vi.spyOn(api, 'updateSettings').mockImplementation(async patch => { stored = mergeSettings(stored, patch); return { settings: structuredClone(stored) } })
  invoke.mockReset(); invoke.mockImplementation(async (command: string, args?: Record<string, unknown>) => command.endsWith('_shortcut') ? (args?.shortcut ? { active: true, reason: 'active' } : { active: false, reason: 'disabled' }) : undefined)
})
afterEach(() => { cleanup(); showWorkspace(undefined); vi.unstubAllGlobals(); vi.unstubAllEnvs(); vi.restoreAllMocks(); Reflect.deleteProperty(navigator, 'platform') })

const openApp = async () => { render(<App/>); await screen.findByRole('heading', { name: 'Home' }) }
const press = (init: KeyboardEventInit = {}) => fireEvent.keyDown(window, { key: 'X', code: 'KeyX', ctrlKey: true, shiftKey: true, ...init })
const settings = () => { fireEvent.click(screen.getByRole('button', { name: /^Settings/ })); fireEvent.click(screen.getByRole('tab', { name: 'Shortcuts' })) }
/** What the system was asked for, in that order. None means that the key was given back. */
const asked = () => invoke.mock.calls.filter(([command]) => command === 'set_freeze_shortcut').map(([, args]) => (args as { shortcut: string | null }).shortcut)
const openDraw = () => vi.spyOn(nativeTimelineWindow, 'openFreeze').mockResolvedValue()
const onMac = () => { vi.spyOn(navigator, 'platform', 'get').mockReturnValue('MacIntel'); native() }

describe('the key of Draw and ask (#954)', () => {
  it('works in every app of a Mac without anything to switch on, and opens once per press', async () => {
    onMac()
    const open = openDraw()
    await openApp()
    await waitFor(() => expect(asked().at(-1)).toBe('Control+Shift+X'))
    // The press belongs to the system now, also while Solum is in front.
    press()
    expect(open).not.toHaveBeenCalled()
    settings()
    expect(screen.getByText('Draw around something on the screen and ask about it. It works in every app.')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Draw and ask: ⌃⇧X' })).toBeTruthy()
    expect(document.getElementById('native-freeze')).toBeNull()
  })

  it('still works in Solum when another app has the key, and says so in Settings', async () => {
    onMac()
    invoke.mockImplementation(async (command: string) => command.endsWith('_shortcut') ? { active: false, reason: 'unavailable' } : undefined)
    const open = openDraw()
    await openApp()
    await waitFor(() => expect(asked().at(-1)).toBe('Control+Shift+X'))
    press({ repeat: true }); press({ ctrlKey: false, metaKey: true }); press({ isComposing: true }); press({ altKey: true })
    expect(open).not.toHaveBeenCalled()
    press()
    expect(open).toHaveBeenCalledOnce()
    settings()
    expect(screen.getByText('The global shortcut is unavailable. The shortcut still works in Solum.')).toBeTruthy()
  })

  it('takes another key, keeps one that was chosen before, and is off without one', async () => {
    stored.general.freezeShortcut = 'CommandOrControl+Shift+F'
    onMac()
    const open = openDraw()
    await openApp()
    await waitFor(() => expect(asked().at(-1)).toBe('CommandOrControl+Shift+F'))
    settings()
    const recorder = screen.getByRole('button', { name: 'Draw and ask: ⌘⇧F' })
    fireEvent.click(recorder)
    expect(screen.queryByRole('button', { name: 'Switch off: Draw and ask' })).toBeNull()
    fireEvent.keyDown(recorder, { key: 'y', code: 'KeyY', metaKey: true, altKey: true })
    await waitFor(() => expect(asked().at(-1)).toBe('CommandOrControl+Alt+Y'))
    expect(stored.general.freezeShortcut).toBe('CommandOrControl+Alt+Y')
    fireEvent.click(await screen.findByRole('button', { name: 'Switch off: Draw and ask' }))
    await waitFor(() => expect(asked().at(-1)).toBeNull())
    expect(stored.general.freezeShortcut).toBe('')
    expect(document.activeElement).toBe(await screen.findByRole('button', { name: 'Draw and ask: Off' }))
    expect(screen.queryByRole('button', { name: 'Switch off: Draw and ask' })).toBeNull()
    fireEvent.keyDown(document.body, { key: 'Escape' })
    fireEvent.keyDown(window, { key: 'y', code: 'KeyY', metaKey: true, altKey: true }); press()
    expect(open).not.toHaveBeenCalled()
    fireEvent.keyDown(document.body, { key: '?', shiftKey: true })
    const row = within(screen.getByRole('dialog', { name: 'Solum Help' })).getByRole('rowheader', { name: /^Draw around something on the screen and ask about it/ }).parentElement!
    expect(row.querySelector('td')!.textContent).toBe('Off')
  })

  it('can be started from the command palette, which is gone before the picture is taken', async () => {
    onMac()
    const open = openDraw().mockImplementation(async () => { expect(screen.queryByRole('dialog', { name: 'Command palette' })).toBeNull() })
    await openApp()
    fireEvent.keyDown(window, { key: 'k', code: 'KeyK', metaKey: true })
    const option = await screen.findByRole('option', { name: /^Draw and ask/ })
    expect(option.querySelector('kbd')!.textContent).toBe('⌃⇧X')
    fireEvent.click(option)
    await waitFor(() => expect(open).toHaveBeenCalledOnce())
  })

  it('is nowhere on another computer, where its keys do nothing', async () => {
    computer = computerAbilities('win32')
    native()
    const open = openDraw()
    await openApp()
    press()
    expect([asked().filter(Boolean), open.mock.calls.length, screen.queryByRole('alert')]).toEqual([[], 0, null])
    settings()
    expect(document.getElementById('settings-general-freezeShortcut')).toBeNull()
    fireEvent.keyDown(document.body, { key: 'Escape' })
    fireEvent.keyDown(document.body, { key: '?', shiftKey: true })
    expect(within(screen.getByRole('dialog', { name: 'Solum Help' })).queryByRole('rowheader', { name: /^Draw around/ })).toBeNull()
  })
})
