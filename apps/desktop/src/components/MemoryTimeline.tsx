import { useEffect, useState } from 'react'
import { RefreshCw } from 'lucide-react'
import { type MemoryAdapterStatus, type RecentMemory } from '../api'
import { useApi } from '../workspace'
import { intlLocale, useI18n } from '../i18n'
import { dayKey, Disclosure, errorMessage, longDate } from './ui'
import { authorName, authorNames, layers } from './memoryLayers'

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
export function MemoryTimeline({memory,days,refresh,openPage}:{memory:MemoryAdapterStatus;days:number;refresh:()=>Promise<void>;openPage?:(path:string)=>void}) {
  const api = useApi()
  const {t,locale} = useI18n()
  const {kind,instance='',currentRevision} = memory
  const [open,setOpen] = useState(false)
  const [asked,setAsked] = useState(0)
  /** Everybody while it is undefined. '' is what nobody is known to have written. */
  const connection=JSON.stringify([kind,instance])
  const [authorChoice,setAuthorChoice]=useState<{connection:string;author?:string}>()
  const author=authorChoice?.connection===connection?authorChoice.author:undefined
  const setAuthor=(author?:string)=>setAuthorChoice({connection,author})
  useEffect(()=>setAuthorChoice(undefined),[connection])
  const today = useToday()
  const scope = JSON.stringify([kind,instance,currentRevision,days,today,asked,author])
  /** Belongs to one scope. Under another one, nothing of it is shown. */
  const [answer,setAnswer] = useState<{scope:string;found?:RecentMemory;error?:string}>()
  const [part,setPart] = useState({scope,count:PART})
  useEffect(()=>{
    if (!open) return
    const controller = new AbortController(), [year,month,day] = today.split('-').map(Number)
    const done = (result:Omit<NonNullable<typeof answer>,'scope'>)=>{ if (!controller.signal.aborted) setAnswer({scope,...result}) }
    api.recentMemory({instance,since:dayKey(new Date(year!,month!-1,day!-days+1)),until:today,...(author!==undefined && {author})},controller.signal)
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
  /** Those of the last answer stay while the next one is on its way. */
  const authors = [...new Set([...answer?.found?.instance===instance&&answer.found.system===kind ? answer.found.authors : [],...author===undefined ? [] : [author]])].sort()
  const entries = found?.entries.slice(0,count) ?? []
  return <Disclosure title={t('Timeline of the last {days} days',{days})} onOpen={setOpen}>
    {open && <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-3"><p className="muted me-auto" role="status">{found ? t('As of {time}',{time:new Date(found.readAt).toLocaleTimeString(intlLocale(locale))}) : error ? '' : t('Loading…')}</p>
        <label className="flex min-w-0 max-w-full flex-wrap items-center gap-2"><span className="shrink-0 whitespace-nowrap">{t('Written by')}</span><select className="field !mt-0 !w-auto max-w-full" value={author===undefined ? 'all' : 'by '+author} onChange={e=>setAuthor(e.target.value==='all' ? undefined : e.target.value.slice(3))}>
          <option value="all">{t('Everybody')}</option>{authors.map(name=><option key={name} value={'by '+name}>{authorName(name,t)}</option>)}</select></label>
        <button className="btn" disabled={!found&&!error} onClick={()=>setAsked(asked+1)}><RefreshCw/>{t('Read again')}</button></div>
      {error && <p role="alert">{error}</p>}
      {found?.changed && <p className="text-warning">{t('The memory changed while it was read. Read it again to be sure.')}</p>}
      {found?.incomplete && <p className="text-warning">{t('The memory gave too much or took too long, so some of these days can be missing.')}</p>}
      {found && !entries.length && !found.incomplete && <p className="muted">{t(author===undefined ? 'No page has a date from these days.' : 'Nothing with a date from these days is by this author.')}</p>}
      {[...new Set(entries.map(({date})=>date))].map(date=><section key={date} className="space-y-2">
        <h3>{longDate(date,locale)}</h3>
        <ul className="divide-y">{entries.filter(entry=>entry.date===date).map((entry,index)=><li key={index} className="py-2 space-y-1">
          <div className="flex items-center gap-2 flex-wrap">{openPage?<button type="button" className="memory-timeline-page" title={entry.path} onClick={()=>openPage(entry.path)}>{entry.title}</button>:<strong>{entry.title}</strong>}<span className="chip">{t(layers[entry.layer])}</span><span className="chip">{authorNames(entry.authors,t)}</span><span className="muted break-all">{entry.path}</span></div>
          <p className="line-clamp-3 break-words">{entry.excerpt}</p>
        </li>)}</ul>
      </section>)}
      {found && found.entries.length>count ? <button className="btn" onClick={()=>setPart({scope,count:count+PART})}>{t('Show more')}</button>
        : found?.truncated && <p className="muted">{t(found.incomplete?'Only {count} are shown. There are more in these days.':'These are the newest {count}. There are older ones in these days.',{count:found.entries.length})}</p>}
      <p className="muted">{t('How many days it goes back is in Settings, Memory.')} {t(kind==='memory-forest'?'Agents give their names themselves, and an Agent Memory Forest has them in its pages. Nobody checks that.':'Authors are reported by this memory. Attribution may be unknown or self-reported.')}</p>
    </div>}
  </Disclosure>
}
