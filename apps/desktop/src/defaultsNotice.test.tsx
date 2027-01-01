// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_SOLUM_SETTINGS } from '../../../packages/core/src/settings/settings'
import type { FirstDayDefaultsNotice } from '../../../packages/core/src/settings/settings'
import { api, type Bootstrap } from './api'
import App from './App'
import { mockHome } from './homeTestFixture'
import { initializeI18n } from './i18n'

let home: ReturnType<typeof mockHome>
const offers: FirstDayDefaultsNotice = {
  adopted: ['general.defaultLandingView', 'models.reasoningEffort'],
  offers: [
    { path: 'privacy.gateStrictness', from: 'strict', to: 'standard' },
    { path: 'advanced.dataRetentionDays', from: 365, to: 0 },
  ],
}
const fixture = (notice: FirstDayDefaultsNotice | undefined): Bootstrap => ({
  settings: { ...structuredClone(DEFAULT_SOLUM_SETTINGS), general: { ...DEFAULT_SOLUM_SETTINGS.general, language: 'en', onboardingCompleted: true, defaultLandingView: 'Dashboard' } },
  ...(notice && { defaultsNotice: structuredClone(notice) }),
} as unknown as Bootstrap)
const base = (extra: Partial<Bootstrap>): Bootstrap => ({
  ...fixture(undefined), workspaceDir: '/workspace/solum', workspaceKey: 'key', databaseRights: 'private', nextRuns: {}, schedulerTimeZone: 'UTC',
  budget: { limitUsd: 0, spentUsd: 0, callsWithoutCost: 0, since: '2026-12-01T00:00:00Z', resetsAt: '2027-01-01T00:00:00Z', warning: false, usedUp: false, models: [] },
  models: [{ id: 'auto', name: 'Auto', kind: 'builtin', available: true, note: '' }, { id: 'claude', name: 'Claude Code', kind: 'cli', available: true, note: '' }],
  records: [], savedViews: [], captures: { total: 0, listed: 0 }, dashboards: [], evaluatedDashboards: [], activeMemorySystem: 'memory-forest', memoryStatuses: [], memoryProposals: [],
  jobs: [], runs: [], overlaps: [], channels: [], agentServices: [], grokBotBridge: { command: '' }, grokBotMcpConfig: { mcpServers: { solum: { type: 'http', url: '' } } },
  exclusionRules: { excludeApps: [], excludeNotifications: { apps: [], keywords: [] } }, audit: [], ...extra,
})

beforeEach(() => {
  window.matchMedia = vi.fn(() => Object.assign(new EventTarget(), { matches: false })) as unknown as typeof window.matchMedia
  HTMLDialogElement.prototype.showModal = function () { this.open = true }
  HTMLDialogElement.prototype.close = function () { this.open = false }
  localStorage.clear()
  home = mockHome('key')
  vi.spyOn(api, 'dashboardLayout').mockRejectedValue(new Error('not there'))
  vi.spyOn(api, 'notices').mockResolvedValue({ notices: [], unchecked: [] })
  vi.spyOn(api, 'brief').mockResolvedValue(null)
  act(() => initializeI18n().setPreference('en'))
})
afterEach(() => { cleanup(); vi.restoreAllMocks() })

describe('the line about the defaults of today (#939)', () => {
  it('names what changed, leads to it, answers each question and comes once', async () => {
    let notice: FirstDayDefaultsNotice | undefined = offers
    vi.spyOn(api, 'bootstrap').mockImplementation(async () => base({ ...fixture(notice) }))
    const answer = vi.spyOn(api, 'answerFirstDayDefaults').mockImplementation(async body => {
      if (body.accept) notice = { ...notice!, offers: notice!.offers.filter((offer) => offer.path !== body.accept) }
      if (body.keep) notice = { ...notice!, offers: notice!.offers.filter((offer) => offer.path !== body.keep) }
      if (body.close || notice?.offers.length === 0) notice = undefined
      return { settings: structuredClone(DEFAULT_SOLUM_SETTINGS), ...(notice && { defaultsNotice: notice }) }
    })
    render(<App />)
    await screen.findByRole('heading', { name: 'Dashboard', level: 1 })
    expect(screen.queryByRole('heading', { name: 'Home', level: 1 })).toBeNull()
    const line = await waitFor(() => { const found = document.querySelector<HTMLElement>('.defaults-notice'); expect(found).toBeTruthy(); return found! })
    expect(line.textContent).toContain('Solum now starts with the Dashboard, and thinking is automatic.')
    expect(line.textContent).toContain('Execution Gate strictness: Strict → Standard')
    expect(line.textContent).toContain('Delete captures after 365 days → Keep all captures')
    expect(line.textContent).toContain('New workspaces use another setting here. Take it over?')

    // Change it back here: opens Settings on the setting that changed.
    fireEvent.click(within(line).getByRole('button', { name: 'Change it back here' }))
    const dialog = await screen.findByRole('dialog', { name: 'Settings' })
    await waitFor(() => expect(document.activeElement?.id).toBe('settings-general-defaultLandingView'))
    expect(within(dialog).getByRole('tab', { name: /General/ }).getAttribute('aria-selected')).toBe('true')
    fireEvent.click(within(dialog).getByRole('button', { name: 'Close' }))

    // Take one over, keep the other: each answer goes to the daemon, and the line stays until all are answered.
    const gate = screen.getByText('Execution Gate strictness: Strict → Standard').closest('p')!
    fireEvent.click(within(gate).getByRole('button', { name: 'Take it over' }))
    await waitFor(() => expect(answer).toHaveBeenCalledWith({ accept: 'privacy.gateStrictness' }))
    await waitFor(() => expect(screen.queryByText('Execution Gate strictness: Strict → Standard')).toBeNull())
    const retention = screen.getByText('Delete captures after 365 days → Keep all captures').closest('p')!
    fireEvent.click(within(retention).getByRole('button', { name: 'Keep the old setting' }))
    await waitFor(() => expect(answer).toHaveBeenCalledWith({ keep: 'advanced.dataRetentionDays' }))
    await waitFor(() => expect(document.querySelector('.defaults-notice')).toBeNull())
  })

  it('closes the line and leads to thinking when only that changed', async () => {
    let notice: FirstDayDefaultsNotice | undefined = { adopted: ['models.reasoningEffort'], offers: [] }
    vi.spyOn(api, 'bootstrap').mockImplementation(async () => base({ ...fixture(notice) }))
    const answer = vi.spyOn(api, 'answerFirstDayDefaults').mockImplementation(async () => { notice = undefined; return { settings: structuredClone(DEFAULT_SOLUM_SETTINGS) } })
    render(<App />)
    await screen.findByRole('heading', { name: 'Dashboard', level: 1 })
    const line = await waitFor(() => { const found = document.querySelector<HTMLElement>('.defaults-notice'); expect(found).toBeTruthy(); return found! })
    expect(line.textContent).toContain('Thinking is automatic now.')
    fireEvent.click(within(line).getByRole('button', { name: 'Change it back here' }))
    const dialog = await screen.findByRole('dialog', { name: 'Settings' })
    await waitFor(() => expect(document.activeElement?.id).toBe('settings-models-reasoningEffort'))
    expect(within(dialog).getByRole('tab', { name: /Models/ }).getAttribute('aria-selected')).toBe('true')
    fireEvent.click(within(dialog).getByRole('button', { name: 'Close' }))
    fireEvent.click(within(document.querySelector<HTMLElement>('.defaults-notice')!).getByRole('button', { name: 'Close' }))
    await waitFor(() => expect(answer).toHaveBeenCalledWith({ close: true }))
    await waitFor(() => expect(document.querySelector('.defaults-notice')).toBeNull())
  })
})

describe('the first page of a workspace (#939)', () => {
  it('never draws Home while the settings are on their way, and opens with the Dashboard', async () => {
    let arrive: (value: Bootstrap) => void = () => {}
    vi.spyOn(api, 'bootstrap').mockImplementation(() => new Promise<Bootstrap>((resolve) => { arrive = resolve }))
    const headings: string[] = []
    const observer = new MutationObserver(() => { for (const heading of document.querySelectorAll('h1')) headings.push(heading.textContent ?? '') })
    observer.observe(document.body, { childList: true, subtree: true })
    try {
      render(<App />)
      expect(screen.queryByRole('heading', { name: 'Home', level: 1 })).toBeNull()
      expect(screen.queryByRole('heading', { name: 'Dashboard', level: 1 })).toBeNull()
      expect(screen.getByText('Loading workspace…')).toBeTruthy()
      arrive(base({}))
      await screen.findByRole('heading', { name: 'Dashboard', level: 1 })
      expect(headings).not.toContain('Home')
      expect(headings).toContain('Dashboard')
    } finally { observer.disconnect() }
  })
})
