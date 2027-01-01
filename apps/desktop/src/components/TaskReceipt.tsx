import {useCallback,useEffect,useRef,useState} from 'react'
import type {Api,ToolStep} from '../api'
import {formatMoment,useI18n,type MessageKey} from '../i18n'
import {useApi} from '../workspace'
import {errorMessage} from './ui'
import {TaskReconciliation} from './TaskReconciliation'
import {TaskThinking,WHY} from './TaskAnswerReceipt'
import {HiddenKinds} from './PrivateModeTry'

type Proposal=NonNullable<ToolStep['taskProposal']>
type Inspection=Awaited<ReturnType<Api['taskRun']>>
type Worker=Inspection['dispatch']['workers'][number]
const workerLabels={queued:'Waiting',claimed:'Task worker claimed',sending:'Running',succeeded:'Done',failed:'Failed',held:'Task held',cancelled:'Cancelled'} as const satisfies Record<string,MessageKey>
const money=(micros:number)=>`USD ${(micros/1_000_000).toFixed(6)}`
const digestValid=(value:string)=>/^[a-f0-9]{64}$/.test(value)
const positive=(value:number)=>Number.isSafeInteger(value)&&value>0
/** Only a model on this computer costs nothing. */
const costs=(value:number,{place}:{place:{at:string}})=>positive(value)||value===0&&place.at==='here'

function hasPreview(state:Inspection) {
  const last=state.answer?.payload,privateMode=state.limits?.privateMode||state.run.privateMode
  return [...state.payloads,...(last?[last]:[])].every(({system,prompt,sent})=>
    typeof system==='string'&&typeof prompt==='string'&&(!privateMode||!!sent)&&
    (!sent||typeof sent.system==='string'&&typeof sent.prompt==='string'&&!!sent.hidden))
}

/** Approval is bound to the precise preview shown, not a mutable live response.
 * Reject malformed/mismatched snapshots instead of offering an execution control. */
function approvalKey(state:Inspection|undefined,proposal:Proposal):string|undefined {
  if(proposal.authorization||!state||state.run.id!==proposal.runId||state.run.recordId!==proposal.recordId||state.run.state!=='admitted'||state.start!=='not_started'||state.run.uncertain||state.startBlocker||!state.run.plan)return
  const plan=state.run.plan,payloads=state.payloads
  if(!payloads.length||!hasPreview(state)||payloads.length!==plan.workers.length||!positive(plan.budget?.maxTokens)||!plan.workers.every(({destination})=>costs(plan.budget.maxCostMicros,destination)))return
  const seenWorkers=new Set<string>(),seenDigests=new Set<string>()
  for(const payload of payloads){
    const worker=plan.workers.find(item=>item.id===payload.workerId)
    if(!worker||payload.runId!==proposal.runId||seenWorkers.has(payload.workerId)||seenDigests.has(payload.digest)||!digestValid(payload.digest)||
      JSON.stringify(worker.destination)!==JSON.stringify(payload.destination)||
      !positive(worker.budget?.maxTokens)||!costs(worker.budget.maxCostMicros,worker.destination))return
    seenWorkers.add(payload.workerId);seenDigests.add(payload.digest)
  }
  // The last step is approved with the workers or the whole plan is not.
  const last=state.answer?.payload
  if(!!plan.answer!==!!last)return
  if(last&&(last.runId!==proposal.runId||seenDigests.has(last.digest)||!digestValid(last.digest)||
    JSON.stringify(plan.main?.destination)!==JSON.stringify(last.destination)||last.deadlineMs!==plan.answer?.deadlineMs||
    last.budget?.maxTokens!==plan.main.budget?.maxTokens||last.budget?.maxCostMicros!==plan.main.budget?.maxCostMicros||!positive(last.budget?.maxTokens)||!positive(last.budget.maxCostMicros)))return
  return JSON.stringify({id:state.run.id,last,record:state.run.recordId,limits:state.limits,plan,payloads})
}

/** Use only the text the worker will receive, including any private-mode substitutions. */
function requestSummary(payload:Inspection['payloads'][number]|undefined) {
  if(!payload)return
  try{
    const {inputs}=JSON.parse(payload.sent?.prompt??payload.prompt)
    if(!Array.isArray(inputs)||inputs.length!==1||inputs[0]?.kind!=='direct_request'||typeof inputs[0].text!=='string')return
    const text=inputs[0].text.trim().replace(/\s+/g,' ')
    return text.length>180?text.slice(0,180).replace(/[\uD800-\uDBFF]$/,'')+'…':text
  }catch{return}
}

const PROGRAMS:Record<string,string>={claude:'Claude',codex:'Codex'}
const TakenOut=({hidden}:{hidden:Parameters<typeof HiddenKinds>[0]['kinds']})=>{
  const {t}=useI18n()
  return <p className="muted">{Object.keys(hidden).length?<>{t('Private mode. Taken out of this text, and put back into the answer here:')} <HiddenKinds kinds={hidden}/></>:t('Private mode. Nothing in this text was recognized, so it goes out as it is.')}</p>
}
/** What the project adds to the settings, before the yes. */
function TaskLimits({limits:{privateMode,programs,projects}}:{limits:NonNullable<Inspection['limits']>}) {
  const {t}=useI18n()
  if(!privateMode&&!programs)return null
  return <p className="muted">{privateMode&&t('This Task runs in private mode.')} {programs&&t('Set in the project {projects}: only {programs} may work on it.',{projects:projects.join(', '),programs:programs.map(id=>PROGRAMS[id]??id).join(', ')||'–'})}</p>
}

export function TaskReceiptList({steps,visible=true,onOpenRecord,onReviewHome,onOpenModelSettings}:{steps?:readonly ToolStep[];visible?:boolean;onOpenRecord?:(id:string)=>Promise<unknown>|void;onReviewHome?:()=>Promise<void>|void;onOpenModelSettings?:()=>void}) {
  const proposals=[...new Map((steps??[]).flatMap(step=>step.taskProposal?[[step.taskProposal.runId,step.taskProposal] as const]:[])).values()]
  return <>{proposals.map(proposal=><TaskReceipt key={proposal.runId} proposal={proposal} visible={visible} onOpenRecord={onOpenRecord} onReviewHome={onReviewHome} onOpenModelSettings={onOpenModelSettings}/>)}</>
}

export function TaskReceipt({proposal,visible=true,onOpenRecord,onReviewHome,detailed=false,reviewing=false,blocked=false,onOpenModelSettings}:{proposal:Proposal;visible?:boolean;onOpenRecord?:(id:string)=>Promise<unknown>|void;onReviewHome?:()=>Promise<void>|void;detailed?:boolean;/** Shows the exact texts at once, because the user has just asked for the plan. */reviewing?:boolean;blocked?:boolean;onOpenModelSettings?:()=>void}) {
  const {t,locale}=useI18n(),api=useApi()
  const destination=(value:{model:string;place:{at:string;name?:string}})=>`${value.place.name??(value.place.at==='here'?t('This computer'):value.place.at)} (${value.model})`
  const [state,setState]=useState<Inspection>(),[failure,setFailure]=useState(''),[readOk,setReadOk]=useState(false)
  const [review,setReview]=useState<string>(),[accepted,setAccepted]=useState(false),[starting,setStarting]=useState(false),[cancelling,setCancelling]=useState(false)
  const alive=useRef(false),readSeq=useRef(0),readLock=useRef<number|undefined>(undefined),startLock=useRef(false),cancelLock=useRef(false),readFailed=useRef(false)
  const translateNow=useRef(t);translateNow.current=t
  const timeline=!!onReviewHome
  const telling=state?.answer?.state==='due'||state?.answer?.state==='sending'
  const approvable=approvalKey(state,proposal),key=readOk&&!blocked&&visible?approvable:undefined
  const refresh=useCallback(async(force=false)=>{
    if(timeline||!visible||(!force&&readLock.current!==undefined))return
    const seq=++readSeq.current;readLock.current=seq
    try{
      const next=await api.taskRun(proposal.runId)
      if(!alive.current||readSeq.current!==seq)return
      if(next.run.id!==proposal.runId||next.run.recordId!==proposal.recordId)throw new Error(translateNow.current('Task receipt no longer matches this proposal.'))
      setState(next);setReadOk(true)
      // One look that did not work is over with the next one that does. What went wrong at a start stays.
      if(readFailed.current){readFailed.current=false;setFailure('')}
    }catch(error){if(alive.current&&readSeq.current===seq){readFailed.current=true;setReadOk(false);setFailure(errorMessage(error))}}
    finally{if(readLock.current===seq)readLock.current=undefined}
  },[api,proposal.runId,proposal.recordId,visible,timeline])
  useEffect(()=>{alive.current=true;setReadOk(false);void refresh();return()=>{alive.current=false;readSeq.current++;readLock.current=undefined}},[refresh])
  useEffect(()=>{
    if(!visible||timeline||(!approvable&&!starting&&state?.start!=='running'&&!telling&&!detailed))return
    // Also while it waits for a yes: a paired phone can give it, and then there is nothing to ask here any more.
    const timer=setInterval(()=>void refresh(),1500)
    return()=>clearInterval(timer)
  },[refresh,!!approvable,starting,state?.start,telling,visible,timeline,detailed])
  useEffect(()=>{if(review&&review!==key){setReview(undefined);setAccepted(false)}},[key,review])
  const reviewPanel=useRef<HTMLDivElement>(null)
  useEffect(()=>{if(review&&!reviewing)reviewPanel.current?.focus()},[review,reviewing])
  const offered=useRef(false)
  useEffect(()=>{if(reviewing&&key&&!offered.current){offered.current=true;setReview(key)}},[reviewing,key])
  const start=async()=>{
    if(startLock.current||cancelLock.current||!state||!accepted||!review||review!==key)return
    const digests=[...state.payloads.map(payload=>payload.digest),...(state.answer?.payload?[state.answer.payload.digest]:[])]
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
  /** Only what is known: when nothing of this computer ran, and what came of the worker's part after that. */
  const asleep=({asleep,askedAgain,reason}:Worker)=>{
    const {from,to}=asleep!,times={from:formatMoment(locale,new Date(from).toISOString()),to:formatMoment(locale,new Date(to).toISOString())}
    if(reason==='uncertain')return t('This computer was asleep from {from} to {to}, and no answer came after that. The worker may have received its part, so Solum does not ask it again by itself.',times)
    if(reason==='unsent')return t(askedAgain?'This computer was asleep from {from} to {to}. After that there was no connection, also not on a second try. The worker has received nothing.':'This computer was asleep from {from} to {to}. The worker has received nothing.',times)
    return t(askedAgain?'This computer was asleep from {from} to {to}. Nothing had been sent by then, so Solum asked a second time. The sleep does not count as working time.':'This computer was asleep from {from} to {to}. That does not count as working time.',times)
  }
  const refreshReconciliation=useCallback(()=>refresh(true),[refresh])
  const openRecord=async()=>{try{await onOpenRecord?.(proposal.recordId)}catch(error){if(alive.current)setFailure(errorMessage(error))}}
  const label=t(proposal.authorization?'Full access · {count} workers':'Task proposed ({count} workers)',{count:proposal.workers})
  if(onReviewHome)return <section className="task-receipt" aria-label={t('Task proposal')}>
    <strong>{proposal.title}</strong><p className="muted">{label} · {t('Status not checked in Timeline.')}</p>
    <button type="button" className="btn" onClick={()=>void onReviewHome()}>{t('Review task in Home')}</button>
  </section>
  const summary=state?.workerSummary,partly=!!summary&&summary.succeeded>0&&summary.succeeded<summary.planned
  const status:MessageKey=!state||!readOk?'Task status not verified':state.run.uncertain||state.start==='uncertain'?'Task outcome uncertain — no retry':state.run.state==='cancelled'?'Cancelled':state.start==='finished'?partly?'Partly done':'Task execution finished':state.run.state==='held'?'Task held':state.start==='running'?'Running':key?'Waiting for your approval':'Task cannot start now'
  const blockers={budget_configuration_invalid:'Task budget settings could not be verified.',monthly_budget_insufficient:'This Task exceeds the remaining monthly budget.',token_budget_insufficient:'This Task exceeds an available model token budget.',same_task_running:'This task is being worked on already.',project_limits:'A project of this Task does not let all of these programs work on it. Ask for the Task again, or change what the project may use. The model that puts the results together counts too.',policy_changed:'Task permissions or model settings changed. Ask again to create a fresh proposal.'} as const satisfies Record<NonNullable<Inspection['startBlocker']>,MessageKey>
  const blocker=readOk&&state?.startBlocker
  const last=state?.answer?.payload,told=state?.answer
  /** The last step, with the exact texts. Only what the workers return is not there yet. */
  const lastStep=last&&<div className="task-receipt-payload"><strong>{t('Last step: put the results together')} · {destination(last.destination)}</strong>
    <p>{t('When the workers are done, their results go to this model once, for one answer in this chat. The places in brackets are filled in then.')}</p>
    <p>{t('Planned total: {tokens} tokens, {cost}',{tokens:last.budget.maxTokens,cost:money(last.budget.maxCostMicros)})}</p>
    <p className="muted break-all">SHA-256: {last.digest}</p><p className="muted">{t('System')}</p><pre className="whitespace-pre-wrap break-words max-h-40 overflow-auto">{last.sent?.system??last.system}</pre>
    <p className="muted">{t('Prompt')}</p><pre className="whitespace-pre-wrap break-words max-h-64 overflow-auto">{last.sent?.prompt??last.prompt}</pre>
    {last.sent&&<TakenOut hidden={last.sent.hidden}/>}
  </div>
  const reviewingNow=!!review&&review===key
  const request=key&&requestSummary(state?.payloads[0])
  const showReview=()=>{setFailure('');setReview(key);setAccepted(false)}
  const canCancel=readOk&&state&&state.start!=='finished'&&state.start!=='uncertain'&&state.run.state!=='cancelled'
  return <section className="task-receipt" aria-label={t('Task proposal')}>
    <header className="flex gap-2 items-center justify-between"><strong className="break-words">{proposal.title}</strong><span role="status" className="muted text-xs">{t(status)}</span></header>
    {proposal.workers>0&&<p className="muted">{label} · {t('Stored in One DB')}</p>}
    {request&&<p className="break-words"><strong>{t('Request')}</strong> {request}</p>}
    {readOk&&state?.limits&&<TaskLimits limits={state.limits}/>}
    {blocker&&<div className="warning rounded-lg p-2"><p>{t(blockers[blocker])}</p>
      {(blocker==='budget_configuration_invalid'||blocker==='monthly_budget_insufficient'||blocker==='token_budget_insufficient')&&<><p>{t('After changing the budget, ask again for a fresh Task proposal. No budget is changed automatically.')}</p>{onOpenModelSettings&&<button className="btn" type="button" onClick={onOpenModelSettings}>{t('Open model routing settings')}</button>}</>}
    </div>}
    {readOk&&state?.run.plan?.budget&&(detailed||state.start==='not_started')&&<p className="muted">{t('Planned total: {tokens} tokens, {cost}',{tokens:state.run.plan.budget.maxTokens,cost:money(state.run.plan.budget.maxCostMicros)})}</p>}
    {state?.workerSummary&&detailed&&state.start!=='not_started'&&<p className="muted">{t('Not started')}: {state.workerSummary.notStarted} · {t('{count} running',{count:state.workerSummary.sending})} · {t('{count} waiting',{count:state.workerSummary.queued+state.workerSummary.claimed})} · {t('Done')}: {state.workerSummary.succeeded} · {t('Failed')}: {state.workerSummary.failed} · {t('Task held')}: {state.workerSummary.held} · {t('Cancelled')}: {state.workerSummary.cancelled} · {t('Outcome uncertain')}: {state.workerSummary.uncertain}</p>}
    {state&&!readOk&&<p className="muted">{t('Last known worker receipts')}</p>}
    {!!state?.run.plan&&<ul className="task-receipt-workers">{state.run.plan.workers.map(worker=>{
      const actual=state.dispatch.workers.find(item=>item.workerId===worker.id)
      return <li key={worker.id}><strong>{worker.role}</strong> <span className="muted">{destination(worker.destination)} · {t(actual?workerLabels[actual.state]:'Not started')}</span> <TaskThinking value={worker.thinking}/>
        {detailed&&state.start!=='not_started'&&<details className="task-worker-detail"><summary>{t('Instructions')}</summary><pre className="whitespace-pre-wrap break-words">{worker.instruction}</pre>
          {actual?.sentAt!==undefined&&<p>{t('Dispatched at')}: {new Date(actual.sentAt).toLocaleString()}</p>}
          {actual?.finishedAt!==undefined&&<p>{t('Finished')}: {new Date(actual.finishedAt).toLocaleString()}</p>}
          {actual?.receiptAt!==undefined&&<p>{t('Receipt received')}: {new Date(actual.receiptAt).toLocaleString()}</p>}
        </details>}
        {actual?.uncertain&&<p className="muted">{t('Task outcome uncertain — no retry')}</p>}
        {actual?.asleep&&<p className="muted">{asleep(actual)}</p>}
        {actual?.overBudget&&<p className="muted">{t('Reported usage exceeded the planned budget.')}</p>}
        {actual?.usage&&<p className="muted">{actual.usage.tokens!==undefined&&t('Tokens: {count}',{count:actual.usage.tokens})}{actual.usage.costMicros!==undefined&&' · '+money(actual.usage.costMicros)}</p>}
        {actual?.result&&<>{detailed&&<h4>{t('Results')}</h4>}<pre className="whitespace-pre-wrap break-words max-h-40 overflow-auto">{actual.result}</pre></>}
      </li>
    })}</ul>}
    {state?.run.plan?.answer&&state.run.plan.main&&<p className="task-receipt-final"><strong>{t('Last step: put the results together')}</strong> <span className="muted">{destination(state.run.plan.main.destination)}</span> <TaskThinking value={state.run.plan.main.thinking}/></p>}
    {state?.start==='uncertain'&&<TaskReconciliation runId={proposal.runId} recordId={proposal.recordId} preview={state.reconciliation} readOk={readOk} visible={visible} refresh={refreshReconciliation}/>}
    {readOk&&!approvable&&(detailed||blocker)&&!!state?.payloads.length&&hasPreview(state)&&<details className="task-worker-detail"><summary>{t('Review exact task payloads')}</summary>{state.payloads.map(payload=><div key={payload.digest}><strong>{destination(payload.destination)}</strong><p className="muted break-all">SHA-256: {payload.digest}</p><p>{t('System')}</p><pre className="whitespace-pre-wrap break-words max-h-40 overflow-auto">{payload.sent?.system??payload.system}</pre><p>{t('Prompt')}</p><pre className="whitespace-pre-wrap break-words max-h-64 overflow-auto">{payload.sent?.prompt??payload.prompt}</pre>{payload.sent&&<TakenOut hidden={payload.sent.hidden}/>}</div>)}{lastStep}</details>}
    {!!told?.state&&state?.start!=='running'&&told.state!=='none'&&(telling||detailed)&&<div className="muted">
      <p role="status">{told.state==='sending'?t('Putting the results together…'):told.state==='model'?t('The results were put together in Home.'):told.state==='plain'?t(told.why?WHY[told.why]:'The results were listed in Home.'):t('The results come to Home next.')}</p>
      {told.tokens!==undefined&&<p>{t('Tokens: {count}',{count:told.tokens})}{told.costMicros!==undefined&&' · '+money(told.costMicros)}</p>}
      {told.overBudget&&<p>{t('Reported usage exceeded the planned budget.')}</p>}
    </div>}
    {reviewingNow&&state?.run.plan&&<div ref={reviewPanel} tabIndex={-1} className="task-receipt-approval" role="group" aria-label={t('Review exact task payloads')}>
      <p>{t('The listed worker destinations receive exactly these system and prompt texts after approval. No worker starts from a proposal alone.')}</p>
      {state.payloads.map(payload=>{const worker=state.run.plan!.workers.find(item=>item.id===payload.workerId)!
        return <div key={payload.digest} className="task-receipt-payload"><strong>{worker.role} · {destination(payload.destination)}</strong>
          <p>{t('Planned total: {tokens} tokens, {cost}',{tokens:worker.budget.maxTokens,cost:money(worker.budget.maxCostMicros)})}</p>
          <p className="muted break-all">SHA-256: {payload.digest}</p><p className="muted">{t('System')}</p><pre className="whitespace-pre-wrap break-words max-h-40 overflow-auto">{payload.sent?.system??payload.system}</pre>
          <p className="muted">{t('Prompt')}</p><pre className="whitespace-pre-wrap break-words max-h-64 overflow-auto">{payload.sent?.prompt??payload.prompt}</pre>{payload.sent&&<TakenOut hidden={payload.sent.hidden}/>}
        </div>})}
      {lastStep}
      <p className="muted">{t('These are soft token and cost budgets, not hard provider limits. Calls may cost more. The workspace budget is checked before workers start.')}</p>
      <label className="flex gap-2 items-start"><input type="checkbox" checked={accepted} onChange={event=>setAccepted(event.target.checked)}/><span>{t('I reviewed every exact destination and payload and accept the soft budgets.')}</span></label>
    </div>}
    <div className="actions">
      {key&&!starting&&<><button type="button" className="btn primary" disabled={cancelling||reviewingNow&&!accepted} onClick={()=>reviewingNow?void start():showReview()}>{t(reviewingNow?'Approve and start task':'Confirm')}</button>
        <button type="button" className="btn" aria-expanded={reviewingNow} onClick={()=>{if(reviewingNow){setReview(undefined);setAccepted(false)}else showReview()}}>{t(reviewingNow?'Back':'Review exact task payloads')}</button></>}
      {onOpenRecord&&readOk&&state&&state.start!=='not_started'&&<button type="button" className="btn" onClick={()=>void openRecord()}>{t('Open task in One DB')}</button>}
      {!readOk&&!starting&&<button type="button" className="btn" onClick={()=>{setFailure('');void refresh()}}>{t('Check task status')}</button>}
      {canCancel&&!(reviewing&&state.start==='not_started')&&<button type="button" className="btn" disabled={cancelling} onClick={()=>void cancel()}>{t('Cancel task')}</button>}
    </div>
    {starting&&<p role="status">{t('Start requested — waiting for confirmed status.')}</p>}
    {cancelling&&<p role="status">{t('Stopping…')}</p>}
    {failure&&<p role="alert">{failure}</p>}
  </section>
}
