import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Check, Copy, X } from 'lucide-react'
import type { Bootstrap, RecordStatus } from '../api'

export interface ViewProps {
  data: Bootstrap
  refresh: () => Promise<void>
}

export const statuses:Record<RecordStatus,string> = {inbox:'Inbox',todo:'To Do',in_progress:'In Progress',done:'Done',archived:'Archived'}
export const colors = {inbox:'#d6d3d1',todo:'#abbebc',in_progress:'#73b59f',done:'#0f766e',archived:'#827e79'}
export const dateOf = (value:string) => new Date(value.length===10 ? value+'T00:00:00' : value)
export const dayKey = (day:Date) => [day.getFullYear(),String(day.getMonth()+1).padStart(2,'0'),String(day.getDate()).padStart(2,'0')].join('-')
export const shortDate = (value:string) => dateOf(value).toLocaleDateString('en-US',{month:'short',day:'numeric'})
export const stamp = (value:string) => new Date(value).toLocaleString('en-US',{month:'short',day:'numeric',hour:'numeric',minute:'2-digit'})
export const errorMessage = (error:unknown) => error instanceof Error ? error.message : String(error)

export function useAction(refresh?:ViewProps['refresh']) {
  const [busy,setBusy] = useState('')
  const [error,setError] = useState('')
  const lock = useRef(false)
  async function run(key:string,action:()=>Promise<unknown>) {
    if(lock.current) return false
    lock.current=true
    setBusy(key)
    setError('')
    try {
      await action()
      await refresh?.()
      return true
    } catch (e) {
      setError(errorMessage(e))
      return false
    } finally {
      lock.current=false
      setBusy('')
    }
  }
  return {busy,run,error,clear:()=>setError('')}
}

export function Mark({width=24}:{width?:number}) {
  return <svg aria-hidden="true" width={width} viewBox="0 0 36 64" fill="none">
    <path d="M1 18Q1 16 3 15L35 0V16L1 34Z" fill="#82c9ba"/>
    <path d="M1 17L34 31L34 47L2 34Q1 33 1 32Z" fill="#0f766e"/>
    <path d="M1 17L18 24L1 33Z" fill="#32988b"/>
    <path d="M34 31Q35 32 35 34V47L1 64V49Q1 48 3 47Z" fill="#42a693"/>
  </svg>
}

export function Modal({title,children,close,busy=false}:{title:string; children:ReactNode; close:()=>void; busy?:boolean}) {
  const ref=useRef<HTMLDialogElement>(null)
  useEffect(()=>{
    const dialog=ref.current!
    dialog.showModal()
    return ()=>dialog.close()
  },[])
  return <dialog ref={ref} aria-label={title} onCancel={e=>{e.preventDefault(); if(!busy) close()}}>
    <div className="flex items-center justify-between mb-5"><h2 className="display text-2xl">{title}</h2>
    <button className="icon" disabled={busy} aria-label="Close" onClick={close}><X/></button></div>
    {children}
  </dialog>
}

export function Toggle({checked,onChange,label,disabled}:{checked:boolean; onChange:(next:boolean)=>void; label:string; disabled?:boolean}) {
  return <button type="button" role="switch" aria-checked={checked} aria-label={label} disabled={disabled}
    onClick={()=>onChange(!checked)} className="w-9 h-5 shrink-0 rounded-full p-0.5 bg-stone-300 aria-checked:bg-teal-700 transition-colors">
    <span className={'block h-4 w-4 rounded-full bg-white shadow-xs transition-transform '+(checked?'translate-x-4':'')}/>
  </button>
}

export function CopyText({text}:{text:string}) {
  const [state,setState]=useState('')
  return <div className="flex items-start gap-1 bg-stone-50 rounded-lg p-2 border">
    <pre className="flex-1 min-w-0 whitespace-pre-wrap break-all text-xs p-1 select-all">{text}</pre>
    <button className="icon" aria-label="Copy" title="Copy" onClick={async()=>{
      try {await navigator.clipboard.writeText(text);setState('Copied')}
      catch {setState('Select and copy manually')}
      setTimeout(()=>setState(''),2000)
    }}>{state==='Copied'?<Check className="text-teal-700"/>:state||<Copy/>}</button>
  </div>
}

/** A memory plugin goes by its id. */
export const memoryNames = new Proxy({'memory-forest':'Memory Forest', 'llm-wiki':'LLM Wiki'} as Record<Bootstrap['activeMemorySystem'],string>, {
  get: (names,kind) => Reflect.get(names,kind) ?? String(kind).replace('custom:','')
})
