import { ChevronRight, Folder, FileText } from 'lucide-react'
import { useState } from 'react'
import type { EvaluatedDashboard, OneDbRecord } from '../api'
import { colors, dateOf, shortDate, statuses } from './ui'

function RecordRow({record}:{record:OneDbRecord}) {
  return <details className="border rounded-lg group">
    <summary className="flex items-center gap-2.5 p-2.5 text-sm">{record.type==='project'?<Folder/>:<FileText/>}
      <span className="min-w-0 flex-1 truncate">{record.title}</span><ChevronRight className="group-open:rotate-90"/>
    </summary>
    <div className="px-3 pb-3 space-y-1 text-sm break-words">
      <p>{record.title}</p><p className="muted">{statuses[record.status]}{record.dueAt && ' · Due '+shortDate(record.dueAt)}</p>
      <p className="whitespace-pre-wrap">{record.body}</p>
    </div>
  </details>
}

export function Dashboard({board,records}:{board:EvaluatedDashboard; records:OneDbRecord[]}) {
  const kpis=board.widgets.filter(w=>w.kind==='kpi')
  return <div className="widgets">
    {!!kpis.length && <div className="grid gap-2.5" style={{gridTemplateColumns:'repeat('+Math.min(3,kpis.length)+',minmax(0,1fr))'}}>
      {kpis.map(w=><div key={w.id} className="card !p-3 flex flex-col justify-between">
        <span className="text-[13px] text-stone-600">{w.title}</span>
        <strong className="text-[27px] leading-tight mt-1 font-semibold tracking-tight tabular-nums">{w.value}{w.metric==='completed_pct'?'%':''}</strong>
      </div>)}
    </div>}
    {board.widgets.map(w=>{
      if(w.kind==='kpi') return null
      if(w.kind==='status_bar') {
        const segments=w.segments.filter(s=>s.count).reverse()
        return <section key={w.id}><h3>{w.title}</h3>
          {w.total===0?<p className="muted">No matching records</p>:<>
            <div className="flex h-3.5 overflow-hidden rounded-md my-4">
              {segments.map(s=><span key={s.status} title={statuses[s.status]+' · '+s.percent+'%'} style={{flex:s.count,backgroundColor:colors[s.status]}}/>)}
            </div>
            {segments.map(s=><div key={s.status} className="flex items-center gap-2.5 mt-2 text-[13px]">
              <span className="size-2.5 rounded-[3px]" style={{background:colors[s.status]}}/>{statuses[s.status]}<span className="ml-auto tabular-nums">{s.count}</span>
            </div>)}
          </>}
        </section>
      }
      return <section key={w.id}>
        <h3>{w.title}</h3>
        {!w.total && <p className="muted">No matching records</p>}
        {w.kind==='record_list'?<div className="grid gap-2">{w.records.map(r=><RecordRow record={r} key={r.id}/>)}</div>:
          <div className="divide-y">{w.items.map(item=>{
            const at=dateOf(item.at)
            const time=(date:Date)=>date.toLocaleTimeString('en-GB',{hour:'2-digit',minute:'2-digit'})
            const end=records.find(r=>r.id===item.recordId)?.endAt
            return <div key={item.recordId} className="flex gap-3 items-center py-2.5 first:pt-0" title={shortDate(item.at)}>
              <div className="rounded-lg w-11 py-1 text-center bg-[#edf3ef] shrink-0 text-[11px] font-medium">
                {at.toLocaleDateString('en-US',{weekday:'short'})}<div className="text-base font-semibold leading-5">{at.getDate()}</div>
              </div>
              <div className="min-w-0"><div className="font-medium break-words">{item.title}</div>
                <div className="muted">{item.at.length===10?shortDate(item.at):time(at)+(end?' – '+time(dateOf(end)):'')}</div>
              </div>
            </div>
          })}</div>}
      </section>
    })}
  </div>
}

export function DashboardPicker({boards,records,initialId}:{boards:EvaluatedDashboard[];records:OneDbRecord[];initialId?:string}) {
  const [selected,setSelected]=useState(initialId)
  const current=boards.find(b=>b.dashboard.id===selected)??boards[0]
  if(!current) return <p className="muted">Ask Solum to build a live dashboard in Home.</p>
  return <>
    <select className="field mb-4" aria-label="Live dashboard" value={current.dashboard.id} onChange={e=>setSelected(e.target.value)}>
      {boards.map(b=><option key={b.dashboard.id} value={b.dashboard.id}>{b.dashboard.title}</option>)}
    </select>
    <Dashboard board={current} records={records}/>
  </>
}
