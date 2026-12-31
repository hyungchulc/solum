import { Activity,ChevronRight,X } from 'lucide-react'
import {useCallback,useEffect,useLayoutEffect,useRef,useState} from 'react'
import {useApi} from '../workspace'
import type {Api} from '../api'
import {TaskReconciliationBlockerList,TaskReconciliationDetail,type TaskDetailChoice} from './TaskReconciliation'
import { emptyLiveActivity, type LiveActivity as LiveActivityData, type LiveStatus, type LiveWork } from '../../../../packages/core/src/activity/liveActivity'
import { waitText } from '../runText'
import { formatMoment, useI18n, type MessageKey } from '../i18n'
import {LiveActivityDetail} from './LiveActivityDetail'
import {modelName as nameOfModel} from '../modelChoice'
import {EarlierActivity} from './EarlierActivity'
import { Part } from './Part'
import { EmptyState, StatusDot, type StatusTone } from './ui'

export { emptyLiveActivity }
export type { LiveActivityData }

const tones = { running: 'info', waiting: 'warning', done: 'success', failed: 'destructive', held:'warning',cancelled:'neutral',uncertain:'warning' } as const satisfies Record<LiveStatus, StatusTone>
const labels = { running: 'Running', waiting: 'Waiting', done: 'Done', failed: 'Failed',held:'Task held',cancelled:'Cancelled',uncertain:'Outcome uncertain' } as const satisfies Record<LiveStatus, MessageKey>

export function ActivityRow({ item, modelName, open, when }: {item:LiveWork;modelName:(id:string)=>string;open:()=>void;/** Shown in a list that goes back for days. */when?:string}) {
  const {t,locale}=useI18n()
  const who=item.model?modelName(item.model):item.agent
  const state:MessageKey=item.taskPhase==="awaiting_approval"?'Waiting for your approval':item.taskPhase==="reserved"?'Reserved (not sent)':item.taskPhase==="queued"?'Queued':item.partial?'Partly done':labels[item.status]
  const uncertain=item.status==='uncertain'&&!!item.taskRunId
  return <li><button type="button" className="live-row live-row-button" aria-label={t(uncertain?'Review uncertain task: {task}':'Open activity: {task}',{task:item.task})} onClick={open}>
    <StatusDot tone={item.partial?'warning':tones[item.status]} label={t(state)}/>
    <span className="min-w-0 live-row-copy"><span className="live-row-title">{item.incognito ? t('Incognito') : item.task}</span>
      <span className="muted">{who} · {t(state)}{item.overBudget&&<> · {t("Exceeded task budget")}</>}{when&&<> · <time dateTime={when}>{formatMoment(locale,when)}</time></>}</span>
      {item.waits&&<span className="muted">{waitText(item.waits,t,locale)}</span>}
    </span><ChevronRight aria-hidden="true"/>
  </button></li>
}

type Selection=({kind:'work';item:LiveWork}|{kind:'uncertain';choice:TaskDetailChoice})&{api:Api}
export function LiveActivity({activity,models,onOpenModelSettings,onOpenRecord}:{activity:LiveActivityData;models:{id:string;name:string}[];onOpenModelSettings?:()=>void;onOpenRecord?:(id:string)=>Promise<unknown>|void}) {
  const {t}=useI18n(),api=useApi()
  const [storedSelection,setSelection]=useState<Selection>(),[refreshToken,setRefreshToken]=useState(0)
  const selection=storedSelection?.api===api?storedSelection:undefined
  const returnFocus=useRef<HTMLElement|null>(null),activitySection=useRef<HTMLElement>(null),activityHeading=useRef<HTMLHeadingElement>(null),dialog=useRef<HTMLDialogElement>(null),dialogHeading=useRef<HTMLHeadingElement>(null)
  const remember=()=>{returnFocus.current=document.activeElement instanceof HTMLElement?document.activeElement:null}
  const choose=useCallback((choice:TaskDetailChoice)=>{remember();setSelection({kind:'uncertain',choice,api})},[api])
  const pick=(item:LiveWork)=>{remember();if(item.status==='uncertain'&&item.taskRunId){setSelection({kind:'uncertain',choice:{runId:item.taskRunId,recordId:item.taskRecordId,title:item.task},api});return}setSelection({kind:'work',item,api})}
  const close=useCallback(()=>{if(dialog.current?.open)dialog.current.close();setSelection(undefined);if(returnFocus.current?.isConnected)returnFocus.current.focus();else{const fallback=activitySection.current?.querySelector<HTMLButtonElement>('[data-task-blockers-review]');if(fallback&&!fallback.disabled)fallback.focus();else activityHeading.current?.focus()}},[])
  const changed=useCallback(()=>setRefreshToken(n=>n+1),[])
  useEffect(()=>{setSelection(undefined);setRefreshToken(0);returnFocus.current=null},[api])
  useLayoutEffect(()=>{if(!selection)return;const element=dialog.current;if(!element)return;element.showModal();dialogHeading.current?.focus();return()=>{if(element.open)element.close()}},[selection])
  const modelName=(id:string)=>id==='auto'?t('Auto'):nameOfModel(models,id,t)
  // Also guard against foreground entries from an older daemon during an upgrade.
  // An incognito chat is shown only as "Incognito" with its model; other foreground chats belong to Home.
  const background=(item:LiveWork)=>item.incognito===true||!['chat','tool','queue'].includes(item.kind)
  const groups=activity.groups.map(group=>({...group,items:group.items.filter(background)})).filter(group=>group.items.length)
  const recent=activity.recent.filter(item=>item.kind==='inbox'||item.kind==='job'||item.kind==='task_worker'&&item.actuallyStarted===true)
  const projects=activity.projects.filter(project=>activity.items.some(item=>item.projectId===project.id&&item.projectMatch==='link'&&item.status==='running'&&['task_worker','job','inbox'].includes(item.kind)))
  const work=selection?.kind==='work'?(activity.items.find(item=>item.id===selection.item.id)??activity.recent.find(item=>item.id===selection.item.id)??selection.item):undefined
  return <section ref={activitySection} className="live-activity" aria-label={t('Live activity')}>
    <h3 ref={activityHeading} tabIndex={-1}>{t('Live activity')}</h3>
    {activity.awake&&<p className="muted" role="status">{t('Solum keeps this Mac awake while a Task works. With the lid closed, it sleeps as always.')}</p>}
    {!groups.length?<EmptyState icon={<Activity/>} title={t('No agents are currently running.')} description={t('Background Tasks and jobs appear here when they actually start.')}/>:groups.map(group=><div key={group.projectId??'workspace'} className="live-group">
      <h4>{group.title||t('Not in a project')}{group.projectId&&group.items.every(item=>item.projectMatch!=="link")&&<span className="muted"> · {t('Matched by name in the task')}</span>}</h4>
      <ul>{group.items.map(item=><ActivityRow key={item.id} item={item} modelName={modelName} open={()=>pick(item)}/>)}</ul>
    </div>)}
    <TaskReconciliationBlockerList choose={choose} refreshToken={refreshToken}/>
    {!!projects.length&&<div className="live-projects"><h4>{t(projects.length>1?'Projects in progress':'Project in progress')}</h4><ul>{projects.map(project=><li key={project.id}>{project.title}</li>)}</ul></div>}
    {!!recent.length&&<div className="live-group"><h4>{t('Just finished')}</h4><ul>{recent.map(item=><ActivityRow key={item.id} item={item} modelName={modelName} open={()=>pick(item)}/>)}</ul></div>}
    <EarlierActivity modelName={modelName} pick={pick}/>
    {selection&&<dialog ref={dialog} className="activity-detail-dialog" aria-label={t('Activity details')} onCancel={event=>{event.preventDefault();close()}}>
      <header className="activity-detail-header"><h2 ref={dialogHeading} tabIndex={-1}>{selection.kind==='work'?selection.item.task:selection.choice.title}</h2><button type="button" className="icon" aria-label={t('Close')} onClick={close}><X/></button></header>
      <Part key={selection.kind} kind="inspector">{selection.kind==='uncertain'?<TaskReconciliationDetail key={selection.choice.runId+':'+(selection.choice.recordId??'')} choice={selection.choice} close={close} onChanged={changed}/>:work&&<LiveActivityDetail key={work.id} item={work} modelName={modelName} onOpenModelSettings={onOpenModelSettings&&(()=>{close();onOpenModelSettings()})} onOpenRecord={onOpenRecord&&(id=>{close();return onOpenRecord(id)})}/>}</Part>
    </dialog>}
  </section>
}

export function RunningIndicator({ activity, open }: { activity: LiveActivityData; open: () => void }) {
  const { t } = useI18n()
  const count = activity.running + activity.waiting,attention=activity.attention??0
  if (!count&&!attention) return null
  const label = !count?"":activity.running && activity.waiting
    ? t('{running} running, {waiting} waiting', { running: activity.running, waiting: activity.waiting })
    : activity.waiting ? t('{count} waiting', { count: activity.waiting }) : t('{count} running', { count: activity.running })
  return <button type="button" className="running-indicator" onClick={open} aria-label={t('Open live activity')}>
    <StatusDot tone={activity.running ? 'info' : 'warning'}/>
    <span>{[label,attention?t("{count} need review",{count:attention}):""].filter(Boolean).join(" · ")}</span>
  </button>
}
