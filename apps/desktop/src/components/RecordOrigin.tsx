import type { OneDbRecord } from '../api'
import { originOf, type RecordOrigin } from '../../../../packages/core/src/db/ownProperties'
import { useI18n, type MessageKey } from '../i18n'

const timeOf=(value?:string)=>{
  if(!value||value.length===10) return ''
  const date=new Date(value)
  return Number.isNaN(date.getTime())?'':`${String(date.getHours()).padStart(2,'0')}:${String(date.getMinutes()).padStart(2,'0')}`
}

const sentenceOf=(origin:RecordOrigin,t:(key:MessageKey,params?:Record<string,string|number>)=>string):string=>{
  switch(origin.source){
    case 'calendar': return origin.name?t('From the calendar {name}',{name:origin.name}):t('From the calendar')
    case 'meeting': {
      const time=timeOf(origin.at)
      if(!origin.name) return t('From the meeting')
      return time?t('From the meeting {name}, {time}',{name:origin.name,time}):t('From the meeting {name}',{name:origin.name})
    }
    case 'plugin': return origin.name?t('From the plugin {name}',{name:origin.name}):t('From the plugin')
    case 'agent': return origin.name?t('From {name}',{name:origin.name}):t('From an agent')
    case 'device': return origin.name?t('From {name}',{name:origin.name}):t('From your phone or another device')
    case 'job': return origin.name?t('From the job {name}',{name:origin.name}):t('From the job')
    case 'task': return t('From the Home chat')
    case 'screen': return origin.name?t('From the screen, {app}',{app:origin.name}):t('From the screen')
    case 'import': return origin.name?t('From an import, {name}',{name:origin.name}):t('From an import')
    case 'example': return t('From an example')
  }
}

/**
 * Says once, under the title, where a record came from: its calendar, the meeting it was made in, the agent that wrote it, the job
 * that made it. A meeting that is still there opens from it; a calendar event leads to its link.
 */
export function RecordOriginLine({record,records,open}:{record:OneDbRecord; records:OneDbRecord[]; open?:(record:OneDbRecord)=>void}) {
  const {t}=useI18n()
  const origin=originOf(record,records)
  if(!origin) return null
  const text=sentenceOf(origin,t)
  const meeting=origin.source==='meeting'&&origin.recordId&&origin.recordId!==record.id?records.find(other=>other.id===origin.recordId):undefined
  if(meeting&&open) return <p className="muted"><button type="button" className="text-left break-words hover:text-accent" onClick={()=>open(meeting)}>{text}</button></p>
  if(origin.source==='calendar'&&origin.link) return <p className="muted"><a href={origin.link} target="_blank" rel="noreferrer" className="break-words hover:text-accent">{text}</a></p>
  return <p className="muted break-words">{text}</p>
}
