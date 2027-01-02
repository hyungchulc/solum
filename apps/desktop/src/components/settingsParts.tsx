import { createContext,useContext,useEffect,useLayoutEffect,useRef,useState,type ReactNode } from 'react'
import { isImeEvent } from '../commandPalette'

/** Puts the focus on something as soon as it can have it. While a change is saved, all of the settings are switched off. */
export function useFocusOn() {
  const wanted = useRef<() => HTMLElement | null | undefined>(undefined)
  useEffect(() => {
    const element = wanted.current?.()
    if (!element || element.closest('fieldset:disabled')) return
    wanted.current = undefined
    element.focus()
  })
  return (find: () => HTMLElement | null | undefined) => { wanted.current = find }
}

export function Group({ title, children, hint }: { title: string; children: ReactNode; hint?: string }) {
  return <section className="settings-group"><h3>{title}</h3><div className="settings-group-body">{children}</div>{hint && <p className="settings-hint">{hint}</p>}</section>
}
export function Row({ label, children, hint, id, wide }: { label: ReactNode; children: ReactNode; hint?: string; id?: string; /** What is set needs more room than stands beside its label. */ wide?: boolean }) {
  return <div className={'settings-row' + (wide ? ' wide' : '')}><div className="settings-label"><label htmlFor={id}>{label}</label>{hint && <p>{hint}</p>}</div><div className="settings-control">{children}</div></div>
}
/** Registered fields are flushed only by a voluntary Settings navigation/close.
 * A forced workspace change or component teardown must never start a save. */
type Flush=()=>boolean|Promise<boolean>
export const PendingSettingFields=createContext<Set<Flush>|undefined>(undefined)
export function flushSettingFields(fields:Set<Flush>):boolean|Promise<boolean>{
  const pending=[...fields]
  const walk=(index:number):boolean|Promise<boolean>=>{
    for(let i=index;i<pending.length;i++){
      const result=pending[i]!()
      if(typeof result!=="boolean")return result.then(ok=>ok?walk(i+1):false)
      if(!result)return false
    }
    return true
  }
  return walk(0)
}
export function ValueInput({ value, label, id, onChange, min, max, disabled, placeholder, zeroAsBlank }: { value: string | number; label: string; id: string; onChange: (value: string | number) => Promise<boolean>; min?: number; max?: number; disabled?: boolean; placeholder?: string; /** A field where 0 means no limit: it is shown empty, with the placeholder saying so. */ zeroAsBlank?: boolean }) {
  const shown=(number: string | number)=>zeroAsBlank&&number===0?'':String(number)
  const [draft, setDraft] = useState(shown(value))
  const input=useRef<HTMLInputElement>(null),dirty=useRef(false),draftNow=useRef(shown(value)),pending=useRef<Promise<boolean>|undefined>(undefined)
  const fields=useContext(PendingSettingFields)
  const set=(next:string)=>{draftNow.current=next;setDraft(next)}
  useEffect(()=>{if(!dirty.current&&!pending.current)set(shown(value))},[value])
  const commit:Flush=()=>{
    if(pending.current)return pending.current
    if(!dirty.current)return true
    if(!input.current||disabled)return false
    const text=draftNow.current
    if(!input.current.checkValidity()||(typeof value==="number"&&!text.trim()&&!zeroAsBlank)){dirty.current=false;set(shown(value));return true}
    const next=typeof value==="number"?(text.trim()===''?0:Number(text)):text
    if(next===value){dirty.current=false;return true}
    // Double blur/close while a request is running joins the same acknowledgement.
    const saving=onChange(next).then(saved=>{
      if(saved&&draftNow.current===text)dirty.current=false
      return saved
    },()=>false).finally(()=>{pending.current=undefined})
    pending.current=saving
    return saving
  }
  const latest=useRef(commit)
  useLayoutEffect(()=>{latest.current=commit})
  useLayoutEffect(()=>{
    if(!fields)return
    const flush=()=>latest.current()
    fields.add(flush);return()=>{fields.delete(flush)}
  },[fields])
  return <input ref={input} id={id} className="field" aria-label={label} type={typeof value==='number' ? 'number' : 'text'} value={draft} placeholder={placeholder} disabled={disabled} min={min} max={max} step={id.endsWith('monthlyBudgetUsd') ? '0.01' : 1}
    onChange={event=>{dirty.current=true;set(event.target.value)}} onBlur={()=>{void commit()}}
    onKeyDown={event=>{if(event.key==="Enter"&&!isImeEvent(event))event.currentTarget.blur()}}/>
}
