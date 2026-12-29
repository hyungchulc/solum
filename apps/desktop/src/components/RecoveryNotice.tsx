import { useEffect, useState } from 'react'
import type { Bootstrap, RestoreStatus } from '../api'
import { useI18n } from '../i18n'
import { jobName } from '../i18n/jobLabels'
import { said } from '../i18n/said'
import { STEP_TEXTS } from '../../../../packages/core/src/texts'
import { useApi } from '../workspace'
import { stamp, useAction } from './ui'

/** What solumd did about a damaged database at a start, until the user has read it. */
export function RecoveryNotice({data,refresh}:{data:Bootstrap;refresh:()=>Promise<void>}) {
  const {t,locale} = useI18n()
  const api = useApi()
  const found = data.databaseRecovery, open = !!found && !found.seenAt, backup = found?.backup?.name
  const [restore,setRestore] = useState<RestoreStatus>()
  const {run,busy,error} = useAction(refresh)
  useEffect(()=>{
    let live = true
    setRestore(undefined)
    // Only for more details. The notice stands without them, and the user can have cleared that note.
    if (open && backup) void api.backups().then(({restore:last})=>{ if (live && last?.done && last.backup.name===backup) setRestore(last) }).catch(()=>{})
    return ()=>{ live = false }
  },[api,open,backup,found?.at])
  if (!found || !open) return null
  const at = (value:string) => stamp(value,locale)
  const date = found.backup?.createdAt ? at(found.backup.createdAt) : backup ?? ''
  const names = {jobs:restore?.jobsOff?.map(id=>{ const job = data.jobs.find(item=>item.id===id); return job?jobName(job.id,job.type,job.name,t):id }),
    steps:restore?.stepsOff?.map(name=>said(name,STEP_TEXTS,locale)),plugins:restore?.pluginsLeftOut,folders:restore?.foldersLeftOut}
  const off = [names.jobs?.length&&t('Jobs: {names}.',{names:names.jobs.join(', ')}),names.steps?.length&&t('Steps of jobs: {names}.',{names:names.steps.join(', ')}),
    names.plugins?.length&&t('Memory plugins: {names}.',{names:names.plugins.join(', ')}),names.folders?.length&&t('Memory folders elsewhere: {names}.',{names:names.folders.join(', ')})].filter(Boolean)
  return <section className="refresh-notice" aria-label={t('Damaged database')} data-recovery={found.outcome}>
    <div className="flex-1 min-w-0 space-y-1 break-words">
      <p role="status"><strong>{t(backup?'Solum found a damaged database and restored a backup.':'Solum found a damaged database and started with an empty workspace.')}</strong></p>
      {backup ? <p>{t('Everything is as it was in the backup from {date}.',{date})} {found.changedAt ? t('What came after that, up to {until}, is missing.',{until:at(found.changedAt)}) : t('What came after that is missing.')}</p>
        : <p>{found.chosen ? t('You chose that.') : t('There was no backup that it could restore.')} {t('Your records, chats and settings are not here. Files and memory pages are still in your workspace folder.')}</p>}
      {found.damagedDir && <p>{t('The damaged database is kept in the folder {folder} of your workspace {workspace}. Solum does not delete it.',{folder:found.damagedDir,workspace:data.workspaceDir})}
        {restore && ' '+t('Files, recordings and memory pages from before are in the folder {folder} there.',{folder:restore.aside})}</p>}
      {backup ? <>
        <p>{t('Off now: messengers, MCP servers, the inbox for agents and all that you had allowed without a question.')} {!!off.length && <>{t('Also off, because Solum could not read whether they were on:')} {off.join(' ')}</>}</p>
        <p>{t('What you had switched off since that backup, such as capture or access for agents, may be on again. Look at your settings.')}</p>
      </> : <p>{t('All settings are the ones that Solum starts with. Look at what it may capture and what agents may do.')}</p>}
      {error && <p role="alert">{error}</p>}
    </div>
    <button type="button" className="btn" disabled={!!busy} onClick={()=>void run('seen',()=>api.seeRecovery(found.at)).then(done=>{ if (done) document.getElementById('main-content')?.focus() })}>{t('Got it')}</button>
  </section>
}
