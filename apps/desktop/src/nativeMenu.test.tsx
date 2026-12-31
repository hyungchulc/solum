// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { DEFAULT_SOLUM_SETTINGS } from '../../../packages/core/src/settings/settings'
import { api } from './api'
import App from './App'
import { DesktopRoot } from './DesktopRoot'
import { mockHome } from './homeTestFixture'
import { initializeI18n } from './i18n'
import { publishMenuLanguage } from './nativeMenu'
import * as shortcuts from './shortcuts'
import { initializeTheme } from './theme'

const invoke = vi.hoisted(() => vi.fn())
vi.mock('@tauri-apps/api/core', () => ({ invoke }))

const fixture = (completed = true) => ({
  settings: { ...structuredClone(DEFAULT_SOLUM_SETTINGS), general: { ...DEFAULT_SOLUM_SETTINGS.general, language: 'en', onboardingCompleted: completed } }, workspaceDir: '/workspace/solum', workspaceKey: 'key', databaseRights: 'private', nextRuns: {}, schedulerTimeZone: 'UTC',
  budget: { limitUsd: 0, spentUsd: 0, callsWithoutCost: 0, since: '2026-12-01T00:00:00Z', resetsAt: '2027-01-01T00:00:00Z', warning: false, usedUp: false },
  models: [], savedViews: [], captures: { total: 0, listed: 0 }, records: [], dashboards: [], evaluatedDashboards: [], activeMemorySystem: 'memory-forest', memoryStatuses: [], memoryProposals: [],
  jobs: [], runs: [], overlaps: [], channels: [], agentServices: [], grokBotBridge: { command: 'ssh …' }, grokBotMcpConfig: { mcpServers: {} },
  exclusionRules: { excludeApps: [], excludeNotifications: { apps: [], keywords: [] } }, audit: [],
  repriseStatus: { enabled: false, capturing: false, stage: 'staged', platform: 'linux', platformSupported: true, nativeBackendAvailable: false, requiredPermissions: [], note: 'Staged', config: { enabled: false, captureScreen: true, captureAudio: false, intervalSeconds: 10 } },
}) as unknown as Awaited<ReturnType<typeof api.bootstrap>>

beforeEach(() => {
  invoke.mockReset().mockResolvedValue(undefined)
  mockHome('key')
  window.matchMedia = vi.fn(() => Object.assign(new EventTarget(), { matches: false })) as unknown as typeof window.matchMedia
  HTMLDialogElement.prototype.showModal = function () { this.open = true }
  HTMLDialogElement.prototype.close = function () { this.open = false }
  localStorage.clear()
  window.history.replaceState({}, '', '/')
  act(() => { initializeTheme().syncFromSettings(DEFAULT_SOLUM_SETTINGS.appearance); initializeI18n().syncFromSettings({ ...DEFAULT_SOLUM_SETTINGS.general, language: 'en' }) })
  vi.spyOn(api, 'bootstrap').mockImplementation(async () => fixture())
})
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks() })

const choose = (event: string) => act(async () => { window.dispatchEvent(new Event(event)) })
const settings = () => screen.queryByRole('dialog', { name: 'Settings' })
const languages = () => invoke.mock.calls.filter(([command]) => command === 'set_app_menu_language').map(([, args]) => args.language as string)

it('tells the Mac app which language it shows, also when that changes', async () => {
  vi.stubGlobal('__TAURI_INTERNALS__', {})
  vi.spyOn(shortcuts, 'isApplePlatform').mockReturnValue(true)
  render(<DesktopRoot />)
  await waitFor(() => expect(languages().at(-1)).toBe('en'))
  act(() => { initializeI18n().setPreference('ko') })
  await waitFor(() => expect(languages().at(-1)).toBe('ko'))
  // Its texts come later. Until then the window is in English, and so is the menu.
  act(() => { initializeI18n().setPreference('de') })
  await waitFor(() => expect(languages().at(-1)).toBe('de'))
})

it('says nothing where there is no such menu', async () => {
  await publishMenuLanguage('ko')
  vi.stubGlobal('__TAURI_INTERNALS__', {})
  vi.spyOn(shortcuts, 'isApplePlatform').mockReturnValue(false)
  await publishMenuLanguage('ko')
  expect(invoke).not.toHaveBeenCalled()
})

it('opens Settings and Help from the menu', async () => {
  render(<App />)
  await screen.findByRole('heading', { name: 'Home' })
  await choose('solum:menu-settings')
  const opened = settings()
  expect(opened).toBeTruthy()
  // It is no switch: chosen again, what is open stays.
  await choose('solum:menu-settings')
  expect(settings()).toBe(opened)
  await choose('solum:menu-help')
  expect(screen.getByRole('dialog', { name: 'Solum Help' }).textContent).toContain('Connect a model')
  await choose('solum:menu-shortcuts')
  expect(screen.getByRole('dialog', { name: 'Solum Help' }).querySelector('table')).toBeTruthy()
})

it('opens none of them during Setup', async () => {
  vi.spyOn(api, 'bootstrap').mockResolvedValue(fixture(false))
  render(<App />)
  await screen.findByRole('dialog', { name: 'Setup Wizard' })
  for (const event of ['solum:menu-settings', 'solum:menu-help', 'solum:menu-shortcuts']) await choose(event)
  expect(settings()).toBeNull()
  expect(screen.queryByRole('dialog', { name: 'Solum Help' })).toBeNull()
})

it('keeps the key for Settings to itself while it is held down, so that the menu does not get it too', async () => {
  render(<App />)
  await screen.findByRole('heading', { name: 'Home' })
  const key = { key: ',', code: 'Comma', ctrlKey: true }
  // `fireEvent` says false when the page has taken the key.
  expect(fireEvent.keyDown(window, key)).toBe(false)
  expect(settings()).toBeTruthy()
  expect(fireEvent.keyDown(window, { ...key, repeat: true })).toBe(false)
  expect(settings()).toBeTruthy()
})
