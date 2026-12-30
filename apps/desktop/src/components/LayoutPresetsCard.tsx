import { Download, RefreshCw, Upload } from 'lucide-react'
import { useCallback, useEffect, useId, useRef, useState, type KeyboardEvent } from 'react'
import {
  LAYOUT_EXPORT_FORMAT, LAYOUT_EXPORT_VERSION, LAYOUT_IMPORT_MAX_BYTES, LAYOUT_KINDS, LAYOUT_PRESET_IDS, type LayoutExportDocument,
  type LayoutKind, type LayoutPresetCatalog, type LayoutPresetId,
} from '../../../../packages/core/src/settings/layoutPresets'
import { formatMoment, formatNumber, useI18n } from '../i18n'
import { StatusPill } from './ui'

/**
 * The workspace layout presets card (issue 518 sidebar, issue 519 landing dashboard, slice FP).
 *
 * Standalone and network-free: the component owns no `api.ts` method and no default request source, so the shared
 * API file other lanes edit stays untouched. The screen that places it passes a typed `client` and the workspace:
 *
 * ```tsx
 * <LayoutPresetsCard workspaceKey={workspaceKey} client={layoutClient} />
 * ```
 *
 * The client is the daemon's workspace layout routes (`packages/daemon/src/layoutRoutes.ts`):
 * - `listPresets(signal)` → `GET /api/layouts/presets` (`layoutPresetCatalog()`: the built-in presets of both kinds);
 * - `getLayout(kind, signal)` → `GET /api/layouts/:kind` (`WorkspaceLayoutEntry`: the stored layout with `usedDefault`,
 *   `repaired`, `ignored`, `updatedAt`);
 * - `resetLayout(kind, presetId, signal)` → `POST /api/layouts/:kind/reset` with `{ presetId }` and the app's
 *   `X-Solum-Request: 1` header (403 without it; `default` removes the stored row, `minimal` / `focus` store that
 *   preset's layout);
 * - `exportLayout(kind, signal)` → `GET /api/layouts/:kind/export` (one `solum-layout` v1 document);
 * - `importLayout(kind, document, signal)` → `POST /api/layouts/:kind/import` with the document as the JSON body and
 *   `X-Solum-Request: 1`.
 *
 * What the card offers for the selected kind (Sidebar / Dashboard tabs):
 * - the built-in presets as the catalog lists them. `minimal` and `focus` are applied in one step; the `default`
 *   preset is the Reset control — resetting removes the stored layout on the server — and asks for an explicit
 *   second step (Reset → a confirmation with Confirm reset / Cancel, Escape cancels, focus starts on the confirm
 *   button and returns to Reset on Cancel) before `resetLayout(kind, 'default')` is called;
 * - the current layout state: `Default` when nothing is stored (or it could not be read), otherwise `Saved` and when
 *   it was last saved, plus a note when the stored layout had to be repaired on read;
 * - export (through `saveExport` when the screen gives one, otherwise the export JSON is shown on the card to copy)
 *   and import of one `solum-layout` v1 file of the same kind. A chosen file larger than the daemon's 1 MiB
 *   export limit (`LAYOUT_IMPORT_MAX_BYTES`) is refused before anything is read from it.
 *
 * Reads and writes are serialized: while a read (initial load or refresh) or a change is in flight every action
 * button, the file input and Refresh are disabled and their handlers return, so a refresh snapshot can never land
 * after — and overwrite — the layout a change just applied.
 *
 * Every answer is validated before anything of it is shown: preset ids, kinds, booleans and times are checked, an
 * unknown preset id or a mismatched kind is never rendered, and a change answer is accepted only when it names the
 * requested kind (and preset). A rejected request or a malformed answer is shown only as a generic message — the
 * text of a thrown error or a rejected response is never rendered. The card keeps no secret of its own: layouts
 * are local workspace data, and the export text is exactly the document the daemon returned (validated).
 *
 * The read is the component's source: when `client` (by identity) or `workspaceKey` changes, the reads in flight
 * are aborted, what the card showed is cleared at once (presets, layout states, anything confirming, any notice or
 * export text), and the new source is read. A late answer of the previous source is ignored, and a failure of the
 * new source never leaves the previous workspace's presets or layout states on screen. Pass a stable client
 * (`useMemo` or an object built once per workspace) so a parent re-render does not restart the read.
 *
 * Copy for the new labels and messages lives in `COPY` below and is rendered through expressions. The locale
 * catalogs (`i18n/locales/*`) are a hot file this lane does not edit (AGENTS.md §1), so the new strings move into
 * EN/KO/JA when the locale lane owns them. Words the catalogs already know (`Sidebar`, `Dashboard`, `Default`,
 * `Saved`, `Reset`, `Cancel`, `Refresh`, `Loading…`, `Try again`, `Unavailable`) use `t()`.
 */

export type { LayoutKind, LayoutPresetId }

/** One layout as the daemon reads or saves it (`WorkspaceLayoutEntry` in core): what is used and what happened. */
export interface LayoutEntryView {
  /** The default layout is used: nothing is stored, or the stored value could not be read. */
  usedDefault: boolean
  /** The stored value differed from the clean layout and was repaired on read. */
  repaired: boolean
  /** How many stored sections, items or cards were left out on read. */
  ignored: number
  /** When the layout was last saved (UTC ISO), or null while nothing is stored. */
  updatedAt: string | null
}

/** The answer of `POST /api/layouts/:kind/reset`: the kind and preset that were applied, plus the entry. */
export interface LayoutResetAnswer extends LayoutEntryView {
  kind: LayoutKind
  presetId: LayoutPresetId
  layout: unknown
}

/** The answer of `POST /api/layouts/:kind/import`: the kind that was imported, plus the entry. */
export interface LayoutImportAnswer extends LayoutEntryView {
  kind: LayoutKind
  layout: unknown
}

/** The typed daemon client the screen passes in. Each method forwards `signal` to the request. */
export interface LayoutPresetsClient {
  /** `GET /api/layouts/presets` — the built-in presets and schema of both kinds. */
  listPresets(signal?: AbortSignal): Promise<LayoutPresetCatalog>
  /** `GET /api/layouts/:kind` — the stored layout of one kind, restored safely. */
  getLayout(kind: LayoutKind, signal?: AbortSignal): Promise<LayoutEntryView & { layout: unknown }>
  /** `POST /api/layouts/:kind/reset` with `{ presetId }` — `default` removes the stored row, other presets store theirs. */
  resetLayout(kind: LayoutKind, presetId: LayoutPresetId, signal?: AbortSignal): Promise<LayoutResetAnswer>
  /** `GET /api/layouts/:kind/export` — one `solum-layout` v1 export document of the stored (or default) layout. */
  exportLayout(kind: LayoutKind, signal?: AbortSignal): Promise<LayoutExportDocument<unknown>>
  /** `POST /api/layouts/:kind/import` — imports one export document of the same kind. */
  importLayout(kind: LayoutKind, document: unknown, signal?: AbortSignal): Promise<LayoutImportAnswer>
}

export interface LayoutPresetsCardProps {
  /** The daemon client above. A new object identity is a new source: reads in flight are aborted, cleared and read again. */
  client: LayoutPresetsClient
  /** The workspace the reads are for; a change clears the shown state and reads again. */
  workspaceKey?: string
  /** Accessible name of the region and its visible heading. */
  heading?: string
  /**
   * Saves an export document to a file through the app's own file dialog. Without it the export JSON is shown in a
   * read-only field on the card so it can be copied. A rejection is shown as a generic "could not be saved" notice.
   */
  saveExport?: (file: { kind: LayoutKind; filename: string; text: string }) => void | Promise<void>
}

/** The card's copy, rendered through expressions so it can move into the locale catalogs as one block. */
const COPY = {
  heading: 'Layout presets',
  tabsLabel: 'Layout kind',
  currentLayout: 'Current layout',
  repaired: 'The stored layout was repaired when it was read ({count} ignored).',
  presetsTitle: 'Built-in presets',
  presetNames: { default: 'Default', minimal: 'Minimal', focus: 'Focus' },
  presetNotes: {
    sidebar: {
      default: 'All built-in pages in their usual sections.',
      minimal: 'Only Home, Connections and Security.',
      focus: 'The everyday pages; Rules and Usage are hidden.',
    },
    dashboard: {
      default: 'All dashboard cards in the default order.',
      minimal: 'Only the live activity card, full width.',
      focus: 'Live activity, today’s calendar and notes; the rest are hidden.',
    },
  },
  apply: 'Apply',
  applyLabel: 'Apply the {preset} preset to the {kind} layout',
  resetLabel: 'Reset the {kind} layout to the default',
  resetConfirm: 'Reset the {kind} layout to the default? Your current layout will be replaced.',
  confirmGroup: 'Confirm reset of the {kind} layout',
  confirmReset: 'Confirm reset',
  ioTitle: 'Export and import',
  ioNote: 'An export is one JSON file of this layout; an import reads such a file of the same kind.',
  export: 'Export',
  exportLabel: 'Export the {kind} layout',
  exportTextLabel: 'Exported {kind} layout JSON',
  import: 'Import',
  importLabel: 'Import a {kind} layout file',
  notices: {
    applied: 'The {kind} layout was set to the {preset} preset.',
    resetDone: 'The {kind} layout was reset to the default.',
    changeFailed: 'The {kind} layout could not be changed.',
    imported: 'The {kind} layout was imported.',
    importFailed: 'The {kind} layout could not be imported. Choose a Solum {kind} layout export file.',
    importTooLarge: 'The {kind} layout could not be imported. A layout export file can be at most {limit}.',
    exported: 'The {kind} layout was exported.',
    exportFailed: 'The {kind} layout could not be exported.',
    saveFailed: 'The exported {kind} layout could not be saved.',
  },
  loadFailed: 'The layout presets could not be loaded.',
  refreshFailed: 'The layout presets could not be refreshed. The last loaded presets are shown.',
} as const

type Dict = Record<string, unknown>
const isDict = (value: unknown): value is Dict => typeof value === 'object' && value !== null && !Array.isArray(value)
const isBool = (value: unknown): value is boolean => typeof value === 'boolean'
const isCount = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
const isTime = (value: unknown): value is string => typeof value === 'string' && value.trim() !== '' && Number.isFinite(Date.parse(value))
const isPresetId = (value: unknown): value is LayoutPresetId => typeof value === 'string' && (LAYOUT_PRESET_IDS as readonly string[]).includes(value)

const fill = (text: string, params: Record<string, string | number>) =>
  text.replace(/\{(\w+)\}/g, (token, name: string) => Object.hasOwn(params, name) ? String(params[name]) : token)

/** The preset ids each kind offers, validated against the known presets; undefined when the answer is unusable. */
export interface LayoutPresetView {
  sidebar: LayoutPresetId[]
  dashboard: LayoutPresetId[]
}

/** Reads `GET /api/layouts/presets` strictly: only known preset ids of the matching kind, in the order given. */
export function presetCatalogOf(value: unknown): LayoutPresetView | undefined {
  if (!isDict(value)) return undefined
  const presets = value.presets
  if (!isDict(presets)) return undefined
  const idsOf = (kind: LayoutKind): LayoutPresetId[] | undefined => {
    const raw = presets[kind]
    if (!Array.isArray(raw)) return undefined
    const ids: LayoutPresetId[] = []
    for (const item of raw) {
      if (!isDict(item) || item.kind !== kind || !isPresetId(item.id) || ids.includes(item.id)) continue
      ids.push(item.id)
    }
    return ids.length > 0 ? ids : undefined
  }
  const sidebar = idsOf('sidebar'), dashboard = idsOf('dashboard')
  return sidebar && dashboard ? { sidebar, dashboard } : undefined
}

/** Reads one layout entry of `kind`; a mismatched `kind` field, a missing boolean or an unreadable time is refused. */
export function layoutEntryOf(value: unknown, kind: LayoutKind): (LayoutEntryView & { layout: Dict }) | undefined {
  if (!isDict(value) || !isDict(value.layout)) return undefined
  if (Object.hasOwn(value, 'kind') && value.kind !== kind) return undefined
  if (!isBool(value.usedDefault)) return undefined
  const updatedAt = value.updatedAt === null ? null : isTime(value.updatedAt) ? value.updatedAt : undefined
  if (updatedAt === undefined) return undefined
  return {
    layout: value.layout,
    usedDefault: value.usedDefault,
    updatedAt,
    repaired: isBool(value.repaired) ? value.repaired : false,
    ignored: isCount(value.ignored) ? value.ignored : 0,
  }
}

/** Accepts the answer of a reset or import only when it names the requested kind (and preset). */
function acceptedChangeOf(value: unknown, kind: LayoutKind, presetId?: LayoutPresetId): LayoutEntryView | undefined {
  if (!isDict(value) || value.kind !== kind) return undefined
  if (presetId !== undefined && value.presetId !== presetId) return undefined
  const entry = layoutEntryOf(value, kind)
  if (!entry) return undefined
  return { usedDefault: entry.usedDefault, repaired: entry.repaired, ignored: entry.ignored, updatedAt: entry.updatedAt }
}

/** One export document of `kind`, serialized as readable JSON; anything else is refused. */
export function exportTextOf(value: unknown, kind: LayoutKind): string | undefined {
  if (!isDict(value)) return undefined
  if (value.format !== LAYOUT_EXPORT_FORMAT || value.formatVersion !== LAYOUT_EXPORT_VERSION) return undefined
  if (value.kind !== kind || !isDict(value.layout)) return undefined
  const document: LayoutExportDocument<unknown> = {
    format: LAYOUT_EXPORT_FORMAT, formatVersion: LAYOUT_EXPORT_VERSION, kind, layout: value.layout,
  }
  return JSON.stringify(document, null, 2)
}

type Settled<T> = { ok: true; value: T } | { ok: false }
/** The text of a chosen file: `Blob.text()` where the window has it, `FileReader` otherwise. */
export function readFileText(file: File): Promise<string> {
  if (typeof file.text === 'function') return file.text()
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : '')
    reader.onerror = () => reject(reader.error ?? new Error('The file could not be read.'))
    reader.readAsText(file)
  })
}
/** Runs one read, turning both a synchronous throw and a rejection into `{ ok: false }` without keeping its text. */
async function settle<T>(call: () => Promise<T>): Promise<Settled<T>> {
  try { return { ok: true, value: await call() } } catch { return { ok: false } }
}

type Notice = { tone: 'success' | 'error'; text: string }

/**
 * Shows the built-in sidebar and dashboard layout presets with their current state, applies a preset, resets to the
 * default in two explicit steps, and exports/imports one kind's layout. Every answer is validated; failures are
 * generic and never show the text of the error.
 */
export function LayoutPresetsCard({ client, workspaceKey, heading = COPY.heading, saveExport }: LayoutPresetsCardProps) {
  const { t, locale } = useI18n()
  const baseId = useId()
  const alive = useRef(false)
  const generation = useRef(0)
  const abortRef = useRef<AbortController | undefined>(undefined)
  const confirmRef = useRef<HTMLButtonElement | null>(null)
  const resetRefs = useRef<Partial<Record<LayoutKind, HTMLButtonElement | null>>>({})

  const [catalog, setCatalog] = useState<LayoutPresetView | undefined>(undefined)
  const [catalogFailed, setCatalogFailed] = useState(false)
  const [layouts, setLayouts] = useState<Partial<Record<LayoutKind, LayoutEntryView>>>({})
  const [layoutFailed, setLayoutFailed] = useState<Partial<Record<LayoutKind, true>>>({})
  const [loading, setLoading] = useState(true)
  const [tab, setTab] = useState<LayoutKind>('sidebar')
  const [pending, setPending] = useState(false)
  const [notice, setNotice] = useState<Notice | undefined>(undefined)
  const [confirming, setConfirming] = useState<LayoutKind | undefined>(undefined)
  const [exported, setExported] = useState<{ kind: LayoutKind; text: string } | undefined>(undefined)

  /** Reads the source. `reset` is for a new source: everything the previous source showed is cleared first. */
  const run = useCallback(async (source: LayoutPresetsClient, reset: boolean) => {
    const mine = ++generation.current
    abortRef.current?.abort()
    const controller = new AbortController()
    abortRef.current = controller
    setNotice(undefined)
    setConfirming(undefined)
    setExported(undefined)
    if (reset) {
      setCatalog(undefined)
      setLayouts({})
      setLayoutFailed({})
      setCatalogFailed(false)
      setPending(false)
    }
    setLoading(true)
    setCatalogFailed(false)
    const [presets, sidebar, dashboard] = await Promise.all([
      settle(() => source.listPresets(controller.signal)),
      settle(() => source.getLayout('sidebar', controller.signal)),
      settle(() => source.getLayout('dashboard', controller.signal)),
    ])
    if (!alive.current || mine !== generation.current) return
    setLoading(false)
    const view = presets.ok ? presetCatalogOf(presets.value) : undefined
    // A refresh that cannot read the presets keeps the last loaded presets on screen and says the refresh failed;
    // a new source starts from nothing.
    if (view) { setCatalog(view); setCatalogFailed(false) }
    else { if (reset) setCatalog(undefined); setCatalogFailed(true) }
    const entries: Partial<Record<LayoutKind, LayoutEntryView>> = {}
    const failed: Partial<Record<LayoutKind, true>> = {}
    for (const [kind, result] of [['sidebar', sidebar], ['dashboard', dashboard]] as const) {
      const entry = result.ok ? layoutEntryOf(result.value, kind) : undefined
      if (entry) entries[kind] = { usedDefault: entry.usedDefault, repaired: entry.repaired, ignored: entry.ignored, updatedAt: entry.updatedAt }
      else failed[kind] = true
    }
    setLayouts(entries)
    setLayoutFailed(failed)
  }, [])

  // A new client or workspace key is a new source: abort the reads in flight, clear what was shown, read again. A
  // late answer of the old source fails the generation check and is ignored.
  useEffect(() => {
    alive.current = true
    void run(client, true)
    return () => {
      alive.current = false
      generation.current += 1
      abortRef.current?.abort()
    }
  }, [run, client, workspaceKey])

  // The confirmation opens with focus on its confirm button.
  useEffect(() => {
    if (confirming) confirmRef.current?.focus()
  }, [confirming])

  const kindName = useCallback((kind: LayoutKind) => (kind === 'sidebar' ? t('Sidebar') : t('Dashboard')), [t])

  /** Runs one layout change, validating its answer before the state changes; failures stay generic. */
  const change = useCallback(async (
    perform: (signal?: AbortSignal) => Promise<unknown>,
    kind: LayoutKind,
    presetId: LayoutPresetId | undefined,
    success: string,
    failure: string,
  ) => {
    const mine = generation.current
    const signal = abortRef.current?.signal
    setPending(true)
    setNotice(undefined)
    setExported(undefined)
    try {
      const value = await perform(signal)
      if (!alive.current || mine !== generation.current) return
      const entry = acceptedChangeOf(value, kind, presetId)
      if (!entry) { setNotice({ tone: 'error', text: failure }); return }
      setLayouts(prev => ({ ...prev, [kind]: entry }))
      setLayoutFailed(prev => { const next = { ...prev }; delete next[kind]; return next })
      setNotice({ tone: 'success', text: success })
    } catch {
      // A rejection's message can carry a path, SQL or token: the card says only that the change failed.
      if (!alive.current || mine !== generation.current) return
      setNotice({ tone: 'error', text: failure })
    } finally {
      if (alive.current && mine === generation.current) setPending(false)
    }
  }, [])

  const applyPreset = (kind: LayoutKind, presetId: LayoutPresetId) => {
    if (pending || loading) return
    setConfirming(undefined)
    void change(
      signal => client.resetLayout(kind, presetId, signal), kind, presetId,
      fill(COPY.notices.applied, { kind: kindName(kind), preset: COPY.presetNames[presetId] }),
      fill(COPY.notices.changeFailed, { kind: kindName(kind) }),
    )
  }

  const beginReset = (kind: LayoutKind) => {
    if (pending || loading) return
    setNotice(undefined)
    setExported(undefined)
    setConfirming(kind)
  }

  const cancelReset = (kind: LayoutKind) => {
    setConfirming(undefined)
    resetRefs.current[kind]?.focus()
  }

  const confirmReset = (kind: LayoutKind) => {
    if (pending || loading) return
    setConfirming(undefined)
    void change(
      signal => client.resetLayout(kind, 'default', signal), kind, 'default',
      fill(COPY.notices.resetDone, { kind: kindName(kind) }),
      fill(COPY.notices.changeFailed, { kind: kindName(kind) }),
    )
  }

  const doExport = async (kind: LayoutKind) => {
    if (pending || loading) return
    const mine = generation.current
    const signal = abortRef.current?.signal
    const name = kindName(kind)
    setPending(true)
    setNotice(undefined)
    setExported(undefined)
    setConfirming(undefined)
    try {
      const value = await client.exportLayout(kind, signal)
      if (!alive.current || mine !== generation.current) return
      const text = exportTextOf(value, kind)
      if (!text) { setNotice({ tone: 'error', text: fill(COPY.notices.exportFailed, { kind: name }) }); return }
      if (saveExport) {
        try {
          await saveExport({ kind, filename: `solum-${kind}-layout.json`, text })
        } catch {
          if (alive.current && mine === generation.current) setNotice({ tone: 'error', text: fill(COPY.notices.saveFailed, { kind: name }) })
          return
        }
        if (!alive.current || mine !== generation.current) return
      } else {
        setExported({ kind, text })
      }
      setNotice({ tone: 'success', text: fill(COPY.notices.exported, { kind: name }) })
    } catch {
      if (!alive.current || mine !== generation.current) return
      setNotice({ tone: 'error', text: fill(COPY.notices.exportFailed, { kind: name }) })
    } finally {
      if (alive.current && mine === generation.current) setPending(false)
    }
  }

  const doImport = async (kind: LayoutKind, file: File | undefined) => {
    if (pending || loading || !file) return
    const mine = generation.current
    const signal = abortRef.current?.signal
    const name = kindName(kind)
    const failure = fill(COPY.notices.importFailed, { kind: name })
    setConfirming(undefined)
    setExported(undefined)
    // The size is bounded before a single byte is read, so a large accidental file cannot freeze the window; the
    // daemon refuses anything over the same limit too.
    if (file.size > LAYOUT_IMPORT_MAX_BYTES) {
      const limit = `${formatNumber(locale, LAYOUT_IMPORT_MAX_BYTES / (1024 * 1024))} MiB`
      setNotice({ tone: 'error', text: fill(COPY.notices.importTooLarge, { kind: name, limit }) })
      return
    }
    setPending(true)
    setNotice(undefined)
    setExported(undefined)
    setConfirming(undefined)
    try {
      let document: unknown
      try {
        document = JSON.parse(await readFileText(file)) as unknown
      } catch {
        if (alive.current && mine === generation.current) setNotice({ tone: 'error', text: failure })
        return
      }
      if (!alive.current || mine !== generation.current) return
      const value = await client.importLayout(kind, document, signal)
      if (!alive.current || mine !== generation.current) return
      const entry = acceptedChangeOf(value, kind)
      if (!entry) { setNotice({ tone: 'error', text: failure }); return }
      setLayouts(prev => ({ ...prev, [kind]: entry }))
      setLayoutFailed(prev => { const next = { ...prev }; delete next[kind]; return next })
      setNotice({ tone: 'success', text: fill(COPY.notices.imported, { kind: name }) })
    } catch {
      if (!alive.current || mine !== generation.current) return
      setNotice({ tone: 'error', text: fill(COPY.notices.importFailed, { kind: name }) })
    } finally {
      if (alive.current && mine === generation.current) setPending(false)
    }
  }

  const onTabKey = (event: KeyboardEvent<HTMLButtonElement>, kind: LayoutKind) => {
    let next: LayoutKind | undefined
    if (event.key === 'ArrowRight' || event.key === 'ArrowDown') next = LAYOUT_KINDS[(LAYOUT_KINDS.indexOf(kind) + 1) % LAYOUT_KINDS.length]
    else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') next = LAYOUT_KINDS[(LAYOUT_KINDS.indexOf(kind) + LAYOUT_KINDS.length - 1) % LAYOUT_KINDS.length]
    else if (event.key === 'Home') next = LAYOUT_KINDS[0]
    else if (event.key === 'End') next = LAYOUT_KINDS[LAYOUT_KINDS.length - 1]
    else return
    event.preventDefault()
    if (!next) return
    setTab(next)
    setConfirming(undefined)
    document.getElementById(`${baseId}-tab-${next}`)?.focus()
  }

  const savedText = (entry: LayoutEntryView) => {
    const at = entry.updatedAt ? formatMoment(locale, entry.updatedAt) : undefined
    return at ? `${t('Saved')} · ${at}` : t('Saved')
  }

  // Reads and writes never overlap: a refresh snapshot cannot replace the state of a change that just landed.
  const busy = loading || pending

  return (
    <section role="region" aria-label={heading} aria-busy={busy} className="layout-presets-card space-y-3">
      <header className="flex items-center justify-between gap-3">
        <h2 className="font-medium">{heading}</h2>
        <button type="button" className="btn" disabled={busy} onClick={() => void run(client, false)}>
          <RefreshCw aria-hidden="true" className={loading ? 'animate-spin' : undefined}/>{t('Refresh')}
        </button>
      </header>
      {!catalog && loading && <p role="status" className="muted">{t('Loading…')}</p>}
      {!catalog && catalogFailed && !loading && (
        <div role="alert" className="card space-y-2">
          <p>{COPY.loadFailed}</p>
          <button type="button" className="btn" disabled={pending} onClick={() => void run(client, true)}>{t('Try again')}</button>
        </div>
      )}
      {catalog && <>
        {catalogFailed && (
          <div role="alert" className="card space-y-2">
            <p>{COPY.refreshFailed}</p>
            <button type="button" className="btn" disabled={busy} onClick={() => void run(client, false)}>{t('Try again')}</button>
          </div>
        )}
        <div role="tablist" aria-label={COPY.tabsLabel} className="flex flex-wrap gap-2">
          {LAYOUT_KINDS.map(kind => (
            <button key={kind} type="button" role="tab" className="btn"
              id={`${baseId}-tab-${kind}`} aria-controls={`${baseId}-panel-${kind}`}
              aria-selected={tab === kind} tabIndex={tab === kind ? 0 : -1}
              onClick={() => { setTab(kind); setConfirming(undefined) }}
              onKeyDown={event => onTabKey(event, kind)}>
              {kindName(kind)}
            </button>
          ))}
        </div>
        {LAYOUT_KINDS.filter(kind => kind === tab).map(kind => {
          const entry = layouts[kind]
          const name = kindName(kind)
          return (
            <div key={kind} role="tabpanel" id={`${baseId}-panel-${kind}`} aria-labelledby={`${baseId}-tab-${kind}`} className="space-y-3">
              <div className="flex flex-wrap items-center gap-2">
                <span className="muted">{COPY.currentLayout}</span>
                {entry ? (
                  <StatusPill tone={entry.usedDefault ? 'neutral' : 'success'}>
                    {entry.usedDefault ? t('Default') : savedText(entry)}
                  </StatusPill>
                ) : layoutFailed[kind] ? (
                  <StatusPill tone="neutral">{t('Unavailable')}</StatusPill>
                ) : (
                  <span className="muted">{t('Loading…')}</span>
                )}
              </div>
              {entry?.repaired && <p className="muted">{fill(COPY.repaired, { count: formatNumber(locale, entry.ignored) })}</p>}
              <div className="space-y-2">
                <h3>{COPY.presetsTitle}</h3>
                <ul className="space-y-2">
                  {catalog[kind].map(presetId => (
                    <li key={presetId} className="flex flex-wrap items-center justify-between gap-2" data-preset={presetId}>
                      <div>
                        <strong>{COPY.presetNames[presetId]}</strong>
                        <p className="muted">{COPY.presetNotes[kind][presetId]}</p>
                      </div>
                      {presetId === 'default' ? (
                        <button type="button" className="btn" disabled={busy}
                          ref={element => { resetRefs.current[kind] = element }}
                          aria-label={fill(COPY.resetLabel, { kind: name })}
                          onClick={() => beginReset(kind)}>
                          {t('Reset')}
                        </button>
                      ) : (
                        <button type="button" className="btn" disabled={busy}
                          aria-label={fill(COPY.applyLabel, { preset: COPY.presetNames[presetId], kind: name })}
                          onClick={() => applyPreset(kind, presetId)}>
                          {COPY.apply}
                        </button>
                      )}
                    </li>
                  ))}
                </ul>
              </div>
              {confirming === kind && (
                <div role="group" aria-label={fill(COPY.confirmGroup, { kind: name })} className="card space-y-2"
                  onKeyDown={event => { if (event.key === 'Escape') { event.preventDefault(); cancelReset(kind) } }}>
                  <p>{fill(COPY.resetConfirm, { kind: name })}</p>
                  <div className="flex flex-wrap gap-2">
                    <button type="button" className="btn" disabled={busy} ref={confirmRef} onClick={() => confirmReset(kind)}>
                      {COPY.confirmReset}
                    </button>
                    <button type="button" className="btn" disabled={busy} onClick={() => cancelReset(kind)}>
                      {t('Cancel')}
                    </button>
                  </div>
                </div>
              )}
              <div className="space-y-2 border-t pt-3">
                <h3>{COPY.ioTitle}</h3>
                <p className="muted">{COPY.ioNote}</p>
                <div className="flex flex-wrap items-center gap-2">
                  <button type="button" className="btn" disabled={busy}
                    aria-label={fill(COPY.exportLabel, { kind: name })} onClick={() => void doExport(kind)}>
                    <Download aria-hidden="true"/>{COPY.export}
                  </button>
                  <label className={busy ? 'btn upload-disabled' : 'btn'}>
                    <Upload aria-hidden="true"/>{COPY.import}
                    <input className="sr-only" type="file" accept=".json,application/json" disabled={busy}
                      aria-label={fill(COPY.importLabel, { kind: name })}
                      onChange={event => {
                        const file = event.currentTarget.files?.[0]
                        event.currentTarget.value = ''
                        void doImport(kind, file)
                      }}/>
                  </label>
                </div>
              </div>
            </div>
          )
        })}
      </>}
      {notice && (
        <p role={notice.tone === 'error' ? 'alert' : 'status'} className="muted">{notice.text}</p>
      )}
      {exported && (
        <div className="space-y-1">
          <label className="muted" htmlFor={`${baseId}-export-text`}>
            {fill(COPY.exportTextLabel, { kind: kindName(exported.kind) })}
          </label>
          <textarea id={`${baseId}-export-text`} className="field" readOnly rows={6} value={exported.text}/>
        </div>
      )}
    </section>
  )
}
