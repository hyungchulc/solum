import { useEffect, useState } from 'react'
import { ArrowRightLeft, BookOpen, Check, FolderOpen, Plug, RefreshCw, Search, Trash2, Trees, X } from 'lucide-react'
import { type MemoryHitScores, type MemorySearchHit, type MemorySystemKind } from '../api'
import { useApi } from '../workspace'
import { useI18n, type MessageKey } from '../i18n'
import { DirectiveWarning } from './DirectiveWarning'
import { ForestPanel } from './ForestPanel'
import { authorNames, layers } from './memoryLayers'
import { MemoryPages } from './MemoryPages'
import { MemoryTimeline } from './MemoryTimeline'
import { Disclosure, EmptyState, MetricWidget, SegmentedControl, StatusPill, errorMessage, memoryNames, stamp, useAction, type ViewProps } from './ui'

type Notice = {key: MessageKey; params: Record<string,string|number>}

const isPlugin = (kind:MemorySystemKind) => kind.startsWith('custom:')
const parts = [['keyword','Words'],['vector','Meaning'],['hierarchy','Names and links'],['rerank','Words close together']] as const satisfies readonly (readonly [keyof MemoryHitScores,MessageKey])[]

function Score({hit}:{hit:MemorySearchHit}) {
  const {t} = useI18n()
  return <Disclosure title={t('Score details')}>
    <p className="muted">{hit.path} · {t('Line {line}',{line:hit.line})}</p>
    {hit.scores ? <dl className="score-parts">{parts.map(([part,label])=>{
      const value = hit.scores![part]
      return value!==undefined && <div key={part}><dt>{t(label)}</dt><dd><progress max={1} value={value} aria-label={t(label)}/><span className="tabular-nums">{Math.round(value*100)}</span></dd></div>
    })}</dl> : <p className="muted">{t('This memory ranks its pages itself.')}</p>}
    <p>{t('Total: {score}',{score:hit.scores ? Math.round(hit.score*100) : hit.score})}{hit.scores && <span className="muted"> · {t('The weights in Settings, Memory decide how much each part counts.')}</span>}</p>
  </Disclosure>
}

function MemorySearch({name,open}:{name:string; open:(path:string)=>void}) {
  const api = useApi()
  const {t} = useI18n()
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
    <h2>{t('Search memory')}</h2>
    <div className="relative">
      <Search className="absolute left-3 top-2.5 text-tertiary"/>
      <input className="field pl-10" type="search" placeholder={t('Search {name}…',{name})} aria-label={t('Search memory')}
        value={query} onChange={e=>setQuery(e.target.value)}/>
    </div>
    {error ? <p role="alert">{error}</p> : term && <div aria-live="polite" className="divide-y">
      {!hits ? <p className="muted">{t('Searching…')}</p> : !hits.length ? <p className="muted">{t('No matching pages.')}</p> :
        hits.map(hit=><article key={hit.path+':'+hit.line} className="py-3 space-y-1">
          <div className="flex items-center gap-2"><button type="button" className="memory-hit" onClick={()=>open(hit.path)}><strong>{hit.title}</strong></button><span className="chip">{t(layers[hit.layer])}</span><span className="chip">{authorNames(hit.authors,t)}</span></div>
          <p>{hit.excerpt}</p><Score hit={hit}/>
        </article>)}
    </div>}
  </section>
}

/** Adding a plugin runs its code, so that takes a second step which says so. */
function AddPlugin({busy,add}:{busy:boolean; add:(dirPath:string)=>Promise<boolean>}) {
  const {t} = useI18n()
  const [path,setPath] = useState('')
  const [asked,setAsked] = useState('')
  return <form className="card space-y-3" onSubmit={e=>{e.preventDefault();setAsked(path.trim())}}>
    <h3 className="flex items-center gap-2"><Plug className="text-accent"/>{t('Add another memory')}</h3>
    <p className="muted">{t('A memory plugin is a folder with a solum-memory.json file. The guide is docs/memory-plugins.md.')}</p>
    <div className="flex gap-2">
      <input className="field" aria-label={t('Plugin folder')} placeholder={t('Absolute folder path')} value={path} disabled={busy} onChange={e=>{setPath(e.target.value);setAsked('')}}/>
      <button className="btn" disabled={busy||!path.trim()||!!asked}>{t('Add')}</button>
    </div>
    {asked && <div role="group" aria-label={t('Run this plugin?')} className="warning rounded-lg p-3 space-y-2">
      <p>{t('A plugin is a program. Solum runs it with all the rights you have on this computer, so add only one that you trust.')}</p>
      <p className="font-mono break-all">{asked}</p>
      <div className="actions"><button type="button" className="btn" disabled={busy} onClick={()=>setAsked('')}>{t('Cancel')}</button>
        <button type="button" className="btn primary" disabled={busy} onClick={async()=>{if (await add(asked)) setPath('');setAsked('')}}>{t('Run and add')}</button></div>
    </div>}
  </form>
}

/** `page` is one that the command palette asked for. */
export function MemoryView({data,refresh,page}:ViewProps & {page?:{path:string}}) {
  const api = useApi()
  const {t,locale} = useI18n()
  const {activeMemorySystem:active,memoryStatuses,memoryProposals} = data
  const current = memoryStatuses.find(s=>s.kind===active)
  const names = Object.fromEntries(memoryStatuses.map(({kind,name})=>[kind,name??memoryNames[kind]])) as Record<MemorySystemKind,string>
  const nameOf = (kind:MemorySystemKind) => names[kind]??memoryNames[kind]
  // solumd copies neither from nor to a memory that is out of reach.
  const targets = current?.unavailableDir||current?.problem ? [] :
    memoryStatuses.filter(({kind,readOnly,problem,unavailableDir})=>kind!==active&&!readOnly&&!problem&&!unavailableDir).map(({kind})=>kind)
  const [picked,setPicked] = useState<MemorySystemKind>()
  // Once the picked one is gone, the user picks again. Another one never takes its place.
  const destination = picked ? targets.find(kind=>kind===picked) : targets.length===1 ? targets[0] : undefined
  const pending = memoryProposals.filter(p=>p.status==='pending' && p.system===active)
  const [message,setMessage] = useState<Notice>()
  const [removing,setRemoving] = useState<MemorySystemKind>()
  /** Only for the connection that it was asked for, because another one has other pages. */
  const [requested,setRequested] = useState<{instance?:string; page:{path:string}}>()
  const request = (page:{path:string}) => setRequested({instance:current?.instance,page})
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(()=>{ if (page) request(page) },[page])
  const {busy,error,run} = useAction(refresh)
  const act = (key:string,action:()=>Promise<Notice|void>) => run(key,async()=>{setMessage(undefined);setMessage(await action()??undefined)})
  const addPlugin = (dirPath:string,reload?:MemorySystemKind) => act('plugin',async()=>{
    const {kind,status} = await api.addMemoryPlugin(dirPath,reload).catch(async e=>{
      // The folder may have changed in another window, so show where it is now.
      if (reload) await refresh()
      throw e
    })
    return {key:'{name} is ready. Switch to it when you want to use it.',params:{name:status.name??memoryNames[kind]}}
  })

  return <>
    <div className="page">
      <div className="metric-grid">
        <MetricWidget label={t('Active memory')} value={nameOf(active)} tone="success"/>
        <MetricWidget label={t('Pages')} value={current?.fileCount??0} hint={t('In the active memory')}/>
        <MetricWidget label={t('Pending proposals')} value={pending.length} tone={pending.length?'warning':'neutral'} hint={t('Ready for your review')}/>
      </div>
      <SegmentedControl confirm label={t('Memory system')} value={active} disabled={!!busy}
        options={memoryStatuses.map(({kind})=>({value:kind,label:<>{kind==='memory-forest'?<Trees/>:isPlugin(kind)?<Plug/>:<BookOpen/>}{nameOf(kind)}</>}))}
        onChange={kind=>{void act(kind,async()=>{await api.switchMemory(kind)})}}/>
      {memoryStatuses.filter(status=>status.unavailableDir||status.problem).map(({kind,unavailableDir,problem})=><p role="alert" key={kind}>
        {t('{name} is out of reach.',{name:nameOf(kind)})} {problem??t('Its folder {folder} cannot be opened.',{folder:unavailableDir!})}</p>)}
      <Disclosure title={t('Memory folders, plugins and migration')}>
        <div className="grid md:grid-cols-2 gap-4">
          {memoryStatuses.map(({kind,rootDir,fileCount,pendingProposals,readOnly,unavailableDir,pluginDir})=>{
            const selected = kind===active, name = nameOf(kind)
            const Icon = kind==='memory-forest' ? Trees : isPlugin(kind) ? Plug : BookOpen
            return <article key={kind} className="card space-y-4 memory-system-card" data-active-memory={selected||undefined}>
              <div className="flex items-center gap-2 flex-wrap">
                <Icon className="text-accent"/><h2>{name}</h2>{readOnly && <span className="chip">{t('Read only')}</span>}
                {selected ? <span className="ml-auto"><StatusPill tone="success">{t('Active')}</StatusPill></span> :
                  <button className="btn ml-auto py-1" disabled={!!busy} onClick={()=>void act(kind,async()=>{await api.switchMemory(kind)})}>{t('Switch')}</button>}
              </div>
              {!unavailableDir && <p>{t('Pages: {pages} · Pending: {pending}',{pages:fileCount,pending:pendingProposals})}</p>}
              <p className="muted font-mono break-all">{isPlugin(kind) ? pluginDir : unavailableDir??rootDir}</p>
              {isPlugin(kind) ? removing===kind ? <div role="group" aria-label={t('Remove {item}',{item:name})} className="space-y-2">
                <p>{t('Solum forgets this plugin. Its pages stay where they are, and you can add it again.')}</p>
                <div className="actions"><button className="btn" disabled={!!busy} onClick={()=>setRemoving(undefined)}>{t('Cancel')}</button>
                  <button className="btn danger" disabled={!!busy} onClick={()=>void act('remove',async()=>{
                    await api.removeMemoryPlugin(kind); setRemoving(undefined)
                    return {key:'Removed {name}.',params:{name}}
                  })}>{t('Remove')}</button></div>
              </div> : <div className="flex flex-wrap gap-2">
                <button className="btn" disabled={!!busy||!pluginDir} title={t('After you changed its files')} onClick={()=>void addPlugin(pluginDir!,kind)}><RefreshCw/>{t('Load again')}</button>
                <button className="btn" disabled={!!busy||selected} title={selected?t('Switch to another memory first'):undefined} aria-label={t('Remove {item}',{item:name})} onClick={()=>setRemoving(kind)}><Trash2/>{t('Remove')}</button>
              </div> : <form className="flex gap-2" onSubmit={e=>{
                e.preventDefault()
                const form = e.currentTarget
                const path = String(new FormData(form).get('path')).trim()
                if (path) void act('connect',async()=>{
                  await api.connect(kind,path)
                  form.reset()
                  return {key:'Connected {name}.',params:{name}}
                })
              }}>
                <input className="field" name="path" aria-label={t('Existing folder of {name}',{name})} required placeholder={t('Absolute folder path')}/>
                <button className="btn" disabled={!!busy} title={t('Connect and activate this folder')}><FolderOpen/>{t('Connect')}</button>
              </form>}
            </article>
          })}
          <AddPlugin busy={!!busy} add={addPlugin}/>
        </div>
        {!!targets.length && <div className="flex flex-wrap gap-3 items-center mt-4">
          <p className="muted flex-1 min-w-52">{t('Migration copies the pages of {name} and leaves it active.',{name:nameOf(active)})}</p>
          <label className="flex items-center gap-2">{t('Copy to')}<select className="field w-auto!" value={destination??''} disabled={!!busy} onChange={e=>setPicked(e.target.value as MemorySystemKind)}>
            {!destination && <option value="" disabled>{t('Choose a memory')}</option>}
            {targets.map(kind=><option key={kind} value={kind}>{nameOf(kind)}</option>)}</select></label>
          <button className="btn" disabled={!!busy||!destination} onClick={()=>void act('migrate',async()=>{
            const result = await api.migrate(active,destination!)
            return {key:'Pages copied to {name}: {count}.',params:{name:nameOf(result.to),count:result.migrated}}
          })}><ArrowRightLeft/>{t(busy==='migrate'?'Copying…':'Copy pages')}</button>
        </div>}
      </Disclosure>
      <ForestPanel refresh={refresh}/>
      {error && <p role="alert">{error}</p>}
      {message && <p className="text-accent" role="status">{t(message.key,message.params)}</p>}
      {current?.instance && !current.unavailableDir && <MemoryPages key={JSON.stringify([data.workspaceDir,current.instance])} workspace={data.workspaceDir} memory={current} requested={requested?.instance===current.instance?requested.page:undefined} refresh={refresh}/>}
      <MemorySearch key={active+current?.rootDir+current?.currentRevision} name={nameOf(active)} open={path=>request({path})}/>
      {current && <MemoryTimeline memory={current} refresh={refresh} days={data.settings.memory.timelineWindowDays}/>}
      <section className="card">
        <h2>{t('Waiting for your approval')} <span className="chip">{pending.length}</span></h2>
        {!pending.length && <EmptyState icon={<Check/>} title={t('All caught up')} description={t('New memory proposals will appear here for your approval.')}/>}
        {pending.map(p=>{
          const stale = !!p.stale
          return <article key={p.id} className="mt-4 pt-4 border-t space-y-3">
            <h3 className="break-all">{p.path}</h3>
            <p className="muted tabular-nums">{t(p.mode==='replace'?'Replaces the page':'Adds to the page')} · {p.provenance} · {p.agent && p.agent+' · '}{p.authorModel} · {p.session && t('Session {id}',{id:p.session})+' · '}{stamp(p.createdAt,locale)}</p>
            <pre className="bg-canvas rounded-lg p-3 whitespace-pre-wrap max-h-64 overflow-auto text-xs">{p.content}</pre>
            {data.settings.privacy.flagSuspiciousDirectives && p.provenance!=='user_direct' && <DirectiveWarning text={p.content}/>}
            {!!p.evidenceRefs.length && <Disclosure title={t('Evidence ({count})',{count:p.evidenceRefs.length})}>{p.evidenceRefs.map(ref=><p key={ref}>{ref}</p>)}</Disclosure>}
            {stale && <p className="text-warning">{t('This page has changed since the proposal. Reject it, or request a fresh one.')}</p>}
            <div className="flex flex-wrap gap-2">
            <button className="btn primary" disabled={!!busy||stale} onClick={()=>void act(p.id,async()=>{
              await api.commit(p.id)
              return {key:'Saved {path}.',params:{path:p.path}}
            })}><Check/>{t('Approve & Commit')}</button>
            <button className="btn" disabled={!!busy} onClick={()=>void act('reject '+p.id,async()=>{
              await api.reject(p.id)
              return {key:'Rejected the change to {path}.',params:{path:p.path}}
            })}><X/>{t('Reject')}</button>
            </div>
          </article>
        })}
      </section>
    </div>
  </>
}
