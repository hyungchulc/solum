import { useState, type ReactNode } from 'react'
import { History, Link2, X } from 'lucide-react'
import { type OneDbRecord } from '../api'
import { useApi } from '../workspace'
import { partsOf, rollup, type Rollup } from '../../../../packages/core/src/db/recordViews'
import { useI18n } from '../i18n'
import { colors, recordTypes, shortDate, statuses, type useAction } from './ui'
import { ExampleBadge, isExample } from './Examples'

const SHOWN=8

export function RollupText({value}:{value:Rollup}) {
  const {t,locale}=useI18n()
  return <>{[t('Records: {count}',{count:value.count}),value.donePct!==null&&t('{percent}% done',{percent:value.donePct}),value.nextDue&&t('Next due {date}',{date:shortDate(value.nextDue,locale)})].filter(Boolean).join(' · ')}</>
}

/** What a record is part of, and what is part of it. Each change is saved at once, apart from the form around it. */
export function RecordLinks({record,records,busy,run,open,project,children}:{
  record:OneDbRecord; records:OneDbRecord[]; busy:boolean; run:ReturnType<typeof useAction>['run']
  /** Left out while the form has changes that opening another record would lose. */
  open?:(record:OneDbRecord)=>void
  /** The one that stands among the properties already. */
  project?:string
  /** Beside the button that links a record. */
  children?:ReactNode
}) {
  const api=useApi()
  const {t}=useI18n()
  const [adding,setAdding]=useState(false)
  const [including,setIncluding]=useState(record.type==='project')
  const [query,setQuery]=useState('')
  // One DB links records to records (issue 957): a capture is a moment, and is not chosen here.
  const linked=records.filter(({type})=>type!=='capture')
  // A record made from a moment is part of it; the moment comes with the records the app holds (newest, starred and linked ones).
  const byId=new Map(records.map(other=>[other.id,other]))
  const wholes=(linked.find(({id})=>id===record.id)?.partOf??[]).flatMap(id=>id!==project&&byId.get(id)||[])
  const parts=partsOf(linked).get(record.id)??[]
  const taken=new Set([record.id,project,...wholes.map(({id})=>id),...parts.map(({id})=>id)])
  const text=query.trim().normalize('NFC').toLowerCase()
  const found=linked.filter(other=>!taken.has(other.id)&&other.title.normalize('NFC').toLowerCase().includes(text))
  const link=(other:OneDbRecord,included:boolean,on:boolean)=>run('link',()=>included?api.linkRecord(other.id,record.id,on):api.linkRecord(record.id,other.id,on))
  const list=(items:OneDbRecord[],included:boolean)=><ul className="space-y-1">{items.map(other=>{const moment=other.type==='capture';return <li key={other.id} className="flex items-center gap-2">
    {moment?<History className="size-4 shrink-0 text-tertiary" aria-hidden="true"/>
      :<span className="size-2 rounded-full shrink-0" style={{background:colors[other.status]}} role="img" aria-label={t(statuses[other.status])}/>}
    <button type="button" className="text-left break-words min-w-0 mr-auto hover:text-accent" disabled={busy||!open} title={open?(moment?t('Show on the timeline'):undefined):t('Save your changes before you open it.')} onClick={()=>open?.(other)}>{other.title}{!moment&&isExample(other)&&<ExampleBadge/>}</button>
    <span className="muted">{moment?t('Moments'):t(recordTypes[other.type])}</span>
    <button type="button" className="icon" disabled={busy} aria-label={t('Remove the link to {title}',{title:other.title})} onClick={()=>void link(other,included,false)}><X/></button>
  </li>})}</ul>
  return <section className="space-y-3" aria-label={t('Linked records')}>
    {!!wholes.length&&<div><h3 className="mb-1">{t('Part of')}</h3>{list(wholes,false)}</div>}
    {!!parts.length&&<div><h3 className="mb-1">{t('Includes')} <span className="muted font-normal"><RollupText value={rollup(parts)}/></span></h3>{list(parts,true)}</div>}
    {adding?<div className="card !p-3 space-y-2">
      <div className="flex gap-2"><select className="field !w-auto" aria-label={t('Kind of link')} value={including?'includes':'part'} onChange={e=>setIncluding(e.target.value==='includes')}>
        <option value="part">{t('This is part of')}</option><option value="includes">{t('This includes')}</option></select>
        <input autoFocus type="search" className="field" aria-label={t('Find a record to link')} placeholder={t('Search records…')} value={query} onChange={e=>setQuery(e.target.value)}
          onKeyDown={e=>{if(e.key==='Enter') e.preventDefault()}}/>
        <button type="button" className="icon" aria-label={t('Close')} onClick={()=>setAdding(false)}><X/></button></div>
      <ul className="max-h-48 overflow-y-auto">{found.slice(0,SHOWN).map(other=><li key={other.id}><button type="button" className="w-full text-left p-1.5 rounded-md hover:bg-accent-soft break-words" disabled={busy}
        onClick={async()=>{if(await link(other,including,true)) setQuery('')}}>{other.title}{isExample(other)&&<ExampleBadge/>} <span className="muted">{t(recordTypes[other.type])}</span></button></li>)}</ul>
      {!found.length?<p className="muted">{t('No matching records')}</p>:found.length>SHOWN&&<p className="muted">{t('{count} more. Type to narrow it down.',{count:found.length-SHOWN})}</p>}
    </div>:null}
    <div className="flex flex-wrap gap-2">{children}{!adding&&<button type="button" className="btn" disabled={busy} onClick={()=>setAdding(true)}><Link2/>{t('Link a record')}</button>}</div>
  </section>
}
