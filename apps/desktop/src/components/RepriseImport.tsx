import { useEffect, useState } from 'react'
import { ArrowUpFromLine, Monitor, Search } from 'lucide-react'
import type { RepriseCaptureStatus } from '../../../../packages/core/src/reprise/repriseCapture'
import type { RepriseFramesSize, RepriseImportState, RepriseMigrationReport, RepriseSize } from '../../../../packages/core/src/types'
import { NOTE_TEXTS } from '../../../../packages/core/src/texts'
import { useI18n } from '../i18n'
import { errorText, said } from '../i18n/said'
import { useApi } from '../workspace'
import { useComputer } from '../computer'
import { formatBytes } from './StoragePanel'
import { errorMessage, Toggle, useAction, type ViewProps } from './ui'

const EVERY = 1000

function Counts({ report, problems }: { report: RepriseMigrationReport; problems: number }) {
  const { t, locale } = useI18n()
  const number = new Intl.NumberFormat(locale)
  const counts = [
    ['Scanned', report.scanned], ['Imported', report.imported], ['Updated', report.updated ?? 0], ['Excluded', report.filteredByExcludeApps],
    ...(report.tooOld ? [['Too old', report.tooOld] as const] : []),
    ...(report.secretsRemoved ? [['Keys and passwords removed', report.secretsRemoved] as const] : []),
    ...(report.pictures ? [['Pictures', report.pictures] as const] : []), ...(report.recordings ? [['Recordings', report.recordings] as const] : []),
    ['Added to memory', report.indexedInMemory],
  ] as const
  return <>
    <p>{counts.map(([label, count]) => t(label) + ': ' + number.format(count)).join(' · ')}{!!report.bytes && ' · ' + formatBytes(locale, report.bytes)}</p>
    {!!report.inMovies && <p>{t('{count} older pictures are only in the movies that Reprise makes to save room, so only their text came. Keep the folder of Reprise.', { count: number.format(report.inMovies) })}</p>}
    {report.errors.map((message, index) => <p role="alert" key={index}>{message}</p>)}
    {problems > report.errors.length && <p>{t('And {count} more like these.', { count: number.format(problems - report.errors.length) })}</p>}
  </>
}

/** What an import would bring and whether it fits, for both choices, so that nothing has to be looked at again. */
function Size({ size, withFiles }: { size: RepriseSize; withFiles: boolean }) {
  const { t, locale } = useI18n()
  const number = new Intl.NumberFormat(locale), bytes = (value: number) => formatBytes(locale, value)
  const { screens, transcripts, pictures, recordings, movies, freeBytes: free } = size
  const needs = withFiles ? size.needs.files : size.needs.text
  const of = (what: RepriseSize['pictures']) => ({ count: number.format(what.count), size: bytes(what.bytes) })
  return <div className="rounded-lg p-3 bg-canvas space-y-2" role="group" aria-label={t('What an import would bring')}>
    <p>{t('The library with all its texts: {size}.', { size: bytes(size.libraryBytes) })} {screens !== undefined && transcripts !== undefined
      ? t('Screens: {screens}. Transcripts: {transcripts}.', { screens: number.format(screens), transcripts: number.format(transcripts) })
      : t('How many screens and transcripts are in it is known only once the import opens it.')}</p>
    <p>{t('Pictures of the screen: {count}, {size}.', of(pictures))} {t('Recordings: {count}, {size}.', of(recordings))}{size.encrypted && ' ' + t('They are counted by their names, and none was opened.')}</p>
    {!!size.here && <p>{t('Not counted are {count} files that an earlier import has brought.', { count: number.format(size.here) })}</p>}
    {!!movies.count && <p>{t('Movies of old screens: {count}, {size}. They stay with Reprise. Only the small pictures of these screens come.', of(movies))}</p>}
    {size.unread && <p role="alert">{t('A folder could not be looked at, so it can be more.')}</p>}
    <p className="muted">{t('What you exclude or no longer keep is left out, so it can be less.')}</p>
    {free === null ? <p>{t('It needs up to {size}. How much is free on the drive of your workspace is not known.', { size: bytes(needs) })}</p>
      : needs > free ? <p role="alert">{t('It does not fit: it needs up to {size}, and only {free} are free on the drive of your workspace. Make room first.', { size: bytes(needs), free: bytes(free) })}</p>
        : <p>{t('It needs up to {size}, and {free} are free on the drive of your workspace.', { size: bytes(needs), free: bytes(free) })}</p>}
  </div>
}

/** What came of the full-size pictures, each number only when there is one. */
function FramesReport({ report, problems }: { report: RepriseMigrationReport; problems: number }) {
  const { t, locale } = useI18n()
  const number = new Intl.NumberFormat(locale)
  return <>
    <p>{t('Full-size pictures: {count}, {size}.', { count: number.format(report.pictures ?? 0), size: formatBytes(locale, report.bytes ?? 0) })}</p>
    {!!report.filteredByExcludeApps && <p>{t('Left out because you exclude their app: {count}.', { count: number.format(report.filteredByExcludeApps) })}</p>}
    {!!report.gone && <p>{t('Without their movie: {count}. It is not in the folder of Reprise any more. Reprise may have put them into another one. Import the library once more, then try again.', { count: number.format(report.gone) })}</p>}
    {!!report.unread && <p role="alert">{t('Not readable: {count}. Their movie is damaged, or it does not have them. They keep what they had.', { count: number.format(report.unread) })}</p>}
    {report.atLimit && <p>{t('It stopped at the size that you saw. Look again to bring the rest.')}</p>}
    {problems > 0 && report.errors.map((message, index) => <p role="alert" key={index}>{message}</p>)}
  </>
}

/** For the screens that Reprise has moved into movies. It uses the path and the key above, and keeps its own size to agree to. */
function Frames({ here, sourcePath, recoveryKey, disabled, busy, run, started }: {
  here: boolean; sourcePath: string; recoveryKey: string; disabled: boolean; busy: string; run: ReturnType<typeof useAction>['run']; started: (work: RepriseImportState) => void
}) {
  const api = useApi()
  const { t, locale } = useI18n()
  const [size, setSize] = useState<RepriseFramesSize>()
  const number = new Intl.NumberFormat(locale), bytes = (value: number) => formatBytes(locale, value)
  // What was shown is for this folder.
  useEffect(() => setSize(undefined), [sourcePath])
  const request = { sourcePath, ...(recoveryKey && { recoveryKey }) }
  const fits = !!size && (size.freeBytes === null || size.needs <= size.freeBytes)
  return <div className="rounded-lg p-3 bg-canvas space-y-2" role="group" aria-label={t('Full-size pictures of old screens')}>
    <h3>{t('Full-size pictures of old screens')}</h3>
    {!here ? <p>{t('Old screens have only a small picture here, or none. The full-size ones are in movies that only the Solum app on a Mac can read. Keep the folder of Reprise until you have brought them there.')}</p> : <>
      <p className="muted">{t('Old screens have only a small picture here, or none, because Reprise moves the full-size ones into movies. Solum can bring them with the path and the recovery key above. As single pictures they take many times the room of the movies. While Solum reads a movie, a copy of it without encryption lies in your workspace, which only your account can open. It is removed right after.')}</p>
      <div aria-live="polite" className="space-y-2">{size && <>
        {size.gone > 0 && <p>{t('Without their movie: {count}. It is not in the folder of Reprise any more. Reprise may have put them into another one. Import the library once more, then try again.', { count: number.format(size.gone) })}</p>}
        {!size.count ? !size.gone && <p>{t('All old screens have their full-size picture, or you have removed it.')}</p> : <>
          <p>{t('Pictures: {count}, up to {size}, out of {movies} movies with {movieSize}. Solum has read a few to know this, and stops at that size.', { count: number.format(size.count), size: bytes(size.bytes), movies: number.format(size.movies.count), movieSize: bytes(size.movies.bytes) })}</p>
          {size.freeBytes === null ? <p>{t('It needs up to {size}. How much is free on the drive of your workspace is not known.', { size: bytes(size.needs) })}</p>
            : !fits ? <p role="alert">{t('It does not fit: it needs up to {size}, and only {free} are free on the drive of your workspace. Make room first.', { size: bytes(size.needs), free: bytes(size.freeBytes) })}</p>
              : <p>{t('It needs up to {size}, and {free} are free on the drive of your workspace.', { size: bytes(size.needs), free: bytes(size.freeBytes) })}</p>}
        </>}
      </>}</div>
      <div className="flex gap-3 items-center flex-wrap">
        <button type="button" className="btn" disabled={disabled || !sourcePath} onClick={() => void run('frames-size', async () => { setSize(undefined); setSize(await api.repriseFramesSize(request)) })}><Search/>{t(busy === 'frames-size' ? 'Looking…' : 'See how much they are')}</button>
        <button type="button" className="btn primary" disabled={disabled || !size?.count || !fits} onClick={() => void run('frames', async () => { const { bytes: atMost } = size!; setSize(undefined); started(await api.startRepriseFrames({ ...request, atMost })) })}><ArrowUpFromLine/>{t('Bring full-size pictures')}</button>
      </div>
    </>}
  </div>
}

/** solumd does the work, so it goes on when this is closed, and is here again when it is opened. */
export function RepriseImport({ status, refresh }: { status: RepriseCaptureStatus; refresh: ViewProps['refresh'] }) {
  const api = useApi()
  const { t, locale } = useI18n(), { capture } = useComputer()
  const [path, setPath] = useState(''), [recoveryKey, setRecoveryKey] = useState(''), [withFiles, setWithFiles] = useState(false)
  const [sample, setSample] = useState<RepriseMigrationReport>()
  const [work, setWork] = useState<RepriseImportState | null>(null)
  const [size, setSize] = useState<RepriseSize>()
  const [lost, setLost] = useState('')
  const [frames, setFrames] = useState<{ left: boolean; here: boolean }>()
  const { busy, error, run } = useAction(refresh)
  const running = !!work?.running

  useEffect(() => {
    let live = true
    let wait: ReturnType<typeof setTimeout> | undefined
    const look = () => void api.repriseImport().then(next => {
      if (!live) return
      setLost('')
      setWork(next)
      if (next?.running) wait = setTimeout(look, EVERY)
      // What it brought is shown everywhere else too.
      else if (running) void refresh?.()
    }, problem => {
      if (!live) return
      setLost(errorMessage(problem))
      wait = setTimeout(look, EVERY * 5)
    })
    look()
    return () => { live = false; clearTimeout(wait) }
    // One round for each import: it ends by itself, and `running` begins the next.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [api, running])

  // An import can bring the first of them, and the last can have come.
  useEffect(() => {
    let live = true
    if (!running) void api.repriseFrames().then(next => { if (live) setFrames(next) }, () => undefined)
    return () => { live = false }
  }, [api, running])

  const measure = () => void run('size', async () => { setSize(undefined); setSize(await api.repriseSize(path.trim())) })
  const start = () => void run('import', async () => {
    setSample(undefined)
    // The next one is looked at anew, as this one changes what is left and what is free.
    setSize(undefined)
    // It is not kept any longer than the request, also when that fails.
    const key = recoveryKey.trim()
    setRecoveryKey('')
    setWork(await api.startRepriseImport({ sourcePath: path.trim(), withFiles, language: locale, ...(key && { recoveryKey: key }) }))
  })
  const trySample = () => void run('sample', async () => {
    setSample(undefined)
    setSample(await api.importSample(JSON.stringify({
      app_name: 'Notes', window_title: 'Sample Reprise capture',
      captured_at: new Date().toISOString(), ocr_text: 'Project Orion · Review the launch checklist on Thursday.',
    })))
  })

  return <section className="card space-y-4">
    <div className="flex gap-2 items-center flex-wrap">
      <Monitor className="text-accent"/><h2>{t('Reprise Import')}</h2>
      {capture && <><span className="ml-auto">{t('Capture')}</span>
      <Toggle checked={status.enabled} label={t('Reprise capture')} disabled={!!busy} onChange={enabled => run('capture', () => api.capture(enabled))}/></>}
    </div>
    {capture && <p className="muted">{said(status.note, NOTE_TEXTS, locale)}</p>}
    <form className="space-y-2" onSubmit={event => { event.preventDefault(); measure() }}>
      <div className="flex gap-2"><input className="field" required aria-label={t('Reprise export path')} value={path} disabled={!!busy || running} onChange={event => { setPath(event.target.value); setSize(undefined) }}
        placeholder={t('Path of the Reprise folder, a SQLite database or a JSONL export')}/>
      <button className="btn" disabled={!!busy || running || !path.trim()}><Search/>{t(busy === 'size' ? 'Looking…' : 'See how much it is')}</button></div>
      <label className="block space-y-1"><span>{t('Recovery key, if the library is encrypted')}</span>
        <input className="field" type="password" autoComplete="off" spellCheck={false} value={recoveryKey} disabled={!!busy || running} onChange={event => setRecoveryKey(event.target.value)} placeholder="R1-…"/></label>
      <p className="muted">{t('Reprise 0.6 and later encrypt the library. Its recovery key is in the settings of Reprise, under Privacy. Quit Reprise first. Solum uses the key for this import only and does not store it. While it reads, a copy without encryption lies in your workspace, which only your account can open. It is removed afterwards.')}</p>
      <label className="flex gap-2 items-center"><input type="checkbox" checked={withFiles} disabled={!!busy || running} onChange={event => setWithFiles(event.target.checked)}/>
        <span>{t('Bring the pictures of the screen and the recordings of meetings too')}</span></label>
      <p className="muted">{t('They can take many gigabytes. Solum keeps its own copies in your workspace without encryption, as it does with everything else there, and leaves those of Reprise as they are. Your backups of the workspace hold them too, also after you delete them here. You can stop at any time and go on later with another import.')}</p>
      <div aria-live="polite">{size && <Size size={size} withFiles={withFiles}/>}</div>
      <div className="flex gap-3 items-center flex-wrap"><button type="button" className="btn primary" disabled={!!busy || running || !size} onClick={start}><ArrowUpFromLine/>{t(running || busy === 'import' ? 'Importing…' : 'Import')}</button>
        {!size && !running && <span className="muted">{t('See how much it is first.')}</span>}</div>
    </form>
    {frames?.left && <Frames here={frames.here} sourcePath={path.trim()} recoveryKey={recoveryKey.trim()} disabled={!!busy || running} busy={busy} run={run} started={next => { setRecoveryKey(''); setSize(undefined); setWork(next) }}/>}
    {work && <div className="rounded-lg p-3 bg-canvas space-y-2">
      {running && <div className="flex gap-3 items-center">
        <progress className="flex-1" aria-label={t('Import from Reprise')} {...(work.step === 'reading' && work.report.total && { value: work.report.scanned, max: work.report.total })}/>
        <button type="button" className="btn" disabled={busy === 'stop'} onClick={() => run('stop', async () => setWork(await api.stopRepriseImport(work.id)))}>{t('Stop')}</button>
      </div>}
      <p role="status">{t(work.what === 'frames' ? running ? 'Bringing full-size pictures…' : work.error !== undefined ? 'The full-size pictures could not all be brought.' : work.report.stopped ? 'It was stopped. What came stays, and you can go on later.' : 'This has ended.' : running ? ({ opening: 'Opening the library…', reading: 'Bringing what is in it…', finishing: 'Making it ready for the search…' } as const)[work.step]
        : work.error !== undefined ? 'The import has failed.' : work.report.stopped ? 'The import was stopped. Another one goes on from there.' : 'The import has ended.')}</p>
      {work.error !== undefined && <p role="alert">{errorText(work.error, work.errorText, locale)}</p>}
      {work.what === 'frames' ? <FramesReport report={work.report} problems={work.problems}/> : <Counts report={work.report} problems={work.problems}/>}
    </div>}
    <div className="flex gap-3 flex-wrap items-center">
      <button className="btn" disabled={!!busy || running} onClick={trySample}>{t(busy === 'sample' ? 'Importing…' : 'Try Sample Reprise Migration')}</button>
      <span className="muted">{t('Adds a sample capture to One DB and active memory, subject to exclusions.')}</span>
    </div>
    {(error || lost) && <p role="alert">{error || lost}</p>}
    {sample && <div role="status" className="rounded-lg p-3 bg-canvas"><Counts report={sample} problems={sample.errors.length}/></div>}
  </section>
}
