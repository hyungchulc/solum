import { Moon, Play, SearchCheck, MessageSquareText, TriangleAlert } from 'lucide-react'
import { api, type SchedulerJob, type SchedulerRunRecord } from '../api'
import { stamp, Toggle, useAction, type ViewProps } from './ui'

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
] as const
const owners = {solum_daemon:'Solum daemon', external_mcp:'External MCP', disabled:'Unassigned'}

function metric(run:SchedulerRunRecord|undefined,key:string) {
  const value = run?.metrics[key]
  return value===undefined ? '—' : value+(key.endsWith('Pct')?'%':'')
}

export function SchedulerView({data,refresh}:ViewProps) {
  const {jobs,runs,nextRuns,overlaps} = data
  const {busy,error,run} = useAction(refresh)
  const runButton = (job:SchedulerJob)=>{
    const reason = !job.enabled ? 'Enable this job to run it' : job.owner!=='solum_daemon' ? 'Only the assigned owner can run this job' : ''
    return <button className="btn" title={reason||job.name} disabled={!!busy||!!reason}
      onClick={()=>run('run/'+job.id,()=>api.run(job.id))}>
      <Play/>{busy==='run/'+job.id?'Running…':'Run Now'}
    </button>
  }

  return <>
    <header className="topbar"><h1>Scheduler</h1></header>
    <div className="page">
      {error && <p role="alert">{error}</p>}
      <div className="grid gap-4 lg:grid-cols-3">
        {highlights.map(({type,title,Icon,metrics})=>{
          const job = jobs.find(j=>j.type===type)
          if (!job) return null
          const latest = runs.find(r=>r.jobId===job.id)
          const [main,...rest] = metrics
          return <section key={type} className="card flex flex-col gap-4">
            <h3 className="flex gap-2 items-center"><Icon className="text-teal-700"/>{title}</h3>
            <div>
              <strong className="text-3xl tracking-tight font-semibold tabular-nums">{metric(latest,main[0])}</strong>
              <div className="muted">{main[1]}</div>
            </div>
            <dl className="space-y-1">
              {rest.map(([key,label])=><div className="flex justify-between gap-2" key={key}>
                <dt className="muted">{label}</dt><dd className="tabular-nums font-medium">{metric(latest,key)}</dd>
              </div>)}
            </dl>
            <div className="mt-auto space-y-3">
              {job.lastStatus==='error' && <p role="alert">{job.lastSummary}</p>}
              <p className="muted">{job.lastRunAt?'Last run · '+stamp(job.lastRunAt):'No runs yet'}{nextRuns[job.id] && ' · Next · '+stamp(nextRuns[job.id])}</p>
              {runButton(job)}
            </div>
          </section>
        })}
      </div>
      <section className="space-y-3">
        <h2>All jobs <span className="chip">{jobs.length}</span></h2>
        {overlaps.map(o=><p key={o.schedule} className="warning flex gap-2 items-center rounded-lg p-3">
          <TriangleAlert/>Schedule overlap at {o.schedule} · {o.jobIds.map(id=>jobs.find(j=>j.id===id)?.name??id).join(', ')}
        </p>)}
        <div className="table-wrap"><table>
          <thead><tr><th>Job</th><th>Single owner</th><th>Schedule</th><th>Next run</th><th>Enabled</th><th>Manual run</th></tr></thead>
          <tbody>{jobs.map(job=><tr key={job.id}>
            <td className="min-w-44"><strong className="font-medium">{job.name}</strong><p className="muted">{job.description}</p></td>
            <td><span className="chip">{owners[job.owner]}</span></td>
            <td><code className="whitespace-nowrap">{job.schedule}</code></td>
            <td className="whitespace-nowrap">{nextRuns[job.id] ? stamp(nextRuns[job.id]) : '—'}</td>
            <td><Toggle label={'Enable '+job.name} checked={job.enabled} disabled={!!busy||job.owner==='disabled'}
              onChange={enabled=>run('toggle/'+job.id,()=>api.toggleJob(job.id,enabled))}/></td>
            <td>{runButton(job)}</td>
          </tr>)}</tbody>
        </table>{!jobs.length && <p className="empty">No jobs registered.</p>}</div>
      </section>
      <section className="space-y-3">
        <h2>Recent runs</h2>
        <div className="table-wrap">{runs.length ? <table>
          <thead><tr><th>Finished</th><th>Job</th><th>Status</th><th>Summary</th></tr></thead>
          <tbody>{runs.map(r=><tr key={r.id}>
            <td className="whitespace-nowrap">{stamp(r.finishedAt)}</td><td>{r.jobName}</td>
            <td><span className={'chip uppercase '+(r.status==='ok'?'good':'blocked')}>{r.status}</span></td>
            <td className="whitespace-pre-line">{r.summary}</td>
          </tr>)}</tbody>
        </table> : <p className="empty">Run a job to see its results here.</p>}</div>
      </section>
    </div>
  </>
}
