import { useEffect, useState } from 'react'
import { RefreshCw } from 'lucide-react'
import { type MemoryAdapterStatus, type RecentMemory } from '../api'
import { useApi } from '../workspace'
import { intlLocale, useI18n } from '../i18n'
import { dayKey, Disclosure, errorMessage, longDate } from './ui'
import { layers } from './memoryLayers'

const PART = 50

/** Today, also when the app stays open over midnight. */
function useToday(): string {
  const [today,setToday] = useState(()=>dayKey(new Date()))
  useEffect(()=>{
    const timer = setInterval(()=>setToday(dayKey(new Date())),30_000)
    return ()=>clearInterval(timer)
  },[])
  return today
}

/**
 * What the pages of the memory date, newest day first. It goes through every page, so it is read when it is opened, when the
 * memory, its connection, its revision, the days or the date are others, and when the user asks. Never by a clock alone.
 */
export function MemoryTimeline({memory,days,refresh}:{memory:MemoryAdapterStatus;days:number;refresh:()=>Promise<void>}) {
  const api = useApi()
  const {t,locale} = useI18n()
  const {kind,instance='',currentRevision} = memory
  const [open,setOpen] = useState(false)
  const [asked,setAsked] = useState(0)
  const today = useToday()
  const scope = JSON.stringify([kind,instance,currentRevision,days,today,asked])
  /** Belongs to one scope. Under another one, nothing of it is shown. */
  const [answer,setAnswer] = useState<{scope:string;found?:RecentMemory;error?:string}>()
  const [part,setPart] = useState({scope,count:PART})
  useEffect(()=>{
    if (!open) return
    const controller = new AbortController(), [year,month,day] = today.split('-').map(Number)
    const done = (result:Omit<NonNullable<typeof answer>,'scope'>)=>{ if (!controller.signal.aborted) setAnswer({scope,...result}) }
    api.recentMemory({instance,since:dayKey(new Date(year!,month!-1,day!-days+1)),until:today},controller.signal)
      .then(found=>{
        if (found.instance!==instance||found.system!==kind) throw Error(t('This answer is from another memory.'))
        done({found})
      }).catch(failure=>{
        done({error:errorMessage(failure)})
        // Another memory, or the same one connected again. The rest of the app does not know it yet.
        if (failure?.status===409&&!controller.signal.aborted) void refresh()
      })
    return ()=>controller.abort()
  },[open,scope])
  const {found,error} = answer?.scope===scope ? answer : {}
  const count = part.scope===scope ? part.count : PART
  const entries = found?.entries.slice(0,count) ?? []
  return <Disclosure title={t('Timeline of the last {days} days',{days})} onOpen={setOpen}>
    {open && <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-3"><p className="muted me-auto" role="status">{found ? t('As of {time}',{time:new Date(found.readAt).toLocaleTimeString(intlLocale(locale))}) : error ? '' : t('Loading…')}</p>
        <button className="btn" disabled={!found&&!error} onClick={()=>setAsked(asked+1)}><RefreshCw/>{t('Read again')}</button></div>
      {error && <p role="alert">{error}</p>}
      {found?.changed && <p className="text-warning">{t('The memory changed while it was read. Read it again to be sure.')}</p>}
      {found?.incomplete && <p className="text-warning">{t('The memory gave too much or took too long, so some of these days can be missing.')}</p>}
      {found && !entries.length && !found.incomplete && <p className="muted">{t('No page has a date from these days.')}</p>}
      {[...new Set(entries.map(({date})=>date))].map(date=><section key={date} className="space-y-2">
        <h3>{longDate(date,locale)}</h3>
        <ul className="divide-y">{entries.filter(entry=>entry.date===date).map((entry,index)=><li key={index} className="py-2 space-y-1">
          <div className="flex items-center gap-2 flex-wrap"><strong>{entry.title}</strong><span className="chip">{t(layers[entry.layer])}</span><span className="muted break-all">{entry.path}</span></div>
          <p className="line-clamp-3 break-words">{entry.excerpt}</p>
        </li>)}</ul>
      </section>)}
      {found && found.entries.length>count ? <button className="btn" onClick={()=>setPart({scope,count:count+PART})}>{t('Show more')}</button>
        : found?.truncated && <p className="muted">{t(found.incomplete?'Only {count} are shown. There are more in these days.':'These are the newest {count}. There are older ones in these days.',{count:found.entries.length})}</p>}
      <p className="muted">{t('How many days it goes back is in Settings, Memory.')}</p>
    </div>}
  </Disclosure>
}
