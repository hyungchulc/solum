import { useEffect, useState } from 'react'
import { type Backups, type BackupSummary, type SchedulerJob } from '../api'
import { useApi } from '../workspace'
import { formatNumber, useI18n, type MessageKey } from '../i18n'
import { jobName } from '../i18n/jobLabels'
import { errorText, said } from '../i18n/said'
import { STEP_TEXTS } from '../../../../packages/core/src/texts'
import { describeSchedule } from '../schedule'
import { BackupEncryption } from './BackupEncryption'
import { formatBytes } from './StoragePanel'
import { lastFailure } from '../runText'
import { errorMessage, stamp, Toggle, useAction } from './ui'

const JOB = 'backup'

/** Where a setting is that allows less than in the restored backup, in the words that are there. A test holds it against the ones of the core. */
export const NARROWED_LABELS: Record<string,readonly [place:MessageKey,label:MessageKey]> = {
  'general.updateCheck':['General','Check for updates once a day'], 'general.updateInstall':['General','Install updates by itself'], 'general.updateChannel':['General','Which versions'],
  'general.awakeForTasks':['General','Keep this Mac awake while a Task works'], 'general.personalTouches':['General','Personal touches'], 'general.voiceSendOnRelease':['General','Send as soon as I let go'], 'general.voiceElsewhere':['General','Allow speech recognition that may send the sound away'], 'general.voiceAnswers':['General','Read answers to spoken messages aloud'],
  'general.quickWrite':['General','Quick write'], 'general.quickWriteCleanUp':['General','Clean up dictation'], 'general.quickWriteContext':['General','Use the open window and my memory'], 'general.quickWritePreview':['General','Look at the text first'], 'general.quickWriteHistory':['General','Keep the last 50 texts'],
  'models.routingMode':['Models','In the chat'], 'models.defaultProvider':['Models','In the chat'], 'models.providerPriority':['Models','Programs that Solum may choose'], 'models.providersOff':['Models','Programs that Solum may choose'],
  'models.taskOverrides':['Models','Workers and jobs'], 'models.monthlyBudgetUsd':['Models','Monthly limit (USD)'], 'models.autoFallbackOnRateLimit':['Models','Auto-fallback on rate limit'], 'models.tokenLimits':['Models','Soft limits for a month'], 'models.whenOffline':['Models','When there is no connection'],
  'models.dailyTokenLimits':['Models','Soft limits for a day'], 'models.tokenCapDay':['Models','All models together, in tokens a day'], 'models.tokenCapMonth':['Models','All models together, in tokens a month'],
  'models.roles':['Models','Workers and jobs'], 'models.tierModels':['Models','Names of the models of a program'], 'models.reserves':['Models','Reserves for Quota'], 'models.autoTaskProposals':['Models','Automatically propose Tasks'],
  'memory.autoIndexCaptures':['Memory','Auto-index captures'], 'memory.homePlugin':['Memory','Let Home search this memory'], 'memory.activeSystem':['Memory','Active memory'],
  'connections.mcpServerEnabled':['Connections','MCP server enabled'], 'connections.mcpHttpEnabled':['Connections','HTTP MCP transport enabled'], 'connections.repriseCaptureEnabled':['Privacy & Security','Record the screen'],
  'connections.captureIntervalSec':['Privacy & Security','Capture interval (sec)'], 'connections.tailscaleBridgeEnabled':['Connections','Tailscale SSH VM Bridge'],
  'connections.agentTimelineEnabled':['Connections','Let agents read the Timeline'],
  'scheduler.enabled':['Scheduler','Unified scheduler enabled'],'scheduler.briefModel':['Scheduler','Model for the morning brief'], 'scheduler.questionModel':['Scheduler','Who writes the questions'],
  'privacy.gateStrictness':['Privacy & Security','Execution Gate strictness'], 'privacy.agentAskWait':['Privacy & Security','How long an agent’s question waits'], 'privacy.flagSuspiciousDirectives':['Privacy & Security','Flag suspicious directives'],
  'privacy.excludeApps':['Privacy & Security','Excluded Apps'], 'privacy.excludeNotificationApps':['Privacy & Security','Excluded Notification Apps'], 'privacy.excludeNotificationKeywords':['Privacy & Security','Excluded Notification Keywords'],
  'privacy.skipSecureFields':['Privacy & Security','Skip capture while a password field is active'], 'privacy.scrubCaptures':['Privacy & Security','Remove keys and passwords from captured text'],
  'privacy.keepSentText':['Privacy & Security','Keep the exact words, too'], 'privacy.sentRetentionDays':['Privacy & Security','Keep the list for (days)'],
  'privacy.homeLocalOnly':['Privacy & Security','Keep Home chats on this computer'], 'privacy.homeWebSearch':['Privacy & Security','Allow automatic web search in Home'],
  'privacy.privateMode':['Privacy & Security','Private mode'], 'privacy.privateLocalOnly':['Privacy & Security','Only models on this computer'],
  'privacy.privateNames':['Privacy & Security','Names and words to take out'],
  'advanced.dataRetentionDays':['Advanced','Keep captures for (days)'], 'advanced.captureStorageLimitGB':['Advanced','Keep captures under (GB)'], 'advanced.shrinkCapturePicturesDays':['Advanced','Shrink old capture pictures (days)'], 'advanced.soundRetentionDays':['Advanced','Keep the sound of meetings for (days)'], 'advanced.trashRetentionDays':['Advanced','Keep the trash for (days)'], 'advanced.versionRetentionDays':['Advanced','Keep earlier versions of memory pages for (days)'],
}

/** Makes, checks and restores backups in the folder that the user has chosen. `folder` is the stored one, so a change is read again. */
export function BackupPanel({folder,jobs,changed}:{folder:string;jobs:SchedulerJob[];changed:()=>Promise<void>}) {
  const api = useApi()
  const {t,locale} = useI18n()
  const [found,setFound] = useState<Backups>()
  const [failure,setFailure] = useState('')
  /** With what was on the screen around it. */
  const [question,setAsking] = useState<{shown:Backups;backup:BackupSummary}>()
  const asking = question?.backup
  /** Of the encrypted backup that is asked about, and gone with the question. */
  const [passphrase,setPassphrase] = useState('')
  const ask = (next?:typeof question) => { setPassphrase(''); setAsking(next) }
  const [done,setDone] = useState('')
  const {run,busy,error} = useAction()
  const count = (value:number) => formatNumber(locale,value)
  const job = jobs.find(({id})=>id===JOB)
  async function load() {
    try { setFound(await api.backups()); setFailure('') } catch (e) { setFound(undefined); setFailure(errorMessage(e)) }
  }
  useEffect(()=>{ ask(); setDone(''); void load() },[folder])
  const act = async(key:string,action:()=>Promise<string>) => { setDone(''); ask(); await run(key,async()=>setDone(await action())); await load() }
  const restore = found?.restore
  const contents = ({counts,bytes}:BackupSummary) => !counts ? t('Encrypted. Only its passphrase shows what is in it. Size: {size}.',{size:formatBytes(locale,bytes)}) : t('Records: {records}. Memory files: {memory}. Attached files: {files}. Size: {size}.',
    {records:count(counts.records),memory:count(counts.memoryFiles),files:count(counts.attachments),size:formatBytes(locale,bytes)})

  /** What was missing in the workspace when the backup was made. Without this, a gap would only show after the restore. */
  const gaps = ({leftOut,complete}:BackupSummary) => !leftOut ? !complete && <p>{t('Not complete. Only its passphrase shows what was missing when it was made.')}</p> : leftOut.length>0 && <details><summary>{t('Not complete. Left out, because the file was missing or is a link to somewhere else: {count}',{count:count(leftOut.length)})}</summary>
    <ul className="muted max-h-40 overflow-y-auto break-all">{leftOut.map(path=><li key={path}>{path}</li>)}</ul></details>

  const nameOfJob = (id:string) => { const job = jobs.find(item=>item.id===id); return job?jobName(job.id,job.type,job.name,t):id }
  const outside = ({outside:dirs}:BackupSummary) => !!dirs?.length && <p>{t('These folders are elsewhere, so the backup does not have what is in them: {folders}.',{folders:dirs.map(item=>item.dir).join(', ')})}</p>
  const checked = ({name,encrypted,complete,leftOut}:BackupSummary) => !encrypted ? t(leftOut?.length?'{name} is unchanged since it was made, but not complete.':'{name} is complete and unchanged.',{name})
    : t('Every encrypted file of {name} is there and unchanged. Whether a passphrase opens it shows only when you restore it.',{name})+(complete?'':' '+t('It was not complete when it was made.'))

  return <div className="space-y-3 p-3">
    <p className="muted">{t('A backup is a folder with your records, chats, files, settings and the memory in the workspace. Memory folders elsewhere and passwords of messengers are not in it.')}</p>
    {(failure||error) && <p role="alert">{failure||error}</p>}
    {restore && !restore.done && <div role="group" aria-label={t('Restore')} className="card space-y-2">
      <p>{t('The backup from {date} takes the place of this workspace when you restart Solum.',{date:stamp(restore.backup.createdAt,locale)})}{restore.backup.encrypted && ' '+contents(restore.backup)}</p>
      {/* Until its passphrase was there, nobody could say this. */}
      {restore.backup.encrypted && <>{gaps(restore.backup)}{outside(restore.backup)}</>}
      {restore.problem && <p role="alert">{t('The last try did not work, and nothing was changed.')} {errorText(restore.problem,restore.problemText,locale)}</p>}
      <div className="actions"><button type="button" className="btn" disabled={!!busy} onClick={()=>void act('cancel',async()=>{ await api.cancelRestore(restore.id); return t('The restore was cancelled.') })}>{t('Cancel the restore')}</button></div>
    </div>}
    {restore?.done && <div role="group" aria-label={t('Restore')} className="card space-y-2">
      <p>{t('Restored the backup from {date}. The workspace from before is in the folder {folder} of your workspace. Delete it when you no longer need it.',{date:stamp(restore.backup.createdAt,locale),folder:restore.aside})}</p>
      <p>{t('Messengers are off. Turn them on again in Connections.')}</p>
      {!!restore.settingsKept?.length && <div><p>{t('These settings are not as in the backup, because this workspace allowed less or deleted later. On a new computer that is how Solum starts. Change the ones that you want:')}</p>
        <ul className="muted">{restore.settingsKept.map(path=>{ const known = NARROWED_LABELS[path]; return <li key={path}>{known?`${t(known[0])}: ${t(known[1])}`:path}</li> })}</ul></div>}
      {!!restore.serversOff?.length && <p>{t('These MCP servers are off: {names}. A tool that this workspace did not allow is off too, and every other one asks first. Look at them in Connections before you turn them on.',{names:restore.serversOff.join(', ')})}</p>}
      {!!restore.chatsKept?.length && <p>{t('Chats that keep the model from before the restore, or stay on this computer as before: {count}',{count:count(restore.chatsKept.length)})}</p>}
      {!!restore.casesHere?.length && <p>{t('Saved cases of Answer Eval that nobody answers now, because this workspace did not have the same ones with the same model: {count}. Pick a model for them again in the Scheduler if you want.',{count:count(restore.casesHere.length)})}</p>}
      {!!restore.pluginsLeftOut?.length && <p>{t('These memory plugins were not started, because this workspace did not have them: {names}. Add them again in Memory if you trust them.',{names:restore.pluginsLeftOut.join(', ')})}</p>}
      {!!restore.foldersLeftOut?.length && <p>{t('These memory folders were not connected, because this workspace did not have them connected: {folders}. Connect them again in Memory if they are yours.',{folders:restore.foldersLeftOut.join(', ')})}</p>}
      {!!restore.jobsOff?.length && <p>{t('These jobs are off, as they were before the restore: {names}. Turn them on in the Scheduler if you want them.',{names:restore.jobsOff.map(nameOfJob).join(', ')})}</p>}
      {!!restore.jobTimesKept?.length && <p>{t('These jobs run at the times that you have set here, not at those of the backup: {names}.',{names:restore.jobTimesKept.map(nameOfJob).join(', ')})}</p>}
      {!!restore.stepsOff?.length && <p>{t('These steps of jobs are off, because this workspace did not have the same ones on, or they could do more now than its settings allowed: {names}. Look at them in the Scheduler before you turn them on.',{names:restore.stepsOff.map(name=>said(name,STEP_TEXTS,locale)).join(', ')})}</p>}
      <div className="actions"><button type="button" className="btn" disabled={!!busy} onClick={()=>void act('cancel',async()=>{ await api.cancelRestore(restore.id); return '' })}>{t('Got it')}</button></div>
    </div>}
    {found && folder && <BackupEncryption found={found} busy={busy} act={act}/>}
    {!folder ? <p>{t('Choose a folder for backups above. Best on another disk.')}</p> : <>
      <div className="flex flex-wrap items-center gap-3">
        <button type="button" className="btn primary" disabled={!!busy||!found} onClick={()=>void act('create',async()=>{
          const {backup} = await api.createBackup(found!.encryption)
          return t('Saved {name}.',{name:backup.name})+(backup.leftOut.length?' '+(backup.encrypted?t('It is not complete. Left out: {paths}.',{paths:backup.leftOut.join(', ')}):t('It is not complete. See below what was missing.')):'')
        })}>{t(busy==='create'?'Backing up…':'Back up now')}</button>
        {job && <label className="flex items-center gap-2"><Toggle label={t('Back up on a schedule')} checked={job.enabled} disabled={!!busy} onChange={enabled=>void run('job',async()=>{ await api.toggleJob(JOB,enabled); await changed() })}/>
          {t('Back up on a schedule')} <span className="muted">{describeSchedule(job.schedule,locale,t)}</span></label>}
      </div>
      {job?.lastStatus==='error' && <p role="alert">{t('Last run failed.')} {lastFailure(job,locale)}</p>}
      {done && <p role="status">{done}</p>}
      {found && (found.backups.length ? <ul className="space-y-2" aria-label={t('Backups')}>{found.backups.map(item=><li key={item.name} className="flex flex-wrap items-center gap-2">
        {'problem' in item ? <span className="flex-1 min-w-40">{item.name}<br/><span className="muted">{errorText(item.problem,item.text,locale)}</span></span> : <>
          <span className="flex-1 min-w-40">{stamp(item.createdAt,locale)} <span className="chip">{t(item.scheduled?'Scheduled':'Yours')}</span><br/><span className="muted">{contents(item)}</span>{gaps(item)}</span>
          <button type="button" className="btn" disabled={!!busy} aria-label={t('Check {name}',{name:item.name})} onClick={()=>void act('verify',async()=>{ await api.verifyBackup(item.name); return checked(item) })}>{t('Check')}</button>
          <button type="button" className="btn" disabled={!!busy} aria-label={t('Restore {name}',{name:item.name})} onClick={()=>{setDone('');ask({shown:found,backup:item})}}>{t('Restore…')}</button></>}
      </li>)}</ul> : <p className="muted">{t('There are no backups in this folder yet.')}</p>)}
      {!!found?.unfinished?.length && <p className="break-words">{t('Unfinished backups that Solum does not know are hidden in this folder: {names}. One without encryption holds everything readable. Delete them yourself when no other computer is making a backup here.',{names:found.unfinished.join(', ')})}</p>}
    </>}
    {asking && <div role="group" aria-label={t('Restore this backup?')} className="card space-y-2">
      <p>{t('Everything in this workspace is replaced by the backup from {date}: records, chats, files, settings and the memory in the workspace.',{date:stamp(asking.createdAt,locale)})} {contents(asking)}</p>
      <p>{t('The workspace of now is set aside and not deleted. It happens when you restart Solum. Close agents that are connected to Solum first.')}</p>
      <p>{t('What this workspace does not allow stays off, even if the backup had it on. A new computer allows only what Solum starts with. Afterwards you see here which settings that were.')}</p>
      {gaps(asking)}
      {outside(asking)}
      {asking.encrypted && <><label className="block">{t('Passphrase of this backup')}<input className="field" type="password" autoComplete="off" spellCheck={false} value={passphrase} disabled={!!busy} onChange={event=>setPassphrase(event.target.value)}/></label>
        <p className="muted">{t('It is the one that was set when this backup was made. Solum puts a copy without encryption into your workspace, where nothing is encrypted, and does not keep the passphrase.')}</p></>}
      <div className="actions"><button type="button" className="btn" disabled={!!busy} onClick={()=>ask()}>{t('Cancel')}</button>
        <button type="button" className="btn danger" disabled={!!busy||(asking.encrypted&&!passphrase)} onClick={()=>void act('restore',async()=>{ await (asking.encrypted?api.restoreBackup(question!.shown,asking,passphrase):api.restoreBackup(question!.shown,asking)); return '' })}>{t('Restore at the next start')}</button></div>
    </div>}
  </div>
}
