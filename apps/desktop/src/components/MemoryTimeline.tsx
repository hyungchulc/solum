import { useEffect, useState, type UIEvent } from 'react'
import { RefreshCw } from 'lucide-react'
import { plainLine } from '../../../../packages/core/src/markdown'
import { type MemoryAdapterStatus, type RecentMemory } from '../api'
import { useApi } from '../workspace'
import { useI18n } from '../i18n'
import { MenuButton } from './MenuButton'
import { dayKey, errorMessage, weekdayDate } from './ui'
import { authorName, authorNames } from './memoryLayers'

const PART = 50, AHEAD = 600

/** What an entry says, without the day that it stands under. */
function saidOn(day:string,excerpt:string):string {
  const said = plainLine(excerpt)
  return said.startsWith(day)&&said.slice(day.length).replace(/^[\s:.,–—-]+/,'')||said
}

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
export function MemoryTimeline({memory,days,refresh,current,words,open}:{
  memory:MemoryAdapterStatus; days:number; refresh:()=>Promise<void>
  /** The page that is open, and the entry of it that somebody came by. */
  current?:string; words?:string
  /** With the words of the entry, so that they can be found on the page. */
  open:(path:string,words:string)=>void
}) {
  const api = useApi()
  const {t,locale} = useI18n()
  const {kind,instance='',currentRevision} = memory
  const [asked,setAsked] = useState(0)
  /** Everybody while it is undefined. '' is what nobody is known to have written. */
  const [author,setAuthor] = useState<string>()
  const today = useToday()
  const scope = JSON.stringify([kind,instance,currentRevision,days,today,asked,author])
  /** Belongs to one scope. Under another one, nothing of it is shown. */
  const [answer,setAnswer] = useState<{scope:string;found?:RecentMemory;error?:string}>()
  const [part,setPart] = useState({scope,count:PART})
  useEffect(()=>{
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
    // eslint-disable-next-line react-hooks/exhaustive-deps
  },[scope])
  const {found,error} = answer?.scope===scope ? answer : {}
  const count = part.scope===scope ? part.count : PART
  /** Those of the last answer stay while the next one is on its way. */
  const authors = [...new Set([...answer?.found?.authors??[],...author===undefined ? [] : [author]])].sort()
  const entries = found?.entries.slice(0,count) ?? []
  const nameOf = (author?:string) => author===undefined ? t('Everybody') : authorName(author,t)
  const more = ({currentTarget:{scrollHeight,scrollTop,clientHeight}}:UIEvent) => { if (found&&count<found.entries.length&&scrollHeight-scrollTop-clientHeight<AHEAD) setPart({scope,count:count+PART}) }
  return <>
    <div className="memory-side-head memory-dates-head">
      <span className="muted" title={t('How many days it goes back is in Settings, Memory.')}>{t('The last {days} days',{days})}</span>
      {(authors.length>1||author!==undefined)&&<MenuButton label={t('Written by')} value={nameOf(author)} onChoose={id=>setAuthor(id?id.slice(3):undefined)}
        entries={[undefined,...authors].map(name=>({id:name===undefined?'':'by '+name,label:nameOf(name),checked:name===author}))}/>}
      <button type="button" className="icon" aria-label={t('Read again')} title={t('Read again')} disabled={!found&&!error} onClick={()=>setAsked(asked+1)}><RefreshCw/></button>
    </div>
    <div className="memory-list" onScroll={more} aria-busy={!found&&!error}>
      {error && <p role="alert">{error}</p>}
      {found?.changed && <p className="muted">{t('The memory changed while it was read. Read it again to be sure.')}</p>}
      {found?.incomplete && <p className="muted">{t('The memory gave too much or took too long, so some of these days can be missing.')}</p>}
      {!found && !error && <p className="muted" role="status">{t('Loading…')}</p>}
      {found && !entries.length && !found.incomplete && <p className="muted">{t(author===undefined ? 'No page has a date from these days.' : 'Nothing with a date from these days is by this author.')}</p>}
      {[...new Set(entries.map(({date})=>date))].map(date=><section key={date}>
        <h3>{weekdayDate(date,locale)}</h3>
        <ul>{entries.filter(entry=>entry.date===date).map(({path,title,excerpt,authors:by},index)=>{
          // The note of this day is called like the line above.
          const name = title!==date&&title, said = <span className="memory-row-said">{saidOn(date,excerpt)}</span>
          return <li key={index}><button type="button" className="memory-row" aria-label={name||saidOn(date,excerpt)} aria-description={name?saidOn(date,excerpt):undefined} aria-current={path===current&&(words??excerpt)===excerpt?'page':undefined} onClick={()=>open(path,excerpt)}>
            {name?<strong>{name}</strong>:said}<span className="memory-row-when">{authors.length>1&&authorNames(by,t)}</span>{name&&said}
          </button></li>
        })}</ul>
      </section>)}
      {found?.truncated && count>=found.entries.length && <p className="muted">{t(found.incomplete?'Only {count} are shown. There are more in these days.':'These are the newest {count}. There are older ones in these days.',{count:found.entries.length})}</p>}
    </div>
  </>
}
