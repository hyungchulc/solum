import { endpoint, type Bootstrap } from '../api'
import { usesManagedDaemon } from '../daemonConnection'
import { useI18n, type MessageKey } from '../i18n'
import { Disclosure, Mark, memoryNames, MetricWidget } from './ui'

/** The inspector beside every view but Home. */
export function WorkspaceFacts({data,modelId}:{data:Bootstrap;modelId:string}) {
  const {t} = useI18n()
  return <>
    <Mark width={32}/><h3>{t('Your local workspace')}</h3><p className="muted">{t('Your ideas, knowledge, and routines in one place.')}</p>
    <MetricWidget label={t('Records')} value={data.records.length+data.captures.total-data.captures.listed}/>
    <MetricWidget label={t('Scheduled jobs')} value={data.jobs.filter(job=>job.enabled).length} hint={t('Enabled routines')}/>
    <div className="inspector-property"><span>{t('Memory')}</span><strong>{t(memoryNames[data.activeMemorySystem] as MessageKey)}</strong></div>
    <div className="inspector-property"><span>{t('Model')}</span><strong>{(data.homeModels??data.models).find(model=>model.id===modelId)?.name??modelId}</strong></div>
    <Disclosure title={t('Workspace details')}><p className="break-all font-mono">{data.workspaceDir}</p><p className="mt-2 break-all">{usesManagedDaemon()?t('Authenticated native connection'):endpoint}</p></Disclosure>
  </>
}
