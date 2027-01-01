import { ChevronRight, Folder, FileText, LayoutDashboard } from 'lucide-react'
import { useState } from 'react'
import type { EvaluatedDashboard, OneDbRecord } from '../api'
import { intlLocale, useI18n, type SupportedLocale } from '../i18n'
import { said } from '../i18n/said'
import { DASHBOARD_TEXTS } from '../../../../packages/core/src/texts'
import { colors, dateOf, EmptyState, errorMessage, MetricWidget, shortDate, statuses } from './ui'
import { useApi } from '../workspace'
import { ExampleBadge, isExample } from './Examples'

type RecordSelection = (record:OneDbRecord)=>void

function RecordRow({record,onSelect}:{record:OneDbRecord;onSelect?:RecordSelection}) {
  const {t,locale} = useI18n()
  if(onSelect) return <button className="dashboard-record" onClick={()=>onSelect(record)}>
    {record.type==='project'?<Folder/>:<FileText/>}<span className="min-w-0 flex items-center gap-1.5"><span className="truncate">{record.title}</span>{isExample(record)&&<ExampleBadge/>}</span><ChevronRight/>
  </button>
  return <details className="border rounded-lg group">
    <summary className="flex items-center gap-2.5 p-2.5 text-sm">{record.type==='project'?<Folder/>:<FileText/>}
      <span className="min-w-0 flex-1 flex items-center gap-1.5"><span className="truncate">{record.title}</span>{isExample(record)&&<ExampleBadge/>}</span><ChevronRight className="group-open:rotate-90"/>
    </summary>
    <div className="px-3 pb-3 space-y-1 text-sm break-words">
      <p>{record.title}</p><p className="muted">{t(statuses[record.status])}{record.dueAt && ' · '+t('Due {date}',{date:shortDate(record.dueAt,locale)})}</p>
      <p className="whitespace-pre-wrap">{record.body}</p>
    </div>
  </details>
}

/** Solum's own titles. The user's and an agent's stay as they are, whatever they say. */
const titlesOf = (board:EvaluatedDashboard,locale:SupportedLocale) => (title:string) => board.dashboard.drawnBySolum?said(title,DASHBOARD_TEXTS,locale):title

export function Dashboard({board,records,onRecordSelect}:{board:EvaluatedDashboard; records:OneDbRecord[];onRecordSelect?:RecordSelection}) {
  const {t,locale} = useI18n()
  const titled=titlesOf(board,locale)
  const kpis=board.widgets.filter(w=>w.kind==='kpi')
  return <div className="widgets">
    {!!kpis.length && <div className="dashboard-metrics">
      {kpis.map(w=><MetricWidget key={w.id} label={titled(w.title)} value={<>{w.value}{w.metric==='completed_pct'?'%':''}</>}/>) }
    </div>}
    {board.widgets.map(w=>{
      if(w.kind==='kpi') return null
      if(w.kind==='status_bar') {
        const segments=w.segments.filter(s=>s.count).reverse()
        return <section key={w.id}><h3>{titled(w.title)}</h3>
          {w.total===0?<p className="muted">{t('No matching records')}</p>:<>
            <div className="flex h-2 overflow-hidden rounded-full my-4" role="img" aria-label={segments.map(s=>t(statuses[s.status])+': '+s.percent+'%').join(', ')}>
              {segments.map(s=><span key={s.status} title={t(statuses[s.status])+' · '+s.percent+'%'} style={{flex:s.count,backgroundColor:colors[s.status]}}/>)}
            </div>
            {segments.map(s=><div key={s.status} className="flex items-center gap-2.5 mt-2" style={{fontSize:'calc(13px * var(--text-scale))'}}>
              <span className="size-2.5 rounded-[3px]" style={{background:colors[s.status]}}/>{t(statuses[s.status])}<span className="ml-auto tabular-nums">{s.count}</span>
            </div>)}
          </>}
        </section>
      }
      return <section key={w.id}>
        <h3>{titled(w.title)}</h3>
        {!w.total && <p className="muted">{t('No matching records')}</p>}
        {w.kind==='record_list'?<div className="grid gap-2">{w.records.map(r=><RecordRow record={r} key={r.id} onSelect={onRecordSelect}/>)}</div>:
          <div className="divide-y">{w.items.map(item=>{
            const at=dateOf(item.at)
            const time=(date:Date)=>date.toLocaleTimeString('en-GB',{hour:'2-digit',minute:'2-digit'})
            const record=records.find(r=>r.id===item.recordId)
            const end=record?.endAt
            return <div key={item.recordId} className="flex gap-3 items-center py-2.5 first:pt-0" title={shortDate(item.at,locale)}>
              <div className="rounded-lg w-11 py-1 text-center bg-accent-soft shrink-0 font-medium" style={{fontSize:'calc(11px * var(--text-scale))'}}>
                {at.toLocaleDateString(intlLocale(locale),{weekday:'short'})}<div className="text-base font-semibold">{at.getDate()}</div>
              </div>
              <div className="min-w-0">{onRecordSelect&&record?<button className="font-medium text-left break-words hover:text-accent" onClick={()=>onRecordSelect(record)}>{item.title}{isExample(record)&&<ExampleBadge/>}</button>:<div className="font-medium break-words">{item.title}{record&&isExample(record)&&<ExampleBadge/>}</div>}
                <div className="muted">{item.at.length===10?shortDate(item.at,locale):time(at)+(end?' – '+time(dateOf(end)):'')}</div>
              </div>
            </div>
          })}</div>}
      </section>
    })}
  </div>
}

export function DashboardPicker({boards,records,initialId,selectedId,onRecordSelect,onSelectedChange,refresh}:{boards:EvaluatedDashboard[];records:OneDbRecord[];initialId?:string;selectedId?:string;onRecordSelect?:RecordSelection;onSelectedChange?:(id:string)=>void;refresh?:()=>Promise<unknown>}) {
  const {t,locale} = useI18n()
  const api=useApi()
  const [selected,setSelected]=useState(initialId)
  const [starting,setStarting]=useState(false),[problem,setProblem]=useState('')
  const current=boards.find(b=>b.dashboard.id===(onSelectedChange?selectedId:selected))??boards[0]
  async function showExamples(){ if(starting||!refresh) return; setStarting(true); setProblem(''); try{ await api.seedExamples(); await refresh() } catch(error){ setProblem(errorMessage(error)) } finally{ setStarting(false) } }
  if(!current) return <EmptyState icon={<LayoutDashboard/>} title={t('Your day, at a glance')} description={t('A dashboard shows your tasks, events and notes at a glance.')} action={records.length===0&&refresh?<div className="space-y-2"><button type="button" className="btn primary" disabled={starting} onClick={()=>void showExamples()}>{t('Show me with examples')}</button>{problem&&<p role="alert">{problem}</p>}</div>:undefined}/>
  return <>
    <select className="field mb-4" aria-label={t('Live dashboard')} value={current.dashboard.id} onChange={e=>{if(onSelectedChange)onSelectedChange(e.target.value);else setSelected(e.target.value)}}>
      {boards.map(b=><option key={b.dashboard.id} value={b.dashboard.id}>{titlesOf(b,locale)(b.dashboard.title)}</option>)}
    </select>
    <Dashboard board={current} records={records} onRecordSelect={onRecordSelect}/>
  </>
}
