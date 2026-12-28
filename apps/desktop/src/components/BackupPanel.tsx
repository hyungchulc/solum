import { useEffect, useState } from 'react'
import { api, type BackupStatus, type BackupSummary, type RestorePreview } from '../api'
import { formatDate, formatNumber, useI18n } from '../i18n'
import { formatBytes } from './StoragePanel'
import { errorMessage, StatusPill, useAction } from './ui'

type Check = { ok: boolean; checkedFiles: number; problems: string[] }

const stamp = (locale: 'en' | 'ko', value: string) =>
  new Intl.DateTimeFormat(locale === 'ko' ? 'ko-KR' : 'en-US', { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(value))

/** Local backups of the workspace: make one, check one, and restore one after seeing what it replaces. */
export function BackupPanel({ restored }: { restored: () => Promise<void> }) {
  const { t, locale } = useI18n()
  const [status, setStatus] = useState<BackupStatus>()
  const [failure, setFailure] = useState('')
  const [directory, setDirectory] = useState('')
  const [schedule, setSchedule] = useState('')
  const [keep, setKeep] = useState('')
  const [checks, setChecks] = useState<Record<string, Check>>({})
  const [preview, setPreview] = useState<RestorePreview>()
  const [done, setDone] = useState('')
  const { run, busy, error } = useAction()
  const count = (value: number) => formatNumber(locale, value)

  const apply = (next: BackupStatus) => {
    setStatus(next); setDirectory(next.settings.directory); setSchedule(next.settings.schedule); setKeep(String(next.settings.keep))
  }
  const load = async () => { try { apply(await api.backup()) } catch (e) { setFailure(errorMessage(e)) } }
  useEffect(() => { void load() }, [])

  const save = (patch: Record<string, unknown>) => run('save', async () => { apply(await api.saveBackupSettings(patch)) })
  const kindLabel = (kind: BackupSummary['kind']) =>
    t(kind === 'manual' ? 'Manual' : kind === 'scheduled' ? 'Scheduled' : kind === 'before-restore' ? 'Before a restore' : 'Unknown')

  return <div className="space-y-3 p-3">
    {(failure || error) && <p role="alert">{failure || error}</p>}
    {!status ? !failure && <p role="status">{t('Loading…')}</p> : <>
      <p className="muted">{t('Backups stay on this computer, in {folder}. Passwords of connected services are not included.', { folder: status.directory })}</p>
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" className="btn primary" disabled={!!busy} onClick={() => void run('create', async () => {
          setDone('')
          const { backup } = await api.createBackup()
          setChecks(current => ({ ...current, [backup.id]: { ok: true, checkedFiles: backup.files, problems: [] } }))
          setDone(t('Backup created: {id}.', { id: backup.id }))
          await load()
        })}>{t(busy === 'create' ? 'Backing up…' : 'Back up now')}</button>
        {status.settings.automatic && status.nextRun && <span className="muted">{t('Next automatic backup: {date}', { date: stamp(locale, status.nextRun) })}</span>}
      </div>

      <div className="flex flex-wrap items-end gap-x-4 gap-y-3">
        <label className="flex items-center gap-2">{t('Backup folder')}
          <input className="field w-72!" aria-label={t('Backup folder')} placeholder={t('Default: backups in the workspace')} value={directory} disabled={!!busy}
            onChange={e => setDirectory(e.target.value)} onBlur={() => { if (directory !== status.settings.directory) void save({ directory }) }} /></label>
        <label className="flex items-center gap-2">
          <button type="button" role="switch" className="mac-switch" aria-label={t('Automatic backup')} aria-checked={status.settings.automatic} disabled={!!busy}
            onClick={() => void save({ automatic: !status.settings.automatic })}><span/></button>
          {t('Automatic backup')}</label>
        <label className="flex items-center gap-2">{t('Schedule (cron)')}
          <input className="field w-40!" aria-label={t('Schedule (cron)')} value={schedule} disabled={!!busy}
            onChange={e => setSchedule(e.target.value)} onBlur={() => { if (schedule !== status.settings.schedule) void save({ schedule }) }} /></label>
        <label className="flex items-center gap-2">{t('Backups to keep')}
          <input className="field w-24!" type="number" min={0} max={1000} aria-label={t('Backups to keep')} value={keep} disabled={!!busy}
            onChange={e => setKeep(e.target.value)} onBlur={() => { if (/^\d+$/.test(keep) && Number(keep) !== status.settings.keep) void save({ keep: Number(keep) }); else setKeep(String(status.settings.keep)) }} /></label>
      </div>
      <p className="muted">{t('0 keeps them all. The automatic backup runs through the scheduler.')}</p>

      {status.backups.length ? <ul aria-label={t('Backups')} className="card divide-y divide-[var(--separator)]">
        {status.backups.map(backup => {
          const check = checks[backup.id]
          return <li key={backup.id} className="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3">
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-2"><strong className="font-medium whitespace-nowrap">{backup.createdAt ? stamp(locale, backup.createdAt) : backup.id}</strong><span className="chip">{kindLabel(backup.kind)}</span></div>
              <p className="muted whitespace-nowrap">{backup.counts ? t('{records} records, {attachments} attachments, {pages} memory pages', { records: count(backup.counts.records), attachments: count(backup.counts.attachments), pages: count(backup.counts.memoryPages) }) + ' · ' + formatBytes(locale, backup.sizeBytes) : backup.problem}</p>
              {check && !check.ok && <ul className="muted">{check.problems.slice(0, 5).map(problem => <li key={problem}>{problem}</li>)}</ul>}
            </div>
            {check ? <StatusPill tone={check.ok ? 'success' : 'destructive'}>{check.ok ? t('Verified, {count} files', { count: count(check.checkedFiles) }) : t('Damaged')}</StatusPill>
              : backup.problem ? <StatusPill tone="destructive">{t('Damaged')}</StatusPill> : <span className="muted">{t('Not checked')}</span>}
            <div className="flex gap-1">
              <button type="button" className="btn" disabled={!!busy} aria-label={t('Verify {id}', { id: backup.id })} onClick={() => void run('verify/' + backup.id, async () => {
                setDone('')
                const { result } = await api.verifyBackup(backup.id)
                setChecks(current => ({ ...current, [backup.id]: result }))
              })}>{t(busy === 'verify/' + backup.id ? 'Verifying…' : 'Verify')}</button>
              <button type="button" className="btn" disabled={!!busy} aria-label={t('Restore {id}', { id: backup.id })} onClick={() => void run('preview/' + backup.id, async () => {
                setDone('')
                setPreview((await api.previewRestore(backup.id)).preview)
              })}>{t('Restore')}</button>
            </div>
          </li>
        })}
      </ul> : <p className="muted">{t('No backups yet.')}</p>}
    </>}

    {preview && <div role="group" aria-label={t('Restore a backup')} className="card space-y-2">
      <p>{t('Backup from {date}', { date: preview.manifest ? stamp(locale, preview.manifest.createdAt) : preview.id })}</p>
      {preview.manifest && <p>{t('{records} records, {attachments} attachments, {pages} memory pages', { records: count(preview.manifest.counts.records), attachments: count(preview.manifest.counts.attachments), pages: count(preview.manifest.counts.memoryPages) })}</p>}
      {preview.ok ? <>
        <p>{t('Restoring replaces the records, attachments, memory pages and settings of this workspace. The current state is backed up first.')}</p>
        <p className="muted">{t('Replaced: {names}', { names: preview.replaces.filter(item => item.inBackup || item.inWorkspace).map(item => item.name).join(', ') })}</p>
        {!!Object.keys(preview.connectedMemoryFolders).length && <p className="muted">{t('Connected memory folders outside the workspace are not part of a backup: {paths}', { paths: Object.values(preview.connectedMemoryFolders).join(', ') })}</p>}
      </> : <p role="alert">{t('This backup is damaged and cannot be restored.')} {preview.problems.slice(0, 3).join(' ')}</p>}
      <div className="actions"><button type="button" className="btn" disabled={!!busy} onClick={() => setPreview(undefined)}>{t('Cancel')}</button>
        {preview.ok && <button type="button" className="btn danger" disabled={!!busy} onClick={() => void run('restore', async () => {
          const id = preview.id
          setPreview(undefined)
          const { result } = await api.restoreBackup(id)
          setDone(t('Restored {id}. The state from before is in {safety}.', { id, safety: result.safetyBackup }))
          setChecks({})
          await Promise.all([load(), restored()])
        })}>{t(busy === 'restore' ? 'Restoring…' : 'Restore this backup')}</button>}</div>
    </div>}
    {done && <p role="status">{done}</p>}
  </div>
}
