// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  LAYOUT_EXPORT_FORMAT, LAYOUT_EXPORT_VERSION, LAYOUT_IMPORT_MAX_BYTES, layoutPresetCatalog, type LayoutExportDocument,
  type LayoutKind, type LayoutPresetId,
} from '../../../packages/core/src/settings/layoutPresets'
import {
  LayoutPresetsCard, exportTextOf, layoutEntryOf, presetCatalogOf, type LayoutEntryView, type LayoutImportAnswer,
  type LayoutPresetsClient, type LayoutPresetsCardProps, type LayoutResetAnswer,
} from './components/LayoutPresetsCard'
import { formatMoment, initializeI18n } from './i18n'

/** The daemon's catalog (`GET /api/layouts/presets`) as core builds it: default, minimal and focus for both kinds. */
const catalog = () => layoutPresetCatalog()

const sidebarEntry = (over: Partial<LayoutEntryView> = {}) => ({
  layout: { version: 1 }, usedDefault: false, repaired: false, ignored: 0, updatedAt: '2026-12-29T22:00:00.000Z', ...over,
})
const dashboardEntry = (over: Partial<LayoutEntryView> = {}) => ({
  layout: { version: 1 }, usedDefault: true, repaired: false, ignored: 0, updatedAt: null, ...over,
})

function clientOf(overrides: Partial<LayoutPresetsClient> = {}): LayoutPresetsClient {
  return {
    listPresets: vi.fn(async () => catalog()),
    getLayout: vi.fn(async (kind: LayoutKind) => (kind === 'sidebar' ? sidebarEntry() : dashboardEntry())),
    resetLayout: vi.fn(async (kind: LayoutKind, presetId: LayoutPresetId): Promise<LayoutResetAnswer> => ({
      kind, presetId, layout: { version: 1 }, usedDefault: presetId === 'default', repaired: false, ignored: 0,
      updatedAt: presetId === 'default' ? null : '2026-12-30T05:00:00.000Z',
    })),
    exportLayout: vi.fn(async (kind: LayoutKind): Promise<LayoutExportDocument<unknown>> => ({
      format: LAYOUT_EXPORT_FORMAT, formatVersion: LAYOUT_EXPORT_VERSION, kind, layout: { version: 1 },
    })),
    importLayout: vi.fn(async (kind: LayoutKind): Promise<LayoutImportAnswer> => ({
      kind, layout: { version: 1 }, usedDefault: false, repaired: false, ignored: 0, updatedAt: '2026-12-30T05:30:00.000Z',
    })),
    ...overrides,
  }
}

const deferred = <T,>() => {
  let resolve!: (value: T) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej })
  return { promise, resolve, reject }
}
const never = () => new Promise<never>(() => {})
const mount = (client: LayoutPresetsClient, workspaceKey = 'ws-a', extra: Partial<LayoutPresetsCardProps> = {}) =>
  render(<LayoutPresetsCard client={client} workspaceKey={workspaceKey} {...extra} />)
const panelOf = (name: string) => screen.getByRole('tabpanel', { name })
const pillText = (name: string) => panelOf(name).querySelector('.status-pill')?.textContent
const fileOf = (text: string, name = 'layout.json') => new File([text], name, { type: 'application/json' })
const exportDoc = (kind: LayoutKind) => ({ format: LAYOUT_EXPORT_FORMAT, formatVersion: LAYOUT_EXPORT_VERSION, kind, layout: { version: 1 } })

beforeEach(() => {
  localStorage.clear()
  act(() => initializeI18n().setPreference('en'))
})
afterEach(() => { cleanup(); vi.restoreAllMocks() })

describe('LayoutPresetsCard', () => {
  it('is a labelled busy region while the presets and both layouts are read, and aborts the reads on unmount', async () => {
    const signals: AbortSignal[] = []
    const client = clientOf({
      listPresets: vi.fn((signal?: AbortSignal) => { signals.push(signal!); return never() }),
      getLayout: vi.fn((_kind: LayoutKind, signal?: AbortSignal) => { signals.push(signal!); return never() }),
    })
    const view = mount(client)
    const region = screen.getByRole('region', { name: 'Layout presets' })
    expect(region.getAttribute('aria-busy')).toBe('true')
    expect(screen.getByRole('heading', { name: 'Layout presets' })).toBeTruthy()
    expect((await screen.findByRole('status')).textContent).toBe('Loading…')
    expect((screen.getByRole('button', { name: 'Refresh' }) as HTMLButtonElement).disabled).toBe(true)
    expect(client.listPresets).toHaveBeenCalledTimes(1)
    expect(client.getLayout).toHaveBeenCalledWith('sidebar', expect.any(AbortSignal))
    expect(client.getLayout).toHaveBeenCalledWith('dashboard', expect.any(AbortSignal))
    expect(signals).toHaveLength(3)
    expect(signals.every(signal => signal instanceof AbortSignal && !signal.aborted)).toBe(true)
    view.unmount()
    expect(signals.every(signal => signal.aborted)).toBe(true)
  })

  it('lists the three built-in presets in catalog order and the current state of the selected kind', async () => {
    mount(clientOf())
    await screen.findByRole('tab', { name: 'Sidebar' })
    expect(screen.getByRole('tab', { name: 'Sidebar' }).getAttribute('aria-selected')).toBe('true')
    expect(screen.getByRole('tab', { name: 'Sidebar' }).tabIndex).toBe(0)
    expect(screen.getByRole('tab', { name: 'Dashboard' }).getAttribute('aria-selected')).toBe('false')
    expect(screen.getByRole('tab', { name: 'Dashboard' }).tabIndex).toBe(-1)
    expect(screen.getByRole('tablist', { name: 'Layout kind' })).toBeTruthy()

    const sidebar = panelOf('Sidebar')
    expect(within(sidebar).getAllByRole('listitem').map(item => item.getAttribute('data-preset'))).toEqual(['default', 'minimal', 'focus'])
    expect(within(sidebar).getByText('All built-in pages in their usual sections.')).toBeTruthy()
    expect(within(sidebar).getByText('Only Home, Connections and Security.')).toBeTruthy()
    expect(within(sidebar).getByText('The everyday pages; Rules and Usage are hidden.')).toBeTruthy()
    expect(within(sidebar).getByRole('button', { name: 'Reset the Sidebar layout to the default' }).textContent).toBe('Reset')
    expect(within(sidebar).getByRole('button', { name: 'Apply the Minimal preset to the Sidebar layout' }).textContent).toBe('Apply')
    expect(within(sidebar).getByRole('button', { name: 'Apply the Focus preset to the Sidebar layout' })).toBeTruthy()
    // One action button per preset row: default is applied through the two-step Reset, never one-click Apply.
    expect(within(sidebar).getAllByRole('listitem')).toHaveLength(3)
    expect(within(sidebar).getAllByRole('button', { name: /^Apply the/ })).toHaveLength(2)
    expect(pillText('Sidebar')).toBe(`Saved · ${formatMoment('en', '2026-12-29T22:00:00.000Z')}`)

    fireEvent.click(screen.getByRole('tab', { name: 'Dashboard' }))
    expect(screen.getByRole('tab', { name: 'Dashboard' }).getAttribute('aria-selected')).toBe('true')
    const dashboard = panelOf('Dashboard')
    expect(within(dashboard).getAllByRole('listitem').map(item => item.getAttribute('data-preset'))).toEqual(['default', 'minimal', 'focus'])
    expect(within(dashboard).getByText('Only the live activity card, full width.')).toBeTruthy()
    expect(within(dashboard).getByRole('button', { name: 'Reset the Dashboard layout to the default' })).toBeTruthy()
    expect(within(dashboard).getByRole('button', { name: 'Apply the Focus preset to the Dashboard layout' })).toBeTruthy()
    expect(pillText('Dashboard')).toBe('Default')
    expect(screen.queryByRole('tabpanel', { name: 'Sidebar' })).toBeNull()
  })

  it('moves between the Sidebar and Dashboard tabs with the arrow, Home and End keys, keeping focus on the tab', async () => {
    mount(clientOf())
    const sidebarTab = await screen.findByRole('tab', { name: 'Sidebar' })
    sidebarTab.focus()
    fireEvent.keyDown(sidebarTab, { key: 'ArrowRight' })
    const dashboardTab = screen.getByRole('tab', { name: 'Dashboard' })
    expect(dashboardTab.getAttribute('aria-selected')).toBe('true')
    expect(document.activeElement).toBe(dashboardTab)
    fireEvent.keyDown(dashboardTab, { key: 'ArrowRight' })
    expect(screen.getByRole('tab', { name: 'Sidebar' }).getAttribute('aria-selected')).toBe('true')
    fireEvent.keyDown(screen.getByRole('tab', { name: 'Sidebar' }), { key: 'End' })
    expect(screen.getByRole('tab', { name: 'Dashboard' }).getAttribute('aria-selected')).toBe('true')
    fireEvent.keyDown(screen.getByRole('tab', { name: 'Dashboard' }), { key: 'Home' })
    expect(screen.getByRole('tab', { name: 'Sidebar' }).getAttribute('aria-selected')).toBe('true')
  })

  it('applies a non-default preset in one step, disables actions while it is in flight, and shows the new state', async () => {
    const answer = deferred<LayoutResetAnswer>()
    const client = clientOf({ resetLayout: vi.fn(() => answer.promise) })
    mount(client)
    const apply = await screen.findByRole('button', { name: 'Apply the Minimal preset to the Sidebar layout' })
    fireEvent.click(apply)
    expect(client.resetLayout).toHaveBeenCalledTimes(1)
    expect(client.resetLayout).toHaveBeenCalledWith('sidebar', 'minimal', expect.any(AbortSignal))
    expect(client.resetLayout).toHaveBeenCalledTimes(1)
    expect(screen.getByRole('region', { name: 'Layout presets' }).getAttribute('aria-busy')).toBe('true')
    expect((apply as HTMLButtonElement).disabled).toBe(true)
    expect((screen.getByRole('button', { name: 'Reset the Sidebar layout to the default' }) as HTMLButtonElement).disabled).toBe(true)
    expect((screen.getByRole('button', { name: 'Export the Sidebar layout' }) as HTMLButtonElement).disabled).toBe(true)
    expect((screen.getByLabelText('Import a Sidebar layout file') as HTMLInputElement).disabled).toBe(true)
    expect((screen.getByRole('button', { name: 'Refresh' }) as HTMLButtonElement).disabled).toBe(true)

    await act(async () => {
      answer.resolve({ kind: 'sidebar', presetId: 'minimal', layout: { version: 1 }, usedDefault: false, repaired: false, ignored: 0, updatedAt: '2026-12-30T05:00:00.000Z' })
    })
    const status = await screen.findByRole('status')
    expect(status.textContent).toBe('The Sidebar layout was set to the Minimal preset.')
    expect(pillText('Sidebar')).toBe(`Saved · ${formatMoment('en', '2026-12-30T05:00:00.000Z')}`)
    expect(screen.getByRole('region', { name: 'Layout presets' }).getAttribute('aria-busy')).toBe('false')
    expect((apply as HTMLButtonElement).disabled).toBe(false)
  })

  it('applies the preset to the kind of the selected tab', async () => {
    const client = clientOf()
    mount(client)
    fireEvent.click(await screen.findByRole('tab', { name: 'Dashboard' }))
    fireEvent.click(screen.getByRole('button', { name: 'Apply the Focus preset to the Dashboard layout' }))
    expect(client.resetLayout).toHaveBeenCalledWith('dashboard', 'focus', expect.any(AbortSignal))
    expect((await screen.findByRole('status')).textContent).toBe('The Dashboard layout was set to the Focus preset.')
    expect(pillText('Dashboard')).toBe(`Saved · ${formatMoment('en', '2026-12-30T05:00:00.000Z')}`)
  })

  it('resets to the default only after an explicit second confirmation, with Cancel and Escape backing out', async () => {
    const client = clientOf()
    mount(client)
    const reset = await screen.findByRole('button', { name: 'Reset the Sidebar layout to the default' })
    expect(client.resetLayout).not.toHaveBeenCalled()

    fireEvent.click(reset)
    expect(client.resetLayout).not.toHaveBeenCalled()
    let group = screen.getByRole('group', { name: 'Confirm reset of the Sidebar layout' })
    expect(within(group).getByText('Reset the Sidebar layout to the default? Your current layout will be replaced.')).toBeTruthy()
    expect(document.activeElement).toBe(within(group).getByRole('button', { name: 'Confirm reset' }))
    expect(pillText('Sidebar')).toBe(`Saved · ${formatMoment('en', '2026-12-29T22:00:00.000Z')}`)

    // Cancel: nothing is called, the confirmation closes and focus goes back to Reset.
    fireEvent.click(within(group).getByRole('button', { name: 'Cancel' }))
    expect(screen.queryByRole('group', { name: 'Confirm reset of the Sidebar layout' })).toBeNull()
    expect(document.activeElement).toBe(reset)
    expect(client.resetLayout).not.toHaveBeenCalled()

    // Escape: the same, from the confirm button.
    fireEvent.click(reset)
    fireEvent.keyDown(screen.getByRole('button', { name: 'Confirm reset' }), { key: 'Escape' })
    expect(screen.queryByRole('group')).toBeNull()
    expect(document.activeElement).toBe(reset)
    expect(client.resetLayout).not.toHaveBeenCalled()

    // Switching tabs closes an open confirmation.
    fireEvent.click(reset)
    expect(screen.getByRole('group', { name: 'Confirm reset of the Sidebar layout' })).toBeTruthy()
    fireEvent.click(screen.getByRole('tab', { name: 'Dashboard' }))
    expect(screen.queryByRole('group')).toBeNull()
    fireEvent.click(screen.getByRole('tab', { name: 'Sidebar' }))

    // Confirm: resets this kind to the default.
    fireEvent.click(screen.getByRole('button', { name: 'Reset the Sidebar layout to the default' }))
    group = screen.getByRole('group', { name: 'Confirm reset of the Sidebar layout' })
    fireEvent.click(within(group).getByRole('button', { name: 'Confirm reset' }))
    expect(client.resetLayout).toHaveBeenCalledTimes(1)
    expect(client.resetLayout).toHaveBeenCalledWith('sidebar', 'default', expect.any(AbortSignal))
    expect((await screen.findByRole('status')).textContent).toBe('The Sidebar layout was reset to the default.')
    expect(pillText('Sidebar')).toBe('Default')
    expect(screen.queryByRole('group')).toBeNull()
  })

  it('shows a generic failure and no state change when a change is rejected, and refuses an answer of another kind or preset', async () => {
    const resetLayout = vi.fn<(kind: LayoutKind, presetId: LayoutPresetId, signal?: AbortSignal) => Promise<LayoutResetAnswer>>()
    resetLayout.mockRejectedValueOnce(new Error('SQLITE_BUSY: /Users/hyungchul/secret.db token=ya29.secret'))
    resetLayout.mockResolvedValueOnce({ kind: 'dashboard', presetId: 'minimal', layout: { version: 1 }, usedDefault: false, repaired: false, ignored: 0, updatedAt: '2026-12-30T05:00:00.000Z' })
    resetLayout.mockResolvedValueOnce({ kind: 'sidebar', presetId: 'focus', layout: { version: 1 }, usedDefault: false, repaired: false, ignored: 0, updatedAt: '2026-12-30T05:00:00.000Z' })
    const client = clientOf({ resetLayout })
    mount(client)
    const apply = await screen.findByRole('button', { name: 'Apply the Minimal preset to the Sidebar layout' })
    const failedState = `Saved · ${formatMoment('en', '2026-12-29T22:00:00.000Z')}`

    fireEvent.click(apply)
    let alert = await screen.findByRole('alert')
    expect(alert.textContent).toBe('The Sidebar layout could not be changed.')
    for (const secret of ['SQLITE_BUSY', '/Users/hyungchul', 'ya29.secret']) expect(document.body.textContent).not.toContain(secret)
    expect(pillText('Sidebar')).toBe(failedState)

    // The answer names another kind: not accepted for this sidebar change.
    fireEvent.click(apply)
    alert = await screen.findByRole('alert')
    expect(alert.textContent).toBe('The Sidebar layout could not be changed.')
    expect(pillText('Sidebar')).toBe(failedState)

    // The answer names another preset than the one asked for.
    fireEvent.click(apply)
    alert = await screen.findByRole('alert')
    expect(alert.textContent).toBe('The Sidebar layout could not be changed.')
    expect(pillText('Sidebar')).toBe(failedState)
    expect(resetLayout).toHaveBeenCalledTimes(3)
  })

  it('shows a generic load failure without the error text, and Try again reads the source again', async () => {
    const listPresets = vi.fn<() => Promise<ReturnType<typeof catalog>>>()
    listPresets.mockRejectedValueOnce(new Error('SQLITE_CORRUPT: /Users/hyungchul/private/db.sqlite token=ya29.secret'))
    listPresets.mockResolvedValueOnce(catalog())
    const client = clientOf({ listPresets })
    mount(client)
    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toContain('The layout presets could not be loaded.')
    expect(screen.queryByRole('tab')).toBeNull()
    const text = document.body.textContent ?? ''
    for (const secret of ['SQLITE_CORRUPT', '/Users/hyungchul', 'db.sqlite', 'ya29.secret']) expect(text).not.toContain(secret)
    expect((screen.getByRole('button', { name: 'Refresh' }) as HTMLButtonElement).disabled).toBe(false)

    fireEvent.click(within(alert).getByRole('button', { name: 'Try again' }))
    await screen.findByRole('tab', { name: 'Sidebar' })
    expect(screen.queryByRole('alert')).toBeNull()
    expect(listPresets).toHaveBeenCalledTimes(2)
    expect(pillText('Sidebar')).toBe(`Saved · ${formatMoment('en', '2026-12-29T22:00:00.000Z')}`)
  })

  it('keeps the last loaded presets when a refresh fails, marks an unreadable layout state Unavailable, and retries', async () => {
    const listPresets = vi.fn<() => Promise<ReturnType<typeof catalog>>>()
    const getLayout = vi.fn<(kind: LayoutKind, signal?: AbortSignal) => Promise<ReturnType<typeof sidebarEntry>>>()
    getLayout.mockImplementation(async (kind: LayoutKind) => (kind === 'sidebar' ? sidebarEntry() : dashboardEntry()))
    listPresets.mockResolvedValueOnce(catalog()).mockRejectedValueOnce(new Error('ECONNRESET secret_token_value'))
    const client = clientOf({ listPresets, getLayout })
    mount(client)
    await screen.findByRole('tab', { name: 'Sidebar' })

    // A refresh that fails: presets stay, the alert says so, and nothing of the error text is shown.
    getLayout.mockRejectedValue(new Error('SQLITE_BUSY /Users/hyungchul/other.db'))
    fireEvent.click(screen.getByRole('button', { name: 'Refresh' }))
    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toContain('The layout presets could not be refreshed. The last loaded presets are shown.')
    expect(screen.getByRole('tab', { name: 'Sidebar' })).toBeTruthy()
    expect(within(panelOf('Sidebar')).getByRole('button', { name: 'Apply the Minimal preset to the Sidebar layout' })).toBeTruthy()
    expect(pillText('Sidebar')).toBe('Unavailable')
    fireEvent.click(screen.getByRole('tab', { name: 'Dashboard' }))
    expect(pillText('Dashboard')).toBe('Unavailable')
    for (const secret of ['ECONNRESET', 'secret_token_value', 'SQLITE_BUSY', '/Users/hyungchul']) expect(document.body.textContent).not.toContain(secret)

    // Try again reads again; both kinds recover.
    listPresets.mockResolvedValueOnce(catalog())
    getLayout.mockImplementation(async (kind: LayoutKind) => (kind === 'sidebar' ? sidebarEntry() : dashboardEntry()))
    fireEvent.click(within(alert).getByRole('button', { name: 'Try again' }))
    await waitFor(() => expect(pillText('Dashboard')).toBe('Default'))
    expect(screen.queryByRole('alert')).toBeNull()
    fireEvent.click(screen.getByRole('tab', { name: 'Sidebar' }))
    expect(pillText('Sidebar')).toBe(`Saved · ${formatMoment('en', '2026-12-29T22:00:00.000Z')}`)
  })

  it('validates every answer: unknown preset ids, wrong kinds and malformed entries are never shown, and layout text stays off the card', async () => {
    const listPresets = vi.fn(async () => ({
      schema: {},
      presets: {
        sidebar: [
          { id: 'sidebar', kind: 'sidebar' },
          { id: 'focus', kind: 'sidebar' },
          { id: 'minimal', kind: 'dashboard' },
          { id: 'minimal', kind: 'sidebar', label: 'TOP_SECRET_PRESET_LABEL' },
          { id: 'focus', kind: 'sidebar' },
          null,
        ],
        dashboard: [{ id: 'default', kind: 'dashboard' }, { id: 'gigantic', kind: 'dashboard' }],
      },
    })) as unknown as LayoutPresetsClient['listPresets']
    const getLayout = vi.fn(async (kind: LayoutKind) => (kind === 'sidebar'
      ? { layout: { version: 1, secret: 'TOP_SECRET_LAYOUT_TEXT' }, usedDefault: false, repaired: true, ignored: 3, updatedAt: '2026-12-29T22:00:00.000Z', extra: 'TOP_SECRET_EXTRA' }
      : { layout: { version: 1 }, usedDefault: 'yes', repaired: false, ignored: 0, updatedAt: null })) as unknown as LayoutPresetsClient['getLayout']
    mount(clientOf({ listPresets, getLayout }))
    await screen.findByRole('tab', { name: 'Sidebar' })

    // Only known preset ids of the matching kind, in the order given, once each.
    const sidebar = panelOf('Sidebar')
    expect(within(sidebar).getAllByRole('listitem').map(item => item.getAttribute('data-preset'))).toEqual(['focus', 'minimal'])
    expect(within(sidebar).getByRole('button', { name: 'Apply the Focus preset to the Sidebar layout' })).toBeTruthy()
    expect(within(sidebar).getByRole('button', { name: 'Apply the Minimal preset to the Sidebar layout' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Reset the Sidebar layout to the default' })).toBeNull()
    expect(within(sidebar).getByText('The stored layout was repaired when it was read (3 ignored).')).toBeTruthy()
    expect(pillText('Sidebar')).toBe(`Saved · ${formatMoment('en', '2026-12-29T22:00:00.000Z')}`)

    // A dashboard layout answer with a non-boolean usedDefault is Unavailable, not Default; its presets still show.
    fireEvent.click(screen.getByRole('tab', { name: 'Dashboard' }))
    const dashboard = panelOf('Dashboard')
    expect(within(dashboard).getAllByRole('listitem').map(item => item.getAttribute('data-preset'))).toEqual(['default'])
    expect(pillText('Dashboard')).toBe('Unavailable')

    const text = document.body.textContent ?? ''
    for (const secret of ['TOP_SECRET_PRESET_LABEL', 'TOP_SECRET_LAYOUT_TEXT', 'TOP_SECRET_EXTRA', 'gigantic']) expect(text).not.toContain(secret)
  })

  it('aborts reads in flight, clears what it showed and reads the new source when the client or workspace key changes, ignoring late answers', async () => {
    const presets = deferred<ReturnType<typeof catalog>>()
    const oldSignals: AbortSignal[] = []
    const oldClient = clientOf({
      listPresets: vi.fn((signal?: AbortSignal) => { oldSignals.push(signal!); return presets.promise }),
      getLayout: vi.fn((_kind: LayoutKind, signal?: AbortSignal) => { oldSignals.push(signal!); return never() }),
    })
    const view = mount(oldClient, 'ws-a')
    await screen.findByRole('status')
    expect(oldSignals).toHaveLength(3)

    const fresh = clientOf()
    view.rerender(<LayoutPresetsCard client={fresh} workspaceKey="ws-b" />)
    expect(oldSignals.every(signal => signal.aborted)).toBe(true)
    await screen.findByRole('tab', { name: 'Sidebar' })
    expect(fresh.listPresets).toHaveBeenCalledTimes(1)
    expect(fresh.getLayout).toHaveBeenCalledWith('sidebar', expect.any(AbortSignal))
    expect(fresh.getLayout).toHaveBeenCalledWith('dashboard', expect.any(AbortSignal))
    expect(pillText('Sidebar')).toBe(`Saved · ${formatMoment('en', '2026-12-29T22:00:00.000Z')}`)

    // The old source answers late: nothing of it is shown and it changes nothing.
    await act(async () => { presets.resolve(catalog()) })
    expect(pillText('Sidebar')).toBe(`Saved · ${formatMoment('en', '2026-12-29T22:00:00.000Z')}`)
    expect(oldClient.listPresets).toHaveBeenCalledTimes(1)
  })

  it('leaves nothing of the previous workspace when the new source fails — presets, states, confirmation and notice all clear', async () => {
    const oldClient = clientOf()
    const view = mount(oldClient, 'ws-a')
    const reset = await screen.findByRole('button', { name: 'Reset the Sidebar layout to the default' })
    fireEvent.click(reset)
    expect(screen.getByRole('group', { name: 'Confirm reset of the Sidebar layout' })).toBeTruthy()
    expect(within(panelOf('Sidebar')).getByText('All built-in pages in their usual sections.')).toBeTruthy()

    const listPresets = vi.fn<LayoutPresetsClient['listPresets']>()
      .mockRejectedValueOnce(new Error('SQLITE_BUSY /Users/hyungchul/other.db secret'))
      .mockResolvedValue(catalog())
    const getLayout = vi.fn<LayoutPresetsClient['getLayout']>()
      .mockRejectedValueOnce(new Error('SQLITE_BUSY /Users/hyungchul/other.db secret'))
      .mockResolvedValue(sidebarEntry())
    const newClient = clientOf({ listPresets, getLayout })
    view.rerender(<LayoutPresetsCard client={newClient} workspaceKey="ws-b" />)
    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toContain('The layout presets could not be loaded.')
    expect(screen.queryByRole('tab')).toBeNull()
    expect(screen.queryByRole('group')).toBeNull()
    expect(document.body.textContent).not.toContain('All built-in pages')
    expect(document.body.textContent).not.toContain('SQLITE_BUSY')
    expect(oldClient.listPresets).toHaveBeenCalledTimes(1)
    expect(newClient.listPresets).toHaveBeenCalledTimes(1)

    // Try again reads only the new source, and it recovers.
    fireEvent.click(within(alert).getByRole('button', { name: 'Try again' }))
    await screen.findByRole('tab', { name: 'Sidebar' })
    expect(oldClient.listPresets).toHaveBeenCalledTimes(1)
    expect(newClient.listPresets).toHaveBeenCalledTimes(2)
    expect(pillText('Sidebar')).toBe(`Saved · ${formatMoment('en', '2026-12-29T22:00:00.000Z')}`)
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('drops the answer of a change that was in flight when the workspace changed', async () => {
    const answer = deferred<LayoutResetAnswer>()
    const oldClient = clientOf({ resetLayout: vi.fn(() => answer.promise) })
    const view = mount(oldClient, 'ws-a')
    fireEvent.click(await screen.findByRole('button', { name: 'Apply the Minimal preset to the Sidebar layout' }))
    expect(oldClient.resetLayout).toHaveBeenCalledTimes(1)

    const fresh = clientOf()
    view.rerender(<LayoutPresetsCard client={fresh} workspaceKey="ws-b" />)
    await screen.findByRole('tab', { name: 'Sidebar' })
    // The old change answers late with a success notice: it belongs to the old source and is ignored.
    await act(async () => {
      answer.resolve({ kind: 'sidebar', presetId: 'minimal', layout: { version: 1 }, usedDefault: false, repaired: false, ignored: 0, updatedAt: '2026-12-30T05:00:00.000Z' })
    })
    expect(screen.queryByRole('status')).toBeNull()
    expect(pillText('Sidebar')).toBe(`Saved · ${formatMoment('en', '2026-12-29T22:00:00.000Z')}`)
    expect(screen.getByRole('region', { name: 'Layout presets' }).getAttribute('aria-busy')).toBe('false')
  })

  it('serializes refresh and writes: while a refresh is in flight every action is disabled and ignored, and its snapshot cannot overwrite a later change', async () => {
    let reads = 0
    const refreshSidebar = deferred<ReturnType<typeof sidebarEntry>>()
    const refreshDashboard = deferred<ReturnType<typeof dashboardEntry>>()
    const getLayout = vi.fn((kind: LayoutKind) => {
      reads += 1
      if (reads <= 2) return Promise.resolve(kind === 'sidebar' ? sidebarEntry() : dashboardEntry())
      return kind === 'sidebar' ? refreshSidebar.promise : refreshDashboard.promise
    })
    const client = clientOf({ getLayout })
    mount(client)
    const apply = (await screen.findByRole('button', { name: 'Apply the Minimal preset to the Sidebar layout' })) as HTMLButtonElement
    const oldState = `Saved · ${formatMoment('en', '2026-12-29T22:00:00.000Z')}`
    expect(pillText('Sidebar')).toBe(oldState)

    // A refresh starts: its layout reads are deferred, the previous catalog stays, and the card is busy.
    fireEvent.click(screen.getByRole('button', { name: 'Refresh' }))
    expect(screen.getByRole('region', { name: 'Layout presets' }).getAttribute('aria-busy')).toBe('true')
    for (const name of ['Apply the Minimal preset to the Sidebar layout', 'Reset the Sidebar layout to the default', 'Export the Sidebar layout']) {
      expect((screen.getByRole('button', { name }) as HTMLButtonElement).disabled).toBe(true)
    }
    expect((screen.getByLabelText('Import a Sidebar layout file') as HTMLInputElement).disabled).toBe(true)
    expect((screen.getByRole('button', { name: 'Refresh' }) as HTMLButtonElement).disabled).toBe(true)
    // A click that lands while the refresh is in flight does nothing: no write, no confirmation.
    fireEvent.click(apply)
    fireEvent.click(screen.getByRole('button', { name: 'Reset the Sidebar layout to the default' }))
    expect(client.resetLayout).not.toHaveBeenCalled()
    expect(screen.queryByRole('group')).toBeNull()
    expect(reads).toBe(4)

    // The refresh answers with the snapshot it read before any change; the card settles on it.
    await act(async () => {
      refreshSidebar.resolve(sidebarEntry())
      refreshDashboard.resolve(dashboardEntry())
    })
    await waitFor(() => expect(screen.getByRole('region', { name: 'Layout presets' }).getAttribute('aria-busy')).toBe('false'))
    expect(pillText('Sidebar')).toBe(oldState)
    expect(client.resetLayout).not.toHaveBeenCalled()

    // The change now lands after the refresh, and no read is left in flight to replace it.
    fireEvent.click(apply)
    expect((await screen.findByRole('status')).textContent).toBe('The Sidebar layout was set to the Minimal preset.')
    expect(pillText('Sidebar')).toBe(`Saved · ${formatMoment('en', '2026-12-30T05:00:00.000Z')}`)
    expect(reads).toBe(4)
  })

  it('keeps the refresh-failed retry disabled while a change is in flight, and the retry reads again', async () => {
    const answer = deferred<LayoutResetAnswer>()
    const listPresets = vi.fn<LayoutPresetsClient['listPresets']>()
      .mockResolvedValueOnce(catalog())
      .mockRejectedValueOnce(new Error('ECONNRESET secret_token_value'))
      .mockResolvedValueOnce(catalog())
    const client = clientOf({ listPresets, resetLayout: vi.fn(() => answer.promise) })
    mount(client)
    const apply = await screen.findByRole('button', { name: 'Apply the Minimal preset to the Sidebar layout' })

    fireEvent.click(screen.getByRole('button', { name: 'Refresh' }))
    const alert = await screen.findByRole('alert')
    const retry = within(alert).getByRole('button', { name: 'Try again' }) as HTMLButtonElement
    expect(retry.disabled).toBe(false)

    // A write starts: the retry is disabled, and a click on it reads nothing until the write finishes.
    fireEvent.click(apply)
    expect(screen.getByRole('region', { name: 'Layout presets' }).getAttribute('aria-busy')).toBe('true')
    expect(retry.disabled).toBe(true)
    fireEvent.click(retry)
    expect(listPresets).toHaveBeenCalledTimes(2)

    await act(async () => {
      answer.resolve({ kind: 'sidebar', presetId: 'minimal', layout: { version: 1 }, usedDefault: false, repaired: false, ignored: 0, updatedAt: '2026-12-30T05:00:00.000Z' })
    })
    await waitFor(() => expect(screen.getByRole('region', { name: 'Layout presets' }).getAttribute('aria-busy')).toBe('false'))
    expect(pillText('Sidebar')).toBe(`Saved · ${formatMoment('en', '2026-12-30T05:00:00.000Z')}`)
    expect(screen.getByRole('status').textContent).toBe('The Sidebar layout was set to the Minimal preset.')

    // The retry is enabled again once the write is done, and reads.
    expect(retry.disabled).toBe(false)
    fireEvent.click(retry)
    await waitFor(() => expect(listPresets).toHaveBeenCalledTimes(3))
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull())
  })

  it('refuses a chosen file over the daemon 1 MiB import limit before reading it, and still reads a file at the limit', async () => {
    const client = clientOf()
    mount(client)
    const input = (await screen.findByLabelText('Import a Sidebar layout file')) as HTMLInputElement
    expect(LAYOUT_IMPORT_MAX_BYTES).toBe(1024 * 1024)

    const read = vi.fn(async () => JSON.stringify(exportDoc('sidebar')))
    fireEvent.change(input, { target: { files: [{ size: LAYOUT_IMPORT_MAX_BYTES + 1, text: read }] } })
    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toBe('The Sidebar layout could not be imported. A layout export file can be at most 1 MiB.')
    expect(read).not.toHaveBeenCalled()
    expect(client.importLayout).not.toHaveBeenCalled()
    expect(input.value).toBe('')

    // Exactly at the limit is read and sent to the daemon, which applies its own strict validation.
    const atLimit = vi.fn(async () => JSON.stringify(exportDoc('sidebar')))
    fireEvent.change(input, { target: { files: [{ size: LAYOUT_IMPORT_MAX_BYTES, text: atLimit }] } })
    expect((await screen.findByRole('status')).textContent).toBe('The Sidebar layout was imported.')
    expect(atLimit).toHaveBeenCalledTimes(1)
    expect(client.importLayout).toHaveBeenCalledTimes(1)
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('exports the selected kind as validated JSON on the card, or hands it to saveExport when the screen provides one', async () => {
    const client = clientOf()
    mount(client)
    fireEvent.click(await screen.findByRole('button', { name: 'Export the Sidebar layout' }))
    expect(client.exportLayout).toHaveBeenCalledWith('sidebar', expect.any(AbortSignal))
    expect((await screen.findByRole('status')).textContent).toBe('The Sidebar layout was exported.')
    const field = screen.getByLabelText('Exported Sidebar layout JSON') as HTMLTextAreaElement
    expect(JSON.parse(field.value)).toEqual(exportDoc('sidebar'))
    expect(field.readOnly).toBe(true)

    cleanup()
    const saveExport = vi.fn()
    const saved = clientOf()
    mount(saved, 'ws-a', { saveExport })
    fireEvent.click(await screen.findByRole('tab', { name: 'Dashboard' }))
    fireEvent.click(screen.getByRole('button', { name: 'Export the Dashboard layout' }))
    await screen.findByRole('status')
    expect(saveExport).toHaveBeenCalledTimes(1)
    const file = saveExport.mock.calls[0]![0]
    expect(file.kind).toBe('dashboard')
    expect(file.filename).toBe('solum-dashboard-layout.json')
    expect(JSON.parse(file.text)).toEqual(exportDoc('dashboard'))
    expect(screen.queryByLabelText(/Exported .* layout JSON/)).toBeNull()
    expect(screen.getByRole('status').textContent).toBe('The Dashboard layout was exported.')
  })

  it('refuses an export answer of another kind or format, and reports a failed export or save generically', async () => {
    const exportLayout = vi.fn<() => Promise<LayoutExportDocument<unknown>>>()
    exportLayout.mockResolvedValueOnce({ format: LAYOUT_EXPORT_FORMAT, formatVersion: LAYOUT_EXPORT_VERSION, kind: 'dashboard', layout: { version: 1 } })
    exportLayout.mockResolvedValueOnce({ format: LAYOUT_EXPORT_FORMAT, formatVersion: 2 as 1, kind: 'sidebar', layout: { version: 1 } })
    exportLayout.mockRejectedValueOnce(new Error('ENOENT /Users/hyungchul/secret layout token=ya29.secret'))
    const client = clientOf({ exportLayout })
    mount(client)
    const exportButton = await screen.findByRole('button', { name: 'Export the Sidebar layout' })
    const failed = 'The Sidebar layout could not be exported.'

    fireEvent.click(exportButton)
    expect((await screen.findByRole('alert')).textContent).toBe(failed)
    expect(screen.queryByLabelText('Exported Sidebar layout JSON')).toBeNull()

    fireEvent.click(exportButton)
    expect((await screen.findByRole('alert')).textContent).toBe(failed)

    fireEvent.click(exportButton)
    expect((await screen.findByRole('alert')).textContent).toBe(failed)
    for (const secret of ['ENOENT', '/Users/hyungchul', 'ya29.secret']) expect(document.body.textContent).not.toContain(secret)

    cleanup()
    const saveExport = vi.fn(async () => { throw new Error('disk full at /Users/hyungchul/secret') })
    mount(clientOf(), 'ws-a', { saveExport })
    fireEvent.click(await screen.findByRole('button', { name: 'Export the Sidebar layout' }))
    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toBe('The exported Sidebar layout could not be saved.')
    expect(document.body.textContent).not.toContain('/Users/hyungchul')
    expect(screen.queryByLabelText('Exported Sidebar layout JSON')).toBeNull()
  })

  it('imports a chosen JSON layout file of the selected kind, clears the input, and reports unreadable or rejected files generically', async () => {
    const importLayout = vi.fn<LayoutPresetsClient['importLayout']>()
    importLayout.mockResolvedValueOnce({ kind: 'sidebar', layout: { version: 1 }, usedDefault: false, repaired: false, ignored: 0, updatedAt: '2026-12-30T05:30:00.000Z' })
    importLayout.mockRejectedValueOnce(new Error('SQLITE_ERROR /Users/hyungchul/secret.db token=ya29.secret'))
    const client = clientOf({ importLayout })
    mount(client)
    const input = (await screen.findByLabelText('Import a Sidebar layout file')) as HTMLInputElement
    const doc = exportDoc('sidebar')
    const failed = 'The Sidebar layout could not be imported. Choose a Solum Sidebar layout export file.'

    fireEvent.change(input, { target: { files: [fileOf(JSON.stringify(doc))] } })
    expect((await screen.findByRole('status')).textContent).toBe('The Sidebar layout was imported.')
    expect(importLayout).toHaveBeenCalledTimes(1)
    expect(importLayout).toHaveBeenCalledWith('sidebar', doc, expect.any(AbortSignal))
    expect(pillText('Sidebar')).toBe(`Saved · ${formatMoment('en', '2026-12-30T05:30:00.000Z')}`)
    expect(input.value).toBe('')

    // Not JSON at all: the client is never called.
    fireEvent.change(input, { target: { files: [fileOf('{ not json')] } })
    expect((await screen.findByRole('alert')).textContent).toBe(failed)
    expect(importLayout).toHaveBeenCalledTimes(1)

    // The daemon refuses the document (400): a generic notice, never the error text; the state stays.
    fireEvent.change(input, { target: { files: [fileOf(JSON.stringify({ format: 'solum-layout', formatVersion: 1, kind: 'dashboard', layout: {} }))] } })
    expect((await screen.findByRole('alert')).textContent).toBe(failed)
    expect(importLayout).toHaveBeenCalledTimes(2)
    expect(pillText('Sidebar')).toBe(`Saved · ${formatMoment('en', '2026-12-30T05:30:00.000Z')}`)
    for (const secret of ['SQLITE_ERROR', '/Users/hyungchul', 'ya29.secret']) expect(document.body.textContent).not.toContain(secret)
  })

  it('imports into the selected tab kind only and shows the import control for it', async () => {
    const client = clientOf()
    mount(client)
    fireEvent.click(await screen.findByRole('tab', { name: 'Dashboard' }))
    const input = screen.getByLabelText('Import a Dashboard layout file') as HTMLInputElement
    fireEvent.change(input, { target: { files: [fileOf(JSON.stringify(exportDoc('dashboard')))] } })
    expect((await screen.findByRole('status')).textContent).toBe('The Dashboard layout was imported.')
    expect(client.importLayout).toHaveBeenCalledWith('dashboard', exportDoc('dashboard'), expect.any(AbortSignal))
    // The sidebar's state was left alone.
    expect(client.getLayout).toHaveBeenCalledTimes(2)
    fireEvent.click(screen.getByRole('tab', { name: 'Sidebar' }))
    expect(pillText('Sidebar')).toBe(`Saved · ${formatMoment('en', '2026-12-29T22:00:00.000Z')}`)
  })
})

describe('LayoutPresetsCard answer readers', () => {
  it('reads a preset catalog only with known ids of the matching kind', () => {
    expect(presetCatalogOf(catalog())).toEqual({ sidebar: ['default', 'minimal', 'focus'], dashboard: ['default', 'minimal', 'focus'] })
    expect(presetCatalogOf(null)).toBeUndefined()
    expect(presetCatalogOf({ presets: { sidebar: [], dashboard: [] } })).toBeUndefined()
    expect(presetCatalogOf({ presets: { sidebar: [{ id: 'minimal', kind: 'dashboard' }], dashboard: [{ id: 'focus', kind: 'dashboard' }] } })).toBeUndefined()
    expect(presetCatalogOf({ presets: { sidebar: [{ id: 'minimal', kind: 'sidebar' }], dashboard: [{ id: 'focus', kind: 'dashboard' }] } }))
      .toEqual({ sidebar: ['minimal'], dashboard: ['focus'] })
  })

  it('reads a layout entry strictly and an export document of one kind only', () => {
    expect(layoutEntryOf({ layout: {}, usedDefault: true, repaired: false, ignored: 0, updatedAt: null }, 'sidebar'))
      .toEqual({ layout: {}, usedDefault: true, updatedAt: null, repaired: false, ignored: 0 })
    expect(layoutEntryOf({ layout: {}, usedDefault: true, updatedAt: null, kind: 'dashboard' }, 'sidebar')).toBeUndefined()
    expect(layoutEntryOf({ layout: {}, usedDefault: true, updatedAt: 'not-a-time' }, 'sidebar')).toBeUndefined()
    expect(layoutEntryOf({ layout: null, usedDefault: true, updatedAt: null }, 'sidebar')).toBeUndefined()
    expect(layoutEntryOf({ layout: {}, usedDefault: 'yes', updatedAt: null }, 'sidebar')).toBeUndefined()

    const text = exportTextOf(exportDoc('sidebar'), 'sidebar')
    expect(text && JSON.parse(text)).toEqual(exportDoc('sidebar'))
    expect(exportTextOf(exportDoc('dashboard'), 'sidebar')).toBeUndefined()
    expect(exportTextOf({ ...exportDoc('sidebar'), format: 'other' }, 'sidebar')).toBeUndefined()
    expect(exportTextOf({ ...exportDoc('sidebar'), formatVersion: 2 }, 'sidebar')).toBeUndefined()
    expect(exportTextOf(exportDoc('sidebar'), 'dashboard')).toBeUndefined()
  })
})
