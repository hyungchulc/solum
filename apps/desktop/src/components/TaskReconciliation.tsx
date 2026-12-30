import {useCallback,useEffect,useRef,useState} from 'react'
import type {Api,TaskReconciliationPreview,TaskReconciliationBlockers} from '../api'
import {formatMoment,formatNumber,useI18n,type MessageKey} from '../i18n'
import {useApi} from '../workspace'
import {errorMessage} from './ui'

const digestValid=(x:unknown):x is string=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x)
const positive=(x:unknown):x is number=>typeof x==='number'&&Number.isSafeInteger(x)&&x>0
const nonnegative=(x:unknown):x is number=>typeof x==='number'&&Number.isSafeInteger(x)&&x>=0
const text=(x:unknown):x is string=>typeof x==='string'&&!!x.trim()&&x.length<=200&&!x.includes('\0')
const time=(x:unknown):x is string=>typeof x==='string'&&Number.isFinite(Date.parse(x))
const workerLabels={queued:'Waiting',claimed:'Task worker claimed',sending:'Running',succeeded:'Done',failed:'Failed',held:'Task held',cancelled:'Cancelled'} as const satisfies Record<string,MessageKey>
const reasonLabels={running:'A Task is still running. Acknowledgement is not available.',owner_unverified:'The current Task owner cannot be verified. It cannot be acknowledged yet.',worker_still_claimed:'A worker may still be running. Wait for its receipt before reviewing.',evidence_unavailable:'The durable receipt or its reservations could not be verified. It cannot be acknowledged.'} as const satisfies Record<string,MessageKey>
const money=(micros:number)=>`USD ${(micros/1_000_000).toFixed(6)}`
const optionalTime=(x:unknown)=>x===undefined||nonnegative(x)&&Number.isFinite(new Date(x).getTime())

/** Never infer acknowledgement authority from an uncertain label, a missing
 * receipt or a prior approval. Bind the review to the exact managed response. */
export function reviewedReceipt(value:unknown,runId:string,recordId?:string):TaskReconciliationPreview|undefined {
  if(!value||typeof value!=='object'||Array.isArray(value))return
  const v=value as TaskReconciliationPreview
  if(v.runId!==runId||!text(v.runId)||!text(v.recordId)||recordId!==undefined&&v.recordId!==recordId||!['admitted','held','cancelled'].includes(v.admissionState??'')||!time(v.startedAt)||v.finishedAt!==undefined&&!time(v.finishedAt)||!digestValid(v.digest)||!positive(v.reservedCostMicros))return
  if(!Array.isArray(v.reservedTokens)||!v.reservedTokens.length||v.reservedTokens.length>16||!v.reservedTokens.every(x=>x&&text(x.model)&&positive(x.tokens))||new Set(v.reservedTokens.map(x=>x.model)).size!==v.reservedTokens.length)return
  if(!Array.isArray(v.workers)||v.workers.length>16||!v.workers.every(x=>x&&text(x.workerId)&&Object.hasOwn(workerLabels,x.state)&&typeof x.possiblySent==='boolean'&&typeof x.uncertain==='boolean'&&optionalTime(x.sentAt)&&optionalTime(x.receiptAt)&&(!(x.uncertain||x.sentAt!==undefined||x.state==='sending'||x.state==='claimed')||x.possiblySent))||new Set(v.workers.map(x=>x.workerId)).size!==v.workers.length)return
  if(v.reason==='ready'&&v.eligible===true&&v.acknowledgedAt===undefined&&!v.workers.some(x=>x.state==='claimed'||x.state==='sending'))return v
  if(v.reason==='acknowledged'&&v.eligible===false&&time(v.acknowledgedAt)&&['held','cancelled'].includes(v.admissionState??'')&&!v.workers.some(x=>x.state==='claimed'||x.state==='sending'))return v
}
const keyOf=(v:TaskReconciliationPreview|undefined)=>v?.eligible===true?JSON.stringify(v):undefined

export function TaskReconciliation({runId,recordId,preview,readOk,visible=true,refresh}:{runId:string;recordId?:string;preview?:TaskReconciliationPreview;readOk:boolean;visible?:boolean;refresh:()=>Promise<void>}) {
  const {t,locale}=useI18n(),api=useApi()
  const [review,setReview]=useState<string>(),[accepted,setAccepted]=useState(false),[pending,setPending]=useState(false),[checking,setChecking]=useState(false),[failure,setFailure]=useState(''),[changed,setChanged]=useState(false)
  const section=useRef<HTMLDivElement>(null),heading=useRef<HTMLHeadingElement>(null),reviewButton=useRef<HTMLButtonElement>(null),status=useRef<HTMLParagraphElement>(null),returnFocus=useRef(false),lastFocus=useRef<HTMLElement|undefined>(undefined)
  const alive=useRef(false),seq=useRef(0),locked=useRef(false),reviewOwner=useRef<{api:Api;runId:string;recordId?:string}|undefined>(undefined)
  const verified=readOk&&visible?reviewedReceipt(preview,runId,recordId):undefined
  const key=keyOf(verified),open=!!review&&review===key&&reviewOwner.current?.api===api&&reviewOwner.current.runId===runId&&reviewOwner.current.recordId===recordId
  // The first commit already holds these defaults; clearing them again on mount wiped a review
  // clicked before this passive effect flushed (flaky "Review uncertain task" test).
  const mounted=useRef(false)
  useEffect(()=>{alive.current=true;if(!mounted.current){mounted.current=true;return()=>{alive.current=false;seq.current++}}reviewOwner.current=undefined;setReview(undefined);setAccepted(false);setChanged(false);setFailure('');setChecking(false);setPending(false);locked.current=false;return()=>{alive.current=false;seq.current++}},[api,runId,recordId,visible])
  useEffect(()=>{if(review&&review!==key){returnFocus.current=!!section.current?.contains(document.activeElement)||!!lastFocus.current&&!lastFocus.current.isConnected;setReview(undefined);setAccepted(false);setChanged(true)}},[key,review])
  useEffect(()=>{if(open)heading.current?.focus();else if(returnFocus.current){returnFocus.current=false;(reviewButton.current??status.current)?.focus()}},[open,key])
  useEffect(()=>{if(!open||!visible||pending)return;const timer=setInterval(()=>void refresh(),2000);return()=>clearInterval(timer)},[open,visible,pending,refresh])
  const begin=async()=>{
    if(!key||locked.current)return
    const mine=++seq.current;locked.current=true;reviewOwner.current={api,runId,recordId};setChecking(true);setFailure('');setChanged(false);setAccepted(false);setReview(key)
    try{await refresh()}finally{if(alive.current&&seq.current===mine){locked.current=false;setChecking(false)}}
  }
  const back=()=>{returnFocus.current=true;setReview(undefined);setAccepted(false)}
  const check=async()=>{
    if(locked.current)return
    const mine=++seq.current;locked.current=true;setChecking(true);setChanged(false);setFailure('')
    try{await refresh()}finally{if(alive.current&&seq.current===mine){locked.current=false;setChecking(false)}}
  }
  const confirm=async()=>{
    if(!open||!accepted||!verified||!digestValid(verified.digest)||locked.current||checking||!readOk)return
    const mine=++seq.current;locked.current=true;setPending(true);setAccepted(false);setFailure('');setChanged(false);setReview(undefined);returnFocus.current=true
    try{await api.reconcileTaskRun(runId,verified.digest,true)}catch(error){if(alive.current&&seq.current===mine){if((error as {status?:number})?.status===409)setChanged(true);else setFailure(errorMessage(error))}}
    finally{if(alive.current&&seq.current===mine){try{await refresh()}finally{if(alive.current&&seq.current===mine){locked.current=false;setPending(false);(reviewButton.current??status.current)?.focus()}}}}
  }
  const acknowledged=verified?.reason==='acknowledged'
  const mine=readOk&&preview?.runId===runId&&(!recordId||preview.recordId===recordId)?preview:undefined
  const until=mine?.reason==='worker_still_claimed'&&nonnegative(mine.waitUntil)?formatMoment(locale,new Date(mine.waitUntil).toISOString()):undefined
  const reason=readOk&&preview?.runId===runId&&(!recordId||preview.recordId===recordId)&&preview.eligible===false&&Object.hasOwn(reasonLabels,preview.reason)?reasonLabels[preview.reason as keyof typeof reasonLabels]:undefined
  return <div ref={section} className="task-reconciliation" aria-label={t('Task uncertainty review')}
    onFocusCapture={event=>{if(event.target instanceof HTMLElement)lastFocus.current=event.target}}
    onBlurCapture={event=>{if(event.relatedTarget instanceof Node&&!section.current?.contains(event.relatedTarget))lastFocus.current=undefined}}>
    {mine?.cutOff&&!acknowledged&&<p>{t('Solum stopped while this Task was running. It may have done a part of its work, and nobody knows how much. Solum does not start it again.')}</p>}
    {acknowledged?<p ref={status} tabIndex={-1} role="status"><strong>{t('Uncertainty acknowledged — no retry')}</strong><br/>{t('The outcome remains uncertain. The original receipts and reservations are kept.')}</p>:
      !readOk||!visible?<p ref={status} tabIndex={-1} className="muted">{t('Task status not verified')}</p>:
      !key?<p ref={status} tabIndex={-1} className="muted">{until?t('A worker can still be at work until {time}. After that you can review this Task.',{time:until}):t(reason??'The durable receipt or its reservations could not be verified. It cannot be acknowledged.')}</p>:null}
    {!key&&!acknowledged&&readOk&&visible&&!pending&&<button type="button" className="btn" disabled={checking} onClick={()=>void check()}>{t('Check task status')}</button>}
    {key&&!open&&!pending&&<button ref={reviewButton} type="button" className="btn" disabled={checking} onClick={()=>void begin()}>{t('Review uncertain task')}</button>}
    {open&&verified&&<div className="task-reconciliation-review" role="group" aria-label={t('Review uncertain task')}>
      <h4 ref={heading} tabIndex={-1}>{t('Review uncertain task')}</h4>
      <p>{t('Workers may already have received this request or still have external effects. Acknowledgement does not prove delivery, stop external work, retry this Task or release its reservations.')}</p>
      <p>{t('Retained cost reservation: {cost}',{cost:money(verified.reservedCostMicros!)})}</p>
      <ul className="task-reconciliation-reservations">{verified.reservedTokens.map(row=><li key={row.model}>{t('{model}: {count} reserved tokens',{model:row.model,count:formatNumber(locale,row.tokens)})}</li>)}</ul>
      <ul className="task-reconciliation-workers">{verified.workers.map(row=><li key={row.workerId}><strong dir="auto">{row.workerId}</strong> · {t(workerLabels[row.state as keyof typeof workerLabels])}<br/>{t(row.possiblySent?'Possibly sent':'No send recorded')}{row.uncertain&&<> · {t('Outcome uncertain')}</>}</li>)}</ul>
      {!verified.workers.length&&<p className="muted">{t('No worker receipts recorded. The reservation is still retained.')}</p>}
      <p className="muted task-reconciliation-digest">SHA-256: {verified.digest}</p>
      <p>{t('Other Tasks do not wait for this one. What it reserved still counts against your budgets.')}</p>
      <label className="task-reconciliation-check"><input type="checkbox" checked={accepted} disabled={checking||pending} onChange={event=>setAccepted(event.target.checked)}/><span>{t('I understand possible delivery and accept the uncertainty without retrying this Task or releasing its reservations.')}</span></label>
      <div className="actions"><button type="button" className="btn" onClick={back}>{t('Back')}</button><button type="button" className="btn primary" disabled={!accepted||checking||pending||!readOk} onClick={()=>void confirm()}>{t('Acknowledge uncertainty')}</button></div>
    </div>}
    {(checking||pending)&&<p ref={status} tabIndex={-1} role="status">{t(pending?'Acknowledgement requested — checking receipt.':'Checking task status…')}</p>}
    {changed&&<p ref={status} tabIndex={-1} role="status">{t('Task evidence changed. Review the current receipt before acknowledging.')}</p>}
    {failure&&<p role="alert">{failure}</p>}
  </div>
}

type Inspection=Awaited<ReturnType<Api['taskRun']>>
export interface TaskDetailChoice {runId:string;recordId?:string;title:string}
/** Dashboard detail reads the exact managed receipt, never the activity row as authority. */
export function TaskReconciliationDetail({choice,close,onChanged}:{choice:TaskDetailChoice;close:()=>void;onChanged:()=>void}) {
  const {t}=useI18n(),api=useApi(),[state,setState]=useState<Inspection>(),[readOk,setReadOk]=useState(false),[failure,setFailure]=useState('')
  const alive=useRef(false),seq=useRef(0),controller=useRef<AbortController|undefined>(undefined),heading=useRef<HTMLHeadingElement>(null)
  const translateNow=useRef(t);translateNow.current=t
  const refresh=useCallback(async()=>{
    const mine=++seq.current;controller.current?.abort();const request=new AbortController();controller.current=request
    try{const result=await api.taskRun(choice.runId,request.signal);if(!alive.current||mine!==seq.current)return
      if(result.run.id!==choice.runId||choice.recordId!==undefined&&result.run.recordId!==choice.recordId)throw Error(translateNow.current('Task receipt no longer matches this proposal.'))
      setState(result);setReadOk(true);setFailure('');if(reviewedReceipt(result.reconciliation,choice.runId,result.run.recordId)?.reason==='acknowledged')onChanged()
    }catch(error){if(alive.current&&mine===seq.current&&!request.signal.aborted){setReadOk(false);setFailure(errorMessage(error))}}
  },[api,choice.runId,choice.recordId,onChanged])
  useEffect(()=>{alive.current=true;setReadOk(false);setState(undefined);setFailure('');heading.current?.focus();void refresh();return()=>{alive.current=false;seq.current++;controller.current?.abort()}},[refresh])
  return <section className="task-reconciliation-detail" aria-label={t('Task uncertainty review')}><h4 ref={heading} tabIndex={-1}>{choice.title}</h4>
    <button type="button" className="btn" onClick={close}>{t('Close task review')}</button>
    {!readOk&&<p className="muted">{t('Task status not verified')}</p>}
    {failure&&<p role="alert">{failure}</p>}
    {(!readOk||state?.start!=='uncertain'||state.reconciliation?.reason==='acknowledged')&&<button type="button" className="btn" onClick={()=>void refresh()}>{t('Check task status')}</button>}
    {readOk&&!!state?.run.plan?.workers.length&&<section className="activity-detail-body"><h3>{t('Instructions')}</h3>{state.run.plan.workers.map(worker=>{
      const receipt=state.dispatch.workers.find(row=>row.workerId===worker.id)
      return <details key={worker.id} className="task-worker-detail"><summary>{worker.role} · {'name' in worker.destination.place?worker.destination.place.name:worker.destination.place.at} ({worker.destination.model})</summary>
        <pre>{worker.instruction}</pre>{receipt?.result&&<><h4>{t('Results')}</h4><pre>{receipt.result}</pre></>}
        {receipt?.sentAt!==undefined&&<p>{t('Dispatched at')}: {new Date(receipt.sentAt).toLocaleString()}</p>}
        {receipt?.finishedAt!==undefined&&<p>{t('Finished')}: {new Date(receipt.finishedAt).toLocaleString()}</p>}
      </details>
    })}</section>}
    {state?.start==='uncertain'&&<TaskReconciliation runId={choice.runId} recordId={state.run.recordId} preview={state.reconciliation} readOk={readOk} refresh={refresh}/>}
  </section>
}

/** Explicit read so no implicit connection or consent occurs when opening Home.
 * Also finds uncertain tombstones which no longer have a live activity row. */
export function TaskReconciliationBlockerList({choose,refreshToken}:{choose:(choice:TaskDetailChoice)=>void;refreshToken:number}) {
  const {t}=useI18n(),api=useApi(),[opened,setOpened]=useState(false),[state,setState]=useState<TaskReconciliationBlockers>(),[failure,setFailure]=useState(''),[loading,setLoading]=useState(false)
  const seq=useRef(0),controller=useRef<AbortController|undefined>(undefined),alive=useRef(false),lastToken=useRef(refreshToken)
  const translateNow=useRef(t);translateNow.current=t
  useEffect(()=>{alive.current=true;setOpened(false);setState(undefined);setFailure('');setLoading(false);return()=>{alive.current=false;seq.current++;controller.current?.abort()}},[api])
  const refresh=useCallback(async()=>{
    const mine=++seq.current;controller.current?.abort();const request=new AbortController();controller.current=request;setLoading(true);setFailure('');setState(undefined)
    try{const result=await api.taskReconciliationBlockers(request.signal);if(!alive.current||mine!==seq.current)return
      if(!result||!Array.isArray(result.blockers)||result.blockers.length>64||!result.blockers.every(row=>row&&text(row.runId)&&(row.recordId===undefined||text(row.recordId)))||new Set(result.blockers.map(row=>row.runId)).size!==result.blockers.length||!nonnegative(result.otherWorkspace)||typeof result.truncated!=='boolean')throw Error(translateNow.current('Task status not verified'))
      setState(result)
    }catch(error){if(alive.current&&mine===seq.current&&!request.signal.aborted)setFailure(errorMessage(error))}
    finally{if(alive.current&&mine===seq.current)setLoading(false)}
  },[api])
  useEffect(()=>{if(lastToken.current!==refreshToken){lastToken.current=refreshToken;if(opened)void refresh()}},[refreshToken,opened,refresh])
  return <div className="task-reconciliation-list">
    <button type="button" className="btn" data-task-blockers-review disabled={loading} onClick={()=>{setOpened(true);void refresh()}}>{t('Review unclear Tasks')}</button>
    {loading&&<p role="status">{t('Checking task status…')}</p>}
    {failure&&<p role="alert">{failure}</p>}
    {opened&&state&&<div>
      {!state.blockers.length&&!state.otherWorkspace&&<p>{t('No unresolved Task starts to review.')}</p>}
      {!!state.otherWorkspace&&<p className="muted">{t('{count} unresolved starts belong to another workspace generation and cannot be acknowledged here.',{count:state.otherWorkspace})}</p>}
      {state.truncated&&<p className="muted">{t('More unresolved starts may exist. Review these and refresh.')}</p>}
      <ul>{state.blockers.map(row=><li key={row.runId}>
        <button type="button" className="btn" onClick={()=>choose({runId:row.runId,recordId:row.recordId,title:t('Task {id}',{id:row.runId})})}>{t('Review Task {id}',{id:row.runId})}</button>
      </li>)}</ul>
    </div>}
  </div>
}
