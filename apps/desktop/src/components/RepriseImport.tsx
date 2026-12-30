import { useEffect, useState } from 'react'
import { ArrowUpFromLine, Monitor } from 'lucide-react'
import type { RepriseCaptureStatus } from '../../../../packages/core/src/reprise/repriseCapture'
import type { RepriseImportState, RepriseMigrationReport } from '../../../../packages/core/src/types'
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
    {!!report.inMovies && <p>{t('{count} older pictures are in movies that Reprise has made to save room. Solum cannot bring them yet, so only their text came. Keep Reprise’s folder until it can.', { count: number.format(report.inMovies) })}</p>}
    {report.errors.map((message, index) => <p role="alert" key={index}>{message}</p>)}
    {problems > report.errors.length && <p>{t('And {count} more like these.', { count: number.format(problems - report.errors.length) })}</p>}
  </>
}

/** solumd does the work, so it goes on when this is closed, and is here again when it is opened. */
export function RepriseImport({ status, refresh }: { status: RepriseCaptureStatus; refresh: ViewProps['refresh'] }) {
  const api = useApi()
  const { t, locale } = useI18n(), { capture } = useComputer()
  const [path, setPath] = useState(''), [recoveryKey, setRecoveryKey] = useState(''), [withFiles, setWithFiles] = useState(false)
  const [sample, setSample] = useState<RepriseMigrationReport>()
  const [work, setWork] = useState<RepriseImportState | null>(null)
  const [lost, setLost] = useState('')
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

  const start = () => void run('import', async () => {
    setSample(undefined)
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
    <form className="space-y-2" onSubmit={event => { event.preventDefault(); start() }}>
      <div className="flex gap-2"><input className="field" required aria-label={t('Reprise export path')} value={path} disabled={running} onChange={event => setPath(event.target.value)}
        placeholder={t('Path of the Reprise folder, a SQLite database or a JSONL export')}/>
      <button className="btn primary" disabled={!!busy || running || !path.trim()}><ArrowUpFromLine/>{t(running || busy === 'import' ? 'Importing…' : 'Import')}</button></div>
      <label className="block space-y-1"><span>{t('Recovery key, if the library is encrypted')}</span>
        <input className="field" type="password" autoComplete="off" spellCheck={false} value={recoveryKey} disabled={!!busy || running} onChange={event => setRecoveryKey(event.target.value)} placeholder="R1-…"/></label>
      <p className="muted">{t('Reprise 0.6 and later encrypt the library. Its recovery key is in the settings of Reprise, under Privacy. Quit Reprise first. Solum uses the key for this import only and does not store it. While it reads, a copy without encryption lies in your workspace, which only your account can open. It is removed afterwards.')}</p>
      <label className="flex gap-2 items-center"><input type="checkbox" checked={withFiles} disabled={!!busy || running} onChange={event => setWithFiles(event.target.checked)}/>
        <span>{t('Bring the pictures of the screen and the recordings of meetings too')}</span></label>
      <p className="muted">{t('They can take many gigabytes. Solum keeps its own copies in your workspace without encryption, as it does with everything else there, and leaves those of Reprise as they are. Your backups of the workspace hold them too, also after you delete them here. You can stop at any time and go on later with another import.')}</p>
    </form>
    {work && <div className="rounded-lg p-3 bg-canvas space-y-2">
      {running && <div className="flex gap-3 items-center">
        <progress className="flex-1" aria-label={t('Import from Reprise')} {...(work.step === 'reading' && work.report.total && { value: work.report.scanned, max: work.report.total })}/>
        <button type="button" className="btn" disabled={busy === 'stop'} onClick={() => run('stop', async () => setWork(await api.stopRepriseImport(work.id)))}>{t('Stop')}</button>
      </div>}
      <p role="status">{t(running ? ({ opening: 'Opening the library…', reading: 'Bringing what is in it…', finishing: 'Making it ready for the search…' } as const)[work.step]
        : work.error !== undefined ? 'The import has failed.' : work.report.stopped ? 'The import was stopped. Another one goes on from there.' : 'The import has ended.')}</p>
      {work.error !== undefined && <p role="alert">{errorText(work.error, work.errorText, locale)}</p>}
      <Counts report={work.report} problems={work.problems}/>
    </div>}
    <div className="flex gap-3 flex-wrap items-center">
      <button className="btn" disabled={!!busy || running} onClick={trySample}>{t(busy === 'sample' ? 'Importing…' : 'Try Sample Reprise Migration')}</button>
      <span className="muted">{t('Adds a sample capture to One DB and active memory, subject to exclusions.')}</span>
    </div>
    {(error || lost) && <p role="alert">{error || lost}</p>}
    {sample && <div role="status" className="rounded-lg p-3 bg-canvas"><Counts report={sample} problems={sample.errors.length}/></div>}
  </section>
}
