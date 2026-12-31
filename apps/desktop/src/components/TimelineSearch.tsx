import {pressed,timelineHomeKeys} from '../shortcuts'
import {isImeEvent} from '../commandPalette'
import {useEffect,useRef,useState} from 'react'
import type {HomeSearchInput,HomeSearchSelection} from '../homeSearchIntent'
import type {LocalSearchSnapshot,RecordSearchFilters,RecordSearchHit} from '../api'
import {useApi} from '../workspace'
import {useI18n} from '../i18n'
import {errorMessage,recordTypes} from './ui'
import {StillIndexing} from './StillIndexing'

export function TimelineSearch({workspaceKey,initial,onHandoff,onCapture}:{workspaceKey:string;initial?:HomeSearchInput;onHandoff:(value:HomeSearchInput)=>void|Promise<void>;onCapture:(hit:RecordSearchHit)=>void}){
  const api=useApi(),{t}=useI18n()
  const [query,setQuery]=useState(initial?.query??''),[filters,setFilters]=useState<RecordSearchFilters>(initial?.filters??{})
  const [snapshot,setSnapshot]=useState<LocalSearchSnapshot>(),[selected,setSelected]=useState<HomeSearchSelection|undefined>(initial?.selected)
  const [expanded,setExpanded]=useState(!!initial?.sessionId),[busy,setBusy]=useState(false),[failure,setFailure]=useState('')
  const active=useRef<AbortController|undefined>(undefined),list=useRef<HTMLDivElement>(null),scroll=useRef(initial?.scrollTop??0)
  const alive=useRef(true)
  useEffect(()=>{alive.current=true;return()=>{alive.current=false;active.current?.abort()}},[])
  function run(load:(signal:AbortSignal)=>Promise<LocalSearchSnapshot>,restore=false){
    active.current?.abort();const request=new AbortController();active.current=request
    setBusy(true);setFailure('');setSnapshot(undefined)
    if(!restore){setSelected(undefined);scroll.current=0}
    void load(request.signal).then(result=>{
      if(!alive.current||request.signal.aborted||active.current!==request)return
      if(result.workspaceKey!==workspaceKey)throw new Error(t('Couldn’t refresh workspace.'))
      setSnapshot(result)
      if(restore)setQuery(previous=>previous||result.query)
    }).catch(error=>{if(alive.current&&!request.signal.aborted&&active.current===request)setFailure(errorMessage(error))})
      .finally(()=>{if(alive.current&&active.current===request){setBusy(false);active.current=undefined}})
  }
  useEffect(()=>{
    if(initial?.sessionId){setExpanded(true);setQuery(initial.query);setFilters(initial.filters??{});setSelected(initial.selected);scroll.current=initial.scrollTop??0
      run(signal=>api.localSearchSession(workspaceKey,initial.sessionId!,signal),true)}
    return()=>active.current?.abort()
  },[api,workspaceKey,initial?.sessionId])
  useEffect(()=>{if(expanded&&snapshot&&list.current)list.current.scrollTop=scroll.current},[expanded,snapshot])
  const find=()=>{const text=query.trim();if(!text||busy)return;run(signal=>api.createLocalSearch(workspaceKey,text,filters,signal))}
  const handoff=()=>{if(snapshot&&!busy){setFailure('');void Promise.resolve(onHandoff({query,filters,sessionId:snapshot.sessionId,resultQuery:snapshot.query,appliedFilters:snapshot.filters,selected,scrollTop:scroll.current})).catch(failure=>{if(alive.current)setFailure(errorMessage(failure))})}}
  return <section className="timeline-lookup" data-timeline-search onKeyDown={event=>{
    if(!isImeEvent(event)&&pressed(event,'timelineHome')){event.preventDefault();event.stopPropagation();if(!event.repeat)handoff()}
  }}>
    <div className="timeline-lookup-bar">
      <button type="button" className="btn" aria-expanded={expanded} onClick={()=>setExpanded(value=>!value)}>{t('Search records and memory')}</button>
      {!expanded&&snapshot&&<span className="muted">{snapshot.query}</span>}
      {expanded&&<form onSubmit={event=>{event.preventDefault();find()}}>
        <input className="field" aria-label={t('Search records and memory')} maxLength={1024} value={query} onChange={event=>setQuery(event.target.value)} />
        <button type="submit" className="btn" disabled={!query.trim()||busy}>{t('Search')}</button>
      </form>}
      {snapshot&&<button type="button" className="btn" onClick={handoff}>{t('Continue in Home chat')} <kbd>{timelineHomeKeys()}</kbd></button>}
    </div>
    {expanded&&<details className="timeline-lookup-filters"><summary>{t('Filters')}</summary><div>
      <label>{t('Type')}<select className="field" value={filters.type??''} onChange={event=>setFilters(previous=>({...previous,type:(event.target.value||undefined) as RecordSearchFilters['type']}))}><option value="">{t('All types')}</option>{Object.entries(recordTypes).map(([type,label])=><option key={type} value={type}>{t(label)}</option>)}</select></label>
      <label>{t('App')}<input className="field" maxLength={256} value={filters.app??''} onChange={event=>setFilters(previous=>({...previous,app:event.target.value||undefined}))}/></label>
      <label>{t('From')}<input className="field" type="date" value={filters.since??''} onChange={event=>setFilters(previous=>({...previous,since:event.target.value||undefined}))}/></label>
      <label>{t('To')}<input className="field" type="date" value={filters.until??''} onChange={event=>setFilters(previous=>({...previous,until:event.target.value||undefined}))}/></label>
    </div></details>}
    {expanded&&<div className="timeline-lookup-list" ref={list} onScroll={event=>{scroll.current=event.currentTarget.scrollTop}}>
      {busy&&<p role="status">{t('Searching…')}</p>}
      {failure&&<p role="alert">{failure}</p>}
      {snapshot&&<>
        <p className="muted">{t('Searched for')}: {snapshot.query}</p>
        <StillIndexing count={snapshot.indexing}/>
        {snapshot.recordProblem&&<p role="alert">{t('Local search could not read some records.')}</p>}
        {snapshot.memory.problem&&<p role="alert">{t('Local search could not read some memory pages.')}</p>}
        {snapshot.records.map(hit=><button className="timeline-lookup-hit" type="button" key={hit.recordId} aria-pressed={selected?.kind==='record'&&selected.id===hit.recordId} onClick={()=>{setSelected({kind:'record',id:hit.recordId});if(hit.type==='capture')onCapture(hit)}}><strong>{hit.title}</strong><span>{hit.excerpt}</span></button>)}
        {snapshot.memory.hits.map(hit=><button className="timeline-lookup-hit" type="button" key={hit.path+':'+hit.line} aria-pressed={selected?.kind==='memory'&&selected.path===hit.path&&selected.line===hit.line} onClick={()=>{if(snapshot.memory.instance)setSelected({kind:'memory',instance:snapshot.memory.instance,path:hit.path,line:hit.line})}}><strong>{hit.title}</strong><span>{hit.excerpt}</span></button>)}
      </>}
    </div>}
  </section>
}
