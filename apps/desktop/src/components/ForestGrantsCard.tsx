import { RefreshCw } from 'lucide-react'
import { useCallback, useEffect, useId, useRef, useState } from 'react'
import { formatMoment, useI18n } from '../i18n'
import { EmptyState, SegmentedControl, StatusPill, type StatusTone } from './ui'

/**
 * The Memory Forest per-agent read-permission card (issue 524) — a standalone UI for the `forest_read_grants` store
 * that already lives on main (`packages/daemon/src/forestGrants.ts`):
 *
 *   GET  /api/forest-grants                    -> { grants, prompts }
 *   PUT  /api/forest-grants/:agentId            { scope, mode?, agentName?, expiresAt? } -> { grant, grants, prompts }
 *   POST /api/forest-grants/:agentId/revoke     -> { revoked, grants, prompts }
 *   (PUT and POST need the header X-Solum-Request: 1)
 *
 * The component owns no network call and no `api.ts` method (that file is a hot file other lanes edit), so the screen
 * that places it passes a typed client (and stays unmounted until the grant owner-authority gate on the daemon side
 * lands):
 *
 * ```tsx
 * const client = useMemo<ForestGrantsClient>(() => ({
 *   load: signal => api.forestGrants(signal),
 *   grant: (agentId, input) => api.grantForestRead(agentId, input),
 *   revoke: agentId => api.revokeForestRead(agentId),
 * }), [api])
 * <ForestGrantsCard client={client} workspaceKey={workspaceKey} />
 * ```
 *
 * Pass a stable client (a module-level object, `useMemo` or a ref): a new function identity is a new source, so the
 * old read is aborted, what it showed is cleared at once and the list is read again (as is a new `workspaceKey`). A
 * late answer of the previous source is ignored.
 *
 * Permission model shown on the card — deny by default, fail closed:
 *
 * - Nothing is allowed without an explicit yes. An agent with no grant, a switched-off, expired or revoked grant, or
 *   a page outside its scope is refused on every request (the daemon reads the saved row for each check). The card
 *   states this at the top and marks each saved grant `Can read`, `Switched off`, `Expired` or `Revoked`.
 * - The scope is shown in words (`All pages`, `Folders: …`, `Tags: …`) and the mode as `Read only` or
 *   `Read and propose changes`. A folders or tags scope with no listed value allows no page. A list row summarizes
 *   a long scope after twelve values; the confirmation before saving always lists every selected value.
 * - A first-time allow starts with no scope selected: the owner must choose all pages, folders or tags explicitly
 *   (a prompt-opened form is the same). The confirmation shows the exact scope, mode and expiry before anything is
 *   sent.
 * - Revoking is a two-step action: `Revoke access…` opens an inline confirmation that names the agent and says the
 *   next read is refused at once and cannot be switched on again; only `Revoke access` calls the daemon. Cancelling
 *   closes the confirmation without a request.
 * - Allowing an agent or changing (widening) its access also goes through exact schema validation in
 *   `buildForestGrantRequest` (mirrors the daemon's request shape and cleaning rules: agent id up to 200 characters
 *   without control characters, scope `{ kind: "all" }` or a non-empty list of relative folders / tags with no
 *   traversal or wildcards, mode `read-only` or `propose`, optional name and a future expiry date sent as an ISO
 *   moment at the end of that local day) and an explicit confirmation that shows the final agent, scope, mode and
 *   expiry — and, for an existing agent, the permission it replaces. The request is sent only on `Allow access` /
 *   `Save new access`.
 * - Reads and writes are serialized: while the list is loading (first read, refresh) or a write is pending, every
 *   change button (Refresh, Revoke, Change access, Allow, Review, confirm) is disabled, and the handlers refuse to
 *   run. A write supersedes (aborts and invalidates) any read that was in flight, so a list answer can never
 *   overwrite the grant a write just changed. A refresh invalidates any open revoke confirmation or save review
 *   (the list underneath may have changed), and a write is only reported as done when its own answer carries a
 *   complete status that shows exactly the outcome that was confirmed: the target agent's grant with the requested
 *   scope, mode, expiry and name (enabled, not revoked), or — for a revoke — the target grant revoked and switched
 *   off. A missing, malformed or different outcome, or a reply that was refused or lost, is never shown as success or
 *   as a certain failure: the card says the outcome is unconfirmed and reads the list again to show what the saved
 *   state actually is.
 * - No false assurance: an answer row that does not validate, an unsafe id or a duplicate agent makes the whole
 *   list `incomplete` (the card says it could not be read completely and disables every change until a clean list
 *   is read), and a failed refresh keeps the last loaded list only as a marked stale, unverified view with changes
 *   disabled — the summary never presents last-known counts as "right now".
 * - A write's own answer is validated the same way as the list: only typed fields are kept (agent id, name, enabled,
 *   scope, mode, createdAt, updatedAt, expiresAt, revokedAt), a row that does not validate is dropped and never
 *   guessed at, and any extra key in an answer (`token`, `sql`, `error`, a path and so on) never reaches the DOM.
 *   Agent names or ids that look like a credential or a private home path are withheld (the name falls back to the
 *   id; a row whose id itself is unsafe is not shown and cannot be acted on). A rejected request is shown only as a
 *   generic sentence with the list read again — the rejection's message is never rendered.
 *
 * Copy for the new labels lives in `COPY` below and is rendered through expressions. The locale catalogs
 * (`i18n/locales/*`) are a hot file with no owner since the Mac milestone merged (AGENTS.md section 1), so this lane
 * does not edit them; the labels move into the EN/KO/JA catalogs as one block when the locale lane owns them. Words
 * the catalogs already know (`Refresh`, `Loading…`, `Try again`, `Cancel`) keep using `t()`.
 */

export const FOREST_GRANT_SCOPE_KINDS = ['all', 'folders', 'tags'] as const
export type ForestGrantScopeKind = (typeof FOREST_GRANT_SCOPE_KINDS)[number]
export const FOREST_GRANT_MODES = ['read-only', 'propose'] as const
export type ForestGrantModeValue = (typeof FOREST_GRANT_MODES)[number]

/** Same bounds the daemon and core store apply to a grant (`FOREST_GRANT_LIMITS`). */
export const FOREST_GRANT_FORM_LIMITS = { agent: 200, name: 200, folder: 300, tag: 100, values: 200 } as const

/** Where a grant applies, as the daemon stores it (`ForestGrantScope` in core). */
export type ForestGrantScopeView =
  | { kind: 'all' }
  | { kind: 'folders'; folders: string[] }
  | { kind: 'tags'; tags: string[] }

/** One saved grant, built only from the typed fields below; any other key in a row is dropped. */
export interface ForestGrantView {
  agentId: string
  agentName?: string
  enabled: boolean
  scope: ForestGrantScopeView
  mode: ForestGrantModeValue
  createdAt: string
  updatedAt: string
  expiresAt?: string
  revokedAt?: string
}

/** One recorded one-time prompt: an agent that asked for access and was not granted yet (asked or declined). */
export interface ForestPromptView {
  agentId: string
  agentName?: string
  state: 'asked' | 'declined'
  askedAt: string
  declinedAt?: string
}

/** `GET /api/forest-grants`, and the status part carried by every write answer. */
export interface ForestGrantsStatusView {
  grants: ForestGrantView[]
  prompts: ForestPromptView[]
  /** True when the answer had a row that did not validate, an unsafe id or a duplicate agent: the list is not whole. */
  incomplete: boolean
}

/** The body of `PUT /api/forest-grants/:agentId`, exactly as the daemon's `grantForestRead` reads it. */
export interface ForestGrantRequest {
  scope: ForestGrantScopeView
  mode: ForestGrantModeValue
  agentName?: string
  expiresAt?: string
}

/** The daemon calls this card makes; the screen wires each to its own `api.ts` method. */
export interface ForestGrantsClient {
  /** `GET /api/forest-grants`. The answer is validated before anything is shown. */
  load: (signal?: AbortSignal) => Promise<unknown>
  /** `PUT /api/forest-grants/:agentId` with a validated request; the answer carries the new status. */
  grant: (agentId: string, input: ForestGrantRequest) => Promise<unknown>
  /** `POST /api/forest-grants/:agentId/revoke`; the answer carries the new status. */
  revoke: (agentId: string) => Promise<unknown>
}

export interface ForestGrantsCardProps {
  /** The typed client. A new object identity is a new source: the old read is aborted, cleared and read again. */
  client: ForestGrantsClient
  /** The workspace (or other source) the list is read for; a change clears what is shown and reads again. */
  workspaceKey?: string
  /** Accessible name of the region and its visible heading. */
  heading?: string
}

/** The editable fields of the allow / change form. */
export interface ForestGrantFormInput {
  agentId: string
  agentName?: string
  /** Empty while the owner has not chosen one: a first-time allow never preselects a scope. */
  scopeKind: ForestGrantScopeKind | ''
  /** One entry per line, used only for the `folders` and `tags` scope kinds. */
  scopeValues?: string
  mode: ForestGrantModeValue
  /** `YYYY-MM-DD`; empty means no expiry. */
  expiresDate?: string
}

export type ForestGrantFormError =
  | 'agentId' | 'agentName' | 'scopeKind' | 'foldersEmpty' | 'tagsEmpty'
  | 'folderValue' | 'tagValue' | 'scopeTooMany' | 'mode' | 'expiry'

export type ForestGrantBuildResult =
  | { ok: true; agentId: string; request: ForestGrantRequest }
  | { ok: false; error: ForestGrantFormError }

/** Copy for the new labels, rendered through expressions so it can move into the locale catalogs as one block. */
const COPY = {
  heading: 'Memory Forest access',
  intro: 'An agent can read Memory Forest pages only after you allow it here. Nothing is allowed by default: an agent without an active permission, or outside its scope, is denied on every request.',
  summary: '{active} of {total} agents can read Memory Forest now. Every other agent is denied.',
  summaryNone: 'No agent can read Memory Forest right now. Every agent is denied.',
  summaryIncomplete: 'The saved permissions could not be read completely, so who can read is not verified. Changes are disabled until the list is read again.',
  summaryStale: '{active} of {total} agents could read when the list was last loaded. This is not verified now, so changes are disabled until it is refreshed.',
  incompleteNotice: 'Some saved permissions could not be read or are ambiguous, so they are not shown here. Nothing can be changed until the list is read again.',
  loadFailed: 'Memory Forest access could not be loaded.',
  refreshFailed: 'Memory Forest access could not be refreshed. The last loaded list is shown, marked as not verified; changes are disabled until it is refreshed.',
  grantedNotice: 'Access saved. The agent can read the chosen scope from its next request.',
  revokedNotice: 'Access revoked. The next read from this agent is refused.',
  revokeFailed: 'The revoke outcome is unconfirmed: the reply was refused or lost. The list was read again to show its current state.',
  grantFailed: 'The save outcome is unconfirmed: the reply was refused or lost. The list was read again to show its current state.',
  unconfirmedNotice: 'The outcome is unconfirmed: the answer did not show the change that was confirmed. The list was read again to show its current state.',
  stateActive: 'Can read',
  stateDisabled: 'Switched off',
  stateExpired: 'Expired',
  stateRevoked: 'Revoked',
  disabledNote: 'Switched off. The agent’s next read is refused until you allow it again.',
  expiredNote: 'The permission expired. The agent’s next read is refused until you allow it again.',
  revokedNote: 'Revoked for good. Allowing the agent again needs a new explicit grant.',
  scopeLabel: 'Scope',
  modeLabel: 'Mode',
  expiresLabel: 'Expires',
  updatedLabel: 'Updated',
  agentLabel: 'Agent',
  scopeAll: 'All pages',
  scopeFoldersPrefix: 'Folders',
  scopeTagsPrefix: 'Tags',
  scopeNothing: 'Nothing — allows no page',
  moreValues: '+{count} more',
  modeReadOnly: 'Read only',
  modePropose: 'Read and propose changes',
  neverExpires: 'No expiry',
  revokeAsk: 'Revoke access…',
  revokeConfirm: 'Revoke access',
  revokeQuestion: 'Revoke access for {agent}?',
  revokeExplain: 'The agent’s next read is refused at once. A revoked permission cannot be switched on again; allowing the agent again needs a new explicit grant.',
  changeAsk: 'Change access…',
  allowAgent: 'Allow an agent…',
  emptyTitle: 'No agent has Memory Forest access',
  emptyDescription: 'When an agent asks for access, or you allow one here, its permission is listed. Until then every agent is denied.',
  promptsHeading: 'Agents asking for access',
  promptAskedState: 'Waiting — memory stays closed',
  promptDeclinedState: 'Declined — memory stays closed',
  promptAskedLine: 'This agent asked for Memory Forest access. Until you allow it, every read is denied.',
  promptDeclinedLine: 'You declined this agent. It is not asked again unless you allow it explicitly.',
  promptAskedAt: 'Asked',
  promptDeclinedAt: 'Declined',
  promptAllow: 'Allow…',
  formHeadingNew: 'Allow an agent',
  formHeadingChange: 'Change access for {agent}',
  formIntro: 'Choose exactly what the agent may read. Pages outside the chosen scope are denied.',
  agentIdLabel: 'Agent id',
  agentIdPlaceholder: 'The agent’s id',
  agentIdLockedNote: 'This is the agent whose access you are changing.',
  agentNameLabel: 'Agent name (optional)',
  agentNamePlaceholder: 'Name shown for this agent',
  scopeKindLabel: 'What may the agent read?',
  scopeAllOption: 'All Memory Forest pages',
  scopeFoldersOption: 'Only these folders',
  scopeTagsOption: 'Only pages with these tags',
  foldersLabel: 'Folders (one per line, relative to Memory Forest)',
  foldersPlaceholder: '02-ltm\n03-mtm/projects',
  foldersHint: 'A folder covers its pages and the pages in its subfolders.',
  tagsLabel: 'Tags (one per line)',
  tagsPlaceholder: 'project\nidea',
  tagsHint: 'A page is allowed when it carries any one of these tags.',
  modeChoiceLabel: 'What may the agent do?',
  modeReadOnlyOption: 'Read only',
  modeProposeOption: 'Read and propose changes',
  modeProposeHint: 'A proposed change is never written directly. It waits for your approval in the proposal queue.',
  expiresFieldLabel: 'Expires (optional)',
  expiresHint: 'Leave empty to keep the permission until you switch it off or revoke it. A date ends it at the end of that day.',
  reviewButton: 'Review access…',
  formClose: 'Close',
  errAgentId: 'Enter the agent id: 1 to 200 characters, with no control characters.',
  errAgentName: 'The agent name must be at most 200 characters, with no control characters.',
  errScopeKind: 'Choose what the agent may read: all pages, folders or tags.',
  errFoldersEmpty: 'Add at least one folder.',
  errTagsEmpty: 'Add at least one tag.',
  errFolderValue: 'Each folder must be a relative path like 02-ltm/projects: no leading or trailing slash, no backslashes, no . or .. segments, no wildcards, and not Solum’s own metadata folder.',
  errTagValue: 'Each tag must be 1 to 100 characters, with no control characters.',
  errScopeTooMany: 'A scope may name at most 200 values.',
  errMode: 'Choose what the agent may do.',
  errExpiry: 'Enter a valid date that has not passed.',
  reviewGroup: 'Confirm the Memory Forest access',
  reviewQuestionNew: 'Allow {agent} to read Memory Forest?',
  reviewQuestionChange: 'Change the Memory Forest access of {agent}?',
  reviewReplace: 'This replaces the permission the agent has now: {current}. The new scope and mode apply from the next request.',
  reviewAllow: 'Allow access',
  reviewSave: 'Save new access',
} as const

const SCOPE_VALUES_SHOWN = 12
const CONTROL_CHARS = /[\x00-\x1f\x7f]/
const PRIVATE_HOME_START = /^(?:\/Users\/|\/home\/|[A-Za-z]:\\Users\\)/
const PRIVATE_HOME_ANYWHERE = /(?:\/Users\/|\/home\/|[A-Za-z]:\\Users\\)/
const CREDENTIAL_SHAPE = /(?:ya29\.|sk-[A-Za-z0-9]{8,}|gh[pousr]_[A-Za-z0-9]{8,}|xox[abpr]-|AKIA[0-9A-Z]{12,}|eyJ[A-Za-z0-9_-]{16,}|Bearer\s)/i

type Dict = Record<string, unknown>
const isDict = (value: unknown): value is Dict => typeof value === 'object' && value !== null && !Array.isArray(value)
const isText = (value: unknown): value is string => typeof value === 'string' && value.trim() !== ''
const isTime = (value: unknown): value is string => typeof value === 'string' && value.trim() !== '' && Number.isFinite(Date.parse(value))
const isMode = (value: unknown): value is ForestGrantModeValue => value === 'read-only' || value === 'propose'

/** An agent id as the daemon stores it (its identity key). An unsafe-looking id is withheld, never shown. */
function safeAgentId(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const id = value.normalize('NFC').trim()
  if (!id || id.length > 120 || CONTROL_CHARS.test(id)) return undefined
  if (PRIVATE_HOME_START.test(id) || CREDENTIAL_SHAPE.test(id)) return undefined
  return id
}

/** A name an agent gave for itself: for the screen only (it proves nothing). Unsafe-looking names are withheld. */
function safeAgentName(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  if (CONTROL_CHARS.test(value)) return undefined
  const name = value.normalize('NFC').replace(/\s+/g, ' ').trim().slice(0, 100)
  if (!name) return undefined
  if (PRIVATE_HOME_ANYWHERE.test(name) || CREDENTIAL_SHAPE.test(name)) return undefined
  return name
}

const hasOwn = (value: Dict, key: string) => Object.prototype.hasOwnProperty.call(value, key) && value[key] !== undefined && value[key] !== null

/**
 * A folder scope value, cleaned the way the core store cleans it (relative, no traversal, no wildcards, bounded). A
 * value that does not pass is refused before any request is built; the daemon cleans again on its side.
 */
export function cleanFolderScopeValue(raw: string): string | undefined {
  if (typeof raw !== 'string') return undefined
  const value = raw.normalize('NFC').trim()
  if (!value || value.length > FOREST_GRANT_FORM_LIMITS.folder || CONTROL_CHARS.test(value)) return undefined
  if (value.startsWith('/') || value.endsWith('/') || value.includes('\\') || value.includes('//')) return undefined
  if (/[*?]/.test(value)) return undefined
  const parts = value.split('/')
  for (const part of parts) {
    if (!part || part === '.' || part === '..') return undefined
    if (part.toLowerCase() === '.solum-meta') return undefined
    if (part.endsWith('.') || part.endsWith(' ')) return undefined
    let decoded: string
    try { decoded = decodeURIComponent(part) } catch { continue }
    if (decoded !== part && (decoded.includes('/') || decoded.includes('\\') || decoded === '.' || decoded === '..')) return undefined
  }
  return value
}

/** A tag scope value: NFC, without a leading hash, 1 to 100 characters, no control characters. */
export function cleanTagScopeValue(raw: string): string | undefined {
  if (typeof raw !== 'string') return undefined
  if (CONTROL_CHARS.test(raw)) return undefined
  const value = raw.normalize('NFC').trim().replace(/^#/, '').trim()
  if (!value || value.length > FOREST_GRANT_FORM_LIMITS.tag) return undefined
  return value
}

function uniqueValues(values: string[]): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const value of values) {
    const key = value.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    out.push(value)
  }
  return out
}

function scopeLines(value: string | undefined): string[] {
  return (value ?? '').split(/\r?\n/).map(line => line.trim()).filter(line => line !== '')
}

/** Converts an ISO expiry moment to the `YYYY-MM-DD` value of a date input, in the local time zone. */
export function localDateValue(iso: string): string {
  const date = new Date(iso)
  if (!Number.isFinite(date.getTime())) return ''
  const pad = (part: number) => String(part).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}

/**
 * Validates the allow / change form and builds the exact `PUT /api/forest-grants/:agentId` body from it. Fail
 * closed: any field that does not validate refuses the whole request (nothing is silently dropped or guessed at).
 */
export function buildForestGrantRequest(input: ForestGrantFormInput, now: number = Date.now()): ForestGrantBuildResult {
  const agentId = typeof input.agentId === 'string' ? input.agentId.normalize('NFC').trim() : ''
  if (!agentId || agentId.length > FOREST_GRANT_FORM_LIMITS.agent || CONTROL_CHARS.test(agentId)) return { ok: false, error: 'agentId' }

  let agentName: string | undefined
  if (typeof input.agentName === 'string' && input.agentName.trim() !== '') {
    if (CONTROL_CHARS.test(input.agentName)) return { ok: false, error: 'agentName' }
    const name = input.agentName.normalize('NFC').replace(/\s+/g, ' ').trim()
    if (!name || name.length > FOREST_GRANT_FORM_LIMITS.name) return { ok: false, error: 'agentName' }
    agentName = name
  }

  let scope: ForestGrantScopeView
  if (input.scopeKind === 'all') {
    scope = { kind: 'all' }
  } else if (input.scopeKind === 'folders' || input.scopeKind === 'tags') {
    const raw = scopeLines(input.scopeValues)
    if (raw.length === 0) return { ok: false, error: input.scopeKind === 'folders' ? 'foldersEmpty' : 'tagsEmpty' }
    if (raw.length > FOREST_GRANT_FORM_LIMITS.values) return { ok: false, error: 'scopeTooMany' }
    const cleaned: string[] = []
    for (const line of raw) {
      const value = input.scopeKind === 'folders' ? cleanFolderScopeValue(line) : cleanTagScopeValue(line)
      if (value === undefined) return { ok: false, error: input.scopeKind === 'folders' ? 'folderValue' : 'tagValue' }
      cleaned.push(value)
    }
    const values = uniqueValues(cleaned)
    scope = input.scopeKind === 'folders' ? { kind: 'folders', folders: values } : { kind: 'tags', tags: values }
  } else {
    return { ok: false, error: 'scopeKind' }
  }

  if (!isMode(input.mode)) return { ok: false, error: 'mode' }

  let expiresAt: string | undefined
  const expiry = typeof input.expiresDate === 'string' ? input.expiresDate.trim() : ''
  if (expiry !== '') {
    const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(expiry)
    if (!match) return { ok: false, error: 'expiry' }
    const year = Number(match[1])
    const month = Number(match[2])
    const day = Number(match[3])
    // The end of that day where the owner is, as an ISO moment.
    const end = new Date(year, month - 1, day, 23, 59, 59, 999)
    if (end.getFullYear() !== year || end.getMonth() !== month - 1 || end.getDate() !== day) return { ok: false, error: 'expiry' }
    if (!Number.isFinite(end.getTime()) || end.getTime() <= now) return { ok: false, error: 'expiry' }
    expiresAt = end.toISOString()
  }

  return {
    ok: true,
    agentId,
    request: {
      scope,
      mode: input.mode,
      ...(agentName !== undefined && { agentName }),
      ...(expiresAt !== undefined && { expiresAt }),
    },
  }
}

function parseScope(value: unknown): ForestGrantScopeView | undefined {
  if (!isDict(value)) return undefined
  if (value.kind === 'all') return { kind: 'all' }
  if (value.kind === 'folders') {
    if (!Array.isArray(value.folders)) return undefined
    const folders: string[] = []
    for (const raw of value.folders.slice(0, FOREST_GRANT_FORM_LIMITS.values)) {
      if (typeof raw !== 'string') continue
      const folder = cleanFolderScopeValue(raw)
      if (folder !== undefined) folders.push(folder)
    }
    return { kind: 'folders', folders: uniqueValues(folders) }
  }
  if (value.kind === 'tags') {
    if (!Array.isArray(value.tags)) return undefined
    const tags: string[] = []
    for (const raw of value.tags.slice(0, FOREST_GRANT_FORM_LIMITS.values)) {
      if (typeof raw !== 'string') continue
      const tag = cleanTagScopeValue(raw)
      if (tag !== undefined) tags.push(tag)
    }
    return { kind: 'tags', tags: uniqueValues(tags) }
  }
  return undefined
}

function parseGrant(value: unknown): ForestGrantView | undefined {
  if (!isDict(value)) return undefined
  const agentId = safeAgentId(value.agentId)
  if (!agentId || typeof value.enabled !== 'boolean' || !isMode(value.mode)) return undefined
  const scope = parseScope(value.scope)
  if (!scope) return undefined
  if (!isTime(value.createdAt) || !isTime(value.updatedAt)) return undefined
  if (hasOwn(value, 'agentName') && typeof value.agentName !== 'string') return undefined
  if (hasOwn(value, 'expiresAt') && !isTime(value.expiresAt)) return undefined
  if (hasOwn(value, 'revokedAt') && !isTime(value.revokedAt)) return undefined
  const agentName = typeof value.agentName === 'string' ? safeAgentName(value.agentName) : undefined
  return {
    agentId,
    enabled: value.enabled,
    scope,
    mode: value.mode,
    createdAt: value.createdAt as string,
    updatedAt: value.updatedAt as string,
    ...(agentName !== undefined && { agentName }),
    ...(isTime(value.expiresAt) && { expiresAt: value.expiresAt }),
    ...(isTime(value.revokedAt) && { revokedAt: value.revokedAt }),
  }
}

function parsePrompt(value: unknown): ForestPromptView | undefined {
  if (!isDict(value)) return undefined
  const agentId = safeAgentId(value.agentId)
  if (!agentId || (value.state !== 'asked' && value.state !== 'declined') || !isTime(value.askedAt)) return undefined
  if (hasOwn(value, 'agentName') && typeof value.agentName !== 'string') return undefined
  if (hasOwn(value, 'declinedAt') && !isTime(value.declinedAt)) return undefined
  const agentName = typeof value.agentName === 'string' ? safeAgentName(value.agentName) : undefined
  return {
    agentId,
    state: value.state,
    askedAt: value.askedAt,
    ...(agentName !== undefined && { agentName }),
    ...(isTime(value.declinedAt) && { declinedAt: value.declinedAt }),
  }
}

/**
 * Validates a `GET /api/forest-grants` answer (or the status part of a write answer): only `grants` and `prompts`
 * arrays are read and each row is validated field by field. An invalid row, a row without a safe id, or a second
 * row for an agent that already appeared makes the list `incomplete`: rows of an agent that appears twice are all
 * dropped (one of them could be the wrong permission) and the card says the list is not whole and disables every
 * change instead of claiming who can read. Undefined when the answer carries no readable `grants` list.
 */
export function parseForestGrantsStatus(value: unknown): ForestGrantsStatusView | undefined {
  if (!isDict(value) || !Array.isArray(value.grants)) return undefined
  if (value.prompts !== undefined && value.prompts !== null && !Array.isArray(value.prompts)) return undefined
  const grantCounts = new Map<string, number>()
  const parsedGrants: ForestGrantView[] = []
  let dropped = 0
  for (const row of value.grants) {
    const grant = parseGrant(row)
    if (!grant) { dropped += 1; continue }
    grantCounts.set(grant.agentId, (grantCounts.get(grant.agentId) ?? 0) + 1)
    parsedGrants.push(grant)
  }
  const grants = parsedGrants.filter(grant => grantCounts.get(grant.agentId) === 1)
  const duplicated = parsedGrants.length - grants.length
  const promptCounts = new Map<string, number>()
  const parsedPrompts: ForestPromptView[] = []
  for (const row of Array.isArray(value.prompts) ? value.prompts : []) {
    const prompt = parsePrompt(row)
    if (!prompt) { dropped += 1; continue }
    promptCounts.set(prompt.agentId, (promptCounts.get(prompt.agentId) ?? 0) + 1)
    parsedPrompts.push(prompt)
  }
  const prompts = parsedPrompts.filter(prompt => promptCounts.get(prompt.agentId) === 1)
  const incomplete = dropped > 0 || duplicated > 0 || parsedPrompts.length !== prompts.length
  return { grants, prompts, incomplete }
}

/** Whether two scopes name the same thing, ignoring order and case of folders and tags (as the store compares them). */
export function sameForestGrantScope(a: ForestGrantScopeView, b: ForestGrantScopeView): boolean {
  if (a.kind !== b.kind) return false
  if (a.kind === 'all' || b.kind === 'all') return true
  const key = (scope: ForestGrantScopeView) => (scope.kind === 'folders' ? scope.folders : scope.kind === 'tags' ? scope.tags : []).map(value => value.toLowerCase()).sort()
  const left = key(a)
  const right = key(b)
  return left.length === right.length && left.every((value, index) => value === right[index])
}

/**
 * Whether a grant write's answer shows exactly the yes that was confirmed: a complete status whose grant for the
 * agent is enabled, not revoked, and carries the requested scope, mode, expiry and (when given) name. Anything else
 * — the agent missing, another scope, an older expiry — is not success.
 */
export function grantAnswerMatches(status: ForestGrantsStatusView, agentId: string, request: ForestGrantRequest): boolean {
  if (status.incomplete) return false
  const matches = status.grants.filter(grant => grant.agentId === agentId)
  if (matches.length !== 1) return false
  const grant = matches[0]!
  if (!grant.enabled || grant.revokedAt !== undefined) return false
  if (grant.mode !== request.mode) return false
  if (!sameForestGrantScope(grant.scope, request.scope)) return false
  if ((grant.expiresAt ?? undefined) !== (request.expiresAt ?? undefined)) return false
  if (request.agentName !== undefined && grant.agentName !== request.agentName) return false
  return true
}

/** Whether a revoke write's answer shows the target agent revoked and switched off, in a complete status. */
export function revokeAnswerMatches(status: ForestGrantsStatusView, agentId: string): boolean {
  if (status.incomplete) return false
  const matches = status.grants.filter(grant => grant.agentId === agentId)
  if (matches.length !== 1) return false
  const grant = matches[0]!
  return grant.revokedAt !== undefined && !grant.enabled
}

export type ForestGrantState = 'active' | 'disabled' | 'expired' | 'revoked'

/** The state the daemon would apply on the next read (same order as `ForestReadGrants.accessState`). */
export function forestGrantState(
  grant: Pick<ForestGrantView, 'enabled' | 'expiresAt' | 'revokedAt'>,
  now: number = Date.now(),
): ForestGrantState {
  if (grant.revokedAt !== undefined) return 'revoked'
  if (!grant.enabled) return 'disabled'
  if (grant.expiresAt !== undefined) {
    const until = Date.parse(grant.expiresAt)
    if (!Number.isFinite(until) || until <= now) return 'expired'
  }
  return 'active'
}

/** The name the agent is known by plus its id, or the id alone. Both were validated before this is called. */
export function agentLabel(agent: { agentId: string; agentName?: string }): string {
  return agent.agentName ? `${agent.agentName} (${agent.agentId})` : agent.agentId
}

/**
 * The scope in words. `limit` is the number of values shown before `+N more`: a list row caps at twelve, while a
 * save confirmation passes `Infinity` so every selected value is listed before the owner confirms.
 */
function scopeDescription(scope: ForestGrantScopeView, limit: number = SCOPE_VALUES_SHOWN): string {
  if (scope.kind === 'all') return COPY.scopeAll
  const values = scope.kind === 'folders' ? scope.folders : scope.tags
  if (values.length === 0) return COPY.scopeNothing
  const taken = Number.isFinite(limit) ? Math.max(0, Math.floor(limit)) : values.length
  const shown = values.slice(0, taken).join(', ')
  const rest = values.length - Math.min(values.length, taken)
  const more = rest > 0 ? `, ${COPY.moreValues.replace('{count}', String(rest))}` : ''
  const prefix = scope.kind === 'folders' ? COPY.scopeFoldersPrefix : COPY.scopeTagsPrefix
  return `${prefix}: ${shown}${more}`
}

const modeDescription = (mode: ForestGrantModeValue) => (mode === 'propose' ? COPY.modePropose : COPY.modeReadOnly)

const STATE_LABEL: Record<ForestGrantState, string> = {
  active: COPY.stateActive, disabled: COPY.stateDisabled, expired: COPY.stateExpired, revoked: COPY.stateRevoked,
}
const STATE_TONE: Record<ForestGrantState, StatusTone> = {
  active: 'success', disabled: 'warning', expired: 'warning', revoked: 'destructive',
}
const STATE_NOTE: Record<ForestGrantState, string | undefined> = {
  active: undefined, disabled: COPY.disabledNote, expired: COPY.expiredNote, revoked: COPY.revokedNote,
}

const FORM_ERROR_TEXT: Record<ForestGrantFormError, string> = {
  agentId: COPY.errAgentId,
  agentName: COPY.errAgentName,
  scopeKind: COPY.errScopeKind,
  foldersEmpty: COPY.errFoldersEmpty,
  tagsEmpty: COPY.errTagsEmpty,
  folderValue: COPY.errFolderValue,
  tagValue: COPY.errTagValue,
  scopeTooMany: COPY.errScopeTooMany,
  mode: COPY.errMode,
  expiry: COPY.errExpiry,
}

type WriteKind = 'grant' | 'revoke'
type WriteFailure = WriteKind | 'unconfirmed'
const WRITE_FAILURE_TEXT: Record<WriteFailure, string> = {
  grant: COPY.grantFailed, revoke: COPY.revokeFailed, unconfirmed: COPY.unconfirmedNotice,
}

const EMPTY_FORM: ForestGrantFormInput = {
  agentId: '', agentName: '', scopeKind: '', scopeValues: '', mode: 'read-only', expiresDate: '',
}

interface GrantReview {
  agentId: string
  label: string
  request: ForestGrantRequest
  replacing?: ForestGrantView
}

function Row({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-baseline justify-between gap-3 text-sm">
      <span className="muted">{label}</span>
      <span className="text-right break-all">{value}</span>
    </div>
  )
}

interface GrantRowProps {
  grant: ForestGrantView
  headingId: string
  busy: boolean
  confirming: boolean
  onAskRevoke: () => void
  onCancelRevoke: () => void
  onConfirmRevoke: () => void
  onChangeAccess: () => void
}

function GrantRow({ grant, headingId, busy, confirming, onAskRevoke, onCancelRevoke, onConfirmRevoke, onChangeAccess }: GrantRowProps) {
  const { t, locale } = useI18n()
  const state = forestGrantState(grant)
  const label = agentLabel(grant)
  const note = STATE_NOTE[state]

  return (
    <li className="card space-y-2" data-grant-agent={grant.agentId} data-grant-state={state}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 id={headingId} className="font-medium break-all">{label}</h3>
        <StatusPill tone={STATE_TONE[state]}>{STATE_LABEL[state]}</StatusPill>
      </div>
      <Row label={COPY.scopeLabel} value={scopeDescription(grant.scope)} />
      <Row label={COPY.modeLabel} value={modeDescription(grant.mode)} />
      <Row label={COPY.expiresLabel} value={grant.expiresAt !== undefined ? formatMoment(locale, grant.expiresAt) : COPY.neverExpires} />
      <Row label={COPY.updatedLabel} value={formatMoment(locale, grant.updatedAt)} />
      {note !== undefined && <p className="text-warning text-sm">{note}</p>}

      {confirming ? (
        <div className="card space-y-2" role="group" aria-label={COPY.revokeConfirm}>
          <p className="font-medium">{COPY.revokeQuestion.replace('{agent}', label)}</p>
          <p className="muted text-sm">{COPY.revokeExplain}</p>
          <div className="flex flex-wrap gap-2">
            <button type="button" className="btn danger" disabled={busy} onClick={onConfirmRevoke}>{COPY.revokeConfirm}</button>
            <button type="button" className="btn" disabled={busy} onClick={onCancelRevoke}>{t('Cancel')}</button>
          </div>
        </div>
      ) : (
        <div className="flex flex-wrap gap-2">
          {state !== 'revoked' && (
            <button type="button" className="btn danger" disabled={busy} onClick={onAskRevoke}>{COPY.revokeAsk}</button>
          )}
          <button type="button" className="btn" disabled={busy} onClick={onChangeAccess}>{COPY.changeAsk}</button>
        </div>
      )}
    </li>
  )
}

interface PromptRowProps {
  prompt: ForestPromptView
  busy: boolean
  onAllow: () => void
}

function PromptRow({ prompt, busy, onAllow }: PromptRowProps) {
  const { locale } = useI18n()
  const asked = prompt.state === 'asked'
  const label = agentLabel(prompt)
  const when = asked ? prompt.askedAt : prompt.declinedAt ?? prompt.askedAt

  return (
    <li className="space-y-1" data-prompt-agent={prompt.agentId} data-prompt-state={prompt.state}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="font-medium break-all">{label}</h3>
        <StatusPill tone={asked ? 'warning' : 'neutral'}>{asked ? COPY.promptAskedState : COPY.promptDeclinedState}</StatusPill>
      </div>
      <p className="muted text-sm">{asked ? COPY.promptAskedLine : COPY.promptDeclinedLine}</p>
      <Row label={asked ? COPY.promptAskedAt : COPY.promptDeclinedAt} value={formatMoment(locale, when)} />
      <button type="button" className="btn" disabled={busy} onClick={onAllow}>{COPY.promptAllow}</button>
    </li>
  )
}

/**
 * Shows every saved Memory Forest read permission with its scope, mode and state (deny by default), the agents
 * asking for access, an inline two-step revoke confirmation per agent, and an explicit allow / change form with
 * schema validation and a confirmation step. See the top of this file for the wiring and the permission contract.
 */
export function ForestGrantsCard({ client, workspaceKey, heading = COPY.heading }: ForestGrantsCardProps) {
  const { t, locale } = useI18n()
  const idBase = useId()
  const alive = useRef(false)
  const generation = useRef(0)
  const abortRef = useRef<AbortController | undefined>(undefined)
  const busyRef = useRef(true)
  const statusRef = useRef<ForestGrantsStatusView | undefined>(undefined)
  const [status, setStatusState] = useState<ForestGrantsStatusView | undefined>(undefined)
  const [busy, setBusyState] = useState(true)
  const [failure, setFailure] = useState<'none' | 'load' | 'refresh'>('none')
  const [pending, setPending] = useState<WriteKind | undefined>(undefined)
  const [notice, setNotice] = useState<WriteKind | undefined>(undefined)
  const [writeFailure, setWriteFailure] = useState<WriteFailure | undefined>(undefined)
  const [revoking, setRevoking] = useState<string | undefined>(undefined)
  const [formOpen, setFormOpen] = useState(false)
  const [formLock, setFormLock] = useState(false)
  const [formEditing, setFormEditing] = useState<string | undefined>(undefined)
  const [form, setForm] = useState<ForestGrantFormInput>(EMPTY_FORM)
  const [formError, setFormError] = useState<ForestGrantFormError | undefined>(undefined)
  const [review, setReview] = useState<GrantReview | undefined>(undefined)

  // A change is only possible on a complete, freshly read list: an incomplete answer or a failed refresh leaves the
  // card read-only (Refresh stays available) instead of acting on an unverified view.
  const writable = status !== undefined && failure !== 'refresh' && status.incomplete !== true
  const writableRef = useRef(false)
  writableRef.current = writable
  const locked = busy || !writable

  const setBusy = useCallback((value: boolean) => {
    busyRef.current = value
    setBusyState(value)
  }, [])
  const applyStatus = useCallback((value: ForestGrantsStatusView | undefined) => {
    statusRef.current = value
    setStatusState(value)
  }, [])

  /** Reads the list. `reset` is for a new source: everything the previous source showed or opened is cleared. */
  const run = useCallback(async (source: ForestGrantsClient, reset: boolean) => {
    const mine = ++generation.current
    abortRef.current?.abort()
    const controller = new AbortController()
    abortRef.current = controller
    if (reset) {
      applyStatus(undefined)
      setPending(undefined)
      setNotice(undefined)
      setWriteFailure(undefined)
      setRevoking(undefined)
      setFormOpen(false)
      setFormLock(false)
      setFormEditing(undefined)
      setForm(EMPTY_FORM)
      setFormError(undefined)
      setReview(undefined)
    }
    // Any read (a refresh too) invalidates an open confirmation or save review: the list under it may have changed.
    setReview(undefined)
    setRevoking(undefined)
    setBusy(true)
    setFailure('none')
    let next: ForestGrantsStatusView | undefined
    try {
      const value = await source.load(controller.signal)
      if (!alive.current || mine !== generation.current) return
      next = parseForestGrantsStatus(value)
    } catch {
      next = undefined
    }
    if (!alive.current || mine !== generation.current) return
    if (next) applyStatus(next)
    // Without a previous readable list there is nothing to keep, so the failure is a load failure.
    setFailure(next ? 'none' : reset || statusRef.current === undefined ? 'load' : 'refresh')
    setBusy(false)
  }, [applyStatus, setBusy])

  // A new client or workspace key is a new source: abort the old read, clear what it showed, read again. A late
  // answer of the old read fails the generation check and is ignored; a failure of the new read leaves nothing old.
  useEffect(() => {
    alive.current = true
    void run(client, true)
    return () => {
      alive.current = false
      generation.current += 1
      abortRef.current?.abort()
    }
  }, [run, client, workspaceKey])

  /**
   * Runs one write. Reads and writes are serialized: a write only starts while nothing is loading or pending and the
   * shown list is complete and fresh; it aborts and supersedes any read in flight (so a list answer can never land
   * after the write's own status). Success is claimed only when the answer is a complete status and `verify` finds
   * exactly the outcome that was confirmed in it; without a readable status, on a different outcome, or when the
   * call rejects, the card says the outcome is unconfirmed and reads the list again — only a generic sentence is
   * shown; a refused or lost reply never promises that nothing changed.
   */
  const perform = useCallback(async (kind: WriteKind, call: () => Promise<unknown>, verify: (status: ForestGrantsStatusView) => boolean) => {
    if (busyRef.current || !writableRef.current) return
    const mine = ++generation.current
    abortRef.current?.abort()
    setBusy(true)
    setPending(kind)
    setNotice(undefined)
    setWriteFailure(undefined)
    let next: ForestGrantsStatusView | undefined
    let threw = false
    try {
      const value = await call()
      if (!alive.current || mine !== generation.current) return
      next = parseForestGrantsStatus(value)
    } catch {
      threw = true
    }
    if (!alive.current || mine !== generation.current) return
    if (!threw && next && verify(next)) {
      applyStatus(next)
      setNotice(kind)
      setPending(undefined)
      setRevoking(undefined)
      setReview(undefined)
      setFormOpen(false)
      setFormLock(false)
      setFormEditing(undefined)
      setForm(EMPTY_FORM)
      setFormError(undefined)
      setFailure('none')
      setBusy(false)
      return
    }
    setWriteFailure(threw ? kind : 'unconfirmed')
    setPending(undefined)
    setRevoking(undefined)
    setReview(undefined)
    await run(client, false)
  }, [applyStatus, client, run, setBusy])

  const askGrant = useCallback(() => {
    if (busyRef.current || review || !writableRef.current) return
    setNotice(undefined)
    setWriteFailure(undefined)
    const built = buildForestGrantRequest(form)
    if (!built.ok) {
      setFormError(built.error)
      return
    }
    setFormError(undefined)
    const replacing = status?.grants.find(grant => grant.agentId === built.agentId)
    const agentName = built.request.agentName ?? replacing?.agentName
    setReview({
      agentId: built.agentId,
      label: agentLabel({ agentId: built.agentId, ...(agentName !== undefined && { agentName }) }),
      request: built.request,
      ...(replacing !== undefined && { replacing }),
    })
  }, [form, review, status])

  const confirmGrant = useCallback(() => {
    if (!review || busyRef.current || !writableRef.current) return
    const { agentId, request } = review
    void perform('grant', () => client.grant(agentId, request), next => grantAnswerMatches(next, agentId, request))
  }, [client, perform, review])

  const confirmRevoke = useCallback((agentId: string) => {
    if (busyRef.current || !writableRef.current) return
    void perform('revoke', () => client.revoke(agentId), next => revokeAnswerMatches(next, agentId))
  }, [client, perform])

  const openNewForm = () => {
    if (busyRef.current || !writableRef.current) return
    setNotice(undefined)
    setWriteFailure(undefined)
    setFormError(undefined)
    setReview(undefined)
    setForm(EMPTY_FORM)
    setFormLock(false)
    setFormEditing(undefined)
    setFormOpen(true)
  }

  const openChangeForm = (grant: ForestGrantView) => {
    if (busyRef.current || !writableRef.current) return
    setNotice(undefined)
    setWriteFailure(undefined)
    setFormError(undefined)
    setReview(undefined)
    setForm({
      agentId: grant.agentId,
      agentName: grant.agentName ?? '',
      scopeKind: grant.scope.kind,
      scopeValues: grant.scope.kind === 'folders' ? grant.scope.folders.join('\n') : grant.scope.kind === 'tags' ? grant.scope.tags.join('\n') : '',
      mode: grant.mode,
      expiresDate: grant.expiresAt !== undefined && Date.parse(grant.expiresAt) > Date.now() ? localDateValue(grant.expiresAt) : '',
    })
    setFormLock(true)
    setFormEditing(agentLabel(grant))
    setFormOpen(true)
  }

  const openPromptForm = (prompt: ForestPromptView) => {
    if (busyRef.current || !writableRef.current) return
    setNotice(undefined)
    setWriteFailure(undefined)
    setFormError(undefined)
    setReview(undefined)
    setForm({
      agentId: prompt.agentId, agentName: prompt.agentName ?? '', scopeKind: '', scopeValues: '', mode: 'read-only', expiresDate: '',
    })
    setFormLock(true)
    setFormEditing(undefined)
    setFormOpen(true)
  }

  const closeForm = () => {
    if (busyRef.current) return
    setFormOpen(false)
    setReview(undefined)
    setFormError(undefined)
    setForm(EMPTY_FORM)
    setFormLock(false)
    setFormEditing(undefined)
  }

  const changeForm = (patch: Partial<ForestGrantFormInput>) => {
    setFormError(undefined)
    setForm(previous => ({ ...previous, ...patch }))
  }

  const grants = status?.grants ?? []
  const prompts = status?.prompts ?? []
  const now = Date.now()
  const activeCount = grants.filter(grant => forestGrantState(grant, now) === 'active').length
  const loading = busy && status === undefined && failure === 'none'
  const counts = COPY.summary.replace('{active}', String(activeCount)).replace('{total}', String(grants.length))
  // Never present unverified data as current: an incomplete list says it is unverified, and a failed refresh keeps
  // the last loaded list marked as not verified (writes stay disabled in both cases).
  const summary = status === undefined ? ''
    : status.incomplete ? COPY.summaryIncomplete
      : failure === 'refresh' ? COPY.summaryStale.replace('{active}', String(activeCount)).replace('{total}', String(grants.length))
        : grants.length === 0 ? COPY.summaryNone
          : counts

  const question = review
    ? (review.replacing ? COPY.reviewQuestionChange : COPY.reviewQuestionNew).replace('{agent}', review.label)
    : ''
  const currentPermission = review?.replacing
    ? `${STATE_LABEL[forestGrantState(review.replacing, now)]} — ${scopeDescription(review.replacing.scope, Number.POSITIVE_INFINITY)}, ${modeDescription(review.replacing.mode)}`
    : ''

  const allowButton = (
    <button type="button" className="btn" disabled={locked} onClick={openNewForm}>{COPY.allowAgent}</button>
  )

  return (
    <section role="region" aria-label={heading} aria-busy={busy} data-pending={pending ?? 'none'} className="forest-grants-card card space-y-3">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="font-medium">{heading}</h2>
        <div className="flex flex-wrap gap-2">
          {status !== undefined && !formOpen && grants.length > 0 && (
            <button type="button" className="btn" disabled={locked} onClick={openNewForm}>{COPY.allowAgent}</button>
          )}
          <button type="button" className="btn" disabled={busy} onClick={() => void run(client, false)}>
            <RefreshCw aria-hidden="true" className={busy ? 'animate-spin' : undefined} />{t('Refresh')}
          </button>
        </div>
      </header>
      <p className="muted text-sm">{COPY.intro}</p>

      {loading && <p role="status" className="muted">{t('Loading…')}</p>}
      {status === undefined && failure !== 'none' && !busy && (
        <div className="space-y-2">
          <p role="alert" className="text-warning">{COPY.loadFailed}</p>
          <button type="button" className="btn" disabled={busy} onClick={() => void run(client, false)}>{t('Try again')}</button>
        </div>
      )}
      {status !== undefined && failure === 'refresh' && (
        <div className="space-y-2">
          <p role="alert" className="text-warning">{COPY.refreshFailed}</p>
          <button type="button" className="btn" disabled={busy} onClick={() => void run(client, false)}>{t('Try again')}</button>
        </div>
      )}
      {status !== undefined && status.incomplete && (
        <p role="alert" className="text-warning text-sm">{COPY.incompleteNotice}</p>
      )}

      {status !== undefined && (
        <p className="text-sm" data-grant-summary="true">{summary}</p>
      )}

      {notice === 'grant' && <p role="status" className="text-sm">{COPY.grantedNotice}</p>}
      {notice === 'revoke' && <p role="status" className="text-sm">{COPY.revokedNotice}</p>}
      {writeFailure !== undefined && <p role="alert" className="text-warning text-sm">{WRITE_FAILURE_TEXT[writeFailure]}</p>}

      {status !== undefined && grants.length === 0 && (
        <EmptyState title={COPY.emptyTitle} description={COPY.emptyDescription} action={allowButton} level={3} />
      )}

      {grants.length > 0 && (
        <ul className="space-y-2" aria-label={COPY.heading}>
          {grants.map((grant, index) => (
            <GrantRow
              key={grant.agentId}
              grant={grant}
              headingId={`${idBase}-grant-${index}`}
              busy={locked}
              confirming={revoking === grant.agentId}
              onAskRevoke={() => { if (!busyRef.current && writableRef.current) { setNotice(undefined); setWriteFailure(undefined); setRevoking(grant.agentId) } }}
              onCancelRevoke={() => { if (!busyRef.current) setRevoking(undefined) }}
              onConfirmRevoke={() => confirmRevoke(grant.agentId)}
              onChangeAccess={() => openChangeForm(grant)}
            />
          ))}
        </ul>
      )}

      {status !== undefined && prompts.length > 0 && (
        <section className="space-y-2" aria-label={COPY.promptsHeading}>
          <h3 className="font-medium">{COPY.promptsHeading}</h3>
          <ul className="space-y-2">
            {prompts.map(prompt => (
              <PromptRow key={prompt.agentId} prompt={prompt} busy={locked} onAllow={() => openPromptForm(prompt)} />
            ))}
          </ul>
        </section>
      )}

      {formOpen && (
        <form
          className="card space-y-3"
          aria-label={formEditing !== undefined ? COPY.formHeadingChange.replace('{agent}', formEditing) : COPY.formHeadingNew}
          onSubmit={event => { event.preventDefault(); askGrant() }}
        >
          <h3 className="font-medium">
            {formEditing !== undefined ? COPY.formHeadingChange.replace('{agent}', formEditing) : COPY.formHeadingNew}
          </h3>

          {review ? (
            <div className="space-y-2" role="group" aria-label={COPY.reviewGroup}>
              <p className="font-medium">{question}</p>
              {review.replacing !== undefined && (
                <p className="muted text-sm">{COPY.reviewReplace.replace('{current}', currentPermission)}</p>
              )}
              <Row label={COPY.agentLabel} value={review.label} />
              <Row label={COPY.scopeLabel} value={scopeDescription(review.request.scope, Number.POSITIVE_INFINITY)} />
              <Row label={COPY.modeLabel} value={modeDescription(review.request.mode)} />
              <Row
                label={COPY.expiresLabel}
                value={review.request.expiresAt !== undefined ? formatMoment(locale, review.request.expiresAt) : COPY.neverExpires}
              />
              <div className="flex flex-wrap gap-2">
                <button type="button" className="btn primary" disabled={locked} onClick={confirmGrant}>
                  {review.replacing !== undefined ? COPY.reviewSave : COPY.reviewAllow}
                </button>
                <button type="button" className="btn" disabled={busy} onClick={() => setReview(undefined)}>{t('Cancel')}</button>
              </div>
            </div>
          ) : (
            <>
              <p className="muted text-sm">{COPY.formIntro}</p>
              <label className="block space-y-1">
                <span>{COPY.agentIdLabel}</span>
                <input
                  className="field"
                  value={form.agentId}
                  readOnly={formLock}
                  disabled={locked}
                  spellCheck={false}
                  autoComplete="off"
                  placeholder={COPY.agentIdPlaceholder}
                  onChange={event => changeForm({ agentId: event.target.value })}
                />
              </label>
              {formLock && <p className="muted text-sm">{COPY.agentIdLockedNote}</p>}

              <label className="block space-y-1">
                <span>{COPY.agentNameLabel}</span>
                <input
                  className="field"
                  value={form.agentName ?? ''}
                  disabled={locked}
                  spellCheck={false}
                  autoComplete="off"
                  placeholder={COPY.agentNamePlaceholder}
                  onChange={event => changeForm({ agentName: event.target.value })}
                />
              </label>

              <div className="space-y-1">
                <p className="text-sm">{COPY.scopeKindLabel}</p>
                <SegmentedControl
                  label={COPY.scopeKindLabel}
                  value={form.scopeKind}
                  options={[
                    { value: 'all', label: COPY.scopeAllOption },
                    { value: 'folders', label: COPY.scopeFoldersOption },
                    { value: 'tags', label: COPY.scopeTagsOption },
                  ]}
                  onChange={value => changeForm({ scopeKind: value, scopeValues: value === form.scopeKind ? form.scopeValues : '' })}
                  disabled={locked}
                />
              </div>

              {form.scopeKind === 'folders' && (
                <label className="block space-y-1">
                  <span>{COPY.foldersLabel}</span>
                  <textarea
                    className="field"
                    rows={3}
                    value={form.scopeValues ?? ''}
                    disabled={locked}
                    spellCheck={false}
                    placeholder={COPY.foldersPlaceholder}
                    onChange={event => changeForm({ scopeValues: event.target.value })}
                  />
                  <span className="muted text-sm">{COPY.foldersHint}</span>
                </label>
              )}
              {form.scopeKind === 'tags' && (
                <label className="block space-y-1">
                  <span>{COPY.tagsLabel}</span>
                  <textarea
                    className="field"
                    rows={3}
                    value={form.scopeValues ?? ''}
                    disabled={locked}
                    spellCheck={false}
                    placeholder={COPY.tagsPlaceholder}
                    onChange={event => changeForm({ scopeValues: event.target.value })}
                  />
                  <span className="muted text-sm">{COPY.tagsHint}</span>
                </label>
              )}

              <div className="space-y-1">
                <p className="text-sm">{COPY.modeChoiceLabel}</p>
                <SegmentedControl
                  label={COPY.modeChoiceLabel}
                  value={form.mode}
                  options={[
                    { value: 'read-only', label: COPY.modeReadOnlyOption },
                    { value: 'propose', label: COPY.modeProposeOption },
                  ]}
                  onChange={value => changeForm({ mode: value })}
                  disabled={locked}
                />
                {form.mode === 'propose' && <p className="muted text-sm">{COPY.modeProposeHint}</p>}
              </div>

              <label className="block space-y-1">
                <span>{COPY.expiresFieldLabel}</span>
                <input
                  className="field"
                  type="date"
                  value={form.expiresDate ?? ''}
                  disabled={locked}
                  onChange={event => changeForm({ expiresDate: event.target.value })}
                />
                <span className="muted text-sm">{COPY.expiresHint}</span>
              </label>

              {formError !== undefined && <p role="alert" className="text-warning text-sm">{FORM_ERROR_TEXT[formError]}</p>}

              <div className="flex flex-wrap gap-2">
                <button type="submit" className="btn primary" disabled={locked}>{COPY.reviewButton}</button>
                <button type="button" className="btn" disabled={busy} onClick={closeForm}>{COPY.formClose}</button>
              </div>
            </>
          )}
        </form>
      )}

    </section>
  )
}
