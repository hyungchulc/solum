// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_SOLUM_SETTINGS, mergeSettings } from '../../../packages/core/src/settings/settings'
import type { SettingsSection, SolumSettings } from '../../../packages/core/src/types'
import { OPENCODE_TERMS_VERSION } from '../../../packages/core/src/models/openCodeTerms'
import { api, type Bootstrap } from './api'
import { SettingsModal } from './components/SettingsModal'
import { ModelPicker } from './components/ModelPicker'
import { useLearnChoice } from './components/LearnConsent'
import { initializeI18n } from './i18n'
import { initializeTheme } from './theme'

const NOTE = 'Free through OpenCode 2, without an account. It receives your message and matching notes. OpenCode says that they may be used to improve the model.'
const PICKLE = { id: 'opencode/big-pickle', name: 'Big Pickle (OpenCode)', kind: 'cli' as const, command: 'opencode', model: 'big-pickle', available: true, learns: true, note: NOTE }
const QUESTION = 'Big Pickle (OpenCode) may learn from what you send'
let stored: SolumSettings

function fixture(): Bootstrap {
  return {
    settings: structuredClone(stored), workspaceDir: '/workspace/solum', workspaceKey: 'key', databaseRights: 'private', nextRuns: {}, schedulerTimeZone: 'UTC',
    budget: { limitUsd: 0, spentUsd: 0, callsWithoutCost: 0, since: '2026-12-01T00:00:00Z', resetsAt: '2027-01-01T00:00:00Z', warning: false, usedUp: false, models: [] },
    models: [
      { id: 'codex', name: 'Codex', kind: 'cli', command: 'codex', available: true, note: 'Detected' },
      { id: 'ollama/small', name: 'Small', kind: 'local', command: 'ollama', available: true, note: 'On this computer' },
      { id: 'auto', name: 'Auto', kind: 'builtin', available: true, note: 'Picks for each message' },
      PICKLE,
    ],
    savedViews: [], captures: { total: 0, listed: 0 }, records: [], dashboards: [], evaluatedDashboards: [], activeMemorySystem: 'memory-forest',
    memoryStatuses: [], memoryProposals: [], jobs: [], runs: [], overlaps: [], channels: [], agentServices: [],
    grokBotBridge: { command: 'ssh …' }, grokBotMcpConfig: { mcpServers: { solum: { type: 'http', url: 'http://localhost:47821/mcp' } } },
    exclusionRules: { excludeApps: [], excludeNotifications: { apps: [], keywords: [] } }, incognito: { chats: [], holds: { chats: 0, turns: 0, files: 0, unanswered: 0 }, mark: ':0' }, audit: [],
    repriseStatus: { enabled: false, capturing: false, incognito: false, stage: 'staged', platform: 'linux', platformSupported: true, nativeBackendAvailable: false, requiredPermissions: [], note: 'Staged', config: { enabled: false, captureScreen: true, captureAudio: false, intervalSeconds: 10 } },
  }
}
beforeEach(() => {
  stored = structuredClone(DEFAULT_SOLUM_SETTINGS); stored.general.onboardingCompleted = true
  window.matchMedia = vi.fn(() => Object.assign(new EventTarget(), { matches: false })) as unknown as typeof window.matchMedia
  HTMLDialogElement.prototype.showModal = function () { this.open = true }
  HTMLDialogElement.prototype.close = function () { this.open = false }
  localStorage.clear(); window.history.replaceState({}, '', '/')
  act(() => { initializeTheme().syncFromSettings(stored.appearance); initializeI18n().syncFromSettings(stored.general) })
  vi.spyOn(api, 'bootstrap').mockImplementation(async () => fixture())
  vi.spyOn(api, 'updateSettings').mockImplementation(async patch => { stored = mergeSettings(stored, patch); return { settings: structuredClone(stored) } })
  vi.spyOn(api, 'allowLearnOnce').mockImplementation(async () => ({ allowed: true }))
})
afterEach(() => { cleanup(); vi.restoreAllMocks() })

const modal = (tab: SettingsSection = 'models') => render(<SettingsModal data={fixture()} initialTab={tab} close={vi.fn()} onSettings={vi.fn()} />)
const select = (name: string, value: string) => fireEvent.change(screen.getByRole('combobox', { name }), { target: { value } })
const question = () => screen.queryByRole('dialog', { name: QUESTION })

function PickerHost({ data, onPick }: { data: Bootstrap; onPick: (id: string) => void }) {
  const learn = useLearnChoice(data)
  return <ModelPicker models={data.models} label="Chat model" picked="" defaultModel="codex" disabled={false} onChange={onPick} learn={learn} />
}

describe('a model whose terms say that what is sent to it may learn', () => {
  it('asks before it is chosen, says what happens to the text, and Cancel keeps the old choice', () => {
    modal('models')
    select('Default provider', 'opencode/big-pickle')
    const asked = question()!
    expect(asked).toBeTruthy()
    expect(within(asked).getByText(NOTE)).toBeTruthy()
    expect(within(asked).getByRole('button', { name: 'Cancel' })).toBeTruthy()
    expect(within(asked).getByRole('button', { name: 'Use once' })).toBeTruthy()
    expect(within(asked).getByRole('button', { name: 'Don’t ask again for this model' })).toBeTruthy()
    fireEvent.click(within(asked).getByRole('button', { name: 'Cancel' }))
    expect(question()).toBeNull()
    expect(stored.models.defaultProvider).toBe('solum-local')
    expect(stored.models.learnsConsent).toEqual({})
    expect(api.updateSettings).not.toHaveBeenCalled()
    expect(api.allowLearnOnce).not.toHaveBeenCalled()
  })

  it('Use once lets the choice stand without keeping a yes, and asks again the next time it is picked', async () => {
    modal('models')
    select('Default provider', 'opencode/big-pickle')
    fireEvent.click(screen.getByRole('button', { name: 'Use once' }))
    await waitFor(() => expect(stored.models.defaultProvider).toBe('opencode/big-pickle'))
    expect(api.allowLearnOnce).toHaveBeenCalledWith('opencode/big-pickle')
    expect(stored.models.learnsConsent).toEqual({})
    expect(question()).toBeNull()
    // Nothing was kept, so picking it again asks again.
    select('Default provider', 'codex')
    await waitFor(() => expect(stored.models.defaultProvider).toBe('codex'))
    select('Default provider', 'opencode/big-pickle')
    expect(question()).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(stored.models.defaultProvider).toBe('codex')
  })

  it('Don’t ask again keeps the yes for this model and the current terms, and a newer terms version asks again', async () => {
    modal('models')
    select('Default provider', 'opencode/big-pickle')
    fireEvent.click(screen.getByRole('button', { name: 'Don’t ask again for this model' }))
    await waitFor(() => expect(stored.models.learnsConsent).toEqual({ 'opencode/big-pickle': OPENCODE_TERMS_VERSION }))
    await waitFor(() => expect(stored.models.defaultProvider).toBe('opencode/big-pickle'))
    expect(api.allowLearnOnce).not.toHaveBeenCalled()
    // The same terms again ask nothing.
    select('Default provider', 'codex')
    await waitFor(() => expect(stored.models.defaultProvider).toBe('codex'))
    select('Default provider', 'opencode/big-pickle')
    await waitFor(() => expect(stored.models.defaultProvider).toBe('opencode/big-pickle'))
    expect(question()).toBeNull()
    // A yes to older terms does not count: OpenCode changed them, so Solum asks again.
    cleanup(); stored.models.learnsConsent = { 'opencode/big-pickle': '2025-01-01' }; stored.models.defaultProvider = 'solum-local'
    modal('models')
    select('Default provider', 'opencode/big-pickle')
    expect(question()).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(stored.models.defaultProvider).toBe('solum-local')
  })

  it('shows each kept yes under Models of the settings and takes it back, so it is asked again', async () => {
    stored.models.learnsConsent = { 'opencode/big-pickle': OPENCODE_TERMS_VERSION }
    modal('models')
    expect(screen.getByText('Agreed')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Take back the yes for Big Pickle (OpenCode)' }))
    await waitFor(() => expect(stored.models.learnsConsent).toEqual({}))
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Take back the yes for Big Pickle (OpenCode)' })).toBeNull())
    select('Default provider', 'opencode/big-pickle')
    expect(question()).toBeTruthy()
  })

  it('asks in the chat model picker too: Cancel picks nothing, Use once picks it and keeps nothing', async () => {
    const onPick = vi.fn()
    render(<PickerHost data={fixture()} onPick={onPick} />)
    const picker = () => screen.getByRole('combobox', { name: 'Chat model' })
    fireEvent.change(picker(), { target: { value: 'opencode/big-pickle' } })
    expect(question()).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(onPick).not.toHaveBeenCalled()
    fireEvent.change(picker(), { target: { value: 'opencode/big-pickle' } })
    fireEvent.click(screen.getByRole('button', { name: 'Use once' }))
    await waitFor(() => expect(onPick).toHaveBeenCalledWith('opencode/big-pickle'))
    expect(api.allowLearnOnce).toHaveBeenCalledWith('opencode/big-pickle')
    expect(stored.models.learnsConsent).toEqual({})
  })
})
