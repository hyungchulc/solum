import { useEffect, useRef, useState } from 'react'
import { Trash2, Undo2 } from 'lucide-react'
import type { DeletedPage, MemoryForgetPlan, MemoryPage, MemoryPageVersion, PageVersion, VersionAuthor } from '../api'
import { useApi } from '../workspace'
import { formatDate, formatNumber, useI18n, type MessageKey } from '../i18n'
import { Disclosure, errorMessage, stamp, useAction } from './ui'

const PART = 20, LINKS_SHOWN = 10
const actions = {created:'Created',changed:'Changed',deleted:'Deleted',restored:'Went back to an earlier version',imported:'Imported'} satisfies Record<PageVersion['action'],MessageKey>
/** What Solum's own work is called here. */
const jobs:Record<string,MessageKey> = {highlights:'Nightly highlights',earlier_talks:'Earlier conversations',notes:'Imported notes',captures:'Screen captures'}

/** `seen` is the page that the user has looked at beside the earlier text. Without it, only a page that nothing has changed since. */
export type PutBack = (change:{path:string;revision:string;seen?:string|null})=>Promise<void>
type Refresh = ()=>Promise<void>
/** Another one after each reading of the workspace, when what is listed here can be another list. */
type Reading = {reading:unknown}

function useWho() {
  const {t} = useI18n()
  return ({by,name,approved}:VersionAuthor) => (by==='user'?t('You'):by==='agent'?name!:by==='job'?t(jobs[name!]??'Solum’s own work'):t('Nobody gave a name'))+(approved?', '+t('approved by you'):'')
}

const Text = ({label,text,none}:{label:string;text:string|null;none:string}) => <div className="space-y-1">
  <h4>{label}</h4>{text===null?<p className="muted">{none}</p>:<pre className="whitespace-pre-wrap max-h-64 overflow-auto text-xs" tabIndex={0} aria-label={label}>{text}</pre>}</div>

/** The page now and the earlier text, one above the other. Nothing is put back before the user has them here. */
function Compare({instance,path,revision,close,putBack,refresh}:{instance:string;path:string;revision:string;close:()=>void;putBack:PutBack;refresh:Refresh}) {
  const api = useApi(), {t} = useI18n()
  const [found,setFound] = useState<Pick<MemoryPageVersion,'before'|'now'|'seen'>>()
  const {busy,error,run} = useAction()
  const alive = useRef(true)
  useEffect(()=>{
    alive.current = true
    void run('look',async()=>{ const version = await api.pageVersion(instance,path,revision); if (alive.current) setFound(version) })
    return ()=>{ alive.current = false }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  },[instance,path,revision])
  const put = () => void run('put',async()=>{
    try { await putBack({path,revision,seen:found!.seen});close() }
    catch (failure) {
      const {page} = failure as {page?:{content:string|null;seen:string|null}}
      // It changed once more. The user decides about what is there now.
      if (page&&alive.current) setFound({...found!,now:page.content,seen:page.seen})
      else if ((failure as {status?:number}).status===409) await refresh()
      throw failure
    }
  })
  return <div role="group" aria-label={t('Look at both first')} className="warning rounded-lg p-3 space-y-3">
    <p>{t('The page has another text now than right after this change. Putting the earlier one back replaces all of it.')}</p>
    {error&&<p role="alert">{error}</p>}
    {!found?!error&&<p role="status">{t('Loading…')}</p>:<>
      <Text label={t('The page now')} text={found.now} none={t('There is no such page now.')}/>
      <Text label={t('What comes back')} text={found.before} none={t('There was no page before this change, so it goes to the deleted pages.')}/></>}
    <div className="flex flex-wrap gap-2"><button type="button" className="btn" disabled={busy==='put'} onClick={close}>{t('Cancel')}</button>
      {found&&<button type="button" className="btn primary" disabled={!!busy} onClick={put}><Undo2/>{t('Put this back')}</button>}</div>
  </div>
}

function Difference({instance,path,revision}:{instance:string;path:string;revision:string}) {
  const api = useApi(), {t} = useI18n()
  const [found,setFound] = useState<MemoryPageVersion>(), [failure,setFailure] = useState('')
  useEffect(()=>{
    let gone = false
    api.pageVersion(instance,path,revision).then(version=>{ if (!gone) setFound(version) },error=>{ if (!gone) setFailure(errorMessage(error)) })
    return ()=>{ gone = true }
  },[api,instance,path,revision])
  if (failure) return <p role="alert">{failure}</p>
  if (!found) return <p role="status">{t('Loading…')}</p>
  if (found.diff===undefined) return <><p className="muted">{t('Another program changed the page right after this, so only the text from before is known.')}</p>
    <Text label={t('Before this change')} text={found.before} none={t('There was no page before this change.')}/></>
  return found.diff?<pre className="pipeline-text" tabIndex={0} aria-label={t('What was different')}>{found.diff.split('\n').map((line,index)=><span key={index} className="diff-line" data-mark={line[0]}>{line+'\n'}</span>)}</pre>
    :<p className="muted">{t('The text is the same.')}</p>
}

/** What a page was before each change, and the way back. `comparing` is one that the page has moved on from. */
export function PageVersions({instance,path,reading,seen,comparing,putBack,refresh}:Reading&{instance:string;path:string;seen:string|null;comparing?:string;putBack:PutBack;refresh:Refresh}) {
  const api = useApi(), {t,locale} = useI18n(), who = useWho()
  const [opened,setOpened] = useState(comparing!==undefined)
  const [limit,setLimit] = useState(PART)
  const [found,setFound] = useState<{versions:PageVersion[];total:number}>()
  const [failure,setFailure] = useState('')
  const [comparison,setComparison] = useState(comparing)
  useEffect(()=>{ if (comparing!==undefined) {setComparison(comparing);setOpened(true)} },[comparing])
  const [open,setOpen] = useState<string>()
  const {busy,error,run} = useAction()
  useEffect(()=>{
    if (!opened) return
    let gone = false
    api.pageVersions(instance,path,limit).then(list=>{ if (!gone) {setFound(list);setFailure('')} },error=>{ if (!gone) setFailure(errorMessage(error)) })
    return ()=>{ gone = true }
  },[api,instance,path,seen,reading,opened,limit])
  const back = ({revision,isNow}:PageVersion) => {
    if (!isNow) return setComparison(revision)
    void run('back',()=>putBack({path,revision}).catch(error=>{ if ((error as {page?:unknown}).page) setComparison(revision); else throw error }))
  }
  return <Disclosure title={t('Earlier versions')} defaultOpen={opened} onOpen={setOpened}>
    <div className="space-y-3">
      {(failure||error)&&<p role="alert">{failure||error}</p>}
      {comparison&&<Compare key={comparison} instance={instance} path={path} revision={comparison} close={()=>setComparison(undefined)} putBack={putBack} refresh={refresh}/>}
      {!found?!failure&&<p role="status">{t('Loading…')}</p>:!found.total?<p className="muted">{t('No earlier versions.')}</p>:<>
        <p className="muted">{t('What you take out of a page stays in its earlier versions, until you remove them here or Solum does after the days in Settings, Advanced.')}</p>
        <ol className="space-y-3" aria-label={t('Changes of this page')}>{found.versions.map(version=><li key={version.revision} className="card !p-3 space-y-2">
          <p>{t(actions[version.action])} <span className="muted">· {who(version)} · {stamp(version.at,locale)}</span></p>
          {version.changedOutside&&<p className="muted">{t('After this, something else changed the page.')}</p>}
          <button type="button" className="btn" aria-expanded={open===version.revision} onClick={()=>setOpen(open===version.revision?undefined:version.revision)}>{t('What was different')}</button>
          {' '}{version.sameAsNow?<span className="muted">{t('The page has the text from before this now.')}</span>
            :<button type="button" className="btn" disabled={!!busy} onClick={()=>back(version)}><Undo2/>{t(version.there?'Put back the text from before this':'Take the page out again')}</button>}
          {open===version.revision&&<Difference instance={instance} path={path} revision={version.revision}/>}
        </li>)}</ol>
        {found.total>found.versions.length&&<button type="button" className="btn" onClick={()=>setLimit(limit+PART*5)}>{t('Show more')}</button>}
      </>}
      {found&&<Forget instance={instance} path={path} refresh={refresh} available={!failure&&found.total>0}/>}
    </div>
  </Disclosure>
}

function hasHistory(plan:MemoryForgetPlan) {
  return plan.versions+plan.proposals+plan.damagedLists+plan.otherFiles>0
}

function Forget({instance,path,refresh,available=true,button='Clear this page’s history…'}:{instance:string;path?:string;refresh:Refresh;available?:boolean;button?:MessageKey}) {
  const api = useApi(), {t,locale} = useI18n()
  const [plan,setPlan] = useState<MemoryForgetPlan>(), [done,setDone] = useState('')
  const {busy,error,run} = useAction()
  const count = (value:number) => formatNumber(locale,value)
  const lines:[number,MessageKey][] = plan?[[plan.pages,'Pages with earlier versions: {count}'],[plan.deletedPages,'Deleted pages, which cannot come back after this: {count}'],
    [plan.proposals,'Texts of proposals that you have decided on, with what the agents gave as evidence: {count}'],[plan.damagedLists,'Damaged lists of proposals that Solum had put aside: {count}'],[plan.otherFiles,'Leftover files that nothing uses any more: {count}']]:[]
  const any = !!plan&&hasHistory(plan)
  if (!available&&!done&&!error&&!busy) return null
  return <div className="space-y-2">
    {error&&<p role="alert">{error}</p>}
    {done&&<p role="status">{done}</p>}
    {!available?null:!plan?<button type="button" className="btn danger" disabled={!!busy} onClick={()=>void run('plan',async()=>{setDone('');setPlan(await api.planForget(instance,path))})}><Trash2/>{t(button)}</button>
      :<div role="group" aria-label={t('Permanent deletion')} className="card space-y-3">
        <p>{!any?t('There is no earlier version to remove.'):path===undefined?t('Permanently delete history for all pages in this memory?'):t('Permanently delete the history of {path}?',{path})}</p>
        {any&&<><ul className="list-disc ps-5 space-y-1">
          <li>{t('Earlier versions: {count}',{count:count(plan.versions)})}{plan.oldest&&' · '+t('The oldest version is from {date}.',{date:formatDate(locale,plan.oldest)})}</li>
          {lines.filter(([value,key])=>value&&!(path!==undefined&&key==='Pages with earlier versions: {count}')).map(([value,key])=><li key={key}>{t(key,{count:count(value)})}</li>)}
          <li>{t('What the search by meaning has stored of these texts')}</li></ul>
        <p>{t('The pages stay as they are now. After this, Solum cannot always tell any more who wrote which line.')}</p>
        <p>{t('Solum cannot reach these: backups from before, copies of this memory on other devices or in a cloud or sync folder, and what chats, records or an AI have taken from these pages.')}</p>
        {path!==undefined&&<p>{t('Earlier versions of other pages can have the same words. They stay.')}</p>}</>}
        {!!plan.waiting&&<p>{t('Proposals that still wait for you keep their text until you decide: {count}.',{count:count(plan.waiting)})}</p>}
        {!!plan.setAside.length&&<p className="break-words">{t('A restore or a repair has put an earlier workspace aside in the folder of this one, with its memory. Solum never deletes these folders: {names}',{names:plan.setAside.join(', ')})}</p>}
        <div className="actions"><button type="button" className="btn" disabled={!!busy} onClick={()=>setPlan(undefined)}>{t('Cancel')}</button>
          {any&&<button type="button" className="btn danger" disabled={!!busy} onClick={()=>void run('forget',async()=>{
            // Whatever happens, this list is over: it was carried out, or it does not hold any more.
            setPlan(undefined)
            const {versions,filesLeft} = await api.forgetPageVersions({instance,path,digest:plan.digest})
            setDone(t('Earlier versions deleted permanently: {count}.',{count:count(versions)})+(filesLeft?' '+t('Files that could not be removed: {count}. Try again later.',{count:count(filesLeft)}):''))
            await refresh()
          })}>{t(busy==='forget'?'Removing…':'Delete permanently')}</button>}</div>
      </div>}
  </div>
}

/** Asks before a page goes to the trash of its memory, and says which pages link to it. */
export function DeletePage({page,close,remove,refresh}:{page:MemoryPage;close:()=>void;remove:()=>Promise<void>;refresh:Refresh}) {
  const {t} = useI18n(), {busy,error,run} = useAction()
  const linking = [...new Map(page.backlinks.map(link=>[link.path,link.title])).entries()]
  return <div role="group" aria-label={t('Delete this page')} className="warning rounded-lg p-3 space-y-2">
    <p>{t('Delete “{title}”? You can bring it back under “Deleted pages and earlier versions”, for as long as the trash is kept.',{title:page.title})}</p>
    {!page.listed?<p>{t('This memory does not list its pages, so Solum cannot tell which ones link to it.')}</p>:!!linking.length&&<>
      <p>{t('These pages link to it, and their links will lead nowhere: {count}',{count:linking.length+(page.backlinkCount>page.backlinks.length?'+':'')})}</p>
      <ul className="list-disc ps-5">{linking.slice(0,LINKS_SHOWN).map(([path,title])=><li key={path}>{title} <span className="muted break-all">{path}</span></li>)}</ul>
      {linking.length>LINKS_SHOWN&&<p className="muted">{t('Only the first {count} are shown.',{count:LINKS_SHOWN})}</p>}</>}
    {error&&<p role="alert">{error}</p>}
    <div className="flex gap-2"><button type="button" className="btn" disabled={!!busy} onClick={close}>{t('Cancel')}</button>
      {/* After a refusal the page on the screen is another one, so the question is over. */}
      {!error&&<button type="button" className="btn danger" disabled={!!busy} onClick={()=>void run('delete',async()=>{
        try { await remove() }
        catch (failure) { if ((failure as {status?:number}).status===409) await refresh(); throw failure }
      })}>{t('Delete')}</button>}</div>
  </div>
}

/** The trash of this memory, and the earlier versions of all its pages. */
export function KeptPages({instance,reading,busy:locked,putBack,refresh}:Reading&{instance:string;busy:boolean;putBack:PutBack;refresh:Refresh}) {
  const api = useApi(), {t,locale} = useI18n(), who = useWho()
  const [opened,setOpened] = useState(false)
  const [pages,setPages] = useState<DeletedPage[]>(), [failure,setFailure] = useState('')
  const [available,setAvailable] = useState(false)
  const request = useRef(0)
  const {busy,error,run} = useAction()
  const load = async () => {
    const id = ++request.current
    setAvailable(false)
    setFailure('')
    try {
      const {pages} = await api.deletedMemoryPages(instance)
      if (id!==request.current) return
      setPages(pages)
      // An empty trash can still have revisions of live pages or retained proposals.
      const any = pages.length>0 || hasHistory(await api.planForget(instance))
      if (id===request.current) setAvailable(any)
    } catch (error) {
      if (id===request.current) setFailure(errorMessage(error))
    }
  }
  useEffect(()=>{
    if (opened) void load()
    return ()=>{ request.current++ }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  },[api,instance,opened,reading])
  const after = async() => { await refresh(); await load() }
  return <Disclosure title={t('Deleted pages and earlier versions')} onOpen={setOpened}>
    <div className="space-y-3">
      {(failure||error)&&<p role="alert">{failure||error}</p>}
      {!pages?!failure&&<p role="status">{t('Loading…')}</p>:!pages.length?<p className="muted">{t('No deleted pages.')}</p>
        :<ul className="space-y-2" aria-label={t('Deleted pages')}>{pages.map(page=><li key={page.revision} className="card !p-3 space-y-2">
          <div className="flex flex-wrap items-center gap-2"><div className="flex-1 min-w-40 break-words"><p className="font-medium">{page.title}</p>
            <p className="muted break-all">{page.path} · {t('Deleted {date}',{date:stamp(page.at,locale)})} · {who(page)}</p></div>
            <button type="button" className="btn" disabled={!!busy||locked} aria-label={t('Restore {title}',{title:page.title})} onClick={()=>void run('restore',async()=>{ await putBack({path:page.path,revision:page.revision}); await load() })}>{t('Restore')}</button></div>
          <Forget instance={instance} path={page.path} refresh={after} button="Delete permanently"/>
        </li>)}</ul>}
      {pages&&<Forget instance={instance} refresh={after} available={available} button="Clear all page history…"/>}
    </div>
  </Disclosure>
}
