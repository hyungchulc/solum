import { useCallback, useEffect, useRef, useState } from 'react'
import { ChevronLeft, LoaderCircle, Search, Square, X } from 'lucide-react'
import { type LocalSearchSnapshot, type MemorySearchHit, type OneDbRecord, type RecordSearchFilters, type RecordSearchHit, type SavedSearch } from '../api'
import { useApi } from '../workspace'
import { formatDate, useI18n } from '../i18n'
import { BookmarkButton } from './BookmarkButton'
import { MemorySearchHits } from './MemorySearchHits'
import { RecordForm, types } from './RecordForm'
import { StillIndexing } from './StillIndexing'
import { MEANING_PROBLEMS } from './meaningProblem'
import type { MeaningProblem } from '../../../../packages/core/src/memory/meaningOptions'
import { dateOf, EmptyState, errorMessage, memoryNames, recordTypes, useAction, type ViewProps } from './ui'
import { ExampleBadge, isExample } from './Examples'

type MemoryResult = {scope:string;instance?:string;hits:MemorySearchHit[];problem?:string;skipped?:boolean}
type Result = {query:string; filters?:RecordSearchFilters; hits:RecordSearchHit[]; searchedAt?:string; memory?:MemoryResult; recordProblem?:string; indexing?:number; meaningProblem?:MeaningProblem}
const none = {type:'',app:'',since:'',until:''}
const chosen = (filters:typeof none) => Object.fromEntries(Object.entries(filters).flatMap(([key,value])=>value.trim()?[[key,value.trim()]]:[])) as RecordSearchFilters

/** The most that solumd gives for one search. */
const MOST = 50
/** Words from the command palette, a new object each time. Without words the page opens as it was left. */
export type SearchWords = {query:string}

/**
 * Everything that the command palette has only the first of, with the searches of before. It asks no model, and has no place in the
 * sidebar, because nobody needs it to ask something. Stays mounted, so the results are still there after a look at one of them.
 */
export function SearchView({data,refresh,visible,words,back,openMemory,openCapture}:ViewProps & {visible:boolean; words?:SearchWords; back?:()=>void; openMemory?:(hit:MemorySearchHit,instance:string)=>void; openCapture?:(hit:RecordSearchHit)=>void}) {
  const api = useApi()
  const {t,locale} = useI18n()
  const [query,setQuery] = useState('')
  const [filters,setFilters] = useState(none)
  const [searches,setSearches] = useState<SavedSearch[]>([])
  const [result,setResult] = useState<Result>()
  const [busy,setBusy] = useState<'search'|''>('')
  const [failure,setFailure] = useState('')
  const [filtering,setFiltering] = useState(false)
  const [editing,setEditing] = useState<OneDbRecord>()
  const field = useRef<HTMLInputElement>(null)
  const memory = data.memoryStatuses.find(status=>status.kind===data.activeMemorySystem)
  const memoryScope = JSON.stringify([data.workspaceKey,data.activeMemorySystem,memory?.instance,memory?.rootDir,memory?.currentRevision,memory?.unavailableDir,memory?.problem])
  const liveScope = useRef(memoryScope)
  liveScope.current = memoryScope
  const [pluginConsent,setPluginConsent] = useState('')
  const custom = data.activeMemorySystem.startsWith('custom:')
  const memoryReady = !!memory?.instance && !memory.unavailableDir && !memory.problem
  const includeMemory = memoryReady && (!custom || pluginConsent===memoryScope)
  const memoryName = memory?.name ?? memoryNames[data.activeMemorySystem]
  const request = useRef<AbortController>(undefined)
  const pendingMemoryScope = useRef<string>(undefined)
  const {run,busy:changing,error} = useAction(refresh)
  const day = (value:string) => formatDate(locale,dateOf(value))

  // An older capture that was found is not among the records that the app holds. It is asked for again when those are.
  const [others,setOthers] = useState<OneDbRecord[]>([])
  useEffect(()=>{
    if (!visible) return
    const known = new Set(data.records.map(({id})=>id))
    const missing = (result?.hits??[]).filter(({recordId})=>!known.has(recordId)).map(({recordId})=>recordId)
    if (!missing.length) { setOthers([]); return }
    let live = true
    api.recordsOf(missing.slice(0,200)).then(({records})=>{ if (live) setOthers(records) }).catch(failure=>{ if (live) setFailure(errorMessage(failure)) })
    return ()=>{ live = false }
  },[api,result,data.records,visible])

  const loadSearches = useCallback(async()=>{
    try { setSearches((await api.searches()).searches) } catch (e) { setFailure(errorMessage(e)) }
  },[api])
  useEffect(()=>{ if (visible) void loadSearches() },[visible,loadSearches])
  useEffect(()=>()=>request.current?.abort(),[])
  // No pending or visible memory hit may move to a new connection, revision or workspace.
  useEffect(()=>{
    setPluginConsent('')
    setResult(previous=>previous?.memory && previous.memory.scope!==memoryScope ? {...previous,memory:{scope:'',hits:[]}} : previous)
    if (pendingMemoryScope.current && pendingMemoryScope.current!==memoryScope) {
      request.current?.abort(); request.current=undefined; pendingMemoryScope.current=undefined; setBusy('')
      setFailure(t('The active memory changed. Search again for current pages.'))
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  },[memoryScope])

  function useSnapshot(snapshot:LocalSearchSnapshot,scope:string) {
    if (snapshot.workspaceKey!==data.workspaceKey || liveScope.current!==scope) return
    const own=snapshot.memory.instance===memory?.instance && snapshot.memory.system===data.activeMemorySystem
    // Moments are a group of their own (issue 957), apart from the records of One DB.
    setResult({query:snapshot.query,filters:snapshot.filters,hits:[...snapshot.records,...snapshot.moments??[]],indexing:snapshot.indexing,meaningProblem:snapshot.meaningProblem,
      recordProblem:snapshot.recordProblem?t('Local search could not read some records.'):undefined,
      memory:{scope,instance:own?snapshot.memory.instance:undefined,hits:own?snapshot.memory.hits:[],skipped:!own||snapshot.memory.skipped,
        problem:snapshot.memory.problem?t('Local search could not read some memory pages.'):undefined}})
  }
  async function find(raw=query,chosenFilters=filters) {
    const text = raw.trim()
    if (!text) return
    request.current?.abort()
    const controller = request.current = new AbortController()
    setBusy('search'); setFailure('')
    try {
      pendingMemoryScope.current = memoryScope
      // solumd searches records and a memory of its own together, and refuses when one of them changes meanwhile. A plugin is asked only with a yes.
      if (!custom || !includeMemory) {
        const snapshot=await api.createLocalSearch(data.workspaceKey,text,chosen(chosenFilters),controller.signal,memory?.instance,includeMemory&&!custom)
        if(request.current!==controller||controller.signal.aborted||liveScope.current!==memoryScope)return
        useSnapshot(snapshot,memoryScope)
        await api.rememberLocalSearch(data.workspaceKey,snapshot.sessionId,controller.signal)
        if(request.current===controller&&!controller.signal.aborted)await loadSearches()
        return
      }
      const typed=chosen(chosenFilters)
      // One DB records and the moments of the Timeline are asked for apart, so that many moments push no record out (issue 957).
      const momentFilters=typed.type&&typed.type!=='capture'?undefined:{...typed,type:'capture' as const}
      const noMoments:ReturnType<typeof api.searchRecords>=Promise.resolve({hits:[]})
      const [records,pages,moments] = await Promise.allSettled([
        api.searchRecords(text,{...typed,captures:false},controller.signal),
        api.search(text,controller.signal,memory!.instance!),
        momentFilters?api.searchRecords(text,momentFilters,controller.signal):noMoments,
      ])
      if (request.current!==controller || controller.signal.aborted || liveScope.current!==memoryScope) return
      const memoryResult:MemoryResult = {
        scope:memoryScope,instance:memory?.instance,
        hits:pages.status==='fulfilled' ? pages.value.filter(hit=>hit.system===data.activeMemorySystem) : [],
        problem:pages.status==='rejected'?errorMessage(pages.reason):undefined,
      }
      const recordHits=records.status==='fulfilled'?records.value.hits.filter(hit=>hit.type!=='capture'):[]
      const momentHits=moments.status==='fulfilled'?moments.value.hits.filter(hit=>hit.type==='capture'):[]
      setResult({query:text,filters:typed,hits:[...recordHits,...momentHits],indexing:(records.status==='fulfilled'?records.value.indexing:undefined)??(moments.status==='fulfilled'?moments.value.indexing:undefined),memory:memoryResult,
        meaningProblem:(records.status==='fulfilled'?records.value.meaningProblem:undefined)??(moments.status==='fulfilled'?moments.value.meaningProblem:undefined),
        recordProblem:records.status==='rejected'?errorMessage(records.reason):moments.status==='rejected'?errorMessage(moments.reason):undefined})
      if (pages.status==='rejected' && pages.reason?.status===409) void refresh()
      if (request.current===controller && !controller.signal.aborted) await loadSearches()
    } catch (e) {
      if (request.current===controller && !controller.signal.aborted) setFailure(errorMessage(e))
    } finally {
      if (request.current===controller) { setBusy(''); pendingMemoryScope.current=undefined }
    }
  }
  const taken = useRef<SearchWords>(undefined)
  useEffect(()=>{
    if (!visible || !words || taken.current===words) return
    taken.current = words
    // The palette is still over the page.
    if (!words.query) { requestAnimationFrame(()=>field.current?.focus()); return }
    setQuery(words.query); setFilters(none)
    void find(words.query,none)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  },[words,visible])
  // What was looked for in incognito goes with it.
  const session = data.incognito?.session?.id, before = useRef(session)
  useEffect(()=>{
    if (before.current && before.current!==session) { stop(); setQuery(''); setFilters(none); setResult(undefined) }
    before.current = session
    // eslint-disable-next-line react-hooks/exhaustive-deps
  },[session])
  function stop() { request.current?.abort(); request.current=undefined; pendingMemoryScope.current=undefined; setBusy('') }
  async function reopen(search:SavedSearch) {
    stop(); setFailure('')
    const controller = request.current = new AbortController()
    try {
      const {hits} = await api.reopenSearch(search.id)
      if (request.current!==controller || controller.signal.aborted) return
      const {type='',app='',since='',until=''} = search.filters
      setQuery(search.query); setFilters({type,app,since,until}); setFiltering(!!(type||app||since||until)); setResult({query:search.query,filters:search.filters,hits,searchedAt:search.searchedAt})
    } catch (e) { if(request.current===controller && !controller.signal.aborted) setFailure(errorMessage(e)) }
  }
  const forget = (key?:string) => run('forget',async()=>{ await api.forgetSearches(key); await loadSearches() })

  const list = (hits:RecordSearchHit[]) => <ol className="search-hits">{hits.map(hit=>{
    const record = data.records.find(item=>item.id===hit.recordId) ?? others.find(item=>item.id===hit.recordId)
    return <li key={hit.recordId} className="card" tabIndex={-1}>
      <div className="flex items-start gap-2">
        <button className="flex-1 text-left font-medium hover:text-accent break-words" disabled={!record} onClick={()=>setEditing(record)}>{hit.title}</button>
        {record && <BookmarkButton record={record} busy={!!changing} run={run}/>}
      </div>
      <p className="muted flex flex-wrap items-center gap-1.5">{[t(recordTypes[hit.type]),hit.app,day(hit.at),hit.repeats&&t('Repeats')].filter(Boolean).join(' · ')}{record && isExample(record) && <ExampleBadge/>}</p>
      {hit.excerpt && <p className="mt-2 break-words">{hit.excerpt}</p>}
    </li>
  })}</ol>
  /** A moment a record is linked to opens at its place in the Timeline, not in a form of One DB (issue 957). */
  const openEditing=(next:OneDbRecord)=>{
    if(next.type!=='capture'){ setEditing(next); return }
    if(openCapture){ setEditing(undefined); openCapture({recordId:next.id,type:'capture',title:next.title,at:next.startAt??next.createdAt,excerpt:'',inText:false,score:0}) }
  }
  /** A moment opens at its place in the Timeline; there is no record of it in One DB (issue 957). */
  const momentList = (hits:RecordSearchHit[]) => <ol className="search-hits">{hits.map(hit=>{
    const record = data.records.find(item=>item.id===hit.recordId) ?? others.find(item=>item.id===hit.recordId)
    const open = openCapture ? () => openCapture(hit) : undefined
    return <li key={hit.recordId} className="card" tabIndex={-1}>
      <div className="flex items-start gap-2">
        <button className="flex-1 text-left font-medium hover:text-accent break-words" disabled={!open} onClick={open}>{hit.title}</button>
        {open && <button className="btn" onClick={open}>{t('Open in Timeline')}</button>}
        {record && <BookmarkButton record={record} busy={!!changing} run={run}/>}
      </div>
      <p className="muted">{[hit.app,hit.spoken&&t('What was said'),day(hit.at)].filter(Boolean).join(' · ')}</p>
      {hit.excerpt && <p className="mt-2 break-words">{hit.excerpt}</p>}
    </li>
  })}</ol>
  const bookmarks = data.records.filter(record=>record.bookmarkedAt).sort((a,b)=>b.bookmarkedAt!.localeCompare(a.bookmarkedAt!))
  /** A starred moment goes to the Timeline, as the other stars go to their record. */
  const openBookmark = (record:OneDbRecord) => record.type!=='capture' ? ()=>setEditing(record)
    : openCapture ? ()=>openCapture({recordId:record.id,type:'capture',title:record.title,at:record.startAt??record.createdAt,excerpt:'',inText:false,score:0}) : undefined

  return <div className="page space-y-3" hidden={!visible}>
    {back && <button className="btn" onClick={back}><ChevronLeft/>{t('Back')}</button>}
    <form className="card space-y-3" onSubmit={e=>{e.preventDefault();void find()}}>
      <div className="flex flex-wrap gap-2">
        <input ref={field} className="field flex-1 min-w-52" type="search" maxLength={1024} aria-label={t('Search records and memory')} placeholder={t('Search records and memory')} value={query} onChange={e=>setQuery(e.target.value)}/>
        <button className="btn" disabled={!!busy||!query.trim()}><Search/>{t('Search')}</button>
        {busy && <button type="button" className="btn" onClick={stop}><Square/>{t('Stop')}</button>}
      </div>
      <details open={filtering} onToggle={event=>setFiltering(event.currentTarget.open)}><summary>{t('Record filters')}</summary><p className="muted">{t('These filters apply to records only.')}</p>
      <fieldset className="search-filters" disabled={!!busy}>
        <label>{t('Type')}<select className="field" value={filters.type} onChange={e=>setFilters({...filters,type:e.target.value})}>
          <option value="">{t('All types')}</option>{types.map(type=><option key={type} value={type}>{t(recordTypes[type])}</option>)}
        </select></label>
        <label>{t('App')}<input className="field" maxLength={256} value={filters.app} onChange={e=>setFilters({...filters,app:e.target.value})}/></label>
        <label>{t('From')}<input className="field" type="date" value={filters.since.slice(0,10)} onChange={e=>setFilters({...filters,since:e.target.value})}/></label>
        <label>{t('To')}<input className="field" type="date" value={filters.until.slice(0,10)} onChange={e=>setFilters({...filters,until:e.target.value})}/></label>
        </fieldset></details>
        {custom && memoryReady && <label className="flex items-start gap-2">
          <input type="checkbox" checked={pluginConsent===memoryScope} disabled={!!busy} onChange={e=>setPluginConsent(e.target.checked?memoryScope:'')}/>
          <span>{t('Also search {name} (runs its plugin code; it may use the network).',{name:memoryName})}</span>
        </label>}
        <p className="muted">{t('Find records and the active built-in memory locally. Ask questions in Home chat.')}{data.settings.memory.openaiEmbedding && <> {t('Search by meaning is on, so your search text goes to OpenAI as you agreed under Settings → Memory.')}</>}{data.incognito?.session && <> {t('Solum is incognito, so this search is not kept.')}</>}</p>
        {result?.meaningProblem && <p className="muted" role="status">{t(MEANING_PROBLEMS[result.meaningProblem])}</p>}
    </form>
    {(failure||error) && <p role="alert">{failure||error}</p>}
    {busy && <p role="status" className="muted flex items-center gap-2"><LoaderCircle className="animate-spin"/>{t('Searching…')}</p>}
    {result ? <section className="space-y-3" aria-label={t('Results')}>
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="flex-1 break-words">{result.query}</h2>
        <button className="btn" onClick={()=>{stop();setResult(undefined)}}><X/>{t('Close results')}</button>
      </div>
      {result.searchedAt && <p className="muted">{t('What this search found on {date}. Search again for newer records.',{date:day(result.searchedAt)})} {t('Memory pages are not kept with a search.')}</p>}
      {result.memory && <h3>{t('Records')}</h3>}
      <StillIndexing count={result.indexing} again={()=>void find(result.query,{...none,...result.filters})}/>
      {result.recordProblem ? <p role="alert">{result.recordProblem}</p> : (()=>{
        const records=result.hits.filter(hit=>hit.type!=='capture'), moments=result.hits.filter(hit=>hit.type==='capture')
        return <>
          {records.length ? list(records) : !moments.length && <EmptyState icon={<Search/>} title={t('No matching records')} description={t('Try other words, or fewer filters.')}/>}
          {records.length>=MOST && <p className="muted">{t('Only the best {count} records are shown. More words or filters find fewer and better ones.',{count:MOST})}</p>}
          {!!moments.length && <section className="space-y-2" aria-label={t('Moments')}>
            <h3>{t('Moments')}</h3>
            {momentList(moments)}
          </section>}
        </>
      })()}
      {result.memory && <section className="space-y-2" aria-label={t('Memory')}>
        <h3>{t('Memory')} · {memoryName}</h3>
        {result.memory.scope!==memoryScope ? <p className="muted">{t('The active memory changed. Search again for current pages.')}</p>
          : result.memory.problem ? <p role="alert">{result.memory.problem}</p>
          : result.memory.skipped ? <p className="muted">{t('Memory was not searched. Check the active memory and search again.')}</p>
          : result.memory.hits.length ? <MemorySearchHits hits={result.memory.hits} open={hit=>{
            if (liveScope.current===result.memory!.scope && result.memory!.instance) openMemory?.(hit,result.memory!.instance)
          }}/> : <p className="muted">{t('No matching pages.')}</p>}
      </section>}
    </section> : <div className="grid gap-4 lg:grid-cols-2">
      <section className="card space-y-3">
        <div className="flex items-center gap-2"><h2 className="flex-1">{t('Recent searches')}</h2>
          {!!searches.length && <button className="btn" disabled={!!changing} onClick={()=>void forget()}>{t('Forget all')}</button>}</div>
        {searches.length ? <ul>{searches.map(search=><li key={search.id} className="flex items-center gap-2 py-1">
          <button className="flex-1 min-w-0 text-left break-words hover:text-accent" onClick={()=>void reopen(search)}>{search.query}
            <span className="block muted">{day(search.searchedAt)} · {t('Records: {count}',{count:search.hitCount})}</span></button>
          <button className="icon" aria-label={t('Forget {query}',{query:search.query})} disabled={!!changing} onClick={()=>void forget(search.id)}><X/></button>
        </li>)}</ul> : <p className="muted">{t('Your searches and questions are kept here, on this computer.')}</p>}
      </section>
      <section className="card space-y-3"><h2>{t('Bookmarks')}</h2>
        {bookmarks.length ? <ul>{bookmarks.map(record=>{const open=openBookmark(record); return <li key={record.id} className="flex items-center gap-2 py-1">
          <button className="flex-1 min-w-0 text-left break-words hover:text-accent" disabled={!open} onClick={open}>{record.title}{isExample(record) && <ExampleBadge/>}<span className="block muted">{record.type==='capture'?t('Moments'):t(recordTypes[record.type])}</span></button>
          <BookmarkButton record={record} busy={!!changing} run={run}/>
        </li>})}</ul> : <p className="muted">{t('Mark a record with the star to find it here. Bookmarked captures are never deleted on their own.')}</p>}
      </section>
    </div>}
    {editing && <RecordForm key={editing.id} record={editing} records={data.records} flagDirectives={data.settings.privacy.flagSuspiciousDirectives} open={openEditing} refresh={refresh} close={()=>setEditing(undefined)}/>}
  </div>
}
