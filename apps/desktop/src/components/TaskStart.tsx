import {useEffect,useRef,useState} from 'react'
import {type OneDbRecord,type RecordWork,type StartPlan} from '../api'
import {useI18n} from '../i18n'
import {inLocale} from '../i18n/said'
import {useApi} from '../workspace'
import {LiveActivityDetail} from './LiveActivityDetail'
import {TaskReceipt} from './TaskReceipt'
import {reasons} from './TaskRoutingControl'
import {Disclosure,errorMessage} from './ui'

const open=['waiting','claimed','silent']
interface Props {record:OneDbRecord; /** The choice as it is stored. Another one makes a plan worth nothing. */ target:unknown; /** The form has changes that are not saved. */ blocked:boolean; busy:boolean; done:()=>void}
/**
 * Preparing the task shows who would do the task, what goes there and what it may do and cost. Only the yes to that starts it. What comes of it is
 * shown here, and whether the task is done stays for the user to say.
 */
export function TaskStart({record,target,blocked,busy,done}:Props) {
  const api=useApi(),{t,locale}=useI18n()
  const [work,setWork]=useState<RecordWork>(),[plan,setPlan]=useState<StartPlan>(),[agent,setAgent]=useState(''),[going,setGoing]=useState(false),[problem,setProblem]=useState('')
  const [history,setHistory]=useState(false),[readError,setReadError]=useState('')
  // Only the newest answer counts, and none that was asked for before the plan of now.
  const asked=useRef(0),alive=useRef(false),lock=useRef(false)
  const say=useRef(t);say.current=t
  const look=async()=>{
    const mine=++asked.current
    try{const next=await api.recordWork(record.id);if(alive.current&&mine===asked.current){setWork(next);setReadError('')}}
    catch(error){if(alive.current&&mine===asked.current)setReadError(errorMessage(error))}
  }
  const latest=useRef(look);latest.current=look
  useEffect(()=>{alive.current=true;void latest.current();return()=>{alive.current=false}},[api,record.id])
  const chat=work?.chat,running=chat?.pending||work?.run?.state==='running'||!!work?.agent&&open.includes(work.agent.task.state), waits=!!plan?.proposal
  useEffect(()=>{
    if(!running&&!waits)return
    const timer=setInterval(()=>void latest.current(),2000)
    return()=>clearInterval(timer)
  },[running,waits])
  const chosen=JSON.stringify(target),before=useRef(chosen)
  useEffect(()=>{if(before.current!==chosen){before.current=chosen;setPlan(undefined)}},[chosen])
  const runId=plan?.proposal?.runId
  useEffect(()=>{
    if(!runId||!work||work.proposal?.runId===runId)return
    setPlan(undefined)
    if(work.run?.runId!==runId)setProblem(say.current('The task or your settings have changed since the plan was made, so it is no longer good. Nothing has started.'))
  },[work,runId])
  const act=async(what:()=>Promise<void>)=>{
    if(lock.current)return
    lock.current=true;setGoing(true);setProblem('')
    try{await what()}catch(error){if(alive.current)setProblem(errorMessage(error))}
    finally{lock.current=false;if(alive.current)setGoing(false)}
  }
  const prepare=(model?:string)=>act(async()=>{
    if(!work||chat?.pending||readError||blocked||busy||running)return
    const next=await api.planRecordStart(record.id,model)
    if(!alive.current)return
    asked.current++
    setPlan(next);setAgent(next.agents?.[0]?.id??'')
    setWork(work=>({...work,proposal:next.proposal}))
  })
  const leave=()=>act(async()=>{setPlan(undefined);if(runId){const next=await api.dropRecordPlan(record.id);asked.current++;if(alive.current)setWork(next)}})
  const give=()=>act(async()=>{
    const one=plan?.agents?.find(({id})=>id===agent)
    if(!one)return
    // Whatever comes back, this plan has had its press.
    setPlan(undefined)
    try{const next=await api.giveRecordToAgent(record.id,one.id,one.digest);asked.current++;if(alive.current)setWork(next)}
    catch(error){await look();throw error}
  })
  const shown=runId??(work?.last==='run'?work.run?.runId:undefined), given=!runId&&work?.last==='agent'?work.agent:undefined
  const result=!plan&&(work?.last==='run'?work.run?.state==='done':given?.task.state==='done')&&record.status!=='done'&&record.status!=='archived'
  const model=plan?.models?.find(({id})=>id===plan.proposal?.model), to=plan?.agents?.find(({id})=>id===agent)
  const fromChat=chat&&<TaskReceipt key={chat.runId} proposal={{runId:chat.runId,recordId:record.id,title:record.title,workers:0,state:'admitted',start:'not_started'}} detailed blocked={!chat.pending||blocked||busy||!!readError}/>
  return <section className="card !p-3 space-y-3" aria-label={t('Start this task')}>
    {chat&&(chat.pending?fromChat:<Disclosure title={t('Workers, results and review')} onOpen={setHistory}>{history&&fromChat}</Disclosure>)}
    {plan&&!chat?.pending&&<div className="space-y-2">
      <p className="muted">{t(reasons[plan.reason])}</p>
      {plan.target==='delegate'&&<p>{t('{name} does this. That is a note for you: Solum sends nobody a message and starts nothing.',{name:plan.assignee??''})}</p>}
      {plan.target==='manual_required'&&<p>{t('So nothing can start now. Choose somebody else for it, or change what is missing.')}</p>}
      {plan.target==='local'&&(plan.proposal?<>
        <label>{t('Who does it')}<select className="field" value={plan.proposal.model} disabled={going} onChange={event=>void prepare(event.target.value)}>
          {plan.models?.map(({id,name,place})=><option key={id} value={id}>{name} · {place.at==='here'?t('This computer'):'name' in place?place.name:place.at}</option>)}</select></label>
        {model?.why&&<p className="muted">{inLocale(model.why,locale)}</p>}
        <p>{t(model?.place.at==='here'?'It gets the title and the text of this task, and they stay on this computer.':'It gets the title and the text of this task, and they leave this computer. Files, links and other notes do not go along.')} {t('It writes an answer. It has no tools, opens nothing and changes nothing.')}</p>
      </>:<p>{t(plan.onlyHere?'No model on this computer can take it, and it may not leave this computer. Set up one under Models in the settings, or choose somebody else.':'No model can take it now. Set up one under Models in the settings.')}</p>)}
      {plan.target==='cloud'&&<>
        <label>{t('Who does it')}<select className="field" value={agent} disabled={going} onChange={event=>setAgent(event.target.value)}>{plan.agents?.map(({id,name})=><option key={id} value={id}>{name}</option>)}</select></label>
        <p>{t('It gets exactly this text when it comes for its next task:')}</p>
        <pre className="whitespace-pre-wrap break-words max-h-64 overflow-auto">{plan.text}</pre>
        {to&&<p>{t('{name} works in its own app. Solum neither sees nor limits what it does there, or what that costs. From Solum it can read and change only what you have allowed it.',{name:to.name})}</p>}
      </>}
    </div>}
    {given&&<><LiveActivityDetail key={given.task.id} item={{id:'inbox-'+given.task.id,kind:'inbox',agent:given.name,task:record.title,inboxTaskId:given.task.id,status:'running',startedAt:given.task.createdAt,...(given.task.finishedAt&&{finishedAt:given.task.finishedAt})}} modelName={id=>id}/>
      {given.changed&&<p className="muted">{t('You have changed this task since then. The agent has the text from before.')}</p>}</>}
    {/* One and the same from the plan to the result, so that it goes on while it starts. */}
    {shown&&!chat?.pending&&<TaskReceipt key={shown} proposal={{runId:shown,recordId:record.id,title:record.title,workers:0,state:'admitted',start:'not_started'}} detailed reviewing={!!runId} blocked={blocked||busy||going||!!readError}/>}
    {result&&<div className="space-y-2"><p>{t('The result is here. The task stays open until you say that it is done.')}</p><button type="button" className="btn" disabled={blocked||busy} onClick={done}>{t('Mark as done')}</button></div>}
    {blocked&&<p className="muted">{t('Save the other changes before you start it.')}</p>}
    {readError&&<div role="alert">{readError} <button type="button" className="btn" onClick={()=>void look()}>{t('Retry')}</button></div>}
    {work&&!readError&&!chat?.pending&&<div className="actions">
      {plan?<><button type="button" className="btn" disabled={going} onClick={()=>void leave()}>{t('Not now')}</button>
        {to&&<button type="button" className="btn primary" disabled={going||blocked||busy} onClick={()=>void give()}>{t('Give it to {name}',{name:to.name})}</button>}</>
        :<button type="button" className="btn" disabled={going||blocked||busy||running} onClick={()=>void prepare()}>{t(work.last||chat?'Prepare another run':'Prepare task')}</button>}
    </div>}
    {going&&<p role="status">{t('Loading…')}</p>}
    {problem&&<p role="alert">{problem}</p>}
  </section>
}
