import { endpoint, type Bootstrap } from '../api'
import { usesManagedDaemon } from '../daemonConnection'
import { useI18n, type MessageKey } from '../i18n'
import { everyModel, hasModelSelection } from '../modelChoice'
import { modelLabel } from './ModelPicker'
import { Disclosure, Mark, memoryNames, MetricWidget } from './ui'

/** What can happen to a workspace on this disk, and what to do. solumd says it in English for its log. */
export function diskText({kind,reason,warning}:NonNullable<Bootstrap['workspaceFilesystem']>,t:ReturnType<typeof useI18n>['t']):string {
  const risks:Partial<Record<typeof kind,string>> = {
    synced:t('This workspace is in a folder that a sync service keeps in sync ({place}). It can copy the files of the database at different moments, and that can damage the database.',{place:reason}),
    network:t('This workspace is on a network disk ({place}). The database can be damaged there.',{place:reason}),
    unknown:t('Solum cannot tell what kind of disk this workspace is on. On a network or synced disk, the database can be damaged.'),
  }
  const risk = risks[kind]
  return risk?risk+' '+t(usesManagedDaemon()?'The app always keeps it in your home folder, so keep backups on another disk.':'Move it to a folder of this computer that is not synced. Backups may go anywhere.'):warning??''
}

/** The inspector beside every view but Home. */
export function WorkspaceFacts({data,modelId}:{data:Bootstrap;modelId:string}) {
  const {t} = useI18n()
  return <>
    <Mark width={32}/><h3>{t('Your local workspace')}</h3><p className="muted">{t('Your ideas, knowledge, and routines in one place.')}</p>
    {/* One DB has no capture of the screen (issue 957): the number counts notes, tasks and what goes with them. */}
    <MetricWidget label={t('Records')} value={data.records.filter(({type})=>type!=='capture').length}/>
    <MetricWidget label={t('Scheduled jobs')} value={data.jobs.filter(job=>job.enabled).length} hint={t('Enabled routines')}/>
    <div className="inspector-property"><span>{t('Memory')}</span><strong>{t(memoryNames[data.activeMemorySystem] as MessageKey)}</strong></div>
    <div className="inspector-property"><span>{t('Model')}</span><strong>{hasModelSelection(modelId)?modelLabel(modelId,everyModel(data),t):t('No model')}</strong></div>
    <Disclosure title={t('Workspace details')}><p className="break-all font-mono">{data.workspaceDir}</p><p className="mt-2 break-all">{usesManagedDaemon()?t('Authenticated native connection'):endpoint}</p></Disclosure>
  </>
}
