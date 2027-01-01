import { useEffect, useState } from 'react'
import type { OneDbRecord, ProjectDetail } from '../api'
import { useI18n, type MessageKey } from '../i18n'
import { useApi } from '../workspace'
import { TaskReceipt } from './TaskReceipt'
import { ProjectRulesForm } from './ProjectRulesForm'
import { Disclosure, errorMessage, longDate, recordTypes } from './ui'
import { ExampleBadge, isExample } from './Examples'

const states = {
  waiting: 'Waiting for your approval', held: 'Task held', running: 'Running', finished: 'Task execution finished',
  uncertain: 'Task outcome uncertain — no retry', cancelled: 'Cancelled',
} as const satisfies Record<ProjectDetail['runs'][number]['state'], MessageKey>

/** What has happened in a project: its Tasks with their results, the messages that belong to it, and what their answers were given. */
export function ProjectOverview({ record, records, open, goOn }: {
  record: OneDbRecord; records: OneDbRecord[]
  /** Left out while the form has changes that opening another record would lose. */
  open?: (record: OneDbRecord) => void
  /** Shows Home. Left out where nothing may be written there. */
  goOn?: () => void
}) {
  const { t, locale } = useI18n(), api = useApi()
  const [detail, setDetail] = useState<ProjectDetail>(), [failure, setFailure] = useState(''), [busy, setBusy] = useState(false), [shown, setShown] = useState<readonly string[]>([])
  const running = !!detail?.runs.some(({ state }) => state === 'running')
  useEffect(() => {
    let here = true
    const look = () => void api.project(record.id).then(next => { if (here) { setDetail(next); setFailure('') } }, error => { if (here) setFailure(errorMessage(error)) })
    look()
    const timer = running ? setInterval(look, 3000) : undefined
    return () => { here = false; clearInterval(timer) }
  }, [api, record.id, records, running])
  /** Only words in the shared draft, behind what is there already. Sending them is up to the user. */
  const start = async () => {
    setBusy(true); setFailure('')
    try {
      const { draft } = await api.homeConversation({ last: 0 }), text = t('Let us go on with the project “{title}”: ', { title: record.title })
      await api.saveHomeDraft(draft.value.trim() ? draft.value.trimEnd() + '\n' + text : text, draft.onDevice, draft.attachmentIds, draft.revision)
      goOn?.()
    } catch (error) { setFailure(errorMessage(error)) } finally { setBusy(false) }
  }
  const find = (id: string) => records.find(item => item.id === id)
  const { records: given, memory, web } = detail?.sources ?? { records: [], memory: [], web: [] }, sources = given.length + memory.length + web.length
  return <section className="space-y-2" aria-label={t('What happened in this project')}>
    <div className="flex flex-wrap items-center gap-2">
      <span className="muted mr-auto">{detail && t('Last activity: {date}', { date: longDate(detail.lastActivityAt, locale) })}</span>
      {goOn && <button type="button" className="btn" disabled={busy || !open} title={open ? undefined : t('Save your changes first.')} onClick={() => void start()}>{t('Go on with this in Home')}</button>}
    </div>
    {detail && <ProjectRulesForm id={record.id} rules={detail.rules} others={records.filter(({ id, type }) => type === 'project' && id !== record.id)} changed={rules => setDetail(now => now && { ...now, rules })}/>}
    {detail?.runs.map(run => {
      const title = detail.parts.find(({ id }) => id === run.recordId)?.title ?? '', task = find(run.recordId)
      return <Disclosure key={run.runId} title={title + ' · ' + t(states[run.state])} onOpen={now => setShown(list => now ? [...list, run.runId] : list.filter(id => id !== run.runId))}>
        {shown.includes(run.runId) && <TaskReceipt proposal={{ runId: run.runId, recordId: run.recordId, title, workers: run.workers, state: 'admitted', start: 'not_started' }} detailed onOpenRecord={open && task ? () => open(task) : undefined}/>}
      </Disclosure>
    })}
    {!!detail?.messages.length && <Disclosure title={t('Messages ({count})', { count: detail.messages.length })}><ul className="space-y-1">{detail.messages.map(({ receiptId, message, at }) =>
      <li key={receiptId} className="break-words">{message} <span className="muted">{longDate(at, locale)}</span></li>)}</ul></Disclosure>}
    {sources > 0 && <Disclosure title={t('Sources ({count})', { count: sources })}>
      <p className="muted">{t('What the answers to these messages were given. It does not say what they relied on.')}</p>
      <ul className="space-y-1">
        {given.map(({ id, title, type }) => { const there = find(id); return <li key={id} className="break-words">
          {there && open ? <button type="button" className="text-left break-words min-w-0 hover:text-accent" onClick={() => open(there)}>{there.title}</button> : title}{there && isExample(there) && <ExampleBadge/>} <span className="muted">{t(recordTypes[type])}</span></li> })}
        {memory.map(({ system, path, title }) => <li key={system + path} className="break-words">{title} <span className="muted">{t('Memory')} · {path}</span></li>)}
        {web.map(({ url, title }) => <li key={url} className="break-words">{title} <span className="muted break-all">{url}</span></li>)}
      </ul></Disclosure>}
    {failure && <p role="alert">{failure}</p>}
  </section>
}
