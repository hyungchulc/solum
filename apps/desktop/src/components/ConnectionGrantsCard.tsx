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
 * - `GET /api/connection-grants` answers `{ grants }`, newest first. Each grant carries the verified agent id and
 *   the agent's self-declared name, the connector and service, the approved capabilities and scopes
 *   (`scopesInWords`), its status, its times, and optionally the provider account (`account`) — which may be the
 *   raw address, so it is **always masked here** before display.
 * - `POST /api/connection-grants/:id/revoke` (with the `X-Solum-Request: 1` header) answers `{ revoked, grants }`.
 *   A revoked grant cannot be switched on again; the agent's next call is refused.
 *
 * Everything is validated before it is shown: an entry without a well-formed grant id or a verified agent id is
 * dropped and counted, a repeated grant id is de-duplicated and counted, an unknown grant status becomes `Unknown`,
 * capabilities and scope words are checked one by one (a field that was not reported, a field reported empty and a
 * field with unreadable entries are shown apart, never as a confident empty permission), and timestamps must be
 * RFC 3339. A grant id, raw scope strings, tokens, secrets, provider error text and any unknown key in the answer
 * are never rendered; a failed read shows only a fixed generic message, and a failed revocation says its outcome is
 * unconfirmed.
 *
 * Revoking is an explicit two-step action: the first press changes the row to a confirmation that names both the
 * agent's self-declared name and its verified agent id, with a confirm and a cancel button, and only the confirm
 * button calls `revokeGrant(id)`. A revoke is treated as completed only when the response says `revoked: true` and
 * its own list shows that exact grant revoked. Otherwise — a transport failure, `revoked: false`, the target still
 * active or missing from the response, or a malformed answer — the outcome is shown as unconfirmed, the card
 * re-reads the authoritative list once (read only; the write is never replayed automatically), and reports what the
 * reloaded list says about that exact grant. When that reload fails, the retained rows and counts are labelled as
 * last verified before the attempt.
 *
 * An open confirmation is closed by any read (refresh, retry or a source change). Reads and writes are serialized:
 * every change button and Refresh are disabled while a read or a revocation is in flight (`busy || pending`), and
 * the handlers themselves refuse to act while either is running, so a stale confirmation cannot revoke against a
 * list that is being replaced.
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
  /** The verified agent identity the grant was made to (from the agent's token). */
  agentId: string
  /** The agent's self-declared name. Shown only alongside the verified agent id. */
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
  note: 'An agent can use a connected service only while its permission is active. Revoking takes effect at once and cannot be switched back on.',
  empty: 'No connection permissions have been granted to agents yet.',
  listIncomplete: 'No readable permissions were in this answer; {count} entries were left out, so the list is not known to be empty.',
  skipped: 'Unreadable permission entries left out: {count}.',
  duplicates: 'Duplicate permission entries left out: {count}.',
  activeSummary: '{active} active of {total}',
  incompleteSummary: '{active} active of {total} readable; list incomplete',
  lastVerifiedSummary: 'Last verified: {active} active of {total}',
  unknownAgent: 'Unknown agent',
  agentIdentity: 'Agent ID: {id}',
  agentWithId: '{name} ({id})',
  serviceLine: '{service} · {connector}',
  unnamedService: 'Unnamed service',
  account: 'Account: {account}',
  scopes: 'Scopes: {scopes}',
  noScopes: 'No scopes are listed for this permission.',
  scopesUnknown: 'Scope details were not reported for this permission.',
  scopesPartial: 'Some scope details could not be read and were left out.',
  capabilitiesEmpty: 'No capabilities are listed for this permission.',
  capabilitiesUnknown: 'Capabilities were not reported for this permission.',
  capabilitiesPartial: 'Some capabilities could not be read and were left out.',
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
  notice: {
    requestFailed: 'The revoke request failed and its outcome is unconfirmed.',
    responseUnconfirmed: 'The revoke response did not confirm the change.',
    revoked: 'Reloading the list confirmed this permission is now revoked.',
    stillActive: 'The reloaded list still shows this permission as not revoked.',
    notListed: 'The reloaded list no longer lists this permission, so its state is unconfirmed.',
    unknown: 'The reloaded list shows this permission with conflicting or unrecognized details, so its state is unconfirmed.',
    checkFailed: 'The list could not be reloaded, so the rows and counts shown were last verified before this attempt.',
  },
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
  /** The verified agent identity. */
  agentId: string
  /** The agent's self-declared name, shown only alongside `agentId`. */
  agentName?: string
  connectorName?: string
  serviceName?: string
  /** Always masked. */
  account?: string
  /** Undefined when the field was not reported (missing or not a list); an array is what was reported. */
  capabilities?: ConnectionGrantCapability[]
  /** Some capability entries were not readable and were left out. */
  capabilitiesIncomplete: boolean
  /** Undefined when the field was not reported (missing or not a list); an array is what was reported. */
  scopesInWords?: string[]
  /** Some scope words were not readable (or over the cap) and were left out. */
  scopesIncomplete: boolean
  status: GrantDisplayStatus
  revoked: boolean
  /** The status and revoked fields (or a contradicting duplicate row) disagree: never proof of either state. */
  ambiguous: boolean
  expiresAt?: string
  revokedAt?: string
}

/**
 * Validates one grant entry on its own: an entry that is not an object, or has no valid grant id or verified
 * agent id, is dropped (undefined), and nothing from it is echoed.
 */
export function connectionGrantRow(entry: unknown, index: number): ConnectionGrantRow | undefined {
  if (!isDict(entry) || typeof entry.id !== 'string') return undefined
  const id = entry.id.trim()
  if (!GRANT_ID.test(id)) return undefined
  const agentId = cleanText(entry.agentId, 180)
  if (agentId === undefined) return undefined
  const agentName = cleanText(entry.agentName, 180)
  const connectorName = cleanText(entry.connectorName, 100) ?? cleanText(entry.connectorId, 100)
  const serviceName = cleanText(entry.serviceName, 100) ?? cleanText(entry.serviceId, 100)
  const account = maskedAccountLabel(entry.account)

  let capabilities: ConnectionGrantCapability[] | undefined
  let capabilitiesIncomplete = false
  if (Array.isArray(entry.capabilities)) {
    capabilities = []
    for (const raw of entry.capabilities) {
      if (typeof raw === 'string' && (CAPABILITIES as readonly string[]).includes(raw)) {
        if (!capabilities.includes(raw as ConnectionGrantCapability)) capabilities.push(raw as ConnectionGrantCapability)
      } else {
        capabilitiesIncomplete = true
      }
    }
  }

  let scopesInWords: string[] | undefined
  let scopesIncomplete = false
  if (Array.isArray(entry.scopesInWords)) {
    scopesInWords = []
    for (const raw of entry.scopesInWords) {
      if (scopesInWords.length >= MAX_SCOPE_WORDS) { scopesIncomplete = true; continue }
      const word = cleanText(raw, 240)
      if (!word) { scopesIncomplete = true; continue }
      if (!scopesInWords.includes(word)) scopesInWords.push(word)
    }
  }

  const reportedStatus: GrantDisplayStatus = typeof entry.status === 'string' && (GRANT_STATUSES as readonly string[]).includes(entry.status)
    ? entry.status as ConnectionGrantStatus
    : 'unknown'
  const statusSaysRevoked = reportedStatus === 'revoked'
  const flagSaysRevoked = entry.revoked === true
  // A status of revoked and a revoked flag that disagree (or any field that is not a boolean when present) cannot be
  // trusted as either state: the status is shown as unknown, and either field saying revoked keeps the Revoke
  // button away (fail-closed: never offer to revoke what may already be revoked, never claim a revoke happened).
  const inconsistent = reportedStatus !== 'unknown' && typeof entry.revoked === 'boolean' && statusSaysRevoked !== flagSaysRevoked
  const status: GrantDisplayStatus = inconsistent ? 'unknown' : reportedStatus
  const revoked = statusSaysRevoked || flagSaysRevoked
  const ambiguous = inconsistent
  const expiresAt = cleanTime(entry.expiresAt)
  const revokedAt = cleanTime(entry.revokedAt)
  return {
    key: `grant-${index}`,
    id,
    agentId,
    ...(agentName !== undefined && { agentName }),
    ...(connectorName !== undefined && { connectorName }),
    ...(serviceName !== undefined && { serviceName }),
    ...(account !== undefined && { account }),
    ...(capabilities !== undefined && { capabilities }),
    capabilitiesIncomplete,
    ...(scopesInWords !== undefined && { scopesInWords }),
    scopesIncomplete,
    status,
    revoked,
    ambiguous,
    ...(expiresAt !== undefined && { expiresAt }),
    ...(revokedAt !== undefined && { revokedAt }),
  }
}

/** The validated list of one answer; `rows` is undefined when the answer has no readable `grants` array. */
export interface ConnectionGrantsListing {
  rows?: ConnectionGrantRow[]
  /** Entries that could not be read (or were over the row cap). */
  skipped: number
  /** Entries whose grant id was already listed. */
  duplicates: number
}

export function parseGrantsView(answer: Dict): ConnectionGrantsListing {
  if (!Array.isArray(answer.grants)) return { skipped: 0, duplicates: 0 }
  const list = answer.grants
  const rows: ConnectionGrantRow[] = []
  const keptIndex = new Map<string, number>()
  let skipped = 0
  let duplicates = 0
  for (let index = 0; index < list.length; index += 1) {
    if (index >= MAX_ROWS) { skipped += 1; continue }
    const row = connectionGrantRow(list[index], index)
    if (!row) { skipped += 1; continue }
    const existing = keptIndex.get(row.id)
    if (existing !== undefined) {
      duplicates += 1
      // A repeated grant whose state contradicts the one already kept is not shown as either state: the kept row
      // becomes unknown, and either duplicate saying revoked keeps the Revoke button away (fail-closed).
      const kept = rows[existing]
      if (kept.status !== row.status || kept.revoked !== row.revoked) {
        rows[existing] = { ...kept, status: 'unknown', revoked: kept.revoked || row.revoked, ambiguous: true }
      }
      continue
    }
    keptIndex.set(row.id, rows.length)
    rows.push(row)
  }
  return { rows, skipped, duplicates }
}

/** How the list shows a specific grant: revoked (proven), still listed as not revoked, not listed, or ambiguous. */
export type RevokeTargetState = 'revoked' | 'still-active' | 'not-listed' | 'unknown'
/**
 * Checks the exact target grant in a validated list: what a revoke must be verified against. Only a consistent
 * `status: 'revoked'` with the revoked flag proves the revoke; the fail-closed UI flag on an ambiguous row (where
 * either conflicting field or a contradicting duplicate says revoked) is not proof and returns `unknown`.
 */
export function verifyRevokedIn(rows: readonly ConnectionGrantRow[], id: string): RevokeTargetState {
  const found = rows.find(row => row.id === id)
  if (!found) return 'not-listed'
  if (found.status === 'revoked' && found.revoked && !found.ambiguous) return 'revoked'
  if (found.revoked || found.status === 'revoked' || found.status === 'unknown' || found.ambiguous) return 'unknown'
  return 'still-active'
}

/** One agent heading and the grants that belong to it, in first-seen order. */
export interface ConnectionGrantGroup {
  key: string
  /** The verified agent identity. */
  agentId: string
  /** The agent's self-declared name, if any. */
  label?: string
  rows: ConnectionGrantRow[]
}

/** Groups validated rows by verified agent id, keeping the daemon's order. */
export function groupGrantsByAgent(rows: readonly ConnectionGrantRow[]): ConnectionGrantGroup[] {
  const groups: ConnectionGrantGroup[] = []
  const byId = new Map<string, ConnectionGrantGroup>()
  for (const row of rows) {
    let group = byId.get(row.agentId)
    if (!group) {
      group = { key: `agent-${groups.length}`, agentId: row.agentId, rows: [] }
      byId.set(row.agentId, group)
      groups.push(group)
    }
    if (group.label === undefined && row.agentName !== undefined) group.label = row.agentName
    group.rows.push(row)
  }
  return groups
}

/** The outcome notice after a revoke that the response did not verify. */
export interface RevokeNotice {
  kind: 'request-failed' | 'response-unconfirmed'
  reload: 'revoked' | 'still-active' | 'not-listed' | 'unknown' | 'failed'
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
 * Lists the connection permissions granted to agents, grouped by verified agent id (with the self-declared agent
 * name alongside): each row shows the service and its connector, its status, the masked provider account, the
 * approved capabilities, the approved scopes in words, and the expiry (and revocation) time. Each live row offers a
 * two-step Revoke action that names both the agent name and its verified id; already revoked rows show no Revoke
 * button. Offers refresh while loaded and retry when the first read or a refresh fails.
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
  /** The shown list is retained from before a failed read and is labelled last verified. */
  const [stale, setStale] = useState(false)
  const [confirming, setConfirming] = useState<string | undefined>(undefined)
  const [pending, setPending] = useState<string | undefined>(undefined)
  const [notice, setNotice] = useState<RevokeNotice | undefined>(undefined)

  /**
   * Reads the grant list of the source. `reset` is for a new source: what was shown is cleared first. Returns the
   * freshly loaded listing, or undefined when the read failed, was aborted or the source changed.
   */
  const run = useCallback(async (source: ConnectionGrantsClient, reset: boolean): Promise<ConnectionGrantsListing | undefined> => {
    const mine = ++generation.current
    abortRef.current?.abort()
    const controller = new AbortController()
    abortRef.current = controller
    if (reset) {
      revokeRef.current?.abort()
      pendingRef.current = false
      setData(undefined)
      setPending(undefined)
      setNotice(undefined)
      setStale(false)
    }
    // Any read closes an open confirmation: the row it was opened on may belong to a list that is being replaced.
    setConfirming(undefined)
    busyRef.current = true
    setBusy(true)
    setFailed(false)
    try {
      const answer = await source.loadGrants(controller.signal)
      if (!alive.current || mine !== generation.current || controller.signal.aborted) return undefined
      const parsed = isDict(answer) ? parseGrantsView(answer) : { skipped: 0, duplicates: 0 }
      if (parsed.rows === undefined) {
        if (reset) setData(undefined)
        else setStale(true)
        setFailed(true)
        return undefined
      }
      setData(parsed)
      setStale(false)
      return parsed
    } catch {
      // A rejection can carry a path, SQL, a token or an address: the card says only that the read failed.
      if (!alive.current || mine !== generation.current || controller.signal.aborted) return undefined
      if (reset) setData(undefined)
      else setStale(true)
      setFailed(true)
      return undefined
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

  /**
   * Revokes one grant after the row's confirmation. A revoke counts as done only when the response says
   * `revoked: true` and its own list shows that exact grant revoked; anything else (a transport failure,
   * `revoked: false`, the target still listed as not revoked or not listed, or a malformed answer) is unconfirmed
   * and is checked with one read-only reload. The write itself is never replayed automatically.
   */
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
    setNotice(undefined)
    let transportFailed = false
    let verifiedByResponse = false
    try {
      const answer = await client.revokeGrant(row.id, controller.signal)
      if (!alive.current || mine !== generation.current || controller.signal.aborted) return
      if (isDict(answer)) {
        const parsed = parseGrantsView(answer)
        if (parsed.rows !== undefined) {
          setData(parsed)
          setStale(false)
          if (answer.revoked === true && verifyRevokedIn(parsed.rows, row.id) === 'revoked') verifiedByResponse = true
        }
      }
    } catch {
      if (!alive.current || mine !== generation.current || controller.signal.aborted) return
      transportFailed = true
    } finally {
      if (alive.current && mine === generation.current && revokeRef.current === controller) {
        pendingRef.current = false
        setPending(undefined)
      }
    }
    if (!alive.current || mine !== generation.current || controller.signal.aborted) return
    setConfirming(undefined)
    // `run` takes the next generation: if the source changes again during the reload, the checks below are skipped.
    const reloadGen = generation.current + 1
    const reloaded = await run(client, false)
    if (!alive.current || generation.current !== reloadGen) return
    if (verifiedByResponse) return
    // The response did not verify the revoke: report the outcome as unconfirmed with what the reloaded list says.
    const kind = transportFailed ? 'request-failed' : 'response-unconfirmed'
    if (reloaded?.rows === undefined) {
      setNotice({ kind, reload: 'failed' })
      return
    }
    const state = verifyRevokedIn(reloaded.rows, row.id)
    setNotice({ kind, reload: state })
  }, [client, run])

  const rows = data?.rows
  const skipped = data?.skipped ?? 0
  const duplicates = data?.duplicates ?? 0
  const incomplete = skipped > 0 || duplicates > 0
  const groups = rows ? groupGrantsByAgent(rows) : []
  const activeCount = rows?.filter(row => row.status === 'active').length ?? 0
  const locked = busy || pending !== undefined

  const summaryText = () => {
    const params = { active: formatNumber(locale, activeCount), total: formatNumber(locale, rows?.length ?? 0) }
    if (stale) return fill(COPY.lastVerifiedSummary, params)
    if (incomplete) return fill(COPY.incompleteSummary, params)
    return fill(COPY.activeSummary, params)
  }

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
  /** The agent as named before a revoke: self-declared name (when known and different) plus verified agent id. */
  const agentOf = (group: ConnectionGrantGroup): string => {
    if (group.label === undefined || group.label === group.agentId) return group.agentId
    return fill(COPY.agentWithId, { name: group.label, id: group.agentId })
  }

  return <section role="region" aria-label={heading} aria-busy={locked} className="connection-grants-card space-y-3">
    <header className="flex items-center justify-between gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="font-medium">{heading}</h2>
        {rows && <StatusPill tone={stale || incomplete ? 'warning' : activeCount > 0 ? 'success' : 'neutral'}>
          {summaryText()}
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
      {notice && <div role="alert" className="card space-y-2">
        <p>{notice.kind === 'request-failed' ? COPY.notice.requestFailed : COPY.notice.responseUnconfirmed}</p>
        <p>{notice.reload === 'failed'
          ? COPY.notice.checkFailed
          : notice.reload === 'revoked'
            ? COPY.notice.revoked
            : notice.reload === 'still-active'
              ? COPY.notice.stillActive
              : notice.reload === 'not-listed'
                ? COPY.notice.notListed
                : COPY.notice.unknown}</p>
      </div>}
      <div className="card space-y-4">
        <p className="muted">{COPY.note}</p>
        {skipped > 0 && <p className="muted">{fill(COPY.skipped, { count: formatNumber(locale, skipped) })}</p>}
        {duplicates > 0 && <p className="muted">{fill(COPY.duplicates, { count: formatNumber(locale, duplicates) })}</p>}
        {rows === undefined
          ? <p className="muted">{COPY.loadFailed}</p>
          : rows.length === 0
            ? incomplete
              ? <p className="muted">{fill(COPY.listIncomplete, { count: formatNumber(locale, skipped + duplicates) })}</p>
              : <p className="muted">{COPY.empty}</p>
            : <div className="space-y-4">
              {groups.map(group => {
                const agentLabel = group.label ?? group.agentId
                return <div key={group.key} data-agent-group="true" className="space-y-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <h3>{agentLabel}</h3>
                    {group.label !== undefined && group.label !== group.agentId && <span className="muted">
                      {fill(COPY.agentIdentity, { id: group.agentId })}
                    </span>}
                  </div>
                  <ul className="space-y-2">
                    {group.rows.map(row => {
                      const isConfirming = confirming === row.key
                      const isPending = pending === row.key
                      const service = serviceOf(row)
                      const agent = agentOf(group)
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
                            {row.capabilities === undefined
                              ? <span className="muted">{COPY.capabilitiesUnknown}</span>
                              : row.capabilities.length === 0
                                ? <span className="muted">{COPY.capabilitiesEmpty}</span>
                                : <>
                                  {row.capabilities.map(capability => <StatusPill key={capability} tone="neutral">
                                    {COPY.capability[capability]}
                                  </StatusPill>)}
                                  {row.capabilitiesIncomplete && <span className="muted">{COPY.capabilitiesPartial}</span>}
                                </>}
                            {row.capabilitiesIncomplete && row.capabilities !== undefined && row.capabilities.length === 0 &&
                              <span className="muted">{COPY.capabilitiesPartial}</span>}
                            {row.scopesInWords === undefined
                              ? <span className="muted">{COPY.scopesUnknown}</span>
                              : row.scopesInWords.length === 0
                                ? <span className="muted">{COPY.noScopes}</span>
                                : <span className="muted">{fill(COPY.scopes, { scopes: row.scopesInWords.join(' ') })}</span>}
                            {row.scopesIncomplete && <span className="muted">{COPY.scopesPartial}</span>}
                          </div>
                        </div>
                        {row.revoked ? null : isConfirming ? <div className="flex flex-wrap items-center gap-2">
                          <p>{fill(COPY.confirmRevoke, { agent, service })}</p>
                          <button type="button" className="btn"
                            aria-label={fill(COPY.confirmLabel, { agent, service })}
                            disabled={locked} onClick={() => void revoke(row)}>
                            <Trash2 aria-hidden="true"/>{isPending ? COPY.revoking : COPY.confirm}
                          </button>
                          <button type="button" className="btn"
                            aria-label={fill(COPY.cancelLabel, { agent, service })}
                            disabled={pending !== undefined} onClick={() => setConfirming(undefined)}>{t('Cancel')}</button>
                        </div> : <button type="button" className="btn"
                          aria-label={fill(COPY.revokeLabel, { agent, service })}
                          disabled={locked} onClick={() => { setNotice(undefined); setConfirming(row.key) }}>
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
