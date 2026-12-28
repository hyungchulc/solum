import { useEffect, useState } from 'react'
import { ArrowRightLeft, BookOpen, Check, FolderOpen, Search, Trees } from 'lucide-react'
import { api, type MemoryBackendTemplateKind, type MemorySearchHit, type RetrievalConfig, type RetrievalMode } from '../api'
import { DEFAULT_RETRIEVAL_CONFIG } from '../../../../packages/core/src/settings/settings'
import { useI18n, type MessageKey } from '../i18n'
import { Disclosure, EmptyState, MetricWidget, SegmentedControl, StatusPill, errorMessage, stamp, useAction, type ViewProps } from './ui'

const modeLabels: Record<RetrievalMode, MessageKey> = { hybrid:'Hybrid', keyword:'Keyword / BM25', vector:'Vector', hierarchy:'Hierarchy walk' }

function MemorySearch({name,config}:{name:string;config:RetrievalConfig}) {
  const { t } = useI18n()
  const [query,setQuery] = useState('')
  const [hits,setHits] = useState<MemorySearchHit[]>()
  const [error,setError] = useState('')
  const [retrieval,setRetrieval] = useState(config)
  const term = query.trim()
  useEffect(()=>{
    setHits(undefined); setError(''); setRetrieval(config)
    if (!term) return
    const controller = new AbortController()
    const timer = setTimeout(async ()=>{
      try {
        const results = await api.search(term,controller.signal)
        if (!controller.signal.aborted) { setHits(results.hits); setRetrieval(results.retrieval ?? config) }
      } catch (e) {
        if (!controller.signal.aborted) setError(errorMessage(e))
      }
    },220)
    return ()=>{ clearTimeout(timer); controller.abort() }
  },[term,config])
  return <section className="card space-y-3">
    <div className="flex items-center justify-between gap-2 flex-wrap"><h2>{t('Search memory')}</h2>
      <span className="chip" aria-label={t('Retrieval pipeline')}>{t(modeLabels[retrieval.mode])} · {retrieval.rerank && <>{t('Rerank')} · </>}{t('Top {count}',{count:retrieval.topK})}</span>
    </div>
    <div className="relative">
      <Search className="absolute left-3 top-2.5 text-tertiary"/>
      <input className="field pl-10" type="search" placeholder={t('Search {name}…',{name})} aria-label={t('Search memory')}
        value={query} onChange={e=>setQuery(e.target.value)}/>
    </div>
    {error ? <p role="alert">{error}</p> : term && <div aria-live="polite" className="divide-y">
      {!hits ? <p className="muted">{t('Searching…')}</p> : !hits.length ? <p className="muted">{t('No matching pages.')}</p> :
        hits.map(hit=><article key={hit.path+':'+hit.line} className="py-3 space-y-1">
          <div className="flex items-center gap-2"><strong>{hit.title}</strong><span className="chip uppercase">{hit.layer}</span></div>
          <p>{hit.excerpt}</p><Disclosure title={t(hit.scoreBreakdown ? 'Score details' : 'Source details')}>
            {hit.scoreBreakdown && <dl className="grid grid-cols-2 gap-x-4 gap-y-1 tabular-nums">
              <dt>{t('Final score')}</dt><dd>{hit.scoreBreakdown.final.toFixed(4)}</dd>
              <dt>{t('Mode')}</dt><dd>{t(modeLabels[hit.scoreBreakdown.mode])}</dd>
              <dt>{t('Keyword (BM25)')}</dt><dd>{hit.scoreBreakdown.keyword.toFixed(4)}</dd>
              <dt>{t('Vector')}</dt><dd>{hit.scoreBreakdown.vector.toFixed(4)}</dd>
              <dt>{t('Hierarchy')}</dt><dd>{hit.scoreBreakdown.hierarchy.toFixed(4)}</dd>
              {hit.scoreBreakdown.reranked && <><dt>{t('Rerank delta')}</dt><dd>+{hit.scoreBreakdown.rerank.toFixed(4)}</dd></>}
              <dt>{t('Matched terms')}</dt><dd>{hit.scoreBreakdown.matchedTerms.join(', ') || '—'}</dd>
            </dl>}
            <p className="muted break-all">{hit.path} · {t('Line {line}',{line:hit.line})}</p>
          </Disclosure>
        </article>)}
    </div>}
  </section>
}

export function MemoryView({data,refresh}:ViewProps) {
  const { t } = useI18n()
  const {activeMemorySystem:active,memoryBackends:backends,memoryProposals} = data
  const current = backends.find(backend=>backend.id===active)?.status
  const name = (id:string) => {
    const backend = backends.find(item=>item.id===id)
    return backend?.schema.builtIn ? t(backend.schema.name as MessageKey) : backend?.schema.name ?? id
  }
  const pending = memoryProposals.filter(p=>p.status==='pending' && p.system===active)
  const [message,setMessage] = useState('')
  const [from,setFrom] = useState(active)
  const [to,setTo] = useState(backends.find(backend=>backend.id!==active)?.id ?? '')
  const {busy,error,run} = useAction(refresh)
  useEffect(()=>{
    if (!backends.some(backend=>backend.id===from)) setFrom(active)
    if (!backends.some(backend=>backend.id===to)) setTo(backends.find(backend=>backend.id!==active)?.id ?? '')
  },[backends,active,from,to])
  const activate = (id:string) => run(id,async()=>{setMessage('');await api.switchMemory(id)})
  return <div className="page">
    <div className="metric-grid">
      <MetricWidget label={t('Active backend')} value={name(active)} tone="success"/>
      <MetricWidget label={t('Total items')} value={current?.fileCount??0} hint={t('Pages in active memory')}/>
      <MetricWidget label={t('Pending proposals')} value={pending.length} tone={pending.length?'warning':'neutral'} hint={t('Ready for your review')}/>
    </div>
    <SegmentedControl label={t('Memory system')} value={active} disabled={!!busy}
      options={backends.map(backend=>({value:backend.id,label:name(backend.id)}))} onChange={id=>{void activate(id)}}/>
    <div className="grid md:grid-cols-2 gap-4">
      {backends.map(({id,schema,status,health})=>{
        const selected = id===active
        const Icon = id==='memory-forest' ? Trees : BookOpen
        return <article key={id} aria-label={name(id)} className={'card space-y-4 '+(selected?'border-accent/60':'')}>
          <div className="flex items-center gap-2 flex-wrap">
            <Icon className="text-accent"/><h2>{name(id)}</h2><span className="chip">{t(schema.builtIn?'Built-in':'Custom')}</span>
            {selected && <StatusPill tone="success">{t('Active')}</StatusPill>}
          </div>
          <p className="muted">{schema.builtIn ? t(schema.description as MessageKey) : schema.description}</p>
          <StatusPill tone={health.status==='healthy'?'success':health.status==='degraded'?'warning':'destructive'}>{t(health.status==='healthy'?'Healthy':health.status==='degraded'?'Degraded':'Error')}</StatusPill>
          <p>{t('{count} pages · {pending} pending',{count:status.fileCount,pending:status.pendingProposals})}</p>
          <Disclosure title={t('Backend details')}>
            <p className="muted font-mono break-all">{status.rootDir}</p>
            <p className="muted">{id} · v{schema.version}</p>
            {health.message && <p>{health.message}</p>}
          </Disclosure>
          <div className="flex gap-2">
            <button className="btn" disabled={!!busy||selected} onClick={()=>activate(id)}>{t('Activate')}</button>
            {!schema.builtIn && <button className="btn danger" disabled={!!busy} aria-label={t('Remove {item}',{item:name(id)})} onClick={()=>run('remove',async()=>{
              await api.removeMemoryBackend(id); setMessage(t('Removed {name}. Files remain in your folder.',{name:name(id)}))
            })}>{t('Remove')}</button>}
          </div>
          <Disclosure title={t('Connect existing folder')}>
            <form className="flex gap-2" onSubmit={e=>{
              e.preventDefault()
              const form = e.currentTarget
              const path = String(new FormData(form).get('path')).trim()
              if (path) void run('connect',async()=>{
                await api.connect(id,path); form.reset(); setMessage(t('Connected {name}.',{name:name(id)}))
              })
            }}>
              <input className="field min-w-0" name="path" aria-label={t('Existing {name} folder',{name:name(id)})} required placeholder={t('Absolute folder path')}/>
              <button className="btn" disabled={!!busy}><FolderOpen/>{t('Connect')}</button>
            </form>
          </Disclosure>
        </article>
      })}
    </div>
    <section className="card space-y-4">
      <h2>{t('Register Custom Backend')}</h2>
      <p className="muted">{t('Use your own Markdown folder as memory.')}</p>
      <form onSubmit={e=>{
        e.preventDefault()
        const form=e.currentTarget, values=new FormData(form)
        void run('register',async()=>{
          const result=await api.registerMemoryBackend({id:String(values.get('id')),name:String(values.get('name')),
            description:String(values.get('description')),rootDir:String(values.get('rootDir')),
            templateKind:values.get('templateKind') as MemoryBackendTemplateKind,createStarter:values.has('createStarter')})
          form.reset(); setMessage(t('Registered {name}.',{name:result.backend.schema.name}))
        })
      }}>
        <fieldset disabled={!!busy} className="space-y-4">
          <div className="grid md:grid-cols-2 gap-4">
            <label className="space-y-1"><span>{t('ID slug')}</span><input className="field" name="id" required pattern="[a-z0-9][a-z0-9-]{1,48}" minLength={2} maxLength={49} placeholder="my-notes"/></label>
            <label className="space-y-1"><span>{t('Display Name')}</span><input className="field" name="name" required/></label>
            <label className="space-y-1"><span>{t('Description')}</span><input className="field" name="description"/></label>
            <label className="space-y-1"><span>{t('Folder path')}</span><input className="field" name="rootDir" required placeholder={t('Absolute folder path')}/></label>
            <label className="space-y-1"><span>{t('Template style')}</span><select className="field" name="templateKind" defaultValue="markdown-folder">
              <option value="markdown-folder">{t('Markdown folder')}</option><option value="flat-notes">{t('Flat notes')}</option>
            </select></label>
          </div>
          <label className="flex gap-2 items-center"><input type="checkbox" name="createStarter"/>{t('Create starter template files')}</label>
          <button className="btn primary">{t(busy==='register'?'Registering…':'Register backend')}</button>
        </fieldset>
      </form>
    </section>
    <section className="card space-y-4">
      <h2>{t('Migrate between backends')}</h2>
      <p className="muted">{t('Migration copies pages and leaves {name} active.',{name:name(active)})}</p>
      <div className="flex flex-wrap gap-3 items-end">
        <label><span>{t('From backend')}</span><select className="field" value={from} onChange={e=>setFrom(e.target.value)}>{backends.map(b=><option key={b.id} value={b.id}>{name(b.id)}</option>)}</select></label>
        <label><span>{t('To backend')}</span><select className="field" value={to} onChange={e=>setTo(e.target.value)}>{backends.map(b=><option key={b.id} value={b.id}>{name(b.id)}</option>)}</select></label>
        <button className="btn" disabled={!!busy||!to||from===to} onClick={()=>run('migrate',async()=>{
          const result=await api.migrate(from,to); setMessage(t('Copied {count} pages to {name}.',{count:result.migrated,name:name(result.to)}))
        })}><ArrowRightLeft/>{t(busy==='migrate'?'Migrating…':'Migrate')}</button>
      </div>
    </section>
    {error && <p role="alert">{error}</p>}
    {message && <p className="text-accent" role="status">{message}</p>}
    <MemorySearch key={active+current?.rootDir+current?.currentRevision} name={name(active)} config={data.settings.memory.retrieval ?? DEFAULT_RETRIEVAL_CONFIG}/>
    <section className="card">
      <h2>{t('Proposal approval queue')} <span className="chip">{pending.length}</span></h2>
      {!pending.length && <EmptyState icon={<Check/>} title={t('All caught up')} description={t('New memory proposals will appear here for your approval.')}/>}
      {pending.map(p=>{
        const stale=p.baseRevision!==current?.currentRevision
        return <article key={p.id} className="mt-4 pt-4 border-t space-y-3">
          <h3>{p.path.split('/').pop()}</h3><p className="muted tabular-nums">{p.authorModel} · {stamp(p.createdAt)}</p>
          <pre className="bg-canvas rounded-lg p-3 whitespace-pre-wrap max-h-64 overflow-auto text-xs">{p.content}</pre>
          <Disclosure title={t('Proposal provenance')}><p>{p.path} · {p.mode} · {p.provenance}</p>{p.evidenceRefs.map(ref=><p key={ref}>{ref}</p>)}</Disclosure>
          {stale && <p className="text-warning">{t('Memory has changed. Request a fresh proposal before committing.')}</p>}
          <button className="btn primary" disabled={!!busy||stale} onClick={()=>run(p.id,async()=>{
            await api.commit(p.id);setMessage(t('Committed {path}.',{path:p.path}))
          })}><Check/>{t('Approve & Commit')}</button>
        </article>
      })}
    </section>
  </div>
}
