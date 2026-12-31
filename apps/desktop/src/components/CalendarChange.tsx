import { useEffect, useState } from 'react'
import type { CalendarChangeInfo, CalendarEventFacts, CalendarGuests, RowScope, UpdateRecordInput } from '../api'
import { useApi } from '../workspace'
import { useI18n, type MessageKey } from '../i18n'
import { Disclosure, errorMessage, stamp, useAction } from './ui'

const PROBLEMS={
  gone:'This event is not in the calendar any more.',
  cannot:'Solum cannot change it like this in the calendar without losing something, so it is as it was there. Choose only this one, or change it in the calendar itself.',
  refused:'The calendar did not accept your change.',
  changed:'It was changed in the calendar meanwhile, so Solum has done nothing there. Look at it again.',
  guests:'The guests are not the ones you have seen, so nothing went to the calendar. Look at them again.',
  late:'The calendar could not be reached in time, so nobody gets a message and it is as it was there.',
} satisfies Record<NonNullable<CalendarChangeInfo['problem']>,MessageKey>
const SCOPES:[RowScope,MessageKey][]=[['one','Only this one'],['following','This one and all that follow'],['all','Every repeat']]

/** What has become of a change at the calendar, in words. */
export function useChangeText() {
  const {t}=useI18n()
  return ({state,problem,op}:CalendarChangeInfo)=>problem?[t(PROBLEMS[problem]),...(state==='failed'&&op==='edit'?[t('What you changed stays in Solum.')]:[])].join(' ')
    :t(state==='done'?op==='edit'?'The calendar has your change.':'It is deleted in the calendar too.':state==='undoing'?'This is still being taken back in the calendar.':'The calendar has not answered yet. Solum sends your change as soon as it can.')
}

/** The guests as the server has them now. A yes counts for exactly these. */
function useGuests(needed:boolean,ask:()=>Promise<CalendarGuests>) {
  const [found,setFound]=useState<CalendarGuests>(), [failure,setFailure]=useState('')
  useEffect(()=>{
    if(!needed) return
    let here=true
    ask().then(guests=>{if(here) setFound(guests)},error=>{if(here) setFailure(errorMessage(error))})
    return ()=>{here=false}
    // Asked once, for the event that this was opened for.
  },[])
  return {found,failure}
}
function GuestList({found,failure}:ReturnType<typeof useGuests>) {
  const {t}=useI18n()
  if(failure) return <><p role="alert">{failure}</p><p>{t('Without knowing who the guests are, Solum changes nothing in the calendar.')}</p></>
  if(!found) return <p role="status">{t('Solum is looking who the guests are.')}</p>
  return found.guests.length?<><p>{t('It has guests. Their calendar server may send them a message about this:')}</p>
    <ul className="list-disc pl-5 max-h-40 overflow-y-auto break-words">{found.guests.map(({address,name,organizer})=>{
      const who=name&&name.toLowerCase()!==address.toLowerCase()?`${name} (${address})`:address
      return <li key={address}>{organizer?t('{name}, who invites',{name:who}):who}</li>
    })}</ul></>:null
}

/** Takes a change back at the calendar. Where guests may hear of that, they are shown first. */
export function UndoChange({change,done}:{change:CalendarChangeInfo;done:(change:CalendarChangeInfo|null)=>void}) {
  const api=useApi(), {t}=useI18n(), {busy,error,run}=useAction(), [asking,setAsking]=useState(false)
  const undo=(guests?:string)=>void run('undo',async()=>done((await api.undoCalendarChange(change.id,guests)).change))
  return <>{asking?<UndoGuests change={change} busy={!!busy} undo={undo} cancel={()=>setAsking(false)}/>:<button type="button" className="btn" disabled={!!busy} onClick={()=>change.guests?setAsking(true):undo()}>{t('Undo')}</button>}
    {busy&&<p role="status">{t('Solum is telling the calendar.')}</p>}{error&&<p role="alert">{error}</p>}</>
}
function UndoGuests({change,busy,undo,cancel}:{change:CalendarChangeInfo;busy:boolean;undo:(guests:string)=>void;cancel:()=>void}) {
  const api=useApi(), {t}=useI18n(), guests=useGuests(true,()=>api.calendarChangeGuests(change.id))
  return <div className="space-y-2"><GuestList {...guests}/><div className="flex flex-wrap gap-2">
    <button type="button" className="btn" disabled={busy} onClick={cancel}>{t('Cancel')}</button>
    <button type="button" className="btn" disabled={busy||!guests.found} onClick={()=>undo(guests.found!.digest)}>{t('Take it back and let them know')}</button></div></div>
}

/** What a change of an event of a calendar is for. Nothing goes to the calendar before the person has chosen, each time. */
export function CalendarAsk({recordId,facts,op,changes,seen,onlyHere,cancel,done}:{
  recordId:string; facts:CalendarEventFacts; op:'edit'|'delete'; changes?:UpdateRecordInput; seen?:UpdateRecordInput
  /** Changes or deletes it in Solum alone, as before. */
  onlyHere:()=>void; cancel:()=>void
  /** With what has become of it. */
  done:(change:CalendarChangeInfo|null)=>void
}) {
  const api=useApi(), {t}=useI18n(), {busy,error,run}=useAction(), {calendar,repeats}=facts, withGuests=facts.guests>0
  const guests=useGuests(withGuests,()=>api.calendarEventGuests(recordId)), edit=op==='edit', wait=!!busy||(withGuests&&!guests.found)
  const go=(scope:RowScope)=>void run('change',async()=>done((await api.changeCalendarEvent(recordId,{op,scope,...(changes&&{changes}),...(seen&&{seen}),...(guests.found&&{guests:guests.found.digest})})).change))
  const label=t(repeats?edit?'This event repeats in the calendar “{calendar}”. What should your change count for?':'This event repeats in the calendar “{calendar}”. What should be deleted there?':'This event is in the calendar “{calendar}”.',{calendar})
  return <div role="alertdialog" aria-label={label} className="warning rounded-lg p-3 space-y-2">
    <p>{label}</p>
    {withGuests&&<GuestList {...guests}/>}
    <div className="flex flex-wrap gap-2">
      {repeats?SCOPES.map(([scope,text],index)=><button key={scope} type="button" className={edit?'btn':'btn text-destructive'} autoFocus={!index&&edit} disabled={wait} onClick={()=>go(scope)}>{t(text)}</button>)
        :<button type="button" className={edit?'btn':'btn text-destructive'} disabled={wait} onClick={()=>go('all')}>{t(edit?'Change it and let them know':'Delete it in the calendar too')}</button>}
      <button type="button" className="btn" disabled={!!busy} onClick={onlyHere}>{t(edit?'Change it only in Solum':'Delete it only in Solum')}</button>
      <button type="button" className="btn" disabled={!!busy} onClick={cancel}>{t(edit?'Keep writing':'Cancel')}</button></div>
    {busy&&<p role="status">{t('Solum is telling the calendar.')}</p>}
    {error&&<p role="alert">{error}</p>}
  </div>
}

/** What came of it, with the way back. */
export function CalendarResult({change,close}:{change:CalendarChangeInfo;close:()=>void}) {
  const {t}=useI18n(), say=useChangeText(), [now,setNow]=useState<CalendarChangeInfo|null>(change)
  return <div className="space-y-3"><p role="status">{now?say(now):t('The calendar has it as it was before.')}</p>
    <div className="flex flex-wrap gap-2">{now?.undo&&<UndoChange key={now.state} change={now} done={setNow}/>}
      <button type="button" className="btn primary" autoFocus onClick={close}>{t('Close')}</button></div></div>
}

/** Under a calendar in Connections: what did not get there, and what can still be taken back. */
export function CalendarChanges({changes,refresh}:{changes:CalendarChangeInfo[];refresh:()=>void}) {
  const {t,locale}=useI18n(), say=useChangeText()
  if(!changes.length) return null
  return <Disclosure title={t('Changes of events that repeat or have guests: {count}',{count:changes.length})}><ul className="space-y-2">{changes.map(change=><li key={change.id} className="space-y-1">
    <p className="break-words">“{change.title}” <span className="muted">· {t(change.op==='edit'?'Changed':'Deleted')}{change.repeats&&` · ${t(SCOPES.find(([scope])=>scope===change.scope)![1])}`} · {stamp(change.at,locale)}</span></p>
    {change.state!=='done'||change.problem?<p className="muted">{say(change)}</p>:null}
    {change.undo&&<UndoChange change={change} done={refresh}/>}</li>)}</ul></Disclosure>
}
