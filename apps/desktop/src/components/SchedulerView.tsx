import { Fragment, useEffect, useId, useState } from 'react'
import { ChevronDown, Moon, Pause, Play, Pencil, SearchCheck, MessageSquareText, TriangleAlert } from 'lucide-react'
import { defaultModelOf } from '../../../../packages/core/src/settings/settings'
import { type Bootstrap, type SchedulerJob, type SchedulerRunRecord } from '../api'
import { useApi } from '../workspace'
import { useI18n, type MessageKey } from '../i18n'
import { lastFailure, lateText, summaryText } from '../runText'
import { jobName, jobDescription } from '../i18n/jobLabels'
import { describeSchedule, readSchedule, scheduleTime, timeLeft } from '../schedule'
import { useClock } from '../dueRuns'
import { EvalHistory } from './EvalHistory'
import { BenchmarkHistory } from './BenchmarkHistory'
import { PipelineEditor, RunDetails, RunView } from './PipelineEditor'
import { ReadChatWindow } from './OlderChats'
import { OwnJobs } from './OwnJobs'
import { ScheduleForm } from './ScheduleForm'
import { Disclosure, EmptyState, MetricWidget, StatusDot, StatusPill, stamp, Toggle, useAction, type ViewProps } from './ui'

const highlights = [
  {type:'nightly_maintenance', title:'Nightly Maintenance', Icon:Moon, metrics:[
    ['notesRead','Daily notes'], ['facts','Highlights'], ['duplicatesRemoved','Duplicates removed'], ['proposalsCreated','New proposals'],
  ]},
  {type:'retrieval_eval', title:'Retrieval Eval', Icon:SearchCheck, metrics:[
    ['top1Pct','Top 1'], ['top3Pct','Top 3'], ['hit5Pct','Hit at 5'], ['cases','Queries'],
  ]},
  {type:'answer_eval', title:'Answer Eval', Icon:MessageSquareText, metrics:[
    ['groundedPct','Grounded answers'], ['cases','Answers'], ['untrustedRejected','Untrusted rejected'], ['provenanceChecks','Provenance checks'],
  ]},
] as const satisfies readonly {type:string;title:MessageKey;Icon:unknown;metrics:readonly (readonly [string,MessageKey])[]}[]
const owners = {solum_daemon:'Solum daemon', external_mcp:'External MCP', disabled:'Unassigned'} satisfies Record<SchedulerJob['owner'],MessageKey>

function ScheduleLabel({ schedule }: { schedule: string }) {
  const { t, locale } = useI18n()
  const { every, time } = readSchedule(schedule)
  if (every !== 'day' && every !== 'workdays') return <span title={schedule}>{describeSchedule(schedule, locale, t)}</span>
  return <span title={schedule}>
    <span>{t(every === 'day' ? 'Every day' : 'Monday to Friday')}</span>{' '}
    <time className="block whitespace-nowrap tabular-nums font-medium" dateTime={time}>{scheduleTime(time, locale)}</time>
  </span>
}

/** A job of the user has one step, which says all of itself. */
const catalogOf = (type?:SchedulerJob['type']) => type==='own'?[]:undefined

function metric(run:SchedulerRunRecord|undefined,key:string) {
  const value = run?.metrics[key]
  return value===undefined ? '—' : value+(key.endsWith('Pct')?'%':'')
}

/** What a job has done last. */
function LastRun({job,models}:{job:SchedulerJob;models:Bootstrap['models']}) {
  const api = useApi(), {t} = useI18n()
  const [runId,setRunId] = useState<string>()
  useEffect(()=>{
    let here = true
    // The job itself says already that its last run failed, and when it was.
    api.jobRuns(job.id,1).then(({runs})=>{ if (here) setRunId(runs[0]?.id) },()=>{})
    return ()=>{ here = false }
  },[api,job.id,job.lastRunAt])
  return runId ? <section className="window-part space-y-3" aria-label={t('Last run')}><h3>{t('Last run')}</h3><RunDetails key={runId} jobId={job.id} runId={runId} catalog={catalogOf(job.type)} models={models}/></section> : null
}

/** `only` is the one job that is shown, with what it did last. */
export function SchedulerView({data,refresh,only}:ViewProps & {only?:string}) {
  const api = useApi()
  const {runs,nextRuns,overlaps} = data, jobs = only ? data.jobs.filter(({id})=>id===only) : data.jobs
  const {t,locale} = useI18n()
  const {busy,error,run,clear} = useAction(refresh)
  const editorId = useId()
  const [showReports, setShowReports] = useState(false)
  const [expandedJob, setExpandedJob] = useState<string>()
  const [editing,setEditing] = useState<SchedulerJob>()
  const [shownRun,setShownRun] = useState<SchedulerRunRecord>()
  const [chat,setChat] = useState<{id:string;turn:number}>()
  const own = jobs.filter(job=>job.type==='own'), builtIn = jobs.filter(job=>job.type!=='own')
  const paused = !data.settings.scheduler.enabled
  const now = useClock(nextRuns,jobs,runs,refresh)
  const switchAll = (enabled:boolean) => run('scheduler',()=>api.updateSettings({scheduler:{enabled}}))
  const latestEval = runs.find(item=>jobs.some(job=>job.id===item.jobId&&(job.type==='retrieval_eval'||job.type==='answer_eval')))
  const evalKey = latestEval?.metrics.groundedPct!==undefined?'groundedPct':'top1Pct'

  const nameOf = (job: SchedulerJob) => jobName(job.id,job.type,job.name,t)
  const runName = (run: SchedulerRunRecord) => jobName(run.jobId,run.jobType,run.jobName,t)
  const runButton = (job:SchedulerJob)=>{
    const reason = !job.enabled ? t('Enable this job to run it') : job.owner!=='solum_daemon' ? t('Only the assigned owner can run this job') : ''
    return <button className="btn scheduler-run-button" title={reason||nameOf(job)} disabled={!!busy||!!reason}
      onClick={()=>run('run/'+job.id,()=>api.run(job.id))}>
      <Play/>{t(busy==='run/'+job.id?'Running…':'Run Now')}
    </button>
  }

  return <>
    <div className="page">
      {paused && <div className="warning rounded-lg p-3 flex flex-wrap items-center gap-3"><p className="me-auto">{t('The schedule of Solum is paused. Its jobs run only when you start them. A job that was already running goes on, except one of an app plugin, and other programs keep their own schedule.')}</p>
        <button className="btn" disabled={!!busy} onClick={()=>void switchAll(true)}><Play/>{t('Go on with the schedule')}</button></div>}
      {error && !editing && <p role="alert">{error}</p>}
      {!only && <div className="metric-grid">
        <MetricWidget label={t('Active jobs')} value={jobs.filter(job=>job.enabled).length} tone="success" hint={t('Enabled routines')}/>
        <MetricWidget label={t('Last eval score')} value={metric(latestEval,evalKey)} hint={latestEval ? runName(latestEval) : t('No evaluations yet')}/>
        <MetricWidget label={t('Recent runs')} value={runs.length} hint={t('The latest runs, up to 50')}/>
      </div>}
      {(!only||!!own.length) && <OwnJobs alone={!!only} jobs={own} models={data.models} timeZone={data.schedulerTimeZone} nextRuns={nextRuns} defaultModel={defaultModelOf(data.settings.models)} refresh={refresh}/>}
      {(!only||!!builtIn.length) && <section className="space-y-3">
        {!only && <><div className="flex flex-wrap items-center gap-3"><h2 className="me-auto">{t('All jobs')} <span className="chip">{builtIn.length}</span></h2>
          {!paused && !!jobs.length && <button className="btn" disabled={!!busy} onClick={()=>void switchAll(false)}><Pause/>{t('Pause the schedule')}</button>}</div>
        {overlaps.map(o=><p key={o.schedule} className="warning flex gap-2 items-center rounded-lg p-3">
          <TriangleAlert/>{t('Schedule overlap: {when}',{when:describeSchedule(o.schedule,locale,t)})} · {o.jobIds.map(id=>{const job=jobs.find(j=>j.id===id);return job?nameOf(job):id}).join(', ')}
        </p>)}</>}
        <div className="table-wrap scheduler-jobs-table" role="region" aria-label={t('All jobs')} tabIndex={0}><table>
          <thead><tr><th>{t('Job')}</th><th>{t('Single owner')}</th><th>{t('Schedule')}</th><th>{t('Next run')}</th><th>{t('Enabled')}</th><th>{t('Manual run')}</th></tr></thead>
          <tbody>{builtIn.map(job=>{
            const nightly = job.type === 'nightly_maintenance'
            const expanded = nightly && expandedJob === job.id
            return <Fragment key={job.id}>
              <tr className="scheduler-job">
                <td><span className="flex items-center gap-2"><StatusDot label={t(job.lastStatus==='error'?'Last run failed':job.enabled?'On':'Off')} tone={job.lastStatus==='error'?'destructive':job.enabled?'success':'neutral'}/><strong className="font-medium">{nameOf(job)}</strong></span><p className="muted">{jobDescription(job.id,job.type,job.description,t)}</p>
                  {job.lastStatus==='error' && <p role="alert">{t('Last run failed.')} {lastFailure(job,locale)}</p>}
                  {nightly && <button className="scheduler-steps" aria-expanded={expanded} aria-controls={expanded ? editorId : undefined}
                    aria-label={t('Steps of {job}', { job: nameOf(job) })} onClick={()=>setExpandedJob(expanded ? undefined : job.id)}>
                    <ChevronDown aria-hidden="true"/>{t('Steps')}
                  </button>}
                </td>
                <td className="scheduler-owner" data-label={t('Single owner')}>
                  {job.owner === 'solum_daemon' ? <span title={t('Solum daemon')}><strong className="font-medium" translate="no">Solum</strong>{' '}<span className="block muted">{t('Local daemon')}</span></span> : t(owners[job.owner])}
                </td>
                <td data-label={t('Schedule')}><span className="flex items-center gap-1"><ScheduleLabel schedule={job.schedule}/>
                  {job.owner==='solum_daemon' && <button className="icon" aria-label={t('Change the schedule of {job}',{job:nameOf(job)})} disabled={!!busy} onClick={()=>{clear();setEditing(job)}}><Pencil/></button>}</span></td>
                <td data-label={t('Next run')}>{nextRuns[job.id] ? <>{stamp(nextRuns[job.id],locale)}<p className="muted">{timeLeft(Date.parse(nextRuns[job.id])-now,locale,t)}</p></> : '—'}</td>
                <td data-label={t('Enabled')}><Toggle label={t('Enable {job}',{job:nameOf(job)})} checked={job.enabled} disabled={!!busy||job.owner==='disabled'}
                  onChange={enabled=>run('toggle/'+job.id,()=>api.toggleJob(job.id,enabled))}/></td>
                <td>{runButton(job)}</td>
              </tr>
              {expanded && <tr className="scheduler-editor" id={editorId}>
                <td colSpan={6}><PipelineEditor key={job.id} job={job} jobs={data.jobs} models={data.models} memory={data.memoryStatuses.find(status=>status.kind===data.activeMemorySystem)} workspaceDir={data.workspaceDir} latest={runs.find(item=>item.jobId===job.id)?.id} starting={busy==='run/'+job.id} actions={runButton(job)}/></td>
              </tr>}
            </Fragment>
          })}</tbody>
        </table>{!builtIn.length && <EmptyState icon={<Moon/>} title={t('A little more time for you')} description={t('Your scheduled routines will appear here.')}/>}</div>
      </section>}
      {only ? jobs.map(job=><LastRun key={job.id} job={job} models={data.models}/>) : <><div className="grid gap-4 lg:grid-cols-3">
        {highlights.map(({type,title,Icon,metrics})=>{
          const job = jobs.find(j=>j.type===type)
          if (!job) return null
          const latest = runs.find(r=>r.jobId===job.id)
          const [main,...rest] = metrics
          return <section key={type} className="card flex flex-col gap-4">
            <h3 className="flex gap-2 items-center"><Icon className="text-accent"/>{t(title)}</h3>
            <div>
              <strong className="text-3xl tracking-tight font-semibold tabular-nums">{metric(latest,main[0])}</strong>
              <div className="muted">{t(main[1])}</div>
            </div>
            <dl className="space-y-1">
              {rest.map(([key,label])=><div className="flex justify-between gap-2" key={key}>
                <dt className="muted">{t(label)}</dt><dd className="tabular-nums font-medium">{metric(latest,key)}</dd>
              </div>)}
            </dl>
            <div className="mt-auto space-y-3">
              {job.lastStatus==='error' && <p role="alert">{lastFailure(job,locale)}</p>}
              <p className="muted">{job.lastRunAt?t('Last run: {date}',{date:stamp(job.lastRunAt,locale)}):t('No runs yet')}{nextRuns[job.id] && ' · '+t('Next: {date}',{date:stamp(nextRuns[job.id],locale)})}</p>
              {runButton(job)}
            </div>
          </section>
        })}
      </div>
      <Disclosure title={t('Evaluation & maintenance details')} onOpen={open => { if (open) setShowReports(true) }}>
        {showReports && <div className="space-y-4">
          <EvalHistory jobs={jobs} models={data.models} latest={latestEval?.id} questionModel={data.settings.scheduler.questionModel} pickQuestionModel={questionModel=>run('questions',()=>api.updateSettings({scheduler:{questionModel}}))} openChat={(id,turn)=>setChat({id,turn})}/>
          <BenchmarkHistory runs={runs}/>
        </div>}
      </Disclosure>
      <Disclosure title={t('Recent run logs')}>
        <div className="table-wrap">{runs.length ? <table>
          <thead><tr><th>{t('Finished')}</th><th>{t('Job')}</th><th>{t('Status')}</th><th>{t('Summary')}</th></tr></thead>
          <tbody>{runs.map(r=><tr key={r.id}>
            <td className="whitespace-nowrap">{stamp(r.finishedAt,locale)}</td><td>{runName(r)}</td>
            <td><StatusPill tone={r.status==='ok'?'success':r.status==='stopped'?'neutral':'destructive'}>{t(r.status==='ok'?'Succeeded':r.status==='stopped'?'Stopped':'Failed')}</StatusPill></td>
            <td className="whitespace-pre-line wrap-anywhere min-w-48">{summaryText(r,locale)}
              {r.late && <p className="muted">{t('Not on time.')} {lateText(r.late,t,locale)}</p>}
              {!!r.steps && <p><button className="btn" aria-label={t('Steps of the run from {date}',{date:stamp(r.finishedAt,locale)})} onClick={()=>setShownRun(r)}>{t('Steps')}</button></p>}</td>
          </tr>)}</tbody>
        </table> : <p className="empty">{t('Run a job to see its results here.')}</p>}</div>
      </Disclosure></>}
    </div>
    {shownRun && <RunView jobId={shownRun.jobId} runId={shownRun.id} catalog={catalogOf(shownRun.jobType)} models={data.models} close={()=>setShownRun(undefined)}/>}
    {chat && <ReadChatWindow id={chat.id} turn={chat.turn} data={data} close={()=>setChat(undefined)}/>}
    {editing && <ScheduleForm job={editing} timeZone={data.schedulerTimeZone} busy={!!busy} error={error} close={()=>{clear();setEditing(undefined)}}
      save={async schedule=>{if (await run('schedule/'+editing.id,()=>api.schedule(editing.id,schedule))) setEditing(undefined)}}/>}
  </>
}
