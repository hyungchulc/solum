import { Fragment, useEffect, useRef, useState, type PointerEvent, type ReactNode } from 'react'
import { Archive, ArrowDown, ArrowLeftRight, ArrowUp, ArrowUpDown, CalendarDays, ChevronLeft, ChevronRight, Columns3, Images, LayoutDashboard, Paperclip, Plus, Search, Star, Table2, Trash2 } from 'lucide-react'
import { type OneDbRecord, type RecordStatus, type SavedView } from '../api'
import { useApi } from '../workspace'
import { applyView, DEFAULT_VIEW, partsOf, propertyText, rollup, VIEW_MODES, type RecordViewSpec, type SortField } from '../../../../packages/core/src/db/recordViews'
import { intlLocale, useI18n, type MessageKey } from '../i18n'
import { colors, dateOf, dayKey, EmptyState, priorities, recordTypes, SegmentedControl, shortDate, statuses, useAction, type ViewProps } from './ui'
import { fields, hiddenFilters, sortName, ViewBar } from './ViewBar'
import { RecordGallery } from './RecordGallery'
import { RollupText } from './RecordLinks'
import { RecordForm, types } from './RecordForm'
import { DueText } from './Repeats'
import { BookmarkButton } from './BookmarkButton'
import { scrollAtEdges } from './edgeScroll'
import { NoteTransfer } from './NoteTransfer'
import { StoppedCalendars } from './StoppedCalendars'
import { TrashView } from './TrashView'
import { useUploads, type UploadItem } from './uploads'
import { sourceText } from '../recordSources'
import { DashboardPicker } from './Dashboard'
import { ChosenTarget } from './WhoDoesIt'
import { ContextMenuArea, type ContextMenuItem, type ContextMenuItems } from '../contextMenu'
import { copyText, recordLink } from '../contextMenus'
import { RenameDialog } from './RenameDialog'
import { ExampleBadge, isExample } from './Examples'

const modes={Board:Columns3,Table:Table2,Gallery:Images,Calendar:CalendarDays,Dashboard:LayoutDashboard}
type Mode=keyof typeof modes
const columns:RecordStatus[]=['inbox','todo','in_progress','done']
/** Which columns the board has, and what moving a card into one changes. A type is not a step, and an event has other dates, so cards stay there. */
const boards={
  status:{names:statuses,values:columns},
  priority:{names:priorities,values:['high','medium','low']},
  type:{names:recordTypes,values:types},
} satisfies Record<RecordViewSpec['group'],{names:Record<string,MessageKey>;values:string[]}>
const HOLD=5
/** Thousands of rows at once make the window slow. More come with a press. */
const PAGE=200

function Calendar({records,edit,drop,menu}:{records:OneDbRecord[];edit:(record:OneDbRecord)=>void;drop:ReturnType<typeof useUploads>['dropProps'];menu:(record:OneDbRecord)=>()=>ContextMenuItems}) {
  const {t,locale}=useI18n()
  const [cursor,setCursor]=useState(()=>new Date())
  const [weekly,setWeekly]=useState(false)
  const year=cursor.getFullYear(),month=cursor.getMonth()
  const first=new Date(year,month,weekly?cursor.getDate():1)
  const offset=(first.getDay()+6)%7
  const days=weekly?7:Math.ceil((offset+new Date(year,month+1,0).getDate())/7)*7
  const dates=Array.from({length:days},(_,i)=>new Date(year,month,first.getDate()-offset+i))
  // The week of New Year's Day is in two years. With one, it said that 3 January was a year ago.
  const weekName=(from:Date,to:Date)=>from.getFullYear()===to.getFullYear()?shortDate(dayKey(from),locale)+' – '+shortDate(dayKey(to),locale)+', '+to.getFullYear()
    :[from,to].map(day=>day.toLocaleDateString(intlLocale(locale),{year:'numeric',month:'short',day:'numeric'})).join(' – ')
  const move=(direction:number)=>setCursor(weekly?new Date(year,month,cursor.getDate()+direction*7):new Date(year,month+direction,1))
  const byDate=new Map<string,OneDbRecord[]>()
  for(const r of records){
    const date=r.startAt||r.dueAt
    if(!date) continue
    const start=dateOf(date),end=r.startAt&&r.endAt
    // An event that ends at midnight is over on the day before. An end without a time is a whole day.
    const last=end?dateOf(end).getTime()-(end.length>10?1:0):0
    for(const day of [start,...dates.filter(day=>day>start&&day.getTime()<=last)]){
      const key=dayKey(day)
      if(!byDate.has(key)) byDate.set(key,[])
      byDate.get(key)!.push(r)
    }
  }
  return <div className="card overflow-x-auto">
    <div className="flex gap-2 items-center mb-4">
      <h3 className="mr-auto">{weekly?weekName(dates[0],dates[6]):cursor.toLocaleDateString(intlLocale(locale),{month:'long',year:'numeric'})}</h3>
      <button className="icon" aria-label={t('Previous')} onClick={()=>move(-1)}><ChevronLeft/></button>
      <button className="btn" onClick={()=>setCursor(new Date())}>{t('Today')}</button>
      <button className="icon" aria-label={t('Next')} onClick={()=>move(1)}><ChevronRight/></button>
      <select className="field !w-auto" aria-label={t('Calendar range')} value={weekly?'Week':'Month'} onChange={e=>setWeekly(e.target.value==='Week')}><option value="Month">{t('Month')}</option><option value="Week">{t('Week')}</option></select>
    </div>
    <div className="grid grid-cols-7 min-w-[630px] border-l border-t">
      {[1,2,3,4,5,6,7].map(d=><div key={d} className="muted text-center bg-canvas border-r border-b p-2">{new Date(2023,0,1+d).toLocaleDateString(intlLocale(locale),{weekday:'short'})}</div>)}
      {dates.map(day=>{
        const key=dayKey(day)
        return <div key={key} className={'border-r border-b p-1.5 '+(weekly?'min-h-80':'min-h-24 ')+(day.getMonth()!==month&&!weekly?' bg-canvas text-tertiary':'')}>
          <span className={'grid place-content-center rounded-full size-6 text-xs '+(key===dayKey(new Date())?'bg-accent text-accent-contrast':'')}>{day.getDate()}</span>
          {byDate.get(key)?.map(r=><ContextMenuArea as="button" key={r.id} {...drop(r.id)} onClick={()=>edit(r)} title={r.title} items={menu(r)}
            className="block w-full text-left text-xs break-words p-1.5 mt-1 rounded-md bg-accent-soft hover:bg-accent-soft text-(--accent-hover)">{isExample(r)&&<ExampleBadge/>} {r.title}</ContextMenuArea>)}
        </div>
      })}
    </div>
  </div>
}

/** Not `solum.oneDbView:`. Each click on a tab was kept there while the table opened all the same, so it says nothing about what somebody wants. */
const lastMode=(workspace:string)=>'solum.oneDbTab:'+workspace
/** How One DB opens without a saved view, as the setting says. */
function firstMode({settings,workspaceKey}:ViewProps['data']):RecordViewSpec['mode'] {
  const chosen=settings.general.defaultRecordView
  if(chosen!=='last') return chosen??DEFAULT_VIEW.mode
  try {return VIEW_MODES.find(mode=>mode===localStorage.getItem(lastMode(workspaceKey)))??DEFAULT_VIEW.mode} catch {return DEFAULT_VIEW.mode}
}

/** What the command palette asked One DB to open: a new record, or one record by its id. */
export type OneDbIntent = {kind:'new'} | {kind:'record'; record:OneDbRecord}

/** `savedId` is the saved view that is open. The sidebar shows it too, so the app holds it. It starts with that view, and opening another one here changes it. */
export function OneDbView({data,refresh,savedId,setSavedId,intent,onIntentDone,openHome,openMoment}:ViewProps & {savedId?:string; setSavedId:(id?:string)=>void; intent?:OneDbIntent; onIntentDone?:()=>void; openHome?:()=>void; /** Opens the Timeline at a moment that a record is linked to (issue 957). */ openMoment?:(moment:OneDbRecord)=>void}) {
  const api=useApi()
  const {t,locale}=useI18n()
  const saved=data.savedViews.find(({id})=>id===savedId)
  const [view,setView]=useState<RecordViewSpec>(()=>saved?.view??{...DEFAULT_VIEW,mode:firstMode(data)})
  /** The open view as it was last there. Another window can delete it. Its filters would then hide records under "All records". */
  const known=useRef(saved?.id)
  useEffect(()=>{
    if(saved) known.current=saved.id
    else if(savedId&&known.current===savedId) {
      known.current=undefined
      setSavedId(undefined)
      setView(now=>({...DEFAULT_VIEW,mode:now.mode}))
    }
  },[saved,savedId,setSavedId])
  /** Somebody has said which types to show, so the board does not pick any more. */
  const [typePicked,setTypePicked]=useState(false)
  const change=(patch:Partial<RecordViewSpec>)=>{if('type' in patch) setTypePicked(true);setView(now=>({...now,...patch}))}
  const [dashboard,setDashboard]=useState(false)
  const mode:Mode=dashboard?'Dashboard':view.mode
  /** One DB holds no capture of the screen (issue 957): those are moments, seen in the Timeline and found by the search. */
  const oneDb=data.records.filter(record=>record.type!=='capture')
  const looking=!!view.text.trim()||view.bookmarked||!!hiddenFilters({...view,status:''})
  /** Only a task goes from one column to the next, so the board starts with the tasks. What somebody looks for is looked for in everything. */
  const tasksFirst=view.mode==='Board'&&view.group!=='type'&&!saved&&!typePicked&&!looking&&oneDb.some(record=>record.type==='task')
  const look:RecordViewSpec=tasksFirst?{...view,type:'task'}:view
  const [shown,setShown]=useState(PAGE)
  const [editing,setEditing]=useState<OneDbRecord|'new'>()
  /** Opens another record in the form, or a moment in the Timeline where a link leads (issue 957). */
  const openRecord=(next:OneDbRecord)=>{
    if(next.type==='capture'){ if(openMoment){ setEditing(undefined); openMoment(next) } return }
    setEditing(next)
  }
  const [renaming,setRenaming]=useState<OneDbRecord>()
  const [trash,setTrash]=useState(false)
  const [transfer,setTransfer]=useState(false)
  const [over,setOver]=useState('')
  const [heldId,setHeldId]=useState('')
  const held=useRef<{id:string;x:number;y:number;pointer:number;moved:boolean;group:RecordViewSpec['group'];workspace:string;value:string}|undefined>(undefined)
  const overAt=useRef('')
  const skipOpen=useRef(false)
  const stopListen=useRef<(()=>void)|undefined>(undefined)
  const dropNow=useRef({records:oneDb,group:view.group,workspace:data.workspaceKey,mode,values:[] as string[],moveTo:(record:OneDbRecord,value:string)=>{}})
  const {busy,error,run}=useAction(refresh)
  const uploads=useUploads(undefined,refresh)
  const {sort}=view
  const records=applyView(oneDb,look),rows=records.slice(0,shown)
  /** The menu of a record on a right click: Open, Copy link, Rename, Move to trash. */
  const recordMenu=(record:OneDbRecord)=>()=>[
    {id:'open',label:t('Open'),run:()=>setEditing(record)},
    {id:'copy-link',label:t('Copy link'),run:()=>{void copyText(recordLink(record))}},
    {id:'rename',label:t('Rename'),run:()=>setRenaming(record)},
    {id:'trash',label:t('Move to trash'),run:()=>{void run(record.id,()=>api.remove(record.id))}},
  ] satisfies ContextMenuItem[]
  const renameRecord=async(name:string)=>{ const record=renaming; if(!record) return; if(await run(record.id,()=>api.update(record.id,{title:name},{title:record.title}))) setRenaming(undefined) }
  const more=()=>setShown(shown+PAGE)
  const filtering=looking||!!look.type||!!view.status
  /** The steps of the board have no column for what is archived. A button names these and shows them. */
  const archivedOnly=view.status==='archived', archived=mode==='Board'&&view.group==='status'&&!view.status?records.filter(({status})=>status==='archived').length:0
  /** Files that belong to no record yet get one of their own: a task on the board of tasks, else a note. It opens, to be named and written to. */
  const addFiles=async(items:UploadItem[])=>{
    const [first,...others]=items.map(({name})=>name.normalize('NFC'))
    if(!first) return
    let made:OneDbRecord|undefined
    await run('files',async()=>{made=(await api.create({type:look.type==='task'?'task':'note',title:others.length?t('{name} and {count} more',{name:first,count:others.length}):first,provenance:'user_direct'})).record})
    if(!made) return
    const record=made, stored=await uploads.add(items,record.id)
    if(stored===items.length) setEditing(record)
    else if(!stored) await run('files',()=>api.remove(record.id))
  }
  /** What was made here is in sight, also when the types that are shown would leave it out. */
  const showMade=({type}:OneDbRecord)=>{if(!saved&&look.type&&type!==look.type) change({type:''})}
  /** Like a property, it has a column while it is asked for. */
  const bySource=!!view.source||sort?.field==='source'
  const parts=partsOf(oneDb)
  const properties=[...new Set([...view.properties.map(({name})=>name),...(sort&&sortName(sort.field)?[sortName(sort.field)!]:[])])]
  useEffect(()=>{
    if(!intent) return
    if(intent.kind==='new') setEditing('new')
    else setEditing(intent.record)
    onIntentDone?.()
    // The intent is handled once, when it arrives.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  },[intent])
  const move=(record:OneDbRecord,status:RecordStatus)=>run(record.id,()=>api.update(record.id,{status}))
  const board=boards[view.group]
  const values:string[]=view.group==='status'&&view.status==='archived'?['archived']:board.values
  const movable=view.group!=='type'
  const moveTo=(record:OneDbRecord,value:string)=>{
    const group=view.group
    if(group==='type'||!values.includes(value)||record[group]===value)return
    // The renderer's snapshot can be behind a write from another window or
    // agent. Both keyboard arrows and pointer drops compare the observed field
    // atomically at the database, instead of overwriting an unseen move.
    void run(record.id,()=>api.update(record.id,{[group]:value},{[group]:record[group]}))
  }
  dropNow.current={records:oneDb,group:view.group,workspace:data.workspaceKey,mode,values,moveTo}
  /** The records before and after the open one, as they stand in the list behind its window. */
  const aroundOf=(id:string):readonly [OneDbRecord|undefined,OneDbRecord|undefined]|undefined=>{
    const whenOf=(r:OneDbRecord)=>r.startAt||r.dueAt
    const list=mode==='Board'?values.flatMap(value=>records.filter(r=>r[view.group]===value).slice(0,shown)):mode==='Table'?rows:mode==='Gallery'?records
      :mode==='Calendar'?records.filter(whenOf).sort((a,b)=>dateOf(whenOf(a)!).getTime()-dateOf(whenOf(b)!).getTime()):[]
    const at=list.findIndex(r=>r.id===id)
    return at<0?undefined:[list[at-1],list[at+1]]
  }
  const nameOf=(value:string)=>t((board.names as Record<string,MessageKey>)[value])
  /** What a card says below its title. The type only where the cards differ in it. */
  const cardFacts=(r:OneDbRecord)=>[!look.type&&t(recordTypes[r.type]),(r.dueAt||r.startAt)&&<DueText record={r}/>,r.tags.join(', ')].filter(Boolean).map((fact,i)=><Fragment key={i}>{!!i&&' · '}{fact}</Fragment>)
  const columnUnder=(x:number,y:number)=>document.elementFromPoint?.(x,y)?.closest('[data-board-column]')?.getAttribute('data-board-column')??''
  const markOver=(value:string)=>{if(overAt.current===value) return; overAt.current=value; setOver(value)}
  const releaseHold=()=>{stopListen.current?.(); held.current=undefined; overAt.current=''; setHeldId(''); setOver('')}
  function dragCard(e:globalThis.PointerEvent){
    const from=held.current
    if(!from||from.pointer!==e.pointerId) return
    if(!from.moved){
      if(Math.hypot(e.clientX-from.x,e.clientY-from.y)<HOLD) return
      from.moved=true
      setHeldId(from.id)
    }
    from.x=e.clientX; from.y=e.clientY
    e.preventDefault()
    markOver(columnUnder(e.clientX,e.clientY))
  }
  function dropCard(e:globalThis.PointerEvent){
    const from=held.current
    if(!from||from.pointer!==e.pointerId) return
    const moved=from.moved,id=from.id
    const value=columnUnder(e.clientX,e.clientY)
    releaseHold()
    if(!moved) return
    // The click that follows this drop would open the record. A later click should not be swallowed.
    skipOpen.current=true
    const {records:now,group,workspace,mode,values,moveTo:move}=dropNow.current
    const record=now.find(item=>item.id===id)
    if(record&&mode==='Board'&&group===from.group&&workspace===from.workspace&&values.includes(value)&&String(record[group])===from.value&&from.value!==value) move(record,value)
  }
  function holdCard(e:PointerEvent<HTMLElement>,record:OneDbRecord){
    // A distinct pointer press always starts a new interaction; a keyboard click has detail zero.
    if(!held.current) skipOpen.current=false
    if(!movable||busy||e.button||held.current) return
    if((e.target as HTMLElement).closest('button.icon')) return
    // Listen on the window so the drop still lands after the pointer leaves the card. Do not capture yet, or a click never reaches the title.
    held.current={id:record.id,x:e.clientX,y:e.clientY,pointer:e.pointerId,moved:false,group:view.group,workspace:data.workspaceKey,value:String(record[view.group])}
    stopListen.current?.()
    const move=(event:globalThis.PointerEvent)=>dragCard(event)
    const up=(event:globalThis.PointerEvent)=>dropCard(event)
    window.addEventListener('pointermove',move)
    window.addEventListener('pointerup',up)
    const cancel=(event:globalThis.PointerEvent)=>{if(held.current?.pointer===event.pointerId) releaseHold()}
    const blur=()=>releaseHold()
    window.addEventListener('pointercancel',cancel)
    window.addEventListener('blur',blur)
    const board=(e.currentTarget as HTMLElement).closest('[data-board-column]'),dragged=()=>held.current?.moved?held.current:undefined,edges=new AbortController()
    scrollAtEdges(()=>board,dragged,edges.signal)
    // The columns move below a pointer that stands still.
    window.addEventListener('scroll',()=>{const from=dragged(); if(from) markOver(columnUnder(from.x,from.y))},{capture:true,signal:edges.signal})
    stopListen.current=()=>{
      edges.abort()
      window.removeEventListener('pointermove',move)
      window.removeEventListener('pointerup',up)
      window.removeEventListener('pointercancel',cancel)
      window.removeEventListener('blur',blur)
      stopListen.current=undefined
    }
  }
  useEffect(()=>{
    if(!heldId) return
    const cancel=(event:KeyboardEvent)=>{if(event.key==='Escape') releaseHold()}
    window.addEventListener('keydown',cancel)
    return ()=>window.removeEventListener('keydown',cancel)
  },[heldId])
  useEffect(()=>{releaseHold()},[mode,view.group,data.workspaceKey])
  useEffect(()=>()=>stopListen.current?.(),[])
  function sortBy(field:SortField) {change({sort:{field,direction:sort?.field===field&&sort.direction===1?-1:1}})}
  const heading=(field:SortField,text:string)=>{
    const selected=field===sort?.field
    const Icon=selected?(sort!.direction>0?ArrowUp:ArrowDown):ArrowUpDown
    return <th key={field} aria-sort={selected?(sort!.direction>0?'ascending':'descending'):undefined}><button className="flex items-center gap-1" onClick={()=>sortBy(field)}>{text}<Icon size={13}/></button></th>
  }
  const nothing=(icon:ReactNode)=><EmptyState icon={icon} title={t(filtering?'No matching records':'A place for everything')} description={t(filtering?'Try a different search or filter.':'Your tasks, notes, events and projects will show here.')}
    action={filtering?undefined:<button className="btn primary" onClick={()=>setEditing('new')}>{t('Write your first task')}</button>}/>
  return <>
    <div className="view-actions"><label className={'btn ml-auto'+(busy||uploads.pending?' upload-disabled':'')} title={t('Or drop them here: on a record to attach them, anywhere else for a new record.')}><Paperclip/>{t('Add files')}<input className="sr-only" type="file" multiple disabled={!!busy||!!uploads.pending}
      onChange={e=>{void addFiles(Array.from(e.target.files??[]));e.target.value=''}}/></label><button className="btn" onClick={()=>setTransfer(true)}><ArrowLeftRight/>{t('Import or export')}</button><button className="btn" onClick={()=>setTrash(true)}><Trash2/>{t('Trash')}</button><button className="btn primary" onClick={()=>setEditing('new')}><Plus/>{t('New Record')}</button></div>
    <div className="page" {...uploads.dropProps('new',items=>void addFiles(items))}>
      <div className="flex flex-wrap gap-3 justify-between items-center">
        <SegmentedControl label={t('Database view')} value={mode} onChange={next=>{setDashboard(next==='Dashboard');if(next!=='Dashboard') {change({mode:next});try {localStorage.setItem(lastMode(data.workspaceKey),next)} catch { /* It opens as the board then. */ }}}} options={(Object.keys(modes) as Mode[]).map(m=>{
          const Icon=modes[m]
          return {value:m,label:<><Icon/>{t(m)}</>}
        })}/>
        {mode!=='Dashboard'&&<span className="muted">{uploads.pending?t('Uploading…'):records.length-archived<oneDb.length?t('Records: {count} of {total}',{count:records.length-archived,total:oneDb.length}):t('Records: {count}',{count:oneDb.length})}</span>}
      </div>
      {mode!=='Dashboard'&&<ViewBar view={look} change={change} saved={data.savedViews} current={saved} busy={!!busy} run={run} records={oneDb} open={(next?:SavedView)=>{setSavedId(next?.id);setTypePicked(true);setView(next?.view??{...DEFAULT_VIEW,mode:view.mode})}}/>}
      {mode!=='Dashboard'&&<div className="flex flex-wrap gap-3 items-stretch">
        <div className="relative flex-1 min-w-40"><Search className="absolute left-3 top-1/2 -translate-y-1/2 text-tertiary"/>
          <input className="field pl-9" type="search" aria-label={t('Search records')} placeholder={t('Search records…')} maxLength={200} value={view.text} onChange={e=>change({text:e.target.value})}/>
        </div>
        <select className="field !w-auto" aria-label={t('Filter record type')} value={look.type} onChange={e=>change({type:e.target.value as RecordViewSpec['type']})}>
          <option value="">{t('All types')}</option>{types.map(type=><option key={type} value={type}>{t(recordTypes[type])}</option>)}
        </select>
        <button className="btn" aria-pressed={view.bookmarked} onClick={()=>change({bookmarked:!view.bookmarked})}><Star fill={view.bookmarked?'currentColor':'none'}/>{t('Bookmarks')}</button>
        {mode==='Board'&&view.group==='status'&&(archivedOnly||!!archived)&&<button className="btn" aria-pressed={archivedOnly} onClick={()=>change({status:archivedOnly?'':'archived'})}><Archive/>{t('Archived')}{!!archived&&<span className="muted">{archived}</span>}</button>}
      </div>}
      {mode!=='Dashboard'&&<StoppedCalendars records={records} always={mode==='Calendar'} fresh={data}/>}
      {(error||uploads.error)&&<p role="alert">{error||uploads.error}</p>}
      {mode==='Table'&&<div className="table-wrap one-db-table" role="region" aria-label={t('Table')} tabIndex={0}><table><thead><tr>
        {(Object.keys(fields) as (keyof typeof fields)[]).filter(field=>field!=='source'||bySource).map(field=>heading(field,t(fields[field])))}
        {properties.map(name=>heading(`property:${name}`,name))}
        {!!parts.size&&<th>{t('Includes')}</th>}
      </tr></thead><tbody>{rows.map(r=><ContextMenuArea as="tr" key={r.id} {...uploads.dropProps(r.id)} items={recordMenu(r)}>
        <td><div className="flex items-center gap-1"><BookmarkButton record={r} busy={!!busy} run={run}/><button className="text-left font-medium hover:text-accent min-w-40 break-words" onClick={()=>setEditing(r)}>{r.title}</button>{isExample(r)&&<ExampleBadge/>}</div></td>
        <td><span className="chip">{t(recordTypes[r.type])}</span><ChosenTarget record={r}/></td>
        <td><button className="chip" disabled={!!busy} title={t('Cycle status')} onClick={()=>move(r,columns[(columns.indexOf(r.status)+1)%columns.length])}>
          <span className="size-2 rounded-full" style={{background:colors[r.status]}}/>{t(statuses[r.status])}</button></td>
        <td>{t(priorities[r.priority])}</td><td className="whitespace-nowrap">{r.dueAt||r.startAt?<DueText record={r}/>:'—'}</td>
        <td className="muted">{r.tags.join(', ')||'—'}</td>
        <td><label className="inline-flex items-center gap-1 cursor-pointer hover:text-accent" title={t('Attach files')}><Paperclip size={15}/>{r.attachments.length}
          <input type="file" aria-label={t('Attach files to {title}',{title:r.title})} multiple className="sr-only" disabled={!!uploads.pending} onChange={e=>{void uploads.add(Array.from(e.target.files??[]),r.id);e.target.value=''}}/></label></td>
        {bySource&&<td className="break-words">{sourceText(r,t)}</td>}
        {properties.map(name=><td key={name} className="break-words">{propertyText(r.properties[name])||'—'}</td>)}
        {!!parts.size&&<td className="muted whitespace-nowrap">{parts.has(r.id)?<RollupText value={rollup(parts.get(r.id)!)}/>:'—'}</td>}
      </ContextMenuArea>)}</tbody></table>{!records.length&&nothing(<Table2/>)}</div>}
      {mode==='Table'&&records.length>shown&&<button className="btn" onClick={more}>{t('Show more')}</button>}
      {mode==='Calendar'&&<Calendar records={records} edit={setEditing} drop={uploads.dropProps} menu={recordMenu}/>}
      {mode==='Gallery'&&(records.length?<RecordGallery records={records} edit={setEditing} drop={uploads.dropProps} menu={recordMenu}/>:nothing(<Images/>))}
      {mode==='Board'&&(!records.length?nothing(<Columns3/>):<div className="record-board">{values.map((value,i)=>{
        const items=records.filter(r=>r[view.group]===value)
        return <section key={value} aria-label={nameOf(value)} data-board-column={value} data-dragging={over===value} className="bg-subtle rounded-xl p-3 space-y-3">
          <h3 className="flex gap-2 items-center !text-sm">{view.group==='status'&&<span className="size-2 rounded-full" style={{background:colors[value as RecordStatus]}}/>}{nameOf(value)}<span className="muted">{items.length}</span></h3>
          {!items.length&&<p className="muted py-4 text-center">{t('No records')}</p>}
          {items.slice(0,shown).map(r=><ContextMenuArea as="article" className={'card record-card !p-3 '+(movable?'cursor-grab touch-none select-none ':'')+(heldId===r.id?'cursor-grabbing opacity-70':'')} key={r.id} {...uploads.dropProps(r.id)} items={recordMenu(r)}
            onPointerDown={e=>holdCard(e,r)}
            onClickCapture={e=>{if(!skipOpen.current) return; skipOpen.current=false; if(e.detail===0) return; e.preventDefault(); e.stopPropagation()}}>
            <button className="font-medium text-left break-words w-full hover:text-accent" onClick={()=>setEditing(r)}>{r.title}{isExample(r)&&<ExampleBadge/>}</button>
            <p className="muted break-words">{cardFacts(r)}<ChosenTarget record={r}/></p>
            {movable&&<div className="record-card-steps">
              {i>0&&<button disabled={!!busy} className="icon" aria-label={t('Move to {status}',{status:nameOf(values[i-1])})} onClick={()=>moveTo(r,values[i-1])}><ChevronLeft/></button>}
              {i<values.length-1&&<button disabled={!!busy} className="icon" aria-label={t('Move to {status}',{status:nameOf(values[i+1])})} onClick={()=>moveTo(r,values[i+1])}><ChevronRight/></button>}
            </div>}
          </ContextMenuArea>)}
          {items.length>shown&&<button className="btn" aria-label={t('Show more')+': '+nameOf(value)} onClick={more}>{t('Show more')}</button>}
        </section>
      })}</div>)}
      {mode==='Dashboard'&&<div className="card max-w-3xl"><DashboardPicker boards={data.evaluatedDashboards} records={oneDb} onRecordSelect={setEditing} refresh={refresh}/></div>}
    </div>
    {editing&&<RecordForm key={editing==='new'?'new':editing.id} record={editing==='new'?undefined:editing} records={data.records} flagDirectives={data.settings.privacy.flagSuspiciousDirectives} open={openRecord} around={editing==='new'?undefined:aroundOf(editing.id)} openHome={data.incognito?.session?undefined:openHome} refresh={refresh} made={showMade} close={()=>setEditing(undefined)}/>}
    {renaming&&<RenameDialog heading={t('Rename')} label={t('Title')} initial={renaming.title} busy={!!busy} error={error} close={()=>setRenaming(undefined)} save={name=>void renameRecord(name)}/>}
    {transfer&&<NoteTransfer workspace={data.workspaceDir} incognito={!!data.incognito?.session} captures={data.captures.total} records={data.records} shown={records} refresh={refresh} close={()=>setTransfer(false)}/>}
    {trash&&<TrashView refresh={refresh} close={()=>setTrash(false)}/>}
  </>
}
