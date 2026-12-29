import { Activity } from 'lucide-react'
import { emptyLiveActivity, type LiveActivity as LiveActivityData, type LiveStatus, type LiveWork } from '../../../../packages/core/src/activity/liveActivity'
import { useI18n, type MessageKey } from '../i18n'
import { EmptyState, StatusDot, type StatusTone } from './ui'

export { emptyLiveActivity }
export type { LiveActivityData }

const tones = { running: 'info', waiting: 'warning', done: 'success', failed: 'destructive' } as const satisfies Record<LiveStatus, StatusTone>
const labels = { running: 'Running', waiting: 'Waiting', done: 'Done', failed: 'Failed' } as const satisfies Record<LiveStatus, MessageKey>

function Row({ item, modelName }: { item: LiveWork; modelName: (id: string) => string }) {
  const { t } = useI18n()
  const who = item.model ? modelName(item.model) : item.agent
  return <li className="live-row">
    <StatusDot tone={tones[item.status]} label={t(labels[item.status])}/>
    <div className="min-w-0">
      <div className="live-row-title">{item.incognito ? t('Incognito') : item.task}</div>
      <div className="muted">{who} · {t(labels[item.status])}</div>
    </div>
  </li>
}

export function LiveActivity({ activity, models }: { activity: LiveActivityData; models: { id: string; name: string }[] }) {
  const { t } = useI18n()
  const modelName = (id: string) => id === 'auto' ? t('Auto') : models.find(model => model.id === id)?.name ?? id
  const idle = !activity.items.length
  return <section className="live-activity" aria-label={t('Live activity')}>
    <h3>{t('Live activity')}</h3>
    {idle ? <EmptyState icon={<Activity/>} title={t('No agents are currently running.')} description={t('Start a chat, a job or a task for an agent, and it shows up here with the model, the task and the status.')}/>
      : <>
        {activity.groups.map(group => <div key={group.projectId ?? 'workspace'} className="live-group">
          <h4>{group.title || t('Not in a project')}{group.projectId && <span className="muted"> · {t('Matched by name in the task')}</span>}</h4>
          <ul>{group.items.map(item => <Row key={item.id} item={item} modelName={modelName}/>)}</ul>
        </div>)}
      </>}
    {!!activity.projects.length && <div className="live-projects">
      <h4>{t(activity.projects.length > 1 ? 'Projects in progress' : 'Project in progress')}</h4>
      <ul>{activity.projects.map(project => <li key={project.id}>{project.title}</li>)}</ul>
    </div>}
    {!!activity.recent.length && <div className="live-group">
      <h4>{t('Just finished')}</h4>
      <ul>{activity.recent.map(item => <Row key={item.id} item={item} modelName={modelName}/>)}</ul>
    </div>}
  </section>
}

export function RunningIndicator({ activity, open }: { activity: LiveActivityData; open: () => void }) {
  const { t } = useI18n()
  const count = activity.running + activity.waiting
  if (!count) return null
  const label = activity.running && activity.waiting
    ? t('{running} running, {waiting} waiting', { running: activity.running, waiting: activity.waiting })
    : activity.waiting ? t('{count} waiting', { count: activity.waiting }) : t('{count} running', { count: activity.running })
  return <button type="button" className="running-indicator" onClick={open} aria-label={t('Open live activity')}>
    <StatusDot tone={activity.running ? 'info' : 'warning'}/>
    <span>{label}</span>
  </button>
}
