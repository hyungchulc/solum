import { useState } from 'react'
import { Trash2 } from 'lucide-react'
import { api, type OneDbRecord, type RecordStatus, type RecordType } from '../api'
import { dateOf, dayKey, Modal, statuses, useAction, type ViewProps } from './ui'

export const types:RecordType[]=['task','event','project','note','artifact','capture','dashboard']

export function RecordForm({record,close,refresh}:{record?:OneDbRecord;close:()=>void;refresh:ViewProps['refresh']}) {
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
