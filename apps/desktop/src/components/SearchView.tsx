import { Fragment, useCallback, useEffect, useRef, useState } from 'react'
import { LoaderCircle, Search, Sparkles, Square, X } from 'lucide-react'
import { type MemorySearchHit, type OneDbRecord, type RecordAnswer, type RecordSearchFilters, type RecordSearchHit, type SavedSearch } from '../api'
import { useApi } from '../workspace'
import { formatDate, useI18n } from '../i18n'
import { said } from '../i18n/said'
import { PICK_TEXTS } from '../../../../packages/core/src/texts'
import { BookmarkButton } from './BookmarkButton'
import { RulesUsed } from './RulesUsed'
import { MemorySearchHits } from './MemorySearchHits'
import { ModelPicker, OnDeviceSwitch } from './ModelPicker'
import { RecordForm, types } from './RecordForm'
import { dateOf, EmptyState, errorMessage, memoryNames, recordTypes, useAction, type ViewProps } from './ui'

type MemoryResult = {scope:string;instance?:string;hits:MemorySearchHit[];problem?:string;skipped?:boolean}
type Result = {query:string; hits:RecordSearchHit[]; answer?:RecordAnswer; searchedAt?:string; memory?:MemoryResult; recordProblem?:string}
const none = {type:'',app:'',since:'',until:''}
const chosen = (filters:typeof none) => Object.fromEntries(Object.entries(filters).flatMap(([key,value])=>value.trim()?[[key,value.trim()]]:[])) as RecordSearchFilters

/** Stays mounted, so an answer is still there after a look at another view. */
export function SearchView({data,refresh,visible,defaultModel,openMemory}:ViewProps & {visible:boolean; defaultModel:string; openMemory?:(hit:MemorySearchHit,instance:string)=>void}) {
  const api = useApi()
  const {t,locale} = useI18n()
  const [query,setQuery] = useState('')
  const [filters,setFilters] = useState(none)
  const [picked,setPicked] = useState('')
  const [onDevice,setOnDevice] = useState(false)
  const [searches,setSearches] = useState<SavedSearch[]>([])
  const [result,setResult] = useState<Result>()
  const [busy,setBusy] = useState<'search'|'ask'|''>('')
  const [failure,setFailure] = useState('')
  const [editing,setEditing] = useState<OneDbRecord>()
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
    const missing = [...(result?.hits??[]),...(result?.answer?.suggestions??[])].filter(({recordId})=>!known.has(recordId)).map(({recordId})=>recordId)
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
    setResult(previous=>previous?.memory && previous.memory.scope!==memoryScope ? {...previous,memory:{scope:'',hits:[]}} : previous)
    if (pendingMemoryScope.current && pendingMemoryScope.current!==memoryScope) {
      request.current?.abort(); request.current=undefined; pendingMemoryScope.current=undefined; setBusy('')
    }
  },[memoryScope])

  const model = data.models.find(item=>item.id===(picked||defaultModel))
  // Whatever is said to stay here is also asked for that way, so solumd refuses if the model has moved elsewhere since.
  const staysHere = onDevice || model?.id==='solum-local' || model?.kind==='local'

  async function find(kind:'search'|'ask') {
    const text = query.trim()
    if (!text) return
    request.current?.abort()
    const controller = request.current = new AbortController()
    setBusy(kind); setFailure('')
    try {
      pendingMemoryScope.current = kind==='search' ? memoryScope : undefined
      if (kind==='ask') {
        const answer = await api.ask(text,{...(picked?{modelId:picked}:{announcedDefault:defaultModel}),onDevice:staysHere,filters:chosen(filters)},controller.signal)
        if (request.current!==controller || controller.signal.aborted) return
        setResult({query:text,hits:answer.sources,answer})
        await refresh()
      } else {
        // A single explicit Search action; never include the memory excerpt in an Ask/model payload.
        const [records,pages] = await Promise.allSettled([
          api.searchRecords(text,chosen(filters),controller.signal),
          includeMemory ? api.search(text,controller.signal,memory!.instance!) : Promise.resolve([] as MemorySearchHit[]),
        ])
        if (request.current!==controller || controller.signal.aborted || liveScope.current!==memoryScope) return
        const memoryResult:MemoryResult = {
          scope:memoryScope,instance:memory?.instance,
          hits:pages.status==='fulfilled' ? pages.value.filter(hit=>hit.system===data.activeMemorySystem) : [],
          problem:pages.status==='rejected'?errorMessage(pages.reason):undefined,skipped:!includeMemory,
        }
        setResult({query:text,hits:records.status==='fulfilled'?records.value.hits:[],memory:memoryResult,
          recordProblem:records.status==='rejected'?errorMessage(records.reason):undefined})
        if (pages.status==='rejected' && pages.reason?.status===409) void refresh()
      }
      if (request.current===controller && !controller.signal.aborted) await loadSearches()
    } catch (e) {
      if (request.current===controller && !controller.signal.aborted) {
        setFailure(errorMessage(e))
        // It can be about the models or the default, which this screen then shows wrongly.
        if (kind==='ask') void refresh()
      }
    } finally {
      if (request.current===controller) { setBusy(''); pendingMemoryScope.current=undefined }
    }
  }
  function stop() { request.current?.abort(); request.current=undefined; pendingMemoryScope.current=undefined; setBusy('') }
  async function reopen(search:SavedSearch) {
    stop(); setFailure('')
    const controller = request.current = new AbortController()
    try {
      const {hits} = await api.reopenSearch(search.id)
      if (request.current!==controller || controller.signal.aborted) return
      setQuery(search.query); setFilters({...none,...search.filters}); setResult({query:search.query,hits,searchedAt:search.searchedAt})
    } catch (e) { if(request.current===controller && !controller.signal.aborted) setFailure(errorMessage(e)) }
  }
  const forget = (key?:string) => run('forget',async()=>{ await api.forgetSearches(key); await loadSearches() })

  const destination = model?.id==='solum-local' ? t('Solum Local only finds records. Choose another model for a written answer.')
    : staysHere ? t('Your question and the text that is found stay on this computer.')
    : t('To answer, {model} gets your question and the text of the records that are found.',{model:model?.id==='auto'?t('the model that Auto picks'):model?.name??(picked||defaultModel)})
  const list = (hits:RecordSearchHit[],answer?:RecordAnswer) => <ol className="search-hits">{hits.map((hit,i)=>{
    const record = data.records.find(item=>item.id===hit.recordId) ?? others.find(item=>item.id===hit.recordId)
    return <li key={hit.recordId} className="card" id={answer?'source-'+(i+1):undefined} tabIndex={-1}>
      <div className="flex items-start gap-2">
        {answer && <span className="chip" aria-label={t('Source {number}',{number:i+1})}>{i+1}</span>}
        <button className="flex-1 text-left font-medium hover:text-accent break-words" disabled={!record} onClick={()=>setEditing(record)}>{hit.title}</button>
        {record && <BookmarkButton record={record} busy={!!changing} run={run}/>}
      </div>
      <p className="muted">{[t(recordTypes[hit.type]),hit.app,day(hit.at)].filter(Boolean).join(' · ')}</p>
      {hit.excerpt && <p className="mt-2 break-words">{hit.excerpt}</p>}
    </li>
  })}</ol>
  const bookmarks = data.records.filter(record=>record.bookmarkedAt).sort((a,b)=>b.bookmarkedAt!.localeCompare(a.bookmarkedAt!))
  const {answer} = result ?? {}

  return <div className="page" hidden={!visible}>
    <form className="card space-y-3" onSubmit={e=>{e.preventDefault();void find('search')}}>
      <div className="flex flex-wrap gap-2">
        <input data-record-search className="field flex-1 min-w-52" type="search" aria-label={t('Search or ask')} placeholder={t('Search records and memory, or ask about records')} value={query} onChange={e=>setQuery(e.target.value)}/>
        <button className="btn" disabled={!!busy||!query.trim()}><Search/>{t('Search')}</button>
        {busy ? <button key="stop" type="button" className="btn" onClick={stop}><Square/>{t('Stop')}</button>
          : <button key="ask" type="button" className="btn primary" disabled={!query.trim()} onClick={()=>void find('ask')}><Sparkles/>{t('Ask')}</button>}
      </div>
      <p className="muted">{t('These filters apply to records only.')}</p>
      <fieldset className="search-filters" disabled={!!busy}>
        <label>{t('Type')}<select className="field" value={filters.type} onChange={e=>setFilters({...filters,type:e.target.value})}>
          <option value="">{t('All types')}</option>{types.map(type=><option key={type} value={type}>{t(recordTypes[type])}</option>)}
        </select></label>
        <label>{t('App')}<input className="field" value={filters.app} onChange={e=>setFilters({...filters,app:e.target.value})}/></label>
        <label>{t('From')}<input className="field" type="date" value={filters.since.slice(0,10)} onChange={e=>setFilters({...filters,since:e.target.value})}/></label>
        <label>{t('To')}<input className="field" type="date" value={filters.until.slice(0,10)} onChange={e=>setFilters({...filters,until:e.target.value})}/></label>
      </fieldset>
      <div className="flex flex-wrap items-center gap-3">
        <ModelPicker models={data.models} label={t('Model for answers')} picked={picked} defaultModel={defaultModel} disabled={!!busy} onChange={setPicked}/>
        <OnDeviceSwitch checked={onDevice} disabled={!!busy} onChange={setOnDevice}/>
      </div>
      {custom && memoryReady && <label className="flex items-start gap-2">
        <input type="checkbox" checked={pluginConsent===memoryScope} disabled={!!busy} onChange={e=>setPluginConsent(e.target.checked?memoryScope:'')}/>
        <span>{t('Also search {name} (runs its plugin code; it may use the network).',{name:memoryName})}</span>
      </label>}
      <p className="muted">{t('Search finds records and the active built-in memory locally. Ask uses records only.')} {destination}</p>
    </form>
    {(failure||error) && <p role="alert">{failure||error}</p>}
    {busy && <p role="status" className="muted flex items-center gap-2"><LoaderCircle className="animate-spin"/>{t(busy==='ask'?'Finding records and writing an answer…':'Searching…')}</p>}
    {result ? <section className="space-y-3" aria-label={t('Results')}>
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="flex-1 break-words">{result.query}</h2>
        <button className="btn" onClick={()=>{stop();setResult(undefined)}}><X/>{t('Close results')}</button>
      </div>
      {result.searchedAt && <p className="muted">{t('What this search found on {date}. Search again for newer records.',{date:day(result.searchedAt)})}</p>}
      {answer?.answer && <article className="card message-assistant">
        <p className="whitespace-pre-wrap break-words leading-7">{answer.answer.split(/(\[\d+\])/).map((part,i)=>{
          const number = /^\[(\d+)\]$/.exec(part)?.[1]
          return number ? <button key={i} className="citation" aria-label={t('Go to source {number}',{number})} onClick={()=>document.getElementById('source-'+number)?.focus()}>{part}</button> : <Fragment key={i}>{part}</Fragment>
        })}</p>
        {answer.support==='none' && <p className="warning rounded-lg p-3">{t('The answer names none of the records. Check it before you rely on it.')}</p>}
        {answer.support==='partly' && <p className="warning rounded-lg p-3">{t('[?] marks a source that does not exist. Check those statements.')}</p>}
        <p className="routing-rationale"><span>{data.models.find(item=>item.id===answer.modelUsed)?.name??answer.modelUsed}</span> {answer.routing&&said(answer.routing.reason,PICK_TEXTS,locale)}</p>
        {!!answer.rules?.length && <RulesUsed ids={answer.rules} models={data.models}/>}
      </article>}
      {answer && <p className="muted">{t('Searched for')} {[...answer.plan.queries.map(text=>'“'+text+'”'),answer.plan.filters.type && t(recordTypes[answer.plan.filters.type]),answer.plan.filters.app,
        answer.plan.filters.since && t('from {date}',{date:day(answer.plan.filters.since)}),answer.plan.filters.until && t('until {date}',{date:day(answer.plan.filters.until)})].filter(Boolean).join(' · ')}</p>}
      {result.memory && <h3>{t('Records')}</h3>}
      {result.recordProblem ? <p role="alert">{result.recordProblem}</p> : result.hits.length ? <>{answer && !answer.answer && <p>{t('No answer was written. These records fit the question.')}</p>}{list(result.hits,answer)}</>
        : <EmptyState icon={<Search/>} title={t('No matching records')} description={t('Try other words, or fewer filters.')}/>}
      {result.memory && <section className="space-y-2" aria-label={t('Memory')}>
        <h3>{t('Memory')} · {memoryName}</h3>
        {result.memory.scope!==memoryScope ? <p className="muted">{t('The active memory changed. Search again for current pages.')}</p>
          : result.memory.problem ? <p role="alert">{result.memory.problem}</p>
          : result.memory.skipped ? <p className="muted">{t('Memory was not searched. Check the active memory and search again.')}</p>
          : result.memory.hits.length ? <MemorySearchHits hits={result.memory.hits} open={hit=>{
            if (liveScope.current===result.memory!.scope && result.memory!.instance) openMemory?.(hit,result.memory!.instance)
          }}/> : <p className="muted">{t('No matching pages.')}</p>}
      </section>}
      {!!answer?.suggestions?.length && <><h3>{t('Outside the time, app or type of your question')}</h3><p className="muted">{t('These were not used for an answer.')}</p>{list(answer.suggestions)}</>}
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
