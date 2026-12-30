import { RefreshCw } from 'lucide-react'
import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { formatMoment, formatNumber, useI18n, type SupportedLocale } from '../i18n'

/**
 * The landing dashboard's read-only summary cards (`519`, Slice 5) — one card per section of
 * `GET /api/dashboard/summary` (`packages/daemon/src/dashboardSummary.ts`).
 *
 * The daemon already answers with counts, booleans, provider ids and UTC timestamps only, each section isolated
 * (`{ available: false }` on its own store error, the error itself never in the answer). This component keeps that
 * boundary: every section is validated before anything of it is shown — only the fields typed below are read, a
 * missing or invalid count/boolean is "unknown", never 0 or false, and a section that does not validate is shown as a
 * plain "Unavailable" card without touching its neighbours. It never shows the text of a thrown error or of a
 * rejected request — a failure is only "could not be loaded / refreshed" with a retry.
 *
 * The read is the component's source: when `loadSummary` (or `workspaceKey`) changes, the old read is aborted, what it
 * showed is cleared at once, and the new source is read — a late answer from the previous workspace is ignored and a
 * failure of the new one never leaves the previous workspace's counts on screen. Pass a stable loader (a
 * `useCallback` or the workspace's own `api` bound method) so a parent re-render does not restart the read.
 *
 * Wiring: the component owns no network call and no `api.ts` method, so it does not touch the shared API file that
 * other lanes edit. The screen that places it passes the loader as a prop:
 *
 * ```tsx
 * <DashboardSummaryCards workspaceKey={workspaceKey} loadSummary={loadSummary} />
 * ```
 *
 * Copy for the section and row labels lives in `COPY` below and is translated through the locale catalogs. Generic state words the
 * catalogs already know (Loading…, Refresh, Try again, Unavailable, Connected, Not connected, Manual, Auto, Saved,
 * Default, Never, Unknown, Yes, No) keep using `t()`.
 */

/** A section that could not be read now. Matches `DashboardSectionUnavailable` in the daemon. */
export interface DashboardSectionUnavailable {
  available: false
}

/** Memory Forest proposal queue counts (`DashboardForestProposals`), counts and a time only. */
export interface DashboardForestProposals {
  available: true
  pending: number
  approved: number
  rejected: number
  /** The most recent decision time of a decided row; absent when nothing has been decided. */
  lastDecidedAt?: string
  /** Waiting proposals whose page changed since it was made; absent when the forest cannot be read now. */
  stale?: number
}

/** New-model notices (`DashboardModelSuggestions`), the same non-recording count as the suggestions summary. */
export interface DashboardModelSuggestions {
  available: true
  enabled: boolean
  pending: number
  byProvider: Record<string, number>
  requiresConsent: number
  baseline: boolean
  checkedAt: string
  mutedProviders: number
}

/** Google Workspace status counts (`DashboardGoogleConnections`), never an account address, token or file name. */
export interface DashboardGoogleConnections {
  connected: boolean
  readGrantedCount: number
  totalBuiltServices: number
  attentionCount: number
  pickerConfigured: boolean
  pickedCount: number
}

/** Connected services and active connection grants (`DashboardConnections`); Google counts isolated on their own. */
export interface DashboardConnections {
  available: true
  connectedServices: number
  activeGrants: number
  google: ({ available: true } & DashboardGoogleConnections) | DashboardSectionUnavailable
}

/** CLI permission presets and capability probe history counts (`DashboardCliPermissions`). */
export interface DashboardCliPermissions {
  available: true
  manual: number
  auto: number
  bypass: number
  probesCount: number
  lastProbedAt: string | null
}

/** One saved-or-default layout state. */
export interface DashboardLayoutState {
  usedDefault: boolean
  updatedAt: string | null
}

/** Whether the sidebar and dashboard layouts were saved for this workspace (`DashboardLayouts`), and when. */
export interface DashboardLayouts {
  available: true
  sidebar: DashboardLayoutState
  dashboard: DashboardLayoutState
}

/** Task routing audit log (`DashboardTaskRouting`) as counts and the newest decision time only. */
export interface DashboardTaskRouting {
  available: true
  audit: { total: number; last24h: number; last7d: number; lastDecidedAt: string | null }
}

/** Team retrieval policy and role/group keys (`DashboardTeamRbac`) as counts and booleans only. */
export interface DashboardTeamRbac {
  available: true
  teamEnabled: boolean
  hasActivePolicy: boolean
  policyCount: number
  membershipCount: number
}

/** The whole `GET /api/dashboard/summary` answer, mirroring `DashboardSummary` in the daemon. */
export interface DashboardSummary {
  generatedAt: string
  forestProposals: DashboardForestProposals | DashboardSectionUnavailable
  modelSuggestions: DashboardModelSuggestions | DashboardSectionUnavailable
  connections: DashboardConnections | DashboardSectionUnavailable
  cliPermissions: DashboardCliPermissions | DashboardSectionUnavailable
  layouts: DashboardLayouts | DashboardSectionUnavailable
  taskRouting: DashboardTaskRouting | DashboardSectionUnavailable
  teamRbac: DashboardTeamRbac | DashboardSectionUnavailable
}

/** The daemon read this component asks for; the screen wires it to `GET /api/dashboard/summary`. */
export type DashboardSummaryLoader = (signal?: AbortSignal) => Promise<DashboardSummary>

export interface DashboardSummaryCardsProps {
  /** Loads the whole summary. A new function identity is a new source: the old read is aborted and cleared. */
  loadSummary: DashboardSummaryLoader
  /** The workspace (or other source) the read is for; a change clears the shown summary and reads again. */
  workspaceKey?: string
  /** Accessible name of the region and its visible heading. */
  heading?: string
  /** Only true after the actual connection/permission state is verified by the integration. */
  includeConnections?: boolean
}

/**
 * `CLI_PERMISSION_PROBES_LIMITS.max` of `packages/core/src/models/cliPermissionStore.ts` (not imported here because
 * that module loads `node:` modules). When an interrupted migration left a snapshot orphan, the daemon bounds
 * `probesCount` at this number, so a count at the bound is shown as "500 or more" and never as an exact total. The
 * test keeps this constant equal to the core one.
 */
export const CLI_PROBE_COUNT_BOUND = 500

/** The cards' copy, rendered through expressions so it can move into the locale catalogs as one block. */
const COPY = {
  forestProposals: {
    title: 'Memory Forest proposals', pending: 'Pending', approved: 'Approved', rejected: 'Rejected',
    changedSinceProposed: 'Changed since proposed', lastDecided: 'Last decided',
  },
  modelSuggestions: {
    title: 'New model suggestions', waiting: 'Waiting', byProvider: 'By provider', needsConsent: 'Needs consent',
    mutedProviders: 'Muted providers', checked: 'Checked', off: 'Off in Settings',
    baseline: 'First check — the models already here were recorded.',
  },
  connections: {
    title: 'Connections', connectedServices: 'Connected services', activeGrants: 'Active grants',
    googleAccount: 'Google account', googleReadable: 'Google services readable', googleNeedsAttention: 'Google needs attention',
    googlePicker: 'Google Drive Picker', picked: '{count} picked', notSetUp: 'Not set up',
  },
  cliPermissions: { title: 'Saved CLI permission presets', bypass: 'Bypass', probes: 'Capability probes', lastProbe: 'Last probe', orMore: '{count} or more' },
  layouts: { title: 'Workspace layouts', sidebar: 'Sidebar layout', dashboard: 'Dashboard layout' },
  taskRouting: { title: 'Task routing', decisions: 'Decisions', last24h: 'Last 24 hours', last7d: 'Last 7 days', lastDecided: 'Last decided' },
  teamRbac: {
    title: 'Saved team policies', policyActive: 'Policy enabled', policies: 'Policies', peopleWithRoles: 'People with roles',
    personal: 'Personal workspace — no team policies.',
  },
  loadFailed: 'The dashboard summary could not be loaded.',
  refreshFailed: 'The dashboard summary could not be refreshed. The last loaded summary is shown.',
} as const

type Dict = Record<string, unknown>
const isDict = (value: unknown): value is Dict => typeof value === 'object' && value !== null && !Array.isArray(value)
const isCount = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
const isBool = (value: unknown): value is boolean => typeof value === 'boolean'
const isTime = (value: unknown): value is string => typeof value === 'string' && value.trim() !== '' && Number.isFinite(Date.parse(value))
const isTimeOrNull = (value: unknown): value is string | null => value === null || isTime(value)
const isProviderCounts = (value: unknown): value is Record<string, number> => isDict(value) && Object.entries(value).every(([id,count])=>/^[a-z0-9_-]{1,64}$/i.test(id)&&isCount(count))

/** A UTC ISO time as the app's own short date and time; undefined when absent or unreadable. */
const timeText = (value: unknown, locale: SupportedLocale): string | undefined => {
  if (!isTime(value)) return undefined
  return formatMoment(locale, value)
}

/** A section that starts as `{ available: true }` and passes `valid`; anything else is not shown as data. */
function openSection(value: unknown, valid: (data: Dict) => boolean): Dict | undefined {
  if (!isDict(value) || value.available !== true || !valid(value)) return undefined
  return value
}

function forestProposalsOf(value: unknown) {
  const v = openSection(value, data => isCount(data.pending) && isCount(data.approved) && isCount(data.rejected))
  if (!v) return undefined
  return {
    pending: v.pending as number, approved: v.approved as number, rejected: v.rejected as number,
    stale: isCount(v.stale) ? v.stale : undefined,
    lastDecidedAt: isTime(v.lastDecidedAt) ? v.lastDecidedAt : undefined,
  }
}

function modelSuggestionsOf(value: unknown) {
  const v = openSection(value, data => isBool(data.enabled) && isCount(data.pending) && isProviderCounts(data.byProvider)
    && isCount(data.requiresConsent) && isBool(data.baseline) && isTime(data.checkedAt) && isCount(data.mutedProviders))
  if (!v) return undefined
  return {
    enabled: v.enabled as boolean, pending: v.pending as number, byProvider: v.byProvider as Record<string, number>,
    requiresConsent: v.requiresConsent as number, baseline: v.baseline as boolean, checkedAt: v.checkedAt as string,
    mutedProviders: v.mutedProviders as number,
  }
}

function googleOf(value: unknown) {
  const v = openSection(value, data => isBool(data.connected) && isCount(data.readGrantedCount) && isCount(data.totalBuiltServices)
    && isCount(data.attentionCount) && isBool(data.pickerConfigured) && isCount(data.pickedCount))
  if (!v) return undefined
  return {
    connected: v.connected as boolean, readGrantedCount: v.readGrantedCount as number, totalBuiltServices: v.totalBuiltServices as number,
    attentionCount: v.attentionCount as number, pickerConfigured: v.pickerConfigured as boolean, pickedCount: v.pickedCount as number,
  }
}

function connectionsOf(value: unknown) {
  const v = openSection(value, data => isCount(data.connectedServices) && isCount(data.activeGrants))
  if (!v) return undefined
  return { connectedServices: v.connectedServices as number, activeGrants: v.activeGrants as number, google: googleOf(v.google) }
}

function cliPermissionsOf(value: unknown) {
  const v = openSection(value, data => isCount(data.manual) && isCount(data.auto) && isCount(data.bypass) && isCount(data.probesCount))
  if (!v) return undefined
  return {
    manual: v.manual as number, auto: v.auto as number, bypass: v.bypass as number, probesCount: v.probesCount as number,
    lastProbedAt: v.lastProbedAt,
  }
}

function layoutStateOf(value: unknown): DashboardLayoutState | undefined {
  if (!isDict(value) || !isBool(value.usedDefault) || !isTimeOrNull(value.updatedAt)) return undefined
  return { usedDefault: value.usedDefault, updatedAt: value.updatedAt }
}

function layoutsOf(value: unknown) {
  const v = openSection(value, () => true)
  if (!v) return undefined
  const sidebar = layoutStateOf(v.sidebar), dashboard = layoutStateOf(v.dashboard)
  return sidebar && dashboard ? { sidebar, dashboard } : undefined
}

function taskRoutingOf(value: unknown) {
  const v = openSection(value, data => isDict(data.audit) && isCount(data.audit.total) && isCount(data.audit.last24h) && isCount(data.audit.last7d))
  if (!v) return undefined
  const audit = v.audit as Dict
  return {
    total: audit.total as number, last24h: audit.last24h as number, last7d: audit.last7d as number,
    lastDecidedAt: audit.lastDecidedAt,
  }
}

function teamRbacOf(value: unknown) {
  const v = openSection(value, data => isBool(data.teamEnabled) && isBool(data.hasActivePolicy) && isCount(data.policyCount) && isCount(data.membershipCount))
  if (!v) return undefined
  return {
    teamEnabled: v.teamEnabled as boolean, hasActivePolicy: v.hasActivePolicy as boolean,
    policyCount: v.policyCount as number, membershipCount: v.membershipCount as number,
  }
}

function Card({ section, title, id, ready, children }: { section: string; title: string; id: string; ready: boolean; children: ReactNode }) {
  const { t } = useI18n()
  return (
    <article className="card space-y-2" data-section={section} data-available={ready ? 'true' : 'false'} aria-labelledby={id}>
      <h3 id={id} className="font-medium">{title}</h3>
      {ready ? children : <p className="muted">{t('Unavailable')}</p>}
    </article>
  )
}

function Row({ label, value }: { label: string; value: ReactNode }) {
  return (
    <div className="flex items-baseline justify-between gap-3 text-sm">
      <span className="muted min-w-0 break-words">{label}</span>
      <span className="text-right tabular-nums min-w-0 break-words">{value}</span>
    </div>
  )
}

/** A time that is `null` (the store says "never"), a valid time, or anything else (unknown — not "never"). */
function timeValue(value: unknown, locale: SupportedLocale, t: (key: 'Never' | 'Unknown') => string): string {
  if (value === null) return t('Never')
  return timeText(value, locale) ?? t('Unknown')
}

function ForestProposalsCard({ value, idPrefix }: { value: unknown; idPrefix: string }) {
  const { t, locale } = useI18n()
  const data = forestProposalsOf(value)
  return (
    <Card section="forestProposals" title={t(COPY.forestProposals.title)} id={`${idPrefix}-forestProposals`} ready={!!data}>
      {data && <>
        <Row label={t(COPY.forestProposals.pending)} value={formatNumber(locale, data.pending)} />
        <Row label={t(COPY.forestProposals.approved)} value={formatNumber(locale, data.approved)} />
        <Row label={t(COPY.forestProposals.rejected)} value={formatNumber(locale, data.rejected)} />
        {data.stale !== undefined && <Row label={t(COPY.forestProposals.changedSinceProposed)} value={formatNumber(locale, data.stale)} />}
        {data.lastDecidedAt && <Row label={t(COPY.forestProposals.lastDecided)} value={formatMoment(locale, data.lastDecidedAt)} />}
      </>}
    </Card>
  )
}

function ModelSuggestionsCard({ value, idPrefix }: { value: unknown; idPrefix: string }) {
  const { t, locale } = useI18n()
  const data = modelSuggestionsOf(value)
  const providers = data ? Object.entries(data.byProvider).filter(([, count]) => count > 0).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])) : []
  return (
    <Card section="modelSuggestions" title={t(COPY.modelSuggestions.title)} id={`${idPrefix}-modelSuggestions`} ready={!!data}>
      {data && <>
        {!data.enabled && <p className="muted">{t(COPY.modelSuggestions.off)}</p>}
        <Row label={t(COPY.modelSuggestions.waiting)} value={formatNumber(locale, data.pending)} />
        {providers.length > 0 && <Row label={t(COPY.modelSuggestions.byProvider)} value={providers.map(([provider, count]) => `${provider} ${formatNumber(locale, count)}`).join(', ')} />}
        {data.requiresConsent > 0 && <Row label={t(COPY.modelSuggestions.needsConsent)} value={formatNumber(locale, data.requiresConsent)} />}
        {data.mutedProviders > 0 && <Row label={t(COPY.modelSuggestions.mutedProviders)} value={formatNumber(locale, data.mutedProviders)} />}
        {data.baseline && <p className="muted">{t(COPY.modelSuggestions.baseline)}</p>}
        <Row label={t(COPY.modelSuggestions.checked)} value={formatMoment(locale, data.checkedAt)} />
      </>}
    </Card>
  )
}

function ConnectionsCard({ value, idPrefix }: { value: unknown; idPrefix: string }) {
  const { t, locale } = useI18n()
  const data = connectionsOf(value)
  const google = data?.google
  return (
    <Card section="connections" title={t(COPY.connections.title)} id={`${idPrefix}-connections`} ready={!!data}>
      {data && <>
        <Row label={t(COPY.connections.connectedServices)} value={formatNumber(locale, data.connectedServices)} />
        <Row label={t(COPY.connections.activeGrants)} value={formatNumber(locale, data.activeGrants)} />
        {google ? <>
          <Row label={t(COPY.connections.googleAccount)} value={google.connected ? t('Connected') : t('Not connected')} />
          <Row label={t(COPY.connections.googleReadable)} value={`${formatNumber(locale, google.readGrantedCount)} / ${formatNumber(locale, google.totalBuiltServices)}`} />
          {google.attentionCount > 0 && <Row label={t(COPY.connections.googleNeedsAttention)} value={formatNumber(locale, google.attentionCount)} />}
          <Row label={t(COPY.connections.googlePicker)} value={google.pickerConfigured ? t(COPY.connections.picked,{count:formatNumber(locale,google.pickedCount)}) : t(COPY.connections.notSetUp)} />
        </> : <Row label={t(COPY.connections.googleAccount)} value={t('Unavailable')} />}
      </>}
    </Card>
  )
}

function CliPermissionsCard({ value, idPrefix }: { value: unknown; idPrefix: string }) {
  const { t, locale } = useI18n()
  const data = cliPermissionsOf(value)
  const probes = data && data.probesCount >= CLI_PROBE_COUNT_BOUND
    ? t(COPY.cliPermissions.orMore,{count:formatNumber(locale,CLI_PROBE_COUNT_BOUND)})
    : data ? formatNumber(locale, data.probesCount) : ''
  return (
    <Card section="cliPermissions" title={t(COPY.cliPermissions.title)} id={`${idPrefix}-cliPermissions`} ready={!!data}>
      {data && <>
        <Row label={t('Manual')} value={formatNumber(locale, data.manual)} />
        <Row label={t('Auto')} value={formatNumber(locale, data.auto)} />
        <Row label={t(COPY.cliPermissions.bypass)} value={formatNumber(locale, data.bypass)} />
        <Row label={t(COPY.cliPermissions.probes)} value={probes} />
        <Row label={t(COPY.cliPermissions.lastProbe)} value={timeValue(data.lastProbedAt, locale, t)} />
        <p className="muted">{t('Saved presets are not proof of enforcement.')}</p>
      </>}
    </Card>
  )
}

function LayoutsCard({ value, idPrefix }: { value: unknown; idPrefix: string }) {
  const { t, locale } = useI18n()
  const data = layoutsOf(value)
  const describe = (state: DashboardLayoutState) => {
    if (state.usedDefault) return t('Default')
    const at = timeText(state.updatedAt, locale)
    return at ? `${t('Saved')} · ${at}` : t('Saved')
  }
  return (
    <Card section="layouts" title={t(COPY.layouts.title)} id={`${idPrefix}-layouts`} ready={!!data}>
      {data && <>
        <Row label={t(COPY.layouts.sidebar)} value={describe(data.sidebar)} />
        <Row label={t(COPY.layouts.dashboard)} value={describe(data.dashboard)} />
      </>}
    </Card>
  )
}

function TaskRoutingCard({ value, idPrefix }: { value: unknown; idPrefix: string }) {
  const { t, locale } = useI18n()
  const data = taskRoutingOf(value)
  return (
    <Card section="taskRouting" title={t(COPY.taskRouting.title)} id={`${idPrefix}-taskRouting`} ready={!!data}>
      {data && <>
        <Row label={t(COPY.taskRouting.decisions)} value={formatNumber(locale, data.total)} />
        <Row label={t(COPY.taskRouting.last24h)} value={formatNumber(locale, data.last24h)} />
        <Row label={t(COPY.taskRouting.last7d)} value={formatNumber(locale, data.last7d)} />
        <Row label={t(COPY.taskRouting.lastDecided)} value={timeValue(data.lastDecidedAt, locale, t)} />
      </>}
    </Card>
  )
}

function TeamRbacCard({ value, idPrefix }: { value: unknown; idPrefix: string }) {
  const { t, locale } = useI18n()
  const data = teamRbacOf(value)
  return (
    <Card section="teamRbac" title={t(COPY.teamRbac.title)} id={`${idPrefix}-teamRbac`} ready={!!data}>
      {data && (data.teamEnabled ? <>
        <Row label={t(COPY.teamRbac.policyActive)} value={data.hasActivePolicy ? t('Yes') : t('No')} />
        <Row label={t(COPY.teamRbac.policies)} value={formatNumber(locale, data.policyCount)} />
        <Row label={t(COPY.teamRbac.peopleWithRoles)} value={formatNumber(locale, data.membershipCount)} />
        <p className="muted">{t('Saved policies are not proof of enforced access.')}</p>
      </> : <p className="muted">{t(COPY.teamRbac.personal)}</p>)}
    </Card>
  )
}

/**
 * Shows the seven sections of `GET /api/dashboard/summary` as compact cards: a section that answered
 * `available: true` and validates shows its counts, anything else shows only "Unavailable" while its neighbours
 * stay. Offers refresh, and retry when a read fails. A rejected load is shown as a generic message only.
 */
export function DashboardSummaryCards({ loadSummary, workspaceKey, heading, includeConnections = false }: DashboardSummaryCardsProps) {
  const { t, locale } = useI18n()
  const title = heading ?? t('Dashboard summary')
  const baseId = useId()
  const alive = useRef(false)
  const generation = useRef(0)
  const abortRef = useRef<AbortController | undefined>(undefined)
  const [summary, setSummary] = useState<DashboardSummary | undefined>(undefined)
  const [busy, setBusy] = useState(true)
  const [failed, setFailed] = useState(false)

  /** Reads the source. `reset` is for a new source: what the previous source showed is cleared before loading. */
  const run = useCallback(async (loader: DashboardSummaryLoader, reset: boolean) => {
    const mine = ++generation.current
    abortRef.current?.abort()
    const controller = new AbortController()
    abortRef.current = controller
    if (reset) setSummary(undefined)
    setBusy(true)
    setFailed(false)
    try {
      const next = await loader(controller.signal)
      if (!alive.current || mine !== generation.current) return
      if (next && typeof next === 'object') setSummary(next)
      else { if (reset) setSummary(undefined); setFailed(true) }
    } catch {
      // A rejection's message can carry a path, SQL or token: the card says only that the read failed.
      if (!alive.current || mine !== generation.current || controller.signal.aborted) return
      if (reset) setSummary(undefined)
      setFailed(true)
    } finally {
      if (alive.current && mine === generation.current) setBusy(false)
    }
  }, [])

  // A new loader or workspace key is a new source: abort the old read, clear its summary, read again. A late answer
  // of the old read fails the generation check and is ignored; a failure of the new read leaves no old counts.
  useEffect(() => {
    alive.current = true
    void run(loadSummary, true)
    return () => {
      alive.current = false
      generation.current += 1
      abortRef.current?.abort()
    }
  }, [run, loadSummary, workspaceKey])

  const generatedAt = summary ? timeText(summary.generatedAt, locale) : undefined

  return (
    <section role="region" aria-label={title} aria-busy={busy} className="dashboard-summary-cards space-y-3">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="font-medium">{title}</h2>
        <button type="button" className="btn" disabled={busy} onClick={() => void run(loadSummary, false)}>
          <RefreshCw aria-hidden="true" className={busy ? 'animate-spin' : undefined}/>{t('Refresh')}
        </button>
      </header>
      {!summary && busy && <p role="status" className="muted">{t('Loading…')}</p>}
      {!summary && failed && !busy && (
        <div role="alert" className="card space-y-2">
          <p>{t(COPY.loadFailed)}</p>
          <button type="button" className="btn" onClick={() => void run(loadSummary, true)}>{t('Try again')}</button>
        </div>
      )}
      {summary && <>
        {failed && (
          <div role="alert" className="card space-y-2">
            <p>{t(COPY.refreshFailed)}</p>
            <button type="button" className="btn" onClick={() => void run(loadSummary, false)}>{t('Try again')}</button>
          </div>
        )}
        {generatedAt && <p className="muted">{t('As of {time}', { time: generatedAt })}</p>}
        <div style={{ display: 'grid', gap: 12, gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 220px), 1fr))' }}>
          <ForestProposalsCard value={summary.forestProposals} idPrefix={baseId}/>
          <ModelSuggestionsCard value={summary.modelSuggestions} idPrefix={baseId}/>
          {includeConnections ? <ConnectionsCard value={summary.connections} idPrefix={baseId}/> : <article className="card space-y-2" data-section="connections" data-available="false" aria-label={t('Connections')}><h3 className="font-medium">{t('Connections')}</h3><p className="muted">{t('Connection status verification pending')}</p></article>}
          <CliPermissionsCard value={summary.cliPermissions} idPrefix={baseId}/>
          <LayoutsCard value={summary.layouts} idPrefix={baseId}/>
          <TaskRoutingCard value={summary.taskRouting} idPrefix={baseId}/>
          <TeamRbacCard value={summary.teamRbac} idPrefix={baseId}/>
        </div>
      </>}
    </section>
  )
}
