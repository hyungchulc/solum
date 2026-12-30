// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  ConnectionGrantsCard, connectionGrantRow, groupGrantsByAgent, isMaskedAccountLabel, maskedAccountLabel, parseGrantsView, verifyRevokedIn,
  type ConnectionGrantRevokeResult, type ConnectionGrantStatus, type ConnectionGrantView, type ConnectionGrantsView,
} from './components/ConnectionGrantsCard'
import { initializeI18n } from './i18n'

const READ_SCOPE = 'https://www.googleapis.com/auth/gmail.readonly'
const READ_WORD = 'Search your mail and read messages and threads.'
const ID_1 = '11111111-1111-4111-8111-111111111111'
const ID_2 = '22222222-2222-4222-8222-222222222222'
const ID_3 = '33333333-3333-4333-8333-333333333333'

const REVOKE_PICKLE = 'Revoke Pickle (pickle) access to Gmail'
const CONFIRM_PICKLE = 'Confirm revoke of Pickle (pickle) access to Gmail'
const CANCEL_PICKLE = 'Cancel revoking Pickle (pickle) access to Gmail'

const grant = (overrides: Partial<ConnectionGrantView> = {}): ConnectionGrantView => ({
  id: ID_1,
  agentId: 'pickle',
  agentName: 'Pickle',
  connectorId: 'google',
  connectorName: 'Google',
  serviceId: 'gmail',
  serviceName: 'Gmail',
  account: 'owner@example.com',
  capabilities: ['read'],
  scopes: [READ_SCOPE],
  scopesInWords: [READ_WORD],
  enabled: true,
  revoked: false,
  expired: false,
  active: true,
  status: 'active',
  createdAt: '2026-12-29T22:00:00.000Z',
  updatedAt: '2026-12-29T22:00:00.000Z',
  expiresAt: '2026-12-30T22:00:00.000Z',
  ...overrides,
})

const view = (grants: ConnectionGrantView[]): ConnectionGrantsView => ({ grants })

/** One active grant for Pickle on Gmail, one switched-off grant for Muse on Google Drive. */
const twoGrants = (): ConnectionGrantsView => view([
  grant(),
  grant({
    id: ID_2, agentId: 'muse', agentName: 'Muse', serviceId: 'drive', serviceName: 'Google Drive',
    account: 'm***@example.com', scopesInWords: ['List and read the Google Drive files you picked.'],
    enabled: false, active: false, status: 'disabled',
  }),
])

const revokedView = (): ConnectionGrantsView => view([
  grant({ status: 'revoked', revoked: true, active: false, revokedAt: '2026-12-30T03:00:00.000Z' }),
])

const revokeResult = (revoked: boolean, grants: ConnectionGrantView[]): ConnectionGrantRevokeResult => ({ revoked, grants })

const region = (name = 'Agent connection permissions') => screen.getByRole('region', { name })
const rowsOf = (card: HTMLElement) => Array.from(card.querySelectorAll('li[data-grant-row]')) as HTMLElement[]
const groupTitles = (card: HTMLElement) => Array.from(card.querySelectorAll('[data-agent-group] h3')).map(node => node.textContent)
const deferred = <T,>() => {
  let resolve!: (value: T) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej })
  return { promise, resolve, reject }
}

beforeEach(() => {
  localStorage.clear()
  act(() => initializeI18n().setPreference('en'))
})
afterEach(() => { cleanup(); vi.restoreAllMocks() })

describe('ConnectionGrantsCard', () => {
  it('is a labelled region that shows loading while the first read is in flight, and aborts it on unmount', async () => {
    let signal: AbortSignal | undefined
    const never = new Promise<ConnectionGrantsView>(() => {})
    const client = {
      loadGrants: vi.fn((provided?: AbortSignal) => { signal = provided; return never }),
      revokeGrant: vi.fn(async () => revokeResult(true, [])),
    }
    const rendered = render(<ConnectionGrantsCard client={client} />)
    const card = region()
    expect(card.getAttribute('aria-busy')).toBe('true')
    expect(screen.getByRole('heading', { name: 'Agent connection permissions' })).toBeTruthy()
    expect((await screen.findByRole('status')).textContent).toBe('Loading…')
    expect((screen.getByRole('button', { name: 'Refresh' }) as HTMLButtonElement).disabled).toBe(true)
    expect(client.loadGrants).toHaveBeenCalledTimes(1)
    expect(signal).toBeInstanceOf(AbortSignal)
    expect(signal?.aborted).toBe(false)
    rendered.unmount()
    expect(signal?.aborted).toBe(true)
  })

  it('shows an empty state when no agent has a connection permission', async () => {
    const client = {
      loadGrants: vi.fn(async () => view([])),
      revokeGrant: vi.fn(async () => revokeResult(true, [])),
    }
    render(<ConnectionGrantsCard client={client} />)
    await screen.findByText('No connection permissions have been granted to agents yet.')
    const card = region()
    expect(card.getAttribute('aria-busy')).toBe('false')
    expect(within(card).getByText('0 active of 0')).toBeTruthy()
    expect(rowsOf(card)).toHaveLength(0)
    expect((within(card).getByRole('button', { name: 'Refresh' }) as HTMLButtonElement).disabled).toBe(false)
    expect(within(card).queryByRole('alert')).toBeNull()
  })

  it('lists grants grouped by verified agent id with the self-declared name, read-only capabilities, scope words and the masked account', async () => {
    const client = {
      loadGrants: vi.fn(async () => twoGrants()),
      revokeGrant: vi.fn(async () => revokeResult(true, [])),
    }
    render(<ConnectionGrantsCard client={client} />)
    await screen.findByText('1 active of 2')
    const card = region()
    expect(groupTitles(card)).toEqual(['Pickle', 'Muse'])
    expect(within(card).getByText('Agent ID: pickle')).toBeTruthy()
    expect(within(card).getByText('Agent ID: muse')).toBeTruthy()
    const rows = rowsOf(card)
    expect(rows).toHaveLength(2)
    expect(rows[0].textContent).toContain('Gmail · Google')
    expect(rows[0].textContent).toContain('Active')
    expect(rows[0].textContent).toContain('Read')
    expect(rows[0].textContent).not.toContain('Write')
    expect(rows[0].textContent).toContain(READ_WORD)
    expect(rows[0].textContent).toContain('Account: o***@example.com')
    expect(rows[0].textContent).toMatch(/Expires /)
    expect(rows[0].getAttribute('data-grant-status')).toBe('active')
    expect(rows[0].querySelector('.status-success')).toBeTruthy()
    expect(rows[1].textContent).toContain('Google Drive · Google')
    expect(rows[1].textContent).toContain('Disabled')
    expect(rows[1].textContent).toContain('Account: m***@example.com')
    expect(rows[1].getAttribute('data-grant-status')).toBe('disabled')
    expect(rows[1].querySelector('.status-warning')).toBeTruthy()
    // The raw account address and the raw scope string are never rendered.
    const text = card.textContent ?? ''
    expect(text).not.toContain('owner@example.com')
    expect(text).not.toContain(READ_SCOPE)
    expect(text).not.toContain('googleapis.com')
  })

  it('shows every daemon status apart, and offers no Revoke button on an already revoked grant', async () => {
    const grants = [
      grant({ id: ID_1, agentId: 'a1', agentName: 'A1', status: 'active' as ConnectionGrantStatus }),
      grant({ id: ID_2, agentId: 'a2', agentName: 'A2', status: 'disabled' as ConnectionGrantStatus, enabled: false }),
      grant({ id: ID_3, agentId: 'a3', agentName: 'A3', status: 'expired' as ConnectionGrantStatus, expired: true }),
      grant({ id: '44444444-4444-4444-8444-444444444444', agentId: 'a4', agentName: 'A4', status: 'revoked' as ConnectionGrantStatus, revoked: true, revokedAt: '2026-12-30T02:00:00.000Z' }),
      grant({ id: '55555555-5555-4555-8555-555555555555', agentId: 'a5', agentName: 'A5', status: 'workspace_changed' as ConnectionGrantStatus }),
    ]
    const client = {
      loadGrants: vi.fn(async () => view(grants)),
      revokeGrant: vi.fn(async () => revokeResult(true, [])),
    }
    render(<ConnectionGrantsCard client={client} />)
    await screen.findByText('1 active of 5')
    const rows = rowsOf(region())
    expect(rows.map(row => row.textContent)).toEqual([
      expect.stringContaining('Active'),
      expect.stringContaining('Disabled'),
      expect.stringContaining('Expired'),
      expect.stringContaining('Revoked Dec 30'),
      expect.stringContaining('Another workspace'),
    ])
    expect(rows[3].getAttribute('data-grant-status')).toBe('revoked')
    expect(rows[3].querySelector('button')).toBeNull()
    for (const index of [0, 1, 2, 4]) {
      expect(rows[index].querySelector('button')).toBeTruthy()
    }
  })

  it('requires an explicit two-step confirmation that names the agent and its verified id before revoking, and Cancel closes it without a write', async () => {
    const client = {
      loadGrants: vi.fn(async () => view([grant()])),
      revokeGrant: vi.fn(async () => revokeResult(true, revokedView().grants)),
    }
    render(<ConnectionGrantsCard client={client} />)
    await screen.findByText('1 active of 1')
    fireEvent.click(screen.getByRole('button', { name: REVOKE_PICKLE }))
    expect(client.revokeGrant).not.toHaveBeenCalled()
    expect(screen.getByText("Revoke Pickle (pickle)'s access to Gmail? The agent is refused from now on and this permission cannot be switched back on.")).toBeTruthy()
    expect(screen.getByRole('button', { name: CONFIRM_PICKLE })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: CANCEL_PICKLE }))
    expect(screen.queryByRole('button', { name: CONFIRM_PICKLE })).toBeNull()
    expect(client.revokeGrant).not.toHaveBeenCalled()
    // Nothing was revoked: the row is still active and keeps its Revoke button.
    expect(rowsOf(region())[0].getAttribute('data-grant-status')).toBe('active')
  })

  it('revokes only on the confirm button, sends the grant id, verifies the target in the answer and re-reads', async () => {
    let signal: AbortSignal | undefined
    const client = {
      loadGrants: vi.fn()
        .mockResolvedValueOnce(view([grant()]))
        .mockResolvedValueOnce(revokedView()),
      revokeGrant: vi.fn(async (id: string, provided?: AbortSignal) => {
        expect(id).toBe(ID_1)
        signal = provided
        return revokeResult(true, revokedView().grants)
      }),
    }
    render(<ConnectionGrantsCard client={client} />)
    await screen.findByText('1 active of 1')
    fireEvent.click(screen.getByRole('button', { name: REVOKE_PICKLE }))
    fireEvent.click(screen.getByRole('button', { name: CONFIRM_PICKLE }))
    await screen.findByText('0 active of 1')
    expect(client.revokeGrant).toHaveBeenCalledTimes(1)
    expect(signal).toBeInstanceOf(AbortSignal)
    expect(client.loadGrants).toHaveBeenCalledTimes(2)
    const card = region()
    expect(rowsOf(card)[0].getAttribute('data-grant-status')).toBe('revoked')
    expect(rowsOf(card)[0].querySelector('button')).toBeNull()
    expect(within(card).queryByRole('alert')).toBeNull()
    expect(document.body.textContent).not.toContain(ID_1)
    expect(document.body.textContent).not.toContain(CONFIRM_PICKLE)
  })

  it('disables every change button and Refresh while a revocation is pending, and ignores a repeated confirm', async () => {
    const pendingRevoke = deferred<ConnectionGrantRevokeResult>()
    let signal: AbortSignal | undefined
    const client = {
      loadGrants: vi.fn()
        .mockResolvedValueOnce(twoGrants())
        .mockResolvedValueOnce(revokedView()),
      revokeGrant: vi.fn((_id: string, provided?: AbortSignal) => { signal = provided; return pendingRevoke.promise }),
    }
    render(<ConnectionGrantsCard client={client} />)
    await screen.findByText('1 active of 2')
    fireEvent.click(screen.getByRole('button', { name: REVOKE_PICKLE }))
    fireEvent.click(screen.getByRole('button', { name: CONFIRM_PICKLE }))
    const card = region()
    expect(card.getAttribute('aria-busy')).toBe('true')
    const confirm = screen.getByRole('button', { name: CONFIRM_PICKLE }) as HTMLButtonElement
    expect(confirm.disabled).toBe(true)
    expect(confirm.textContent).toContain('Revoking…')
    expect((screen.getByRole('button', { name: CANCEL_PICKLE }) as HTMLButtonElement).disabled).toBe(true)
    expect((screen.getByRole('button', { name: 'Refresh' }) as HTMLButtonElement).disabled).toBe(true)
    // The other row's change button is disabled too while the write is pending.
    const museRevoke = screen.getByRole('button', { name: 'Revoke Muse (muse) access to Google Drive' }) as HTMLButtonElement
    expect(museRevoke.disabled).toBe(true)
    fireEvent.click(confirm)
    fireEvent.click(museRevoke)
    expect(client.revokeGrant).toHaveBeenCalledTimes(1)
    await act(async () => { pendingRevoke.resolve(revokeResult(true, revokedView().grants)) })
    await screen.findByText('0 active of 1')
    expect(signal?.aborted).toBe(false)
    expect(client.loadGrants).toHaveBeenCalledTimes(2)
  })

  it('disables change buttons while a refresh is in flight, and a refresh closes an open confirmation', async () => {
    const second = deferred<ConnectionGrantsView>()
    const client = {
      loadGrants: vi.fn()
        .mockResolvedValueOnce(view([grant()]))
        .mockImplementationOnce(() => second.promise),
      revokeGrant: vi.fn(async () => revokeResult(true, [])),
    }
    render(<ConnectionGrantsCard client={client} />)
    await screen.findByText('1 active of 1')
    fireEvent.click(screen.getByRole('button', { name: REVOKE_PICKLE }))
    expect(screen.getByRole('button', { name: CONFIRM_PICKLE })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Refresh' }))
    const card = region()
    expect(card.getAttribute('aria-busy')).toBe('true')
    expect((screen.getByRole('button', { name: 'Refresh' }) as HTMLButtonElement).disabled).toBe(true)
    expect(screen.queryByRole('button', { name: CONFIRM_PICKLE })).toBeNull()
    expect((screen.getByRole('button', { name: REVOKE_PICKLE }) as HTMLButtonElement).disabled).toBe(true)
    await act(async () => { second.resolve(view([grant()])) })
    await screen.findByText('1 active of 1')
    expect(client.revokeGrant).not.toHaveBeenCalled()
    expect((screen.getByRole('button', { name: REVOKE_PICKLE }) as HTMLButtonElement).disabled).toBe(false)
  })

  it('shows only a generic message when the first read fails, and retries on Try again', async () => {
    const client = {
      loadGrants: vi.fn()
        .mockRejectedValueOnce(new Error('token ya29.SECRET-TOKEN refused for owner@example.com'))
        .mockResolvedValueOnce(twoGrants()),
      revokeGrant: vi.fn(async () => revokeResult(true, [])),
    }
    render(<ConnectionGrantsCard client={client} />)
    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toContain('Agent connection permissions could not be loaded.')
    expect(document.body.textContent).not.toContain('SECRET')
    expect(document.body.textContent).not.toContain('ya29.SECRET-TOKEN')
    expect(document.body.textContent).not.toContain('owner@example.com')
    fireEvent.click(within(alert).getByRole('button', { name: 'Try again' }))
    await screen.findByText('1 active of 2')
    expect(screen.queryByRole('alert')).toBeNull()
    expect(client.loadGrants).toHaveBeenCalledTimes(2)
    expect(within(region()).getByText('Gmail · Google')).toBeTruthy()
  })

  it('treats an answer without a grants array as a failed read, never as an empty list', async () => {
    const client = {
      loadGrants: vi.fn()
        .mockResolvedValueOnce({ grants: 'nope' })
        .mockResolvedValueOnce(null),
      revokeGrant: vi.fn(async () => revokeResult(true, [])),
    }
    render(<ConnectionGrantsCard client={client} />)
    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toContain('Agent connection permissions could not be loaded.')
    expect(screen.queryByText('No connection permissions have been granted to agents yet.')).toBeNull()
    fireEvent.click(within(alert).getByRole('button', { name: 'Try again' }))
    await screen.findByRole('alert')
    expect(screen.queryByText('No connection permissions have been granted to agents yet.')).toBeNull()
    expect(client.loadGrants).toHaveBeenCalledTimes(2)
  })

  it('keeps the last loaded list as last verified when a refresh fails, and retries without losing it', async () => {
    const client = {
      loadGrants: vi.fn()
        .mockResolvedValueOnce(twoGrants())
        .mockRejectedValueOnce(new Error('network down apiKey AIzaSECRET'))
        .mockResolvedValueOnce(view([grant()])),
      revokeGrant: vi.fn(async () => revokeResult(true, [])),
    }
    render(<ConnectionGrantsCard client={client} />)
    await screen.findByText('1 active of 2')
    fireEvent.click(screen.getByRole('button', { name: 'Refresh' }))
    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toContain('Agent connection permissions could not be refreshed. The last loaded list is shown.')
    expect(document.body.textContent).not.toContain('AIzaSECRET')
    expect(screen.getByText('Last verified: 1 active of 2')).toBeTruthy()
    expect(screen.getByText('Gmail · Google')).toBeTruthy()
    fireEvent.click(within(alert).getByRole('button', { name: 'Try again' }))
    await screen.findByText('1 active of 1')
    expect(screen.queryByRole('alert')).toBeNull()
    expect(screen.queryByText('Last verified: 1 active of 1')).toBeNull()
    expect(client.loadGrants).toHaveBeenCalledTimes(3)
    expect(groupTitles(region())).toEqual(['Pickle'])
  })

  it('after a lost revoke response, says the outcome is unconfirmed, reloads once, and reports the reloaded target as revoked without replaying the write', async () => {
    const client = {
      loadGrants: vi.fn()
        .mockResolvedValueOnce(view([grant()]))
        .mockResolvedValueOnce(revokedView()),
      revokeGrant: vi.fn().mockRejectedValueOnce(new Error('connection reset after the daemon revoked; no token here')),
    }
    render(<ConnectionGrantsCard client={client} />)
    await screen.findByText('1 active of 1')
    fireEvent.click(screen.getByRole('button', { name: REVOKE_PICKLE }))
    fireEvent.click(screen.getByRole('button', { name: CONFIRM_PICKLE }))
    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toContain('The revoke request failed and its outcome is unconfirmed.')
    expect(alert.textContent).toContain('Reloading the list confirmed this permission is now revoked.')
    expect(alert.textContent).not.toContain('connection reset')
    expect(client.revokeGrant).toHaveBeenCalledTimes(1)
    expect(client.loadGrants).toHaveBeenCalledTimes(2)
    const card = region()
    expect(rowsOf(card)[0].getAttribute('data-grant-status')).toBe('revoked')
    expect(within(card).getByText('0 active of 1')).toBeTruthy()
    expect(screen.queryByRole('button', { name: CONFIRM_PICKLE })).toBeNull()
  })

  it('after a failed revoke request whose reload still lists the grant as not revoked, says so and keeps the active row', async () => {
    const client = {
      loadGrants: vi.fn()
        .mockResolvedValueOnce(view([grant()]))
        .mockResolvedValueOnce(view([grant()])),
      revokeGrant: vi.fn().mockRejectedValueOnce(new Error('revoke refused: refresh_token 1//SECRET for owner@example.com')),
    }
    render(<ConnectionGrantsCard client={client} />)
    await screen.findByText('1 active of 1')
    fireEvent.click(screen.getByRole('button', { name: REVOKE_PICKLE }))
    fireEvent.click(screen.getByRole('button', { name: CONFIRM_PICKLE }))
    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toContain('The revoke request failed and its outcome is unconfirmed.')
    expect(alert.textContent).toContain('The reloaded list still shows this permission as not revoked.')
    expect(alert.textContent).not.toContain('Nothing was changed here.')
    expect(document.body.textContent).not.toContain('SECRET')
    expect(document.body.textContent).not.toContain('owner@example.com')
    expect(screen.queryByRole('button', { name: CONFIRM_PICKLE })).toBeNull()
    const card = region()
    expect(rowsOf(card)[0].getAttribute('data-grant-status')).toBe('active')
    expect(within(card).getByText('1 active of 1')).toBeTruthy()
    expect(client.revokeGrant).toHaveBeenCalledTimes(1)
    expect(client.loadGrants).toHaveBeenCalledTimes(2)
    expect(card.getAttribute('aria-busy')).toBe('false')
    expect(screen.getByRole('button', { name: REVOKE_PICKLE })).toBeTruthy()
  })

  it('does not treat a contradictory or malformed revoke response as completed, and checks the target with a read', async () => {
    const client = {
      loadGrants: vi.fn()
        .mockResolvedValueOnce(view([grant()]))
        .mockResolvedValueOnce(view([grant()]))
        .mockResolvedValueOnce(view([grant()]))
        .mockResolvedValueOnce(revokedView()),
      revokeGrant: vi.fn()
        // revoked:false and the returned list still shows the target active.
        .mockResolvedValueOnce(revokeResult(false, view([grant()]).grants))
        // revoked:true but the target is still active in the returned list.
        .mockResolvedValueOnce(revokeResult(true, view([grant()]).grants))
        // A malformed answer without a grants list.
        .mockResolvedValueOnce({ revoked: true }),
    }
    render(<ConnectionGrantsCard client={client} />)
    await screen.findByText('1 active of 1')
    // 1) revoked:false with an active target.
    fireEvent.click(screen.getByRole('button', { name: REVOKE_PICKLE }))
    fireEvent.click(screen.getByRole('button', { name: CONFIRM_PICKLE }))
    let alert = await screen.findByRole('alert')
    expect(alert.textContent).toContain('The revoke response did not confirm the change.')
    expect(alert.textContent).toContain('The reloaded list still shows this permission as not revoked.')
    expect(rowsOf(region())[0].getAttribute('data-grant-status')).toBe('active')
    expect(client.revokeGrant).toHaveBeenCalledTimes(1)
    expect(client.loadGrants).toHaveBeenCalledTimes(2)
    // 2) revoked:true but the returned list contradicts it.
    fireEvent.click(screen.getByRole('button', { name: REVOKE_PICKLE }))
    fireEvent.click(screen.getByRole('button', { name: CONFIRM_PICKLE }))
    alert = await screen.findByRole('alert')
    expect(alert.textContent).toContain('The revoke response did not confirm the change.')
    expect(alert.textContent).toContain('The reloaded list still shows this permission as not revoked.')
    expect(rowsOf(region())[0].getAttribute('data-grant-status')).toBe('active')
    expect(client.revokeGrant).toHaveBeenCalledTimes(2)
    expect(client.loadGrants).toHaveBeenCalledTimes(3)
    // 3) malformed answer, but the reload shows the target revoked: confirmed by the read.
    fireEvent.click(screen.getByRole('button', { name: REVOKE_PICKLE }))
    fireEvent.click(screen.getByRole('button', { name: CONFIRM_PICKLE }))
    alert = await screen.findByRole('alert')
    expect(alert.textContent).toContain('The revoke response did not confirm the change.')
    expect(alert.textContent).toContain('Reloading the list confirmed this permission is now revoked.')
    expect(rowsOf(region())[0].getAttribute('data-grant-status')).toBe('revoked')
    expect(client.revokeGrant).toHaveBeenCalledTimes(3)
    expect(client.loadGrants).toHaveBeenCalledTimes(4)
  })

  it('does not treat a failed revoke as confirmed when the reloaded target is contradictory, and reports it as unknown', async () => {
    const client = {
      loadGrants: vi.fn()
        .mockResolvedValueOnce(view([grant()]))
        // The reloaded row says revoked and not revoked at the same time: the fail-closed UI flag must not
        // count as proof that the revoke happened.
        .mockResolvedValueOnce(view([grant({ status: 'revoked', revoked: false, active: false })])),
      revokeGrant: vi.fn().mockRejectedValueOnce(new Error('socket closed before the response arrived')),
    }
    render(<ConnectionGrantsCard client={client} />)
    await screen.findByText('1 active of 1')
    fireEvent.click(screen.getByRole('button', { name: REVOKE_PICKLE }))
    fireEvent.click(screen.getByRole('button', { name: CONFIRM_PICKLE }))
    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toContain('The revoke request failed and its outcome is unconfirmed.')
    expect(alert.textContent).toContain('The reloaded list shows this permission with conflicting or unrecognized details, so its state is unconfirmed.')
    expect(alert.textContent).not.toContain('confirmed this permission is now revoked')
    expect(document.body.textContent).not.toContain('confirmed this permission is now revoked')
    const card = region()
    expect(rowsOf(card)[0].getAttribute('data-grant-status')).toBe('unknown')
    expect(rowsOf(card)[0].querySelector('button')).toBeNull()
    expect(client.revokeGrant).toHaveBeenCalledTimes(1)
    expect(client.loadGrants).toHaveBeenCalledTimes(2)
  })

  it('labels retained rows and counts as last verified when the reload after a failed revoke also fails', async () => {
    const client = {
      loadGrants: vi.fn()
        .mockResolvedValueOnce(view([grant()]))
        .mockRejectedValueOnce(new Error('daemon unreachable')),
      revokeGrant: vi.fn().mockRejectedValueOnce(new Error('socket hang up')),
    }
    render(<ConnectionGrantsCard client={client} />)
    await screen.findByText('1 active of 1')
    fireEvent.click(screen.getByRole('button', { name: REVOKE_PICKLE }))
    fireEvent.click(screen.getByRole('button', { name: CONFIRM_PICKLE }))
    await screen.findByText('Last verified: 1 active of 1')
    const alerts = screen.getAllByRole('alert')
    const notice = alerts.find(node => node.textContent?.includes('The revoke request failed and its outcome is unconfirmed.'))
    expect(notice?.textContent).toContain('The list could not be reloaded, so the rows and counts shown were last verified before this attempt.')
    expect(alerts.some(node => node.textContent?.includes('could not be refreshed'))).toBe(true)
    const card = region()
    // The retained row is still shown, and nothing claims the revoke happened.
    expect(rowsOf(card)).toHaveLength(1)
    expect(rowsOf(card)[0].getAttribute('data-grant-status')).toBe('active')
    expect(document.body.textContent).not.toContain('Nothing was changed here.')
    expect(client.revokeGrant).toHaveBeenCalledTimes(1)
    expect(client.loadGrants).toHaveBeenCalledTimes(2)
  })

  it('validates entries one by one: malformed entries are dropped and counted, duplicates are counted, unknown status and bad fields never guessed', async () => {
    const payload = {
      grants: [
        null,
        'not-an-object',
        { id: 'bad id with space', agentName: 'Evil', serviceName: 'Leaky Service' },
        { id: '66666666-6666-4666-8666-666666666666', agentName: 'Ghost', serviceName: 'Ghostmail', status: 'active' },
        grant({ id: ID_1, agentName: 'Pickle', status: 'escalated' as ConnectionGrantStatus, capabilities: ['read', 'admin'] as never, scopesInWords: [READ_WORD, 42 as never], expiresAt: 'not-a-date' }),
        grant({ id: ID_1, agentName: 'Pickle' }),
      ],
      accessToken: 'ya29.SECRET-TOKEN',
    }
    const client = {
      loadGrants: vi.fn(async () => payload),
      revokeGrant: vi.fn(async () => revokeResult(true, [])),
    }
    render(<ConnectionGrantsCard client={client} />)
    await screen.findByText('0 active of 1 readable; list incomplete')
    const card = region()
    expect(within(card).getByText('Unreadable permission entries left out: 4.')).toBeTruthy()
    expect(within(card).getByText('Duplicate permission entries left out: 1.')).toBeTruthy()
    const rows = rowsOf(card)
    expect(rows).toHaveLength(1)
    expect(rows[0].getAttribute('data-grant-status')).toBe('unknown')
    expect(rows[0].textContent).toContain('Unknown')
    expect(rows[0].textContent).toContain('Read')
    expect(rows[0].textContent).toContain('Some capabilities could not be read and were left out.')
    expect(rows[0].textContent).toContain(READ_WORD)
    expect(rows[0].textContent).toContain('Some scope details could not be read and were left out.')
    // An invalid expiry is left out rather than shown or echoed.
    expect(rows[0].textContent).not.toMatch(/Expires /)
    const text = document.body.textContent ?? ''
    expect(text).not.toContain('bad id with space')
    expect(text).not.toContain('Leaky Service')
    expect(text).not.toContain('Evil')
    expect(text).not.toContain('Ghostmail')
    expect(text).not.toContain('admin')
    expect(text).not.toContain('not-a-date')
    expect(text).not.toContain('ya29.SECRET-TOKEN')
    // The summary reads the numeric count (0 active of 1 readable), never a confident full total.
    expect(within(card).getByText('0 active of 1 readable; list incomplete')).toBeTruthy()
    // An unknown-status grant that is not marked revoked can still be revoked.
    expect(within(card).getByRole('button', { name: REVOKE_PICKLE })).toBeTruthy()
  })

  it('distinguishes a permission whose capabilities and scopes were not reported, or reported empty, from a known permission', async () => {
    const payload = {
      grants: [
        { id: ID_1, agentId: 'pickle', agentName: 'Pickle', connectorName: 'Google', serviceName: 'Gmail', status: 'active' },
        { id: ID_2, agentId: 'muse', agentName: 'Muse', connectorName: 'Google', serviceName: 'Google Drive', status: 'active', capabilities: [], scopesInWords: [] },
      ],
    }
    const client = {
      loadGrants: vi.fn(async () => payload),
      revokeGrant: vi.fn(async () => revokeResult(true, [])),
    }
    render(<ConnectionGrantsCard client={client} />)
    await screen.findByText('2 active of 2')
    const rows = rowsOf(region())
    expect(rows[0].textContent).toContain('Capabilities were not reported for this permission.')
    expect(rows[0].textContent).toContain('Scope details were not reported for this permission.')
    expect(rows[0].textContent).not.toContain('No capabilities are listed')
    expect(rows[0].textContent).not.toContain('No scopes are listed')
    expect(rows[1].textContent).toContain('No capabilities are listed for this permission.')
    expect(rows[1].textContent).toContain('No scopes are listed for this permission.')
    expect(rows[1].textContent).not.toContain('were not reported')
  })

  it('does not present a list whose entries were all unreadable as known empty permissions', async () => {
    const client = {
      loadGrants: vi.fn(async () => ({ grants: [null, { id: 'bad id' }, { id: ID_1, serviceName: 'X', status: 'active' }] })),
      revokeGrant: vi.fn(async () => revokeResult(true, [])),
    }
    render(<ConnectionGrantsCard client={client} />)
    await screen.findByText('No readable permissions were in this answer; 3 entries were left out, so the list is not known to be empty.')
    const card = region()
    expect(screen.queryByText('No connection permissions have been granted to agents yet.')).toBeNull()
    expect(rowsOf(card)).toHaveLength(0)
    expect(within(card).getByText('0 active of 0 readable; list incomplete')).toBeTruthy()
  })

  it('never renders tokens, secrets, error text, raw scope strings, grant ids or unknown keys from a wider answer', async () => {
    const payload = {
      grants: [
        grant({
          id: ID_1,
          account: 'owner@example.com',
          scopes: [READ_SCOPE],
          ...({
            accessToken: 'ya29.SECRET-TOKEN', refreshToken: '1//SECRET-REFRESH', clientSecret: 'GOCSPX-SECRET',
            apiKey: 'AIzaSECRET-KEY', token: 'tok-SECRET', rawScopes: READ_SCOPE,
          } as Record<string, unknown>),
        }),
      ],
      accessToken: 'ya29.SECRET-TOKEN',
      refreshToken: '1//SECRET-REFRESH',
      clientSecret: 'GOCSPX-SECRET',
    } as unknown as ConnectionGrantsView
    const client = {
      loadGrants: vi.fn(async () => payload),
      revokeGrant: vi.fn(async () => revokeResult(true, [])),
    }
    render(<ConnectionGrantsCard client={client} />)
    await screen.findByText('1 active of 1')
    const text = document.body.textContent ?? ''
    for (const secret of [
      'owner@example.com', 'SECRET-TOKEN', 'SECRET-REFRESH', 'GOCSPX-SECRET', 'AIzaSECRET-KEY', 'tok-SECRET',
      ID_1, 'googleapis.com', READ_SCOPE, 'accessToken', 'refreshToken', 'clientSecret', 'apiKey',
    ]) expect(text).not.toContain(secret)
    expect(text).toContain('o***@example.com')
    expect(text).toContain(READ_WORD)
  })

  it('masks any account shape that is not already an exact mask', () => {
    expect(maskedAccountLabel('owner@example.com')).toBe('o***@example.com')
    expect(maskedAccountLabel('o***@example.com')).toBe('o***@example.com')
    expect(maskedAccountLabel('u***r')).toBe('u***r')
    expect(maskedAccountLabel('***')).toBe('***')
    expect(isMaskedAccountLabel('owner***@example.com')).toBe(false)
    expect(maskedAccountLabel('owner***@example.com')).toBe('o***@example.com')
    expect(maskedAccountLabel('ab***cd@example.com')).toBe('a***@example.com')
    expect(isMaskedAccountLabel('not-a-mask***value')).toBe(false)
    expect(maskedAccountLabel('not-a-mask***value')).toBe('n***e')
    expect(maskedAccountLabel('x')).toBe('***')
    expect(maskedAccountLabel('  ')).toBeUndefined()
    expect(maskedAccountLabel(null)).toBeUndefined()
    expect(maskedAccountLabel(42)).toBeUndefined()
  })

  it('ignores a late answer from the previous workspace and clears its grants', async () => {
    const first = deferred<ConnectionGrantsView>()
    let signalA: AbortSignal | undefined
    const loadA = vi.fn((signal?: AbortSignal) => { signalA = signal; return first.promise })
    const loadB = vi.fn(async () => view([grant({ id: ID_2, agentId: 'muse', agentName: 'Muse', serviceName: 'Google Drive', connectorName: 'Google' })]))
    const clientA = { loadGrants: loadA, revokeGrant: vi.fn(async () => revokeResult(true, [])) }
    const clientB = { loadGrants: loadB, revokeGrant: vi.fn(async () => revokeResult(true, [])) }
    const rendered = render(<ConnectionGrantsCard workspaceKey="a" client={clientA} />)
    expect((await screen.findByRole('status')).textContent).toBe('Loading…')
    rendered.rerender(<ConnectionGrantsCard workspaceKey="b" client={clientB} />)
    await screen.findByText('1 active of 1')
    expect(signalA?.aborted).toBe(true)
    expect(groupTitles(region())).toEqual(['Muse'])
    await act(async () => { first.resolve(twoGrants()) })
    expect(groupTitles(region())).toEqual(['Muse'])
    expect(screen.queryByText('Gmail · Google')).toBeNull()
    expect(screen.queryByText('Pickle')).toBeNull()
  })

  it('clears the previous workspace grants when the new workspace read fails', async () => {
    const clientA = { loadGrants: vi.fn(async () => twoGrants()), revokeGrant: vi.fn(async () => revokeResult(true, [])) }
    const clientB = { loadGrants: vi.fn().mockRejectedValue(new Error('workspace B failed')), revokeGrant: vi.fn(async () => revokeResult(true, [])) }
    const rendered = render(<ConnectionGrantsCard workspaceKey="a" client={clientA} />)
    await screen.findByText('1 active of 2')
    rendered.rerender(<ConnectionGrantsCard workspaceKey="b" client={clientB} />)
    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toContain('Agent connection permissions could not be loaded.')
    expect(screen.queryByText('Gmail · Google')).toBeNull()
    expect(screen.queryByText('1 active of 2')).toBeNull()
    expect(screen.queryByText('o***@example.com')).toBeNull()
  })

  it('aborts a pending revocation and ignores its answer when the workspace changes', async () => {
    const pendingRevoke = deferred<ConnectionGrantRevokeResult>()
    let revokeSignal: AbortSignal | undefined
    const clientA = {
      loadGrants: vi.fn(async () => view([grant()])),
      revokeGrant: vi.fn((_id: string, signal?: AbortSignal) => { revokeSignal = signal; return pendingRevoke.promise }),
    }
    const clientB = {
      loadGrants: vi.fn(async () => view([grant({ id: ID_3, agentId: 'muse', agentName: 'Muse', serviceName: 'Google Drive' })])),
      revokeGrant: vi.fn(async () => revokeResult(true, [])),
    }
    const rendered = render(<ConnectionGrantsCard workspaceKey="a" client={clientA} />)
    await screen.findByText('1 active of 1')
    fireEvent.click(screen.getByRole('button', { name: REVOKE_PICKLE }))
    fireEvent.click(screen.getByRole('button', { name: CONFIRM_PICKLE }))
    expect(revokeSignal?.aborted).toBe(false)
    rendered.rerender(<ConnectionGrantsCard workspaceKey="b" client={clientB} />)
    await screen.findByText('1 active of 1')
    expect(revokeSignal?.aborted).toBe(true)
    expect(groupTitles(region())).toEqual(['Muse'])
    await act(async () => { pendingRevoke.resolve(revokeResult(true, revokedView().grants)) })
    expect(groupTitles(region())).toEqual(['Muse'])
    expect(screen.queryByText('Gmail · Google')).toBeNull()
    expect(clientA.loadGrants).toHaveBeenCalledTimes(1)
    expect(clientB.loadGrants).toHaveBeenCalledTimes(1)
  })

  it('does not re-read on a re-render with the same client and workspace, but a new client is a new source', async () => {
    let signalA: AbortSignal | undefined
    const loadA = vi.fn((signal?: AbortSignal) => { signalA = signal; return Promise.resolve(twoGrants()) })
    const clientA = { loadGrants: loadA, revokeGrant: vi.fn(async () => revokeResult(true, [])) }
    const clientB = { loadGrants: vi.fn(async () => view([grant()])), revokeGrant: vi.fn(async () => revokeResult(true, [])) }
    const rendered = render(<ConnectionGrantsCard workspaceKey="a" client={clientA} />)
    await screen.findByText('1 active of 2')
    rendered.rerender(<ConnectionGrantsCard workspaceKey="a" client={clientA} />)
    expect(loadA).toHaveBeenCalledTimes(1)
    expect(clientB.loadGrants).not.toHaveBeenCalled()
    expect(signalA?.aborted).toBe(false)
    rendered.rerender(<ConnectionGrantsCard workspaceKey="a" client={clientB} />)
    await screen.findByText('1 active of 1')
    expect(signalA?.aborted).toBe(true)
    expect(loadA).toHaveBeenCalledTimes(1)
    expect(clientB.loadGrants).toHaveBeenCalledTimes(1)
    expect(groupTitles(region())).toEqual(['Pickle'])
    expect(screen.queryByText('1 active of 2')).toBeNull()
  })

  it('treats inconsistent status and revoked fields, and contradicting duplicate rows, as unknown and never offers Revoke on them', async () => {
    const payload = {
      grants: [
        // status says revoked, the revoked flag says not.
        grant({ id: ID_1, agentId: 'a1', agentName: 'A1', status: 'revoked', revoked: false }),
        // status says active, the revoked flag says revoked.
        grant({ id: ID_2, agentId: 'a2', agentName: 'A2', status: 'active', revoked: true }),
        // The same grant twice, once active and once revoked: the kept row becomes unknown.
        grant({ id: ID_3, agentId: 'a3', agentName: 'A3', status: 'active', revoked: false }),
        grant({ id: ID_3, agentId: 'a3', agentName: 'A3', status: 'revoked', revoked: true, revokedAt: '2026-12-30T02:00:00.000Z' }),
      ],
    }
    const client = {
      loadGrants: vi.fn(async () => payload),
      revokeGrant: vi.fn(async () => revokeResult(true, [])),
    }
    render(<ConnectionGrantsCard client={client} />)
    await screen.findByText('0 active of 3 readable; list incomplete')
    const card = region()
    expect(within(card).getByText('Duplicate permission entries left out: 1.')).toBeTruthy()
    const rows = rowsOf(card)
    expect(rows).toHaveLength(3)
    for (const row of rows) {
      expect(row.getAttribute('data-grant-status')).toBe('unknown')
      expect(row.textContent).toContain('Unknown')
      expect(row.querySelector('button')).toBeNull()
    }
  })

  it('groups validated rows by verified agent id in the daemon order, and checks the exact revoke target', () => {
    const rows = [
      connectionGrantRow(grant({ id: ID_1, agentId: 'pickle', agentName: 'Pickle', serviceName: 'Gmail' }), 0)!,
      connectionGrantRow(grant({ id: ID_2, agentId: 'muse', agentName: undefined, serviceName: 'Google Drive' }), 1)!,
      connectionGrantRow(grant({ id: ID_3, agentId: 'pickle', agentName: undefined, serviceName: 'Google Calendar' }), 2)!,
    ]
    expect(rows.every(Boolean)).toBe(true)
    const groups = groupGrantsByAgent(rows)
    expect(groups.map(group => ({ agentId: group.agentId, label: group.label, services: group.rows.map(row => row.serviceName) }))).toEqual([
      { agentId: 'pickle', label: 'Pickle', services: ['Gmail', 'Google Calendar'] },
      { agentId: 'muse', label: undefined, services: ['Google Drive'] },
    ])
    const listing = [rows[0], connectionGrantRow(grant({ id: ID_2, agentId: 'muse', status: 'revoked' as ConnectionGrantStatus, revoked: true }), 1)!]
    expect(verifyRevokedIn(listing, ID_1)).toBe('still-active')
    expect(verifyRevokedIn(listing, ID_2)).toBe('revoked')
    expect(verifyRevokedIn(listing, ID_3)).toBe('not-listed')
    // The fail-closed revoked flag on a contradictory row is not proof of a revoke.
    const contradictory = [
      connectionGrantRow(grant({ id: ID_1, status: 'revoked', revoked: false }), 0)!,
      connectionGrantRow(grant({ id: ID_2, status: 'active', revoked: true }), 1)!,
      connectionGrantRow(grant({ id: ID_3, status: 'escalated' as ConnectionGrantStatus, revoked: false }), 2)!,
    ]
    expect(contradictory.every(row => row.ambiguous === (row.id !== ID_3))).toBe(true)
    expect(verifyRevokedIn(contradictory, ID_1)).toBe('unknown')
    expect(verifyRevokedIn(contradictory, ID_2)).toBe('unknown')
    expect(verifyRevokedIn(contradictory, ID_3)).toBe('unknown')
    // A contradicting duplicate turns the kept row ambiguous too.
    const duplicated = [
      grant({ id: ID_1, agentId: 'pickle', status: 'active', revoked: false }),
      grant({ id: ID_1, agentId: 'pickle', status: 'revoked', revoked: true }),
    ]
    const parsedDuplicates = parseGrantsView({ grants: duplicated })
    expect(parsedDuplicates.rows).toHaveLength(1)
    expect(parsedDuplicates.rows![0].ambiguous).toBe(true)
    expect(parsedDuplicates.duplicates).toBe(1)
    expect(verifyRevokedIn(parsedDuplicates.rows!, ID_1)).toBe('unknown')
  })
})
