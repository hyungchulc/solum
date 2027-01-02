import { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import { CalendarDays, ChevronLeft, ChevronRight, Pencil, Plus, Undo2 } from 'lucide-react'
import { type Bootstrap, type MemoryAdapterStatus, type MemoryPage, type MemoryPageList } from '../api'
import { useApi } from '../workspace'
import { useI18n, type MessageKey } from '../i18n'
import { isImeEvent } from '../commandPalette'
import { putTogether } from '../memoryText'
import { CopyButton, Markdown } from './Markdown'
import { FEW_PAGES, forestLayers, groupName, groupOf, layers } from './memoryLayers'
import { draftOf, isChanged, memoryDrafts, newDraft, type Draft } from './memoryDrafts'
import { useFound } from './memorySearch'
import { MemoryEditor } from './MemoryEditor'
import { LEGEND_MOST, MemoryGraph } from './MemoryGraph'
import { MemoryList } from './MemoryList'
import { MemoryReader, type Spot } from './MemoryReader'
import { MemoryTimeline } from './MemoryTimeline'
import { MemoryHistory, type PutBack } from './MemoryVersions'
import { MemoryWaiting } from './MemoryWaiting'
import { MenuButton } from './MenuButton'
import { dayKey, EmptyState, errorMessage, SegmentedControl, stamp } from './ui'
import { type ContextMenuItem } from '../contextMenu'
import { copyText, withMemoryTitle } from '../contextMenus'
import { RenameDialog } from './RenameDialog'
import './memoryPages.css'

const views = {list:'Pages',map:'Map',dates:'By date'} satisfies Record<string,MessageKey>
type View = keyof typeof views
const LAST_VIEW = 'solum.memory.view', SLOW_MS = 300
const lastView = ():View => { try { const view = localStorage.getItem(LAST_VIEW); return view&&view in views?view as View:'list' } catch { return 'list' } }

/** What belongs in each layer, for somebody who begins a page. */
const layerHints = {xltm:'What always holds, such as who you are',ltm:'What stays useful, such as what you know and like',mtm:'What these weeks are about, such as a project',stm:'What matters for a few days'} satisfies Partial<Record<keyof typeof layers,MessageKey>>

const nameOf = (path:string) => path.split('/').pop()!.replace(/\.md$/,'')
const shifted = (day:string,days:number) => { const date = new Date(day+'T00:00:00Z'); date.setUTCDate(date.getUTCDate()+days); return date.toISOString().slice(0,10) }

/** `before` is the page that stays on the screen for the moment that the next one takes. */
type Shown = {path:string; page?:MemoryPage; missing?:boolean; error?:string; before?:MemoryPage}
/** `undo` is the change that this tells of. Going back from it is a change like any other. */
type Notice = {key:MessageKey; params?:Record<string,string>; undo?:{path:string;revision:string}}

/** Reads and changes the pages of one connection of a memory. Another workspace or connection needs another key. */
export function MemoryPages({workspace,memory,requested,refresh,days,waiting,assistant,warn,ask,settings}:{
  workspace:string; memory:MemoryAdapterStatus; requested?:{path:string;line?:number}; refresh:()=>Promise<void>
  /** How far back the dated entries go. */
  days:number
  /** What others want to write into this memory. */
  waiting:Bootstrap['memoryProposals']
  assistant:string; warn:boolean
  ask?:ReactNode; settings?:ReactNode
}) {
  const api = useApi()
  const {t,locale} = useI18n()
  const {instance=''} = memory, here = {workspace,instance}
  const forest = memory.kind==='memory-forest'
  const [list,setList] = useState<MemoryPageList>()
  const [listError,setListError] = useState('')
  const [draft,setDraftHere] = useState(()=>memoryDrafts.get(here))
  const [shown,setShown] = useState<Shown|undefined>(draft?.path===undefined?undefined:{path:draft.path})
  const [spot,setSpot] = useState<Spot>()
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
  /** The pages that somebody came through by their links. */
  const [trail,setTrail] = useState<string[]>([])
  const [chosen,setView] = useState(lastView)
  const [wide,setWide] = useState(false)
  const [term,setTerm] = useState(''), [group,setGroup] = useState('')
  const [history,setHistory] = useState(false)
  const [renaming,setRenaming] = useState<{path:string;title:string}>()
  const [renamingBusy,setRenamingBusy] = useState(false), [renamingError,setRenamingError] = useState('')
  /** Where the user wants to go while the draft is not saved. */
  const [leaving,setLeaving] = useState<()=>void>()
  /** A change that was not put back at once, because the page has another text by now. */
  const [comparing,setComparing] = useState<{path:string;revision:string}>()
  /** Whether there are deleted pages, for a memory that has no others. */
  const [trash,setTrash] = useState(false)
  const newest = useRef(0), lists = useRef(0), again = useRef<ReturnType<typeof setTimeout>>(undefined)
  /** The page that was asked for from outside while a save was under way. */
  const next = useRef<string>(undefined)
  const alive = useRef(false)
  useEffect(()=>{ alive.current = true; return ()=>{ alive.current = false } },[])
  const pane = useRef<HTMLDivElement>(null), edit = useRef<HTMLButtonElement>(null), wrote = useRef(false)
  /** How far down somebody is in the text, from 0 to 1. They stay there when they begin to write in it, and when they are done. */
  const far = useRef(0)
  const changed = !!draft&&isChanged(draft)
  const {page} = shown??{}, readOnly = !!list?.readOnly
  // There is no map of a memory that does not tell its pages.
  const view = chosen==='map'&&list?.listed===false?'list':chosen
  const {pages,found,searching,error:searchError} = useFound(list,{instance,forest,term,group})
  const few = pages.length<FEW_PAGES

  function setDraft(next?:Draft) {
    if (next&&isChanged(next)) memoryDrafts.set(next)
    else memoryDrafts.delete(here)
    setDraftHere(next)
  }
  useEffect(()=>{
    if (!draft?.saving) return
    // Saved from here before the user went to another view and came back.
    let gone = false
    void draft.saving.then(({failure,path})=>{
      if (gone) return
      busy.current = false;setSaving(false)
      const still = memoryDrafts.get(here)
      if (still) {setDraftHere(still);notSaved(failure)}
      else show(asked()??path!)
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
  async function readList() {
    const mine = ++lists.current
    clearTimeout(again.current)
    try {
      const found = same(await api.memoryPages(instance,true))
      if (lists.current!==mine) return
      setList(found);setListError('')
      if (found.reading) again.current = setTimeout(()=>void readList(),1000)
    } catch (failure) { if (lists.current===mine) setListError(failed(failure)) }
  }
  // With each reading of the workspace, because other programs change pages too. What the user writes stays.
  useEffect(()=>{
    void readList()
    if (shown) void load(shown.path)
    return ()=>{ lists.current++;clearTimeout(again.current) }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  },[memory])
  // What was changed here is on the screen at once. To read all of the workspace again takes longer, and holds nothing up.
  const readAgain = () => { if (alive.current) void readList(); void refresh() }

  /** `known` is the page as it was just written. It is read again for its links. */
  function show(path:string,{from=[],...to}:Spot&{from?:string[]}={},known?:MemoryPage) {
    setTrail(from);setSpot(to)
    setDraft(undefined);setConflict(undefined);setPreview(false);setLeaving(undefined);setError('');setNotice(undefined);setHistory(false);setComparing(undefined);setWide(false)
    if (shown?.path!==path) far.current = 0
    if (known) setShown({path,page:known})
    else if (shown?.path!==path||!shown.page) setShown({path,before:shown?.page??shown?.before})
    void load(path)
  }
  useEffect(()=>{
    if (!shown?.before) return
    const slow = setTimeout(()=>setShown(now=>now===shown?{path:shown.path}:now),SLOW_MS)
    return ()=>clearTimeout(slow)
  },[shown])
  /** Nothing that is not saved goes away without a question, and nothing at all while it is being saved. */
  const leave = (go:()=>void) => { if (busy.current) return; if (changed) setLeaving(()=>go); else go() }
  const open = (path:string,to?:Parameters<typeof show>[1]) => leave(()=>show(path,to))
  const follow = (path:string) => open(path,{from:shown?[...trail,shown.path]:trail})
  useEffect(()=>{
    if (!requested) return
    if (busy.current) next.current = requested.path
    else open(requested.path,{line:requested.line})
    // eslint-disable-next-line react-hooks/exhaustive-deps
  },[requested])
  // The memory opens with what changed last.
  useEffect(()=>{
    if (shown||draft||!list?.listed) return
    const first = pages.find(({upkept})=>!upkept)??pages[0]
    if (first) show(first.path)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  },[list,shown,draft])

  const asked = () => { const path = next.current; next.current = undefined; return path }
  function notSaved(failure:unknown) {
    const {page:stored} = failure as {page?:typeof conflict}
    if (stored&&draft?.path!==undefined) setConflict(stored)
    else setError(failed(failure))
    const path = asked()
    if (path!==undefined) setLeaving(()=>()=>show(path))
  }
  async function save() {
    if (busy.current||!draft||!changed) return
    busy.current = true
    setSaving(true);setError('');setLeaving(undefined)
    const {path:place,layer,crlf} = draft, whole = putTogether(draft,draft.source)
    const text = place===undefined&&!whole.endsWith('\n')?whole+'\n':whole, content = crlf?text.replaceAll('\n','\r\n'):text
    const answer = place===undefined?api.addMemoryPage({instance,content,...(layer&&{layer})})
      // After a conflict the user has seen what is stored now, and decides about that text.
      :api.saveMemoryPage({instance,path:place,content,seen:conflict?conflict.seen:draft.seen})
    // The user can be elsewhere, or back again, by the time it answers.
    const settle = (result:{failure?:unknown;path?:string}) => {
      if (memoryDrafts.get(here)===mine) { if (result.failure) memoryDrafts.set(draft); else memoryDrafts.delete(here) }
      return result
    }
    const mine:Draft = {...draft,saving:answer.then(({path})=>settle({path}),failure=>settle({failure}))}
    memoryDrafts.set(mine)
    try {
      const {path,seen} = await answer
      const wanted = asked()
      if (!alive.current) return readAgain()
      if (wanted!==undefined) show(wanted)
      else {
        show(path,{},{instance,layer:layer??'wiki',readOnly:false,listed:true,links:[],backlinks:[],backlinkCount:0,...(page?.path===path&&page),path,content,seen,title:draft.title.trim()||nameOf(path)})
        setNotice({key:'Saved'})
      }
      readAgain()
    } catch (failure) {
      if (alive.current) notSaved(failure)
    } finally {
      busy.current = false
      if (alive.current) setSaving(false)
    }
  }
  /** Changes a page as a whole, with nothing else under way. Afterwards it can be taken back with one press. `to` is the page to read then. */
  async function changePage(path:string,change:()=>Promise<Notice>,to?:string) {
    if (busy.current) return
    busy.current = true;setSaving(true);setError('');setNotice(undefined)
    try {
      const notice = await change()
      if (alive.current) {
        if (to!==undefined&&to!==shown?.path&&!draft) show(to)
        // The page stays on the screen until it is read again, and so does the list of its earlier versions.
        else if (shown?.path===path) {await load(path);setComparing(undefined);setHistory(false)}
        setNotice(notice)
      }
      readAgain()
    } finally { busy.current = false; if (alive.current) setSaving(false) }
  }
  const putBack:PutBack = ({path,revision,seen}) => changePage(path,async()=>({key:'The page is as it was before that.',undo:await api.putPageBack({instance,path,revision,...(seen!==undefined&&{seen})})}),path)
  const undo = (change:{path:string;revision:string}) => putBack(change).catch((failure:unknown)=>{
    if (!alive.current) return
    // Somebody has changed it meanwhile, so both texts are shown before anything happens.
    if ((failure as {page?:unknown}).page) {setComparing(change);setHistory(true)} else setError(failed(failure))
  })
  /** Moves a page to the trash of its memory, and opens the one that takes its place in the list. `seen` is that of the page on the screen. */
  const remove = (path:string,seen?:string) => changePage(path,async()=>{
    const {title,seen:now} = seen===undefined||!page?same(await api.memoryPage(instance,path)):page
    return {key:'“{title}” is deleted.',params:{title},undo:await api.deleteMemoryPage({instance,path,seen:now})}
  },shown?.path===path?beside(path):undefined).catch((failure:unknown)=>{ if (alive.current) setError(failed(failure)) })
  function beside(path:string) {
    const at = found.findIndex(({page})=>page.path===path)
    return [found[at+1]?.page,found[at-1]?.page,...pages].find(page=>page&&page.path!==path)?.path
  }

  function write(draft:Draft) {
    setDraft(draft);setConflict(undefined);setPreview(false);setLeaving(undefined);setError('');setNotice(undefined);setHistory(false);setWide(false)
  }
  const stop = () => leave(()=>{setDraft(undefined);setConflict(undefined);setPreview(false);setLeaving(undefined);setError('')})
  const newPage = () => leave(()=>write(newDraft(here,forest?{layer:'ltm'}:{})))
  const pathOf = (day:string) => list?.dailyNotes.find(({date})=>date===day)?.path??[list?.dailyFolder,day+'.md'].filter(Boolean).join('/')
  const openToday = () => leave(()=>{
    const today = dayKey(new Date()), path = pathOf(today), there = list?.pages.find(page=>page.path===path)
    if (!list?.listed||readOnly||there&&!there.starter) return show(path)
    if (!there) return write(newDraft(here,{path,title:today}))
    // Only the greeting of a new memory is there, and what somebody writes takes its place.
    void api.memoryPage(instance,path).then(same).then(({seen})=>write(newDraft(here,{path,title:today,seen})),failure=>setError(failed(failure)))
  })

  const groups = useMemo(()=>{
    const counts = new Map<string,number>()
    for (const item of pages) counts.set(groupOf(item,forest),(counts.get(groupOf(item,forest))??0)+1)
    return (forest?forestLayers.filter(layer=>counts.has(layer)):[...counts.keys()].filter(Boolean).sort((a,b)=>a.localeCompare(b))).map(key=>({key:key as string,count:counts.get(key)!}))
  },[pages,forest])
  const visible = useMemo(()=>found.map(({page})=>page),[found])
  /** Changes the heading that names the page, with the text that is stored now. */
  async function renamePage(name:string) {
    const target = renaming
    if (!target||renamingBusy) return
    setRenamingBusy(true);setRenamingError('')
    try {
      const page = same(await api.memoryPage(instance,target.path)), content = withMemoryTitle(page.content,name)
      if (content!==page.content) {
        await api.saveMemoryPage({instance,path:target.path,content,seen:page.seen})
        if (shown?.path===target.path) void load(target.path)
        readAgain()
      }
      setRenaming(undefined)
    } catch (failure) { setRenamingError(failed(failure)) }
    finally { setRenamingBusy(false) }
  }
  const writing = !!draft, field = () => pane.current?.querySelector('textarea')
  useLayoutEffect(()=>{
    const text = history?undefined:field()??pane.current
    if (text) text.scrollTop = far.current*(text.scrollHeight-text.clientHeight)
    // Whoever has written with the keys goes on with them.
    if (wrote.current&&!writing&&document.activeElement===document.body) edit.current?.focus({preventScroll:true})
    wrote.current = writing
    // eslint-disable-next-line react-hooks/exhaustive-deps
  },[writing,preview,history])
  const current = draft?draft.path:shown?.path
  const pageMenu = (path:string) => () => {
    const editing = !!draft&&current===path
    return [
      {id:'open',label:t('Open'),run:()=>open(path)},
      {id:'copy-link',label:t('Copy link'),run:()=>{ void copyText(`[[${path.replace(/\.md$/,'')}]]`) }},
      {id:'rename',label:t('Rename'),disabled:readOnly||editing,run:()=>{ setRenamingError('');setRenaming({path,title:list?.pages.find(item=>item.path===path)?.title??nameOf(path)}) }},
      {id:'trash',label:t('Move to trash'),disabled:readOnly||list?.versions!=='kept'||editing,run:()=>{ void remove(path) }},
    ] satisfies ContextMenuItem[]
  }

  const empty = !!list?.listed&&!list.reading&&!pages.length&&!draft&&!history&&!page
  useEffect(()=>{
    if (!empty||list?.versions!=='kept') return
    let gone = false
    api.deletedMemoryPages(instance).then(({pages})=>{ if (!gone) setTrash(!!pages.length) },()=>{})
    return ()=>{ gone = true }
  },[api,instance,empty,list])

  const seen = page??shown?.before, item = list?.pages.find(({path})=>path===seen?.path)
  const day = shown&&/(?:^|\/)(\d{4}-\d\d-\d\d)\.md$/.exec(shown.path)?.[1]
  /** The note of the nearest day on one side that has one. A memory that does not tell its pages is asked for the next day. */
  const near = (step:1|-1) => {
    if (!day) return undefined
    if (!list?.listed) return pathOf(shifted(day,step))
    const dates = list.dailyNotes.filter(({date})=>step<0?date<day:date>day)
    return (step<0?dates[0]:dates.at(-1))?.path
  }
  const told = notice&&<span className="memory-notice"><span role="status">{t(notice.key,notice.params)}</span>
    {notice.undo&&<button type="button" className="btn quiet" disabled={saving} onClick={()=>void undo(notice.undo!)}><Undo2/>{t('Undo')}</button>}</span>

  const head = draft?<>
    {draft.path===undefined&&forest&&<MenuButton label={t('Where it goes')} value={t(layers[draft.layer!])} disabled={saving} onChoose={id=>setDraft({...draft,layer:id as Draft['layer']})}
      entries={Object.entries(layerHints).map(([id,line])=>({id,label:t(layers[id as keyof typeof layers]),line:t(line),checked:id===draft.layer}))}/>}
    {told??<span className="memory-meta">{draft.path===undefined&&!forest&&t('New page')}</span>}
    <span className="memory-head-end">
      <button type="button" className="btn quiet" onClick={()=>setPreview(!preview)}>{t(preview?'Write':'Preview')}</button>
      <button type="button" className="btn" disabled={saving} onClick={stop}>{t('Cancel')}</button>
      <button type="button" className="btn primary" disabled={saving||!changed} onClick={()=>void save()}>{t(saving?'Saving…':conflict?'Save mine instead':'Save')}</button></span>
  </>:history?<>
    <h2 className="memory-meta">{t('History')}</h2>
    <span className="memory-head-end"><button type="button" className="btn" onClick={()=>{setHistory(false);setComparing(undefined)}}>{t('Done')}</button></span>
  </>:<>
    {!!trail.length&&<button type="button" className="icon" aria-label={t('Back')} title={t('Back')} onClick={()=>open(trail.at(-1)!,{from:trail.slice(0,-1)})}><ChevronLeft/></button>}
    {day&&<>
      <button type="button" className="icon" aria-label={t('Previous day')} title={t('Previous day')} disabled={!near(-1)} onClick={()=>open(near(-1)!)}><ChevronLeft/></button>
      <button type="button" className="icon" aria-label={t('Next day')} title={t('Next day')} disabled={!near(1)} onClick={()=>open(near(1)!)}><ChevronRight/></button></>}
    {told??<span className="memory-meta">{seen&&[groups.length>1&&groupName(groupOf(seen,forest),forest,t),item?.updatedAt&&!item.upkept&&t('Changed {date}',{date:stamp(item.updatedAt,locale)})].filter(Boolean).map((part,index)=><span key={index}>{index?' · ':''}{part}</span>)}</span>}
    {seen&&<span className="memory-head-end">
      {/* Edit stands where Save was. The second press of a double click deletes no page that has just come up. */}
      {seen.mayDelete&&<button type="button" className="btn quiet" disabled={saving} onClick={({detail})=>{ if (page&&detail<2) void remove(page.path,page.seen) }}>{t('Delete')}</button>}
      {list?.versions==='kept'&&<button type="button" className="btn quiet" onClick={()=>setHistory(true)}>{t('History')}</button>}
      {!readOnly&&<button ref={edit} type="button" className="btn" disabled={saving} onClick={()=>{ if (page) write(draftOf(here,page)) }}><Pencil/>{t('Edit')}</button>}</span>}
  </>

  const scope = JSON.stringify([term.trim(),group]), total = pages.length
  const search = <div className="memory-side-head">
    <input className="field" type="search" aria-label={t('Search the pages')} placeholder={t('Search')} value={term} onChange={event=>setTerm(event.target.value)} onKeyDown={event=>{
      if (event.key==='Enter'&&!isImeEvent(event)&&found[0]) open(found[0].page.path,{line:found[0].line})
    }}/>
    {!few&&groups.length>1&&(view==='list'||groups.length>LEGEND_MOST)&&<MenuButton label={t('Show')} value={group?groupName(group,forest,t):t('All pages')} onChoose={setGroup}
      entries={[{id:'',label:t('All pages'),hint:String(total),checked:!group},...groups.map(({key,count})=>({id:key,label:groupName(key,forest,t),hint:String(count),checked:key===group}))]}/>}
  </div>
  const limits = ({elsewhere:'This memory is looked after outside Solum, so its pages can only be read here.',plugin:'A plugin keeps the pages of this memory, so Solum cannot put earlier versions back or delete pages here.',kept:readOnly&&'This memory is read-only in Solum.'} as const)[list?.versions??'kept']
  const foot = !!(list?.reading||list?.unreadable?.length||limits)&&<div className="memory-side-foot">
    {!!list?.reading&&<p role="status">{t('Reading {count} more pages…',{count:list.reading})}</p>}
    {!!list?.unreadable?.length&&<p role="status">{t('These cannot be read at the moment, so they are missing here and in the search: {paths}',{paths:list.unreadable.slice(0,5).join(', ')+(list.unreadable.length>5?', …':'')})}</p>}
    {limits&&<p>{t(limits)}</p>}
  </div>

  return <section className="memory-pages" aria-label={t('Memory pages')} data-view={view} data-wide={view==='map'&&wide||undefined}>
    <MemoryWaiting instance={instance} proposals={waiting} assistant={assistant} warn={warn} refresh={refresh} saved={({path,title,revision})=>{
      if (shown?.path===path) void load(path)
      setNotice({key:'“{title}” is saved.',params:{title},undo:{path,revision}})
      void readList()
    }}/>
    <div className="memory-head">
      {!empty&&<SegmentedControl label={t('Memory view')} value={view} options={(Object.keys(views) as View[]).filter(key=>key!=='map'||list?.listed!==false).map(key=>({value:key,label:t(views[key])}))}
        onChange={next=>{setView(next);setWide(false);try {localStorage.setItem(LAST_VIEW,next)} catch { /* Then it opens with the pages again. */ }}}/>}
      <div className="memory-tools">{!empty&&<>{ask}
        <button type="button" className="btn" disabled={saving||!list} onClick={openToday}><CalendarDays/>{t('Today')}</button>
        {!readOnly&&<button type="button" className="btn" disabled={saving||!list} onClick={newPage}><Plus/>{t('New page')}</button>}</>}
        {settings}</div>
    </div>
    {listError&&<p role="alert">{listError}</p>}
    {others.map(other=><div key={other.instance} className="warning rounded-lg p-3 space-y-2" role="group" aria-label={t('Text that was not saved')}>
      <p>{other.saving?t('Saving…'):t('You wrote this for “{title}” in another memory, and it is not saved. It is in the editor again when you switch back, unless that memory was connected again meanwhile.',{title:other.title||(other.path===undefined?t('New page'):nameOf(other.path))})}</p>
      <pre className="memory-kept-text" tabIndex={0}>{other.text}</pre>
      <div className="flex gap-2"><CopyButton text={putTogether(other,other.source)} label={t('Copy')}/>{!other.saving&&<button type="button" className="btn" onClick={()=>memoryDrafts.delete(other)}>{t('Discard')}</button>}</div>
    </div>)}
    {empty?<div className="memory-panes memory-empty">
      {error&&<p role="alert">{error}</p>}
      <EmptyState level={2} title={t('Nothing is remembered yet')} description={t(readOnly?'No pages yet.':'Here you will find what {assistant} remembers about you and your work. Pages come from what you tell it in the chat and from its nightly summary, or you write them yourself.',{assistant})}
        action={!readOnly&&<button type="button" className="btn primary" onClick={newPage}>{t('Write the first page')}</button>}/>
      {told??(trash&&<button type="button" className="btn quiet" onClick={()=>setHistory(true)}>{t('Deleted pages')}</button>)}
    </div>
    :<div className="memory-panes" aria-busy={saving}>
      <div className="memory-side">
        {view==='dates'?<MemoryTimeline memory={memory} days={days} refresh={refresh} current={current} words={spot?.words} open={(path,words)=>open(path,{words})}/>:<>
          {search}
          {view==='map'&&list?.listed?<MemoryGraph list={list} pages={visible} kind={memory.kind} group={group} choose={setGroup} scope={scope} current={seen} open={path=>{ if (path!==current) open(path); else setWide(false) }} wide={wide} widen={setWide}/>
            :<>{!!found.length&&<MemoryList found={found} scope={scope} forest={forest} grouped={groups.length>1&&!group} current={current} open={(path,line)=>open(path,{line})} menu={pageMenu} label={t('Memory pages')}/>}
              {!found.length&&list&&!searching&&<p className="muted memory-none" role={searchError?'alert':'status'}>{searchError??(term.trim()?t('No page has “{words}”.',{words:term.trim()}):list.listed?'':t('This memory does not list its pages. Search for what you want to read.'))}</p>}</>}
        </>}
        {foot}
      </div>
      <div className="memory-page">
        <div className="memory-page-head">{head}</div>
        {leaving&&<div role="alertdialog" aria-label={t('Your changes to this page are not saved.')} className="memory-asks">
          <p>{t('Your changes to this page are not saved.')}</p>
          <button type="button" className="btn" autoFocus onClick={()=>{setLeaving(undefined);field()?.focus()}}>{t('Keep writing')}</button>
          <button type="button" className="btn text-destructive" onClick={leaving}>{t('Discard')}</button></div>}
        {error&&<p role="alert" className="memory-asks">{error}</p>}
        {conflict&&draft&&<div className="memory-conflict">
          <p role="alert">{t(conflict.content===null?'This page was removed elsewhere while it was open here. Nothing was saved.':'This page was changed elsewhere while it was open here. Nothing was saved. This is what is stored now:')}</p>
          {conflict.content!==null&&<div className="memory-kept-text" tabIndex={0} role="group" aria-label={t('What is stored now')}><Markdown text={conflict.content}/></div>}
          <button type="button" className="btn" disabled={saving} onClick={()=>show(draft.path!)}>{t('Go on with what is stored')}</button></div>}
        {/* Another page begins at its top. */}
        <div key={draft?'writing':history?'history':seen?.path} ref={pane} onScrollCapture={({target})=>{
          const {scrollTop,scrollHeight,clientHeight} = target as HTMLElement
          if (!history) far.current = scrollTop/Math.max(1,scrollHeight-clientHeight)
        }} className="memory-page-body" data-writing={!!draft&&!preview||undefined} tabIndex={draft?undefined:0} role="region" aria-label={draft?t('Text'):history?t('History'):seen?.title??t('Text')}>
          {draft?<MemoryEditor draft={draft} name={draft.path===undefined?'':nameOf(draft.path)} preview={preview} locked={saving} links={{links:page?.path===draft.path?page?.links??[]:[]}} change={setDraft} save={()=>void save()} stop={stop}/>
            :<div className="memory-column">{history?<MemoryHistory instance={instance} page={shown&&{path:shown.path,title:page?.title??nameOf(shown.path),seen:page?.seen??null}} reading={memory} comparing={comparing?.revision} busy={saving} putBack={putBack} refresh={async()=>readAgain()}/>
            :seen?<MemoryReader page={seen} pages={list?.pages??[]} spot={page&&spot} open={follow}/>
            :shown?.error?<p role="alert">{shown.error}</p>
            :shown?.missing?!notice?.undo&&<><p>{t('“{title}” is not written yet.',{title:nameOf(shown.path)})}</p>
              {!readOnly&&<button type="button" className="btn primary" disabled={saving} onClick={()=>write(newDraft(here,{path:shown.path,title:nameOf(shown.path)}))}>{t('Write this page')}</button>}</>
            :shown&&<p className="muted" role="status">{t('Loading…')}</p>}</div>}
        </div>
      </div>
    </div>}
    {renaming&&<RenameDialog heading={t('Rename')} label={t('Title')} initial={renaming.title} busy={renamingBusy} error={renamingError} close={()=>setRenaming(undefined)} save={name=>void renamePage(name)}/>}
  </section>
}
