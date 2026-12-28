import { useState, type DragEvent } from 'react'
import { ArrowDown, ArrowUp, ArrowUpDown, CalendarDays, ChevronLeft, ChevronRight, Columns3, LayoutDashboard, Paperclip, Plus, Search, Table2, Trash2 } from 'lucide-react'
import { api, type OneDbRecord, type RecordStatus, type RecordType } from '../api'
import { colors, dateOf, dayKey, EmptyState, Modal, SegmentedControl, shortDate, statuses, useAction, type ViewProps } from './ui'
import { useUploads } from './uploads'
import { DashboardPicker } from './Dashboard'

const modes={Table:Table2,Board:Columns3,Calendar:CalendarDays,Dashboard:LayoutDashboard}
type Mode=keyof typeof modes
const types:RecordType[]=['task','event','project','note','artifact','capture','dashboard']
const columns:RecordStatus[]=['inbox','todo','in_progress','done']
const fields={title:'Title',type:'Type',status:'Status',priority:'Priority',dueAt:'Due date',tags:'Tags',attachments:'Files'}
type Field=keyof typeof fields

function sortValue(record:OneDbRecord,key:Field){
  if(key==='attachments') return record.attachments.length
  if(key==='priority') return ['low','medium','high'].indexOf(record.priority)
  if(key==='dueAt') return record.dueAt||record.startAt||''
  return String(record[key])
}

function RecordForm({record,close,refresh}:{record?:OneDbRecord;close:()=>void;refresh:ViewProps['refresh']}) {
  const [type,setType]=useState<RecordType>(record?.type??'task')
  const [deleting,setDeleting]=useState(false)
  const {run,busy,error}=useAction(refresh)
  const initial=record?.type==='event'?record.startAt:record?.dueAt
  const initialDay=initial?dayKey(dateOf(initial)):''
  async function save(form:FormData) {
    const value=(key:string)=>String(form.get(key)??'').trim()
    const title=value('title')
    if(!title) return
    const common={title,type,body:value('body'),priority:value('priority') as OneDbRecord['priority'],
      status:value('status') as RecordStatus,tags:[...new Set(value('tags').split(',').map(t=>t.trim()).filter(Boolean))]}
    const day=value('day')
    const date=day===initialDay?initial:day||undefined
    const isEvent=type==='event'
    const ok=await run('save',()=>record?api.update(record.id,{
      ...common,
      ...(day!==initialDay || isEvent!==(record.type==='event') ? isEvent
        ? {startAt:date??null,endAt:null,dueAt:null}
        : {dueAt:date??null,...(record.type==='event'&&{startAt:null,endAt:null})} : {})
    }):api.create({...common,provenance:'user_direct',...(isEvent?{startAt:date}:{dueAt:date})}))
    if(ok) close()
  }
  return <Modal title={deleting?'Delete record?':record?'Edit record':'New Record'} close={close} busy={!!busy}>
    {deleting&&record?<div className="space-y-5"><p>Delete “{record.title}” and its attachments permanently?</p>
      <div className="actions"><button className="btn" disabled={!!busy} onClick={()=>setDeleting(false)}>Cancel</button>
        <button className="btn text-destructive" disabled={!!busy} onClick={async()=>{if(await run('delete',()=>api.remove(record.id))) close()}}>Delete record</button></div>
    </div>:<form className="space-y-4" onSubmit={e=>{e.preventDefault();void save(new FormData(e.currentTarget))}}>
      <label>Title<input autoFocus required pattern=".*\S.*" className="field" name="title" defaultValue={record?.title} placeholder="Record title"/></label>
      <div className="grid grid-cols-2 gap-4">
        <label>Type<select className="field capitalize" value={type} onChange={e=>setType(e.target.value as RecordType)}>{types.map(t=><option key={t}>{t}</option>)}</select></label>
        <label>Status<select className="field" name="status" defaultValue={record?.status}>{Object.entries(statuses).map(([s,text])=><option key={s} value={s}>{text}</option>)}</select></label>
        <label>Priority<select className="field capitalize" name="priority" defaultValue={record?.priority??'medium'}>{['low','medium','high'].map(p=><option key={p}>{p}</option>)}</select></label>
        <label>{type==='event'?'Event date':'Due date'}<input type="date" className="field" name="day" defaultValue={initialDay}/></label>
      </div>
      <label>Tags<input className="field" name="tags" placeholder="Separate with commas" defaultValue={record?.tags.join(', ')}/></label>
      <label>Notes<textarea className="field" rows={3} name="body" defaultValue={record?.body}/></label>
      {record?.attachments.map(a=><p key={a.id} className="muted break-all">{a.name}</p>)}
      <div className="actions">
        {record&&<button type="button" className="icon mr-auto" aria-label="Delete record" onClick={()=>setDeleting(true)}><Trash2/></button>}
        <button type="button" className="btn" onClick={close} disabled={!!busy}>Cancel</button>
        <button className="btn primary" disabled={!!busy}>{record?'Save changes':'Create record'}</button>
      </div>
    </form>}
    {error&&<p role="alert">{error}</p>}
  </Modal>
}

function Calendar({records,edit,drop}:{records:OneDbRecord[];edit:(record:OneDbRecord)=>void;drop:ReturnType<typeof useUploads>['dropProps']}) {
  const [cursor,setCursor]=useState(()=>new Date())
  const [weekly,setWeekly]=useState(false)
  const year=cursor.getFullYear(),month=cursor.getMonth()
  const first=new Date(year,month,weekly?cursor.getDate():1)
  const offset=(first.getDay()+6)%7
  const days=weekly?7:Math.ceil((offset+new Date(year,month+1,0).getDate())/7)*7
  const dates=Array.from({length:days},(_,i)=>new Date(year,month,first.getDate()-offset+i))
  const move=(direction:number)=>setCursor(weekly?new Date(year,month,cursor.getDate()+direction*7):new Date(year,month+direction,1))
  const byDate=new Map<string,OneDbRecord[]>()
  for(const r of records){
    const date=r.startAt||r.dueAt
    if(!date) continue
    const key=dayKey(dateOf(date))
    if(!byDate.has(key)) byDate.set(key,[])
    byDate.get(key)!.push(r)
  }
  return <div className="card overflow-x-auto">
    <div className="flex gap-2 items-center mb-4">
      <h3 className="mr-auto">{weekly?shortDate(dayKey(dates[0]))+' – '+shortDate(dayKey(dates[6]))+', '+year:cursor.toLocaleDateString('en-US',{month:'long',year:'numeric'})}</h3>
      <button className="icon" aria-label="Previous" onClick={()=>move(-1)}><ChevronLeft/></button>
      <button className="btn" onClick={()=>setCursor(new Date())}>Today</button>
      <button className="icon" aria-label="Next" onClick={()=>move(1)}><ChevronRight/></button>
      <select className="field !w-auto" aria-label="Calendar range" value={weekly?'Week':'Month'} onChange={e=>setWeekly(e.target.value==='Week')}><option>Month</option><option>Week</option></select>
    </div>
    <div className="grid grid-cols-7 min-w-[630px] border-l border-t">
      {['Mon','Tue','Wed','Thu','Fri','Sat','Sun'].map(d=><div key={d} className="muted text-center bg-canvas border-r border-b p-2">{d}</div>)}
      {dates.map(day=>{
        const key=dayKey(day)
        return <div key={key} className={'border-r border-b p-1.5 '+(weekly?'min-h-80':'min-h-24 ')+(day.getMonth()!==month&&!weekly?' bg-canvas text-tertiary':'')}>
          <span className={'grid place-content-center rounded-full size-6 text-xs '+(key===dayKey(new Date())?'bg-accent text-accent-contrast':'')}>{day.getDate()}</span>
          {byDate.get(key)?.map(r=><button key={r.id} {...drop(r.id)} onClick={()=>edit(r)} title={r.title}
            className="block w-full text-left text-xs break-words p-1.5 mt-1 rounded-md bg-accent-soft hover:bg-accent-soft text-accent">{r.title}</button>)}
        </div>
      })}
    </div>
  </div>
}

export function OneDbView({data,refresh}:ViewProps) {
  const [mode,setMode]=useState<Mode>('Table')
  const [query,setQuery]=useState('')
  const [filter,setFilter]=useState('all')
  const [uploadRecord,setUploadRecord]=useState('')
  const uploadTarget=data.records.some(record=>record.id===uploadRecord)?uploadRecord:''
  const [editing,setEditing]=useState<OneDbRecord|'new'>()
  const [sort,setSort]=useState<{field:Field;direction:number}>()
  const {busy,error,run}=useAction(refresh)
  const uploads=useUploads(undefined,refresh)
  const filtered=data.records.filter(record=>(filter==='all'||record.type===filter)&&[record.title,record.body,...record.tags].join(' ').toLowerCase().includes(query.toLowerCase().trim()))
  const records=sort?[...filtered].sort((a,b)=>String(sortValue(a,sort.field)).localeCompare(String(sortValue(b,sort.field)),undefined,{numeric:true})*sort.direction):filtered
  const move=(record:OneDbRecord,status:RecordStatus)=>run(record.id,()=>api.update(record.id,{status}))
  return <>
    <div className="view-actions"><button className="btn primary ml-auto" onClick={()=>setEditing('new')}><Plus/>New Record</button></div>
    <div className="page">
      <div className="flex flex-wrap gap-3 justify-between items-center">
        <SegmentedControl label="Database view" value={mode} onChange={setMode} options={(Object.keys(modes) as Mode[]).map(m=>{
          const Icon=modes[m]
          return {value:m,label:<><Icon/>{m}</>}
        })}/>
        {mode!=='Dashboard'&&<span className="muted">{uploads.pending?'Uploading…':records.length+' records · Drop files onto a record'}</span>}
      </div>
      {mode!=='Dashboard'&&<div className="flex flex-wrap gap-3 items-center">
        <div className="relative flex-1 min-w-40"><Search className="absolute left-3 top-2 text-tertiary"/>
          <input className="field pl-9" type="search" aria-label="Search records" placeholder="Search records…" value={query} onChange={e=>setQuery(e.target.value)}/>
        </div>
        <select className="field !w-auto" aria-label="Filter record type" value={filter} onChange={e=>setFilter(e.target.value)}>
          <option value="all">All types</option>{types.map(type=><option key={type} value={type}>{type[0].toUpperCase()+type.slice(1)}</option>)}
        </select>
      </div>}
      <div className="upload-bar" {...(uploadTarget?uploads.dropProps(uploadTarget):{onDragOver:(e:DragEvent)=>e.preventDefault(),onDrop:(e:DragEvent)=>e.preventDefault()})}>
        <Paperclip/><span>{uploads.pending?'Uploading…':'Attach files or folders'}</span>
        <select className="field upload-target" aria-label="Upload destination record" value={uploadTarget} onChange={e=>setUploadRecord(e.target.value)} disabled={!!uploads.pending}>
          <option value="">Choose a record…</option>{data.records.map(record=><option key={record.id} value={record.id}>{record.title}</option>)}
        </select>
        <label className={'btn '+(!uploadTarget||uploads.pending?'upload-disabled':'')}>Choose files<input className="sr-only" type="file" multiple aria-label="Upload files to One DB" disabled={!uploadTarget||!!uploads.pending}
          onChange={e=>{void uploads.add(Array.from(e.target.files??[]),uploadTarget);e.target.value=''}}/></label>
        {uploadTarget&&<span className="upload-hint">Or drop them here</span>}
      </div>
      {(error||uploads.error)&&<p role="alert">{error||uploads.error}</p>}
      {mode==='Table'&&<div className="table-wrap"><table><thead><tr>
        {(Object.keys(fields) as Field[]).map(field=>{
          const selected=field===sort?.field
          const Icon=selected?(sort.direction>0?ArrowUp:ArrowDown):ArrowUpDown
          return <th key={field}><button className="flex items-center gap-1" onClick={()=>setSort({field,direction:selected?-sort.direction:1})}>{fields[field]}<Icon size={13}/></button></th>
        })}
      </tr></thead><tbody>{records.map(r=><tr key={r.id} {...uploads.dropProps(r.id)}>
        <td><button className="text-left font-medium hover:text-accent min-w-40 break-words" onClick={()=>setEditing(r)}>{r.title}</button></td>
        <td><span className="chip capitalize">{r.type}</span></td>
        <td><button className="chip hover:ring-1 ring-accent" disabled={!!busy} title="Cycle status" onClick={()=>move(r,columns[(columns.indexOf(r.status)+1)%columns.length])}>
          <span className="size-2 rounded-full" style={{background:colors[r.status]}}/>{statuses[r.status]}</button></td>
        <td className="capitalize">{r.priority}</td><td className="whitespace-nowrap">{r.dueAt||r.startAt?shortDate((r.dueAt||r.startAt)!):'—'}</td>
        <td className="muted">{r.tags.join(', ')||'—'}</td>
        <td><label className="inline-flex items-center gap-1 cursor-pointer hover:text-accent" title="Attach files"><Paperclip size={15}/>{r.attachments.length}
          <input type="file" aria-label={'Attach files to '+r.title} multiple className="sr-only" disabled={!!uploads.pending} onChange={e=>{void uploads.add(Array.from(e.target.files??[]),r.id);e.target.value=''}}/></label></td>
      </tr>)}</tbody></table>{!records.length&&<EmptyState icon={<Table2/>} title={query||filter!=='all'?'No matching records':'A place for everything'} description={query||filter!=='all'?'Try a different search or filter.':'Add a task, note, or project to get started.'} action={<button className="btn primary" onClick={()=>setEditing('new')}>New Record</button>}/>}</div>}
      {mode==='Calendar'&&<Calendar records={records} edit={setEditing} drop={uploads.dropProps}/>}
      {mode==='Board'&&<div className="grid grid-cols-2 xl:grid-cols-4 gap-4 items-start">{columns.map((status,i)=>{
        const items=records.filter(r=>r.status===status)
        return <section key={status} className="bg-subtle rounded-xl p-3 space-y-3">
          <h3 className="flex gap-2 items-center !text-sm"><span className="size-2 rounded-full" style={{background:colors[status]}}/>{statuses[status]}<span className="muted">{items.length}</span></h3>
          {!items.length&&<p className="muted py-4 text-center">No records</p>}
          {items.map(r=><article className="card !p-3 space-y-2" key={r.id} {...uploads.dropProps(r.id)}>
            <button className="font-medium text-left break-words w-full hover:text-accent" onClick={()=>setEditing(r)}>{r.title}</button>
            <div className="flex items-center gap-1">
              <span className="muted mr-auto capitalize">{r.type}{r.dueAt&&' · '+shortDate(r.dueAt)}</span>
              {i>0&&<button disabled={!!busy} className="icon" aria-label={'Move to '+statuses[columns[i-1]]} onClick={()=>move(r,columns[i-1])}><ChevronLeft/></button>}
              {i<3&&<button disabled={!!busy} className="icon" aria-label={'Move to '+statuses[columns[i+1]]} onClick={()=>move(r,columns[i+1])}><ChevronRight/></button>}
            </div>
          </article>)}
        </section>
      })}</div>}
      {mode==='Dashboard'&&<div className="card max-w-3xl"><DashboardPicker boards={data.evaluatedDashboards} records={data.records} onRecordSelect={setEditing}/></div>}
    </div>
    {editing&&<RecordForm record={editing==='new'?undefined:editing} refresh={refresh} close={()=>setEditing(undefined)}/>}
  </>
}
