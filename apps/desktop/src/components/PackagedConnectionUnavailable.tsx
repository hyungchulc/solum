import { Mark } from './ui'
import { useI18n, type MessageKey } from '../i18n'
import { useEffect, useState } from 'react'
import { managedLastError, type LastError, type ManagedReason } from '../daemonConnection'
import { placeWords } from './RecoveryPanel'
import { stamp } from './ui'
const detail:Record<ManagedReason,MessageKey>={
  'not-bundled':'The packaged service files were not found.',
  'startup-failed':'The local service could not start.',
  'workspace-unavailable':'The owned workspace could not be opened.',
  'port-unavailable':'A local service port could not be reserved.',
  'launch-timeout':'The local service did not finish starting in time.',
  'launch-rejected':'The service startup receipt could not be verified.',
  'child-exited':'The local service exited during startup.',
  'child-state-unknown':'The service state is unknown. Close and reopen Solum to recover safely.',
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

/** Do not mount workspace components (including quick capture) in an unbound packaged window. */
export function PackagedConnectionUnavailable({starting=false,reason,retry}:{starting?:boolean;reason?:ManagedReason;retry?:()=>void}) {
  const { t, locale } = useI18n()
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
    <p role={starting?'status':'alert'}>{t('Solum sends no workspace request until its native connection is verified.')}</p>
    {!starting&&reason&&<p className="muted">{t(detail[reason])}</p>}
    {!starting&&error&&<p className="muted">{t('The last error, {time}: {error}',{time:stamp(error.at,locale),error:placeWords(error)})}</p>}
    {!starting&&reason!=='child-state-unknown'&&retry&&<button className="btn primary" onClick={retry}>{t('Retry')}</button>}
  </main>
}
