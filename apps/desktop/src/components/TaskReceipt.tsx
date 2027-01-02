import {useCallback,useEffect,useLayoutEffect,useRef,useState} from 'react'
import {ChevronRight} from 'lucide-react'
import {languageOfMessage} from '../../../../packages/core/src/languages'
import {taskOutcome,type TaskOutcome} from '../../../../packages/core/src/scheduler/taskResults'
import type {Api,ToolStep} from '../api'
import {formatMoment,translate,useI18n,type MessageKey} from '../i18n'
import {inLocale} from '../i18n/said'
import {clockText} from '../runText'
import {taskProgramName} from '../taskPrograms'
import {keepChatEnd} from '../useChatScroll'
import {useApi} from '../workspace'
import {Markdown} from './Markdown'
import {errorMessage,StatusDot,type StatusTone} from './ui'

type Proposal=Pick<NonNullable<ToolStep['taskProposal']>,'runId'|'recordId'|'title'>
type Run=Awaited<ReturnType<Api['taskRun']>>
type Worker=Run['dispatch']['workers'][number]
type To=Worker['destination']&{}
type T=(key:MessageKey,params?:Record<string,string|number>)=>string

const OUTCOMES={done:['Done','success'],failed:['Failed','destructive'],interrupted:['Interrupted','warning'],not_run:['Did not run','warning'],cancelled:['Cancelled','neutral']} as const satisfies Record<TaskOutcome,readonly [MessageKey,StatusTone]>
/** Only what the word for the state does not say. */
const WHY:Readonly<Record<string,MessageKey>>={
  lease_expired:'It took too long.',unsent:'It could not be reached, so it got nothing.',
  dependency_failed:'It needs another part that did not come.',policy_changed:'Your settings changed meanwhile, so it got nothing.',
}
/** Until it has begun, a part waits: for a free place, or for what it builds on. */
const stateOf=(worker:Worker|undefined,running:boolean):readonly [MessageKey,StatusTone]=>
  running&&(!worker||worker.state==='queued'||worker.state==='claimed')?['Waiting','neutral']:running&&worker?.state==='sending'?['Working','info']:OUTCOMES[worker?taskOutcome(worker):'not_run']
const programOf=({model,place}:To,t:T)=>'name' in place?place.name:`${model.replace(/^ollama\//,'')} · ${t('This computer')}`

/** Moves only while something works. */
function useNow(running:boolean):number {
  const [now,setNow]=useState(Date.now)
  useEffect(()=>{
    if(!running)return
    const tick=()=>setNow(Date.now()),timer=setInterval(tick,1000)
    tick()
    return()=>clearInterval(timer)
  },[running])
  return now
}

const LONG=900,MANY_LINES=16
function Result({text,t}:{text:string;t:T}) {
  const [all,setAll]=useState(false),long=text.length>LONG||text.split('\n').length>MANY_LINES
  return <div className="task-result"><div className={long&&!all?'task-result-short':undefined}><Markdown text={text}/></div>
    {long&&<button type="button" className="underline" aria-expanded={all} onClick={()=>setAll(!all)}>{t(all?'Show less':'Show all of it')}</button>}</div>
}

/** What went to whom, in words. */
function Details({run:{run,limits:{privateMode,programs,projects}},modelName,t}:{run:Run;modelName:(id:string)=>string;t:T}) {
  const {plan,conversationId}=run
  return <details className="task-details"><summary><ChevronRight/>{t('Details')}</summary>
    <p>{t(conversationId?'Each one got your message and its own part of the work. Files, notes and your memory did not go along.':'It got what this task says. Files, other notes and your memory did not go along.')}</p>
    <ul>{plan?.workers.map(({id,role,instruction,destination,tried})=><li key={id}>{conversationId?<><strong>{role}</strong> <span className="muted">{modelName(destination.model)}</span><p className="whitespace-pre-wrap">{instruction}</p></>:modelName(destination.model)}
      {tried&&<p>{t('{names} had it first and returned nothing.',{names:tried.map(({model})=>modelName(model)).join(', ')})}</p>}</li>)}
      {plan?.answer&&<li>{t('{name} puts the results together into one answer.',{name:modelName(plan.main.destination.model)})}</li>}</ul>
    {privateMode&&<p>{t('This Task runs in private mode.')}</p>}
    {programs&&<p>{t('Set in the project {projects}: only {programs} may work on it.',{projects:projects.join(', '),programs:programs.map(taskProgramName).join(', ')||'–'})}</p>}
  </details>
}

interface Around {/** Solum writes in the language of the message that ordered it. */message?:string;visible?:boolean;modelName?:(id:string)=>string;onOpenRecord?:(id:string)=>Promise<unknown>|void;onOpenModelSettings?:()=>void}
export function TaskReceiptList({steps,onReviewHome,...around}:Around&{steps?:readonly ToolStep[];onReviewHome?:()=>Promise<void>|void}) {
  const {t}=useI18n(),tasks=[...new Map((steps??[]).flatMap(({taskProposal:task})=>task?[[task.runId,task] as const]:[])).values()]
  return <>{tasks.map(task=>onReviewHome
    ?<section key={task.runId} className="task-receipt" aria-label={t('Task')}><strong className="break-words">{task.title}</strong><div className="actions"><button type="button" className="btn" onClick={()=>void onReviewHome()}>{t('Look at it in Home')}</button></div></section>
    :<TaskReceipt key={task.runId} proposal={task} {...around}/>)}</>
}

/** A Task as it stands now: who does which part, how far they are, and what came of it. */
export function TaskReceipt({proposal:{runId,recordId,title},message,visible=true,modelName=id=>id,onOpenRecord,blocked=false,notes,onOpenModelSettings}:Around&{proposal:Proposal;/** The record has changes that are not saved, so it cannot start now. */blocked?:boolean;/** What the record around it shows, or null until that has been read after the end. It also has the title, and what starts it again. */notes?:string|null}) {
  const app=useI18n(),api=useApi(),locale=message?languageOfMessage(message,app.locale):app.locale
  const t:T=(key,params)=>translate(locale,key,params)
  const [run,setRun]=useState<Run>(),[busy,setBusy]=useState<'start'|'cancel'>(),[failure,setFailure]=useState(''),[lost,setLost]=useState('')
  const alive=useRef(false),asked=useRef(0),lock=useRef(false)
  const look=useCallback(async()=>{
    const mine=++asked.current
    try{const next=await api.taskRun(runId);if(alive.current&&asked.current===mine){setRun(next);setLost('')}}
    catch(error){if(alive.current&&asked.current===mine)setLost(errorMessage(error))}
  },[api,runId])
  useEffect(()=>{alive.current=true;if(visible)void look();return()=>{alive.current=false;asked.current++}},[look,visible])
  const working=run?.start==='running',telling=!working&&(run?.answer?.state==='due'||run?.answer?.state==='sending')
  const cancelled=run?.run.state==='cancelled',waits=run?.start==='not_started'&&!cancelled
  // One that waits can be started on a paired phone, and what stands in its way can be over.
  const every=!visible?0:working||telling?1500:waits?5000:0
  useEffect(()=>{if(!every)return;const timer=setInterval(()=>void look(),every);return()=>clearInterval(timer)},[every,look])
  const now=useNow(visible&&working)
  const card=useRef<HTMLElement>(null),tall=useRef(0),read=!!run
  // Its parts come after its title.
  useLayoutEffect(()=>{const height=card.current?.offsetHeight??0;keepChatEnd(card.current,height-tall.current);tall.current=height},[read,waits])
  const act=async(what:'start'|'cancel',send:()=>Promise<unknown>)=>{
    if(lock.current)return
    lock.current=true;setBusy(what);setFailure('')
    try{await send()}catch(error){if(alive.current)setFailure(errorMessage(error))}
    finally{lock.current=false;if(alive.current){setBusy(undefined);await look()}}
  }
  const openRecord=async()=>{try{await onOpenRecord?.(recordId)}catch(error){if(alive.current)setFailure(errorMessage(error))}}
  const workers=run?.run.plan?.workers??[],found=new Map(run?.dispatch.workers.map(worker=>[worker.workerId,worker])),done=run?.workerSummary.succeeded??0,joining=telling&&workers.length>1,inRecord=notes!==undefined
  /** A task of One DB has one who does it, so the line below the title says it all. */
  const own=run?.run.ownTask?workers[0]:undefined
  const status=():string|undefined=>{
    if(!run)return
    if(cancelled)return t('Cancelled')
    if(waits)return t('Not started')
    if(own)return t(stateOf(found.get(own.id),working)[0])
    if(working)return [t('Working'),...(workers.length>1?[t('{done} of {total} done',{done,total:workers.length})]:[])].join(' · ')
    if(joining)return t('Putting the results together…')
    return t(run.interrupted?'Interrupted':done&&done===run.workerSummary.planned?'Done':done?'Partly done':run.workerSummary.failed?'Failed':'Did not run')
  }
  /** Only what is known: when nothing of this computer ran, and what came of this part after that. */
  const asleepText=({asleep,askedAgain,reason}:Worker)=>{
    if(!asleep)return
    const times={from:formatMoment(locale,new Date(asleep.from).toISOString()),to:formatMoment(locale,new Date(asleep.to).toISOString())}
    if(reason==='no_answer')return t('This computer was asleep from {from} to {to}, and no answer came after that.',times)
    if(reason==='unsent')return t(askedAgain?'This computer was asleep from {from} to {to}. After that there was no connection, also not on a second try. The worker has received nothing.':'This computer was asleep from {from} to {to}. The worker has received nothing.',times)
    return t(askedAgain?'This computer was asleep from {from} to {to}. Nothing had been sent by then, so Solum asked a second time. The sleep does not count as working time.':'This computer was asleep from {from} to {to}. That does not count as working time.',times)
  }
  const whyOf=(worker?:Worker)=>worker&&(asleepText(worker)??(worker.state!=='succeeded'&&!cancelled&&worker.reason&&WHY[worker.reason]?t(WHY[worker.reason]!):undefined))
  const row=({id,role,destination}:typeof workers[number])=>{
    const worker=found.get(id),[label,tone]=cancelled&&worker?.state!=='succeeded'?OUTCOMES.cancelled:stateOf(worker,working),why=whyOf(worker)
    // When Solum found it cut off says nothing about how long it worked.
    const took=worker?.sentAt!==undefined&&label!=='Interrupted'&&(working&&worker.state==='sending'||worker.finishedAt!==undefined)?clockText((worker.finishedAt??now)-worker.sentAt):undefined
    const line=<><StatusDot tone={tone}/><span className="task-part"><strong>{role}</strong> <span className="muted">{programOf(destination,t)}</span></span><span className="muted">{t(label)}{took&&<> · <span className="tabular-nums">{took}</span></>}</span></>
    return <li key={id}>{worker?.result?<details><summary>{line}</summary><Result text={worker.result} t={t}/></details>:<div className="task-line">{line}</div>}{why&&<p className="muted">{why}</p>}</li>
  }
  // The chat and the notes of a task say themselves what came of it, except notes that somebody is writing in at the moment.
  const mine=own&&found.get(own.id),why=whyOf(mine),came=mine?.result,result=came&&notes!==null&&!notes?.includes(came.trim())?came:undefined,blocker=waits?run.startBlocker:undefined
  return <section ref={card} className="task-receipt" data-in-record={inRecord||undefined} aria-label={t('Task')}>
    <header>{!inRecord&&<strong>{title}</strong>}{run&&<span className="muted">{own&&!waits&&`${programOf(own.destination,t)} · `}<span role="status">{status()}</span>{working&&run.startedAt&&<> · <span className="tabular-nums">{clockText(now-Date.parse(run.startedAt))}</span></>}</span>}</header>
    {why&&<p className="muted">{why}</p>}
    {!waits&&!own&&!!workers.length&&<ul className="task-parts">{workers.map(row)}</ul>}
    {result&&(inRecord?<Markdown text={result}/>:<Result text={result} t={t}/>)}
    {blocker&&<p className="my-2">{inLocale(blocker,locale)} {blocker.key==='{name}: {reason}'&&onOpenModelSettings&&<button className="underline" type="button" onClick={onOpenModelSettings}>{t('Open model routing settings')}</button>}</p>}
    <div className="actions">
      {waits&&!blocker&&<button type="button" className="btn primary" disabled={!!busy||blocked} onClick={()=>void act('start',()=>api.startTaskRun(runId))}>{t('Start')}</button>}
      {run?.again&&!inRecord&&<button type="button" className="btn" disabled={!!busy} onClick={()=>void act('start',()=>api.runTaskAgain(runId))}>{t('Run again')}</button>}
      {(working||joining||waits)&&<button type="button" className="btn" disabled={!!busy} onClick={()=>void act('cancel',()=>api.cancelTaskRun(runId))}>{t(busy==='cancel'?'Stopping…':'Cancel')}</button>}
      {onOpenRecord&&run&&!working&&!joining&&!cancelled&&<button type="button" className="btn" onClick={()=>void openRecord()}>{t('Open the task')}</button>}
      {lost&&<button type="button" className="btn" onClick={()=>void look()}>{t('Try again')}</button>}
    </div>
    {!waits&&run?.run.plan&&<Details run={run} modelName={modelName} t={t}/>}
    {(failure||lost)&&<p role="alert" className="mt-2">{failure||lost}</p>}
  </section>
}
