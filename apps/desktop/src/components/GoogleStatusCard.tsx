import { RefreshCw } from 'lucide-react'
import { useCallback, useEffect, useRef, useState } from 'react'
import { formatNumber, useI18n } from '../i18n'
import { StatusPill, type StatusTone } from './ui'

/**
 * The Google Workspace read-only status card (issue 521, slice FL).
 *
 * Standalone and network-free: no `api.ts` method and no default loader, so the shared API file that other
 * lanes edit stays untouched. The integration PR wires it in one line:
 *
 * ```tsx
 * <GoogleStatusCard workspaceKey={workspaceKey} loadStatus={loadStatus} />
 * ```
 *
 * The daemon's `GET /api/connectors/google/status` (issue 600) answers with the masked account label, each
 * service's state and `grantedRead`, the advanced whole-Drive `drive.readonly` flag, and the Drive Picker's
 * configured flag and picked-file count only — never an OAuth token, client secret, Picker API key, full
 * account address or a picked file's name or id. Every field is validated before it is shown: a missing or
 * invalid boolean/count is "unknown", never `false` or `0`, malformed service entries are validated one by
 * one (an unknown or malformed id is never echoed), any other key in an answer is ignored, and a rejected
 * read is shown only as a generic message with retry (the rejection text itself is never shown).
 *
 * The read is the component's source: when `loadStatus` (or `workspaceKey`) changes, the old read is
 * aborted, what it showed is cleared at once, and the new source is read — a late answer from the previous
 * workspace is ignored, and a failure of the new source never leaves the previous workspace's account label
 * or grants on screen. Pass a stable loader (a `useCallback` or the workspace's own bound method) so a
 * parent re-render does not restart the read.
 *
 * The daemon's `grantedRead` includes `error` (it is an active state for scope calculation), so the card
 * shows `Needs attention` first for `error`/`needs_reauth` and writes "read granted" apart from a green
 * `Read allowed` (a granted scope is not presented as verified usable access). Google Chat, with
 * `available: []` in this build, is listed as `Not supported`, never as connected or readable.
 *
 * Copy for the card lives in `COPY` below and is rendered through expressions; the locale catalogs
 * (`i18n/locales/*`) are a hot file this lane does not edit (AGENTS.md §1), so the labels move into
 * EN/KO/JA when the locale lane owns them. Generic state words the catalogs know (`Connected`,
 * `Not connected`, `Unknown`, `Refresh`, `Loading…`, `Try again`) use `t()`.
 */

/** The connection states the daemon reports for a Google service (`CONNECTOR_STATES` in core). */
export type GoogleConnectorState = 'discovered' | 'configured' | 'authenticated' | 'connected' | 'error' | 'needs_reauth' | 'revoked'
/** The capabilities a service may have (`CONNECTOR_CAPABILITIES` in core). This build offers `read` only. */
export type GoogleConnectorCapability = 'read' | 'write' | 'send'

/** One service of the Google connector, as `GoogleServiceStatusView` in `packages/daemon/src/googleStatus.ts`. */
export interface GoogleServiceStatus {
  id: string
  /** Empty for a service that is listed in the catalog but not built in this build (Google Chat). */
  available: GoogleConnectorCapability[]
  state: GoogleConnectorState
  scopesCount: number
  /** The read capability is granted: the service is active and the read scopes (or `drive.readonly`) are granted. */
  grantedRead: boolean
  /** Google Drive only: the advanced whole-Drive `drive.readonly` scope is among the granted scopes. */
  hasAdvancedDriveReadonly?: boolean
}

/** The answer of `GET /api/connectors/google/status`, as `GoogleStatusView` in the daemon. */
export interface GoogleStatusView {
  connected: boolean
  /** The account address masked by the daemon (`o***@example.com`), or null. Never a full address. */
  accountLabel: string | null
  services: GoogleServiceStatus[]
  picker: {
    configured: boolean
    pickedCount: number
    /** The stored Cloud project number. Present in the answer but never shown on this card. */
    appId?: string | null
  }
}

export type GoogleStatusLoader = (signal?: AbortSignal) => Promise<GoogleStatusView>

export interface GoogleStatusCardProps {
  /**
   * Loads `GET /api/connectors/google/status`. Required: the component owns no default request source.
   * A new function identity is a new source: the old read is aborted and cleared, and the new source is read.
   */
  loadStatus: GoogleStatusLoader
  /** The workspace (or other source) the read is for; a change clears the shown status and reads again. */
  workspaceKey?: string
  /** Accessible name of the region and its visible heading. */
  heading?: string
}

const SERVICE_NAMES: Record<string, string> = {
  gmail: 'Gmail',
  calendar: 'Google Calendar',
  drive: 'Google Drive',
  docs: 'Google Docs',
  sheets: 'Google Sheets',
  slides: 'Google Slides',
  tasks: 'Google Tasks',
  contacts: 'Google Contacts',
  chat: 'Google Chat',
  meet: 'Google Meet',
  forms: 'Google Forms',
}
const CATALOG_IDS = new Set(Object.keys(SERVICE_NAMES))

const CONNECTOR_STATES: readonly GoogleConnectorState[] = ['discovered', 'configured', 'authenticated', 'connected', 'error', 'needs_reauth', 'revoked']
const CONNECTOR_CAPABILITIES: readonly GoogleConnectorCapability[] = ['read', 'write', 'send']

/** The card's copy, rendered through expressions so it can move into the locale catalogs as one block. */
const COPY = {
  loadFailed: 'Google Workspace connections could not be loaded.',
  refreshFailed: 'Google Workspace connections could not be refreshed. The last loaded status is shown.',
  account: 'Account',
  noAccount: 'No account connected',
  labelUnavailable: 'Masked label unavailable',
  servicesTitle: 'Read-only services',
  readOnlyNote: 'Solum only reads these services. Nothing here sends, drafts or changes anything at Google.',
  noServices: 'No Google services were reported.',
  servicesUnavailable: 'Google services could not be read from this answer.',
  allowReadCount: '{allowed} of {built} allow read',
  advancedDrive: 'Advanced Drive access',
  driveGranted: 'drive.readonly granted',
  driveNotGranted: 'drive.readonly not granted',
  driveUnknown: 'drive.readonly status unknown',
  pickerTitle: 'Drive Picker',
  configured: 'Configured',
  notConfigured: 'Not configured',
  pickedFiles: 'Picked files: {count}',
  pickerNote: 'Only the count of picked files is shown, never a file name or id, and the Picker API key is never shown.',
  chip: {
    granted: 'Read allowed',
    attention: 'Needs attention',
    attentionGranted: 'Needs attention (read granted)',
    'not-granted': 'Read not granted',
    unsupported: 'Not supported',
    unknown: 'Status unknown',
    unrecognized: 'Unrecognized service',
  },
} as const

type Dict = Record<string, unknown>
const isDict = (value: unknown): value is Dict => typeof value === 'object' && value !== null && !Array.isArray(value)
const isBool = (value: unknown): value is boolean => typeof value === 'boolean'
const isCount = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
const isState = (value: unknown): value is GoogleConnectorState => typeof value === 'string' && (CONNECTOR_STATES as readonly string[]).includes(value)
const isCapabilities = (value: unknown): value is GoogleConnectorCapability[] =>
  Array.isArray(value) && value.every(item => typeof item === 'string' && (CONNECTOR_CAPABILITIES as readonly string[]).includes(item))

const fill = (text: string, params: Record<string, string | number>) =>
  text.replace(/\{(\w+)\}/g, (token, name: string) => Object.hasOwn(params, name) ? String(params[name]) : token)

/** The shapes core's `maskAccount` produces: `***`, `u***r`, or `o***@example.com`. */
const MASKED_EMAIL = /^[^@\s]\*\*\*@[^@\s]+$/
const MASKED_NAME = /^[^@\s]\*\*\*[^@\s]$/

export function isMaskedAccountLabel(value: string): boolean {
  return value === '***' || MASKED_EMAIL.test(value) || MASKED_NAME.test(value)
}

/**
 * The same masking rule as core's `maskAccount` (`owner@example.com` → `o***@example.com`). Only a value in
 * one of the exact masked shapes is kept as it is; anything else — an unmasked address, or an arbitrary
 * string that merely contains `***` — is masked again, so a full address cannot be shown even if an older
 * or faulty answer carried one.
 */
export function maskedAccountLabel(label: unknown): string | undefined {
  if (typeof label !== 'string') return undefined
  const value = label.trim()
  if (!value) return undefined
  if (isMaskedAccountLabel(value)) return value
  const at = value.indexOf('@')
  if (at > 0) return `${value[0]}***${value.slice(at)}`
  return value.length <= 2 ? '***' : `${value[0]}***${value[value.length - 1]}`
}

/** How one service chip reads: read allowed, needing attention, not granted, not built, or not validated. */
export type GoogleServiceChipState = 'granted' | 'attention' | 'not-granted' | 'unsupported' | 'unknown' | 'unrecognized'

const CHIP_TONE: Record<GoogleServiceChipState, StatusTone> = {
  granted: 'success',
  attention: 'warning',
  'not-granted': 'neutral',
  unsupported: 'neutral',
  unknown: 'neutral',
  unrecognized: 'neutral',
}

/** One validated service row of the answer. */
export interface GoogleServiceRow {
  key: string
  /** Known catalog id only; a malformed or unknown id is never echoed from the payload. */
  id?: string
  name?: string
  chip: GoogleServiceChipState
  grantedRead: boolean
  hasAdvancedDriveReadonly?: boolean
}

/** Validates one service entry on its own: a null, malformed or unknown-id entry becomes an unknown chip. */
export function googleServiceRow(entry: unknown, index: number): GoogleServiceRow {
  const key = `service-${index}`
  if (!isDict(entry) || typeof entry.id !== 'string' || !CATALOG_IDS.has(entry.id)) {
    return { key, chip: 'unrecognized', grantedRead: false }
  }
  const id = entry.id
  const name = SERVICE_NAMES[id]
  const advanced = isBool(entry.hasAdvancedDriveReadonly) ? entry.hasAdvancedDriveReadonly : undefined
  const base = { key, id, name, ...(id === 'drive' && advanced !== undefined ? { hasAdvancedDriveReadonly: advanced } : {}) }
  const available = isCapabilities(entry.available) ? entry.available : undefined
  const state = isState(entry.state) ? entry.state : undefined
  const grantedRead = isBool(entry.grantedRead) ? entry.grantedRead : undefined
  if (available === undefined || state === undefined || grantedRead === undefined || !isCount(entry.scopesCount)) {
    return { ...base, chip: 'unknown', grantedRead: grantedRead === true }
  }
  if (!available.includes('read')) return { ...base, chip: 'unsupported', grantedRead }
  // The daemon counts `error` as an active state for its granted-scope check: attention still comes first.
  if (state === 'error' || state === 'needs_reauth') return { ...base, chip: 'attention', grantedRead }
  return { ...base, chip: grantedRead ? 'granted' : 'not-granted', grantedRead }
}

function chipText(row: GoogleServiceRow): string {
  const label = row.chip === 'attention' && row.grantedRead ? COPY.chip.attentionGranted : COPY.chip[row.chip]
  return row.name ? `${row.name}: ${label}` : label
}

type AccountView = { kind: 'label'; label: string } | { kind: 'none' } | { kind: 'unknown' }

function accountViewOf(answer: Dict | undefined): AccountView {
  if (!answer || !Object.hasOwn(answer, 'accountLabel')) return { kind: 'unknown' }
  if (answer.accountLabel === null) return { kind: 'none' }
  const label = maskedAccountLabel(answer.accountLabel)
  return label ? { kind: 'label', label } : { kind: 'unknown' }
}

interface PickerView { configured?: boolean; pickedCount?: number }

function pickerViewOf(answer: Dict | undefined): PickerView | undefined {
  if (!answer || !isDict(answer.picker)) return undefined
  const view: PickerView = {}
  if (isBool(answer.picker.configured)) view.configured = answer.picker.configured
  if (isCount(answer.picker.pickedCount)) view.pickedCount = answer.picker.pickedCount
  return view
}

/**
 * Shows whether the Google account is connected, its masked label, the read-only state of each Workspace
 * service (Google Chat is listed as not supported because this build has no capability for it), whether the
 * advanced `drive.readonly` scope was granted, and the Drive Picker summary (configured, picked-file count).
 * Offers refresh while loaded and retry when the first read or a refresh fails.
 */
export function GoogleStatusCard({ loadStatus, workspaceKey, heading = 'Google Workspace' }: GoogleStatusCardProps) {
  const { t, locale } = useI18n()
  const alive = useRef(false)
  const generation = useRef(0)
  const abortRef = useRef<AbortController | undefined>(undefined)
  const [status, setStatus] = useState<Dict | undefined>(undefined)
  const [busy, setBusy] = useState(true)
  const [failed, setFailed] = useState(false)

  /** Reads the source. `reset` is for a new source: what the previous source showed is cleared first. */
  const run = useCallback(async (loader: GoogleStatusLoader, reset: boolean) => {
    const mine = ++generation.current
    abortRef.current?.abort()
    const controller = new AbortController()
    abortRef.current = controller
    if (reset) setStatus(undefined)
    setBusy(true)
    setFailed(false)
    try {
      const next = await loader(controller.signal)
      if (!alive.current || mine !== generation.current) return
      if (isDict(next)) setStatus(next)
      else { if (reset) setStatus(undefined); setFailed(true) }
    } catch {
      // A rejection can carry a path, SQL, a token or an address: the card says only that the read failed.
      if (!alive.current || mine !== generation.current || controller.signal.aborted) return
      if (reset) setStatus(undefined)
      setFailed(true)
    } finally {
      if (alive.current && mine === generation.current) setBusy(false)
    }
  }, [])

  // A new loader or workspace key is a new source: abort the old read, clear what it showed, read again. A
  // late answer of the old read fails the generation check and is ignored; a failure of the new read leaves
  // no old label or grants on screen.
  useEffect(() => {
    alive.current = true
    void run(loadStatus, true)
    return () => {
      alive.current = false
      generation.current += 1
      abortRef.current?.abort()
    }
  }, [run, loadStatus, workspaceKey])

  const answer = isDict(status) ? status : undefined
  const connected = answer && isBool(answer.connected) ? answer.connected : undefined
  const account = accountViewOf(answer)
  const rows = answer && Array.isArray(answer.services) ? answer.services.map(googleServiceRow) : undefined
  const picker = pickerViewOf(answer)
  const drive = rows?.find(row => row.id === 'drive')
  const built = rows?.filter(row => row.chip === 'granted' || row.chip === 'attention' || row.chip === 'not-granted').length ?? 0
  const allowed = rows?.filter(row => row.chip === 'granted').length ?? 0
  const hasUnknownRows = rows?.some(row => row.chip === 'unknown' || row.chip === 'unrecognized') ?? false

  return <section role="region" aria-label={heading} aria-busy={busy} className="google-status-card space-y-3">
    <header className="flex items-center justify-between gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="font-medium">{heading}</h2>
        {status && <StatusPill tone={connected === true ? 'success' : 'neutral'}>
          {connected === true ? t('Connected') : connected === false ? t('Not connected') : t('Unknown')}
        </StatusPill>}
      </div>
      <button type="button" className="btn" disabled={busy} onClick={() => void run(loadStatus, false)}>
        <RefreshCw aria-hidden="true" className={busy ? 'animate-spin' : undefined}/>{t('Refresh')}
      </button>
    </header>
    {!status && busy && <p role="status" className="muted">{t('Loading…')}</p>}
    {!status && failed && !busy && <div role="alert" className="card space-y-2">
      <p>{COPY.loadFailed}</p>
      <button type="button" className="btn" onClick={() => void run(loadStatus, true)}>{t('Try again')}</button>
    </div>}
    {status && <>
      {failed && <div role="alert" className="card space-y-2">
        <p>{COPY.refreshFailed}</p>
        <button type="button" className="btn" onClick={() => void run(loadStatus, false)}>{t('Try again')}</button>
      </div>}
      <div className="card space-y-4">
        <div className="flex flex-wrap items-center gap-2">
          <span className="muted">{COPY.account}</span>
          {account.kind === 'label' ? <span>{account.label}</span> : <span className="muted">
            {account.kind === 'none'
              ? connected === false ? COPY.noAccount : connected === true ? COPY.labelUnavailable : t('Unknown')
              : t('Unknown')}
          </span>}
        </div>
        <div className="space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3>{COPY.servicesTitle}</h3>
            {rows && <span className="muted">{hasUnknownRows ? t('Unknown') : fill(COPY.allowReadCount, { allowed, built })}</span>}
          </div>
          <p className="muted">{COPY.readOnlyNote}</p>
          {!rows ? <p className="muted">{COPY.servicesUnavailable}</p> : rows.length ? <ul className="flex flex-wrap gap-2">
            {rows.map(row => <li key={row.key} data-service={row.id} data-granted-read={row.grantedRead === true}>
              <StatusPill tone={CHIP_TONE[row.chip]}>{chipText(row)}</StatusPill>
            </li>)}
          </ul> : <p className="muted">{COPY.noServices}</p>}
        </div>
        {drive && <div className="flex flex-wrap items-center gap-2">
          <span className="muted">{COPY.advancedDrive}</span>
          <StatusPill tone={drive.hasAdvancedDriveReadonly === true ? 'warning' : 'neutral'}>
            {drive.hasAdvancedDriveReadonly === true ? COPY.driveGranted : drive.hasAdvancedDriveReadonly === false ? COPY.driveNotGranted : COPY.driveUnknown}
          </StatusPill>
        </div>}
        <div className="space-y-2 border-t pt-3">
          <h3>{COPY.pickerTitle}</h3>
          <div className="flex flex-wrap items-center gap-3">
            <StatusPill tone={picker?.configured === true ? 'success' : 'neutral'}>
              {picker?.configured === true ? COPY.configured : picker?.configured === false ? COPY.notConfigured : t('Unknown')}
            </StatusPill>
            <span>{fill(COPY.pickedFiles, { count: picker?.pickedCount !== undefined ? formatNumber(locale, picker.pickedCount) : t('Unknown') })}</span>
          </div>
          <p className="muted">{COPY.pickerNote}</p>
        </div>
      </div>
    </>}
  </section>
}
