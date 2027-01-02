import {useEffect,useLayoutEffect,useRef,useState} from 'react'
import {type OneDbRecord,type RecordWork,type StartModel,type StartPlan} from '../api'
import {useI18n} from '../i18n'
import {useApi} from '../workspace'
import {LiveActivityDetail} from './LiveActivityDetail'
import {TaskReceipt} from './TaskReceipt'
import {reasons} from './TaskRoutingControl'
import {errorMessage} from './ui'

const open=['waiting','claimed','silent']
interface Props {record:OneDbRecord; /** The choice as it is stored. Another one can mean somebody else. */ target:unknown; /** The form has changes that are not saved. */ blocked:boolean; busy:boolean; done:()=>void; /** What worked on it here has ended, so the record can have what came of it. */ ended:()=>Promise<unknown>}
/** "Do this" is the order: the task starts at once, with whoever suits it best or whom the user has picked. What comes of it is shown here. */
export function TaskStart({record,target,blocked,busy,done,ended}:Props) {
  const api=useApi(),{t}=useI18n(),chosen=JSON.stringify(target)
  const [work,setWork]=useState<RecordWork>(),[plan,setPlan]=useState<StartPlan>(),[picked,setPicked]=useState(''),[going,setGoing]=useState(false),[problem,setProblem]=useState(''),[readError,setReadError]=useState(''),[round,setRound]=useState(0)
  // Only the newest answer counts.
  const asked=useRef(0),alive=useRef(false),lock=useRef(false)
  const look=async()=>{
    const mine=++asked.current
    try{const next=await api.recordWork(record.id);if(alive.current&&mine===asked.current){setWork(next);setReadError('')}}
    catch(error){if(alive.current&&mine===asked.current)setReadError(errorMessage(error))}
  }
  const latest=useRef(look);latest.current=look
  useEffect(()=>{alive.current=true;void latest.current();return()=>{alive.current=false}},[api,record.id])
  useEffect(()=>{
    const controller=new AbortController()
    setPlan(undefined);setPicked('');setProblem('')
    void api.recordPlan(record.id,controller.signal).then(setPlan,error=>{if(!controller.signal.aborted)setProblem(errorMessage(error))})
    return()=>controller.abort()
  },[api,record.id,chosen,round])
  const chat=work?.chat,running=chat?.pending||work?.run?.state==='running'||!!work?.agent&&open.includes(work.agent.task.state)
  useEffect(()=>{
    if(!running)return
    const timer=setInterval(()=>void latest.current(),2000)
    return()=>clearInterval(timer)
  },[running])
  // The result is in the notes, so they are read anew before anything is said about it here.
  const ran=useRef(false),over=useRef(ended),[reading,setReading]=useState(false);over.current=ended
  useLayoutEffect(()=>{
    if(ran.current&&!running){setReading(true);void over.current().finally(()=>{if(alive.current)setReading(false)})}
    ran.current=!!running
  },[running])
  const people:readonly {id:string;name:string;place?:StartModel['place']}[]|undefined=plan?.target==='cloud'?plan.agents:plan?.models,one=people?.find(({id})=>id===picked)??people?.[0]
  const start=async()=>{
    if(!one||lock.current)return
    lock.current=true;setGoing(true);setProblem('')
    try{const next=await api.startRecord(record.id,plan!.target==='cloud'?{agent:one.id}:{model:one.id});asked.current++;if(alive.current)setWork(next)}
    catch(error){if(alive.current)setProblem(errorMessage(error));await look()}
    finally{lock.current=false;if(alive.current)setGoing(false)}
  }
  const where=({name,place}:{name:string;place?:StartModel['place']})=>!place?name:place.at==='here'?`${name} · ${t('This computer')}`:'name' in place&&place.name!==name?`${name} · ${place.name}`:name
  const shown=chat?.pending?chat.runId:work?.last==='run'?work.run?.runId:work?.last?undefined:chat?.runId, given=!chat?.pending&&work?.last==='agent'?work.agent:undefined
  const result=!running&&!reading&&(work?.last==='run'?work.run?.state==='done':given?.task.state==='done')&&record.status!=='done'&&record.status!=='archived'
  return <section className="card !p-3 space-y-3" aria-label={t('Do this')}>
    {given&&<><LiveActivityDetail key={given.task.id} item={{id:'inbox-'+given.task.id,kind:'inbox',agent:given.name,task:record.title,inboxTaskId:given.task.id,status:'running',startedAt:given.task.createdAt,...(given.task.finishedAt&&{finishedAt:given.task.finishedAt})}} modelName={id=>id}/>
      {given.changed&&<p className="muted">{t('You have changed this task since then. The agent has the text from before.')}</p>}</>}
    {shown&&<TaskReceipt key={shown} proposal={{runId:shown,recordId:record.id,title:record.title}} notes={running||reading?null:record.body} modelName={id=>plan?.models?.find(model=>model.id===id)?.name??id} blocked={blocked||busy||going}/>}
    {result&&<div className="space-y-2"><p>{t('The result is here. The task stays open until you say that it is done.')}</p><button type="button" className="btn" disabled={blocked||busy} onClick={done}>{t('Mark as done')}</button></div>}
    {plan&&!running&&<>
      {plan.target==='delegate'&&<p>{t('{name} does this. That is a note for you: Solum sends nobody a message and starts nothing.',{name:plan.assignee??''})}</p>}
      {plan.target==='manual_required'&&<p>{t(reasons[plan.reason])} {t('So nothing can start now. Choose somebody else for it, or change what is missing.')}</p>}
      {plan.target==='local'&&!one&&<p>{t(plan.onlyHere?'No model on this computer can take it, and it may not leave this computer. Set up one under Models in the settings, or choose somebody else.':'No model can take it now. Set up one under Models in the settings.')}</p>}
      {one&&<>
        <div className="flex flex-wrap items-end gap-2">
          <button type="button" className="btn primary" disabled={going||blocked||busy} onClick={()=>void start()}>{t(work?.last||chat?'Do this again':'Do this')}</button>
          {people!.length>1&&<label className="flex-1 min-w-0">{t('Who does it')}<select className="field" value={one.id} disabled={going} onChange={event=>setPicked(event.target.value)}>{people!.map(who=><option key={who.id} value={who.id}>{where(who)}</option>)}</select></label>}
        </div>
        <p className="muted">{t(one.place?.at==='here'?'It gets the title and the text of this task, and they stay on this computer.':'It gets the title and the text of this task. Files, links and other notes do not go along.')}
          {plan.target==='cloud'&&<> {t('{name} works in its own app. Solum neither sees nor limits what it does there, or what that costs. From Solum it can read and change only what you have allowed it.',{name:one.name})}</>}</p>
        {blocked&&<p className="muted">{t('Save the other changes before you start it.')}</p>}
      </>}
    </>}
    {(problem||readError)&&<p role="alert">{problem||readError} {(readError||!plan)&&<button type="button" className="btn" onClick={()=>{void look();setRound(value=>value+1)}}>{t('Retry')}</button>}</p>}
  </section>
}
