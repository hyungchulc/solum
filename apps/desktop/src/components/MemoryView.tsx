import { useEffect, useState } from 'react'
import { ArrowRightLeft, BookOpen, Check, FolderOpen, Search, Trees, X } from 'lucide-react'
import { api, type MemorySearchHit } from '../api'
import { Disclosure, EmptyState, MetricWidget, SegmentedControl, StatusPill, errorMessage, memoryNames, stamp, useAction, type ViewProps } from './ui'

function MemorySearch({name}:{name:string}) {
  const [query,setQuery] = useState('')
  const [hits,setHits] = useState<MemorySearchHit[]>()
  const [error,setError] = useState('')
  const term = query.trim()

  useEffect(()=>{
    setHits(undefined)
    setError('')
    if (!term) return
    const controller = new AbortController()
    const timer = setTimeout(async ()=>{
      try {
        const results = await api.search(term,controller.signal)
        if (!controller.signal.aborted) setHits(results)
      } catch (e) {
        if (!controller.signal.aborted) setError(errorMessage(e))
      }
    },220)
    return ()=>{ clearTimeout(timer); controller.abort() }
  },[term])

  return <section className="card space-y-3">
    <h2>Search memory</h2>
    <div className="relative">
      <Search className="absolute left-3 top-2.5 text-tertiary"/>
      <input className="field pl-10" type="search" placeholder={'Search '+name+'…'} aria-label="Search memory"
        value={query} onChange={e=>setQuery(e.target.value)}/>
    </div>
    {error ? <p role="alert">{error}</p> : term && <div aria-live="polite" className="divide-y">
      {!hits ? <p className="muted">Searching…</p> : !hits.length ? <p className="muted">No matching pages.</p> :
        hits.map(hit=><article key={hit.path+':'+hit.line} className="py-3 space-y-1">
          <div className="flex items-center gap-2"><strong>{hit.title}</strong><span className="chip uppercase">{hit.layer}</span></div>
          <p>{hit.excerpt}</p><Disclosure title="Source details"><p className="muted">{hit.path} · Line {hit.line}</p></Disclosure>
        </article>)}
    </div>}
  </section>
}

export function MemoryView({data,refresh}:ViewProps) {
  const {activeMemorySystem:active,memoryStatuses,memoryProposals} = data
  const current = memoryStatuses.find(s=>s.kind===active)
  const destination = active==='memory-forest' ? 'llm-wiki' : 'memory-forest'
  const pending = memoryProposals.filter(p=>p.status==='pending' && p.system===active)
  const [message,setMessage] = useState('')
  const {busy,error,run} = useAction(refresh)

  return <>
    <div className="page">
      <div className="metric-grid">
        <MetricWidget label="Active backend" value={memoryNames[active]} tone="success"/>
        <MetricWidget label="Total items" value={current?.fileCount??0} hint="Pages in active memory"/>
        <MetricWidget label="Pending proposals" value={pending.length} tone={pending.length?'warning':'neutral'} hint="Ready for your review"/>
      </div>
      <SegmentedControl confirm label="Memory system" value={active} disabled={!!busy}
        options={memoryStatuses.map(({kind})=>({value:kind,label:<>{kind==='memory-forest'?<Trees/>:<BookOpen/>}{memoryNames[kind]}</>}))}
        onChange={kind=>{void run(kind,async()=>{setMessage('');await api.switchMemory(kind)})}}/>
      {memoryStatuses.filter(status=>status.unavailableDir||status.problem).map(({kind,unavailableDir,problem})=><p role="alert" key={kind}>
        {memoryNames[kind]} is out of reach. {problem??'Its folder '+unavailableDir+' cannot be opened.'}</p>)}
      <Disclosure title="Memory folders & migration">
        <div className="grid md:grid-cols-2 gap-4">
          {memoryStatuses.map(({kind,rootDir,fileCount,pendingProposals})=>{
            const selected = kind===active
            const Icon = kind==='memory-forest' ? Trees : BookOpen
            return <article key={kind} className={'card space-y-4 '+(selected?'border-accent/60':'')}>
              <div className="flex items-center gap-2 flex-wrap">
                <Icon className="text-accent"/><h2>{memoryNames[kind]}</h2>
                {selected ? <span className="ml-auto"><StatusPill tone="success">Active</StatusPill></span> :
                  <button className="btn ml-auto py-1" disabled={!!busy} onClick={()=>run(kind,async()=>{
                    setMessage('')
                    await api.switchMemory(kind)
                  })}>Switch</button>}
              </div>
              <p>{fileCount} pages · {pendingProposals} pending</p>
              <p className="muted font-mono break-all">{rootDir}</p>
              <form className="flex gap-2" onSubmit={e=>{
                e.preventDefault()
                const form = e.currentTarget
                const path = String(new FormData(form).get('path')).trim()
                if (path) void run('connect',async()=>{
                  setMessage('')
                  await api.connect(kind,path)
                  form.reset()
                  setMessage('Connected '+memoryNames[kind]+'.')
                })
              }}>
                <input className="field" name="path" aria-label={'Existing '+memoryNames[kind]+' folder'} required placeholder="Absolute folder path"/>
                <button className="btn" disabled={!!busy} title="Connect and activate this folder"><FolderOpen/>Connect</button>
              </form>
            </article>
          })}
        </div>
        <div className="flex flex-wrap gap-3 items-center justify-between">
          <p className="muted">Migration copies pages and leaves {memoryNames[active]} active.</p>
          <button className="btn" disabled={!!busy} onClick={()=>run('migrate',async()=>{
            setMessage('')
            const result = await api.migrate(active,destination)
            setMessage('Copied '+result.migrated+' pages to '+memoryNames[result.to]+'.')
          })}><ArrowRightLeft/>{busy==='migrate'?'Migrating…':'Migrate '+memoryNames[active]+' → '+memoryNames[destination]}</button>
        </div>
      </Disclosure>
      {error && <p role="alert">{error}</p>}
      {message && <p className="text-accent" role="status">{message}</p>}
      <MemorySearch key={active+current?.rootDir+current?.currentRevision} name={memoryNames[active]}/>
      <section className="card">
        <h2>Proposal approval queue <span className="chip">{pending.length}</span></h2>
        {!pending.length && <EmptyState icon={<Check/>} title="All caught up" description="New memory proposals will appear here for your approval."/>}
        {pending.map(p=>{
          const stale = !!p.stale
          return <article key={p.id} className="mt-4 pt-4 border-t space-y-3">
            <h3 className="break-all">{p.path}</h3>
            <p className="muted tabular-nums">{p.mode==='replace'?'Replaces the page':'Adds to the page'} · {p.provenance} · {p.authorModel} · {stamp(p.createdAt)}</p>
            <pre className="bg-canvas rounded-lg p-3 whitespace-pre-wrap max-h-64 overflow-auto text-xs">{p.content}</pre>
            {!!p.evidenceRefs.length && <Disclosure title={'Evidence ('+p.evidenceRefs.length+')'}>{p.evidenceRefs.map(ref=><p key={ref}>{ref}</p>)}</Disclosure>}
            {stale && <p className="text-warning">This page has changed since the proposal. Reject it, or request a fresh one.</p>}
            <div className="flex flex-wrap gap-2">
            <button className="btn primary" disabled={!!busy||stale} onClick={()=>run(p.id,async()=>{
              setMessage('')
              await api.commit(p.id)
              setMessage('Committed '+p.path+'.')
            })}><Check/>Approve &amp; Commit</button>
            <button className="btn" disabled={!!busy} onClick={()=>run('reject '+p.id,async()=>{
              setMessage('')
              await api.reject(p.id)
              setMessage('Rejected the change to '+p.path+'.')
            })}><X/>Reject</button>
            </div>
          </article>
        })}
      </section>
    </div>
  </>
}
