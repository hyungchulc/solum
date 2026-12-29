import {useCallback,useEffect,useRef,useState} from 'react'
import type {Api,ToolStep} from '../api'
import {useI18n,type MessageKey} from '../i18n'
import {useApi} from '../workspace'
import {errorMessage} from './ui'
import {TaskReconciliation} from './TaskReconciliation'

type Proposal=NonNullable<ToolStep['taskProposal']>
type Inspection=Awaited<ReturnType<Api['taskRun']>>
const workerLabels={queued:'Waiting',claimed:'Task worker claimed',sending:'Running',succeeded:'Done',failed:'Failed',held:'Task held',cancelled:'Cancelled'} as const satisfies Record<string,MessageKey>
const destination=(value:{model:string;place:{at:string;name?:string}})=>`${value.place.name??value.place.at} (${value.model})`
const money=(micros:number)=>`USD ${(micros/1_000_000).toFixed(6)}`
const digestValid=(value:string)=>/^[a-f0-9]{64}$/.test(value)
const positive=(value:number)=>Number.isSafeInteger(value)&&value>0

/** Approval is bound to the precise preview shown, not a mutable live response.
 * Reject malformed/mismatched snapshots instead of offering an execution control. */
function approvalKey(state:Inspection|undefined,proposal:Proposal):string|undefined {
  if(!state||state.run.id!==proposal.runId||state.run.recordId!==proposal.recordId||state.run.state!=='admitted'||state.start!=='not_started'||state.run.uncertain||!state.run.plan)return
  const plan=state.run.plan,payloads=state.payloads
  if(!payloads.length||payloads.length!==plan.workers.length||!positive(plan.budget.maxTokens)||!positive(plan.budget.maxCostMicros))return
  const seenWorkers=new Set<string>(),seenDigests=new Set<string>()
  for(const payload of payloads){
    const worker=plan.workers.find(item=>item.id===payload.workerId)
    if(!worker||payload.runId!==proposal.runId||seenWorkers.has(payload.workerId)||seenDigests.has(payload.digest)||!digestValid(payload.digest)||
      typeof payload.system!=='string'||typeof payload.prompt!=='string'||JSON.stringify(worker.destination)!==JSON.stringify(payload.destination)||
      !positive(worker.budget.maxTokens)||!positive(worker.budget.maxCostMicros))return
    seenWorkers.add(payload.workerId);seenDigests.add(payload.digest)
  }
  return JSON.stringify({id:state.run.id,record:state.run.recordId,plan:plan.budget,payloads:payloads.map(payload=>({payload,budget:plan.workers.find(worker=>worker.id===payload.workerId)!.budget}))})
}

export function TaskReceiptList({steps,visible=true,onOpenRecord,onReviewHome}:{steps?:readonly ToolStep[];visible?:boolean;onOpenRecord?:(id:string)=>Promise<unknown>|void;onReviewHome?:()=>Promise<void>|void}) {
  const proposals=[...new Map((steps??[]).flatMap(step=>step.taskProposal?[[step.taskProposal.runId,step.taskProposal] as const]:[])).values()]
  return <>{proposals.map(proposal=><TaskReceipt key={proposal.runId} proposal={proposal} visible={visible} onOpenRecord={onOpenRecord} onReviewHome={onReviewHome}/>)}</>
}

export function TaskReceipt({proposal,visible=true,onOpenRecord,onReviewHome}:{proposal:Proposal;visible?:boolean;onOpenRecord?:(id:string)=>Promise<unknown>|void;onReviewHome?:()=>Promise<void>|void}) {
  const {t}=useI18n(),api=useApi()
  const [state,setState]=useState<Inspection>(),[failure,setFailure]=useState(''),[readOk,setReadOk]=useState(false)
  const [review,setReview]=useState<string>(),[accepted,setAccepted]=useState(false),[starting,setStarting]=useState(false),[cancelling,setCancelling]=useState(false)
  const alive=useRef(false),readSeq=useRef(0),readLock=useRef<number|undefined>(undefined),startLock=useRef(false),cancelLock=useRef(false)
  const translateNow=useRef(t);translateNow.current=t
  const timeline=!!onReviewHome
  const key=readOk?approvalKey(state,proposal):undefined
  const refresh=useCallback(async(force=false)=>{
    if(timeline||!visible||(!force&&readLock.current!==undefined))return
    const seq=++readSeq.current;readLock.current=seq
    try{
      const next=await api.taskRun(proposal.runId)
      if(!alive.current||readSeq.current!==seq)return
      if(next.run.id!==proposal.runId||next.run.recordId!==proposal.recordId)throw new Error(translateNow.current('Task receipt no longer matches this proposal.'))
      setState(next);setReadOk(true)
    }catch(error){if(alive.current&&readSeq.current===seq){setReadOk(false);setFailure(errorMessage(error))}}
    finally{if(readLock.current===seq)readLock.current=undefined}
  },[api,proposal.runId,proposal.recordId,visible,timeline])
  useEffect(()=>{alive.current=true;setReadOk(false);void refresh();return()=>{alive.current=false;readSeq.current++;readLock.current=undefined}},[refresh])
  useEffect(()=>{
    if(!visible||timeline||(!review&&!starting&&state?.start!=='running'))return
    const timer=setInterval(()=>void refresh(),2000)
    return()=>clearInterval(timer)
  },[refresh,review,starting,state?.start,visible,timeline])
  useEffect(()=>{if(review&&review!==key){setReview(undefined);setAccepted(false)}},[key,review])
  const start=async()=>{
    if(startLock.current||!state||!accepted||!review||review!==key)return
    const digests=state.payloads.map(payload=>payload.digest)
    startLock.current=true;setStarting(true);setReadOk(false);readSeq.current++;readLock.current=undefined;setFailure('');setAccepted(false);setReview(undefined)
    try{await api.startTaskRun(proposal.runId,digests,true)}catch(error){if(alive.current)setFailure(errorMessage(error))}
    finally{startLock.current=false;if(alive.current){setStarting(false);await refresh(true)}}
  }
  const cancel=async()=>{
    if(cancelLock.current||!readOk||!state||state.start==='finished'||state.start==='uncertain'||state.run.state==='cancelled')return
    cancelLock.current=true;setCancelling(true);setReadOk(false);readSeq.current++;readLock.current=undefined;setFailure('');setAccepted(false);setReview(undefined)
    try{await api.cancelTaskRun(proposal.runId)}catch(error){if(alive.current)setFailure(errorMessage(error))}
    finally{cancelLock.current=false;if(alive.current){setCancelling(false);await refresh(true)}}
  }
  const refreshReconciliation=useCallback(()=>refresh(true),[refresh])
  const openRecord=async()=>{try{await onOpenRecord?.(proposal.recordId)}catch(error){if(alive.current)setFailure(errorMessage(error))}}
  if(onReviewHome)return <section className="task-receipt" aria-label={t('Task proposal')}>
    <strong>{proposal.title}</strong><p className="muted">{t('Task proposed ({count} workers)',{count:proposal.workers})} · {t('Status not checked in Timeline.')}</p>
    <button type="button" className="btn" onClick={()=>void onReviewHome()}>{t('Review task in Home')}</button>
  </section>
  const status:MessageKey=!state||!readOk?'Task status not verified':state.run.uncertain||state.start==='uncertain'?'Task outcome uncertain — no retry':state.run.state==='cancelled'?'Cancelled':state.run.state==='held'?'Task held':state.start==='running'?'Running':state.start==='finished'?'Task execution finished':key?'Waiting for your approval':'Task cannot start now'
  const canCancel=readOk&&state&&state.start!=='finished'&&state.start!=='uncertain'&&state.run.state!=='cancelled'
  return <section className="task-receipt" aria-label={t('Task proposal')}>
    <header className="flex gap-2 items-center justify-between"><strong className="break-words">{proposal.title}</strong><span role="status" className="muted text-xs">{t(status)}</span></header>
    <p className="muted">{t('Task proposed ({count} workers)',{count:proposal.workers})} · {t('Stored in One DB')}</p>
    {state&&!readOk&&<p className="muted">{t('Last known worker receipts')}</p>}
    {!!state?.run.plan&&<ul className="task-receipt-workers">{state.run.plan.workers.map(worker=>{
      const actual=state.dispatch.workers.find(item=>item.workerId===worker.id)
      return <li key={worker.id}><strong>{worker.role}</strong> <span className="muted">{destination(worker.destination)} · {t(actual?workerLabels[actual.state]:'Not started')}</span>
        {actual?.uncertain&&<p className="muted">{t('Task outcome uncertain — no retry')}</p>}
        {actual?.overBudget&&<p className="muted">{t('Reported usage exceeded the planned budget.')}</p>}
        {actual?.usage&&<p className="muted">{actual.usage.tokens!==undefined&&t('Tokens: {count}',{count:actual.usage.tokens})}{actual.usage.costMicros!==undefined&&' · '+money(actual.usage.costMicros)}</p>}
        {actual?.result&&<pre className="whitespace-pre-wrap break-words max-h-40 overflow-auto">{actual.result}</pre>}
      </li>
    })}</ul>}
    {state?.start==='uncertain'&&<TaskReconciliation runId={proposal.runId} recordId={proposal.recordId} preview={state.reconciliation} readOk={readOk} visible={visible} refresh={refreshReconciliation}/>}
    {review&&review===key&&state?.run.plan&&<div className="task-receipt-approval" role="group" aria-label={t('Review exact task payloads')}>
      <p>{t('The listed worker destinations receive exactly these system and prompt texts after approval. No worker starts from a proposal alone.')}</p>
      <p>{t('Planned total: {tokens} tokens, {cost}',{tokens:state.run.plan.budget.maxTokens,cost:money(state.run.plan.budget.maxCostMicros)})}</p>
      {state.payloads.map(payload=>{const worker=state.run.plan!.workers.find(item=>item.id===payload.workerId)!
        return <div key={payload.digest} className="task-receipt-payload"><strong>{worker.role} · {destination(payload.destination)}</strong>
          <p>{t('Planned total: {tokens} tokens, {cost}',{tokens:worker.budget.maxTokens,cost:money(worker.budget.maxCostMicros)})}</p>
          <p className="muted break-all">SHA-256: {payload.digest}</p><p className="muted">{t('System')}</p><pre className="whitespace-pre-wrap break-words max-h-40 overflow-auto">{payload.system}</pre>
          <p className="muted">{t('Prompt')}</p><pre className="whitespace-pre-wrap break-words max-h-64 overflow-auto">{payload.prompt}</pre>
        </div>})}
      <p className="muted">{t('These are soft token and cost budgets, not hard provider limits. Calls may cost more. The workspace budget is checked before workers start.')}</p>
      <label className="flex gap-2 items-start"><input type="checkbox" checked={accepted} onChange={event=>setAccepted(event.target.checked)}/><span>{t('I reviewed every exact destination and payload and accept the soft budgets.')}</span></label>
      <div className="actions"><button type="button" className="btn" onClick={()=>{setReview(undefined);setAccepted(false)}}>{t('Back')}</button><button type="button" className="btn primary" disabled={!accepted||starting||cancelling||!readOk} onClick={()=>void start()}>{t('Approve and start task')}</button></div>
    </div>}
    <div className="actions">
      {onOpenRecord&&<button type="button" className="btn" onClick={()=>void openRecord()}>{t('Open task in One DB')}</button>}
      {!review&&!starting&&key&&<button type="button" className="btn" onClick={()=>{setFailure('');setReview(key);setAccepted(false)}}>{t('Review exact task payloads')}</button>}
      {!readOk&&!starting&&<button type="button" className="btn" onClick={()=>{setFailure('');void refresh()}}>{t('Check task status')}</button>}
      {canCancel&&<button type="button" className="btn" disabled={cancelling} onClick={()=>void cancel()}>{t('Cancel task')}</button>}
    </div>
    {starting&&<p role="status">{t('Start requested — waiting for confirmed status.')}</p>}
    {cancelling&&<p role="status">{t('Stopping…')}</p>}
    {failure&&<p role="alert">{failure}</p>}
  </section>
}
