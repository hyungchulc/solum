import { RefreshCw, Trash2 } from 'lucide-react'
import { useCallback, useEffect, useRef, useState } from 'react'
import { formatMoment, formatNumber, useI18n } from '../i18n'
import { StatusPill } from './ui'

/**
 * The Google Drive Picker picked-file registry card (issue 521, FR lane).
 *
 * `GoogleAccountsPanel` mounts it for Google Drive of one account, with that account's calls. It makes no request of
 * its own and opens no address: `client` does both, and only `client.pick` can start Google's picker in the browser.
 *
 * The daemon routes this card reads (issue 521, slices 3h and 4a):
 *
 * - `GET …/accounts/:accountId/drive/picked` answers `{ files, count, max }`, newest pick first, and `pick`: where the
 *   last pick stands, in fixed words and counts. Each file carries only `fileId`, `name`, `mimeType` and `pickedAt`.
 * - `DELETE …/accounts/:accountId/drive/picked/:fileId` answers `{ removed, files, count, max }`.
 * - `loadConfig` is for a caller with the Picker's own configuration (`GET …/drive/picker-config`, never its key).
 *   Google's picker in the browser needs none, so an account's card leaves it out and shows no state for it.
 *
 * Everything is validated before it is shown: `configured` must be a real boolean (anything else is "unknown", never
 * "not configured"), `count` and `max` must be non-negative safe integers, and each file entry is validated on its
 * own (an entry without a valid Google file id is dropped and its id is never echoed). Only the display name, the
 * MIME type and the pick time are rendered — a file id, a body, an OAuth token, an account address, the Picker API
 * key or the Cloud project number are never shown, and a failed request or removal shows only a fixed generic
 * message (the rejection text itself is never shown).
 *
 * Removing a file is an explicit two-step action: the first press changes the row to a confirmation with a confirm
 * and a cancel button, and only the confirm button calls `removePicked(fileId)`; after it succeeds the card re-reads
 * the picked list from `loadPicked` (applying the answer's own `files`/`count`/`max` first, if present). An open
 * confirmation is closed by any read (refresh, retry or a source change), the confirm button is disabled while a
 * read or another removal is in flight, and the handler itself refuses to remove while busy — so a stale
 * confirmation cannot remove a file against a list that is being replaced.
 *
 * The read is the component's source: when `client` or `workspaceKey` changes, the old reads and any removal in
 * flight are aborted, what they showed is cleared at once, and the new source is read — a late answer from the
 * previous workspace is ignored, and a failure of the new source never leaves the previous workspace's files on
 * screen. Pass a stable `client` object (a `useMemo` or the workspace's own bound methods) so a parent re-render
 * does not restart the read. When mounting, pass a `workspaceKey` that identifies the exact workspace **and** the
 * connected Google account (a reconnect or another account is a new source), and have `loadPicked` read the whole
 * bounded registry (`limit=200`, the route's maximum) rather than the default newest 50, so every picked file can be
 * removed — the card notes when the answer lists only newer entries of a larger count.
 */

/** The answer of `GET /api/connectors/google/drive/picker-config`, as `DrivePickerConfigView` in core. */
export interface DrivePickerConfigView {
  configured: boolean
  /** The stored Cloud project number. Present in the answer but never shown on this card. */
  appId?: string | null
}

/** One picked file, as `PickedDriveFile` in core. */
export interface PickedDriveFileView {
  fileId: string
  name?: string
  mimeType?: string
  /** UTC ISO 8601. */
  pickedAt: string
}

/** The answer of `GET /api/connectors/google/drive/picked`, as `PickedDriveFilesView` in the daemon. */
export interface PickedDriveFilesView {
  files: PickedDriveFileView[]
  count: number
  max: number
}

/** The answer of `DELETE /api/connectors/google/drive/picked/:fileId`. */
export interface PickedDriveRemoveResult extends PickedDriveFilesView {
  removed: boolean
}

/** The typed daemon calls this card makes. Pass a stable object so a re-render does not re-read. */
export interface DrivePickedFilesClient {
  loadConfig?: (signal?: AbortSignal) => Promise<unknown>
  loadPicked: (signal?: AbortSignal) => Promise<unknown>
  removePicked: (fileId: string, signal?: AbortSignal) => Promise<unknown>
  /** Opens Google's picker in the browser. It answers when the browser is open, not when files are chosen. */
  pick?: (signal?: AbortSignal) => Promise<{ until: string }>
}

export interface DrivePickedFilesCardProps {
  client: DrivePickedFilesClient
  /** The workspace (or other source) the reads are for; a change clears what is shown and reads again. */
  workspaceKey?: string
  /** Accessible name of the region and its visible heading. */
  heading?: string
}

type Dict = Record<string, unknown>
const isDict = (value: unknown): value is Dict => typeof value === 'object' && value !== null && !Array.isArray(value)
const isBool = (value: unknown): value is boolean => typeof value === 'boolean'
const isCount = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
const isPositive = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value > 0

/** Google's file id shape (the same bound core's `cleanPickedDriveFileId` enforces). */
const FILE_ID = /^[A-Za-z0-9_-]{1,256}$/
/** A bare, lower-cased MIME type (`type/subtype`). */
const MIME_TYPE = /^[a-z0-9.+-]+\/[a-z0-9.+-]{1,100}$/
/** Control characters (C0, DEL, C1) and format characters (bidi overrides and the like). */
const CONTROL = /[\p{Cc}\p{Cf}]/gu
/** An RFC 3339 date-time with a zone, the only shape `pickedAt` is accepted in. */
const RFC3339 = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/

/** One line, NFC-normalized, control and format characters turned into spaces, at most 300 characters. */
export function cleanPickedDisplayName(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const name = value.normalize('NFC').replace(CONTROL, ' ').replace(/\s+/g, ' ').trim().slice(0, 300).trim()
  return name || undefined
}

/** A lower-cased `type/subtype`, or undefined when the value is not one. */
export function cleanPickedMimeType(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const bare = value.normalize('NFC').replace(CONTROL, ' ').replace(/\s+/g, ' ').trim().toLowerCase().split(';')[0]?.trim()
  return bare && bare.length <= 200 && MIME_TYPE.test(bare) ? bare : undefined
}

/** A valid RFC 3339 timestamp, or undefined. */
export function cleanPickedTime(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const text = value.trim()
  if (!RFC3339.test(text)) return undefined
  return Number.isFinite(Date.parse(text)) ? text : undefined
}

/** One validated picked-file row of the answer. */
export interface PickedFileRow {
  /** A stable React key for this position in the list; the file id itself is not put in the DOM. */
  key: string
  /** Google's file id, kept for `removePicked` only and never rendered. */
  fileId: string
  name?: string
  mimeType?: string
  pickedAt?: string
}

/**
 * Validates one picked-file entry on its own: an entry that is not an object or has no valid Google file id is
 * dropped (undefined), and nothing from it is echoed.
 */
export function pickedFileRow(entry: unknown, index: number): PickedFileRow | undefined {
  if (!isDict(entry) || typeof entry.fileId !== 'string') return undefined
  const fileId = entry.fileId.trim()
  if (!FILE_ID.test(fileId)) return undefined
  const name = cleanPickedDisplayName(entry.name)
  const mimeType = cleanPickedMimeType(entry.mimeType)
  const pickedAt = cleanPickedTime(entry.pickedAt)
  return {
    key: `picked-${index}`,
    fileId,
    ...(name !== undefined && { name }),
    ...(mimeType !== undefined && { mimeType }),
    ...(pickedAt !== undefined && { pickedAt }),
  }
}

/** The validated Picker configuration of an answer. `configured` stays undefined when it is not a boolean. */
export interface ParsedPickerConfig {
  configured?: boolean
}

export function parsePickerConfig(answer: Dict): ParsedPickerConfig {
  return isBool(answer.configured) ? { configured: answer.configured } : {}
}

/** The validated picked-file list of an answer. Each field stays undefined when it does not validate. */
export interface ParsedPickedView {
  files?: PickedFileRow[]
  count?: number
  max?: number
  pick?: PickStanding
}

const PICK_ENDS = ['closed', 'late', 'stopped', 'none', 'failed'] as const
/** Where the last pick stands, in the daemon's fixed words. Anything else is no pick. */
export interface PickStanding { state: 'waiting' | 'done' | 'failed'; until?: string; why?: typeof PICK_ENDS[number]; added: number; unread: number; over: number }
function pickStanding(value: unknown): PickStanding | undefined {
  if (!isDict(value) || (value.state !== 'waiting' && value.state !== 'done' && value.state !== 'failed')) return undefined
  const why = PICK_ENDS.find(one => one === value.why), until = cleanPickedTime(value.until), count = (n: unknown) => isCount(n) ? n : 0
  return { state: value.state, ...(until && { until }), ...(why && { why }), added: count(value.added), unread: count(value.unread), over: count(value.over) }
}

export function parsePickedView(answer: Dict): ParsedPickedView {
  const parsed: ParsedPickedView = {}
  if (Array.isArray(answer.files)) {
    parsed.files = answer.files.map(pickedFileRow).filter((row): row is PickedFileRow => row !== undefined)
  }
  if (isCount(answer.count)) parsed.count = answer.count
  if (isPositive(answer.max)) parsed.max = answer.max
  const pick = pickStanding(answer.pick)
  if (pick) parsed.pick = pick
  return parsed
}

interface CardData {
  config?: ParsedPickerConfig
  picked?: ParsedPickedView
}

const mergePicked = (prev: ParsedPickedView | undefined, next: ParsedPickedView): ParsedPickedView => ({
  ...(next.files !== undefined ? { files: next.files } : prev?.files !== undefined ? { files: prev.files } : {}),
  ...(next.count !== undefined ? { count: next.count } : prev?.count !== undefined ? { count: prev.count } : {}),
  ...(next.max !== undefined ? { max: next.max } : prev?.max !== undefined ? { max: prev.max } : {}),
})

/**
 * Shows whether the Drive Picker is configured, the number of picked files kept (of the most one workspace keeps),
 * and the picked files themselves — display name, MIME type and pick time — each with a two-step Remove action.
 * Offers refresh while loaded and retry when the first read or a refresh fails.
 */
export function DrivePickedFilesCard({ client, workspaceKey, heading = 'Google Drive Picker files' }: DrivePickedFilesCardProps) {
  const { t, locale } = useI18n()
  const alive = useRef(false)
  const generation = useRef(0)
  const abortRef = useRef<AbortController | undefined>(undefined)
  const removalRef = useRef<AbortController | undefined>(undefined)
  /** Synchronous mirrors of `busy` and `removing`, so a handler cannot act on a stale render. */
  const busyRef = useRef(true)
  const removingRef = useRef(false)
  const [data, setData] = useState<CardData | undefined>(undefined)
  const [busy, setBusy] = useState(true)
  const [failed, setFailed] = useState(false)
  const [confirming, setConfirming] = useState<string | undefined>(undefined)
  const [removing, setRemoving] = useState<string | undefined>(undefined)
  const [removeFailed, setRemoveFailed] = useState(false)
  /** Until when a pick in the browser is waited for, and how the one that was started here ended. */
  const [waiting, setWaiting] = useState<string | undefined>(undefined)
  const [standing, setStanding] = useState<PickStanding | 'unopened' | undefined>(undefined)
  const [opening, setOpening] = useState(false)

  /** Reads the config and the picked list of the source. `reset` is for a new source: what was shown is cleared. */
  const run = useCallback(async (source: DrivePickedFilesClient, reset: boolean) => {
    const mine = ++generation.current
    abortRef.current?.abort()
    const controller = new AbortController()
    abortRef.current = controller
    if (reset) {
      removalRef.current?.abort()
      removingRef.current = false
      setData(undefined)
      setRemoving(undefined)
      setWaiting(undefined)
      setStanding(undefined)
      setOpening(false)
    }
    // Any read closes an open confirmation: the row it was opened on may belong to a list that is being replaced, so
    // nothing can be removed until the new answer is shown and the user opens the confirmation again.
    setConfirming(undefined)
    busyRef.current = true
    setBusy(true)
    setFailed(false)
    setRemoveFailed(false)
    try {
      const [configResult, pickedResult] = await Promise.allSettled([
        source.loadConfig?.(controller.signal),
        source.loadPicked(controller.signal),
      ])
      if (!alive.current || mine !== generation.current || controller.signal.aborted) return
      const configAnswer = configResult.status === 'fulfilled' && isDict(configResult.value) ? configResult.value : undefined
      const pickedAnswer = pickedResult.status === 'fulfilled' && isDict(pickedResult.value) ? pickedResult.value : undefined
      const configFailed = !!source.loadConfig && configAnswer === undefined
      if (configAnswer === undefined && pickedAnswer === undefined) {
        if (reset) setData(undefined)
        setFailed(true)
        return
      }
      const nextConfig = configAnswer !== undefined ? parsePickerConfig(configAnswer) : undefined
      const nextPicked = pickedAnswer !== undefined ? parsePickedView(pickedAnswer) : undefined
      setData(prev => {
        // A request that failed keeps what the last good read showed for its part; a request that answered is
        // authoritative for its part (a missing or invalid field there becomes unknown, not the old value).
        const base = reset ? undefined : prev
        return { config: nextConfig ?? base?.config, picked: nextPicked ?? base?.picked }
      })
      // A pick that was started before this card was shown again. How an earlier one ended is not told a second time.
      if (source.pick && nextPicked?.pick?.state === 'waiting' && nextPicked.pick.until) setWaiting(nextPicked.pick.until)
      if (configFailed || pickedAnswer === undefined) setFailed(true)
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

  // A new client or workspace key is a new source: abort the old reads and any removal, clear what was shown, and
  // read again. A late answer of the old source fails the generation check and is ignored.
  useEffect(() => {
    alive.current = true
    void run(client, true)
    return () => {
      alive.current = false
      generation.current += 1
      abortRef.current?.abort()
      removalRef.current?.abort()
    }
  }, [run, client, workspaceKey])

  /** Removes one picked file after the row's confirmation, then re-reads the picked list from the source. */
  const removeFile = useCallback(async (row: PickedFileRow) => {
    // A read in flight (refresh, retry or the reload after a removal) or another removal means the row the
    // confirmation was opened on may not be the list on screen: refuse until a new review and confirmation.
    if (busyRef.current || removingRef.current) return
    const mine = generation.current
    removalRef.current?.abort()
    const controller = new AbortController()
    removalRef.current = controller
    removingRef.current = true
    setRemoving(row.key)
    setRemoveFailed(false)
    let done = false
    try {
      const answer = await client.removePicked(row.fileId, controller.signal)
      if (!alive.current || mine !== generation.current || controller.signal.aborted) return
      done = true
      if (isDict(answer)) {
        const parsed = parsePickedView(answer)
        if (parsed.files !== undefined || parsed.count !== undefined || parsed.max !== undefined) {
          setData(prev => prev ? { ...prev, picked: mergePicked(prev.picked, parsed) } : prev)
        }
      }
    } catch {
      if (!alive.current || mine !== generation.current || controller.signal.aborted) return
      setConfirming(undefined)
      setRemoveFailed(true)
      return
    } finally {
      if (alive.current && mine === generation.current && removalRef.current === controller) {
        removingRef.current = false
        setRemoving(undefined)
      }
    }
    if (!done || !alive.current || mine !== generation.current) return
    setConfirming(undefined)
    await run(client, false)
  }, [client, run])

  const pickFiles = useCallback(async () => {
    if (!client.pick || busyRef.current || removingRef.current) return
    const mine = generation.current, signal = abortRef.current?.signal
    setOpening(true)
    setStanding(undefined)
    setWaiting(undefined)
    try {
      const { until } = await client.pick(signal)
      if (alive.current && mine === generation.current) setWaiting(until)
    } catch {
      if (alive.current && mine === generation.current) setStanding('unopened')
    } finally {
      if (alive.current && mine === generation.current) setOpening(false)
    }
  }, [client])

  // The answer comes back to solumd, not to this window, so the list is asked for until the pick has ended.
  useEffect(() => {
    if (!waiting) return
    const controller = new AbortController()
    let timer: ReturnType<typeof setTimeout>
    const look = async () => {
      const answer = await client.loadPicked(controller.signal).catch(() => undefined)
      if (controller.signal.aborted) return
      const parsed = isDict(answer) ? parsePickedView(answer) : undefined
      if (parsed?.pick && parsed.pick.state !== 'waiting') {
        setWaiting(undefined)
        setStanding(parsed.pick)
        // A confirmation that is open was for the list of before.
        setConfirming(undefined)
        setData(prev => ({ ...prev, picked: mergePicked(prev?.picked, parsed) }))
      } else if (Date.parse(waiting) <= Date.now()) {
        setWaiting(undefined)
        setStanding({ state: 'failed', why: 'late', added: 0, unread: 0, over: 0 })
      } else timer = setTimeout(() => void look(), 2500)
    }
    timer = setTimeout(() => void look(), 2500)
    return () => { clearTimeout(timer); controller.abort() }
  }, [client, waiting])

  const config = data?.config
  const picked = data?.picked
  const configured = config?.configured
  const count = picked?.count
  const max = picked?.max
  const files = picked?.files
  const countText = count === undefined
    ? t('Picked files: {count}', { count: t('Unknown') })
    : max !== undefined
      ? t('Picked files: {count} of {max}', { count: formatNumber(locale, count), max: formatNumber(locale, max) })
      : t('Picked files: {count}', { count: formatNumber(locale, count) })
  const ended = (how: PickStanding | 'unopened'): string[] => {
    if (how === 'unopened') return [t('The page of Google could not be opened. Try again.')]
    const number = (count: number) => formatNumber(locale, count)
    const more = [
      ...(how.unread ? [t('Not added, because this Google account cannot read them: {count}. Choose with the account that is connected here.', { count: number(how.unread) })] : []),
      ...(how.over ? [t('Not added, because the list is full: {count}. Remove files that you no longer need.', { count: number(how.over) })] : []),
    ]
    if (how.state === 'done') return [t('Files added: {count}', { count: number(how.added) }), ...more]
    if (more.length) return more
    if (how.why === 'late') return [t('Nobody came back from Google in time. Try again.')]
    if (how.why === 'failed') return [t('The files could not be added. Try again.')]
    return [t('No file was chosen.')]
  }
  const partialText = files !== undefined && count !== undefined && files.length < count
    ? t('Showing the newest {shown} of {count}.', { shown: formatNumber(locale, files.length), count: formatNumber(locale, count) })
    : undefined

  return <section role="region" aria-label={heading} aria-busy={busy} className="drive-picked-files-card space-y-3">
    <header className="flex items-center justify-between gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="font-medium">{heading}</h2>
        {data && client.loadConfig && <StatusPill tone={configured === true ? 'success' : 'neutral'}>
          {configured === true ? t('Configured') : configured === false ? t('Not configured') : t('Unknown')}
        </StatusPill>}
      </div>
      <button type="button" className="btn" disabled={busy || removing !== undefined} onClick={() => void run(client, false)}>
        <RefreshCw aria-hidden="true" className={busy ? 'animate-spin' : undefined}/>{t('Refresh')}
      </button>
    </header>
    {!data && busy && <p role="status" className="muted">{t('Loading…')}</p>}
    {!data && failed && !busy && <div role="alert" className="card space-y-2">
      <p>{t('Google Drive Picker picked files could not be loaded.')}</p>
      <button type="button" className="btn" onClick={() => void run(client, true)}>{t('Try again')}</button>
    </div>}
    {data && <>
      {failed && <div role="alert" className="card space-y-2">
        <p>{t('Some Google Drive Picker details could not be loaded. What was read is shown.')}</p>
        <button type="button" className="btn" disabled={busy || removing !== undefined} onClick={() => void run(client, false)}>{t('Try again')}</button>
      </div>}
      {removeFailed && <div role="alert" className="card">
        <p>{t('The picked file could not be removed. Nothing was changed here.')}</p>
      </div>}
      <div className="card space-y-4">
        <div className="space-y-2">
          <div className="flex flex-wrap items-center gap-3">
            <span className="muted">{t('Drive Picker')}</span>
            <span>{countText}</span>
          </div>
          <p className="muted">{client.pick ? t('Solum can read only the files you choose here, not the rest of your Google Drive.') : t('Only the files you picked in Google Drive are listed. The Picker API key is never shown.')}</p>
          {client.pick && <>
            <button type="button" className="btn primary" disabled={busy || opening || removing !== undefined} onClick={() => void pickFiles()}>{t('Choose files in Google Drive')}</button>
            <div role="status">
              {waiting && <p>{t('Choose the files in the browser. They appear here afterwards.')}</p>}
              {standing && ended(standing).map(text => <p key={text}>{text}</p>)}
            </div>
            {(files?.length === 0 || standing === 'unopened' || standing?.why === 'failed') && <p className="muted">{t('The first time, turn on the Google Drive API and the Google Picker API in the Google Cloud project of your OAuth client. No key is needed.')}</p>}
          </>}
        </div>
        <div className="space-y-2 border-t pt-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3>{t('Picked Google Drive files')}</h3>
            {partialText && <span className="muted">{partialText}</span>}
          </div>
          {files === undefined
            ? <p className="muted">{t('Picked files could not be read from this answer.')}</p>
            : files.length === 0
              ? <p className="muted">{t('No Google Drive files have been picked yet.')}</p>
              : <ul className="space-y-2">
                {files.map(row => {
                  const name = row.name ?? t('Untitled file')
                  const isConfirming = confirming === row.key
                  const isRemoving = removing === row.key
                  return <li key={row.key} data-picked-row="true" className="flex flex-wrap items-center justify-between gap-3">
                    <div className="space-y-1">
                      <div>{name}</div>
                      <div className="flex flex-wrap items-center gap-2 muted">
                        <span>{row.mimeType ?? t('Type not provided')}</span>
                        <span>{t('Added {time}', { time: row.pickedAt !== undefined ? formatMoment(locale, row.pickedAt) : t('Time unavailable') })}</span>
                      </div>
                    </div>
                    {isConfirming ? <div className="flex flex-wrap items-center gap-2">
                      <p>{t('Remove {name} from the picked files? Nothing is deleted in Google Drive.', { name })}</p>
                      <button type="button" className="btn" aria-label={t('Confirm removing {name}', { name })} disabled={removing !== undefined || busy}
                        onClick={() => void removeFile(row)}>
                        <Trash2 aria-hidden="true"/>{isRemoving ? t('Removing…') : t('Confirm remove')}
                      </button>
                      <button type="button" className="btn" aria-label={t('Cancel removing {name}', { name })} disabled={removing !== undefined}
                        onClick={() => setConfirming(undefined)}>{t('Cancel')}</button>
                    </div> : <button type="button" className="btn" aria-label={t('Remove {name}', { name })}
                      disabled={busy || removing !== undefined} onClick={() => { setRemoveFailed(false); setConfirming(row.key) }}>
                      <Trash2 aria-hidden="true"/>{t('Remove')}
                    </button>}
                  </li>
                })}
              </ul>}
        </div>
      </div>
    </>}
  </section>
}
