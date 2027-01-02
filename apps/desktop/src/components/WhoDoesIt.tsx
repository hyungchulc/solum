import {useEffect, useId, useRef, useState, type ReactNode} from 'react'
import {flushSync} from 'react-dom'
import {MAX_ASSIGNEE_LENGTH, parseTaskExecutionTarget, type TaskExecutionTarget, type TaskExecutionTargetSpec} from '../../../../packages/core/src/db/taskRouting'
import {useI18n, type MessageKey} from '../i18n'
import type {OneDbRecord} from '../api'

const ways = {auto:'Solum chooses',local:'Only on this computer',cloud:'Cloud agents',delegate:'A person'} satisfies Record<TaskExecutionTarget,MessageKey>

/** What a task says about who does it. Without a choice, or with one that nobody can read, Solum chooses. */
export function targetOf(stored:unknown):TaskExecutionTargetSpec {
  try{return stored===undefined?{target:'auto'}:parseTaskExecutionTarget(stored)}catch{return {target:'auto'}}
}
/** Who a task was given to, when the user has chosen. */
export function ChosenTarget({record}:{record:OneDbRecord}) {
  const {t}=useI18n(), {target,assignee}=targetOf(record.properties.taskExecutionTarget)
  if(record.type!=='task'||target==='auto'&&!assignee)return null
  return <span className="block muted break-words" title={t('Who does it')}>{assignee??t(ways[target])}</span>
}

/** The one place that says who does a task: Solum's own choice, somebody of those who can take it now, or a way that the user wants it to go. */
export function WhoDoesIt({value,change,people=[],picked,pick,cloud=true,disabled,children}:{
  value:TaskExecutionTargetSpec; change:(value:TaskExecutionTargetSpec)=>void
  /** Who could start at once. One that is picked is for the next start, and is not kept with the task. */
  people?:readonly {id:string;text:string}[]; picked?:string; pick?:(id:string)=>void
  /** Whether there is any agent in the cloud. */
  cloud?:boolean
  disabled?:boolean
  /** What starts it. */
  children?:ReactNode
}) {
  const {t}=useI18n(), id=useId(), [person,setPerson]=useState(!!value.assignee), [name,setName]=useState(value.assignee??'')
  const typed=name.trim(), way=person?'delegate':value.target
  // A name is taken when it is whole: on the way out of its field or of the window, or before the same key sends the form.
  const named=useRef(()=>{});named.current=()=>{if(person&&typed&&typed!==value.assignee)change({target:'delegate',assignee:typed})}
  useEffect(()=>()=>named.current(),[])
  const choose=(next:string)=>{
    if(people.some(({id})=>id===next)){pick!(next);return}
    if(picked)pick!('')
    setPerson(next==='delegate')
    if(next!=='delegate'&&(next!==value.target||value.assignee))change({target:next as TaskExecutionTarget})
  }
  return <>
    <div className="record-row"><label htmlFor={id}>{t('Who does it')}</label>
      <span className="record-who"><select id={id} className="field" value={picked||way} disabled={disabled} onChange={event=>choose(event.target.value)}>
        <option value="auto">{t(ways.auto)}</option>
        {people.map(({id,text})=><option key={id} value={id}>{text}</option>)}
        {(['local','cloud','delegate'] as const).filter(key=>key!=='cloud'||cloud||way==='cloud').map(key=><option key={key} value={key}>{t(ways[key])}</option>)}
      </select>{!person&&children}</span></div>
    {person&&<label>{t('Name')}<input className="field" autoFocus={!value.assignee} required pattern=".*\S.*" maxLength={MAX_ASSIGNEE_LENGTH} disabled={disabled} value={name} onChange={event=>setName(event.target.value)}
      onBlur={()=>named.current()} onKeyDown={event=>{if(event.key==='Enter')flushSync(()=>named.current())}}/></label>}
  </>
}
