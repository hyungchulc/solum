// @vitest-environment jsdom
import { act, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_SOLUM_SETTINGS } from '../../../packages/core/src/settings/settings'
import { api } from './api'
import App from './App'
import { initializeI18n, translate } from './i18n'
import { initializeTheme } from './theme'
import { publishTrayLabels, trayLabels } from './nativeTray'

const fixture = () => ({
  // Tray actions belong to the workspace after first-run Setup has been finished.
  settings: { ...structuredClone(DEFAULT_SOLUM_SETTINGS), general: { ...DEFAULT_SOLUM_SETTINGS.general, onboardingCompleted: true } }, workspaceDir: '/workspace/solum', workspaceKey: 'key', databaseRights: 'private', nextRuns: {}, schedulerTimeZone: 'UTC',
  budget: { limitUsd: 0, spentUsd: 0, callsWithoutCost: 0, since: '2026-12-01T00:00:00Z', resetsAt: '2027-01-01T00:00:00Z', warning: false, usedUp: false },
  models: [], savedViews: [], captures: { total: 0, listed: 0 }, records: [], dashboards: [], evaluatedDashboards: [], activeMemorySystem: 'memory-forest', memoryStatuses: [], memoryProposals: [],
  jobs: [], runs: [], overlaps: [], channels: [], agentServices: [], grokBotBridge: { command: 'ssh …' }, grokBotMcpConfig: { mcpServers: {} },
  exclusionRules: { excludeApps: [], excludeNotifications: { apps: [], keywords: [] } }, audit: [],
  repriseStatus: { enabled: false, capturing: false, stage: 'staged', platform: 'linux', platformSupported: true, nativeBackendAvailable: false, requiredPermissions: [], note: 'Staged', config: { enabled: false, captureScreen: true, captureAudio: false, intervalSeconds: 10 } },
}) as unknown as Awaited<ReturnType<typeof api.bootstrap>>

beforeEach(() => {
  window.matchMedia = vi.fn(() => Object.assign(new EventTarget(), { matches: false })) as unknown as typeof window.matchMedia
  HTMLDialogElement.prototype.showModal = function () { this.open = true }
  HTMLDialogElement.prototype.close = function () { this.open = false }
  localStorage.clear()
  window.history.replaceState({}, '', '/')
  act(() => { initializeTheme().syncFromSettings(DEFAULT_SOLUM_SETTINGS.appearance); initializeI18n().syncFromSettings({ ...DEFAULT_SOLUM_SETTINGS.general, language: 'en' }) })
  vi.spyOn(api, 'bootstrap').mockImplementation(async () => fixture())
  vi.spyOn(api, 'timeline').mockResolvedValue({ frames: [], older: false, newer: false })
  vi.spyOn(api, 'timelineLines').mockResolvedValue({ lines: [] })
})
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks() })

describe('tray labels', () => {
  it('takes every menu string from the catalogs', () => {
    expect(trayLabels(key => translate('ko', key))).toEqual({
      statusIdle: '대기 중',
      statusRecording: '녹음 중',
      statusAgents: '에이전트 실행 중',
      statusPaused: '캡처 일시 정지됨',
      open: 'Solum 열기',
      timeline: '타임라인 열기',
      pause: '캡처 일시 정지',
      resume: '캡처 재개',
      quit: 'Solum 종료',
    })
    expect(trayLabels(key => translate('ja', key)).open).toBe('Solum を開く')
    expect(trayLabels(key => translate('en', key)).pause).toBe('Pause capture')
  })

  it('does not call the native shell in the browser', async () => {
    const invoke = vi.fn()
    Reflect.deleteProperty(window, '__TAURI_INTERNALS__')
    await publishTrayLabels(trayLabels(key => translate('en', key)))
    expect(invoke).not.toHaveBeenCalled()
  })
})

describe('tray actions in the window', () => {
  it('opens the timeline when the tray asks', async () => {
    render(<App />)
    await screen.findByRole('heading', { name: 'Home' })
    expect(screen.queryByRole('dialog', { name: 'Timeline' })).toBeNull()
    await act(async () => { window.dispatchEvent(new Event('solum:tray-open-timeline')) })
    expect(screen.getByRole('dialog', { name: 'Timeline' })).toBeTruthy()
  })
})
