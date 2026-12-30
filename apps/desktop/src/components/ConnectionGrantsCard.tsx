import { RefreshCw, Trash2 } from 'lucide-react'
import { useCallback, useEffect, useRef, useState } from 'react'
import { formatMoment, formatNumber, useI18n } from '../i18n'
import { StatusPill, type StatusTone } from './ui'

/**
 * The connection-permission management card (issue 540, slice FT of issue 521).
 *
 * Standalone and network-free: no `api.ts` method and no default request source, so the shared API file that other
 * lanes edit stays untouched. The integration PR wires it with one element and two bound calls:
 *
 * ```tsx
 * <ConnectionGrantsCard
 *   workspaceKey={workspaceKey}
 *   client={{
 *     loadGrants: (signal) => request('connection-grants', 'GET', undefined, signal),
 *     revokeGrant: (id, signal) =>
 *       request('connection-grants/' + encodeURIComponent(id) + '/revoke', 'POST', undefined, signal, { 'X-Solum-Request': '1' }),
 *   }}
 * />
 * ```
 *
 * The daemon routes this card uses (`packages/daemon/src/connectionGrants.ts`):
 *
 * - `GET /api/connection-grants` answers `{ grants }`, newest first. Each grant carries the agent, the connector
 *   and service, the approved capabilities and scopes (`scopesInWords`), its status, its times, and optionally the
 *   provider account (`account`) — which may be the raw address, so it is **always masked here** before display.
 * - `POST /api/connection-grants/:id/revoke` (with the `X-Solum-Request: 1` header) answers `{ revoked, grants }`.
 *   A revoked grant cannot be switched on again; the agent's next call is refused.
 *
 * Everything is validated before it is shown: an entry without a well-formed grant id is dropped and counted (its
 * contents are never echoed), an unknown grant status becomes `Unknown`, capabilities and scope words are checked
 * one by one, and timestamps must be RFC 3339. A grant id, raw scope strings, tokens, secrets, provider error
 * text and any unknown key in the answer are never rendered; a failed read or revocation shows only a fixed
 * generic message.
 *
 * Revoking is an explicit two-step action: the first press changes the row to a confirmation with a confirm and a
 * cancel button, and only the confirm button calls `revokeGrant(id)`; after it succeeds the card applies the
 * answer's own list first (if present) and re-reads from `loadGrants`. An open confirmation is closed by any read
 * (refresh, retry or a source change). Reads and writes are serialized: every change button and Refresh are
 * disabled while a read or a revocation is in flight (`busy || pending`), and the handlers themselves refuse to
 * act while either is running, so a stale confirmation cannot revoke against a list that is being replaced.
 *
 * The read is the component's source: when `client` or `workspaceKey` changes, the old read and any revocation in
 * flight are aborted, what was shown is cleared at once, and the new source is read — a late answer from the
 * previous workspace is ignored, and a failure of the new source never leaves the previous workspace's grants on
 * screen. Pass a stable `client` object (a `useMemo` or the workspace's own bound methods) so a parent re-render
 * does not restart the read.
 *
 * Copy for the card lives in `COPY` below and is rendered through expressions; the locale catalogs
 * (`i18n/locales/*`) are a hot file this lane does not edit (AGENTS.md section 1), so the labels move into
 * EN/KO/JA when the locale lane owns them. Generic state words the catalogs know (`Refresh`, `Loading…`,
 * `Try again`, `Cancel`, `Unknown`, `Active`, `Disabled`, `Revoke`) use `t()`.
 */

/** The grant states the daemon reports for a connection grant (`ConnectionGrantStatus` in core). */
export type ConnectionGrantStatus = 'active' | 'revoked' | 'disabled' | 'expired' | 'workspace_changed'
/** The capabilities a grant may carry (`CONNECTOR_CAPABILITIES` in core). This build only offers `read`. */
export type ConnectionGrantCapability = 'read' | 'write' | 'send'
/** A grant status after validation; anything unrecognized is `unknown`, never guessed. */
export type GrantDisplayStatus = ConnectionGrantStatus | 'unknown'

/** One grant of `GET /api/connection-grants`, as `ConnectionGrantView` in the daemon. */
export interface ConnectionGrantView {
  id: string
  agentId: string
  agentName?: string
  connectorId: string
  connectorName: string
  serviceId: string
  serviceName: string
  /** The account at the provider. May be the raw address, so the card always masks it before display. */
  account?: string
  capabilities: ConnectionGrantCapability[]
  scopes: string[]
  scopesInWords: string[]
  enabled: boolean
  revoked: boolean
  expired: boolean
  active: boolean
  status: ConnectionGrantStatus
  createdAt: string
  updatedAt: string
  expiresAt?: string
  revokedAt?: string
}

/** The answer of `GET /api/connection-grants`. */
export interface ConnectionGrantsView {
  grants: ConnectionGrantView[]
}

/** The answer of `POST /api/connection-grants/:id/revoke`. */
export interface ConnectionGrantRevokeResult extends ConnectionGrantsView {
  revoked: boolean
}

/** The two typed daemon calls this card makes. Pass a stable object so a re-render does not re-read. */
export interface ConnectionGrantsClient {
  loadGrants: (signal?: AbortSignal) => Promise<unknown>
  revokeGrant: (id: string, signal?: AbortSignal) => Promise<unknown>
}

export interface ConnectionGrantsCardProps {
  client: ConnectionGrantsClient
  /** The workspace (or other source) the reads are for; a change clears what is shown and reads again. */
  workspaceKey?: string
  /** Accessible name of the region and its visible heading. */
  heading?: string
}

/** The card's copy, rendered through expressions so it can move into the locale catalogs as one block. */
const COPY = {
  loadFailed: 'Agent connection permissions could not be loaded.',
  refreshFailed: 'Agent connection permissions could not be refreshed. The last loaded list is shown.',
  revokeFailed: 'The connection permission could not be revoked. Nothing was changed here.',
  note: 'An agent can use a connected service only while its permission is active. Revoking takes effect at once and cannot be switched back on.',
  empty: 'No connection permissions have been granted to agents yet.',
  listUnavailable: 'Connection permissions could not be read from this answer.',
  skipped: '{count} unreadable permission entries were left out.',
  activeSummary: '{active} active of {total}',
  unknownAgent: 'Unknown agent',
  serviceLine: '{service} · {connector}',
  unnamedService: 'Unnamed service',
  account: 'Account: {account}',
  scopes: 'Scopes: {scopes}',
  noScopes: 'No scope details were reported.',
  expires: 'Expires {time}',
  revokedAt: 'Revoked {time}',
  capability: { read: 'Read', write: 'Write', send: 'Send' },
  status: { expired: 'Expired', revoked: 'Revoked', workspaceChanged: 'Another workspace' },
  revokeLabel: 'Revoke {agent} access to {service}',
  confirmRevoke: "Revoke {agent}'s access to {service}? The agent is refused from now on and this permission cannot be switched back on.",
  confirmLabel: 'Confirm revoke of {agent} access to {service}',
  cancelLabel: 'Cancel revoking {agent} access to {service}',
  confirm: 'Confirm revoke',
  revoking: 'Revoking…',
} as const

type Dict = Record<string, unknown>
const isDict = (value: unknown): value is Dict => typeof value === 'object' && value !== null && !Array.isArray(value)

/** Control characters (C0, DEL, C1) and format characters (bidi overrides and the like). */
const CONTROL = /[\p{Cc}\p{Cf}]/gu
/** A grant id is a UUID today; accept any bounded safe token so a future id shape still lists. */
const GRANT_ID = /^[A-Za-z0-9._-]{1,128}$/
/** An RFC 3339 date-time with a zone, the only shape a timestamp is accepted in. */
const RFC3339 = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/

const GRANT_STATUSES: readonly ConnectionGrantStatus[] = ['active', 'revoked', 'disabled', 'expired', 'workspace_changed']
const CAPABILITIES: readonly ConnectionGrantCapability[] = ['read', 'write', 'send']

/** The most grants one answer can list; anything beyond is left out and counted. */
const MAX_ROWS = 500
/** The most scope words shown for one grant. */
const MAX_SCOPE_WORDS = 20

const fill = (text: string, params: Record<string, string | number>) =>
  text.replace(/\{(\w+)\}/g, (token, name: string) => Object.hasOwn(params, name) ? String(params[name]) : token)

/** One line, NFC-normalized, control and format characters turned into spaces, at most `max` characters. */
function cleanText(value: unknown, max: number): string | undefined {
  if (typeof value !== 'string') return undefined
  const text = value.normalize('NFC').replace(CONTROL, ' ').replace(/\s+/g, ' ').trim().slice(0, max).trim()
  return text || undefined
}

/** A valid RFC 3339 timestamp, or undefined. */
function cleanTime(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const text = value.trim()
  if (!RFC3339.test(text)) return undefined
  return Number.isFinite(Date.parse(text)) ? text : undefined
}

/** The shapes core's `maskAccount` produces: `***`, `u***r`, or `o***@example.com`. */
const MASKED_EMAIL = /^[^@\s]\*\*\*@[^@\s]+$/
const MASKED_NAME = /^[^@\s]\*\*\*[^@\s]$/

export function isMaskedAccountLabel(value: string): boolean {
  return value === '***' || MASKED_EMAIL.test(value) || MASKED_NAME.test(value)
}

/**
 * The same masking rule as core's `maskAccount` (`owner@example.com` → `o***@example.com`). The daemon's grant
 * list carries the provider account for the user's own list and may send the raw address, so only a value in one
 * of the exact masked shapes is kept as it is; anything else — a raw address, or a string that merely contains
 * `***` — is masked here, so a full address cannot be shown even when the answer carries one.
 */
export function maskedAccountLabel(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const cleaned = cleanText(value, 320)
  if (!cleaned) return undefined
  if (isMaskedAccountLabel(cleaned)) return cleaned
  const at = cleaned.indexOf('@')
  if (at > 0) return `${cleaned[0]}***${cleaned.slice(at)}`
  return cleaned.length <= 2 ? '***' : `${cleaned[0]}***${cleaned[cleaned.length - 1]}`
}

/** One validated grant row of the answer. The grant id is kept for `revokeGrant` only and never rendered. */
export interface ConnectionGrantRow {
  /** A stable React key for this position in the list; the grant id itself is not put in the DOM. */
  key: string
  /** The daemon's grant id, kept for `revokeGrant` only and never rendered. */
  id: string
  agentId?: string
  agentName?: string
  connectorName?: string
  serviceName?: string
  /** Always masked. */
  account?: string
  capabilities: ConnectionGrantCapability[]
  scopesInWords: string[]
  status: GrantDisplayStatus
  revoked: boolean
  expiresAt?: string
  revokedAt?: string
}

/**
 * Validates one grant entry on its own: an entry that is not an object or has no valid grant id is dropped
 * (undefined), and nothing from it is echoed.
 */
export function connectionGrantRow(entry: unknown, index: number): ConnectionGrantRow | undefined {
  if (!isDict(entry) || typeof entry.id !== 'string') return undefined
  const id = entry.id.trim()
  if (!GRANT_ID.test(id)) return undefined
  const agentId = cleanText(entry.agentId, 180)
  const agentName = cleanText(entry.agentName, 180)
  const connectorName = cleanText(entry.connectorName, 100) ?? cleanText(entry.connectorId, 100)
  const serviceName = cleanText(entry.serviceName, 100) ?? cleanText(entry.serviceId, 100)
  const account = maskedAccountLabel(entry.account)
  const capabilities: ConnectionGrantCapability[] = []
  if (Array.isArray(entry.capabilities)) {
    for (const raw of entry.capabilities) {
      if (typeof raw === 'string' && (CAPABILITIES as readonly string[]).includes(raw) && !capabilities.includes(raw as ConnectionGrantCapability)) {
        capabilities.push(raw as ConnectionGrantCapability)
      }
    }
  }
  const scopesInWords: string[] = []
  if (Array.isArray(entry.scopesInWords)) {
    for (const raw of entry.scopesInWords) {
      const word = cleanText(raw, 240)
      if (word && !scopesInWords.includes(word)) scopesInWords.push(word)
      if (scopesInWords.length >= MAX_SCOPE_WORDS) break
    }
  }
  const status: GrantDisplayStatus = typeof entry.status === 'string' && (GRANT_STATUSES as readonly string[]).includes(entry.status)
    ? entry.status as ConnectionGrantStatus
    : 'unknown'
  const revoked = status === 'revoked' || entry.revoked === true
  const expiresAt = cleanTime(entry.expiresAt)
  const revokedAt = cleanTime(entry.revokedAt)
  return {
    key: `grant-${index}`,
    id,
    ...(agentId !== undefined && { agentId }),
    ...(agentName !== undefined && { agentName }),
    ...(connectorName !== undefined && { connectorName }),
    ...(serviceName !== undefined && { serviceName }),
    ...(account !== undefined && { account }),
    capabilities,
    scopesInWords,
    status,
    revoked,
    ...(expiresAt !== undefined && { expiresAt }),
    ...(revokedAt !== undefined && { revokedAt }),
  }
}

/** The validated list of one answer; `rows` is undefined when the answer has no readable `grants` array. */
export interface ConnectionGrantsListing {
  rows?: ConnectionGrantRow[]
  skipped: number
}

export function parseGrantsView(answer: Dict): ConnectionGrantsListing {
  if (!Array.isArray(answer.grants)) return { skipped: 0 }
  const list = answer.grants
  const rows: ConnectionGrantRow[] = []
  let skipped = 0
  for (let index = 0; index < list.length; index += 1) {
    if (index >= MAX_ROWS) { skipped += 1; continue }
    const row = connectionGrantRow(list[index], index)
    if (row) rows.push(row)
    else skipped += 1
  }
  return { rows, skipped }
}

/** One agent heading and the grants that belong to it, in first-seen order. */
export interface ConnectionGrantGroup {
  key: string
  agentId: string
  label?: string
  rows: ConnectionGrantRow[]
}

/** Groups validated rows by agent, keeping the daemon's order. */
export function groupGrantsByAgent(rows: readonly ConnectionGrantRow[]): ConnectionGrantGroup[] {
  const groups: ConnectionGrantGroup[] = []
  const byId = new Map<string, ConnectionGrantGroup>()
  for (const row of rows) {
    const agentId = row.agentId ?? ''
    let group = byId.get(agentId)
    if (!group) {
      group = { key: `agent-${groups.length}`, agentId, rows: [] }
      byId.set(agentId, group)
      groups.push(group)
    }
    if (group.label === undefined && row.agentName !== undefined) group.label = row.agentName
    group.rows.push(row)
  }
  return groups
}

const STATUS_TONE: Record<GrantDisplayStatus, StatusTone> = {
  active: 'success',
  disabled: 'warning',
  expired: 'warning',
  workspace_changed: 'warning',
  revoked: 'neutral',
  unknown: 'neutral',
}

/**
 * Lists the connection permissions granted to agents, grouped by agent: each row shows the service and its
 * connector, its status, the masked provider account, the approved capabilities, the approved scopes in words,
 * and the expiry (and revocation) time. Each live row offers a two-step Revoke action; already revoked rows show
 * no Revoke button. Offers refresh while loaded and retry when the first read or a refresh fails.
 */
export function ConnectionGrantsCard({ client, workspaceKey, heading = 'Agent connection permissions' }: ConnectionGrantsCardProps) {
  const { t, locale } = useI18n()
  const alive = useRef(false)
  const generation = useRef(0)
  const abortRef = useRef<AbortController | undefined>(undefined)
  const revokeRef = useRef<AbortController | undefined>(undefined)
  /** Synchronous mirrors of `busy` and `pending`, so a handler cannot act on a stale render. */
  const busyRef = useRef(true)
  const pendingRef = useRef(false)
  const [data, setData] = useState<ConnectionGrantsListing | undefined>(undefined)
  const [busy, setBusy] = useState(true)
  const [failed, setFailed] = useState(false)
  const [confirming, setConfirming] = useState<string | undefined>(undefined)
  const [pending, setPending] = useState<string | undefined>(undefined)
  const [revokeFailed, setRevokeFailed] = useState(false)

  /** Reads the grant list of the source. `reset` is for a new source: what was shown is cleared first. */
  const run = useCallback(async (source: ConnectionGrantsClient, reset: boolean) => {
    const mine = ++generation.current
    abortRef.current?.abort()
    const controller = new AbortController()
    abortRef.current = controller
    if (reset) {
      revokeRef.current?.abort()
      pendingRef.current = false
      setData(undefined)
      setPending(undefined)
    }
    // Any read closes an open confirmation: the row it was opened on may belong to a list that is being replaced.
    setConfirming(undefined)
    busyRef.current = true
    setBusy(true)
    setFailed(false)
    setRevokeFailed(false)
    try {
      const answer = await source.loadGrants(controller.signal)
      if (!alive.current || mine !== generation.current || controller.signal.aborted) return
      if (!isDict(answer)) {
        if (reset) setData(undefined)
        setFailed(true)
        return
      }
      const parsed = parseGrantsView(answer)
      if (parsed.rows === undefined) {
        if (reset) setData(undefined)
        setFailed(true)
        return
      }
      setData(parsed)
    } catch {
      // A rejection can carry a path, SQL, a token or an address: the card says only that the read failed.
      if (!alive.current || mine !== generation.current || controller.signal.aborted) return
      if (reset) setData(undefined)
      setFailed(true)
    } finally {
      if (alive.current && mine === generation.current) {
        busyRef.current = false
        setBusy(false)
      }
    }
  }, [])

  // A new client or workspace key is a new source: abort the old read and any revocation, clear what was shown,
  // and read again. A late answer of the old source fails the generation check and is ignored.
  useEffect(() => {
    alive.current = true
    void run(client, true)
    return () => {
      alive.current = false
      generation.current += 1
      abortRef.current?.abort()
      revokeRef.current?.abort()
    }
  }, [run, client, workspaceKey])

  /** Revokes one grant after the row's confirmation, applies the answer's list, then re-reads from the source. */
  const revoke = useCallback(async (row: ConnectionGrantRow) => {
    // A read in flight (refresh, retry or the reload after a revocation) or another revocation means the row the
    // confirmation was opened on may not be the list on screen: refuse until a new review and confirmation.
    if (busyRef.current || pendingRef.current) return
    const mine = generation.current
    revokeRef.current?.abort()
    const controller = new AbortController()
    revokeRef.current = controller
    pendingRef.current = true
    setPending(row.key)
    setRevokeFailed(false)
    let done = false
    try {
      const answer = await client.revokeGrant(row.id, controller.signal)
      if (!alive.current || mine !== generation.current || controller.signal.aborted) return
      done = true
      if (isDict(answer)) {
        const parsed = parseGrantsView(answer)
        if (parsed.rows !== undefined) setData(parsed)
      }
    } catch {
      if (!alive.current || mine !== generation.current || controller.signal.aborted) return
      setConfirming(undefined)
      setRevokeFailed(true)
      return
    } finally {
      if (alive.current && mine === generation.current && revokeRef.current === controller) {
        pendingRef.current = false
        setPending(undefined)
      }
    }
    if (!done || !alive.current || mine !== generation.current) return
    setConfirming(undefined)
    await run(client, false)
  }, [client, run])

  const rows = data?.rows
  const skipped = data?.skipped ?? 0
  const groups = rows ? groupGrantsByAgent(rows) : []
  const activeCount = rows?.filter(row => row.status === 'active').length ?? 0
  const locked = busy || pending !== undefined

  const statusText = (status: GrantDisplayStatus): string => {
    switch (status) {
      case 'active': return t('Active')
      case 'disabled': return t('Disabled')
      case 'expired': return COPY.status.expired
      case 'revoked': return COPY.status.revoked
      case 'workspace_changed': return COPY.status.workspaceChanged
      default: return t('Unknown')
    }
  }
  const serviceLineOf = (row: ConnectionGrantRow): string => {
    if (row.serviceName !== undefined && row.connectorName !== undefined) {
      return fill(COPY.serviceLine, { service: row.serviceName, connector: row.connectorName })
    }
    return row.serviceName ?? row.connectorName ?? COPY.unnamedService
  }
  const serviceOf = (row: ConnectionGrantRow): string => row.serviceName ?? row.connectorName ?? COPY.unnamedService

  return <section role="region" aria-label={heading} aria-busy={locked} className="connection-grants-card space-y-3">
    <header className="flex items-center justify-between gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="font-medium">{heading}</h2>
        {rows && <StatusPill tone={activeCount > 0 ? 'success' : 'neutral'}>
          {fill(COPY.activeSummary, { active: formatNumber(locale, activeCount), total: formatNumber(locale, rows.length) })}
        </StatusPill>}
      </div>
      <button type="button" className="btn" disabled={locked} onClick={() => void run(client, false)}>
        <RefreshCw aria-hidden="true" className={busy ? 'animate-spin' : undefined}/>{t('Refresh')}
      </button>
    </header>
    {!data && busy && <p role="status" className="muted">{t('Loading…')}</p>}
    {!data && failed && !busy && <div role="alert" className="card space-y-2">
      <p>{COPY.loadFailed}</p>
      <button type="button" className="btn" disabled={locked} onClick={() => void run(client, true)}>{t('Try again')}</button>
    </div>}
    {data && <>
      {failed && <div role="alert" className="card space-y-2">
        <p>{COPY.refreshFailed}</p>
        <button type="button" className="btn" disabled={locked} onClick={() => void run(client, false)}>{t('Try again')}</button>
      </div>}
      {revokeFailed && <div role="alert" className="card">
        <p>{COPY.revokeFailed}</p>
      </div>}
      <div className="card space-y-4">
        <p className="muted">{COPY.note}</p>
        {skipped > 0 && <p className="muted">{fill(COPY.skipped, { count: formatNumber(locale, skipped) })}</p>}
        {rows === undefined
          ? <p className="muted">{COPY.listUnavailable}</p>
          : rows.length === 0
            ? <p className="muted">{COPY.empty}</p>
            : <div className="space-y-4">
              {groups.map(group => {
                const agentLabel = group.label ?? group.agentId ?? COPY.unknownAgent
                return <div key={group.key} data-agent-group="true" className="space-y-2">
                  <h3>{agentLabel}</h3>
                  <ul className="space-y-2">
                    {group.rows.map(row => {
                      const isConfirming = confirming === row.key
                      const isPending = pending === row.key
                      const service = serviceOf(row)
                      return <li key={row.key} data-grant-row="true" data-grant-status={row.status}
                        className="flex flex-wrap items-start justify-between gap-3">
                        <div className="space-y-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <span>{serviceLineOf(row)}</span>
                            <StatusPill tone={STATUS_TONE[row.status]}>{statusText(row.status)}</StatusPill>
                          </div>
                          <div className="flex flex-wrap items-center gap-2 muted">
                            {row.account !== undefined && <span>{fill(COPY.account, { account: row.account })}</span>}
                            {row.expiresAt !== undefined && <span>{fill(COPY.expires, { time: formatMoment(locale, row.expiresAt) })}</span>}
                            {row.revoked && row.revokedAt !== undefined && <span>{fill(COPY.revokedAt, { time: formatMoment(locale, row.revokedAt) })}</span>}
                          </div>
                          <div className="flex flex-wrap items-center gap-2">
                            {row.capabilities.map(capability => <StatusPill key={capability} tone="neutral">
                              {COPY.capability[capability]}
                            </StatusPill>)}
                            {row.scopesInWords.length > 0
                              ? <span className="muted">{fill(COPY.scopes, { scopes: row.scopesInWords.join(' ') })}</span>
                              : <span className="muted">{COPY.noScopes}</span>}
                          </div>
                        </div>
                        {row.revoked ? null : isConfirming ? <div className="flex flex-wrap items-center gap-2">
                          <p>{fill(COPY.confirmRevoke, { agent: agentLabel, service })}</p>
                          <button type="button" className="btn"
                            aria-label={fill(COPY.confirmLabel, { agent: agentLabel, service })}
                            disabled={locked} onClick={() => void revoke(row)}>
                            <Trash2 aria-hidden="true"/>{isPending ? COPY.revoking : COPY.confirm}
                          </button>
                          <button type="button" className="btn"
                            aria-label={fill(COPY.cancelLabel, { agent: agentLabel, service })}
                            disabled={pending !== undefined} onClick={() => setConfirming(undefined)}>{t('Cancel')}</button>
                        </div> : <button type="button" className="btn"
                          aria-label={fill(COPY.revokeLabel, { agent: agentLabel, service })}
                          disabled={locked} onClick={() => { setRevokeFailed(false); setConfirming(row.key) }}>
                          <Trash2 aria-hidden="true"/>{t('Revoke')}
                        </button>}
                      </li>
                    })}
                  </ul>
                </div>
              })}
            </div>}
      </div>
    </>}
  </section>
}
