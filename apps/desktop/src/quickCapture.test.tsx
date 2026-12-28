// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_SOLUM_SETTINGS, mergeSettings } from '../../../packages/core/src/settings/settings'
import type { SolumSettings } from '../../../packages/core/src/types'
import { api } from './api'
import App from './App'
import { SettingsModal } from './components/SettingsModal'
import { initializeTheme } from './theme'
import { initializeI18n } from './i18n'

let stored: SolumSettings
const fixture = () => ({
  settings: structuredClone(stored), workspaceDir: '/workspace/solum', databaseRights: 'private', nextRuns: {}, schedulerTimeZone: 'UTC',
  budget: { limitUsd: 0, spentUsd: 0, callsWithoutCost: 0, since: '2026-12-01T00:00:00Z', resetsAt: '2027-01-01T00:00:00Z', warning: false, usedUp: false },
  models: [], savedViews: [], records: [], dashboards: [], evaluatedDashboards: [], activeMemorySystem: 'memory-forest', memoryStatuses: [], memoryProposals: [],
  jobs: [], runs: [], overlaps: [], channels: [], agentServices: [], grokBotMcpConfig: { mcpServers: {} },
  exclusionRules: { excludeApps: [], excludeNotifications: { apps: [], keywords: [] } }, audit: [],
  repriseStatus: { enabled: false, capturing: false, stage: 'staged', platform: 'linux', platformSupported: true, nativeBackendAvailable: false, requiredPermissions: [], note: 'Staged', config: { enabled: false, captureScreen: true, captureAudio: false, intervalSeconds: 10 } },
}) as unknown as Awaited<ReturnType<typeof api.bootstrap>>

beforeEach(() => {
  stored = structuredClone(DEFAULT_SOLUM_SETTINGS)
  window.matchMedia = vi.fn(() => Object.assign(new EventTarget(), { matches: false })) as unknown as typeof window.matchMedia
  HTMLDialogElement.prototype.showModal = function () { this.open = true }
  HTMLDialogElement.prototype.close = function () { this.open = false }
  localStorage.clear(); window.history.replaceState({}, '', '/')
  act(() => { initializeTheme().syncFromSettings(stored.appearance); initializeI18n().syncFromSettings({ ...stored.general, language: 'en' }) })
  vi.spyOn(api, 'bootstrap').mockImplementation(async () => fixture())
  vi.spyOn(api, 'updateSettings').mockImplementation(async patch => { stored = mergeSettings(stored, patch); return { settings: structuredClone(stored) } })
})
afterEach(() => { cleanup(); vi.restoreAllMocks() })

const pressCapture = (init: KeyboardEventInit = {}) => fireEvent.keyDown(window, { key: 'C', code: 'KeyC', ctrlKey: true, shiftKey: true, ...init })

describe('quick capture in the browser', () => {
  it('opens with the in-app shortcut and saves a task with tags to the inbox', async () => {
    const create = vi.spyOn(api, 'create').mockImplementation(async input => ({ record: { ...input, id: 'r1' } as never }))
    render(<App />)
    await screen.findByRole('heading', { name: 'Home' })
    expect(screen.queryByRole('dialog', { name: 'Quick capture' })).toBeNull()
    pressCapture()
    const panel = await screen.findByRole('dialog', { name: 'Quick capture' })
    fireEvent.click(screen.getByRole('radio', { name: 'Task' }))
    const text = screen.getByRole('textbox', { name: 'Note or task' })
    fireEvent.change(text, { target: { value: 'Call Sam #work\nAbout the invoice' } })
    fireEvent.change(screen.getByRole('textbox', { name: 'Tags' }), { target: { value: 'calls' } })
    fireEvent.keyDown(text, { key: 'Enter' })
    await waitFor(() => expect(create).toHaveBeenCalledOnce())
    expect(create.mock.calls[0]![0]).toEqual({ type: 'task', title: 'Call Sam', body: 'About the invoice', status: 'inbox', tags: ['work', 'calls'], provenance: 'user_direct' })
    await screen.findByText(/Saved the task/)
    expect(panel.querySelector('.quick-capture-saved')?.textContent).toContain('Saved the task “Call Sam” to the One DB inbox.')
    fireEvent.keyDown(panel, { key: 'Escape' })
    expect(screen.queryByRole('dialog', { name: 'Quick capture' })).toBeNull()
  })

  it('does not save on Enter while Korean is being composed, and Shift+Enter adds a line', async () => {
    const create = vi.spyOn(api, 'create').mockResolvedValue({ record: { title: 'x' } as never })
    render(<App />)
    await screen.findByRole('heading', { name: 'Home' })
    pressCapture()
    const text = await screen.findByRole('textbox', { name: 'Note or task' })
    fireEvent.change(text, { target: { value: '한글' } })
    fireEvent.keyDown(text, { key: 'Enter', isComposing: true })
    fireEvent.keyDown(text, { key: 'Enter', shiftKey: true })
    await new Promise(resolve => setTimeout(resolve, 20))
    expect(create).not.toHaveBeenCalled()
  })

  it('ignores the shortcut while Korean is being composed', async () => {
    render(<App />)
    await screen.findByRole('heading', { name: 'Home' })
    pressCapture({ isComposing: true })
    expect(screen.queryByRole('dialog', { name: 'Quick capture' })).toBeNull()
  })

  it('pastes from the clipboard only when asked', async () => {
    const readText = vi.fn(async () => 'From the clipboard')
    Object.defineProperty(navigator, 'clipboard', { value: { readText }, configurable: true })
    render(<App />)
    await screen.findByRole('heading', { name: 'Home' })
    pressCapture()
    const text = await screen.findByRole('textbox', { name: 'Note or task' }) as HTMLTextAreaElement
    expect(readText).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Paste from clipboard' }))
    await waitFor(() => expect(text.value).toBe('From the clipboard'))
  })

  it('explains in Settings that the browser shortcut works only inside Solum', async () => {
    render(<SettingsModal data={fixture()} initialTab="general" close={vi.fn()} onSettings={vi.fn()} quickCapture={{ mode: 'inApp', problem: '' }} />)
    expect(screen.getByText('In the browser, the quick capture shortcut works only while Solum is open and focused.')).toBeTruthy()
    const button = screen.getByRole('button', { name: 'Quick capture shortcut' }) as HTMLButtonElement
    expect(button.disabled).toBe(false)
  })

  it('records a new shortcut in Settings and saves it', async () => {
    render(<SettingsModal data={fixture()} initialTab="general" close={vi.fn()} onSettings={vi.fn()} />)
    const button = screen.getByRole('button', { name: 'Quick capture shortcut' })
    fireEvent.click(button)
    expect(button.getAttribute('aria-pressed')).toBe('true')
    fireEvent.keyDown(window, { key: 'n', code: 'KeyN', ctrlKey: true, altKey: true })
    await waitFor(() => expect(api.updateSettings).toHaveBeenCalledWith({ general: { quickCaptureShortcut: 'CommandOrControl+Alt+N' } }))
  })
})
