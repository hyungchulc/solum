import { useState } from 'react'
import { History, Trash2 } from 'lucide-react'
import { api, type OneDbRecord, type RecordStatus, type RecordType } from '../api'
import { useI18n } from '../i18n'
import { RecordHistory } from './RecordHistory'
import { RecordLinks } from './RecordLinks'
import { dateOf, dayKey, Modal, priorities, recordTypes, statuses, useAction, type ViewProps } from './ui'

export const types:RecordType[]=['task','event','project','note','artifact','capture','dashboard']

/** `open` shows another record in place of this one, so the caller gives the form a key by record. */
export function RecordForm({record,records,close,open,refresh}:{record?:OneDbRecord;records:OneDbRecord[];close:()=>void;open:(record:OneDbRecord)=>void;refresh:ViewProps['refresh']}) {
  const {t}=useI18n()
  const [type,setType]=useState<RecordType>(record?.type??'task')
  const [deleting,setDeleting]=useState(false)
  const [history,setHistory]=useState(false)
  const [changed,setChanged]=useState(false)
  const {run,busy,error}=useAction(refresh)
  const initial=record?.type==='event'?record.startAt:record?.dueAt
  const initialDay=initial?dayKey(dateOf(initial)):''
  async function save(form:FormData) {
    const value=(key:string)=>String(form.get(key)??'').trim()
    const title=value('title')
    if(!title) return
    const common={title,type,body:value('body'),priority:value('priority') as OneDbRecord['priority'],
      status:value('status') as RecordStatus,tags:[...new Set(value('tags').split(',').map(tag=>tag.trim()).filter(Boolean))]}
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
      <label>{t('Notes')}<textarea className="field" rows={3} name="body" defaultValue={record?.body}/></label>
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
