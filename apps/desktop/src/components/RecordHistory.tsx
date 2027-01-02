import { useEffect, useState } from 'react'
import { type OneDbRecord, type RecordChange, type RecordField, type RecordStatus, type RecordType, type TaskRepeat } from '../api'
import { Undo2 } from 'lucide-react'
import { useApi } from '../workspace'
import { useI18n, type MessageKey } from '../i18n'
import { AGENT_WAYS } from './AgentAsks'
import { repeatText } from './Repeats'
import { errorMessage, longDate, priorities, recordTypes, shortDate, stamp, statuses } from './ui'

export const fields={title:'Title',body:'Notes',type:'Type',status:'Status',priority:'Priority',dueAt:'Due date',startAt:'Event date',endAt:'Event end',repeat:'Repeats',tags:'Tags',properties:'Other details'} satisfies Record<RecordField,MessageKey>
const actions={create:'Created',edit:'Changed',revert:'Went back to an earlier version',bookmark:'Bookmarked',unbookmark:'Bookmark removed',trash:'Deleted',restore:'Restored from the trash'} satisfies Record<RecordChange['action'],MessageKey>
const SHOWN=240

/** `whole` leaves nothing out, for a user who decides about this very value. */
export function useFieldText(whole=false) {
  const {t,locale}=useI18n()
  return (field:RecordField,value:unknown)=>{
    if(value===undefined||value===null||value===''||(Array.isArray(value)&&!value.length)) return t('Empty')
    if(field==='status') return t(statuses[value as RecordStatus])
    if(field==='type') return t(recordTypes[value as RecordType])
    if(field==='priority') return t(priorities[value as OneDbRecord['priority']])
    if(field==='repeat') return repeatText(value as TaskRepeat,t,locale)
    if(field==='dueAt'||field==='startAt'||field==='endAt') return whole?longDate(value as string,locale):shortDate(value as string,locale)
    const text=Array.isArray(value)?value.join(', '):typeof value==='string'?value:JSON.stringify(value,null,whole?2:undefined)
    return !whole&&text.length>SHOWN?text.slice(0,SHOWN)+'…':text
  }
}

/** What happened to a record, newest first. `revert` gives it the fields from before a change. */
export function RecordHistory({recordId,busy,revert,undo}:{recordId:string;busy:boolean;revert:(change:RecordChange)=>void;undo?:(receiptId:string)=>void}) {
  const api=useApi()
  const {t,locale}=useI18n()
  const shown=useFieldText()
  const [history,setHistory]=useState<{changes:RecordChange[];createdAt:string}>()
  const [failure,setFailure]=useState('')
  useEffect(()=>{
    let current=true
    api.recordHistory(recordId).then(found=>{ if(current) setHistory(found) },e=>{ if(current) setFailure(errorMessage(e)) })
    return ()=>{ current=false }
  },[recordId])
  const who=({actor,receipt}:RecordChange)=>receipt?.from.by==='agent'?t(AGENT_WAYS[receipt.from.way as keyof typeof AGENT_WAYS]??'An agent at the MCP address')+(receipt.from.name?` (“${receipt.from.name}”)`:'')
    :receipt?.from.by==='device'?`${t('A paired device')} (“${receipt.from.name}”)`:receipt?.from.by==='plugin'?t('An import with the plugin “{name}”',{name:receipt.from.name}):receipt?.from.by==='home'?t('Your assistant, as you asked in the chat'):receipt?.from.by==='task'?t('Solum, with the result of this task'):receipt||actor==='desktop_ui'||actor==='import-undo'?t('You'):actor==='sync'?t('Another device'):actor
  if(failure) return <p role="alert">{failure}</p>
  if(!history) return <p role="status">{t('Loading…')}</p>
  return <><p className="muted">{t('Earlier versions keep the old text, also after you change it. They go when the record is deleted for good.')}</p><ol className="space-y-3" aria-label={t('History')}>
    {history.changes.map((change,at)=>{
      // For the newest change both lead to the same. To go back to before an older one also takes back what came after it.
      const before=Object.entries(change.before) as [RecordField,unknown][], undoes=!!undo&&change.receipt?.state==='current', back=!!before.length&&!(undoes&&!at)
      return <li key={change.id} className="card !p-3 space-y-1">
        <p>{t(actions[change.action])} <span className="muted">· {who(change)} · {stamp(change.at,locale)}</span></p>
        {!!before.length&&<dl className="muted break-words whitespace-pre-wrap">{before.map(([field,value])=><div key={field}><dt className="inline font-medium">{t('{field} before',{field:t(fields[field])})}: </dt><dd className="inline">{shown(field,value)}</dd></div>)}</dl>}
        {(undoes||back)&&<div className="flex flex-wrap gap-2">
          {undoes&&<button type="button" className="btn" disabled={busy} onClick={()=>undo(change.receipt!.id)}><Undo2/>{t('Undo')}</button>}
          {back&&<button type="button" className="btn" disabled={busy} onClick={()=>revert(change)}>{t('Go back to before this')}</button>}
        </div>}
        {change.receipt?.state==='undone'&&<p className="muted">{t('This was undone.')}</p>}
      </li>
    })}
    {!history.changes.some(({action})=>action==='create')&&<li className="muted">{t('Created')} · {stamp(history.createdAt,locale)}</li>}
  </ol></>
}
