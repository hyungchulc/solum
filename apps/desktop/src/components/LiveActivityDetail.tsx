import {useEffect,useState,useRef,useCallback} from 'react'
import type {LiveWork} from '../../../../packages/core/src/activity/liveActivity'
import type {Api} from '../api'
import {useApi} from '../workspace'
import {useI18n} from '../i18n'
import {waitText} from '../runText'
import {TaskReceipt} from './TaskReceipt'
import {errorMessage} from './ui'

type Receipt=Awaited<ReturnType<Api['taskRun']>>
type Inbox=Awaited<ReturnType<Api['inboxTask']>>['task']
type Job=Awaited<ReturnType<Api['jobRun']>>['detail']
type Detail={kind:'task';receipt:Receipt}|{kind:'inbox';task:Inbox}|{kind:'job';job:Job}

/** The live row is only a pointer. Read exact local records on user click,
 * never automatically send work, and never retry uncertain execution. */
export function LiveActivityDetail({item,modelName,onOpenModelSettings,onOpenRecord}:{item:LiveWork;modelName:(id:string)=>string;onOpenModelSettings?:()=>void;onOpenRecord?:(id:string)=>Promise<unknown>|void}){
  const api=useApi(),{t,locale}=useI18n(),[detail,setDetail]=useState<Detail>(),[problem,setProblem]=useState(''),[valid,setValid]=useState(false),[busy,setBusy]=useState(false),[actionError,setActionError]=useState('')
  const translate=useRef(t);translate.current=t
  const alive=useRef(false),request=useRef<AbortController|undefined>(undefined),actionLock=useRef(false),latest=useRef(item);latest.current=item
  const read=useCallback(async()=>{
    request.current?.abort();const signal=new AbortController();request.current=signal
    try{
      let next:Detail|undefined
      if(item.taskRunId){
        const receipt=await api.taskRun(item.taskRunId,signal.signal)
        if(receipt.run.id!==item.taskRunId||item.taskRecordId&&receipt.run.recordId!==item.taskRecordId)throw Error(translate.current('Task receipt no longer matches this proposal.'))
        next={kind:'task',receipt}
      }else if(item.kind==='inbox'&&item.inboxTaskId){
        const {task}=await api.inboxTask(item.inboxTaskId,signal.signal)
        if(task.id!==item.inboxTaskId)throw Error(translate.current('Activity details no longer match.'))
        next={kind:'inbox',task}
      }else if(item.kind==='job'&&item.jobId&&item.jobRunId){
        const {detail:job}=await api.jobRun(item.jobId,item.jobRunId,signal.signal)
        if(job.id!==item.jobRunId||job.run&&job.run.jobId!==item.jobId)throw Error(translate.current('Activity details no longer match.'))
        next={kind:'job',job}
      }
      if(!alive.current||signal.signal.aborted)return
      setDetail(next);setProblem('');setValid(!!next)
    }catch(error){if(alive.current&&!signal.signal.aborted){setValid(false);setProblem(errorMessage(error))}}
  },[api,item.taskRunId,item.taskRecordId,item.kind,item.inboxTaskId,item.jobId,item.jobRunId])
  useEffect(()=>{alive.current=true;setDetail(undefined);setProblem('');setValid(false);void read();const timer=setInterval(()=>void read(),2000);return()=>{alive.current=false;clearInterval(timer);request.current?.abort()}},[read])
  const stop=async()=>{
    if(actionLock.current||!valid||!detail)return
    const now=latest.current
    actionLock.current=true;setBusy(true);setValid(false);setActionError('')
    try{
      if(detail.kind==='inbox'&&now.inboxTaskId===detail.task.id&&['waiting','claimed','silent'].includes(detail.task.state))await api.cancelInboxTask(detail.task.id)
      else if(detail.kind==='job'&&now.jobId&&now.jobRunId===detail.job.id&&!detail.job.run&&now.status==='running'&&now.stoppable===true)await api.stopExactRun(now.jobId,detail.job.id)
    }catch(error){if(alive.current)setActionError(errorMessage(error))}
    finally{actionLock.current=false;if(alive.current){setBusy(false);await read()}}
  }
  const canStop=valid&&(detail?.kind==='inbox'&&['waiting','claimed','silent'].includes(detail.task.state)||detail?.kind==='job'&&!detail.job.run&&item.status==='running'&&item.stoppable===true)
  const date=(at:string|undefined)=>at&&new Date(at).toLocaleString()
  if(detail?.kind==='task'&&valid){
    const {run}=detail.receipt
    return <TaskReceipt proposal={{runId:run.id,recordId:run.recordId,title:item.task,workers:run.plan?.workers.length??detail.receipt.dispatch.workers.length,state:'admitted',start:'not_started'}} detailed onOpenModelSettings={onOpenModelSettings} onOpenRecord={onOpenRecord}/>
  }
  return <div className="activity-detail-body">
    <p><strong>{t('Model')}:</strong> {item.model?modelName(item.model):item.agent}</p>
    <p className="muted">{t('Began')}: <time dateTime={item.startedAt}>{date(item.startedAt)}</time>{item.finishedAt&&<> · {t('Finished')}: <time dateTime={item.finishedAt}>{date(item.finishedAt)}</time></>}</p>
    {item.waits&&<p>{waitText(item.waits,t,locale)}</p>}
    {!valid&&<p role="status">{t(detail?'Activity status not verified.':'No detailed receipt available yet.')}</p>}
    {(problem||actionError)&&<p role="alert">{problem||actionError}</p>}
    {detail?.kind==='inbox'&&<><h3>{t('Instructions')}</h3><pre>{detail.task.text}</pre><p>{t('Status')}: {t(detail.task.state==='claimed'?'Running':detail.task.state==='waiting'?'Waiting':detail.task.state==='silent'?'No word from the agent':detail.task.state==='done'?'Done':detail.task.state==='cancelled'?'Cancelled':'Failed')}</p>
      {!!detail.task.notes.length&&<><h3>{t('Log')}</h3>{detail.task.notes.map((note,index)=><div key={index}><time>{date(note.at)}</time><pre>{note.text}</pre></div>)}</>}
      {detail.task.answer&&<><h3>{t('Results')}</h3><pre>{detail.task.answer.text}</pre></>}
      {!!detail.task.late.length&&<><h3>{t('Late answers')}</h3>{detail.task.late.map((answer,index)=><div key={index}><time>{date(answer.at)}</time><pre>{answer.text}</pre></div>)}</>}
    </>}
    {detail?.kind==='job'&&<>{detail.job.run&&<><h3>{t('Results')}</h3><p>{detail.job.run.summary}</p></>}{detail.job.steps.map(step=><section key={step.stepId} className="activity-step"><h3>{step.name??step.kind}</h3><p>{step.modelId?modelName(step.modelId):'Solum'} · {t(({waiting:'Waiting',running:'Running',ok:'Done',error:'Failed',skipped:'Skipped',stopped:'Stopped',interrupted:'Interrupted',not_run:'Not started',off:'Off'} as const)[step.state])}</p>
      {step.waits&&<p>{waitText(step.waits,t,locale)}</p>}
      {step.prompt&&<><h4>{t('Instructions')}</h4><pre>{step.prompt.prompt}</pre></>}
      {step.summary&&<p>{step.summary}</p>}{step.log&&<><h4>{t('Log')}</h4><pre>{step.log}</pre></>}
    </section>)}</>}
    {detail?.kind==='inbox'&&detail.task.recordId&&onOpenRecord&&<button type="button" className="btn" onClick={()=>void onOpenRecord(detail.task.recordId!)}>{t('Open task in One DB')}</button>}
    {canStop&&<button type="button" className="btn" disabled={busy} onClick={()=>void stop()}>{t('Stop')}</button>}
    {busy&&<p role="status">{t('Stopping…')}</p>}
    {problem&&<button className="btn" type="button" onClick={()=>void read()}>{t('Check task status')}</button>}
  </div>
}
