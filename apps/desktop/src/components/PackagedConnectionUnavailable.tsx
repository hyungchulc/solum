import { Mark } from './ui'
import { useEffect, useState } from 'react'
import { formatElapsed, formatNumber, useI18n, type MessageKey } from '../i18n'
import { cancelWaitingRestore, endEarlierService, managedLastError, type LastError, type ManagedStatus, type ManagedReason, type StartStep } from '../daemonConnection'
import { placeWords } from './RecoveryPanel'
import { stamp } from './ui'
import { UpdateWayBack } from './Updates'
const detail:Record<ManagedReason,MessageKey>={
  'not-bundled':'The packaged service files were not found.',
  'startup-failed':'The local service could not start.',
  'workspace-unavailable':'The owned workspace could not be opened.',
  'port-unavailable':'A local service port could not be reserved.',
  'launch-timeout':'The local service did not finish starting in time.',
  'launch-rejected':'The service startup receipt could not be verified.',
  'already-running':'Another Solum service still uses this workspace.',
  'child-exited':'The local service exited during startup.',
  'child-state-unknown':'The service state is unknown. Quit Solum and open it again to recover safely.',
  'health-unavailable':'The local service did not pass its authenticated readiness check.',
  'health-proof-rejected':'The local service returned an invalid identity proof.',
  'health-response-invalid':'The verified service returned an invalid readiness response.',
  'health-proof-timeout':'The local service identity check did not answer in time.',
  'health-connect-unavailable':'The local service did not accept the readiness connection.',
  'health-handshake-unavailable':'The local service HTTP connection could not be initialized.',
  'health-proof-setup-unavailable':'The local service identity challenge could not be prepared.',
  'health-proven-stream-unavailable':'The verified local service closed its connection before readiness was confirmed.',
  'health-proven-request-failed':'The verified local service could not complete the readiness request.',
  'health-proven-stream-timeout':'The verified local service connection did not become ready in time.',
  'health-admission-rejected':'The local service passed readiness but the app could not take ownership of it.',
  'health-timed-out':'The local service readiness check did not finish in time.',
  'exited':'The local service exited.',
  'unsupported':'This window cannot start the packaged service.',
}
/** solumd was there and ended, so it can have noted why. */
const ENDED = new Set<ManagedReason>(['startup-failed','child-exited','exited'])

const doing:Record<StartStep,MessageKey>={
  lock:'Waiting for an earlier Solum service to end…',
  restore:'Restoring your backup…',
  exchange:'Putting the backup in place…',
  database:'Checking the database…',
  recover:'The database is damaged. Looking for a sound backup…',
  open:'Opening the database…',
  memory:'Opening the memory…',
  start:'Starting the rest of Solum…',
}
/** A step that says no share is worth a word about its time only when it takes long. */
const LONG_SECONDS=15

/** Do not mount workspace components (including quick capture) in an unbound packaged window. */
export function PackagedConnectionUnavailable({starting=false,reason,retry,progress,earlier,restore}:{starting?:boolean;reason?:ManagedReason;retry?:()=>void}&Pick<ManagedStatus,'progress'|'earlier'|'restore'>) {
  const { t, locale } = useI18n()
  const held = reason==='already-running', share = starting?progress?.percent:undefined
  const [error,setError] = useState<LastError>()
  useEffect(()=>{
    let here = true
    setError(undefined)
    if (!starting&&retry&&reason&&ENDED.has(reason)) void managedLastError().then(found=>{ if (here) setError(found) })
    return ()=>{ here = false }
  },[starting,reason,!!retry])
  return <main className="loading-screen" data-tauri-drag-region>
    <Mark width={40}/>
    <h1>{t(starting?'Connecting to the packaged daemon…':'Packaged workspace connection unavailable')}</h1>
    <p role={starting?'status':'alert'}>{t(starting&&progress?doing[progress.step]:'Solum sends no workspace request until its native connection is verified.')}</p>
    {share!==undefined&&<p className="muted tabular-nums"><progress max={100} value={share} aria-label={t('Restoring your backup…')}/> {share}%{progress?.total!==undefined&&<> · {t('{done} of {total} files',{done:formatNumber(locale,progress.done??0),total:formatNumber(locale,progress.total)})}</>}</p>}
    {starting&&progress&&share===undefined&&progress.seconds>=LONG_SECONDS&&<p className="muted tabular-nums">{t('This step has taken {time} so far.',{time:formatElapsed(locale,progress.seconds)})}</p>}
    {!starting&&reason&&<p className="muted">{t(detail[reason])}</p>}
    {!starting&&progress&&!held&&<p className="muted">{t('It stopped at this step: {step}',{step:t(doing[progress.step])})}</p>}
    {!starting&&error?.kind==='NewerDataError'&&<p className="muted">{t('This workspace was last used with a newer version of Solum. Install that version again to open it.')}</p>}
    {!starting&&error&&<p className="muted">{t('The last error, {time}: {error}',{time:stamp(error.at,locale),error:placeWords(error)})}</p>}
    {held&&<p className="muted">{earlier?.canEnd
      ?t('It belongs to a Solum that was closed without its service, and has been running since {time}. Ending it stops what it is still working on.',{time:stamp(earlier.since,locale)})
      :t('Solum cannot tell for certain that it was started by this app, so it does not end it. Close the other Solum, or end the service where you started it. If you do not know of any, restart the computer.')}</p>}
    {retry&&restore&&!held&&<p className="muted">{t('The backup from {date} has not replaced anything yet. If you cancel, Solum starts with your workspace as it was.',{date:stamp(restore.createdAt,locale)})}</p>}
    {retry&&!starting&&!held&&<UpdateWayBack/>}
    {retry&&<div className="actions">
      {held&&earlier?.canEnd&&<button className="btn primary" onClick={()=>void endEarlierService(earlier.since)}>{t('End it and start Solum')}</button>}
      {!starting&&reason!=='child-state-unknown'&&<button className={held&&earlier?.canEnd?'btn':'btn primary'} onClick={retry}>{t('Retry')}</button>}
      {restore&&!held&&<button className="btn" onClick={()=>void cancelWaitingRestore(restore.id)}>{t('Cancel the restore')}</button>}
    </div>}
  </main>
}
