import { useEffect, useMemo, useRef, useState, useSyncExternalStore, type KeyboardEvent } from 'react'
import { CalendarDays, ChevronLeft, ChevronRight, Folder, Link2, Pencil, Plus, Trash2, Undo2 } from 'lucide-react'
import { type MemoryAdapterStatus, type MemoryPage, type MemoryPageList } from '../api'
import { useApi } from '../workspace'
import { useI18n, type MessageKey } from '../i18n'
import { isImeEvent } from '../commandPalette'
import { pressed } from '../shortcuts'
import { CopyButton, Markdown } from './Markdown'
import { layers } from './memoryLayers'
import { DeletePage, KeptPages, PageVersions, type PutBack } from './MemoryVersions'
import { MemoryGraph } from './MemoryGraph'
import {FolderBranches,memoryFolderTree,PageLinkMap} from './MemoryStructure'
import { dayKey, errorMessage, shortDate } from './ui'
import { ContextMenuArea, type ContextMenuItem } from '../contextMenu'
import { copyText, withMemoryTitle } from '../contextMenus'
import { RenameDialog } from './RenameDialog'

const PART = 50
const layerOrder = Object.keys(layers) as (keyof typeof layers)[]

/** What the user writes. `seen` stands for the text it started from, or is null when there was no page. */
interface Draft {
  workspace:string; instance:string; path:string; text:string; base:string; seen:string|null; crlf:boolean
  /** A save that solumd has not answered yet. It gives what went wrong, if anything did. */
  saving?:Promise<{failure?:unknown}>
}
/**
 * Every text that is not saved, by its workspace and connection. It is put here with each key, and stays until it is saved or
 * the user lets go of it. So neither another view nor another memory loses it, and another workspace never sees it. It is never
 * written to the disk.
 */
export const memoryDrafts = (()=>{
  const texts = new Map<string,Draft>(), watchers = new Set<()=>void>()
  let all:Draft[] = []
  const changed = () => { all = [...texts.values()];watchers.forEach(tell=>tell()) }
  const keyOf = ({workspace,instance}:Pick<Draft,'workspace'|'instance'>) => JSON.stringify([workspace,instance])
  return {
    all:()=>all,
    get:(place:Pick<Draft,'workspace'|'instance'>)=>texts.get(keyOf(place)),
    set(draft:Draft) { texts.set(keyOf(draft),draft);changed() },
    delete(place:Pick<Draft,'workspace'|'instance'>) { if (texts.delete(keyOf(place))) changed() },
    clear() { texts.clear();changed() },
    watch(tell:()=>void) { watchers.add(tell); return ()=>{ watchers.delete(tell) } },
  }
})()

/** A text field knows only one kind of line end, so the page gets its own back when it is saved. */
const draftOf = (workspace:string,instance:string,{path,content,seen}:Pick<MemoryPage,'path'|'content'|'seen'>):Draft => {
  const text = content.replace(/\r\n/g,'\n')
  return {workspace,instance,path,text,base:text,seen,crlf:text!==content&&!/(^|[^\r])\n/.test(content)}
}
const nameOf = (path:string) => path.split('/').pop()!.replace(/\.md$/,'')
const shifted = (day:string,days:number) => { const date = new Date(day+'T00:00:00Z'); date.setUTCDate(date.getUTCDate()+days); return date.toISOString().slice(0,10) }

type Shown = {path:string; page?:MemoryPage; missing?:boolean; error?:string}
/** `undo` is the change that this tells of. Going back from it is a change like any other. */
type Notice = {key:MessageKey; params?:Record<string,string>; undo?:{path:string;revision:string}}

const lettersOf = (text:string) => text.normalize('NFC').replace(/[^\p{L}\p{N}]+/gu,'')

/** Reads and changes the pages of one connection of a memory. Another workspace or connection needs another key. */
export function MemoryPages({workspace,memory,requested,refresh}:{workspace:string; memory:MemoryAdapterStatus; requested?:{path:string;line?:number}; refresh:()=>Promise<void>}) {
  const api = useApi()
  const {t,locale} = useI18n()
  const {instance=''} = memory, here = {workspace,instance}
  const [list,setList] = useState<MemoryPageList>()
  const [listError,setListError] = useState('')
  const [draft,setDraftHere] = useState(()=>memoryDrafts.get(here))
  const [shown,setShown] = useState<Shown|undefined>(draft&&{path:draft.path})
  /** Written in this workspace for other connections. Here they can only be copied. */
  const others = useSyncExternalStore(memoryDrafts.watch,memoryDrafts.all).filter(item=>item.workspace===workspace&&item.instance!==instance)
  /** What is stored now instead of the text that the draft started from. */
  const [conflict,setConflict] = useState<{content:string|null; seen:string|null}>()
  const [preview,setPreview] = useState(false)
  const [saving,setSaving] = useState(!!draft?.saving)
  /** The state above is for the screen. Two keys can arrive before it is there. */
  const busy = useRef(saving)
  const [notice,setNotice] = useState<Notice>()
  const [error,setError] = useState('')
  const [history,setHistory] = useState<string[]>([])
  const [filter,setFilter] = useState('')
  const [renaming, setRenaming] = useState<{ path: string; title: string }>()
  const [renamingBusy, setRenamingBusy] = useState(false), [renamingError, setRenamingError] = useState('')
  const [selectedBranch,setSelectedBranch]=useState<string>()
  const forest=memory.kind==='memory-forest'
  const [counts,setCounts] = useState<Partial<Record<string,number>>>({})
  /** Where the user wants to go while the draft is not saved. */
  const [leaving,setLeaving] = useState<()=>void>()
  /** The page that the user was asked about, as it was then. */
  const [deleting,setDeleting] = useState<MemoryPage>()
  /** A change that was not put back at once, because the page has another text by now. */
  const [comparing,setComparing] = useState<{path:string;revision:string}>()
  const newest = useRef(0)
  /** The page that was asked for from outside while a save was under way. */
  const next = useRef<string>(undefined)
  const alive = useRef(false)
  useEffect(()=>{ alive.current = true; return ()=>{ alive.current = false } },[])
  const reader = useRef<HTMLDivElement>(null)
  const place = useRef<HTMLElement>(null), reading = useRef<HTMLElement>(null)
  const dirty = !!draft&&draft.text!==draft.base
  const {page} = shown??{}

  function setDraft(next?:Draft) {
    if (next&&next.text!==next.base) memoryDrafts.set(next)
    else memoryDrafts.delete(here)
    setDraftHere(next)
  }
  useEffect(()=>{
    if (!draft?.saving) return
    // Saved from here before the user went to another view and came back.
    let gone = false
    void draft.saving.then(({failure})=>{
      if (gone) return
      busy.current = false;setSaving(false)
      const still = memoryDrafts.get(here)
      if (still) {setDraftHere(still);notSaved(failure)}
      else show(asked()??draft.path)
    })
    return ()=>{ gone = true }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  },[])

  const failed = (failure:unknown) => {
    // Another memory, or the same one connected again. The rest of the app does not know it yet.
    if ((failure as {status?:number}).status===409) void refresh()
    return errorMessage(failure)
  }
  const same = <T extends {instance:string}>(found:T) => { if (found.instance!==instance) throw Error(t('This answer is from another memory.')); return found }
  async function load(path:string) {
    const mine = ++newest.current
    const result = await api.memoryPage(instance,path).then(same).then((page):Shown=>({path,page}),
      (failure):Shown=>failure?.status===404?{path,missing:true}:{path,error:failed(failure)})
    if (newest.current===mine) setShown(result)
  }
  // With each reading of the workspace, because other programs change pages too. What the user writes stays.
  useEffect(()=>{
    let gone = false, timer:ReturnType<typeof setTimeout>|undefined
    const look = () => void api.memoryPages(instance,true).then(same).then(found=>{
      if (gone) return
      setList(found);setListError('')
      if (found.reading) timer = setTimeout(look,1000)
    }).catch(failure=>{ if (!gone) setListError(failed(failure)) })
    look()
    if (shown) void load(shown.path)
    return ()=>{ gone = true;clearTimeout(timer) }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  },[memory])

  function show(path:string,back=false) {
    if (!back&&shown&&shown.path!==path) setHistory([...history,shown.path])
    setDraft(undefined);setConflict(undefined);setPreview(false);setLeaving(undefined);setError('');setNotice(undefined);setDeleting(undefined);setComparing(undefined)
    setShown({path})
    void load(path)
  }
  /** Nothing that is not saved goes away without a question, and nothing at all while it is being saved. */
  const leave = (go:()=>void) => { if (busy.current) return; if (dirty) setLeaving(()=>go); else go() }
  const open = (path:string) => leave(()=>show(path))
  useEffect(()=>{
    if (!requested) return
    if (busy.current) next.current = requested.path
    else open(requested.path)
    place.current?.scrollIntoView?.({block:'start'})
    // eslint-disable-next-line react-hooks/exhaustive-deps
  },[requested])

  /** The line that an answer has something from. The page is shown as it reads, so its place there is found by its letters. */
  const line = requested?.line!==undefined&&requested.path===shown?.path ? page?.content.split(/\r?\n/)[requested.line-1] : undefined
  useEffect(()=>{
    const wanted = line&&lettersOf(line)
    if (!wanted||draft) return
    const found = [...reading.current?.querySelectorAll<HTMLElement>('h1,h2,h3,h4,h5,h6,p,li,td,th,pre,blockquote')??[]].filter(item=>lettersOf(item.textContent??'').includes(wanted)).at(-1)
    if (!found) return
    found.tabIndex = -1;found.scrollIntoView?.({block:'center'});found.focus()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  },[requested,line])

  const asked = () => { const path = next.current; next.current = undefined; return path }
  function notSaved(failure:unknown) {
    const {page:stored} = failure as {page?:typeof conflict}
    if (stored) setConflict(stored)
    else setError(failed(failure))
    const path = asked()
    if (path!==undefined) setLeaving(()=>()=>show(path))
  }
  async function save(path:string,content:string,seen:string|null,done:MessageKey) {
    if (busy.current) return
    busy.current = true
    setSaving(true);setError('');setLeaving(undefined)
    const answer = api.saveMemoryPage({instance,path,content,seen})
    if (draft) {
      // The user can be elsewhere, or back again, by the time it answers.
      const settle = (failure?:unknown) => {
        if (memoryDrafts.get(here)===mine) { if (failure) memoryDrafts.set(draft); else memoryDrafts.delete(here) }
        return {failure}
      }
      const mine:Draft = {...draft,saving:answer.then(()=>settle(),settle)}
      memoryDrafts.set(mine)
    }
    try {
      const {saved,unchanged} = await answer
      if (!alive.current) return await refresh()
      show(asked()??path)
      setNotice(unchanged?{key:'No changes to save.'}:saved?{key:done,params:{path}}:{key:'Sent to the approval queue. {path} changes after you approve it.',params:{path}})
      await refresh()
    } catch (failure) {
      if (!alive.current) return
      // A new page that is there after all. The user wrote nothing yet, so it is simply shown.
      if (!draft&&(failure as {page?:unknown}).page) show(path)
      else notSaved(failure)
    } finally {
      busy.current = false
      if (alive.current) setSaving(false)
    }
  }
  /** Changes the page as a whole, with nothing else under way. Afterwards it can be taken back with one press. */
  async function changePage(path:string,change:()=>Promise<Notice>) {
    if (busy.current) return
    busy.current = true;setSaving(true);setError('')
    try {
      const notice = await change()
      if (alive.current) {
        // The page stays on the screen until it is read again, and so does what is open below it.
        if (shown?.path===path) {setDeleting(undefined);setComparing(undefined);await load(path)} else show(path)
        setNotice(notice)
      }
      await refresh()
    } finally { busy.current = false; if (alive.current) setSaving(false) }
  }
  const putBack:PutBack = ({path,revision,seen}) => changePage(path,async()=>({key:'{path} is as it was before that change.',params:{path},undo:await api.putPageBack({instance,path,revision,...(seen!==undefined&&{seen})})}))
  const undo = (change:{path:string;revision:string}) => putBack(change).catch((failure:unknown)=>{
    if (!alive.current) return
    // Somebody has changed it meanwhile, so both texts are shown before anything happens.
    if ((failure as {page?:unknown}).page) {setNotice(undefined);setComparing(change)} else setError(failed(failure))
  })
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
    if (!forest) {
      const matches = selectedBranch ? pages.filter(page => page.path.startsWith(selectedBranch + '/')) : pages
      return matches.length ? [{layer:'wiki' as const, pages:matches}] : []
    }
    return layerOrder.filter(layer=>!selectedBranch||layer===selectedBranch).map(layer=>({layer,pages:pages.filter(item=>item.layer===layer)})).filter(({pages})=>pages.length)
  },[list,filter,forest,selectedBranch])
  const readOnly = !!list?.readOnly
  const day = shown&&/(?:^|\/)(\d{4}-\d\d-\d\d)\.md$/.exec(shown.path)?.[1]
  const parts = shown?.path.replace(/\.md$/,'').split('/')??[]
  const current = (path:string) => path===shown?.path?'page' as const:undefined
  /** Changes the heading that names the page, with the text that is stored now. */
  async function renamePage(name: string) {
    const target = renaming
    if (!target || renamingBusy) return
    setRenamingBusy(true); setRenamingError('')
    try {
      const page = await same(await api.memoryPage(instance, target.path))
      const content = withMemoryTitle(page.content, name)
      if (content !== page.content) {
        await api.saveMemoryPage({ instance, path: target.path, content, seen: page.seen })
        if (shown?.path === target.path) void load(target.path)
        await refresh()
      }
      setRenaming(undefined)
    } catch (failure) { setRenamingError(failed(failure)) }
    finally { setRenamingBusy(false) }
  }
  /** Moves a page to the trash of its memory, as the Delete button does, with its Undo. */
  async function trashPage(path: string) {
    if (busy.current) return
    busy.current = true; setSaving(true); setError(''); setNotice(undefined)
    try {
      const page = await same(await api.memoryPage(instance, path))
      const undo = await api.deleteMemoryPage({ instance, path, seen: page.seen })
      setDraft(undefined); setDeleting(undefined); setComparing(undefined)
      if (shown?.path === path) await load(path)
      setNotice({ key: '“{title}” is deleted.', params: { title: page.title }, undo })
      await refresh()
    } catch (failure) { if (alive.current) setError(failed(failure)) }
    finally { busy.current = false; if (alive.current) setSaving(false) }
  }
  /** The menu of a page in the list on a right click: Open, Copy link, Rename, Move to trash. */
  const pageMenu = (path: string) => () => {
    const title = list?.pages.find(item => item.path === path)?.title ?? nameOf(path)
    const editing = !!draft && shown?.path === path
    return [
      { id: 'open', label: t('Open'), run: () => open(path) },
      { id: 'copy-link', label: t('Copy link'), run: () => { void copyText(`[[${path.replace(/\.md$/, '')}]]`) } },
      { id: 'rename', label: t('Rename'), disabled: readOnly || editing, run: () => { setRenamingError(''); setRenaming({ path, title }) } },
      { id: 'trash', label: t('Move to trash'), disabled: readOnly || list?.versions !== 'kept' || editing, run: () => { void trashPage(path) } },
    ] satisfies ContextMenuItem[]
  }

  return <section ref={place} className="card memory-reader" aria-label={t('Memory pages')}>
    <div className="flex items-center justify-between gap-3 flex-wrap"><h2>{t('Memory pages')}</h2>
      <button className="btn" disabled={saving||!list} onClick={openToday}><CalendarDays/>{t('Today')}</button></div>
    {listError && <p role="alert">{listError}</p>}
    {/* A page that was moved to the trash from the list, while no page is open, says so here with its Undo. */}
    {notice && !shown && <div className="flex flex-wrap items-center gap-2"><p role="status" className="text-accent">{t(notice.key,notice.params)}</p>{notice.undo&&<button type="button" className="btn" disabled={saving} onClick={()=>void undo(notice.undo!)}><Undo2/>{t('Undo')}</button>}</div>}
    {others.map(other=><div key={other.instance} className="warning rounded-lg p-3 space-y-2" role="group" aria-label={t('Text that was not saved')}>
      <p>{other.saving?t('Saving…'):t('You wrote this for {path} in another memory, and it is not saved. It is in the editor again when you switch back, unless that memory was connected again meanwhile.',{path:other.path})}</p>
      <pre className="whitespace-pre-wrap max-h-64 overflow-auto text-xs" tabIndex={0}>{other.text}</pre>
      <div className="flex gap-2"><CopyButton text={other.text} label={t('Copy')}/>{!other.saving&&<button className="btn" onClick={()=>memoryDrafts.delete(other)}>{t('Discard')}</button>}</div>
    </div>)}
    {list?.listed&&!listError&&<MemoryGraph list={list} groups={groups} kind={memory.kind} filter={filter} search={setFilter} branch={selectedBranch} choose={setSelectedBranch}
      current={page} reset={()=>{setSelectedBranch(undefined);setFilter('')}} open={path=>{
        if (busy.current) return
        if (shown?.path !== path) open(path)
        reader.current?.scrollIntoView?.({block:'start'})
        reader.current?.focus({preventScroll:true})
      }}/>}
    <div className="memory-reader-grid" aria-busy={saving}>
      <div className="memory-browser" role="group" aria-label={t(forest?'Pages by layer':'Pages by folder')}>
        <input className="field" type="search" aria-label={t('Filter pages')} placeholder={t('Filter pages')} value={filter} onChange={event=>setFilter(event.target.value)}/>
        {list&&!list.listed && <p className="muted">{t('This memory does not list its pages. Open a page from search.')}</p>}
        {!!list?.unreadable?.length && <p role="status" className="muted break-all">{t('These cannot be read at the moment, so they are missing here and in the search: {paths}',{paths:list.unreadable.slice(0,5).join(', ')+(list.unreadable.length>5?', …':'')})}</p>}
        {!!list?.reading && <p role="status" className="muted">{t('Solum is still reading the titles. Until then, {count} pages are listed by their file names.',{count:list.reading})}</p>}
        {list?.listed&&!groups.length && <p className="muted">{t(selectedBranch||filter.trim()?'No pages match this view.':'No pages yet.')}</p>}
        {groups.map(({layer,pages})=>{
          const count = counts[layer]??PART
          return <div key={layer}>
            <h3 className="memory-layer-name"><Folder/>{t(forest?layers[layer]:'Folders')}<span className="chip">{pages.length}</span></h3>
            <FolderBranches tree={memoryFolderTree(pages,new Set(pages.slice(0,count).map(page=>page.path)),forest)} open={open} current={current} menu={pageMenu}/>
            {pages.length>count && <button className="btn" onClick={()=>setCounts({...counts,[layer]:count+PART*4})}>{t('Show more')}</button>}
          </div>
        })}
        {(!selectedBranch||forest&&selectedBranch==='daily')&&!!list?.dailyNotes.length && <div className="border-t pt-3">
          <h3 className="memory-layer-name"><CalendarDays/>{t('Recent daily notes')}</h3>
          <ul>{list.dailyNotes.slice(0,7).map(({date,path})=><ContextMenuArea as="li" key={path} items={pageMenu(path)}><button type="button" className="memory-page-item" aria-current={current(path)} onClick={()=>open(path)}>
            <span className="tabular-nums me-auto">{date}</span><span className="muted">{shortDate(date,locale)}</span></button></ContextMenuArea>)}</ul>
        </div>}
      </div>

      <div ref={reader} tabIndex={-1} className="memory-page space-y-3">
        {!shown ? <p className="muted">{t('Choose a page, or open a search result, to read it here.')}</p> : <>
          <div className="flex items-center gap-2 flex-wrap">
            <button className="icon" aria-label={t('Back')} title={t('Back')} disabled={!history.length||saving} onClick={()=>leave(()=>{ setHistory(history.slice(0,-1)); show(history.at(-1)!,true) })}><ChevronLeft/></button>
            <ol className="memory-crumbs" aria-label={t('Breadcrumbs')}>{parts.map((part,i)=><li key={i}>{i>0&&<ChevronRight/>}<span>{i===parts.length-1&&page?page.title:part}</span></li>)}</ol>
            {page && <span className="chip">{t(layers[page.layer])}</span>}
            {page&&!draft&&!readOnly && <button className="btn" disabled={saving} onClick={()=>{setNotice(undefined);setDeleting(undefined);setComparing(undefined);setDraft(draftOf(workspace,instance,page))}}><Pencil/>{t('Edit')}</button>}
            {page?.mayDelete&&!draft&&!deleting && <button className="btn" disabled={saving} onClick={()=>{setNotice(undefined);setDeleting(page)}}><Trash2/>{t('Delete')}</button>}
            {draft && <><button className="btn" aria-pressed={preview} onClick={()=>setPreview(!preview)}>{t(preview?'Write':'Preview')}</button>
              <button className="btn" disabled={saving} onClick={stop}>{t('Cancel')}</button>
              <button className="btn primary" disabled={saving||!dirty} onClick={saveDraft}>{t(saving?'Saving…':conflict?'Save mine instead':'Save')}</button></>}
          </div>
          {day && <div className="flex items-center gap-3">
            <button className="btn" onClick={()=>open(pathOf(shifted(day,-1)))}><ChevronLeft/>{t('Previous day')}</button><span className="tabular-nums">{day}</span>
            <button className="btn" onClick={()=>open(pathOf(shifted(day,1)))}>{t('Next day')}<ChevronRight/></button></div>}
          {readOnly && <p className="muted">{t('This memory is read-only in Solum.')}</p>}
          {list?.versions==='elsewhere' && <p className="muted">{t('Its pages are looked after outside Solum. So Solum keeps no earlier versions of them and cannot delete them.')}</p>}
          {list?.versions==='plugin' && <p className="muted">{t('A plugin keeps these pages. Solum cannot know what it does with them, so it offers no earlier versions and no deleting here.')}</p>}
          {deleting&&!draft && <DeletePage key={deleting.seen} page={deleting} close={()=>setDeleting(undefined)} refresh={refresh} remove={()=>changePage(deleting.path,async()=>({key:'“{title}” is deleted.',params:{title:deleting.title},undo:await api.deleteMemoryPage({instance,path:deleting.path,seen:deleting.seen})}))}/>}
          {leaving && <div role="alertdialog" aria-label={t('Your changes to this page are not saved.')} className="warning rounded-lg p-3 space-y-2">
            <p>{t('Your changes to this page are not saved.')}</p>
            <div className="flex gap-2"><button className="btn" autoFocus onClick={()=>setLeaving(undefined)}>{t('Keep writing')}</button>
              <button className="btn text-destructive" onClick={leaving}>{t('Discard')}</button></div></div>}
          {conflict&&draft && <div className="card !p-3 space-y-2">
            <p role="alert">{t(conflict.content===null?'This page was removed elsewhere while it was open here. Nothing was saved.':'This page was changed elsewhere while it was open here. Nothing was saved. This is what is stored now:')}</p>
            {conflict.content!==null && <pre className="whitespace-pre-wrap max-h-64 overflow-auto text-xs" tabIndex={0} aria-label={t('What is stored now')}>{conflict.content}</pre>}
            <button className="btn" disabled={saving} onClick={()=>show(draft.path)}>{t('Go on with what is stored')}</button></div>}
          {error && <p role="alert">{error}</p>}
          {notice && <div className="flex flex-wrap items-center gap-2"><p role="status" className="text-accent">{t(notice.key,notice.params)}</p>{notice.undo&&<button type="button" className="btn" disabled={saving} onClick={()=>void undo(notice.undo!)}><Undo2/>{t('Undo')}</button>}</div>}
          {shown.error && <p role="alert">{shown.error}</p>}
          {draft ? preview ? <article><Markdown text={draft.text} pages={{links:page?.links??[]}}/></article>
            : <textarea className="field memory-editor" autoFocus spellCheck={false} readOnly={saving} aria-label={t('Markdown source of {path}',{path:draft.path})} value={draft.text}
                onChange={event=>setDraft({...draft,text:event.target.value})} onKeyDown={event=>{
                  if (isImeEvent(event)) return
                  if (pressed(event,'savePage')) {event.preventDefault();saveDraft()}
                  if (pressed(event,'stopEditing')) {event.preventDefault();stop()}
                }}/>
            : page ? <>{line?.trim()&&<p className="muted break-words" role="status">{t('Line {line}',{line:requested!.line!})}: {line.trim().slice(0,280)}</p>}<article ref={reading}><Markdown text={page.content} pages={{links:page.links,open}}/></article></>
            : shown.missing ? <><p>{t('{path} does not exist yet.',{path:shown.path})}</p>
                {!readOnly && <button className="btn primary" disabled={saving} onClick={()=>create(shown.path)}><Plus/>{t('Create this page')}</button>}</>
            : !shown.error && <p className="muted" role="status">{t('Loading…')}</p>}
          {list?.versions==='kept'&&!draft&&(page||shown.missing)&&<PageVersions key={shown.path} instance={instance} path={shown.path} reading={memory} seen={page?.seen??null} comparing={comparing?.revision} putBack={putBack} refresh={refresh}/>}
          {page&&!draft&&<PageLinkMap page={page} open={open}/>}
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
    {list?.versions==='kept'&&<KeptPages instance={instance} reading={memory} busy={saving||dirty} putBack={putBack} refresh={refresh}/>}
    {renaming&&<RenameDialog heading={t('Rename')} label={t('Title')} initial={renaming.title} busy={renamingBusy} error={renamingError} close={()=>setRenaming(undefined)} save={name=>void renamePage(name)}/>}
  </section>
}
