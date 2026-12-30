import { RefreshCw } from 'lucide-react'
import { useCallback, useEffect, useRef, useState } from 'react'
import { formatNumber, useI18n, type MessageKey } from '../i18n'
import { StatusPill, type StatusTone } from './ui'

/**
 * The Google Workspace read-only status card (issue 521, slice FL).
 *
 * Standalone and network-free: no `api.ts` method and no default loader, so the shared API file that other
 * lanes edit stays untouched. The integration PR wires it in one line:
 *
 * ```tsx
 * <GoogleStatusCard loadStatus={(signal) => api.googleStatus(signal)} />
 * ```
 *
 * The daemon's `GET /api/connectors/google/status` (issue 600) answers with the masked account label, each
 * service's state and `grantedRead`, the advanced whole-Drive `drive.readonly` flag, and the Drive Picker's
 * configured flag and picked-file count only — never an OAuth token, client secret, Picker API key, full
 * account address or a picked file's name or id. This card renders only those fields (any other key in an
 * answer is ignored), masks an unmasked account label again before showing it, and turns a rejected read
 * into a generic message with retry (the rejection text itself is never shown).
 *
 * UI text goes through `t()`. Shared state words use the existing locale catalog keys; the row and chip
 * labels of this card are not in the catalogs yet because the locale catalogs (`i18n/locales/*`) are a hot
 * file this lane does not edit (AGENTS.md §1). They are still passed through `t()` as complete sentences or
 * self-contained labels: `translate()` falls back to the key itself when a catalog has no entry, so the card
 * shows English now and translates as soon as the catalog owner adds the keys, with no change here.
 */

type Translate = ReturnType<typeof useI18n>['t']

/** Text through `t()`: the catalog fallback shows the key itself until the catalog has an entry for it. */
const say = (t: Translate, key: string, params?: Record<string, string | number>) => t(key as MessageKey, params)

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
  /** The read capability is granted and usable now. */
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
  /** Loads `GET /api/connectors/google/status`. Required: the component owns no default request source. */
  loadStatus: GoogleStatusLoader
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

/** The display name of a service id from the status answer; an unknown id is shown as it is. */
export const googleServiceName = (id: string): string => SERVICE_NAMES[id] ?? id

/**
 * The same masking rule as core's `maskAccount` (`owner@example.com` → `o***@example.com`). The daemon already
 * masks the label; a value that arrives without the mask is masked here too, so the card can never show a full
 * address even if an older or faulty answer carried one.
 */
export function maskedAccountLabel(label: string | null | undefined): string | undefined {
  const value = typeof label === 'string' ? label.trim() : ''
  if (!value) return undefined
  if (value.includes('***')) return value
  const at = value.indexOf('@')
  if (at > 0) return `${value[0]}***${value.slice(at)}`
  return value.length <= 2 ? '***' : `${value[0]}***${value[value.length - 1]}`
}

/** How one service chip reads: granted read, needing attention, not granted, or not built in this build. */
export type GoogleServiceChipState = 'granted' | 'attention' | 'not-granted' | 'unsupported'

export function googleServiceChipState(service: GoogleServiceStatus): GoogleServiceChipState {
  if (!service.available?.includes('read')) return 'unsupported'
  if (service.grantedRead === true) return 'granted'
  return service.state === 'error' || service.state === 'needs_reauth' ? 'attention' : 'not-granted'
}

const CHIPS: Record<GoogleServiceChipState, { label: string; tone: StatusTone }> = {
  granted: { label: 'Read allowed', tone: 'success' },
  attention: { label: 'Needs attention', tone: 'warning' },
  'not-granted': { label: 'Read not granted', tone: 'neutral' },
  unsupported: { label: 'Not supported', tone: 'neutral' },
}

/**
 * Shows whether the Google account is connected, its masked label, the read-only state of each Workspace
 * service (Google Chat is listed as not supported because this build has no capability for it), whether the
 * advanced `drive.readonly` scope was granted, and the Drive Picker summary (configured, picked-file count).
 * Offers refresh while loaded and retry when the first read or a refresh fails.
 */
export function GoogleStatusCard({ loadStatus, heading = 'Google Workspace' }: GoogleStatusCardProps) {
  const { t, locale } = useI18n()
  const loader = useRef(loadStatus)
  loader.current = loadStatus
  const alive = useRef(false)
  const generation = useRef(0)
  const abortRef = useRef<AbortController | undefined>(undefined)
  const [status, setStatus] = useState<GoogleStatusView | undefined>(undefined)
  const [busy, setBusy] = useState(true)
  const [failed, setFailed] = useState(false)

  const load = useCallback(async () => {
    const mine = ++generation.current
    abortRef.current?.abort()
    const controller = new AbortController()
    abortRef.current = controller
    setBusy(true)
    setFailed(false)
    try {
      const next = await loader.current(controller.signal)
      if (!alive.current || mine !== generation.current) return
      if (next && typeof next === 'object') setStatus(next)
      else setFailed(true)
    } catch {
      // A rejection can carry a path, SQL, a token or an address: the card says only that the read failed.
      if (!alive.current || mine !== generation.current || controller.signal.aborted) return
      setFailed(true)
    } finally {
      if (alive.current && mine === generation.current) setBusy(false)
    }
  }, [])

  useEffect(() => {
    alive.current = true
    void load()
    return () => {
      alive.current = false
      generation.current += 1
      abortRef.current?.abort()
    }
  }, [load])

  const services = status && Array.isArray(status.services) ? status.services : []
  const picker = status?.picker && typeof status.picker === 'object' ? status.picker : { configured: false, pickedCount: 0 }
  const pickedCount = Number.isFinite(picker.pickedCount) ? Math.max(0, Math.trunc(picker.pickedCount)) : 0
  const built = services.filter(service => service.available?.includes('read'))
  const granted = built.filter(service => service.grantedRead === true)
  const accountLabel = maskedAccountLabel(status?.accountLabel)
  const drive = services.find(service => service.id === 'drive')

  return <section role="region" aria-label={heading} aria-busy={busy} className="google-status-card space-y-3">
    <header className="flex items-center justify-between gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="font-medium">{heading}</h2>
        {status && <StatusPill tone={status.connected ? 'success' : 'neutral'}>{status.connected ? t('Connected') : t('Not connected')}</StatusPill>}
      </div>
      <button type="button" className="btn" disabled={busy} onClick={() => void load()}>
        <RefreshCw aria-hidden="true" className={busy ? 'animate-spin' : undefined}/>{t('Refresh')}
      </button>
    </header>
    {!status && busy && <p role="status" className="muted">{t('Loading…')}</p>}
    {!status && failed && !busy && <div role="alert" className="card space-y-2">
      <p>{say(t, 'Google Workspace connections could not be loaded.')}</p>
      <button type="button" className="btn" onClick={() => void load()}>{t('Try again')}</button>
    </div>}
    {status && <>
      {failed && <div role="alert" className="card space-y-2">
        <p>{say(t, 'Google Workspace connections could not be refreshed. The last loaded status is shown.')}</p>
        <button type="button" className="btn" onClick={() => void load()}>{t('Try again')}</button>
      </div>}
      <div className="card space-y-4">
        <div className="flex flex-wrap items-center gap-2">
          <span className="muted">{say(t, 'Account')}</span>
          {accountLabel ? <span>{accountLabel}</span> : <span className="muted">{say(t, status.connected ? 'Masked label unavailable' : 'No account connected')}</span>}
        </div>
        <div className="space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3>{say(t, 'Read-only services')}</h3>
            <span className="muted">{say(t, '{granted} of {built} allow read', { granted: granted.length, built: built.length })}</span>
          </div>
          <p className="muted">{say(t, 'Solum only reads these services. Nothing here sends, drafts or changes anything at Google.')}</p>
          {services.length ? <ul className="flex flex-wrap gap-2">
            {services.map(service => {
              const chip = googleServiceChipState(service)
              const view = CHIPS[chip]
              return <li key={service.id} data-service={service.id} data-granted-read={service.grantedRead === true}>
                <StatusPill tone={view.tone}>{say(t, '{service}: {state}', { service: googleServiceName(service.id), state: say(t, view.label) })}</StatusPill>
              </li>
            })}
          </ul> : <p className="muted">{say(t, 'No Google services were reported.')}</p>}
        </div>
        {drive && <div className="flex flex-wrap items-center gap-2">
          <span className="muted">{say(t, 'Advanced Drive access')}</span>
          <StatusPill tone={drive.hasAdvancedDriveReadonly === true ? 'warning' : 'neutral'}>
            {say(t, drive.hasAdvancedDriveReadonly === true ? 'drive.readonly granted' : 'drive.readonly not granted')}
          </StatusPill>
        </div>}
        <div className="space-y-2 border-t pt-3">
          <h3>{say(t, 'Drive Picker')}</h3>
          <div className="flex flex-wrap items-center gap-3">
            <StatusPill tone={picker.configured === true ? 'success' : 'neutral'}>{say(t, picker.configured === true ? 'Configured' : 'Not configured')}</StatusPill>
            <span>{say(t, 'Picked files: {count}', { count: formatNumber(locale, pickedCount) })}</span>
          </div>
          <p className="muted">{say(t, 'Only the count of picked files is shown, never a file name or id, and the Picker API key is never shown.')}</p>
        </div>
      </div>
    </>}
  </section>
}
