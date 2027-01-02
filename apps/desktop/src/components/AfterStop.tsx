import { useEffect, useRef, useState } from 'react'
import type { RecoveryState, StoppedWork } from '../api'
import { useApi } from '../workspace'
import { useI18n, type MessageKey } from '../i18n'
import { jobName } from '../i18n/jobLabels'
import { errorMessage, stamp, useAction } from './ui'

/** Where the way on of a piece of work is. `Import` is in the settings. */
export type WayOn = 'Home'|'One DB'|'Meetings'|'Scheduler'|'Import'
export const imports = {reprise:'Import from Reprise',chats:'Import of chats',notes:'Import of notes',notion:'Read from Notion'} as const satisfies Record<Extract<StoppedWork,{kind:'import'}>['what'],MessageKey>

/** The name of a piece of work as the user knows it, for here and for the bell. */
export function workName(work:StoppedWork,t:(key:MessageKey)=>string) {
  switch (work.kind) {
    case 'home': return work.title ?? t('A question in Home')
    case 'import': return t(imports[work.what])
    case 'job': return jobName(work.job.id,work.job.type,work.job.name,t)
    default: return work.title
  }
}
const hints = {
  home:'It was not sent again. You find it in Home.',task:'Open the task and press “Run again” for the rest. What came until then is kept.',recording:'What was recorded until then is kept.',
  import:'Start it again if you still want it. What is there already is not taken twice.',job:'It runs again at its next time, or when you start it.',
} as const satisfies Record<StoppedWork['kind'],MessageKey>
const hintOf = (work:StoppedWork):MessageKey => work.kind==='job'&&work.over ? 'It had only this one time. Give it a new one if you still want it.' : hints[work.kind]
const actions = {Home:'Open Home','One DB':'Open the record',Meetings:'Open Meetings',Scheduler:'Open Scheduler',Import:'Open Settings'} as const satisfies Record<WayOn,MessageKey>
function wayOn(work:StoppedWork):WayOn {
  switch (work.kind) {
    case 'home': return 'Home'
    case 'task': return 'One DB'
    case 'recording': return 'Meetings'
    case 'import': return work.what==='reprise'?'Import':work.what==='chats'?'Home':'One DB'
    case 'job': return 'Scheduler'
  }
}

/**
 * After a stop that was not a clean one: what it has cut off, each with its way on, and after two of them in a short time first of all the
 * question about safe mode. It is told in one run. With nothing cut off, only the bell has a line. Nothing here sends or starts work again.
 * `asked` goes up when the user wants to see it again from the bell.
 */
export function AfterStop({asked,fresh,go,openLog,changed}:{asked:number;/** Changes when the workspace was read again. */ fresh:unknown;go:(to:WayOn,recordId?:string)=>void;openLog:()=>void;changed:()=>Promise<void>}) {
  const api = useApi(), {t,locale} = useI18n(), {busy,error,run} = useAction()
  const [state,setState] = useState<RecoveryState>(), [closed,setClosed] = useState(false), [failed,setFailed] = useState('')
  const box = useRef<HTMLElement>(null)
  useEffect(()=>{
    let here = true
    // When the app cannot ask, it says so itself. Only a press gets an answer here.
    api.recovery().then(({recovery})=>{ if (here) { setState(recovery);setFailed('') } },problem=>{ if (here&&asked) setFailed(errorMessage(problem)) })
    return ()=>{ here = false }
  },[api,asked])
  useEffect(()=>setClosed(false),[asked])
  // The question can be answered in the settings too.
  const waits = useRef(false)
  useEffect(()=>{ if (waits.current) void api.recovery().then(({recovery})=>setState(recovery),()=>{}) },[api,fresh])
  const stop = state?.stop, question = state?.safeMode.source==='question', work = stop?.work??[]
  const shown = !!state&&(question||!closed&&!!work.length&&(!!stop?.tell||asked>0))
  const id = stop?.id
  waits.current = question
  useEffect(()=>{ if (shown&&id) void api.seeStop(id,'told').catch(()=>{}) },[api,shown,id])
  useEffect(()=>{ if (asked&&shown) box.current?.focus() },[asked,shown])
  if (failed) return <div className="refresh-error" role="alert"><span>{failed}</span><button className="btn" onClick={()=>setFailed('')}>{t('Close')}</button></div>
  if (!shown) return null
  const choose = (on:boolean) => void run('safe',async()=>{ setState((await api.setSafeMode(on)).recovery);await changed() })
  return <section ref={box} tabIndex={-1} className="refresh-notice recovery-notice" role={question?'alert':'status'} aria-label={t('After a crash')}>
    <div>
      <strong>{t(question?'Solum stopped twice within a few minutes':'Solum stopped unexpectedly')}</strong>
      {question && <p>{t('A plugin or a scheduled job may be the reason, so they wait until you choose. In safe mode they stay off until you switch it off in Settings.')}</p>}
      {!!work.length && !!stop && <><p>{t('About {time}. This was cut off, and nothing of it was sent or started again:',{time:stamp(stop.at,locale)})}</p>
        <ul className="recovery-backups">{work.map((item,index)=>{
          const to = wayOn(item), name = workName(item,t)
          return <li key={index} className="flex items-center gap-2 flex-wrap"><div className="min-w-0 flex-1"><strong className="break-words line-clamp-3">{name}</strong><p className="muted">{t(hintOf(item))}</p></div>
            <button type="button" className="btn" aria-label={`${t(actions[to])}: ${name}`} onClick={()=>go(to,'recordId' in item?item.recordId:undefined)}>{t(actions[to])}</button></li>
        })}</ul></>}
      {error && <p role="alert">{error}</p>}
    </div>
    <div className="recovery-notice-actions">
      {question && <><button type="button" className="btn primary" disabled={!!busy} onClick={()=>choose(true)}>{t('Start in safe mode')}</button>
        <button type="button" className="btn" disabled={!!busy} onClick={()=>choose(false)}>{t('Start everything')}</button></>}
      <button type="button" className="btn" onClick={openLog}>{t('View log')}</button>
      {!question && <button type="button" className="btn" onClick={()=>{ setClosed(true);if (id) void api.seeStop(id,'closed').then(changed,()=>{}) }}>{t('Got it')}</button>}
    </div>
  </section>
}
