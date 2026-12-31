import { useEffect, useRef, useState } from 'react'
import type { RecordSearchHit } from '../api'
import { useI18n } from '../i18n'
import { useApi } from '../workspace'
import { StillIndexing } from './StillIndexing'
import { errorMessage } from './ui'

/**
 * Finds a moment by what was on the screen or was said then. It looks in captures only: nothing else has a place in the timeline, and its
 * window over the other apps may ask for no more (`moment_search` in managed_daemon.rs). The words are not kept.
 */
export function TimelineSearch({go}:{go:(hit:RecordSearchHit)=>void}) {
  const api = useApi(), {t,locale} = useI18n()
  const [open,setOpen] = useState(false), [query,setQuery] = useState('')
  const [found,setFound] = useState<{query:string;hits:RecordSearchHit[];indexing?:number}>(), [chosen,setChosen] = useState('')
  const [busy,setBusy] = useState(false), [failure,setFailure] = useState('')
  const request = useRef<AbortController>(undefined), field = useRef<HTMLInputElement>(null)
  useEffect(()=>()=>request.current?.abort(),[])
  useEffect(()=>{ if (open) field.current?.focus() },[open])
  async function find() {
    const words = query.trim()
    if (!words) return
    request.current?.abort()
    const mine = request.current = new AbortController()
    setBusy(true);setFailure('')
    try {
      const {hits,indexing} = await api.searchRecords(words,{type:'capture'},mine.signal,false)
      // One without a time has no place in the timeline.
      if (!mine.signal.aborted) { setFound({query:words,hits:hits.filter(({at})=>Number.isFinite(Date.parse(at))),indexing});setChosen('') }
    } catch (error) { if (!mine.signal.aborted) { setFound(undefined);setFailure(errorMessage(error)) } }
    finally { if (request.current===mine) setBusy(false) }
  }
  const time = new Intl.DateTimeFormat(locale,{dateStyle:'medium',timeStyle:'short'})
  return <section className="timeline-lookup" data-timeline-search aria-label={t('Find a moment')}>
    <div className="timeline-lookup-bar">
      <button type="button" className="btn" aria-expanded={open} onClick={()=>setOpen(!open)}>{t('Find a moment')}</button>
      {open && <form onSubmit={event=>{event.preventDefault();void find()}}>
        <input ref={field} className="field" type="search" maxLength={1024} aria-label={t('Words that were on the screen or were said')} placeholder={t('Words that were on the screen or were said')} value={query} onChange={event=>setQuery(event.target.value)}/>
        <button type="submit" className="btn" disabled={!query.trim()||busy}>{t('Search')}</button>
      </form>}
    </div>
    {open && (busy||failure||found) && <div className="timeline-lookup-list">
      {busy && <p role="status">{t('Searching…')}</p>}
      {failure && <p role="alert">{failure}</p>}
      {!busy && <StillIndexing count={found?.indexing}/>}
      {!busy && found && !found.hits.length && <p role="status">{t('No capture has “{query}”.',{query:found.query})}</p>}
      {!busy && found?.hits.map(hit=><button type="button" className="timeline-lookup-hit" key={hit.recordId} aria-pressed={chosen===hit.recordId} onClick={()=>{setChosen(hit.recordId);go(hit)}}>
        <strong>{hit.title}</strong><span className="muted">{[time.format(Date.parse(hit.at)),hit.app,hit.spoken&&t('What was said')].filter(Boolean).join(' · ')}</span><span>{hit.excerpt}</span></button>)}
    </div>}
  </section>
}
