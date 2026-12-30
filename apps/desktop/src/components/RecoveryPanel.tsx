import { useEffect, useRef, useState } from 'react'
import { Copy } from 'lucide-react'
import type { ErrorPlace, RecoveryState } from '../api'
import { useApi } from '../workspace'
import { useI18n } from '../i18n'
import { Row } from './settingsParts'
import { errorMessage, stamp, useAction } from './ui'

/** Set by whoever opens the settings for the log, which is far down in its tab. */
export const recoveryPlace = {wanted:false}

/** As it is in the log, for somebody who reads code. */
export const placeWords = ({kind,code,place,version}:ErrorPlace) => [kind,code,place,version].filter(Boolean).join(' · ')
function logText({crashes,errors}:RecoveryState) {
  return [...crashes.map(({at,stoppedAt,reason})=>`${stoppedAt??at} stopped without a clean end${reason?` · ${placeWords(reason)}`:''}`),
    ...errors.map(error=>`${error.at} ${error.fatal?'error that ended it':error.from?'error in the window':'error'} · ${placeWords(error)} · ${error.count}x`)].join('\n')
}

/** Safe mode, and what Solum has noted about its own stops and errors. */
export function RecoveryPanel({changed}:{changed?:()=>Promise<void>}) {
  const api = useApi(), {t,locale} = useI18n(), {busy,error,run} = useAction()
  const [state,setState] = useState<RecoveryState>(), [failed,setFailed] = useState(''), [note,setNote] = useState('')
  const root = useRef<HTMLDivElement>(null)
  useEffect(()=>{
    let here = true
    api.recovery().then(({recovery})=>{ if (here) setState(recovery) },problem=>{ if (here) setFailed(errorMessage(problem)) })
    return ()=>{ here = false }
  },[api])
  useEffect(()=>{ if (state&&recoveryPlace.wanted) { recoveryPlace.wanted = false;root.current?.scrollIntoView?.({block:'center'});root.current?.focus() } },[state])
  if (!state) return <div className="p-3">{failed?<p role="alert">{failed}</p>:<p className="muted">{t('Loading…')}</p>}</div>
  const {safeMode,restartRequired,crashes,errors} = state, empty = !crashes.length&&!errors.length
  const entries = [...crashes.map(item=>({at:item.stoppedAt??item.at,what:t('Solum stopped unexpectedly'),why:item.reason,count:1})),
    ...errors.filter(item=>!item.fatal).map(item=>({at:item.at,what:t(item.from?'Error in the window':'Error in the background'),why:item as ErrorPlace|undefined,count:item.count}))].sort((a,b)=>b.at.localeCompare(a.at))
  const copy = async () => { try { await navigator.clipboard.writeText(logText(state));setNote(t('Copied')) } catch { setNote(t('Select and copy manually')) } }
  return <div ref={root} tabIndex={-1}>
    <Row label={t('Safe mode')} id="settings-safe-mode" hint={t(safeMode.source==='environment'?'It is on by the variable SOLUM_SAFE_MODE, so it cannot be switched off here.':'Plugins do not run, and jobs do not start by themselves. Everything else works as usual, also MCP servers. What was missed is caught up once afterwards.')}>
      <button id="settings-safe-mode" type="button" role="switch" className="mac-switch" aria-label={t('Safe mode')} aria-checked={safeMode.on} disabled={!!busy||safeMode.source==='environment'}
        onClick={()=>void run('safe',async()=>{ setState((await api.setSafeMode(!safeMode.on)).recovery);await changed?.() })}><span/></button>
    </Row>
    {restartRequired && <p className="settings-hint" role="status">{t('A plugin has already run since Solum was opened. Quit Solum and open it again, so that nothing of it runs any more.')}</p>}
    <section className="p-3 space-y-2" aria-label={t('Crash log')}>
      <h4>{t('Crash log')}</h4>
      <p className="muted">{t('Only times, kinds of errors and places in the code, never texts or names. It stays on this computer.')}</p>
      {empty ? <p>{t('No crash and no error is noted.')}</p> : <>
        <ul className="recovery-backups">{entries.map((entry,index)=><li key={index}><strong>{entry.what}</strong> <span className="muted">{stamp(entry.at,locale)}{entry.count>1?` · ${t('{count} times',{count:entry.count})}`:''}</span>
          {entry.why ? <span className="recovery-path">{placeWords(entry.why)}</span> : <p className="muted">{t('Reason not known, such as a forced quit or a power cut.')}</p>}
          {entry.why?.place==='outside' && <p className="muted">{t('This was in code outside Solum, such as a plugin.')}</p>}</li>)}</ul>
        <div className="flex flex-wrap gap-2"><button type="button" className="btn" onClick={()=>void copy()}><Copy/>{t('Copy')}</button>
          <button type="button" className="btn" disabled={!!busy} onClick={()=>void run('empty',async()=>{ setState((await api.clearCrashLog()).recovery);setNote(t('The crash log is empty now.')) })}>{t('Empty the crash log')}</button></div></>}
      <p role="status">{note}</p>
      {error && <p role="alert">{error}</p>}
    </section>
  </div>
}
