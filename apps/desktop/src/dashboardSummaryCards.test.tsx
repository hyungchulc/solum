// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  DashboardSummaryCards, type DashboardModelSuggestions, type DashboardSectionUnavailable, type DashboardSummary,
  type DashboardSummaryLoader,
} from './components/DashboardSummaryCards'
import { formatMoment, initializeI18n } from './i18n'

const generatedAt = '2026-12-30T04:00:00.000Z'
const full = (): DashboardSummary => ({
  generatedAt,
  forestProposals: { available: true, pending: 3, approved: 5, rejected: 1, lastDecidedAt: '2026-12-29T10:00:00.000Z', stale: 2 },
  modelSuggestions: {
    available: true, enabled: true, pending: 4, byProvider: { claude: 3, openai: 1 }, requiresConsent: 2, baseline: false,
    checkedAt: '2026-12-30T03:30:00.000Z', mutedProviders: 1,
  },
  connections: {
    available: true, connectedServices: 6, activeGrants: 2,
    google: { available: true, connected: true, readGrantedCount: 8, totalBuiltServices: 10, attentionCount: 1, pickerConfigured: true, pickedCount: 3 },
  },
  cliPermissions: { available: true, manual: 2, auto: 1, bypass: 0, probesCount: 5, lastProbedAt: '2026-12-30T02:15:00.000Z' },
  layouts: {
    available: true,
    sidebar: { usedDefault: false, updatedAt: '2026-12-29T22:00:00.000Z' },
    dashboard: { usedDefault: true, updatedAt: null },
  },
  taskRouting: { available: true, audit: { total: 12, last24h: 3, last7d: 9, lastDecidedAt: '2026-12-30T01:00:00.000Z' } },
  teamRbac: { available: true, teamEnabled: true, hasActivePolicy: true, policyCount: 2, membershipCount: 4 },
})

const sections = ['forestProposals', 'modelSuggestions', 'connections', 'cliPermissions', 'layouts', 'taskRouting', 'teamRbac'] as const

beforeEach(() => {
  localStorage.clear()
  act(() => initializeI18n().setPreference('en'))
})
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals() })

const card = (section: (typeof sections)[number]) => {
  const found = document.querySelector(`article[data-section="${section}"]`)
  if (!found) throw new Error(`no card for ${section}`)
  return found as HTMLElement
}
const rowValue = (section: (typeof sections)[number], label: string) => {
  const row = within(card(section)).getByText(label).closest('div')
  return row?.lastElementChild?.textContent
}
const deferred = <T,>() => {
  let resolve!: (value: T) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej })
  return { promise, resolve, reject }
}
const mount = (loadSummary: DashboardSummaryLoader) => render(<DashboardSummaryCards loadSummary={loadSummary} />)

describe('DashboardSummaryCards', () => {
  it('is a labelled region that shows loading while the first read is in flight, and aborts it on unmount', async () => {
    let signal: AbortSignal | undefined
    const never = new Promise<DashboardSummary>(() => {})
    const view = mount(vi.fn((provided?: AbortSignal) => { signal = provided; return never }))
    const region = screen.getByRole('region', { name: 'Dashboard summary' })
    expect(region.getAttribute('aria-busy')).toBe('true')
    expect(screen.getByRole('heading', { name: 'Dashboard summary' })).toBeTruthy()
    expect((await screen.findByRole('status')).textContent).toBe('Loading…')
    expect((screen.getByRole('button', { name: 'Refresh' }) as HTMLButtonElement).disabled).toBe(true)
    expect(signal).toBeInstanceOf(AbortSignal)
    expect(signal?.aborted).toBe(false)
    view.unmount()
    expect(signal?.aborted).toBe(true)
  })

  it('shows all seven sections when each one is available, with counts, times and the read time only', async () => {
    mount(vi.fn(async () => full()))
    await screen.findByText('Memory Forest proposals')
    const region = screen.getByRole('region', { name: 'Dashboard summary' })
    expect(region.getAttribute('aria-busy')).toBe('false')
    expect(region.querySelectorAll('article')).toHaveLength(7)
    for (const section of sections) expect(card(section).getAttribute('data-available')).toBe('true')
    expect(screen.getByRole('article', { name: 'Memory Forest proposals' })).toBeTruthy()

    expect(rowValue('forestProposals', 'Pending')).toBe('3')
    expect(rowValue('forestProposals', 'Approved')).toBe('5')
    expect(rowValue('forestProposals', 'Rejected')).toBe('1')
    expect(rowValue('forestProposals', 'Changed since proposed')).toBe('2')
    expect(rowValue('forestProposals', 'Last decided')).toBe(formatMoment('en', '2026-12-29T10:00:00.000Z'))

    expect(rowValue('modelSuggestions', 'Waiting')).toBe('4')
    expect(rowValue('modelSuggestions', 'By provider')).toBe('claude 3, openai 1')
    expect(rowValue('modelSuggestions', 'Needs consent')).toBe('2')
    expect(rowValue('modelSuggestions', 'Muted providers')).toBe('1')
    expect(rowValue('modelSuggestions', 'Checked')).toBe(formatMoment('en', '2026-12-30T03:30:00.000Z'))

    expect(rowValue('connections', 'Connected services')).toBe('6')
    expect(rowValue('connections', 'Active grants')).toBe('2')
    expect(rowValue('connections', 'Google account')).toBe('Connected')
    expect(rowValue('connections', 'Google services readable')).toBe('8 / 10')
    expect(rowValue('connections', 'Google needs attention')).toBe('1')
    expect(rowValue('connections', 'Google Drive Picker')).toBe('3 picked')

    expect(rowValue('cliPermissions', 'Manual')).toBe('2')
    expect(rowValue('cliPermissions', 'Auto')).toBe('1')
    expect(rowValue('cliPermissions', 'Bypass')).toBe('0')
    expect(rowValue('cliPermissions', 'Capability probes')).toBe('5')
    expect(rowValue('cliPermissions', 'Last probe')).toBe(formatMoment('en', '2026-12-30T02:15:00.000Z'))

    expect(rowValue('layouts', 'Sidebar layout')).toBe(`Saved · ${formatMoment('en', '2026-12-29T22:00:00.000Z')}`)
    expect(rowValue('layouts', 'Dashboard layout')).toBe('Default')

    expect(rowValue('taskRouting', 'Decisions')).toBe('12')
    expect(rowValue('taskRouting', 'Last 24 hours')).toBe('3')
    expect(rowValue('taskRouting', 'Last 7 days')).toBe('9')
    expect(rowValue('taskRouting', 'Last decided')).toBe(formatMoment('en', '2026-12-30T01:00:00.000Z'))

    expect(rowValue('teamRbac', 'Policy active')).toBe('Yes')
    expect(rowValue('teamRbac', 'Policies')).toBe('2')
    expect(rowValue('teamRbac', 'People with roles')).toBe('4')

    expect(screen.getByText(`As of ${formatMoment('en', generatedAt)}`)).toBeTruthy()
  })

  it('keeps an unavailable section inside its own card and leaks nothing of its failure', async () => {
    const summary = full()
    summary.forestProposals = {
      available: false, error: 'SQLITE_ERROR: no such table forest_secret_table', path: '/Users/hyungchul/secret.db',
      sql: 'SELECT * FROM forest_proposals', token: 'ya29.secret-token',
    } as unknown as DashboardSectionUnavailable
    summary.cliPermissions = { available: false, error: 'secret cli command fingerprint' } as unknown as DashboardSectionUnavailable
    summary.taskRouting = { available: false }
    summary.modelSuggestions = {
      available: true, enabled: false, pending: 0, byProvider: {}, requiresConsent: 0, baseline: true,
      checkedAt: '2026-12-30T03:30:00.000Z', mutedProviders: 0,
    } satisfies DashboardModelSuggestions
    mount(vi.fn(async () => summary))
    await screen.findByText('Memory Forest proposals')

    for (const [section, title] of [['forestProposals', 'Memory Forest proposals'], ['cliPermissions', 'CLI permissions'], ['taskRouting', 'Task routing']] as const) {
      expect(card(section).getAttribute('data-available')).toBe('false')
      expect(card(section).textContent).toBe(`${title}Unavailable`)
      expect(within(card(section)).queryByText(/Pending|Decisions|Manual|probes/i)).toBeNull()
    }
    // The available sections around them still show their own counts.
    for (const section of ['modelSuggestions', 'connections', 'layouts', 'teamRbac'] as const) expect(card(section).getAttribute('data-available')).toBe('true')
    expect(rowValue('connections', 'Connected services')).toBe('6')
    expect(rowValue('layouts', 'Dashboard layout')).toBe('Default')
    expect(rowValue('modelSuggestions', 'Waiting')).toBe('0')
    expect(within(card('modelSuggestions')).getByText('Off in Settings')).toBeTruthy()
    expect(within(card('modelSuggestions')).getByText('First check — the models already here were recorded.')).toBeTruthy()
    expect(within(card('modelSuggestions')).queryByText('By provider')).toBeNull()

    const text = document.body.textContent ?? ''
    for (const secret of ['SQLITE_ERROR', 'forest_secret_table', '/Users/hyungchul', 'SELECT', 'ya29.secret-token', 'secret cli command']) {
      expect(text).not.toContain(secret)
    }
  })

  it('keeps the connections counts when only the Google part is unavailable', async () => {
    const summary = full()
    summary.connections = { available: true, connectedServices: 5, activeGrants: 1, google: { available: false } }
    mount(vi.fn(async () => summary))
    await screen.findByText('Connections')
    expect(card('connections').getAttribute('data-available')).toBe('true')
    expect(rowValue('connections', 'Connected services')).toBe('5')
    expect(rowValue('connections', 'Active grants')).toBe('1')
    expect(rowValue('connections', 'Google account')).toBe('Unavailable')
    expect(within(card('connections')).queryByText('Google services readable')).toBeNull()
  })

  it('shows a personal workspace without team policies, and safe zeros for a malformed section', async () => {
    const summary = full()
    summary.teamRbac = { available: true, teamEnabled: false, hasActivePolicy: false, policyCount: 0, membershipCount: 0 }
    summary.layouts = { available: true } as unknown as DashboardSummary['layouts']
    summary.taskRouting = { available: true } as unknown as DashboardSummary['taskRouting']
    mount(vi.fn(async () => summary))
    await screen.findByText('Team access')
    expect(within(card('teamRbac')).getByText('Personal workspace — no team policies.')).toBeTruthy()
    expect(within(card('teamRbac')).queryByText('Policy active')).toBeNull()
    expect(rowValue('layouts', 'Sidebar layout')).toBe('Default')
    expect(rowValue('layouts', 'Dashboard layout')).toBe('Default')
    expect(rowValue('taskRouting', 'Decisions')).toBe('0')
    expect(rowValue('taskRouting', 'Last decided')).toBe('Never')
  })

  it('shows a generic failure — never the error text — when the load rejects, and retries on Try again', async () => {
    const loader = vi.fn((_signal?: AbortSignal): Promise<DashboardSummary> => Promise.resolve(full()))
    loader.mockRejectedValueOnce(new Error('SQLITE_CORRUPT: /Users/hyungchul/private/db.sqlite token=ya29.secret'))
    mount(loader)
    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toContain('The dashboard summary could not be loaded.')
    const text = document.body.textContent ?? ''
    for (const secret of ['SQLITE_CORRUPT', '/Users/hyungchul', 'db.sqlite', 'ya29.secret']) expect(text).not.toContain(secret)
    expect(screen.queryByText('Memory Forest proposals')).toBeNull()
    expect((screen.getByRole('button', { name: 'Refresh' }) as HTMLButtonElement).disabled).toBe(false)

    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    await screen.findByText('Memory Forest proposals')
    expect(loader).toHaveBeenCalledTimes(2)
    expect(screen.queryByRole('alert')).toBeNull()
    expect(rowValue('forestProposals', 'Pending')).toBe('3')
  })

  it('refreshes on demand, disables the button while busy, and keeps the last summary when a refresh fails', async () => {
    const second = deferred<DashboardSummary>()
    const fourth = full()
    fourth.forestProposals = { available: true, pending: 1, approved: 5, rejected: 1 }
    const loader = vi.fn((_signal?: AbortSignal): Promise<DashboardSummary> => Promise.resolve(full()))
    loader.mockResolvedValueOnce(full()).mockReturnValueOnce(second.promise)
      .mockRejectedValueOnce(new Error('ECONNRESET secret_token_value')).mockResolvedValueOnce(fourth)
    mount(loader)
    await screen.findByText('Memory Forest proposals')
    expect(rowValue('forestProposals', 'Pending')).toBe('3')

    const refresh = screen.getByRole('button', { name: 'Refresh' }) as HTMLButtonElement
    fireEvent.click(refresh)
    expect(refresh.disabled).toBe(true)
    expect(screen.getByRole('region', { name: 'Dashboard summary' }).getAttribute('aria-busy')).toBe('true')
    await waitFor(() => expect(loader).toHaveBeenCalledTimes(2))
    expect(loader.mock.calls[1]?.[0]).toBeInstanceOf(AbortSignal)
    expect(loader.mock.calls[1]?.[0]?.aborted).toBe(false)

    const updated = full()
    updated.forestProposals = { available: true, pending: 9, approved: 5, rejected: 1 }
    await act(async () => { second.resolve(updated) })
    await waitFor(() => expect(rowValue('forestProposals', 'Pending')).toBe('9'))
    expect(within(card('forestProposals')).queryByText('Changed since proposed')).toBeNull()
    expect(refresh.disabled).toBe(false)
    expect(screen.getByRole('region', { name: 'Dashboard summary' }).getAttribute('aria-busy')).toBe('false')

    fireEvent.click(refresh)
    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toContain('The dashboard summary could not be refreshed.')
    expect(document.body.textContent).not.toContain('ECONNRESET')
    expect(document.body.textContent).not.toContain('secret_token_value')
    // The last loaded summary stays on screen while the refresh failure is reported.
    expect(rowValue('forestProposals', 'Pending')).toBe('9')
    expect(within(alert).getByRole('button', { name: 'Try again' })).toBeTruthy()

    fireEvent.click(within(alert).getByRole('button', { name: 'Try again' }))
    await waitFor(() => expect(rowValue('forestProposals', 'Pending')).toBe('1'))
    expect(loader).toHaveBeenCalledTimes(4)
    expect(screen.queryByRole('alert')).toBeNull()
  })
})
