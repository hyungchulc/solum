import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import { CalendarDays, ChevronLeft, ChevronRight, FileText, Folder, Link2, Pencil, Plus } from 'lucide-react'
import { api, type MemoryAdapterStatus, type MemoryPage, type MemoryPageList } from '../api'
import { useI18n, type MessageKey } from '../i18n'
import { CopyButton, Markdown } from './Markdown'
import { layers } from './memoryLayers'
import { dayKey, errorMessage, shortDate } from './ui'

const PART = 50
const layerOrder = Object.keys(layers) as (keyof typeof layers)[]

/** What the user writes. `seen` stands for the text it started from, or is null when there was no page. */
interface Draft { instance:string; path:string; text:string; base:string; seen:string|null; crlf:boolean }
/** Kept while the user is in another view, so that going there loses nothing. */
let kept:Draft|undefined

/** A text field knows only one kind of line end, so the page gets its own back when it is saved. */
const draftOf = (instance:string,{path,content,seen}:Pick<MemoryPage,'path'|'content'|'seen'>):Draft => {
  const text = content.replace(/\r\n/g,'\n')
  return {instance,path,text,base:text,seen,crlf:text!==content&&!/(^|[^\r])\n/.test(content)}
}
const composes = (event:KeyboardEvent) => event.nativeEvent.isComposing||event.keyCode===229
const nameOf = (path:string) => path.split('/').pop()!.replace(/\.md$/,'')
const shifted = (day:string,days:number) => { const date = new Date(day+'T00:00:00Z'); date.setUTCDate(date.getUTCDate()+days); return date.toISOString().slice(0,10) }

type Shown = {path:string; page?:MemoryPage; missing?:boolean; error?:string}
type Notice = {key:MessageKey; params?:Record<string,string>}

/** Reads and changes the pages of one connection of a memory. Another connection needs another key. */
export function MemoryPages({memory,requested,refresh}:{memory:MemoryAdapterStatus; requested?:{path:string}; refresh:()=>Promise<void>}) {
  const {t,locale} = useI18n()
  const {instance=''} = memory
  const [list,setList] = useState<MemoryPageList>()
  const [listError,setListError] = useState('')
  const [shown,setShown] = useState<Shown|undefined>(()=>kept?.instance===instance?{path:kept.path}:undefined)
  const [draft,setDraft] = useState(()=>kept?.instance===instance?kept:undefined)
  /** Written for a connection that is gone. It can only be copied. */
  const [left,setLeft] = useState(()=>kept&&kept.instance!==instance?kept:undefined)
  /** What is stored now instead of the text that the draft started from. */
  const [conflict,setConflict] = useState<{content:string|null; seen:string|null}>()
  const [preview,setPreview] = useState(false)
  const [saving,setSaving] = useState(false)
  const [notice,setNotice] = useState<Notice>()
  const [error,setError] = useState('')
  const [history,setHistory] = useState<string[]>([])
  const [filter,setFilter] = useState('')
  const [counts,setCounts] = useState<Partial<Record<string,number>>>({})
  /** Where the user wants to go while the draft is not saved. */
  const [leaving,setLeaving] = useState<()=>void>()
  const newest = useRef(0)
  const place = useRef<HTMLElement>(null)
  const dirty = !!draft&&draft.text!==draft.base
  const {page} = shown??{}

  const latest = useRef<Draft>(undefined)
  latest.current = dirty ? draft : left
  useEffect(()=>{
    kept = undefined
    return ()=>{ kept = latest.current }
  },[])

  const failed = (failure:unknown) => {
    // Another memory, or the same one connected again. The rest of the app does not know it yet.
    if ((failure as {status?:number}).status===409) void refresh()
    return errorMessage(failure)
  }
  async function load(path:string) {
    const mine = ++newest.current
    const result = await api.memoryPage(instance,path).then((page):Shown=>({path,page}),
      (failure):Shown=>failure?.status===404?{path,missing:true}:{path,error:failed(failure)})
    if (newest.current===mine) setShown(result)
  }
  // With each reading of the workspace, because other programs change pages too. What the user writes stays.
  useEffect(()=>{
    let gone = false
    api.memoryPages(instance).then(found=>{ if (!gone) {setList(found);setListError('')} },failure=>{ if (!gone) setListError(failed(failure)) })
    if (shown) void load(shown.path)
    return ()=>{ gone = true }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  },[memory])

  function show(path:string,back=false) {
    if (!back&&shown&&shown.path!==path) setHistory([...history,shown.path])
    setDraft(undefined);setConflict(undefined);setPreview(false);setLeaving(undefined);setError('');setNotice(undefined)
    setShown({path})
    void load(path)
  }
  /** Nothing that is not saved goes away without a question. */
  const leave = (go:()=>void) => { if (dirty) setLeaving(()=>go); else go() }
  const open = (path:string) => leave(()=>show(path))
  useEffect(()=>{
    if (!requested) return
    open(requested.path)
    place.current?.scrollIntoView?.({block:'start'})
    // eslint-disable-next-line react-hooks/exhaustive-deps
  },[requested])

  async function save(path:string,content:string,seen:string|null,done:MessageKey) {
    if (saving) return
    setSaving(true);setError('')
    try {
      const {saved,unchanged} = await api.saveMemoryPage({instance,path,content,seen})
      show(path)
      setNotice(unchanged?{key:'No changes to save.'}:saved?{key:done,params:{path}}:{key:'Sent to the approval queue. {path} changes after you approve it.',params:{path}})
      await refresh()
    } catch (failure) {
      const {page:stored} = failure as {page?:typeof conflict}
      // A new page that is there after all. The user wrote nothing yet, so it is simply shown.
      if (stored&&!draft) show(path)
      else if (stored) setConflict(stored)
      else setError(failed(failure))
    } finally {setSaving(false)}
  }
  const saveDraft = () => {
    if (!draft||!dirty) return
    // After a conflict the user has seen what is stored now, and decides about that text.
    void save(draft.path,draft.crlf?draft.text.replaceAll('\n','\r\n'):draft.text,conflict?conflict.seen:draft.seen,'Saved {path}.')
  }
  const stop = () => leave(()=>{setDraft(undefined);setConflict(undefined);setPreview(false);setLeaving(undefined)})
  const create = (path:string) => void save(path,'# '+nameOf(path)+'\n\n',null,'Created {path}.')
  const pathOf = (day:string) => list?.dailyNotes.find(({date})=>date===day)?.path??[list?.dailyFolder,day+'.md'].filter(Boolean).join('/')
  const openToday = () => leave(()=>{
    const today = dayKey(new Date()), path = pathOf(today)
    if (list?.dailyNotes.some(({date})=>date===today)||!list?.listed||readOnly) show(path)
    else create(path)
  })

  const groups = useMemo(()=>{
    const term = filter.trim().normalize('NFC').toLowerCase()
    const pages = (list?.pages??[]).filter(({title,path})=>!term||(title+' '+path).normalize('NFC').toLowerCase().includes(term))
    return layerOrder.map(layer=>({layer,pages:pages.filter(item=>item.layer===layer)})).filter(({pages})=>pages.length)
  },[list,filter])
  const readOnly = !!list?.readOnly
  const day = shown&&/(?:^|\/)(\d{4}-\d\d-\d\d)\.md$/.exec(shown.path)?.[1]
  const parts = shown?.path.replace(/\.md$/,'').split('/')??[]
  const current = (path:string) => path===shown?.path?'page' as const:undefined

  return <section ref={place} className="card memory-reader" aria-label={t('Memory pages')}>
    <div className="flex items-center justify-between gap-3 flex-wrap"><h2>{t('Memory pages')}</h2>
      <button className="btn" disabled={saving||!list} onClick={openToday}><CalendarDays/>{t('Today')}</button></div>
    {listError && <p role="alert">{listError}</p>}
    {left && <div className="warning rounded-lg p-3 space-y-2" role="group" aria-label={t('Text that was not saved')}>
      <p>{t('You wrote this for {path}, but that memory is no longer connected. It is not saved.',{path:left.path})}</p>
      <pre className="whitespace-pre-wrap max-h-64 overflow-auto text-xs" tabIndex={0}>{left.text}</pre>
      <div className="flex gap-2"><CopyButton text={left.text} label={t('Copy')}/><button className="btn" onClick={()=>setLeft(undefined)}>{t('Discard')}</button></div>
    </div>}
    <div className="memory-reader-grid">
      <div className="memory-browser" role="group" aria-label={t('Pages by layer')}>
        <input className="field" type="search" aria-label={t('Filter pages')} placeholder={t('Filter pages')} value={filter} onChange={event=>setFilter(event.target.value)}/>
        {list&&!list.listed && <p className="muted">{t('This memory does not list its pages. Open a page from search.')}</p>}
        {list?.listed&&!groups.length && <p className="muted">{t('No pages yet.')}</p>}
        {groups.map(({layer,pages})=>{
          const count = counts[layer]??PART
          return <div key={layer}>
            <h3 className="memory-layer-name"><Folder/>{t(layers[layer])}<span className="chip">{pages.length}</span></h3>
            <ul>{pages.slice(0,count).map(({path,title})=><li key={path}>
              <button type="button" className="memory-page-item" aria-current={current(path)} title={path} onClick={()=>open(path)}><FileText/><span>{title}</span></button></li>)}</ul>
            {pages.length>count && <button className="btn" onClick={()=>setCounts({...counts,[layer]:count+PART*4})}>{t('Show more')}</button>}
          </div>
        })}
        {!!list?.dailyNotes.length && <div className="border-t pt-3">
          <h3 className="memory-layer-name"><CalendarDays/>{t('Recent daily notes')}</h3>
          <ul>{list.dailyNotes.slice(0,7).map(({date,path})=><li key={path}><button type="button" className="memory-page-item" aria-current={current(path)} onClick={()=>open(path)}>
            <span className="tabular-nums me-auto">{date}</span><span className="muted">{shortDate(date,locale)}</span></button></li>)}</ul>
        </div>}
      </div>

      <div className="memory-page space-y-3">
        {!shown ? <p className="muted">{t('Choose a page, or open a search result, to read it here.')}</p> : <>
          <div className="flex items-center gap-2 flex-wrap">
            <button className="icon" aria-label={t('Back')} title={t('Back')} disabled={!history.length} onClick={()=>leave(()=>{ setHistory(history.slice(0,-1)); show(history.at(-1)!,true) })}><ChevronLeft/></button>
            <ol className="memory-crumbs" aria-label={t('Breadcrumbs')}>{parts.map((part,i)=><li key={i}>{i>0&&<ChevronRight/>}<span>{i===parts.length-1&&page?page.title:part}</span></li>)}</ol>
            {page && <span className="chip">{t(layers[page.layer])}</span>}
            {page&&!draft&&!readOnly && <button className="btn" onClick={()=>{setNotice(undefined);setDraft(draftOf(instance,page))}}><Pencil/>{t('Edit')}</button>}
            {draft && <><button className="btn" aria-pressed={preview} onClick={()=>setPreview(!preview)}>{t(preview?'Write':'Preview')}</button>
              <button className="btn" disabled={saving} onClick={stop}>{t('Cancel')}</button>
              <button className="btn primary" disabled={saving||!dirty} onClick={saveDraft}>{t(saving?'Saving…':conflict?'Save mine instead':'Save')}</button></>}
          </div>
          {day && <div className="flex items-center gap-3">
            <button className="btn" onClick={()=>open(pathOf(shifted(day,-1)))}><ChevronLeft/>{t('Previous day')}</button><span className="tabular-nums">{day}</span>
            <button className="btn" onClick={()=>open(pathOf(shifted(day,1)))}>{t('Next day')}<ChevronRight/></button></div>}
          {readOnly && <p className="muted">{t('This memory is read-only in Solum.')}</p>}
          {leaving && <div role="alertdialog" aria-label={t('Your changes to this page are not saved.')} className="warning rounded-lg p-3 space-y-2">
            <p>{t('Your changes to this page are not saved.')}</p>
            <div className="flex gap-2"><button className="btn" autoFocus onClick={()=>setLeaving(undefined)}>{t('Keep writing')}</button>
              <button className="btn text-destructive" onClick={leaving}>{t('Discard')}</button></div></div>}
          {conflict&&draft && <div className="card !p-3 space-y-2">
            <p role="alert">{t(conflict.content===null?'This page was removed elsewhere while it was open here. Nothing was saved.':'This page was changed elsewhere while it was open here. Nothing was saved. This is what is stored now:')}</p>
            {conflict.content!==null && <pre className="whitespace-pre-wrap max-h-64 overflow-auto text-xs" tabIndex={0} aria-label={t('What is stored now')}>{conflict.content}</pre>}
            <button className="btn" disabled={saving} onClick={()=>show(draft.path)}>{t('Go on with what is stored')}</button></div>}
          {error && <p role="alert">{error}</p>}
          {notice && <p role="status" className="text-accent">{t(notice.key,notice.params)}</p>}
          {shown.error && <p role="alert">{shown.error}</p>}
          {draft ? preview ? <article><Markdown text={draft.text} pages={{links:page?.links??[]}}/></article>
            : <textarea className="field memory-editor" autoFocus spellCheck={false} aria-label={t('Markdown source of {path}',{path:draft.path})} value={draft.text}
                onChange={event=>setDraft({...draft,text:event.target.value})} onKeyDown={event=>{
                  if (composes(event)) return
                  if ((event.metaKey||event.ctrlKey)&&!event.altKey&&!event.shiftKey&&event.key.toLowerCase()==='s') {event.preventDefault();saveDraft()}
                  if (event.key==='Escape') {event.preventDefault();stop()}
                }}/>
            : page ? <article><Markdown text={page.content} pages={{links:page.links,open}}/></article>
            : shown.missing ? <><p>{t('{path} does not exist yet.',{path:shown.path})}</p>
                {!readOnly && <button className="btn primary" disabled={saving} onClick={()=>create(shown.path)}><Plus/>{t('Create this page')}</button>}</>
            : !shown.error && <p className="muted" role="status">{t('Loading…')}</p>}
        </>}
      </div>

      <aside className="memory-backlinks" aria-label={t('Backlinks')}>
        <h3 className="memory-layer-name"><Link2/>{t('Backlinks')}{page?.listed&&<span className="chip">{page.backlinkCount}</span>}</h3>
        {!page ? <p className="muted">{t('Open a page to see what links to it.')}</p>
          : !page.listed ? <p className="muted">{t('This memory does not list its pages, so backlinks are not available.')}</p>
          : !page.backlinks.length ? <p className="muted">{t('No page links here yet.')}</p>
          : <><ul>{page.backlinks.map(({path,line,title,excerpt})=><li key={path+':'+line}><button type="button" className="memory-backlink" onClick={()=>open(path)}>
              <strong>{title}</strong><span className="muted line-clamp-3">{excerpt}</span><span className="muted text-xs break-all">{path} · {t('Line {line}',{line})}</span></button></li>)}</ul>
            {page.backlinkCount>page.backlinks.length && <p className="muted">{t('Only the first {count} are shown.',{count:page.backlinks.length})}</p>}</>}
      </aside>
    </div>
  </section>
}
