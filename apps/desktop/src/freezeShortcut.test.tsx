// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { computerAbilities } from '../../../packages/core/src/onboarding/computer'
import { DEFAULT_SOLUM_SETTINGS, mergeSettings } from '../../../packages/core/src/settings/settings'
import type { SolumSettings } from '../../../packages/core/src/types'
import { api, showWorkspace } from './api'
import App from './App'
import { mockHome } from './homeTestFixture'
import { initializeTheme } from './theme'
import { initializeI18n } from './i18n'
import { freezeDevice } from './nativeQuickCapture'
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
const pressFreeze = (init: KeyboardEventInit = {}) => fireEvent.keyDown(window, { key: 'F', code: 'KeyF', metaKey: true, shiftKey: true, ...init })
const settings = () => { fireEvent.click(screen.getByRole('button', { name: /^Settings/ })); fireEvent.click(screen.getByRole('tab', { name: 'Shortcuts' })) }

describe('the freeze shortcut (#954)', () => {
  it('opens the frozen screen from the app shortcut once, and is off as a global key on this device until turned on', async () => {
    vi.spyOn(navigator, 'platform', 'get').mockReturnValue('MacIntel')
    native()
    const openFreeze = vi.spyOn(nativeTimelineWindow, 'openFreeze').mockResolvedValue()
    const register = vi.spyOn(freezeDevice, 'register').mockImplementation(async (key, report) => { report(key ? 'active' : 'inactive') })
    await openApp()
    // Off by default on this device, so nothing is registered in every app yet.
    expect(register.mock.calls[0]?.[0]).toBeNull()
    pressFreeze({ repeat: true }); pressFreeze({ metaKey: false, ctrlKey: true }); pressFreeze({ isComposing: true }); pressFreeze({ altKey: true })
    expect(openFreeze).not.toHaveBeenCalled()
    pressFreeze()
    expect(openFreeze).toHaveBeenCalledOnce()
    await waitFor(() => expect(nativeTimelineWindow.openFreeze).toHaveBeenCalledTimes(1))
    // Settings shows the key and the switch of this device.
    settings()
    const toggle = () => screen.getByRole('switch', { name: 'Freeze the screen in every app' }) as HTMLButtonElement
    expect(toggle().getAttribute('aria-checked')).toBe('false')
    expect(screen.getByText('Keeps the screen as it is, to draw on it and ask about a part of it.')).toBeTruthy()
    fireEvent.click(toggle())
    await waitFor(() => expect(register.mock.calls.at(-1)?.[0]).toBe(stored.general.freezeShortcut))
    expect(toggle().getAttribute('aria-checked')).toBe('true')
    expect(localStorage.getItem('solum.native-freeze.enabled')).toBe('true')
    // The device yes is not a workspace setting.
    expect(api.updateSettings).not.toHaveBeenCalled()
    fireEvent.keyDown(window, { key: 'Escape' })
    // With the global key active, the press belongs to the native side and is not opened twice.
    openFreeze.mockClear()
    pressFreeze()
    expect(openFreeze).not.toHaveBeenCalled()
    // Turned off, the key works in Solum again and the OS reservation is released.
    settings(); fireEvent.click(toggle())
    await waitFor(() => expect(register.mock.calls.at(-1)?.[0]).toBeNull())
    expect(localStorage.getItem('solum.native-freeze.enabled')).toBe('false')
    fireEvent.keyDown(window, { key: 'Escape' })
    pressFreeze()
    expect(openFreeze).toHaveBeenCalledOnce()
  })

  it('lets the user choose another key, and registers it when the global key is on', async () => {
    vi.spyOn(navigator, 'platform', 'get').mockReturnValue('MacIntel')
    native(); localStorage.setItem('solum.native-freeze.enabled', 'true')
    const register = vi.spyOn(freezeDevice, 'register').mockImplementation(async (key, report) => { report(key ? 'active' : 'inactive') })
    await openApp()
    expect(register.mock.calls.at(-1)?.[0]).toBe('CommandOrControl+Shift+F')
    settings()
    const recorder = screen.getByRole('button', { name: /^Freeze the screen:/ })
    fireEvent.click(recorder)
    fireEvent.keyDown(recorder, { key: 'y', code: 'KeyY', metaKey: true, altKey: true })
    await waitFor(() => expect(api.updateSettings).toHaveBeenCalledWith({ general: { freezeShortcut: 'CommandOrControl+Alt+Y' } }))
    await waitFor(() => expect(register.mock.calls.at(-1)?.[0]).toBe('CommandOrControl+Alt+Y'))
    expect(stored.general.freezeShortcut).toBe('CommandOrControl+Alt+Y')
  })

  it('is offered only in the Mac app, and says so when pressed elsewhere', async () => {
    computer = computerAbilities('win32')
    native()
    const register = vi.spyOn(freezeDevice, 'register').mockImplementation(async (key, report) => { report(key ? 'active' : 'inactive') })
    const openFreeze = vi.spyOn(nativeTimelineWindow, 'openFreeze').mockResolvedValue()
    await openApp()
    // Nothing is ever registered for a window that this computer does not have.
    expect(register.mock.calls.every(([key]) => key === null)).toBe(true)
    settings()
    expect(screen.queryByRole('switch', { name: 'Freeze the screen in every app' })).toBeNull()
    expect(screen.queryByRole('button', { name: /^Freeze the screen:/ })).toBeNull()
    fireEvent.keyDown(window, { key: 'Escape' })
    fireEvent.keyDown(window, { key: 'F', code: 'KeyF', ctrlKey: true, shiftKey: true })
    expect(openFreeze).not.toHaveBeenCalled()
    expect(await screen.findByText('Solum can freeze the screen only in the Mac app.')).toBeTruthy()
  })
})
