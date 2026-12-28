import { useEffect, useState } from 'react'
import { api, type SchedulerJob, type SchedulerRunRecord } from '../api'
import { formatNumber, useI18n, type MessageKey } from '../i18n'
import { ScoreTrendChart } from './charts/EvilCharts'
import { Disclosure, errorMessage, SegmentedControl, stamp } from './ui'

const SHOWN = 20
/** The first one is drawn. */
const evals = {
  retrieval_eval:{title:'Retrieval Eval',metrics:[['top1Pct','Top 1'],['top3Pct','Top 3'],['hit5Pct','Hit at 5'],['cases','Queries']]},
  answer_eval:{title:'Answer Eval',metrics:[['groundedPct','Grounded answers'],['cases','Answers']]},
} as const satisfies Record<string,{title:MessageKey;metrics:readonly (readonly [string,MessageKey])[]}>
type EvalType = keyof typeof evals

/** A run that failed or had nothing to test has no score. Its percentages would read as a bad result. */
const scored = (run:SchedulerRunRecord,key:string) => run.status==='ok' && Number(run.metrics.cases)>0 && typeof run.metrics[key]==='number'

/** How the scores of the memory evals went over their last runs. `latest` changes when a run has finished. */
export function EvalHistory({jobs,latest}:{jobs:SchedulerJob[];latest?:string}) {
  const {t,locale} = useI18n()
  const types = (Object.keys(evals) as EvalType[]).filter(type=>jobs.some(job=>job.type===type))
  const [picked,setPicked] = useState<EvalType>('retrieval_eval')
  const type = types.includes(picked)?picked:types[0]
  const jobId = jobs.find(job=>job.type===type)?.id
  const [found,setFound] = useState<{jobId:string;runs:SchedulerRunRecord[]}>()
  const [failure,setFailure] = useState('')
  useEffect(()=>{
    if (jobId===undefined) return
    let current = true
    setFailure('')
    api.jobRuns(jobId,SHOWN).then(({runs})=>{ if (current) setFound({jobId,runs}) },e=>{ if (current) setFailure(errorMessage(e)) })
    return ()=>{ current = false }
  },[jobId,latest])
  if (!type) return null
  const {metrics} = evals[type]
  const [key,label] = metrics[0]
  // The runs of the other job are not shown under this one while its own are on their way.
  const runs = found?.jobId===jobId?found?.runs:undefined
  const points = (runs??[]).filter(run=>scored(run,key)).reverse()
  const last = points.at(-1)
  const number = (value:number|string|undefined,name:string) => typeof value==='number'?formatNumber(locale,value)+(name.endsWith('Pct')?'%':''):'—'
  return <section className="card space-y-4" aria-label={t('Score history')}>
    <div className="flex flex-wrap items-center gap-3"><h2 className="me-auto">{t('Score history')}</h2>
      {types.length>1 && <SegmentedControl label={t('Evaluation')} value={type} onChange={setPicked} options={types.map(value=>({value,label:t(evals[value].title)}))}/>}</div>
    {failure ? <p role="alert">{failure}</p> : !runs ? <p role="status">{t('Loading…')}</p> : !runs.length ? <p className="muted">{t('No evaluations yet')}</p> : <>
      {last ? <p><strong className="text-2xl font-semibold tabular-nums">{number(last.metrics[key],key)}</strong> <span className="muted">{t(label)} · {stamp(last.finishedAt,locale)}</span></p> : <p className="muted">{t('None of these runs has a score.')}</p>}
      {points.length>1 && <ScoreTrendChart label={t('{metric} over the last runs',{metric:t(label)})} points={points.map(run=>({
        id:run.id,at:stamp(run.finishedAt,locale),score:run.metrics[key] as number,rows:metrics.map(([name,text])=>({name:t(text),value:number(run.metrics[name],name)}))}))}/>}
      <p className="muted">{t('Each run tests the pages that are in memory at that time, so new or changed pages can move the score too.')}</p>
      <Disclosure title={t('All scores ({count})',{count:runs.length})}>
        <div className="table-wrap"><table>
          <thead><tr><th>{t('Finished')}</th>{metrics.map(([name,text])=><th key={name}>{t(text)}</th>)}<th>{t('Summary')}</th></tr></thead>
          <tbody>{runs.map(run=><tr key={run.id}><td className="whitespace-nowrap">{stamp(run.finishedAt,locale)}</td>
            {metrics.map(([name])=><td key={name} className="tabular-nums">{name==='cases'||scored(run,name)?number(run.metrics[name],name):'—'}</td>)}
            <td>{run.status==='error'&&<strong>{t('Failed')}: </strong>}{run.summary}</td></tr>)}</tbody>
        </table></div>
      </Disclosure>
    </>}
  </section>
}
