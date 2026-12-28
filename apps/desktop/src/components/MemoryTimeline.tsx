import { useEffect, useState } from 'react'
import { api, type MemoryTimelineEntry } from '../api'
import { useI18n } from '../i18n'
import { dayKey, Disclosure, errorMessage, longDate } from './ui'
import { layers } from './memoryLayers'

const PART = 50

/**
 * What the pages of the memory date, newest day first. It is read only once it is opened, because it goes through every page.
 * `version` changes with the memory in use and with what is in it.
 */
export function MemoryTimeline({days,version}:{days:number;version:string}) {
  const {t,locale} = useI18n()
  const [open,setOpen] = useState(false)
  const [entries,setEntries] = useState<MemoryTimelineEntry[]>()
  const [error,setError] = useState('')
  const [shown,setShown] = useState(PART)
  useEffect(()=>{
    if (!open) return
    const controller = new AbortController(), today = new Date()
    setEntries(undefined); setError(''); setShown(PART)
    const since = dayKey(new Date(today.getFullYear(),today.getMonth(),today.getDate()-days+1))
    api.memoryTimeline(since,dayKey(today),controller.signal).then(
      found=>{ if (!controller.signal.aborted) setEntries(found.reverse()) },
      failure=>{ if (!controller.signal.aborted) setError(errorMessage(failure)) })
    return ()=>controller.abort()
  },[open,days,version])
  const part = entries?.slice(0,shown) ?? []
  return <Disclosure title={t('Timeline of the last {days} days',{days})} onOpen={setOpen}>
    {open && <div className="mt-3 space-y-4" aria-live="polite">
      {error ? <p role="alert">{error}</p> : !entries ? <p className="muted">{t('Loading…')}</p>
        : !entries.length ? <p className="muted">{t('No page has a date from these days.')}</p>
        : [...new Set(part.map(({date})=>date))].map(date=><section key={date} className="space-y-2">
          <h3>{longDate(date,locale)}</h3>
          <ul className="divide-y">{part.filter(entry=>entry.date===date).map((entry,index)=><li key={index} className="py-2 space-y-1">
            <div className="flex items-center gap-2 flex-wrap"><strong>{entry.title}</strong><span className="chip">{t(layers[entry.layer])}</span><span className="muted break-all">{entry.path}</span></div>
            <p className="line-clamp-3 break-words">{entry.excerpt}</p>
          </li>)}</ul>
        </section>)}
      {!!entries && entries.length>shown && <button className="btn" onClick={()=>setShown(shown+PART)}>{t('Show more')}</button>}
      <p className="muted">{t('How many days it goes back is in Settings, Memory.')}</p>
    </div>}
  </Disclosure>
}
