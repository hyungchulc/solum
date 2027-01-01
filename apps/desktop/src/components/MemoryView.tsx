import { useEffect, useRef, useState } from 'react'
import { BookOpen, Check, MessageCircle, Plug, Settings2, Trees, X } from 'lucide-react'
import { useApi } from '../workspace'
import { assistantIdentity } from '../../../../packages/core/src/settings/assistantIdentity'
import { useI18n, type MessageKey } from '../i18n'
import { DirectiveWarning } from './DirectiveWarning'
import { MemoryPages } from './MemoryPages'
import { MemoryTimeline } from './MemoryTimeline'
import { Disclosure, EmptyState, MetricWidget, StatusPill, memoryNames, stamp, useAction, type ViewProps } from './ui'

type Notice = {key:MessageKey;params:Record<string,string|number>}

type MemoryViewProps = ViewProps & {page?:{path:string;instance?:string;line?:number};openSearch?:()=>void;openSettings?:()=>void}

/** `page` is one that the command palette asked for. */
export function MemoryView({data,refresh,page,openSearch,openSettings}:MemoryViewProps) {
  const api = useApi()
  const {t,locale} = useI18n()
  const {activeMemorySystem:active,memoryStatuses,memoryProposals} = data
  const current = memoryStatuses.find(s=>s.kind===active)
  const name=current?.name??memoryNames[active]
  const Icon=active==='memory-forest'?Trees:active.startsWith('custom:')?Plug:BookOpen
  const reachable=!!current&&!current.unavailableDir&&!current.problem
  const pending=memoryProposals.filter(p=>p.status==='pending'&&p.system===active)
  // Keep the timeline disclosure/navigation mounted across memory changes, but
  // invalidate transient action receipts even when switching away and back.
  const scope=JSON.stringify([data.workspaceKey,data.workspaceDir,active,current?.instance])
  const activeScope=useRef({key:scope,token:Symbol()})
  if(activeScope.current.key!==scope)activeScope.current={key:scope,token:Symbol()}
  const scopeToken=activeScope.current.token
  const [message,setMessage]=useState<{token:symbol;notice:Notice}>()
  const [actionToken,setActionToken]=useState<symbol>()
  /** Only for the connection that it was asked for, because another one has other pages. */
  const [requested,setRequested] = useState<{instance?:string; page:{path:string;line?:number}}>()
  const request = (page:{path:string;instance?:string;line?:number}) => {
    if (page.instance && page.instance!==current?.instance) return
    setRequested({instance:current?.instance,page})
  }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(()=>{ if (page) request(page) },[page])
  const {busy,error,run} = useAction(refresh)
  const act = (key:string,action:()=>Promise<Notice|void>) => run(key,async()=>{
    const token=scopeToken;setActionToken(token);setMessage(undefined)
    const notice=await action();if(notice&&activeScope.current.token===token)setMessage({token,notice})
  })

  if(current?.connected===false)return <div className="page memory-view">
    <p className="muted">{t('Choose a memory in Connections.')}</p>
    {openSettings&&<button type="button" className="btn" onClick={openSettings}><Settings2/>{t('Memory settings')}</button>}
  </div>
  return <>
    <div className="page memory-view">
      <div className="memory-main">
        <header className="memory-active-header">
          <div className="memory-active-name"><span className="memory-engine-icon"><Icon aria-hidden="true"/></span><div className="min-w-0"><h2>{name}</h2><p className="muted">{t('Currently selected memory system')}</p></div><StatusPill tone={reachable?'success':'warning'}>{t(reachable?'Active':'Unavailable')}</StatusPill></div>
          <div className="memory-active-actions">{openSearch&&<button type="button" className="btn" onClick={openSearch}><MessageCircle/>{t('Ask {assistant}',{assistant:assistantIdentity(data.settings.general).assistantName||'Solum'})}</button>}{openSettings&&<button type="button" className="btn" onClick={openSettings}><Settings2/>{t('Memory settings')}</button>}</div>
        </header>
        <div className="metric-grid">
          <MetricWidget label={t('Active memory')} value={name} tone={reachable?'success':'neutral'}/>
          <MetricWidget label={t('Pages')} value={reachable?current.fileCount:t('Not reported')} hint={t('In the active memory')}/>
          <MetricWidget label={t('Pending proposals')} value={pending.length} tone={pending.length?'warning':'neutral'} hint={t('Ready for your review')}/>
        </div>
        {!current&&<p role="status" className="muted">{t('No registered memory systems were reported.')}</p>}
        {reachable&&!current.instance&&<p role="status" className="muted">{t('The active memory did not report a page connection.')}</p>}
        {current&&!reachable&&<p role="alert">{t('{name} is out of reach.',{name})} {current.problem??t('Its folder {folder} cannot be opened.',{folder:current.unavailableDir!})}</p>}
      {error && actionToken===scopeToken && <p role="alert">{error}</p>}
      {message?.token===scopeToken && <p className="text-accent" role="status">{t(message.notice.key,message.notice.params)}</p>}
      {reachable && current.instance && <MemoryPages key={JSON.stringify([data.workspaceDir,current.instance])} workspace={data.workspaceDir} memory={current} requested={requested?.instance===current.instance?requested.page:undefined} refresh={refresh}/>}
      {reachable && current.instance && <MemoryTimeline memory={current} refresh={refresh} days={data.settings.memory.timelineWindowDays} openPage={path=>request({path,instance:current.instance})}/>}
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
    </div>
  </>
}
