// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  ForestGrantsCard, agentLabel, buildForestGrantRequest, cleanFolderScopeValue, cleanTagScopeValue, forestGrantState,
  grantAnswerMatches, localDateValue, parseForestGrantsStatus, revokeAnswerMatches, sameForestGrantScope,
  type ForestGrantFormInput, type ForestGrantRequest, type ForestGrantsClient, type ForestGrantsStatusView,
} from './components/ForestGrantsCard'
import { initializeI18n } from './i18n'

/** A grant row as the daemon answers it (plain wire objects; the card validates them). */
const rawGrant = (over: Record<string, unknown> = {}) => ({
  agentId: 'pickle',
  agentName: 'Pickle',
  enabled: true,
  scope: { kind: 'all' },
  mode: 'read-only',
  createdAt: '2026-12-29T10:00:00.000Z',
  updatedAt: '2026-12-29T10:00:00.000Z',
  ...over,
})

const rawPrompt = (over: Record<string, unknown> = {}) => ({
  agentId: 'muse',
  agentName: 'Muse',
  state: 'asked',
  askedAt: '2026-12-29T09:00:00.000Z',
  ...over,
})

const statusOf = (grants: unknown[], prompts: unknown[] = []) => ({ grants, prompts })

const deferred = <T,>() => {
  let resolve!: (value: T) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej })
  return { promise, resolve, reject }
}

const makeClient = (
  load: (signal?: AbortSignal) => Promise<unknown>,
  grant?: (agentId: string, input: ForestGrantRequest) => Promise<unknown>,
  revoke?: (agentId: string) => Promise<unknown>,
  decline?: (agentId: string) => Promise<unknown>,
) => {
  const loadMock = vi.fn(load)
  const grantMock = vi.fn(grant ?? (async () => ({ grants: [], prompts: [] })))
  const revokeMock = vi.fn(revoke ?? (async () => ({ grants: [], prompts: [] })))
  const declineMock = vi.fn(decline ?? (async () => ({ grants: [], prompts: [] })))
  const client: ForestGrantsClient = { load: loadMock, grant: grantMock, revoke: revokeMock, decline: declineMock }
  return { client, load: loadMock, grant: grantMock, revoke: revokeMock, decline: declineMock }
}

const region = () => screen.getByRole('region', { name: 'Memory Forest access' })
const row = (container: HTMLElement, agentId: string) => {
  const found = container.querySelector(`li[data-grant-agent="${agentId}"]`)
  if (!found) throw new Error(`no grant row for ${agentId}`)
  return found as HTMLElement
}
const promptRow = (container: HTMLElement, agentId: string) => {
  const found = container.querySelector(`li[data-prompt-agent="${agentId}"]`)
  if (!found) throw new Error(`no prompt row for ${agentId}`)
  return found as HTMLElement
}
const button = (name: string, scope: HTMLElement = document.body) => within(scope).getByRole('button', { name }) as HTMLButtonElement
const flush = async () => { await act(async () => { await Promise.resolve() }) }

beforeEach(() => {
  localStorage.clear()
  act(() => initializeI18n().setPreference('en'))
})
afterEach(() => { cleanup(); vi.restoreAllMocks() })

describe('ForestGrantsCard — loading and source lifecycle', () => {
  it('is a labelled region that shows loading while the first read is in flight, disables changes and aborts it on unmount', async () => {
    let signal: AbortSignal | undefined
    const never = new Promise<unknown>(() => {})
    const { client } = makeClient(provided => { signal = provided; return never })
    const view = render(<ForestGrantsCard client={client} />)
    const card = region()
    expect(card.getAttribute('aria-busy')).toBe('true')
    expect(card.getAttribute('data-pending')).toBe('none')
    expect(screen.getByRole('heading', { name: 'Memory Forest access' })).toBeTruthy()
    expect((await screen.findByRole('status')).textContent).toBe('Loading…')
    expect(button('Refresh').disabled).toBe(true)
    expect(signal).toBeInstanceOf(AbortSignal)
    expect(signal?.aborted).toBe(false)
    view.unmount()
    expect(signal?.aborted).toBe(true)
  })

  it('a workspace change aborts the old read, clears what it showed, reads again and drops a late answer of the old source', async () => {
    const a = deferred<unknown>()
    const b = deferred<unknown>()
    const signals: (AbortSignal | undefined)[] = []
    const { client, load } = makeClient(provided => {
      signals.push(provided)
      return signals.length === 1 ? a.promise : b.promise
    })
    const view = render(<ForestGrantsCard client={client} workspaceKey="workspace-a" />)
    expect(load).toHaveBeenCalledTimes(1)
    await act(async () => { a.resolve(statusOf([rawGrant()])) })
    expect(row(view.container, 'pickle')).toBeTruthy()

    // An open confirmation belongs to the old workspace and must be cleared with it.
    fireEvent.click(button('Revoke access…', row(view.container, 'pickle')))
    expect(within(row(view.container, 'pickle')).getByRole('group', { name: 'Revoke access' })).toBeTruthy()

    view.rerender(<ForestGrantsCard client={client} workspaceKey="workspace-b" />)
    await flush()
    expect(load).toHaveBeenCalledTimes(2)
    expect(signals[0]?.aborted).toBe(true)
    expect(region().getAttribute('aria-busy')).toBe('true')
    expect(view.container.querySelector('li[data-grant-agent="pickle"]')).toBeNull()
    expect(screen.queryByRole('group', { name: 'Revoke access' })).toBeNull()
    expect(await screen.findByRole('status')).toBeTruthy()

    await act(async () => { b.resolve(statusOf([rawGrant({ agentId: 'other', agentName: 'Other' })])) })
    expect(row(view.container, 'other')).toBeTruthy()
    expect(view.container.querySelector('li[data-grant-agent="pickle"]')).toBeNull()
  })

  it('a new client identity aborts the old read and ignores its late answer', async () => {
    const oldRead = deferred<unknown>()
    const newRead = deferred<unknown>()
    let oldSignal: AbortSignal | undefined
    const oldClient = makeClient(signal => { oldSignal = signal; return oldRead.promise })
    const newClient = makeClient(() => newRead.promise)
    const view = render(<ForestGrantsCard client={oldClient.client} workspaceKey="w" />)
    await flush()
    expect(oldClient.load).toHaveBeenCalledTimes(1)

    view.rerender(<ForestGrantsCard client={newClient.client} workspaceKey="w" />)
    await flush()
    expect(oldSignal?.aborted).toBe(true)
    expect(newClient.load).toHaveBeenCalledTimes(1)

    // The old read answers late: it must not reach the screen.
    await act(async () => { oldRead.resolve(statusOf([rawGrant({ agentId: 'stale', agentName: 'Stale' })])) })
    expect(view.container.querySelector('li[data-grant-agent="stale"]')).toBeNull()
    expect(region().getAttribute('aria-busy')).toBe('true')

    await act(async () => { newRead.resolve(statusOf([rawGrant({ agentId: 'fresh', agentName: 'Fresh' })])) })
    expect(row(view.container, 'fresh')).toBeTruthy()
    expect(view.container.querySelector('li[data-grant-agent="stale"]')).toBeNull()
  })

  it('shows a generic error with retry on a failed load and never the rejection text; retry reads again', async () => {
    const { client, load } = makeClient(vi.fn()
      .mockRejectedValueOnce(new Error('SQLITE_ERROR: no such table: forest_read_grants at /Users/hyungchul/Library token=ya29.SECRET'))
      .mockResolvedValueOnce(statusOf([rawGrant()])))
    render(<ForestGrantsCard client={client} />)
    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toBe('Memory Forest access could not be loaded.')
    const text = document.body.textContent ?? ''
    expect(text).not.toContain('SECRET')
    expect(text).not.toContain('SQLITE')
    expect(text).not.toContain('/Users/')
    expect(load).toHaveBeenCalledTimes(1)

    fireEvent.click(button('Try again'))
    expect(await screen.findByText('Pickle (pickle)')).toBeTruthy()
    expect(load).toHaveBeenCalledTimes(2)
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('treats an answer without a readable grants list as a failed load', async () => {
    const { client } = makeClient(async () => ({ grants: 'not-a-list', prompts: [] }))
    render(<ForestGrantsCard client={client} />)
    expect((await screen.findByRole('alert')).textContent).toBe('Memory Forest access could not be loaded.')
    expect(screen.queryByRole('list')).toBeNull()
  })

  it('a failed refresh keeps the last loaded list and offers a retry', async () => {
    const { client, load } = makeClient(vi.fn()
      .mockResolvedValueOnce(statusOf([rawGrant()]))
      .mockRejectedValueOnce(new Error('boom'))
      .mockResolvedValueOnce(statusOf([rawGrant(), rawGrant({ agentId: 'muse', agentName: 'Muse' })])))
    const view = render(<ForestGrantsCard client={client} />)
    expect(await screen.findByText('Pickle (pickle)')).toBeTruthy()

    fireEvent.click(button('Refresh'))
    expect((await screen.findByRole('alert')).textContent).toBe('Memory Forest access could not be refreshed. The last loaded list is shown, marked as not verified; changes are disabled until it is refreshed.')
    expect(row(view.container, 'pickle')).toBeTruthy()
    expect(view.container.querySelector('li[data-grant-agent="muse"]')).toBeNull()
    // The last loaded list is not presented as current, and every change is disabled until a fresh read succeeds.
    expect(screen.getByText('1 of 1 agents could read when the list was last loaded. This is not verified now, so changes are disabled until it is refreshed.')).toBeTruthy()
    expect(screen.queryByText('1 of 1 agents can read Memory Forest now. Every other agent is denied.')).toBeNull()
    expect(button('Revoke access…', row(view.container, 'pickle')).disabled).toBe(true)
    expect(button('Change access…', row(view.container, 'pickle')).disabled).toBe(true)
    expect(button('Allow an agent…').disabled).toBe(true)

    fireEvent.click(button('Try again'))
    await waitFor(() => expect(view.container.querySelector('li[data-grant-agent="muse"]')).not.toBeNull())
    expect(screen.queryByRole('alert')).toBeNull()
    expect(load).toHaveBeenCalledTimes(3)
    expect(await screen.findByText('2 of 2 agents can read Memory Forest now. Every other agent is denied.')).toBeTruthy()
    expect(button('Revoke access…', row(view.container, 'pickle')).disabled).toBe(false)
  })
})

describe('ForestGrantsCard — reading a grants answer (fail closed)', () => {
  it('keeps only typed fields, drops invalid rows and duplicate agents, withholds unsafe names and ids', () => {
    const parsed = parseForestGrantsStatus({
      grants: [
        { ...rawGrant(), token: 'ya29.SECRET', homeDir: '/Users/hyungchul/private', error: 'SQLITE /Users/hyungchul/db' },
        rawGrant({ agentId: 'muse', agentName: '/Users/hyungchul/secret', scope: { kind: 'folders', folders: ['02-ltm', '02-ltm', 'bad/../x', '/abs', 'a*b', 'a\\b'] } }),
        rawGrant({ agentId: 'ghp_ABCDEFGH12345678' }),
        rawGrant({ agentId: '/Users/hyungchul/agent' }),
        rawGrant({ agentId: 'bad-mode', mode: 'write' }),
        rawGrant({ agentId: 'bad-time', createdAt: 'not-a-time' }),
        rawGrant({ agentId: 'bad-scope', scope: { kind: 'everything' } }),
        rawGrant({ agentId: 'pickle', agentName: 'Pickle again' }),
      ],
      prompts: [rawPrompt(), rawPrompt({ agentId: 'ghp_ABCDEFGH12345678' }), rawPrompt({ agentId: 'muse', state: 'weird' }), rawPrompt({ agentId: 'other', agentName: 'Other', state: 'declined', declinedAt: '2026-12-29T09:30:00.000Z' })],
      secret: 'top-secret',
    })
    expect(parsed).toBeDefined()
    // The duplicate 'pickle' rows are ambiguous, so both are dropped; only the one clean agent remains.
    expect(parsed!.grants.map(grant => grant.agentId)).toEqual(['muse'])
    expect(parsed!.incomplete).toBe(true)
    expect(parsed!.grants[0]).not.toHaveProperty('token')
    expect(parsed!.grants[0]).not.toHaveProperty('homeDir')
    expect(parsed!.grants[0]).not.toHaveProperty('error')
    expect(parsed!.grants[0].scope).toEqual({ kind: 'folders', folders: ['02-ltm'] })
    expect(parsed!.grants[0].agentName).toBeUndefined()
    expect(parsed!.prompts.map(prompt => prompt.agentId)).toEqual(['muse', 'other'])
    const serialized = JSON.stringify(parsed)
    expect(serialized).not.toContain('SECRET')
    expect(serialized).not.toContain('/Users/')
    expect(serialized).not.toContain('SQLITE')
    expect(serialized).not.toContain('ghp_')
    expect(serialized).not.toContain('top-secret')
  })

  it('accepts empty lists and null optional fields, and refuses a malformed answer', () => {
    expect(parseForestGrantsStatus({ grants: [] })).toEqual({ grants: [], prompts: [], incomplete: false })
    expect(parseForestGrantsStatus({ grants: [rawGrant()] })).toEqual({ grants: [expect.objectContaining({ agentId: 'pickle' })], prompts: [], incomplete: false })
    expect(parseForestGrantsStatus({
      grants: [rawGrant({ agentName: null, expiresAt: null, revokedAt: null, scope: { kind: 'tags', tags: ['#Project', 'project', 'idea'] } })],
      prompts: [rawPrompt({ agentName: null, declinedAt: null })],
    })!.grants[0]).toMatchObject({ agentId: 'pickle', scope: { kind: 'tags', tags: ['Project', 'idea'] } })
    expect(parseForestGrantsStatus(null)).toBeUndefined()
    expect(parseForestGrantsStatus({})).toBeUndefined()
    expect(parseForestGrantsStatus({ grants: [], prompts: 'nope' })).toBeUndefined()
  })

  it('marks a list incomplete when a row is invalid, unsafe or a duplicate agent (duplicates are all dropped)', () => {
    expect(parseForestGrantsStatus({ grants: [rawGrant({ agentId: 'muse', mode: 'write' })], prompts: [] })).toEqual({ grants: [], prompts: [], incomplete: true })
    expect(parseForestGrantsStatus({ grants: [rawGrant({ agentId: 'ghp_ABCDEFGH12345678' })], prompts: [] })).toEqual({ grants: [], prompts: [], incomplete: true })
    expect(parseForestGrantsStatus({
      grants: [rawGrant({ scope: { kind: 'all' } }), rawGrant({ scope: { kind: 'folders', folders: ['02-ltm'] } })],
      prompts: [rawPrompt(), rawPrompt()],
    })).toEqual({ grants: [], prompts: [], incomplete: true })
  })

  it('compares scopes and checks write answers against the confirmed outcome', () => {
    expect(sameForestGrantScope({ kind: 'folders', folders: ['B', 'a'] }, { kind: 'folders', folders: ['a', 'b'] })).toBe(true)
    expect(sameForestGrantScope({ kind: 'folders', folders: ['a'] }, { kind: 'tags', tags: ['a'] })).toBe(false)
    expect(sameForestGrantScope({ kind: 'all' }, { kind: 'all' })).toBe(true)
    const status = parseForestGrantsStatus({
      grants: [rawGrant({ agentId: 'muse', agentName: 'Muse', scope: { kind: 'folders', folders: ['a', 'b'] }, mode: 'propose', expiresAt: '2027-01-01T00:00:00.000Z' })],
      prompts: [],
    }) as ForestGrantsStatusView
    const request: ForestGrantRequest = { scope: { kind: 'folders', folders: ['b', 'a'] }, mode: 'propose', agentName: 'Muse', expiresAt: '2027-01-01T00:00:00.000Z' }
    expect(grantAnswerMatches(status, 'muse', request)).toBe(true)
    // Another scope, mode, expiry, name or a missing/revoked/switched-off grant is not the confirmed outcome.
    expect(grantAnswerMatches(status, 'muse', { ...request, scope: { kind: 'all' } })).toBe(false)
    expect(grantAnswerMatches(status, 'muse', { ...request, mode: 'read-only' })).toBe(false)
    expect(grantAnswerMatches(status, 'muse', { ...request, expiresAt: '2027-01-02T00:00:00.000Z' })).toBe(false)
    expect(grantAnswerMatches(status, 'muse', { ...request, agentName: 'Other' })).toBe(false)
    expect(grantAnswerMatches(status, 'pickle', request)).toBe(false)
    expect(grantAnswerMatches({ ...status, incomplete: true }, 'muse', request)).toBe(false)
    expect(grantAnswerMatches(parseForestGrantsStatus({ grants: [rawGrant({ agentId: 'muse', enabled: false, scope: { kind: 'all' }, mode: 'read-only' })], prompts: [] }) as ForestGrantsStatusView, 'muse', { scope: { kind: 'all' }, mode: 'read-only' })).toBe(false)
    expect(revokeAnswerMatches(status, 'muse')).toBe(false)
    const revoked = parseForestGrantsStatus({ grants: [rawGrant({ agentId: 'muse', enabled: false, revokedAt: '2026-12-30T01:00:00.000Z' })], prompts: [] }) as ForestGrantsStatusView
    expect(revokeAnswerMatches(revoked, 'muse')).toBe(true)
    expect(revokeAnswerMatches(revoked, 'pickle')).toBe(false)
    expect(revokeAnswerMatches({ ...revoked, incomplete: true }, 'muse')).toBe(false)
  })

  it('forestGrantState follows the daemon order: revoked, switched off, expired, active', () => {
    const now = Date.parse('2026-12-30T00:00:00.000Z')
    expect(forestGrantState({ enabled: false, revokedAt: '2026-12-29T00:00:00.000Z', expiresAt: '2026-12-01T00:00:00.000Z' }, now)).toBe('revoked')
    expect(forestGrantState({ enabled: false, expiresAt: '2026-12-01T00:00:00.000Z' }, now)).toBe('disabled')
    expect(forestGrantState({ enabled: true, expiresAt: '2026-12-29T23:59:59.000Z' }, now)).toBe('expired')
    expect(forestGrantState({ enabled: true, expiresAt: '2026-12-30T00:00:00.000Z' }, now)).toBe('expired')
    expect(forestGrantState({ enabled: true, expiresAt: '2027-01-01T00:00:00.000Z' }, now)).toBe('active')
    expect(forestGrantState({ enabled: true }, now)).toBe('active')
  })

  it('agentLabel shows the name with the id, or the id alone', () => {
    expect(agentLabel({ agentId: 'pickle', agentName: 'Pickle' })).toBe('Pickle (pickle)')
    expect(agentLabel({ agentId: 'pickle' })).toBe('pickle')
  })
})

describe('buildForestGrantRequest — exact request schema validation', () => {
  const now = new Date(2026, 11, 30, 12, 0, 0, 0).getTime()
  const base: ForestGrantFormInput = { agentId: '  muse  ', agentName: '  Muse  ', scopeKind: 'all', mode: 'read-only', expiresDate: '' }

  it('builds the PUT body for an all-pages read-only grant, trimming the id and name', () => {
    expect(buildForestGrantRequest(base, now)).toEqual({
      ok: true,
      agentId: 'muse',
      request: { scope: { kind: 'all' }, mode: 'read-only', agentName: 'Muse' },
    })
  })

  it('omits a blank agent name and the expiry when none is chosen', () => {
    const built = buildForestGrantRequest({ agentId: 'muse', agentName: '   ', scopeKind: 'all', mode: 'propose', expiresDate: '' }, now)
    expect(built).toEqual({ ok: true, agentId: 'muse', request: { scope: { kind: 'all' }, mode: 'propose' } })
  })

  it('cleans folders and tags: trims lines, drops blanks, removes a leading hash and de-duplicates without case', () => {
    expect(buildForestGrantRequest({ agentId: 'pickle', scopeKind: 'folders', scopeValues: ' 02-ltm \n03-mtm/projects\n02-LTM\n\n', mode: 'read-only' }, now)).toEqual({
      ok: true,
      agentId: 'pickle',
      request: { scope: { kind: 'folders', folders: ['02-ltm', '03-mtm/projects'] }, mode: 'read-only' },
    })
    expect(buildForestGrantRequest({ agentId: 'pickle', scopeKind: 'tags', scopeValues: '#project\nIdea\nproject\n', mode: 'read-only' }, now)).toEqual({
      ok: true,
      agentId: 'pickle',
      request: { scope: { kind: 'tags', tags: ['project', 'Idea'] }, mode: 'read-only' },
    })
  })

  it('sends a chosen expiry date as the end of that local day', () => {
    const built = buildForestGrantRequest({ ...base, expiresDate: '2026-12-31' }, now)
    expect(built.ok).toBe(true)
    if (!built.ok) return
    expect(built.request.expiresAt).toBe(new Date(2026, 11, 31, 23, 59, 59, 999).toISOString())
    expect(localDateValue(built.request.expiresAt!)).toBe('2026-12-31')
  })

  it('refuses an invalid agent id or name', () => {
    expect(buildForestGrantRequest({ ...base, agentId: '   ' }, now)).toEqual({ ok: false, error: 'agentId' })
    expect(buildForestGrantRequest({ ...base, agentId: 'a\u0000b' }, now)).toEqual({ ok: false, error: 'agentId' })
    expect(buildForestGrantRequest({ ...base, agentId: 'x'.repeat(201) }, now)).toEqual({ ok: false, error: 'agentId' })
    expect(buildForestGrantRequest({ ...base, agentName: 'x'.repeat(201) }, now)).toEqual({ ok: false, error: 'agentName' })
    expect(buildForestGrantRequest({ ...base, agentName: 'bad\u0007name' }, now)).toEqual({ ok: false, error: 'agentName' })
  })

  it('refuses an empty, unsafe, over-long or oversized scope', () => {
    expect(buildForestGrantRequest({ agentId: 'muse', scopeKind: 'folders', scopeValues: '\n  \n', mode: 'read-only' }, now)).toEqual({ ok: false, error: 'foldersEmpty' })
    expect(buildForestGrantRequest({ agentId: 'muse', scopeKind: 'tags', scopeValues: '', mode: 'read-only' }, now)).toEqual({ ok: false, error: 'tagsEmpty' })
    for (const bad of ['/abs', 'a/', 'a//b', 'a\\b', 'a*b', 'a?b', '../x', 'a/../b', 'a/./b', '02-ltm/.solum-meta', 'a%2F..', 'a%5Cb']) {
      expect(buildForestGrantRequest({ agentId: 'muse', scopeKind: 'folders', scopeValues: `02-ltm\n${bad}`, mode: 'read-only' }, now), bad).toEqual({ ok: false, error: 'folderValue' })
    }
    for (const bad of ['#', 'x'.repeat(101), 'bad\u0001tag']) {
      expect(buildForestGrantRequest({ agentId: 'muse', scopeKind: 'tags', scopeValues: `project\n${bad}`, mode: 'read-only' }, now), bad).toEqual({ ok: false, error: 'tagValue' })
    }
    const many = Array.from({ length: 201 }, (_, index) => `f${index}`).join('\n')
    expect(buildForestGrantRequest({ agentId: 'muse', scopeKind: 'folders', scopeValues: many, mode: 'read-only' }, now)).toEqual({ ok: false, error: 'scopeTooMany' })
  })

  it('refuses an unchosen or unknown scope kind or mode', () => {
    expect(buildForestGrantRequest({ ...base, scopeKind: '' }, now)).toEqual({ ok: false, error: 'scopeKind' })
    expect(buildForestGrantRequest({ ...base, scopeKind: 'everything' as never }, now)).toEqual({ ok: false, error: 'scopeKind' })
    expect(buildForestGrantRequest({ ...base, mode: 'write' as never }, now)).toEqual({ ok: false, error: 'mode' })
  })

  it('refuses a malformed or already-passed expiry date', () => {
    expect(buildForestGrantRequest({ ...base, expiresDate: '31-12-2026' }, now)).toEqual({ ok: false, error: 'expiry' })
    expect(buildForestGrantRequest({ ...base, expiresDate: '2026-02-31' }, now)).toEqual({ ok: false, error: 'expiry' })
    expect(buildForestGrantRequest({ ...base, expiresDate: '2020-01-01' }, now)).toEqual({ ok: false, error: 'expiry' })
    expect(buildForestGrantRequest({ ...base, expiresDate: '2026-12-30' }, new Date(2026, 11, 31, 0, 0, 1).getTime())).toEqual({ ok: false, error: 'expiry' })
  })

  it('cleanFolderScopeValue and cleanTagScopeValue match the core limits', () => {
    expect(cleanFolderScopeValue('02-ltm/projects')).toBe('02-ltm/projects')
    expect(cleanFolderScopeValue('f'.repeat(301))).toBeUndefined()
    expect(cleanTagScopeValue('#  idea ')).toBe('idea')
    expect(cleanTagScopeValue('tag'.repeat(34))).toBeUndefined()
  })
})

describe('ForestGrantsCard — list and states', () => {
  const mixed = () => statusOf([
    rawGrant({ agentId: 'pickle', agentName: 'Pickle' }),
    rawGrant({ agentId: 'muse', agentName: 'Muse', enabled: false, scope: { kind: 'folders', folders: ['02-ltm', '03-mtm'] }, mode: 'propose' }),
    rawGrant({ agentId: 'claude', agentName: 'Claude', enabled: true, scope: { kind: 'tags', tags: ['project', 'idea'] }, expiresAt: '2020-01-01T00:00:00.000Z' }),
    rawGrant({ agentId: 'other', agentName: undefined, enabled: false, revokedAt: '2026-12-29T12:00:00.000Z' }),
  ])

  it('shows each grant with its state, scope, mode and expiry, and says how many agents can read now', async () => {
    const { client } = makeClient(async () => mixed())
    const view = render(<ForestGrantsCard client={client} />)
    expect(await screen.findByText('1 of 4 agents can read Memory Forest now. Every other agent is denied.')).toBeTruthy()
    const card = region()
    expect(card.querySelector('p.muted')?.textContent).toContain('only after you allow it here')

    const pickle = row(view.container, 'pickle')
    expect(pickle.getAttribute('data-grant-state')).toBe('active')
    expect(within(pickle).getByRole('heading', { name: 'Pickle (pickle)' })).toBeTruthy()
    expect(within(pickle).getByText('Can read')).toBeTruthy()
    expect(within(pickle).getByText('All pages')).toBeTruthy()
    expect(within(pickle).getByText('Read only')).toBeTruthy()
    expect(within(pickle).getByText('No expiry')).toBeTruthy()
    expect(button('Revoke access…', pickle).disabled).toBe(false)
    expect(button('Change access…', pickle).disabled).toBe(false)

    const muse = row(view.container, 'muse')
    expect(muse.getAttribute('data-grant-state')).toBe('disabled')
    expect(within(muse).getByText('Switched off')).toBeTruthy()
    expect(within(muse).getByText('Folders: 02-ltm, 03-mtm')).toBeTruthy()
    expect(within(muse).getByText('Read and propose changes')).toBeTruthy()
    expect(within(muse).getByText('Switched off. The agent reads nothing until you switch it on again. What you have chosen for it stays.')).toBeTruthy()

    const claude = row(view.container, 'claude')
    expect(claude.getAttribute('data-grant-state')).toBe('expired')
    expect(within(claude).getByText('Expired')).toBeTruthy()
    expect(within(claude).getByText('Tags: project, idea')).toBeTruthy()
    expect(within(claude).getByText('The permission expired. The agent’s next read is refused until you allow it again.')).toBeTruthy()

    const other = row(view.container, 'other')
    expect(other.getAttribute('data-grant-state')).toBe('revoked')
    expect(within(other).getByRole('heading', { name: 'other' })).toBeTruthy()
    expect(within(other).getByText('Revoked')).toBeTruthy()
    expect(within(other).getByText('Revoked for good. Allowing the agent again needs a new explicit grant.')).toBeTruthy()
    expect(within(other).queryByRole('button', { name: 'Revoke access…' })).toBeNull()
    expect(button('Change access…', other).disabled).toBe(false)
  })

  it('summarizes a long scope after twelve values', async () => {
    const folders = Array.from({ length: 15 }, (_, index) => `f${String(index + 1).padStart(2, '0')}`)
    const { client } = makeClient(async () => statusOf([rawGrant({ scope: { kind: 'folders', folders } })]))
    const view = render(<ForestGrantsCard client={client} />)
    expect(await screen.findByText(`Folders: ${folders.slice(0, 12).join(', ')}, +3 more`)).toBeTruthy()
    expect(view.container.querySelector('li[data-grant-agent="pickle"]')).toBeTruthy()
  })

  it('shows the empty state: every agent is denied and the card offers to allow one', async () => {
    const { client } = makeClient(async () => statusOf([], []))
    render(<ForestGrantsCard client={client} />)
    expect(await screen.findByRole('heading', { name: 'No agent has Memory Forest access' })).toBeTruthy()
    expect(screen.getByText('When an agent asks for access, or you allow one here, its permission is listed. Until then every agent is denied.')).toBeTruthy()
    expect(screen.getByText('No agent can read Memory Forest right now. Every agent is denied.')).toBeTruthy()
    expect(screen.getAllByRole('button', { name: 'Allow an agent…' })).toHaveLength(1)
  })

  it('lists agents asking for access (asked and declined) and opens an allow form prefilled for that agent', async () => {
    const { client, grant } = makeClient(async () => statusOf([], [
      rawPrompt(),
      rawPrompt({ agentId: 'other', agentName: 'Other', state: 'declined', declinedAt: '2026-12-29T09:30:00.000Z' }),
    ]), async () => statusOf([rawGrant({ agentId: 'muse', agentName: 'Muse' })], []))
    const view = render(<ForestGrantsCard client={client} />)
    const section = await screen.findByRole('region', { name: 'Agents asking for access' })
    const asked = promptRow(section, 'muse')
    expect(within(asked).getByRole('heading', { name: 'Muse (muse)' })).toBeTruthy()
    expect(within(asked).getByText('Waits for your answer')).toBeTruthy()
    expect(within(asked).getByText('It wants to read your memory. Until you allow it, it reads nothing.')).toBeTruthy()
    const declined = promptRow(section, 'other')
    expect(within(declined).getAllByText('Declined').length).toBe(2)
    expect(within(declined).getByText('You said no. It reads nothing, and Solum does not ask you about it again.')).toBeTruthy()

    fireEvent.click(button('Allow… Muse (muse)', asked))
    expect(screen.getByRole('form', { name: 'Allow an agent' })).toBeTruthy()
    const agentId = screen.getByLabelText(/^Agent id$/) as HTMLInputElement
    expect(agentId.value).toBe('muse')
    expect(agentId.readOnly).toBe(true)
    expect((screen.getByLabelText(/^Agent name/) as HTMLInputElement).value).toBe('Muse')
    // No scope is preselected for a first-time allow, not even all pages: the owner chooses explicitly.
    for (const name of ['All Memory Forest pages', 'Only these folders', 'Only pages with these tags']) {
      expect(screen.getByRole('radio', { name }).getAttribute('aria-checked')).toBe('false')
    }
    fireEvent.click(button('Review access…'))
    expect((await screen.findByRole('alert')).textContent).toBe('Choose what the agent may read: all pages, layers, folders or tags.')
    expect(screen.queryByRole('group', { name: 'Confirm the Memory Forest access' })).toBeNull()
    expect(grant).not.toHaveBeenCalled()

    // Even a prefilled allow goes through the confirmation; the daemon is called only on confirm.
    fireEvent.click(screen.getByRole('radio', { name: 'All Memory Forest pages' }))
    fireEvent.click(button('Review access…'))
    const confirm = screen.getByRole('group', { name: 'Confirm the Memory Forest access' })
    expect(within(confirm).getByText('Allow Muse (muse) to read Memory Forest?')).toBeTruthy()
    expect(within(confirm).getByText('All pages')).toBeTruthy()
    expect(within(confirm).getByText('Read only')).toBeTruthy()
    expect(grant).not.toHaveBeenCalled()

    fireEvent.click(button('Allow access', confirm))
    await waitFor(() => expect(grant).toHaveBeenCalledTimes(1))
    expect(grant).toHaveBeenCalledWith('muse', { scope: { kind: 'all' }, mode: 'read-only', agentName: 'Muse' })
    expect(await screen.findByText('Access saved. The agent can read the chosen scope from its next request.')).toBeTruthy()
    expect(screen.queryByRole('form')).toBeNull()
    expect(row(view.container, 'muse')).toBeTruthy()
  })
})

describe('ForestGrantsCard — a no', () => {
  it('is one press, sends the agent once, and counts as saved only when the answer shows it', async () => {
    const no = () => rawPrompt({ state: 'declined', declinedAt: '2026-12-29T09:30:00.000Z' })
    const { client, grant, decline } = makeClient(async () => statusOf([], [rawPrompt()]), undefined, undefined, async () => statusOf([], [no()]))
    const view = render(<ForestGrantsCard client={client} />)
    await screen.findByText('Waits for your answer')
    fireEvent.click(button('Do not allow: Muse (muse)'))
    expect((await screen.findByText('Declined. The agent reads nothing, and Solum does not ask you about it again.')).getAttribute('role')).toBe('status')
    expect(decline.mock.calls).toEqual([['muse']]); expect(grant).not.toHaveBeenCalled()
    expect(promptRow(view.container, 'muse').getAttribute('data-prompt-state')).toBe('declined')
    expect(within(promptRow(view.container, 'muse')).queryByRole('button', { name: /^Do not allow/ })).toBeNull()

    cleanup()
    const unsure = makeClient(async () => statusOf([], [rawPrompt()]), undefined, undefined, async () => statusOf([rawGrant({ agentId: 'muse' })], [no()]))
    render(<ForestGrantsCard client={unsure.client} />)
    await screen.findByText('Waits for your answer')
    fireEvent.click(button('Do not allow: Muse (muse)'))
    expect((await screen.findByRole('alert')).textContent).toContain('The outcome is unconfirmed')
  })
})

describe('ForestGrantsCard — allowing and changing access', () => {
  it('validates the form, shows a field error and never opens the confirmation or calls the daemon', async () => {
    const { client, grant } = makeClient(async () => statusOf([], []))
    render(<ForestGrantsCard client={client} />)
    fireEvent.click(await screen.findByRole('button', { name: 'Allow an agent…' }))
    fireEvent.change(screen.getByLabelText(/^Agent id$/), { target: { value: 'muse' } })
    // No scope chosen yet: nothing is preselected and the form refuses to continue.
    fireEvent.click(button('Review access…'))
    expect((await screen.findByRole('alert')).textContent).toBe('Choose what the agent may read: all pages, layers, folders or tags.')
    fireEvent.click(screen.getByRole('radio', { name: 'Only these folders' }))
    fireEvent.click(button('Review access…'))
    expect((await screen.findByRole('alert')).textContent).toBe('Add at least one folder.')
    expect(screen.queryByRole('group', { name: 'Confirm the Memory Forest access' })).toBeNull()

    fireEvent.change(screen.getByLabelText(/^Folders/), { target: { value: '02-ltm\na*b' } })
    fireEvent.click(button('Review access…'))
    expect((await screen.findByRole('alert')).textContent).toContain('Each folder must be a relative path')
    expect(screen.queryByRole('group', { name: 'Confirm the Memory Forest access' })).toBeNull()
    expect(grant).not.toHaveBeenCalled()
  })

  it('allows a new agent only after a confirmation showing the exact request, and disables every change while pending', async () => {
    const pending = deferred<unknown>()
    const { client, grant } = makeClient(async () => statusOf([], []), () => pending.promise)
    render(<ForestGrantsCard client={client} />)
    fireEvent.click(await screen.findByRole('button', { name: 'Allow an agent…' }))
    fireEvent.change(screen.getByLabelText(/^Agent id$/), { target: { value: 'muse' } })
    fireEvent.change(screen.getByLabelText(/^Agent name/), { target: { value: 'Muse' } })
    fireEvent.click(screen.getByRole('radio', { name: 'Only these folders' }))
    fireEvent.change(screen.getByLabelText(/^Folders/), { target: { value: '02-ltm\n03-mtm/projects' } })
    fireEvent.click(screen.getByRole('radio', { name: 'Read and propose changes' }))
    expect(screen.getByText('A proposed change is never written directly. It waits for your approval in Memory.')).toBeTruthy()

    fireEvent.click(button('Review access…'))
    const confirm = screen.getByRole('group', { name: 'Confirm the Memory Forest access' })
    expect(within(confirm).getByText('Allow Muse (muse) to read Memory Forest?')).toBeTruthy()
    expect(within(confirm).getByText('Muse (muse)')).toBeTruthy()
    expect(within(confirm).getByText('Folders: 02-ltm, 03-mtm/projects')).toBeTruthy()
    expect(within(confirm).getByText('Read and propose changes')).toBeTruthy()
    expect(within(confirm).getByText('No expiry')).toBeTruthy()
    expect(grant).not.toHaveBeenCalled()

    fireEvent.click(button('Allow access', confirm))
    await waitFor(() => expect(grant).toHaveBeenCalledTimes(1))
    expect(grant).toHaveBeenCalledWith('muse', {
      scope: { kind: 'folders', folders: ['02-ltm', '03-mtm/projects'] },
      mode: 'propose',
      agentName: 'Muse',
    })
    // The write is serialized: nothing can be changed or refreshed while it is pending.
    expect(region().getAttribute('aria-busy')).toBe('true')
    expect(region().getAttribute('data-pending')).toBe('grant')
    expect(button('Allow access', confirm).disabled).toBe(true)
    expect(button('Cancel', confirm).disabled).toBe(true)
    expect(button('Refresh').disabled).toBe(true)

    await act(async () => { pending.resolve(statusOf([rawGrant({ agentId: 'muse', agentName: 'Muse', scope: { kind: 'folders', folders: ['02-ltm', '03-mtm/projects'] }, mode: 'propose' })])) })
    expect(await screen.findByText('Access saved. The agent can read the chosen scope from its next request.')).toBeTruthy()
    expect(region().getAttribute('aria-busy')).toBe('false')
    expect(screen.queryByRole('form')).toBeNull()
  })

  it('changing access prefills the current scope and mode, stays on the same agent id, warns what it replaces and sends the new request', async () => {
    const expiryIso = new Date(2028, 0, 15, 12, 0, 0, 0).toISOString()
    const expiryEnd = new Date(2028, 0, 15, 23, 59, 59, 999).toISOString()
    const existing = rawGrant({
      agentId: 'muse', agentName: 'Muse', scope: { kind: 'folders', folders: ['02-ltm'] }, mode: 'read-only',
      expiresAt: expiryIso,
    })
    const { client, grant } = makeClient(async () => statusOf([existing]), async () => statusOf([rawGrant({ ...existing, scope: { kind: 'folders', folders: ['03-mtm', '02-ltm'] }, expiresAt: expiryEnd })], []))
    const view = render(<ForestGrantsCard client={client} />)
    await screen.findByText('Muse (muse)')

    fireEvent.click(button('Change access…', row(view.container, 'muse')))
    expect(screen.getByRole('form', { name: 'Change access for Muse (muse)' })).toBeTruthy()
    const agentId = screen.getByLabelText(/^Agent id$/) as HTMLInputElement
    expect(agentId.value).toBe('muse')
    expect(agentId.readOnly).toBe(true)
    expect((screen.getByLabelText(/^Folders/) as HTMLTextAreaElement).value).toBe('02-ltm')
    expect(screen.getByRole('radio', { name: 'Read only' }).getAttribute('aria-checked')).toBe('true')
    expect((screen.getByLabelText(/^Expires/) as HTMLInputElement).value).toBe(localDateValue(expiryIso))

    fireEvent.change(screen.getByLabelText(/^Folders/), { target: { value: '02-ltm\n03-mtm' } })
    fireEvent.click(button('Review access…'))
    const confirm = screen.getByRole('group', { name: 'Confirm the Memory Forest access' })
    expect(within(confirm).getByText('Change the Memory Forest access of Muse (muse)?')).toBeTruthy()
    expect(within(confirm).getByText('This replaces the permission the agent has now: Can read: Folders: 02-ltm, Read only. The new scope and mode apply from the next request.')).toBeTruthy()
    expect(within(confirm).getByText('Folders: 02-ltm, 03-mtm')).toBeTruthy()
    expect(within(confirm).getByText('Expires')).toBeTruthy()
    expect(grant).not.toHaveBeenCalled()

    fireEvent.click(button('Save new access', confirm))
    await waitFor(() => expect(grant).toHaveBeenCalledTimes(1))
    const [agent, request] = grant.mock.calls[0] as [string, ForestGrantRequest]
    expect(agent).toBe('muse')
    expect(request).toEqual({
      scope: { kind: 'folders', folders: ['02-ltm', '03-mtm'] },
      mode: 'read-only',
      agentName: 'Muse',
      expiresAt: new Date(2028, 0, 15, 23, 59, 59, 999).toISOString(),
    })
  })

  it('cancelling the confirmation returns to the form without sending anything, and closing the form clears it', async () => {
    const { client, grant } = makeClient(async () => statusOf([], []))
    render(<ForestGrantsCard client={client} />)
    fireEvent.click(await screen.findByRole('button', { name: 'Allow an agent…' }))
    fireEvent.change(screen.getByLabelText(/^Agent id$/), { target: { value: 'muse' } })
    fireEvent.click(screen.getByRole('radio', { name: 'All Memory Forest pages' }))
    fireEvent.click(button('Review access…'))
    expect(screen.getByRole('group', { name: 'Confirm the Memory Forest access' })).toBeTruthy()
    fireEvent.click(button('Cancel', screen.getByRole('group', { name: 'Confirm the Memory Forest access' })))
    expect(screen.queryByRole('group', { name: 'Confirm the Memory Forest access' })).toBeNull()
    expect((screen.getByLabelText(/^Agent id$/) as HTMLInputElement).value).toBe('muse')
    expect(grant).not.toHaveBeenCalled()

    fireEvent.click(button('Close'))
    expect(screen.queryByRole('form')).toBeNull()
    fireEvent.click(button('Allow an agent…'))
    expect((screen.getByLabelText(/^Agent id$/) as HTMLInputElement).value).toBe('')
    expect((screen.getByLabelText(/^Agent id$/) as HTMLInputElement).readOnly).toBe(false)
  })

  it('a write whose answer carries no readable status is not reported as done: it reads the list again and says so', async () => {
    const { client, load, revoke } = makeClient(vi.fn()
      .mockResolvedValueOnce(statusOf([rawGrant()]))
      .mockResolvedValueOnce(statusOf([rawGrant({ enabled: false, revokedAt: '2026-12-30T01:00:00.000Z' })]))
      .mockResolvedValue(statusOf([])),
      undefined,
      async () => ({ ok: true }))
    const view = render(<ForestGrantsCard client={client} />)
    await screen.findByText('Pickle (pickle)')
    fireEvent.click(button('Revoke access…', row(view.container, 'pickle')))
    fireEvent.click(button('Revoke access', row(view.container, 'pickle')))
    await waitFor(() => expect(revoke).toHaveBeenCalledTimes(1))
    expect(await screen.findByText('The outcome is unconfirmed: the answer did not show the change that was confirmed. The list was read again to show its current state.')).toBeTruthy()
    expect(screen.queryByText('Access revoked. The next read from this agent is refused.')).toBeNull()
    expect(load).toHaveBeenCalledTimes(2)
    expect(row(view.container, 'pickle').getAttribute('data-grant-state')).toBe('revoked')
  })
})

describe('ForestGrantsCard — revoke (two-step)', () => {
  const two = () => statusOf([
    rawGrant({ agentId: 'pickle', agentName: 'Pickle' }),
    rawGrant({ agentId: 'muse', agentName: 'Muse', scope: { kind: 'folders', folders: ['02-ltm'] } }),
  ])

  it('asks first in place, cancels without a request, and sends the agent id once on confirm', async () => {
    const pending = deferred<unknown>()
    const { client, revoke } = makeClient(async () => two(), undefined, () => pending.promise)
    const view = render(<ForestGrantsCard client={client} />)
    await screen.findByText('Pickle (pickle)')
    const pickle = row(view.container, 'pickle')
    const muse = row(view.container, 'muse')

    fireEvent.click(button('Revoke access…', pickle))
    const confirm = within(pickle).getByRole('group', { name: 'Revoke access' })
    expect(within(confirm).getByText('Revoke access for Pickle (pickle)?')).toBeTruthy()
    expect(within(confirm).getByText('The agent’s next read is refused at once. A revoked permission cannot be switched on again; allowing the agent again needs a new explicit grant.')).toBeTruthy()
    expect(within(pickle).queryByRole('button', { name: 'Revoke access…' })).toBeNull()
    expect(within(muse).queryByRole('group')).toBeNull()
    expect(revoke).not.toHaveBeenCalled()

    fireEvent.click(button('Cancel', confirm))
    expect(within(pickle).queryByRole('group')).toBeNull()
    expect(button('Revoke access…', pickle)).toBeTruthy()
    expect(revoke).not.toHaveBeenCalled()

    fireEvent.click(button('Revoke access…', pickle))
    fireEvent.click(button('Revoke access', within(pickle).getByRole('group', { name: 'Revoke access' })))
    await waitFor(() => expect(revoke).toHaveBeenCalledTimes(1))
    expect(revoke).toHaveBeenCalledWith('pickle')
    expect(region().getAttribute('aria-busy')).toBe('true')
    expect(region().getAttribute('data-pending')).toBe('revoke')
    expect(button('Revoke access', within(pickle).getByRole('group')).disabled).toBe(true)
    expect(button('Cancel', within(pickle).getByRole('group')).disabled).toBe(true)
    expect(button('Refresh').disabled).toBe(true)
    expect(button('Change access…', muse).disabled).toBe(true)

    await act(async () => {
      pending.resolve(statusOf([
        rawGrant({ agentId: 'pickle', agentName: 'Pickle', enabled: false, revokedAt: '2026-12-30T01:00:00.000Z' }),
        rawGrant({ agentId: 'muse', agentName: 'Muse', scope: { kind: 'folders', folders: ['02-ltm'] } }),
      ]))
    })
    expect(await screen.findByText('Access revoked. The next read from this agent is refused.')).toBeTruthy()
    expect(region().getAttribute('aria-busy')).toBe('false')
    expect(pickle.getAttribute('data-grant-state')).toBe('revoked')
    expect(within(pickle).queryByRole('button', { name: 'Revoke access…' })).toBeNull()
    expect(await screen.findByText('1 of 2 agents can read Memory Forest now. Every other agent is denied.')).toBeTruthy()
    expect(revoke).toHaveBeenCalledTimes(1)
  })

  it('a rejected revoke shows only a generic sentence, never the rejection text, and reads the list again', async () => {
    const { client, load, revoke } = makeClient(vi.fn()
      .mockResolvedValueOnce(two())
      .mockResolvedValueOnce(statusOf([rawGrant()])),
      undefined,
      async () => { throw new Error('SQLITE_ERROR: no such column at /Users/hyungchul/Library token=ya29.SECRET') })
    const view = render(<ForestGrantsCard client={client} />)
    await screen.findByText('Pickle (pickle)')
    fireEvent.click(button('Revoke access…', row(view.container, 'pickle')))
    fireEvent.click(button('Revoke access', row(view.container, 'pickle')))
    await waitFor(() => expect(revoke).toHaveBeenCalledTimes(1))
    expect((await screen.findByRole('alert')).textContent).toBe('The revoke outcome is unconfirmed: the reply was refused or lost. The list was read again to show its current state.')
    const text = document.body.textContent ?? ''
    expect(text).not.toContain('SECRET')
    expect(text).not.toContain('SQLITE')
    expect(text).not.toContain('/Users/')
    expect(load).toHaveBeenCalledTimes(2)
    expect(row(view.container, 'pickle').getAttribute('data-grant-state')).toBe('active')
    expect(within(row(view.container, 'pickle')).queryByRole('group')).toBeNull()
  })
})

describe('ForestGrantsCard — reads and writes serialized', () => {
  it('disables every change button while a refresh is loading and never lets a second read start during a pending write', async () => {
    const secondLoad = deferred<unknown>()
    const writePending = deferred<unknown>()
    const { client, load, revoke } = makeClient(vi.fn()
      .mockResolvedValueOnce(statusOf([rawGrant(), rawGrant({ agentId: 'muse', agentName: 'Muse' })], [rawPrompt({ agentId: 'other', agentName: 'Other' })]))
      .mockReturnValueOnce(secondLoad.promise)
      .mockResolvedValue(statusOf([rawGrant()])),
      undefined,
      () => writePending.promise)
    const view = render(<ForestGrantsCard client={client} />)
    await screen.findByText('Pickle (pickle)')
    const pickle = row(view.container, 'pickle')
    const muse = row(view.container, 'muse')
    expect(button('Revoke access…', pickle).disabled).toBe(false)

    fireEvent.click(button('Refresh'))
    await flush()
    expect(load).toHaveBeenCalledTimes(2)
    expect(region().getAttribute('aria-busy')).toBe('true')
    expect(region().getAttribute('data-pending')).toBe('none')
    for (const control of [
      button('Refresh'), button('Revoke access…', pickle), button('Change access…', pickle),
      button('Revoke access…', muse), button('Change access…', muse),
      button('Allow an agent…'), button('Allow… Other (other)', promptRow(view.container, 'other')),
    ]) {
      expect(control.disabled).toBe(true)
    }
    // Clicking a disabled change button does nothing and starts no write.
    fireEvent.click(button('Revoke access…', pickle))
    expect(within(pickle).queryByRole('group')).toBeNull()

    await act(async () => { secondLoad.resolve(statusOf([rawGrant()])) })
    expect(button('Revoke access…', pickle).disabled).toBe(false)

    // While a write is pending, Refresh is disabled and clicking it starts no read.
    fireEvent.click(button('Revoke access…', pickle))
    fireEvent.click(button('Revoke access', within(pickle).getByRole('group', { name: 'Revoke access' })))
    await waitFor(() => expect(revoke).toHaveBeenCalledTimes(1))
    expect(region().getAttribute('data-pending')).toBe('revoke')
    expect(button('Refresh').disabled).toBe(true)
    expect(button('Change access…', muse).disabled).toBe(true)
    expect(button('Revoke access…', muse).disabled).toBe(true)
    fireEvent.click(button('Refresh'))
    expect(load).toHaveBeenCalledTimes(2)
    await act(async () => { writePending.resolve(statusOf([rawGrant({ enabled: false, revokedAt: '2026-12-30T01:00:00.000Z' })])) })
    expect(region().getAttribute('data-pending')).toBe('none')
  })
})

describe('ForestGrantsCard — sensitive data never reaches the DOM', () => {
  it('keeps extra keys, credential-like names and private paths out of the card', async () => {
    const { client } = makeClient(async () => ({
      grants: [
        {
          ...rawGrant({ agentId: 'pickle', agentName: 'Pickle' }),
          token: 'ya29.EXTRA-SECRET-TOKEN', homeDir: '/Users/hyungchul/Library/Application Support/Solum', sql: 'SELECT * FROM secrets',
        },
        rawGrant({ agentId: 'muse', agentName: 'ghp_ABCDEFGH1234567890' }),
        rawGrant({ agentId: '/Users/hyungchul/agent-dir', agentName: 'Private' }),
      ],
      prompts: [
        rawPrompt({ agentId: 'claude', agentName: '/Users/hyungchul/Desktop/private' }),
        rawPrompt({ agentId: 'other', agentName: 'sk-ABCDEFGH12345678', state: 'declined' }),
      ],
      error: 'internal error at /Users/hyungchul/.solum/token=ya29.SECRET',
    }))
    const view = render(<ForestGrantsCard client={client} />)
    await screen.findByText('Pickle (pickle)')

    // The name is withheld: the id alone is shown.
    const muse = row(view.container, 'muse')
    expect(within(muse).getByRole('heading', { name: 'muse' })).toBeTruthy()
    // A row whose id itself looks like a private path is not shown and cannot be acted on.
    expect(view.container.querySelector('li[data-grant-agent="/Users/hyungchul/agent-dir"]')).toBeNull()
    const claude = promptRow(view.container, 'claude')
    expect(within(claude).getByRole('heading', { name: 'claude' })).toBeTruthy()
    const other = promptRow(view.container, 'other')
    expect(within(other).getByRole('heading', { name: 'other' })).toBeTruthy()

    const text = document.body.textContent ?? ''
    const html = document.body.innerHTML
    for (const secret of ['EXTRA-SECRET-TOKEN', 'ya29.', '/Users/', 'ghp_', 'sk-ABCDEFGH', 'SELECT * FROM', 'Application Support', 'internal error', 'private']) {
      expect(text, secret).not.toContain(secret)
      expect(html, secret).not.toContain(secret)
    }
  })

  it('a rejected grant shows only a generic sentence and reads the list again', async () => {
    const { client, load, grant } = makeClient(vi.fn()
      .mockResolvedValueOnce(statusOf([], []))
      .mockResolvedValueOnce(statusOf([], [])),
      async () => { throw new Error('Invalid request at /Users/hyungchul/Library: token=ya29.SECRET') })
    render(<ForestGrantsCard client={client} />)
    fireEvent.click(await screen.findByRole('button', { name: 'Allow an agent…' }))
    fireEvent.change(screen.getByLabelText(/^Agent id$/), { target: { value: 'muse' } })
    fireEvent.click(screen.getByRole('radio', { name: 'All Memory Forest pages' }))
    fireEvent.click(button('Review access…'))
    fireEvent.click(button('Allow access', screen.getByRole('group', { name: 'Confirm the Memory Forest access' })))
    await waitFor(() => expect(grant).toHaveBeenCalledTimes(1))
    expect((await screen.findByRole('alert')).textContent).toBe('The save outcome is unconfirmed: the reply was refused or lost. The list was read again to show its current state.')
    const text = document.body.textContent ?? ''
    expect(text).not.toContain('SECRET')
    expect(text).not.toContain('/Users/')
    expect(load).toHaveBeenCalledTimes(2)
    // The form stays open with its fields for another try; only the confirmation closed.
    expect(screen.getByRole('form', { name: 'Allow an agent' })).toBeTruthy()
    expect(screen.queryByRole('group', { name: 'Confirm the Memory Forest access' })).toBeNull()
  })
})

describe('ForestGrantsCard — review fixes: exact confirmation, verified outcome, no false assurance', () => {
  it('lists every selected scope value in the save confirmation even when the row summary caps at twelve', async () => {
    const folders = Array.from({ length: 15 }, (_, index) => `f${String(index + 1).padStart(2, '0')}`)
    const { client, grant } = makeClient(async () => statusOf([]), async () => statusOf([rawGrant({ agentId: 'muse', agentName: 'Muse', scope: { kind: 'folders', folders } })]))
    render(<ForestGrantsCard client={client} />)
    fireEvent.click(await screen.findByRole('button', { name: 'Allow an agent…' }))
    fireEvent.change(screen.getByLabelText(/^Agent id$/), { target: { value: 'muse' } })
    fireEvent.change(screen.getByLabelText(/^Agent name/), { target: { value: 'Muse' } })
    fireEvent.click(screen.getByRole('radio', { name: 'Only these folders' }))
    fireEvent.change(screen.getByLabelText(/^Folders/), { target: { value: folders.join('\n') } })
    fireEvent.click(button('Review access…'))
    const confirm = screen.getByRole('group', { name: 'Confirm the Memory Forest access' })
    expect(within(confirm).getByText(`Folders: ${folders.join(', ')}`)).toBeTruthy()
    expect(within(confirm).queryByText(/more/)).toBeNull()
    fireEvent.click(button('Allow access', confirm))
    await waitFor(() => expect(grant).toHaveBeenCalledTimes(1))
    expect(grant).toHaveBeenCalledWith('muse', { scope: { kind: 'folders', folders }, mode: 'read-only', agentName: 'Muse' })
    // The list row after saving still summarizes the long scope.
    expect(await screen.findByText(`Folders: ${folders.slice(0, 12).join(', ')}, +3 more`)).toBeTruthy()
  })

  it('an incomplete list is shown as unverified, with every change disabled until a clean list is read', async () => {
    const partial = {
      grants: [rawGrant({ agentId: 'pickle', agentName: 'Pickle' }), rawGrant({ agentId: 'broken', mode: 'write' })],
      prompts: [rawPrompt({ agentId: 'muse', state: 'queued' })],
    }
    const { client, load, revoke } = makeClient(vi.fn()
      .mockResolvedValueOnce(partial)
      .mockResolvedValueOnce(statusOf([rawGrant({ agentId: 'pickle', agentName: 'Pickle' })])))
    const view = render(<ForestGrantsCard client={client} />)
    expect(await screen.findByText('The saved permissions could not be read completely, so who can read is not verified. Changes are disabled until the list is read again.')).toBeTruthy()
    expect(screen.getByRole('alert').textContent).toBe('Some saved permissions could not be read or are ambiguous, so they are not shown here. Nothing can be changed until the list is read again.')
    expect(screen.queryByText(/can read Memory Forest now/)).toBeNull()
    const pickle = row(view.container, 'pickle')
    expect(button('Revoke access…', pickle).disabled).toBe(true)
    expect(button('Change access…', pickle).disabled).toBe(true)
    expect(button('Allow an agent…').disabled).toBe(true)
    expect(button('Refresh').disabled).toBe(false)
    fireEvent.click(button('Revoke access…', pickle))
    expect(within(pickle).queryByRole('group')).toBeNull()

    fireEvent.click(button('Refresh'))
    await waitFor(() => expect(load).toHaveBeenCalledTimes(2))
    expect(await screen.findByText('1 of 1 agents can read Memory Forest now. Every other agent is denied.')).toBeTruthy()
    expect(screen.queryByRole('alert')).toBeNull()
    expect(button('Revoke access…', row(view.container, 'pickle')).disabled).toBe(false)
    expect(revoke).not.toHaveBeenCalled()
  })

  it('a save answer that shows another scope than the one confirmed is not reported as saved, and the list is read again', async () => {
    const existing = rawGrant({ agentId: 'muse', agentName: 'Muse', scope: { kind: 'folders', folders: ['02-ltm'] } })
    const { client, load, grant } = makeClient(vi.fn()
      .mockResolvedValueOnce(statusOf([existing]))
      .mockResolvedValueOnce(statusOf([existing])),
      // The daemon answers with the old folder scope, not the all-pages scope that was confirmed.
      async () => statusOf([rawGrant({ agentId: 'muse', agentName: 'Muse', scope: { kind: 'folders', folders: ['02-ltm'] } })]))
    const view = render(<ForestGrantsCard client={client} />)
    await screen.findByText('Muse (muse)')
    fireEvent.click(button('Change access…', row(view.container, 'muse')))
    fireEvent.click(screen.getByRole('radio', { name: 'All Memory Forest pages' }))
    fireEvent.click(button('Review access…'))
    fireEvent.click(button('Save new access', screen.getByRole('group', { name: 'Confirm the Memory Forest access' })))
    await waitFor(() => expect(grant).toHaveBeenCalledTimes(1))
    expect(grant).toHaveBeenCalledWith('muse', { scope: { kind: 'all' }, mode: 'read-only', agentName: 'Muse' })
    expect((await screen.findByRole('alert')).textContent).toBe('The outcome is unconfirmed: the answer did not show the change that was confirmed. The list was read again to show its current state.')
    expect(screen.queryByText('Access saved. The agent can read the chosen scope from its next request.')).toBeNull()
    expect(load).toHaveBeenCalledTimes(2)
    // The mismatched answer was not applied; the re-read list is shown instead.
    const muse = row(view.container, 'muse')
    expect(muse.getAttribute('data-grant-state')).toBe('active')
    expect(within(muse).getByText('Folders: 02-ltm')).toBeTruthy()
  })

  it('a save answer without the target agent, or with an incomplete status, is not reported as saved', async () => {
    const { client, grant } = makeClient(vi.fn()
      .mockResolvedValueOnce(statusOf([]))
      .mockResolvedValueOnce(statusOf([]))
      .mockResolvedValueOnce(statusOf([])),
      vi.fn()
        .mockResolvedValueOnce(statusOf([rawGrant({ agentId: 'other', agentName: 'Other' })]))
        .mockResolvedValueOnce({ grants: [rawGrant({ agentId: 'muse', agentName: 'Muse' }), rawGrant({ agentId: 'broken', mode: 'write' })], prompts: [] }))
    const view = render(<ForestGrantsCard client={client} />)
    await screen.findByRole('heading', { name: 'No agent has Memory Forest access' })
    fireEvent.click(button('Allow an agent…'))
    fireEvent.change(screen.getByLabelText(/^Agent id$/), { target: { value: 'muse' } })
    fireEvent.change(screen.getByLabelText(/^Agent name/), { target: { value: 'Muse' } })
    fireEvent.click(screen.getByRole('radio', { name: 'All Memory Forest pages' }))
    fireEvent.click(button('Review access…'))
    fireEvent.click(button('Allow access', screen.getByRole('group', { name: 'Confirm the Memory Forest access' })))
    await waitFor(() => expect(grant).toHaveBeenCalledTimes(1))
    expect(await screen.findByText('The outcome is unconfirmed: the answer did not show the change that was confirmed. The list was read again to show its current state.')).toBeTruthy()
    expect(screen.queryByText('Access saved. The agent can read the chosen scope from its next request.')).toBeNull()

    // Second try: the status carries the new grant but also an invalid row, so it is not a verified outcome.
    fireEvent.click(button('Allow an agent…'))
    fireEvent.change(screen.getByLabelText(/^Agent id$/), { target: { value: 'muse' } })
    fireEvent.change(screen.getByLabelText(/^Agent name/), { target: { value: 'Muse' } })
    fireEvent.click(screen.getByRole('radio', { name: 'All Memory Forest pages' }))
    fireEvent.click(button('Review access…'))
    fireEvent.click(button('Allow access', screen.getByRole('group', { name: 'Confirm the Memory Forest access' })))
    await waitFor(() => expect(grant).toHaveBeenCalledTimes(2))
    expect(screen.queryByText('Access saved. The agent can read the chosen scope from its next request.')).toBeNull()
    expect((await screen.findByRole('alert')).textContent).toBe('The outcome is unconfirmed: the answer did not show the change that was confirmed. The list was read again to show its current state.')
    // The incomplete (unverified) answer was not applied; the re-read empty list is shown and the form stays open.
    expect(view.container.querySelector('li[data-grant-agent="muse"]')).toBeNull()
    await flush()
    expect(screen.getByRole('form', { name: 'Allow an agent' })).toBeTruthy()
  })

  it('a revoke answer where the agent is still enabled is not reported as revoked, and the list is read again', async () => {
    const { client, load, revoke } = makeClient(vi.fn()
      .mockResolvedValueOnce(statusOf([rawGrant()]))
      .mockResolvedValueOnce(statusOf([rawGrant()])),
      undefined,
      async () => statusOf([rawGrant()]))
    const view = render(<ForestGrantsCard client={client} />)
    await screen.findByText('Pickle (pickle)')
    fireEvent.click(button('Revoke access…', row(view.container, 'pickle')))
    fireEvent.click(button('Revoke access', row(view.container, 'pickle')))
    await waitFor(() => expect(revoke).toHaveBeenCalledTimes(1))
    expect(await screen.findByText('The outcome is unconfirmed: the answer did not show the change that was confirmed. The list was read again to show its current state.')).toBeTruthy()
    expect(screen.queryByText('Access revoked. The next read from this agent is refused.')).toBeNull()
    expect(load).toHaveBeenCalledTimes(2)
    expect(row(view.container, 'pickle').getAttribute('data-grant-state')).toBe('active')
  })

  it('a refresh invalidates an open revoke confirmation and an open save review', async () => {
    const status = () => statusOf([
      rawGrant({ agentId: 'pickle', agentName: 'Pickle' }),
      rawGrant({ agentId: 'muse', agentName: 'Muse' }),
    ])
    const { client, load } = makeClient(vi.fn().mockResolvedValueOnce(status()).mockResolvedValue(status()))
    const view = render(<ForestGrantsCard client={client} />)
    await screen.findByText('Pickle (pickle)')
    fireEvent.click(button('Revoke access…', row(view.container, 'pickle')))
    fireEvent.click(button('Change access…', row(view.container, 'muse')))
    fireEvent.click(button('Review access…'))
    expect(within(row(view.container, 'pickle')).getByRole('group', { name: 'Revoke access' })).toBeTruthy()
    expect(screen.getByRole('group', { name: 'Confirm the Memory Forest access' })).toBeTruthy()

    fireEvent.click(button('Refresh'))
    await waitFor(() => expect(load).toHaveBeenCalledTimes(2))
    expect(within(row(view.container, 'pickle')).queryByRole('group')).toBeNull()
    expect(screen.queryByRole('group', { name: 'Confirm the Memory Forest access' })).toBeNull()
    // The form stays open with its fields so the owner can review the fresh list.
    await flush()
    expect(screen.getByRole('form', { name: 'Change access for Muse (muse)' })).toBeTruthy()
    expect(button('Review access…').disabled).toBe(false)
  })
})
