import type { HomeSearchInput, HomeSearchIntent, HomeSearchSelection } from '../homeSearchIntent'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { LoaderCircle, Search, Square, X } from 'lucide-react'
import { type LocalSearchSnapshot, type MemorySearchHit, type OneDbRecord, type RecordSearchFilters, type RecordSearchHit, type SavedSearch } from '../api'
import { useApi } from '../workspace'
import { formatDate, useI18n } from '../i18n'
import { BookmarkButton } from './BookmarkButton'
import { MemorySearchHits } from './MemorySearchHits'
import { dialogPart } from './Part'
import { RecordForm, types } from './RecordForm'
import { dateOf, EmptyState, errorMessage, memoryNames, Modal, recordTypes, useAction, type ViewProps } from './ui'

type MemoryResult = {scope:string;instance?:string;hits:MemorySearchHit[];problem?:string;skipped?:boolean}
type Result = {query:string; sessionId?:string; filters?:RecordSearchFilters; hits:RecordSearchHit[]; searchedAt?:string; memory?:MemoryResult; recordProblem?:string}
const none = {type:'',app:'',since:'',until:''}
const chosen = (filters:typeof none) => Object.fromEntries(Object.entries(filters).flatMap(([key,value])=>value.trim()?[[key,value.trim()]]:[])) as RecordSearchFilters

/** The search in a window of its own, which begins with what was typed in the command palette. */
export const SearchWindow = dialogPart(function SearchWindow({words,close,openMemory,...props}:ViewProps & {words:string;close:()=>void;openMemory:(hit:MemorySearchHit,instance:string)=>void}) {
  const {t} = useI18n()
  const {workspaceKey} = props.data
  const intent = useMemo<HomeSearchIntent>(()=>({query:words,workspaceKey,requestId:1}),[words,workspaceKey])
  return <Modal title={t('Search')} close={close}><SearchView {...props} visible intent={intent} openMemory={openMemory}/></Modal>
})

/** Stays mounted, so an answer is still there after a look at another view. */
export function SearchView({data,refresh,visible,openMemory,intent,onHandoff,onOpenTimeline,onSessionChange,onResolvedQuery}:ViewProps & {visible:boolean; intent?:HomeSearchIntent; onHandoff?:(input:HomeSearchInput)=>void; onOpenTimeline?:(input:HomeSearchInput)=>void;onSessionChange?:(input:HomeSearchInput)=>void;onResolvedQuery?:(query:string,requestId:number)=>void; openMemory?:(hit:MemorySearchHit,instance:string)=>void}) {
  const api = useApi()
  const {t,locale} = useI18n()
  const [query,setQuery] = useState('')
  const [filters,setFilters] = useState(none)
  const [searches,setSearches] = useState<SavedSearch[]>([])
  const [result,setResult] = useState<Result>()
  const [busy,setBusy] = useState<'search'|''>('')
  const [failure,setFailure] = useState('')
  const [editing,setEditing] = useState<OneDbRecord>()
  const [selected,setSelected]=useState<HomeSearchSelection>()
  const scroll=useRef(0)
  const content=useRef<HTMLDivElement>(null)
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
    const known = new Set(data.records.map(({id})=>id))
    const missing = (result?.hits??[]).filter(({recordId})=>!known.has(recordId)).map(({recordId})=>recordId)
    if (!missing.length) { setOthers([]); return }
    let live = true
    api.recordsOf(missing.slice(0,200)).then(({records})=>{ if (live) setOthers(records) }).catch(failure=>{ if (live) setFailure(errorMessage(failure)) })
    return ()=>{ live = false }
  },[api,result,data.records])

  const loadSearches = useCallback(async()=>{
    try { setSearches((await api.searches()).searches) } catch (e) { setFailure(errorMessage(e)) }
  },[api])
  useEffect(()=>{ if (visible) void loadSearches() },[visible,loadSearches])
  useEffect(()=>()=>request.current?.abort(),[])
  // No pending or visible memory hit may move to a new connection, revision or workspace.
  useEffect(()=>{
    setPluginConsent('')
    setResult(previous=>previous?.memory && previous.memory.scope!==memoryScope ? {...previous,sessionId:undefined,memory:{scope:'',hits:[]}} : previous)
    if (pendingMemoryScope.current && pendingMemoryScope.current!==memoryScope) {
      request.current?.abort(); request.current=undefined; pendingMemoryScope.current=undefined; setBusy('')
    }
  },[memoryScope])

  function useSnapshot(snapshot:LocalSearchSnapshot,scope:string) {
    if (snapshot.workspaceKey!==data.workspaceKey || liveScope.current!==scope) return
    const own=snapshot.memory.instance===memory?.instance && snapshot.memory.system===data.activeMemorySystem
    setResult({query:snapshot.query,filters:snapshot.filters,sessionId:snapshot.sessionId,hits:snapshot.records,
      recordProblem:snapshot.recordProblem?t('Local search could not read some records.'):undefined,
      memory:{scope,instance:own?snapshot.memory.instance:undefined,hits:own?snapshot.memory.hits:[],skipped:!own||snapshot.memory.skipped,
        problem:snapshot.memory.problem?t('Local search could not read some memory pages.'):undefined}})
  }
  const share = ():HomeSearchInput => ({
    query,filters:chosen(filters),sessionId:result?.sessionId,resultQuery:result?.query,appliedFilters:result?.filters,
    recordIds:result?.hits.map(hit=>hit.recordId),selected,scrollTop:scroll.current,
    memorySources:result?.memory?.scope===memoryScope && result.memory.instance ? result.memory.hits.map(hit=>({system:hit.system,instance:result.memory!.instance!,path:hit.path,line:hit.line})) : []
  })
  useEffect(()=>{onSessionChange?.(share())},[query,filters,result,selected,memoryScope])
  useEffect(()=>{
    const parent=content.current?.closest('.home-local-lookup')
    if (!parent||!visible)return
    const save=()=>{scroll.current=parent.scrollTop;onSessionChange?.(share())}
    parent.addEventListener('scroll',save,{passive:true})
    requestAnimationFrame(()=>{parent.scrollTop=scroll.current})
    return()=>parent.removeEventListener('scroll',save)
  },[visible,query,filters,result,selected,memoryScope])
  const restoreScroll=(top:number|undefined)=>{
    if(typeof top!=='number'||!Number.isFinite(top)||top<0)return
    scroll.current=top
    requestAnimationFrame(()=>{const parent=content.current?.closest('.home-local-lookup'); if(parent)parent.scrollTop=top})
  }
  async function find(raw=query,chosenFilters=filters,allowCustom=true,remember=true) {
    const text = raw.trim()
    if (!text) return
    request.current?.abort()
    const controller = request.current = new AbortController()
    setBusy('search'); setFailure('');setSelected(undefined);restoreScroll(0)
    try {
      pendingMemoryScope.current = memoryScope
      // Built-in local search uses a daemon-owned exact snapshot shared across windows.
      // Only an explicit custom plugin opt-in uses the pre-existing separate guarded path.
      if (!custom || !includeMemory || !allowCustom) {
        const snapshot=await api.createLocalSearch(data.workspaceKey,text,chosen(chosenFilters),controller.signal,memory?.instance,includeMemory&&!custom)
        if(request.current!==controller||controller.signal.aborted||liveScope.current!==memoryScope)return
        useSnapshot(snapshot,memoryScope)
        if(remember)await api.rememberLocalSearch(data.workspaceKey,snapshot.sessionId,controller.signal)
        if(request.current===controller&&!controller.signal.aborted)await loadSearches()
        return
      }
      const [records,pages] = await Promise.allSettled([
        api.searchRecords(text,chosen(chosenFilters),controller.signal),
        includeMemory && (allowCustom||!custom) ? api.search(text,controller.signal,memory!.instance!) : Promise.resolve([] as MemorySearchHit[]),
      ])
      if (request.current!==controller || controller.signal.aborted || liveScope.current!==memoryScope) return
      const memoryResult:MemoryResult = {
        scope:memoryScope,instance:memory?.instance,
        hits:pages.status==='fulfilled' ? pages.value.filter(hit=>hit.system===data.activeMemorySystem) : [],
        problem:pages.status==='rejected'?errorMessage(pages.reason):undefined,skipped:!(includeMemory&&(allowCustom||!custom)),
      }
      setResult({query:text,filters:chosen(chosenFilters),hits:records.status==='fulfilled'?records.value.hits:[],memory:memoryResult,
        recordProblem:records.status==='rejected'?errorMessage(records.reason):undefined})
      if (pages.status==='rejected' && pages.reason?.status===409) void refresh()
      if (request.current===controller && !controller.signal.aborted) await loadSearches()
    } catch (e) {
      if (request.current===controller && !controller.signal.aborted) setFailure(errorMessage(e))
    } finally {
      if (request.current===controller) { setBusy(''); pendingMemoryScope.current=undefined }
    }
  }
  const handled=useRef(0)
  useEffect(()=>{
    if (!visible || !intent || intent.workspaceKey!==data.workspaceKey || handled.current===intent.requestId) return
    handled.current=intent.requestId
    const next={...none,...intent.filters}
    setQuery(intent.draftQuery??intent.query);setFilters(next);setSelected(intent.selected)
    if(intent.sessionId) {
      // Opening another surface must revalidate the shared exact result, not create another query.
      request.current?.abort()
      const controller=request.current=new AbortController()
      const scope=memoryScope
      pendingMemoryScope.current=scope;setBusy('search');setFailure('')
      api.localSearchSession(data.workspaceKey,intent.sessionId,controller.signal).then(snapshot=>{
        if(request.current!==controller||controller.signal.aborted||liveScope.current!==scope)return
        useSnapshot(snapshot,scope);if(!intent.query.trim()){setQuery(intent.draftQuery??snapshot.query);setFilters({...none,...(intent.filters??snapshot.filters)});onResolvedQuery?.(snapshot.query,intent.requestId)}restoreScroll(intent.scrollTop)
      }).catch(failure=>{
        if(request.current!==controller||controller.signal.aborted)return
        setResult(undefined);setFailure(errorMessage(failure))
      }).finally(()=>{if(request.current===controller){setBusy('');pendingMemoryScope.current=undefined}})
      return
    }
    // A current local result already shown can continue without writing duplicate search history.
    if (result?.query===intent.query && JSON.stringify(result.filters??{})===JSON.stringify(chosen(next)) && (!result.memory || result.memory.scope===memoryScope)) { restoreScroll(intent.scrollTop);return }
    void find(intent.query,next,false,false)

  },[intent,visible,data.workspaceKey])
  function stop() { request.current?.abort(); request.current=undefined; pendingMemoryScope.current=undefined; setBusy('') }
  async function reopen(search:SavedSearch) {
    stop(); setFailure('')
    const controller = request.current = new AbortController()
    try {
      const {hits} = await api.reopenSearch(search.id)
      if (request.current!==controller || controller.signal.aborted) return
      setQuery(search.query); setFilters({...none,...search.filters}); setResult({query:search.query,filters:search.filters,hits,searchedAt:search.searchedAt})
    } catch (e) { if(request.current===controller && !controller.signal.aborted) setFailure(errorMessage(e)) }
  }
  const forget = (key?:string) => run('forget',async()=>{ await api.forgetSearches(key); await loadSearches() })

  const list = (hits:RecordSearchHit[]) => <ol className="search-hits">{hits.map(hit=>{
    const record = data.records.find(item=>item.id===hit.recordId) ?? others.find(item=>item.id===hit.recordId)
    return <li key={hit.recordId} className="card" tabIndex={-1}>
      <div className="flex items-start gap-2">
        <button className="flex-1 text-left font-medium hover:text-accent break-words" disabled={!record} data-selected={selected?.kind==='record'&&selected.id===hit.recordId||undefined} onFocus={()=>setSelected({kind:'record',id:hit.recordId})} onClick={()=>{setSelected({kind:'record',id:hit.recordId});setEditing(record)}}>{hit.title}</button>
        {record && <BookmarkButton record={record} busy={!!changing} run={run}/>}
      </div>
      <p className="muted">{[t(recordTypes[hit.type]),hit.app,day(hit.at),hit.repeats&&t('Repeats')].filter(Boolean).join(' · ')}</p>
      {hit.excerpt && <p className="mt-2 break-words">{hit.excerpt}</p>}
    </li>
  })}</ol>
  const bookmarks = data.records.filter(record=>record.bookmarkedAt).sort((a,b)=>b.bookmarkedAt!.localeCompare(a.bookmarkedAt!))

  return <div ref={content} className="home-lookup-content" hidden={!visible}>
    <form className="card space-y-3" onSubmit={e=>{e.preventDefault();void find()}}>
      <div className="flex flex-wrap gap-2">
        <input data-record-search className="field flex-1 min-w-52" type="search" aria-label={t('Search records and memory')} placeholder={t('Search records and memory')} value={query} onChange={e=>setQuery(e.target.value)}/>
        <button className="btn" disabled={!!busy||!query.trim()}><Search/>{t('Search')}</button>
        {busy && <button type="button" className="btn" onClick={stop}><Square/>{t('Stop')}</button>}
      </div>
      <details className="home-lookup-filters"><summary>{t('Record filters')}</summary><p className="muted">{t('These filters apply to records only.')}</p>
      <fieldset className="search-filters" disabled={!!busy}>
        <label>{t('Type')}<select className="field" value={filters.type} onChange={e=>setFilters({...filters,type:e.target.value})}>
          <option value="">{t('All types')}</option>{types.map(type=><option key={type} value={type}>{t(recordTypes[type])}</option>)}
        </select></label>
        <label>{t('App')}<input className="field" value={filters.app} onChange={e=>setFilters({...filters,app:e.target.value})}/></label>
        <label>{t('From')}<input className="field" type="date" value={filters.since.slice(0,10)} onChange={e=>setFilters({...filters,since:e.target.value})}/></label>
        <label>{t('To')}<input className="field" type="date" value={filters.until.slice(0,10)} onChange={e=>setFilters({...filters,until:e.target.value})}/></label>
        </fieldset></details>
        {custom && memoryReady && <label className="flex items-start gap-2">
          <input type="checkbox" checked={pluginConsent===memoryScope} disabled={!!busy} onChange={e=>setPluginConsent(e.target.checked?memoryScope:'')}/>
          <span>{t('Also search {name} (runs its plugin code; it may use the network).',{name:memoryName})}</span>
        </label>}
        <p className="muted">{t('Find records and the active built-in memory locally. Ask questions in Home chat.')}{data.incognito?.session && <> {t('Solum is incognito, so this search is not kept.')}</>}</p>
    </form>
    {(failure||error) && <p role="alert">{failure||error}</p>}
    {busy && <p role="status" className="muted flex items-center gap-2"><LoaderCircle className="animate-spin"/>{t('Searching…')}</p>}
    {result ? <section className="space-y-3" aria-label={t('Results')}>
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="flex-1 break-words">{result.query}</h2>
        {onHandoff && <button type="button" className="btn" onClick={()=>{const parent=content.current?.closest('.home-local-lookup');if(parent)scroll.current=parent.scrollTop;onHandoff({...share(),query:result.query,filters:result.filters})}}>{t('Continue in Home chat')}</button>}
        {onOpenTimeline&&result.sessionId&&<button type="button" className="btn" onClick={()=>{const parent=content.current?.closest('.home-local-lookup');if(parent)scroll.current=parent.scrollTop;onOpenTimeline(share())}}>{t('Open in Timeline')}</button>}
        <button className="btn" onClick={()=>{stop();setResult(undefined)}}><X/>{t('Close results')}</button>
      </div>
      {result.searchedAt && <p className="muted">{t('What this search found on {date}. Search again for newer records.',{date:day(result.searchedAt)})}</p>}
      {result.memory && <h3>{t('Records')}</h3>}
      {result.recordProblem ? <p role="alert">{result.recordProblem}</p> : result.hits.length ? list(result.hits)
        : <EmptyState icon={<Search/>} title={t('No matching records')} description={t('Try other words, or fewer filters.')}/>}
      {result.memory && <section className="space-y-2" aria-label={t('Memory')}>
        <h3>{t('Memory')} · {memoryName}</h3>
        {result.memory.scope!==memoryScope ? <p className="muted">{t('The active memory changed. Search again for current pages.')}</p>
          : result.memory.problem ? <p role="alert">{result.memory.problem}</p>
          : result.memory.skipped ? <p className="muted">{t('Memory was not searched. Check the active memory and search again.')}</p>
          : result.memory.hits.length ? <MemorySearchHits hits={result.memory.hits} selected={selected?.kind==='memory'&&selected.instance===result.memory.instance?selected:undefined} onSelect={hit=>{if(result.memory!.instance)setSelected({kind:'memory',instance:result.memory!.instance,path:hit.path,line:hit.line})}} open={hit=>{
            if (liveScope.current===result.memory!.scope && result.memory!.instance) {setSelected({kind:'memory',instance:result.memory!.instance,path:hit.path,line:hit.line});openMemory?.(hit,result.memory!.instance)}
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
        {bookmarks.length ? <ul>{bookmarks.map(record=><li key={record.id} className="flex items-center gap-2 py-1">
          <button className="flex-1 min-w-0 text-left break-words hover:text-accent" onClick={()=>setEditing(record)}>{record.title}<span className="block muted">{t(recordTypes[record.type])}</span></button>
          <BookmarkButton record={record} busy={!!changing} run={run}/>
        </li>)}</ul> : <p className="muted">{t('Mark a record with the star to find it here. Bookmarked captures are never deleted on their own.')}</p>}
      </section>
    </div>}
    {editing && <RecordForm key={editing.id} record={editing} records={data.records} flagDirectives={data.settings.privacy.flagSuspiciousDirectives} open={setEditing} refresh={refresh} close={()=>setEditing(undefined)}/>}
  </div>
}
