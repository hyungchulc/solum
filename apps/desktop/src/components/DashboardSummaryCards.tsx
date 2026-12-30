import { RefreshCw } from 'lucide-react'
import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { formatMoment, formatNumber, useI18n, type SupportedLocale } from '../i18n'

/**
 * The landing dashboard's read-only summary cards (`#519`, Slice 5) — one card per section of
 * `GET /api/dashboard/summary` (`packages/daemon/src/dashboardSummary.ts`).
 *
 * The daemon already answers with counts, booleans, provider ids and UTC timestamps only, each section isolated
 * (`{ available: false }` on its own store error, the error itself never in the answer). This component keeps that
 * boundary: it renders only the fields typed below (anything else in the answer is ignored), shows an unavailable
 * section as a plain "Unavailable" card without touching its neighbours, and never shows the text of a thrown error
 * or of a rejected request — a failure is only "could not be loaded / refreshed" with a retry.
 *
 * Wiring: the component owns no network call and no `api.ts` method, so it does not touch the shared API file that
 * other lanes edit. The screen that places it passes the loader as a prop:
 *
 * ```tsx
 * <DashboardSummaryCards loadSummary={(signal) => api.dashboardSummary(signal)} />
 * ```
 *
 * Section titles and row labels are English text for now: the locale catalogs (`i18n/locales/*`) are a hot file with
 * no owner since #385 merged (AGENTS.md §1), so this lane does not edit them. Shared state words (Loading…, Refresh,
 * Try again, Unavailable, Connected, …) use the existing catalog keys through `t()`.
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
  /** Loads the whole summary. Rejections are shown only as a generic failure, never with their message. */
  loadSummary: DashboardSummaryLoader
  /** Accessible name of the region and its visible heading. */
  heading?: string
}

/** True only for a section that answered `available: true`; a missing or damaged section is not. */
const isAvailable = <T extends object>(section: T | DashboardSectionUnavailable | null | undefined): section is T & { available: true } =>
  !!section && typeof section === 'object' && (section as { available?: unknown }).available === true

/** A count that is safe to show: a finite number, otherwise 0. */
const num = (value: unknown): number => (typeof value === 'number' && Number.isFinite(value) ? value : 0)

/** A UTC ISO time as the app's own short date and time; undefined when absent or unreadable. */
const timeText = (value: unknown, locale: SupportedLocale): string | undefined => {
  if (typeof value !== 'string' || !value.trim()) return undefined
  return Number.isFinite(Date.parse(value)) ? formatMoment(locale, value) : undefined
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
      <span className="muted">{label}</span>
      <span className="text-right tabular-nums">{value}</span>
    </div>
  )
}

function ForestProposalsCard({ value, idPrefix }: { value: DashboardForestProposals | DashboardSectionUnavailable; idPrefix: string }) {
  const { locale } = useI18n()
  const ready = isAvailable<DashboardForestProposals>(value)
  const decided = ready ? timeText(value.lastDecidedAt, locale) : undefined
  return (
    <Card section="forestProposals" title="Memory Forest proposals" id={`${idPrefix}-forestProposals`} ready={ready}>
      {ready && <>
        <Row label="Pending" value={formatNumber(locale, num(value.pending))} />
        <Row label="Approved" value={formatNumber(locale, num(value.approved))} />
        <Row label="Rejected" value={formatNumber(locale, num(value.rejected))} />
        {typeof value.stale === 'number' && <Row label="Changed since proposed" value={formatNumber(locale, num(value.stale))} />}
        {decided && <Row label="Last decided" value={decided} />}
      </>}
    </Card>
  )
}

function ModelSuggestionsCard({ value, idPrefix }: { value: DashboardModelSuggestions | DashboardSectionUnavailable; idPrefix: string }) {
  const { locale } = useI18n()
  const ready = isAvailable<DashboardModelSuggestions>(value)
  const providers = ready && value.byProvider && typeof value.byProvider === 'object'
    ? Object.entries(value.byProvider).filter(([, count]) => num(count) > 0).sort((a, b) => num(b[1]) - num(a[1]) || a[0].localeCompare(b[0]))
    : []
  const checked = ready ? timeText(value.checkedAt, locale) : undefined
  return (
    <Card section="modelSuggestions" title="New model suggestions" id={`${idPrefix}-modelSuggestions`} ready={ready}>
      {ready && <>
        {value.enabled === false && <p className="muted">Off in Settings</p>}
        <Row label="Waiting" value={formatNumber(locale, num(value.pending))} />
        {providers.length > 0 && <Row label="By provider" value={providers.map(([provider, count]) => `${provider} ${formatNumber(locale, num(count))}`).join(', ')} />}
        {num(value.requiresConsent) > 0 && <Row label="Needs consent" value={formatNumber(locale, num(value.requiresConsent))} />}
        {num(value.mutedProviders) > 0 && <Row label="Muted providers" value={formatNumber(locale, num(value.mutedProviders))} />}
        {value.baseline === true && <p className="muted">First check — the models already here were recorded.</p>}
        {checked && <Row label="Checked" value={checked} />}
      </>}
    </Card>
  )
}

function ConnectionsCard({ value, idPrefix }: { value: DashboardConnections | DashboardSectionUnavailable; idPrefix: string }) {
  const { t, locale } = useI18n()
  const ready = isAvailable<DashboardConnections>(value)
  const google = ready && isAvailable<DashboardGoogleConnections>(value.google) ? value.google : undefined
  return (
    <Card section="connections" title="Connections" id={`${idPrefix}-connections`} ready={ready}>
      {ready && <>
        <Row label="Connected services" value={formatNumber(locale, num(value.connectedServices))} />
        <Row label="Active grants" value={formatNumber(locale, num(value.activeGrants))} />
        {google ? <>
          <Row label="Google account" value={google.connected ? t('Connected') : t('Not connected')} />
          <Row label="Google services readable" value={`${formatNumber(locale, num(google.readGrantedCount))} / ${formatNumber(locale, num(google.totalBuiltServices))}`} />
          {num(google.attentionCount) > 0 && <Row label="Google needs attention" value={formatNumber(locale, num(google.attentionCount))} />}
          <Row label="Google Drive Picker" value={google.pickerConfigured ? `${formatNumber(locale, num(google.pickedCount))} picked` : 'Not set up'} />
        </> : <Row label="Google account" value={t('Unavailable')} />}
      </>}
    </Card>
  )
}

function CliPermissionsCard({ value, idPrefix }: { value: DashboardCliPermissions | DashboardSectionUnavailable; idPrefix: string }) {
  const { t, locale } = useI18n()
  const ready = isAvailable<DashboardCliPermissions>(value)
  const probed = ready ? timeText(value.lastProbedAt, locale) : undefined
  return (
    <Card section="cliPermissions" title="CLI permissions" id={`${idPrefix}-cliPermissions`} ready={ready}>
      {ready && <>
        <Row label={t('Manual')} value={formatNumber(locale, num(value.manual))} />
        <Row label={t('Auto')} value={formatNumber(locale, num(value.auto))} />
        <Row label="Bypass" value={formatNumber(locale, num(value.bypass))} />
        <Row label="Capability probes" value={formatNumber(locale, num(value.probesCount))} />
        <Row label="Last probe" value={probed ?? t('Never')} />
      </>}
    </Card>
  )
}

function LayoutsCard({ value, idPrefix }: { value: DashboardLayouts | DashboardSectionUnavailable; idPrefix: string }) {
  const { t, locale } = useI18n()
  const ready = isAvailable<DashboardLayouts>(value)
  const describe = (state: DashboardLayoutState | undefined) => {
    if (!state || state.usedDefault !== false) return t('Default')
    const at = timeText(state.updatedAt, locale)
    return at ? `${t('Saved')} · ${at}` : t('Saved')
  }
  return (
    <Card section="layouts" title="Workspace layouts" id={`${idPrefix}-layouts`} ready={ready}>
      {ready && <>
        <Row label="Sidebar layout" value={describe(value.sidebar)} />
        <Row label="Dashboard layout" value={describe(value.dashboard)} />
      </>}
    </Card>
  )
}

function TaskRoutingCard({ value, idPrefix }: { value: DashboardTaskRouting | DashboardSectionUnavailable; idPrefix: string }) {
  const { t, locale } = useI18n()
  const ready = isAvailable<DashboardTaskRouting>(value)
  const audit = ready && value.audit && typeof value.audit === 'object' ? value.audit : undefined
  const decided = timeText(audit?.lastDecidedAt, locale)
  return (
    <Card section="taskRouting" title="Task routing" id={`${idPrefix}-taskRouting`} ready={ready}>
      {ready && <>
        <Row label="Decisions" value={formatNumber(locale, num(audit?.total))} />
        <Row label="Last 24 hours" value={formatNumber(locale, num(audit?.last24h))} />
        <Row label="Last 7 days" value={formatNumber(locale, num(audit?.last7d))} />
        <Row label="Last decided" value={decided ?? t('Never')} />
      </>}
    </Card>
  )
}

function TeamRbacCard({ value, idPrefix }: { value: DashboardTeamRbac | DashboardSectionUnavailable; idPrefix: string }) {
  const { t, locale } = useI18n()
  const ready = isAvailable<DashboardTeamRbac>(value)
  const team = ready && value.teamEnabled === true
  return (
    <Card section="teamRbac" title="Team access" id={`${idPrefix}-teamRbac`} ready={ready}>
      {ready && (team ? <>
        <Row label="Policy active" value={value.hasActivePolicy ? t('Yes') : t('No')} />
        <Row label="Policies" value={formatNumber(locale, num(value.policyCount))} />
        <Row label="People with roles" value={formatNumber(locale, num(value.membershipCount))} />
      </> : <p className="muted">Personal workspace — no team policies.</p>)}
    </Card>
  )
}

/**
 * Shows the seven sections of `GET /api/dashboard/summary` as compact cards: a section that answered
 * `available: true` shows its counts, a section that did not shows only "Unavailable" while its neighbours stay.
 * Offers refresh, and retry when the first read fails. A rejected load is shown as a generic message only.
 */
export function DashboardSummaryCards({ loadSummary, heading = 'Dashboard summary' }: DashboardSummaryCardsProps) {
  const { t, locale } = useI18n()
  const baseId = useId()
  const loader = useRef(loadSummary)
  loader.current = loadSummary
  const alive = useRef(false)
  const generation = useRef(0)
  const abortRef = useRef<AbortController | undefined>(undefined)
  const [summary, setSummary] = useState<DashboardSummary | undefined>(undefined)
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
      if (next && typeof next === 'object') setSummary(next)
      else setFailed(true)
    } catch {
      // A rejection's message can carry a path, SQL or token: the card says only that the read failed.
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

  const generatedAt = summary ? timeText(summary.generatedAt, locale) : undefined

  return (
    <section role="region" aria-label={heading} aria-busy={busy} className="dashboard-summary-cards space-y-3">
      <header className="flex items-center justify-between gap-3">
        <h2 className="font-medium">{heading}</h2>
        <button type="button" className="btn" disabled={busy} onClick={() => void load()}>
          <RefreshCw aria-hidden="true" className={busy ? 'animate-spin' : undefined}/>{t('Refresh')}
        </button>
      </header>
      {!summary && busy && <p role="status" className="muted">{t('Loading…')}</p>}
      {!summary && failed && !busy && (
        <div role="alert" className="card space-y-2">
          <p>The dashboard summary could not be loaded.</p>
          <button type="button" className="btn" onClick={() => void load()}>{t('Try again')}</button>
        </div>
      )}
      {summary && <>
        {failed && (
          <div role="alert" className="card space-y-2">
            <p>The dashboard summary could not be refreshed. The last loaded summary is shown.</p>
            <button type="button" className="btn" onClick={() => void load()}>{t('Try again')}</button>
          </div>
        )}
        {generatedAt && <p className="muted">{t('As of {time}', { time: generatedAt })}</p>}
        <div style={{ display: 'grid', gap: 12, gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))' }}>
          <ForestProposalsCard value={summary.forestProposals} idPrefix={baseId}/>
          <ModelSuggestionsCard value={summary.modelSuggestions} idPrefix={baseId}/>
          <ConnectionsCard value={summary.connections} idPrefix={baseId}/>
          <CliPermissionsCard value={summary.cliPermissions} idPrefix={baseId}/>
          <LayoutsCard value={summary.layouts} idPrefix={baseId}/>
          <TaskRoutingCard value={summary.taskRouting} idPrefix={baseId}/>
          <TeamRbacCard value={summary.teamRbac} idPrefix={baseId}/>
        </div>
      </>}
    </section>
  )
}
