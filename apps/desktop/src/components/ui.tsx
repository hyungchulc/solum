import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type MouseEvent, type ReactNode } from 'react'
import { Check, ChevronRight, Copy, ExternalLink, Inbox, X } from 'lucide-react'
import type { Bootstrap, OneDbRecord, RecordStatus, RecordType } from '../api'
import { formatMoment, intlLocale, useI18n, type MessageKey, type SupportedLocale } from '../i18n'
import { errorText } from '../i18n/said'
import { plainText } from '../../../../packages/core/src/markdown'
import { wordDiff } from '../../../../packages/core/src/memory/lineDiff'
import type { SolumText } from '../../../../packages/core/src/texts'

export interface ViewProps {
  data: Bootstrap
  refresh: () => Promise<void>
  inspector?: HTMLElement | null
  openInspector?: () => void
}

export const statuses = {inbox:'Inbox',todo:'To Do',in_progress:'In Progress',done:'Done',archived:'Archived'} satisfies Record<RecordStatus,MessageKey>
export const recordTypes = {task:'Task',event:'Event',project:'Project',note:'Note',artifact:'Artifact',capture:'Capture',dashboard:'Dashboard'} satisfies Record<RecordType,MessageKey>
export const priorities = {low:'Low',medium:'Medium',high:'High'} satisfies Record<OneDbRecord['priority'],MessageKey>
export const colors = {inbox:'var(--status-inbox)',todo:'var(--status-todo)',in_progress:'var(--status-progress)',done:'var(--status-done)',archived:'var(--status-archived)'}
export const dateOf = (value:string) => new Date(value.length===10 ? value+'T00:00:00' : value)
/** As a date field and the database have it. While a year is typed it is 2, 20 and 202 first, and `new Date` reads those only with their zeros. */
export const dayKey = (day:Date) => [String(day.getFullYear()).padStart(4,'0'),String(day.getMonth()+1).padStart(2,'0'),String(day.getDate()).padStart(2,'0')].join('-')
export const shortDate = (value:string,locale:SupportedLocale='en') => dateOf(value).toLocaleDateString(intlLocale(locale),{month:'short',day:'numeric'})
/** With the year, and the time to the second when there is one. */
export const longDate = (value:string,locale:SupportedLocale='en') => dateOf(value).toLocaleString(intlLocale(locale),{dateStyle:'medium',...(value.length>10&&{timeStyle:'medium'})})
export const stamp = (value:string,locale:SupportedLocale='en') => formatMoment(locale,value)
const ELEVEN_MONTHS = 330*86_400_000
/** With the year only where the day alone could be another one. */
const nearDay = (date:Date):Intl.DateTimeFormatOptions => ({month:'short',day:'numeric',...(Math.abs(Date.now()-date.getTime())>ELEVEN_MONTHS&&{year:'numeric'})})
/** For a list of what has happened: of today only the time. */
export const shortMoment = (value:string,locale:SupportedLocale='en') => {
  const date = new Date(value)
  return date.toLocaleString(intlLocale(locale),dayKey(date)===dayKey(new Date())?{hour:'numeric',minute:'2-digit'}:nearDay(date))
}
/** For days under each other. */
export const weekdayDate = (value:string,locale:SupportedLocale='en') => dateOf(value).toLocaleDateString(intlLocale(locale),{weekday:'short',...nearDay(dateOf(value))})

/** The time of day, here or in another zone. Its seconds stand apart, so that a small card can leave them out. */
export function ClockTime({now,zone,className}:{now:Date;zone?:string;className?:string}) {
  const {locale}=useI18n(),parts=new Intl.DateTimeFormat(intlLocale(locale),{hour:'numeric',minute:'numeric',second:'numeric',timeZone:zone}).formatToParts(now)
  const at=parts.findIndex(({type})=>type==='second'),said=(from:number,to?:number)=>parts.slice(from,to).map(({value})=>value).join('')
  return <time className={className}>{said(0,at-1)}<span className="clock-seconds">{said(at-1,at+1)}</span>{said(at+1)}</time>
}
/** For the user. `error.message` itself stays as solumd sent it, for code that goes by it. */
export const errorMessage = (error:unknown) => error instanceof Error ? errorText(error.message,(error as {text?:SolumText}).text) : String(error)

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

export type StatusTone = 'success' | 'warning' | 'destructive' | 'info' | 'neutral'

export function StatusDot({tone='neutral', label}:{tone?:StatusTone; label?:string}) {
  return <span className={'status-dot status-'+tone} role={label?'img':undefined} aria-label={label} aria-hidden={label?undefined:true}/>
}
export function StatusPill({tone='neutral',children}:{tone?:StatusTone;children:ReactNode}) {
  return <span className={'status-pill status-'+tone}><StatusDot tone={tone}/>{children}</span>
}
export function Disclosure({title,children,defaultOpen=false,onOpen}:{title:string;children:ReactNode;defaultOpen?:boolean;onOpen?:(open:boolean)=>void}) {
  return <details className="disclosure" open={defaultOpen || undefined} onToggle={onOpen && (event=>onOpen(event.currentTarget.open))}>
    <summary><ChevronRight/>{title}</summary><div className="disclosure-content">{children}</div>
  </details>
}
export function EmptyState({icon=<Inbox/>,title,description,action,level=3}:{icon?:ReactNode;title:string;description:string;action?:ReactNode;level?:2|3}) {
  const Heading = level === 2 ? 'h2' : 'h3'
  return <div className="empty-state"><div className="icon-well">{icon}</div><Heading>{title}</Heading><p>{description}</p>{action}</div>
}
export function MetricWidget({label,value,hint,tone}:{label:string;value:ReactNode;hint?:string;tone?:StatusTone}) {
  return <section className="metric-widget"><div className="metric-label">{label}{tone&&<StatusDot tone={tone}/>}</div>
    <div className="metric-value">{value}</div>{hint&&<p className="metric-hint">{hint}</p>}
  </section>
}
/** With `confirm`, the arrow keys only move the focus, for a choice that changes more than the view. Space or Enter picks it. */
export function SegmentedControl<T extends string>({label,value,options,onChange,disabled=false,confirm=false}:{
  label:string;value:T;options:readonly {value:T;label:ReactNode}[];onChange:(value:T)=>void;disabled?:boolean;confirm?:boolean
}) {
  return <div className="segments" role="radiogroup" aria-label={label}>
    {options.map((option,index)=><button type="button" role="radio" key={option.value} aria-checked={value===option.value}
      tabIndex={value===option.value||!index&&!options.some(one=>one.value===value)?0:-1} disabled={disabled} onClick={()=>onChange(option.value)} onKeyDown={event=>{
        let next=index
        if(event.key==='ArrowRight'||event.key==='ArrowDown') next=(index+1)%options.length
        else if(event.key==='ArrowLeft'||event.key==='ArrowUp') next=(index+options.length-1)%options.length
        else if(event.key==='Home') next=0
        else if(event.key==='End') next=options.length-1
        else return
        event.preventDefault()
        if(!confirm) onChange(options[next].value)
        ;(event.currentTarget.parentElement?.children[next] as HTMLButtonElement)?.focus()
      }}>{option.label}</button>)}
  </div>
}
export function Mark({width=24}:{width?:number}) {
  return <svg className="app-mark" aria-hidden="true" width={width} height={width} viewBox="0 0 32 32" fill="none">
    {/* The mole of the app icon in one color. The eyes are holes. */}
    <path d="M6 23.5V14Q6 3.5 16 3.5T26 14V23.5ZM9.2 14a3 3 0 1 0 6 0 3 3 0 1 0-6 0M16.8 14a3 3 0 1 0 6 0 3 3 0 1 0-6 0" fillRule="evenodd" fill="currentColor"/>
    <rect x="2.5" y="26" width="27" height="3" rx="1.5" fill="currentColor"/>
  </svg>
}

interface ModalProps {
  title:string; children:ReactNode; close:()=>void; busy?:boolean
  /** What was pressed on a page opens over that page in one of these: a list, a record with its two columns, a picture of the screen, or a whole other page. A press beside it closes it too. */
  size?:'list'|'record'|'picture'|'page'
  /** What its header shows in place of the title, and the buttons there. */
  heading?:ReactNode; actions?:ReactNode
  /** It is opened to read what is there, so no text field takes the focus. */
  reading?:boolean
  onKeyDown?:(event:KeyboardEvent<HTMLDialogElement>)=>void
}
export function Modal({title,children,close,busy=false,size,heading=title,actions,reading=false,onKeyDown}:ModalProps) {
  const {t}=useI18n()
  const ref=useRef<HTMLDialogElement>(null)
  // A layout effect, so that it closes while it is still in the page. A modal dialog that is only taken out gives the focus back to nothing.
  useLayoutEffect(()=>{
    const dialog=ref.current!
    dialog.showModal()
    // React has given `autoFocus` its focus before the dialog was open, where nothing can have it.
    const first=reading?dialog:dialog.querySelector<HTMLElement>('form .field')
    if(first&&!first.matches('select')) first.focus()
    return ()=>dialog.close()
  },[])
  // The rest of such a press would take the focus again that closing has just given back.
  const beside=(e:MouseEvent)=>{if(e.target===e.currentTarget&&!e.button&&!busy) {e.preventDefault();close()}}
  return <dialog ref={ref} aria-label={title} className={size&&'window'} data-size={size} tabIndex={reading?-1:undefined} onKeyDown={onKeyDown} onCancel={e=>{e.preventDefault(); if(!busy) close()}}
    onMouseDown={size&&beside}>
    <div className={size?'window-header':'flex items-center justify-between mb-5'}><h2 className={size?undefined:'sheet-title'}>{heading}</h2>{actions}
    <button type="button" className="icon" disabled={busy} aria-label={t('Close')} onClick={close}><X/></button></div>
    {children}
  </dialog>
}

export function Toggle({checked,onChange,label,disabled}:{checked:boolean; onChange:(next:boolean)=>void; label:string; disabled?:boolean}) {
  return <button type="button" role="switch" aria-checked={checked} aria-label={label} disabled={disabled}
    onClick={()=>onChange(!checked)} className="toggle">
    <span className="toggle-thumb"/>
  </button>
}

/** A file of docs/. The app has no such folder with it, so it leads to the repository. */
export function GuideLink({file}:{file:string}) {
  const {t} = useI18n()
  return <a className="inline-flex items-center gap-1 text-accent hover:underline" href={`https://github.com/hyungchulc/solum/blob/main/docs/${file}`} target="_blank" rel="noreferrer">{t('Open the guide on GitHub')}<ExternalLink/></a>
}

const NEAR = 90
/** What stays the same next to a change. Of a long text, only that much of it. */
function beside(text:string,after:boolean,before:boolean) {
  const letters = [...text]
  if (letters.length<=2*NEAR) return text
  const start = after?letters.slice(0,NEAR).join('').replace(/\s+\S{0,20}$/,''):'', end = before?letters.slice(-NEAR).join('').replace(/^\S{0,20}\s+/,''):''
  return start+(start&&end?' … ':'…')+end
}

/** What has changed in a page, as it reads: what goes away is crossed out, and what is new is marked. `diff` is that of `lineDiff`. */
export function ChangedText({diff}:{diff:string}) {
  const parts:{kind:string;was:string;now:string}[] = []
  for (const line of diff.split('\n')) {
    const mark = line[0]!, kind = mark==='-'||mark==='+'?'change':mark
    let part = parts.at(-1)
    if (part?.kind!==kind) parts.push(part = {kind,was:'',now:''})
    if (mark!=='+') part.was += line.slice(1)+'\n'
    if (mark!=='-') part.now += line.slice(1)+'\n'
  }
  const changes = (index:number) => parts[index]?.kind==='change'
  return <div className="changed-text">{parts.map(({kind,was,now},index)=>{
    if (kind==='@') return !!index&&<p key={index} className="muted">…</p>
    if (kind!=='change') {
      const same = plainText(now.replace(/^# .*\n/gm,'')).trim()
      return same&&<p key={index} className="muted">{beside(same,changes(index-1),changes(index+1))}</p>
    }
    if (!(was+now).trim()) return null
    const before = plainText(was).trim(), after = plainText(now).trim()
    // Of a new page, all is new.
    if (!was&&parts.length===2) return <p key={index}>{after}</p>
    // The same words can have other marks around them, such as a heading of another size.
    const words = before===after?wordDiff(was.trim(),now.trim()):wordDiff(before,after)
    return <p key={index}>{words.map(([mark,text],at)=>mark==='-'?<del key={at}>{text}</del>:mark==='+'?<ins key={at}>{text}</ins>:beside(text,at>0,at<words.length-1))}</p>
  })}</div>
}

/** A command, a key or an address, which stands in the letters of code unless it is `words`. */
export function CopyText({text,words=false}:{text:string;words?:boolean}) {
  const {t}=useI18n()
  const [state,setState]=useState<MessageKey>()
  return <div className="copy-text">
    <pre className="flex-1 min-w-0 p-1 select-all">{words?text:<code>{text}</code>}</pre>
    <button className="icon" aria-label={t('Copy')} title={t('Copy')} onClick={async()=>{
      try {await navigator.clipboard.writeText(text);setState('Copied')}
      catch {setState('Select and copy manually')}
      setTimeout(()=>setState(undefined),2000)
    }}>{state==='Copied'?<Check className="text-accent"/>:state?t(state):<Copy/>}</button>
  </div>
}

/** A memory plugin goes by its id. */
export const memoryNames = new Proxy({'memory-forest':'Memory Forest', 'llm-wiki':'LLM Wiki'} as Record<Bootstrap['activeMemorySystem'],string>, {
  get: (names,kind) => Reflect.get(names,kind) ?? String(kind).replace('custom:','')
})
