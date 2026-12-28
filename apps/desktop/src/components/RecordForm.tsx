import { useRef, useState } from 'react'
import { Eye, History, Pencil, Trash2 } from 'lucide-react'
import { api, type OneDbRecord, type RecordStatus, type RecordType } from '../api'
import { useI18n } from '../i18n'
import { RecordHistory } from './RecordHistory'
import { DirectiveWarning } from './DirectiveWarning'
import { RecordLinks } from './RecordLinks'
import { RecordProperties } from './RecordProperties'
import { NotesEditor } from './NotesEditor'
import { Markdown } from './Markdown'
import { setTask } from '../markdown/editing'
import { dateOf, dayKey, Modal, priorities, recordTypes, statuses, useAction, type ViewProps } from './ui'

export const types:RecordType[]=['task','event','project','note','artifact','capture','dashboard']

/** `open` shows another record in place of this one, so the caller gives the form a key by record. */
export function RecordForm({record,records,flagDirectives,close,open,refresh}:{record?:OneDbRecord; /** The setting. */ flagDirectives:boolean;records:OneDbRecord[];close:()=>void;open:(record:OneDbRecord)=>void;refresh:ViewProps['refresh']}) {
  const {t}=useI18n()
  const [type,setType]=useState<RecordType>(record?.type??'task')
  const [deleting,setDeleting]=useState(false)
  const [history,setHistory]=useState(false)
  const [changed,setChanged]=useState(false)
  const [body,setBody]=useState(record?.body??'')
  /** Notes are shown as they look until the user wants to change them. */
  const [writing,setWriting]=useState(!record?.body)
  const [properties,setProperties]=useState(record?.properties??{})
  const {run,busy,error}=useAction(refresh)
  /** What is stored now. A box that was ticked here has changed it since the form opened. */
  const stored=useRef(record?.body??'')
  async function tick(line:number,done:boolean) {
    const next=setTask(body,line,done)
    if(next===null||!record) return
    setBody(next)
    // Notes that were changed here and not saved yet are saved with the form.
    if(body!==stored.current) {setChanged(true);return}
    await run('tick',async()=>{await api.update(record.id,{body:next});stored.current=next})
    if(stored.current!==next) setBody(body)
  }
  const initial=record?.type==='event'?record.startAt:record?.dueAt
  const initialDay=initial?dayKey(dateOf(initial)):''
  async function save(form:FormData) {
    const value=(key:string)=>String(form.get(key)??'').trim()
    const title=value('title')
    if(!title) return
    const common={title,type,priority:value('priority') as OneDbRecord['priority'],
      status:value('status') as RecordStatus,tags:[...new Set(value('tags').split(',').map(tag=>tag.trim()).filter(Boolean))]}
    const day=value('day')
    const date=day===initialDay?initial:day||undefined
    const isEvent=type==='event'
    const ok=await run('save',()=>record?api.update(record.id,{
      ...common,
      // What was not changed here may have changed elsewhere since the form opened.
      ...(body!==stored.current&&{body:body.trim()}),
      ...(properties!==record.properties&&{properties}),
      ...(day!==initialDay || isEvent!==(record.type==='event') ? isEvent
        ? {startAt:date??null,endAt:null,dueAt:null}
        : {dueAt:date??null,...(record.type==='event'&&{startAt:null,endAt:null})} : {})
    }):api.create({...common,body:body.trim(),...(Object.keys(properties).length>0&&{properties}),provenance:'user_direct',...(isEvent?{startAt:date}:{dueAt:date})}))
    if(ok) close()
  }
  return <Modal title={t(deleting?'Delete record?':record?'Edit record':'New Record')} close={close} busy={!!busy}>
    {deleting&&record?<div className="space-y-5"><p>{t('Move “{title}” and its attachments to the trash? You can restore it there.',{title:record.title})}</p>
      <div className="actions"><button className="btn" disabled={!!busy} onClick={()=>setDeleting(false)}>{t('Cancel')}</button>
        <button className="btn text-destructive" disabled={!!busy} onClick={async()=>{if(await run('delete',()=>api.remove(record.id))) close()}}>{t('Delete record')}</button></div>
    </div>:<form className="space-y-4" onSubmit={e=>{e.preventDefault();void save(new FormData(e.currentTarget))}} onChange={e=>{if((e.target as unknown as HTMLInputElement).name) setChanged(true)}}>
      <label>{t('Title')}<input autoFocus required pattern=".*\S.*" className="field" name="title" defaultValue={record?.title} placeholder={t('Record title')}/></label>
      <div className="grid grid-cols-2 gap-4">
        <label>{t('Type')}<select className="field" name="type" value={type} onChange={e=>setType(e.target.value as RecordType)}>{types.map(item=><option key={item} value={item}>{t(recordTypes[item])}</option>)}</select></label>
        <label>{t('Status')}<select className="field" name="status" defaultValue={record?.status}>{Object.entries(statuses).map(([s,text])=><option key={s} value={s}>{t(text)}</option>)}</select></label>
        <label>{t('Priority')}<select className="field" name="priority" defaultValue={record?.priority??'medium'}>{Object.entries(priorities).map(([p,text])=><option key={p} value={p}>{t(text)}</option>)}</select></label>
        <label>{t(type==='event'?'Event date':'Due date')}<input type="date" className="field" name="day" defaultValue={initialDay}/></label>
      </div>
      <label>{t('Tags')}<input className="field" name="tags" placeholder={t('Separate with commas')} defaultValue={record?.tags.join(', ')}/></label>
      <div><div className="flex items-center justify-between mb-1.5"><span>{t('Notes')}</span>
        {!!body.trim()&&<button type="button" className="btn" disabled={!!busy} onClick={()=>setWriting(!writing)}>{writing?<><Eye/>{t('Show as it looks')}</>:<><Pencil/>{t('Edit notes')}</>}</button>}</div>
        {writing?<NotesEditor value={body} change={text=>{setBody(text);setChanged(true)}} records={records} own={record?.id}/>
          :<div className="card !p-3 max-h-80 overflow-y-auto"><Markdown text={body} note={{records,open:changed?undefined:open,tick:busy?undefined:(line,done)=>void tick(line,done)}}/></div>}</div>
      {flagDirectives&&record&&record.provenance!=='user_direct'&&<DirectiveWarning text={record.title+'\n'+body}/>}
      <RecordProperties values={properties} change={values=>{setProperties(values);setChanged(true)}} records={records} fixed={record?.type==='capture'}/>
      {record?.attachments.map(a=><p key={a.id} className="muted break-all">{a.name}</p>)}
      {record&&<RecordLinks record={record} records={records} busy={!!busy} run={run} open={changed?undefined:open}/>}
      <div className="actions">
        {record&&<button type="button" className="icon" aria-label={t('Delete record')} onClick={()=>setDeleting(true)}><Trash2/></button>}
        {record&&<button type="button" className="icon" aria-label={t('History')} aria-expanded={history} onClick={()=>setHistory(!history)}><History/></button>}
        <button type="button" className="btn ml-auto" onClick={close} disabled={!!busy}>{t('Cancel')}</button>
        <button className="btn primary" disabled={!!busy}>{t(record?'Save changes':'Create record')}</button>
      </div>
    </form>}
    {history&&!deleting&&record&&<div className="mt-4"><RecordHistory recordId={record.id} busy={!!busy} revert={async change=>{if(await run('revert',()=>api.revertRecord(record.id,change.id))) close()}}/></div>}
    {error&&<p role="alert">{error}</p>}
  </Modal>
}
