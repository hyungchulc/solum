import {useEffect, useId, useRef, useState} from 'react'
import type {RecordTaskRoutingDecision} from '../../../../packages/core/src/db/taskRoutingStore'
import {MAX_ASSIGNEE_LENGTH, parseAssignee, parseTaskExecutionTarget, type TaskExecutionTarget, type TaskExecutionTargetSpec, type TaskRoutingReason} from '../../../../packages/core/src/db/taskRouting'
import {useI18n, type MessageKey} from '../i18n'
import {useApi} from '../workspace'
import type {OneDbRecord} from '../api'

const targets = {delegate:'Delegate',auto:'Auto',local:'Only on this computer',cloud:'Cloud agents',manual_required:'Manual choice required'} satisfies Record<TaskExecutionTarget|'manual_required',MessageKey>
export const reasons = {
  explicit_delegate:'Assigned to the named assignee.', explicit_local:'Local execution was chosen.', explicit_cloud:'Cloud execution was chosen.',
  missing_assignee:'Delegation needs a named assignee.', invalid_assignee:'Delegation needs a named assignee.', requires_local:'The task requires local execution.',
  local_only:'Local-only policy applies.', private_only:'Private-only policy applies.', offline:'The task must run offline.',
  local_unavailable:'No local executor is available.', cloud_unavailable:'No eligible cloud agent is available.',
  cloud_quota_exhausted:'Cloud quota headroom is exhausted.', cloud_quota_unknown:'Cloud quota headroom is unknown.',
  assignee_selected:'Assigned to the named assignee.', cloud_selected:'Cloud has an eligible agent with confirmed quota headroom.',
} satisfies Record<TaskRoutingReason,MessageKey>
/** Who a task was given to, when the user has chosen. Auto is what every other task has, so it is not said. */
export function ChosenTarget({record}:{record:OneDbRecord}) {
  const {t}=useI18n()
  if(record.type!=='task'||record.properties.taskExecutionTarget===undefined)return null
  let spec:TaskExecutionTargetSpec
  try{spec=parseTaskExecutionTarget(record.properties.taskExecutionTarget)}catch{return null}
  if(spec.target==='auto'&&!spec.assignee)return null
  return <span className="block muted break-words" title={t('Execution target')}>{spec.assignee??t(targets[spec.target])}</span>
}
/** For a task that is not there yet. It goes into the record with everything else in the form. */
export function NewTaskTarget({value,change}:{value:TaskExecutionTargetSpec;change:(value:TaskExecutionTargetSpec)=>void}) {
  const {t}=useI18n()
  return <details className="disclosure"><summary>{t('Task execution target')}</summary><div className="space-y-3 pt-2">
    <p className="muted">{t('This only saves who is to do it. You start it in the saved task, after you have seen the plan.')}</p>
    <label>{t('Execution target')}<select className="field" value={value.target} onChange={e=>change({target:e.target.value as TaskExecutionTarget})}>{(['delegate','auto','local','cloud'] as const).map(key=><option key={key} value={key}>{t(targets[key])}</option>)}</select></label>
    {value.target==='delegate'&&<label>{t('Assignee')}<input className="field" required pattern=".*\S.*" maxLength={MAX_ASSIGNEE_LENGTH} value={value.assignee??''} onChange={e=>change({target:'delegate',assignee:e.target.value})}
      onInvalid={e=>{e.currentTarget.closest('details')!.open=true}}/></label>}
  </div></details>
}
interface Props {recordId:string; blocked:boolean; busy:boolean; save:(target:TaskExecutionTargetSpec|null,expected:TaskExecutionTargetSpec|null)=>Promise<RecordTaskRoutingDecision|undefined>}
/** A preview and saved preference, never a dispatch: that is `TaskStart`. Mounted only for an existing task. */
export function TaskRoutingControl({recordId,blocked,busy,save}:Props) {
  const api=useApi(), {t}=useI18n(), controlId=useId()
  const [open,setOpen]=useState(false),[round,setRound]=useState(0),[current,setCurrent]=useState<RecordTaskRoutingDecision>()
  const [loading,setLoading]=useState(false),[failed,setFailed]=useState(false),[target,setTarget]=useState<TaskExecutionTarget>('auto'),[name,setName]=useState('')
  const generation=useRef(0)
  function accept(value:RecordTaskRoutingDecision){setCurrent(value);setTarget(value.spec.target);setName(value.spec.assignee??'')}
  useEffect(()=>{
    const mine=++generation.current, controller=new AbortController()
    setCurrent(undefined);setFailed(false);setLoading(open)
    if(open)void api.taskRouting(recordId,controller.signal).then(value=>{if(generation.current===mine&&!controller.signal.aborted){if(value.recordId===recordId)accept(value);else setFailed(true)}},()=>{if(generation.current===mine&&!controller.signal.aborted)setFailed(true)}).finally(()=>{if(generation.current===mine)setLoading(false)})
    return()=>{++generation.current;controller.abort()}
  },[api,recordId,open,round])
  let valid:TaskExecutionTargetSpec|undefined
  try{valid=target==='delegate'?{target,assignee:parseAssignee(name)}:{target,...(target==='auto'&&name.trim()&&{assignee:parseAssignee(name)})}}catch{ /* Invalid input is not saved. */ }
  const disabled=blocked||busy||loading||!current
  const apply=async(next:TaskExecutionTargetSpec|null)=>{
    if(disabled||!current)return
    const mine=generation.current
    const result=await save(next,current.defaulted?null:current.spec)
    if(mine!==generation.current)return
    if(result&&result.recordId===recordId)accept(result)
    else setRound(value=>value+1)
  }
  return <section className="card !p-3 space-y-2">
    <button type="button" className="btn" aria-expanded={open} aria-controls={controlId} disabled={busy} onClick={()=>setOpen(value=>!value)}>{t('Task execution target')}</button>
    {open&&<div id={controlId} className="space-y-3">
      <p className="muted">{t('This only saves who is to do it. Nothing starts before you press Start and say yes to the plan.')}</p>
      {blocked&&<p>{t('Save the other changes before changing the execution target.')}</p>}
      {loading&&<p role="status">{t('Loading…')}</p>}
      {failed&&<p role="alert">{t('Unavailable')} <button type="button" className="btn" onClick={()=>setRound(value=>value+1)}>{t('Try again')}</button></p>}
      {current&&<>
        <p role="status"><strong>{t('Current routing preview')}: {t(current.resolution.target==='local'&&current.resolution.reason!=='explicit_local'?'Solum, with one of your models':targets[current.resolution.target])}</strong>{current.resolution.assignee&&` · ${current.resolution.assignee}`}</p>
        <p className="muted">{t(reasons[current.resolution.reason])}</p>
        <label>{t('Execution target')}<select className="field" value={target} disabled={disabled} onChange={e=>{setTarget(e.target.value as TaskExecutionTarget);setName('')}}>{(['delegate','auto','local','cloud'] as const).map(key=><option key={key} value={key}>{t(targets[key])}</option>)}</select></label>
        {(target==='delegate'||target==='auto')&&<label>{t('Assignee')}<input className="field" value={name} disabled={disabled} onChange={e=>setName(e.target.value)} onKeyDown={e=>{if(e.key==='Enter')e.preventDefault()}}/></label>}
        <div className="flex flex-wrap gap-2">
          <button type="button" className="btn primary" disabled={disabled||!valid} onClick={()=>valid&&void apply(valid)}>{t('Save execution target')}</button>
          <button type="button" className="btn" disabled={disabled||current.defaulted} onClick={()=>void apply(null)}>{t('Use default')}</button>
          <button type="button" className="btn" disabled={busy||loading} onClick={()=>setRound(value=>value+1)}>{t('Refresh')}</button>
        </div>
      </>}
    </div>}
  </section>
}
