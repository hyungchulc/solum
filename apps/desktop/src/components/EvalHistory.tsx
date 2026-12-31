import { useEffect, useState } from 'react'
import { type Bootstrap, type SchedulerJob, type SchedulerRunRecord } from '../api'
import { useApi } from '../workspace'
import { formatNumber, useI18n, type MessageKey } from '../i18n'
import { saidLines } from '../i18n/said'
import { RUN_TEXTS } from '../../../../packages/core/src/texts'
import { RetrievalQuestions } from './RetrievalQuestions'
import { SavedCases } from './SavedCases'
import { ScoreTrendChart } from './charts/EvilCharts'
import { Disclosure, errorMessage, SegmentedControl, stamp } from './ui'

const SHOWN = 20
/** The first one is drawn. Percentages count only when there was something to test. The other numbers are shown whenever a run has them. */
const evals = {
  retrieval_eval:{title:'Retrieval Eval',metrics:[['top1Pct','Top 1'],['top3Pct','Top 3'],['hit5Pct','Hit at 5'],['cases','Queries'],['fromCases','From your saved cases'],['leftOut','Questions left out']]},
  answer_eval:{title:'Answer Eval',metrics:[['groundedPct','Grounded answers'],['cases','Answers'],['untrustedRejected','Untrusted rejected'],['provenanceChecks','Provenance checks'],['savedPassed','Saved cases that passed'],['savedCases','Saved cases'],['savedNotRun','Saved cases without an answer']]},
} as const satisfies Record<string,{title:MessageKey;metrics:readonly (readonly [string,MessageKey])[]}>
type EvalType = keyof typeof evals

/** A run that failed or had nothing to test has no score. Its percentages would read as a bad result. */
const scored = (run:SchedulerRunRecord,key:string) => run.status==='ok' && Number(run.metrics.cases)>0 && typeof run.metrics[key]==='number'
const outcome = (run:SchedulerRunRecord,key:string):MessageKey => run.status==='error'?'Failed':scored(run,key)?'Scored':run.metrics.cases===0?'Nothing to test':'Skipped'

/** How the scores of the memory evals went over their last runs. `latest` changes when a run has finished. */
export function EvalHistory({jobs,models=[],latest,questionModel='',pickQuestionModel=async()=>{},openChat}:{jobs:SchedulerJob[];models?:Bootstrap['models'];latest?:string;questionModel?:string;pickQuestionModel?:(modelId:string)=>Promise<unknown>;openChat?:(chat:string,turn:number)=>void}) {
  const api = useApi()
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
  const last = points.at(-1), newest = runs?.[0]
  const number = (value:number|string|undefined,name:string) => typeof value==='number'?formatNumber(locale,value)+(name.endsWith('Pct')?'%':''):'—'
  return <section className="card space-y-4" aria-label={t('Score history')}>
    <div className="flex flex-wrap items-center gap-3"><h2 className="me-auto">{t('Score history')}</h2>
      {types.length>1 && <SegmentedControl label={t('Evaluation')} value={type} onChange={setPicked} options={types.map(value=>({value,label:t(evals[value].title)}))}/>}</div>
    {failure ? <p role="alert">{failure}</p> : !runs ? <p role="status">{t('Loading…')}</p> : !runs.length ? <p className="muted">{t('No evaluations yet')}</p> : <>
      {last ? <p>{t('Latest score:')} <strong className="text-2xl font-semibold tabular-nums">{number(last.metrics[key],key)}</strong> <span className="muted">{t(label)} · {stamp(last.finishedAt,locale)}</span></p> : <p className="muted">{t('None of these runs has a score.')}</p>}
      {newest && newest!==last && <p>{t('The latest run has no score: {outcome}, {date}.',{outcome:t(outcome(newest,key)),date:stamp(newest.finishedAt,locale)})}</p>}
      {points.length>1 && <ScoreTrendChart label={t('{metric} over the last runs',{metric:t(label)})} points={points.map(run=>({
        id:run.id,at:stamp(run.finishedAt,locale),score:run.metrics[key] as number,rows:metrics.map(([name,text])=>({name:t(text),value:number(run.metrics[name],name)}))}))}/>}
      <p className="muted">{type==='retrieval_eval' ? t('Each run asks the same questions. One leaves the count when its page has changed or is gone, and new ones can move the score too.')
        : t('Each run tests the pages that are in memory at that time, so new or changed pages can move the score too.')+' '+t('Solum Local writes these answers. The score shows whether the evidence was found, not how a model or your rules did.')}</p>
      <Disclosure title={t('All scores ({count})',{count:runs.length})}>
        <div className="table-wrap"><table>
          <thead><tr><th>{t('Finished')}</th><th>{t('Status')}</th>{metrics.map(([name,text])=><th key={name}>{t(text)}</th>)}<th>{t('Summary')}</th></tr></thead>
          <tbody>{runs.map(run=><tr key={run.id}><td className="whitespace-nowrap">{stamp(run.finishedAt,locale)}</td><td>{t(outcome(run,key))}</td>
            {metrics.map(([name])=><td key={name} className="tabular-nums">{!name.endsWith('Pct')||scored(run,name)?number(run.metrics[name],name):'—'}</td>)}
            <td className="whitespace-pre-line wrap-anywhere min-w-48">{run.status==='ok'?saidLines(run.summary,RUN_TEXTS,locale):run.summary}</td></tr>)}</tbody>
        </table></div>
      </Disclosure>
    </>}
    {type==='retrieval_eval' && <RetrievalQuestions models={models} picked={questionModel} pick={pickQuestionModel} latest={latest}/>}
    {type==='answer_eval' && <SavedCases models={models} latest={latest} openChat={openChat}/>}
  </section>
}
