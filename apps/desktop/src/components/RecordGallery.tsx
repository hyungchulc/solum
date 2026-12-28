import { useEffect, useRef, useState } from 'react'
import { CalendarDays, CheckSquare, FileText, Folder, Image, LayoutDashboard, Package } from 'lucide-react'
import { api, type OneDbRecord, type RecordType } from '../api'
import { useI18n } from '../i18n'
import { colors, recordTypes, shortDate, statuses } from './ui'
import type { useUploads } from './uploads'

const icons={task:CheckSquare,event:CalendarDays,project:Folder,note:FileText,artifact:Package,capture:Image,dashboard:LayoutDashboard} satisfies Record<RecordType,unknown>
const PAGE=48

/** Reads the picture only when the card comes near the screen: captures can be large, and there can be thousands. */
function Cover({record}:{record:OneDbRecord}) {
  const picture=record.attachments.find(({kind,mimeType})=>kind==='image'||mimeType.startsWith('image/'))?.id
  const ref=useRef<HTMLDivElement>(null)
  const [source,setSource]=useState<{id:string;url:string}>()
  useEffect(()=>{
    if(!picture) return
    let current=true
    const read=()=>api.picture(picture).then(({dataUrl})=>{if(current) setSource({id:picture,url:dataUrl})},()=>{/* The icon stays. */})
    if(!('IntersectionObserver' in window)) {void read();return ()=>{current=false}}
    const observer=new IntersectionObserver(entries=>{if(entries.some(entry=>entry.isIntersecting)) {observer.disconnect();void read()}},{rootMargin:'300px'})
    observer.observe(ref.current!)
    return ()=>{current=false;observer.disconnect()}
  },[picture])
  const Icon=icons[record.type]
  return <div ref={ref} className="h-32 bg-canvas grid place-content-center overflow-hidden text-tertiary">
    {picture&&source?.id===picture?<img src={source.url} alt="" className="w-full h-32 object-cover" onError={()=>setSource(undefined)}/>:<Icon size={28} aria-hidden/>}
  </div>
}

export function RecordGallery({records,edit,drop}:{records:OneDbRecord[];edit:(record:OneDbRecord)=>void;drop:ReturnType<typeof useUploads>['dropProps']}) {
  const {t,locale}=useI18n()
  const [shown,setShown]=useState(PAGE)
  return <>
    <ul className="grid gap-4 grid-cols-[repeat(auto-fill,minmax(200px,1fr))]" aria-label={t('Gallery')}>{records.slice(0,shown).map(r=><li key={r.id} className="card !p-0 overflow-hidden" {...drop(r.id)}>
      <button className="block w-full text-left hover:text-accent" onClick={()=>edit(r)}><Cover record={r}/><span className="block font-medium break-words px-3 pt-3">{r.title}</span></button>
      <div className="flex flex-wrap gap-1.5 items-center p-3 pt-2">
        <span className="chip"><span className="size-2 rounded-full" style={{background:colors[r.status]}}/>{t(statuses[r.status])}</span>
        <span className="muted">{t(recordTypes[r.type])}{(r.dueAt||r.startAt)&&' · '+shortDate((r.dueAt||r.startAt)!,locale)}</span>
        {r.tags.map(tag=><span key={tag} className="chip">{tag}</span>)}
      </div>
    </li>)}</ul>
    {records.length>shown&&<button className="btn" onClick={()=>setShown(shown+PAGE)}>{t('Show more')}</button>}
  </>
}
