import { Activity } from 'lucide-react'
import {useCallback,useEffect,useRef,useState} from 'react'
import {useApi} from '../workspace'
import {TaskReconciliationBlockerList,TaskReconciliationDetail,type TaskDetailChoice} from './TaskReconciliation'
import { emptyLiveActivity, type LiveActivity as LiveActivityData, type LiveStatus, type LiveWork } from '../../../../packages/core/src/activity/liveActivity'
import { useI18n, type MessageKey } from '../i18n'
import { EmptyState, StatusDot, type StatusTone } from './ui'

export { emptyLiveActivity }
export type { LiveActivityData }

const tones = { running: 'info', waiting: 'warning', done: 'success', failed: 'destructive', held:'warning',cancelled:'neutral',uncertain:'warning' } as const satisfies Record<LiveStatus, StatusTone>
const labels = { running: 'Running', waiting: 'Waiting', done: 'Done', failed: 'Failed',held:'Task held',cancelled:'Cancelled',uncertain:'Outcome uncertain' } as const satisfies Record<LiveStatus, MessageKey>

function Row({ item, modelName, onReview }: { item: LiveWork; modelName: (id: string) => string;onReview?:()=>void }) {
  const { t } = useI18n()
  const who = item.model ? modelName(item.model) : item.agent
  const state:MessageKey=item.taskPhase==="awaiting_approval"?'Waiting for your approval':item.taskPhase==="reserved"?'Reserved (not sent)':item.taskPhase==="queued"?'Queued':labels[item.status]
  return <li className="live-row">
    <StatusDot tone={tones[item.status]} label={t(state)}/>
    <div className="min-w-0">
      <div className="live-row-title">{item.task}</div>
      <div className="muted">{who} · {t(state)}{item.overBudget&&<> · {t("Exceeded task budget")}</>}</div>
      {onReview&&<button type="button" className="btn live-task-review" aria-label={t('Review uncertain task: {task}',{task:item.task})} onClick={onReview}>{t('Review uncertain task')}</button>}
    </div>
  </li>
}

export function LiveActivity({ activity, models }: { activity: LiveActivityData; models: { id: string; name: string }[] }) {
  const { t } = useI18n(),api=useApi()
  const [choice,setChoice]=useState<TaskDetailChoice>(),[refreshToken,setRefreshToken]=useState(0)
  const returnFocus=useRef<HTMLElement|null>(null),activitySection=useRef<HTMLElement>(null),activityHeading=useRef<HTMLHeadingElement>(null)
  const choose=useCallback((next:TaskDetailChoice)=>{returnFocus.current=document.activeElement instanceof HTMLElement?document.activeElement:null;setChoice(next)},[])
  const close=useCallback(()=>{setChoice(undefined);if(returnFocus.current?.isConnected)returnFocus.current.focus();else{const fallback=activitySection.current?.querySelector<HTMLButtonElement>('[data-task-blockers-review]');if(fallback&&!fallback.disabled)fallback.focus();else activityHeading.current?.focus()}},[])
  const changed=useCallback(()=>setRefreshToken(n=>n+1),[])
  useEffect(()=>{setChoice(undefined);setRefreshToken(0);returnFocus.current=null},[api])
  const seen=new Set<string>();const reviewFor=(item:LiveWork)=>{
    if(item.status!=='uncertain'||!item.taskRunId||seen.has(item.taskRunId))return
    const runId=item.taskRunId;seen.add(runId);return ()=>choose({runId,title:item.task})
  }
  const modelName = (id: string) => id === 'auto' ? t('Auto') : models.find(model => model.id === id)?.name ?? id
  const idle = !activity.items.length
  return <section ref={activitySection} className="live-activity" aria-label={t('Live activity')}>
    <h3 ref={activityHeading} tabIndex={-1}>{t('Live activity')}</h3>
    {idle ? <EmptyState icon={<Activity/>} title={t('No agents are currently running.')} description={t('Start a chat, a job or a task for an agent, and it shows up here with the model, the task and the status.')}/>
      : <>
        {activity.groups.map(group => <div key={group.projectId ?? 'workspace'} className="live-group">
          <h4>{group.title || t('Not in a project')}{group.projectId && group.items.every(item=>item.projectMatch!=="link") && <span className="muted"> · {t('Matched by name in the task')}</span>}</h4>
          <ul>{group.items.map(item => <Row key={item.id} item={item} modelName={modelName} onReview={reviewFor(item)}/>)}</ul>
        </div>)}
      </>}
    <TaskReconciliationBlockerList choose={choose} refreshToken={refreshToken}/>
    {choice&&<TaskReconciliationDetail key={choice.runId+':'+(choice.recordId??'')} choice={choice} close={close} onChanged={changed}/>}
    {!!activity.projects.length && <div className="live-projects">
      <h4>{t(activity.projects.length > 1 ? 'Projects in progress' : 'Project in progress')}</h4>
      <ul>{activity.projects.map(project => <li key={project.id}>{project.title}</li>)}</ul>
    </div>}
    {!!activity.recent.length && <div className="live-group">
      <h4>{t('Just finished')}</h4>
      <ul>{activity.recent.map(item => <Row key={item.id} item={item} modelName={modelName} onReview={reviewFor(item)}/>)}</ul>
    </div>}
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
