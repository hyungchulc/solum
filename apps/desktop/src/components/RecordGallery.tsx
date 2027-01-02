import { useEffect, useRef, useState } from 'react'
import { CalendarDays, CheckSquare, FileText, Folder, Image, LayoutDashboard, Package } from 'lucide-react'
import { type OneDbRecord, type RecordType } from '../api'
import { useI18n } from '../i18n'
import { createThumbnails } from '../thumbnails'
import { useApi } from '../workspace'
import { DueText } from './Repeats'
import { colors, recordTypes, statuses } from './ui'
import { ExampleBadge, isExample } from './Examples'
import type { useUploads } from './uploads'
import { ContextMenuArea, type ContextMenuItems } from '../contextMenu'

export const recordIcons={task:CheckSquare,event:CalendarDays,project:Folder,note:FileText,artifact:Package,capture:Image,dashboard:LayoutDashboard} satisfies Record<RecordType,unknown>
const PAGE=48

/** Reads the picture only while the card is near the screen: captures can be large, and there can be thousands. */
function Cover({record,thumbnail}:{record:OneDbRecord;thumbnail:ReturnType<typeof createThumbnails>}) {
  const picture=record.attachments.find(({kind,mimeType})=>kind==='image'||mimeType.startsWith('image/'))?.id
  const {t}=useI18n()
  const ref=useRef<HTMLDivElement>(null)
  /** An empty url stands for a picture that could not be shown. */
  const [source,setSource]=useState<{id:string;url:string}>()
  useEffect(()=>{
    if(!picture) return
    let reading:AbortController|undefined, done=false
    const read=()=>{
      const own=reading=new AbortController()
      thumbnail(picture,own.signal).then(url=>{if(!own.signal.aborted) {done=true;setSource({id:picture,url})}},()=>{if(!own.signal.aborted) {done=true;setSource({id:picture,url:''})}})
    }
    const stop=()=>{reading?.abort();reading=undefined}
    if(!('IntersectionObserver' in window)) {read();return stop}
    const observer=new IntersectionObserver(entries=>{
      const near=entries.at(-1)!.isIntersecting
      if(near&&!reading&&!done) read()
      // Scrolled past before it had its turn.
      else if(!near&&!done) stop()
    },{rootMargin:'150px'})
    observer.observe(ref.current!)
    return ()=>{observer.disconnect();stop()}
  },[picture,thumbnail])
  const Icon=recordIcons[record.type]
  return <div ref={ref} className="h-32 bg-canvas grid place-content-center overflow-hidden text-tertiary">
    {picture&&source?.id===picture&&source.url?<img src={source.url} alt="" className="w-full h-32 object-cover" onError={()=>setSource({id:picture,url:''})}/>
      :<><Icon size={28} aria-hidden className="mx-auto"/>{picture&&source?.id===picture&&<span className="text-xs mt-2">{t('Picture not available')}</span>}</>}
  </div>
}

export function RecordGallery({records,edit,drop,menu}:{records:OneDbRecord[];edit:(record:OneDbRecord)=>void;drop:ReturnType<typeof useUploads>['dropProps'];menu:(record:OneDbRecord)=>()=>ContextMenuItems}) {
  const {t}=useI18n()
  const [shown,setShown]=useState(PAGE)
  const api=useApi()
  const [thumbnail]=useState(()=>createThumbnails(api))
  return <>
    <ul className="grid gap-4 grid-cols-[repeat(auto-fill,minmax(200px,1fr))]" aria-label={t('Gallery')}>{records.slice(0,shown).map(r=><ContextMenuArea as="li" key={r.id} className="card !p-0 overflow-hidden" {...drop(r.id)} items={menu(r)}>
      <button className="block w-full text-left hover:text-accent" onClick={()=>edit(r)}><Cover record={r} thumbnail={thumbnail}/><span className="block font-medium break-words px-3 pt-3">{r.title}{isExample(r)&&<ExampleBadge/>}</span></button>
      <div className="flex flex-wrap gap-1.5 items-center p-3 pt-2">
        <span className="chip"><span className="size-2 rounded-full" style={{background:colors[r.status]}}/>{t(statuses[r.status])}</span>
        <span className="muted">{t(recordTypes[r.type])}{(r.dueAt||r.startAt)&&<> · <DueText record={r}/></>}</span>
        {r.tags.map(tag=><span key={tag} className="chip">{tag}</span>)}
      </div>
    </ContextMenuArea>)}</ul>
    {records.length>shown&&<button className="btn" onClick={()=>setShown(shown+PAGE)}>{t('Show more')}</button>}
  </>
}
