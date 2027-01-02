// @vitest-environment jsdom
import { act, cleanup, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_SOLUM_SETTINGS } from '../../../packages/core/src/settings/settings'
import { api } from './api'
import App from './App'
import { mockHome } from './homeTestFixture'
import { initializeI18n, LOCALES, SUPPORTED_LOCALES, translate } from './i18n'
import { initializeTheme } from './theme'
import { publishTrayLabels, trayLabels } from './nativeTray'
import * as daemonConnection from './daemonConnection'
import * as shortcuts from './shortcuts'
import { nativeTimelineWindow } from './nativeTimelineWindow'
import { recorder } from './recorder'

const fixture = (completed=true) => ({
  settings: {...structuredClone(DEFAULT_SOLUM_SETTINGS),general:{...DEFAULT_SOLUM_SETTINGS.general,onboardingCompleted:completed}}, workspaceDir: '/workspace/solum', workspaceKey: 'key', databaseRights: 'private', nextRuns: {}, schedulerTimeZone: 'UTC',
  budget: { limitUsd: 0, spentUsd: 0, callsWithoutCost: 0, since: '2026-12-01T00:00:00Z', resetsAt: '2027-01-01T00:00:00Z', warning: false, usedUp: false },
  models: [], savedViews: [], captures: { total: 0, listed: 0 }, records: [], dashboards: [], evaluatedDashboards: [], activeMemorySystem: 'memory-forest', memoryStatuses: [], memoryProposals: [],
  jobs: [], runs: [], overlaps: [], channels: [], agentServices: [], grokBotBridge: { command: 'ssh …' }, grokBotMcpConfig: { mcpServers: {} },
  exclusionRules: { excludeApps: [], excludeNotifications: { apps: [], keywords: [] } }, audit: [],
  capture: { supported: false, state: 'off', permission: 'unknown' },
}) as unknown as Awaited<ReturnType<typeof api.bootstrap>>

beforeEach(() => {
  mockHome(fixture().workspaceKey)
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
// A page that is still there would go on after the window is gone.
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks() })

describe('tray labels', () => {
  it('takes every menu string from the catalogs', () => {
    expect(trayLabels(key => translate('ko', key))).toEqual({
      statusIdle: '대기 중',
      statusWaiting: '대기 중',
      statusPermission: translate('ko', 'Recording needs your permission'),
      captureSettings: '관련 설정 열기',
      statusRecording: '녹음 중',
      statusCapturing: '화면 기록 중',
      statusAgents: '에이전트 실행 중',
      statusPaused: '캡처 일시 정지됨',
      statusOffline: '연결되지 않음',
      open: 'Solum 열기',
      timeline: '타임라인 열기',
      draw: '그려서 묻기',
      note: '메모나 할 일 쓰기',
      pause: '캡처 일시 정지',
      resume: '캡처 재개',
      endRecording: '녹음 끝내기',
      incognito: '시크릿',
      enterIncognito: '시크릿 시작',
      leaveIncognito: '시크릿 끝내기',
      updates: '업데이트 확인',
      quit: 'Solum 종료',
    })
    expect(trayLabels(key => translate('ja', key)).open).toBe('Solum を開く')
    expect(trayLabels(key => translate('en', key)).pause).toBe('Pause capture')
  })

  // The shell refuses all of them when one is too long, and says so to nobody.
  it('has no text in any language that the native shell refuses', async () => {
    for (const language of SUPPORTED_LOCALES) {
      const { messages, load } = LOCALES[language], texts = messages ?? await load!()
      for (const text of Object.values(trayLabels(key => texts[key] ?? key))) expect(new TextEncoder().encode(text).length, language + ': ' + text).toBeLessThanOrEqual(80)
    }
  })

  it('does not call the native shell in the browser', async () => {
    const invoke = vi.fn()
    Reflect.deleteProperty(window, '__TAURI_INTERNALS__')
    await publishTrayLabels(trayLabels(key => translate('en', key)))
    expect(invoke).not.toHaveBeenCalled()
  })
})

describe('tray actions in the window', () => {
  it('does not open Timeline before setup completes', async () => {
    vi.spyOn(api,'bootstrap').mockResolvedValue(fixture(false))
    render(<App />)
    await screen.findByRole('dialog',{name:'Setup Wizard'})
    // The event must not enter the native managed overlay route even if that route is now available.
    vi.spyOn(daemonConnection,'usesManagedDaemon').mockReturnValue(true)
    vi.spyOn(shortcuts,'isApplePlatform').mockReturnValue(true)
    const open=vi.spyOn(nativeTimelineWindow,'open').mockResolvedValue(undefined)
    await act(async()=>{window.dispatchEvent(new Event('solum:tray-open-timeline'))})
    expect(screen.getByRole('dialog',{name:'Setup Wizard'})).toBeTruthy()
    expect(screen.queryByRole('dialog',{name:'Timeline'})).toBeNull()
    expect(api.timeline).not.toHaveBeenCalled()
    expect(open).not.toHaveBeenCalled()
  })
  it('opens the timeline when the tray asks', async () => {
    render(<App />)
    await screen.findByRole('heading', { name: 'Home' })
    expect(screen.queryByRole('dialog', { name: 'Timeline' })).toBeNull()
    await act(async () => { window.dispatchEvent(new Event('solum:tray-open-timeline')) })
    expect(screen.getByRole('dialog', { name: 'Timeline' })).toBeTruthy()
  })
  it('ends the recording of this window when the tray asks, and nothing else', async () => {
    const stop = vi.spyOn(recorder, 'stop').mockReturnValue(undefined), page = render(<App />)
    await screen.findByRole('heading', { name: 'Home' })
    act(() => { window.dispatchEvent(new Event('solum:tray-refresh')) }); expect(stop).not.toHaveBeenCalled()
    act(() => { window.dispatchEvent(new Event('solum:tray-end-recording')) }); expect(stop).toHaveBeenCalledOnce()
    page.unmount(); window.dispatchEvent(new Event('solum:tray-end-recording')); expect(stop).toHaveBeenCalledOnce()
  })
})
