import { useState } from 'react'
import { Repeat } from 'lucide-react'
import type { OneDbRecord, TaskRepeat } from '../api'
import { atOfDue, comingUp, hasMissed, planFrom, planOf, REPEAT_UNITS, ruleOf, weekdayPlace, type RepeatPlan } from '../../../../packages/core/src/calendar/repeat'
import { formatNumber, intlLocale, useI18n, type MessageKey, type SupportedLocale } from '../i18n'
import { dateOf, dayKey, Disclosure, shortDate } from './ui'

type T=ReturnType<typeof useI18n>['t']
export const zoneHere=()=>Intl.DateTimeFormat().resolvedOptions().timeZone
/** All that can be chosen. One that is chosen already is among them, also when this system does not know it. */
export const timeZones=(chosen:string)=>[...new Set([...(chosen?[chosen]:[]),...Intl.supportedValuesOf('timeZone')])]
const EVERY={day:['Every day','Every {count} days'],week:['Every week','Every {count} weeks'],month:['Every month','Every {count} months'],year:['Every year','Every {count} years']} as const satisfies Record<RepeatPlan['unit'],[MessageKey,MessageKey]>
const HOW_MANY={day:'Every how many days',week:'Every how many weeks',month:'Every how many months',year:'Every how many years'} as const satisfies Record<RepeatPlan['unit'],MessageKey>
const PLACES:Record<number,MessageKey>={1:'The first {weekday}',2:'The second {weekday}',3:'The third {weekday}',4:'The fourth {weekday}',[-1]:'The last {weekday}'}
/** Earlier times that are listed. The table has the others. */
const EARLIER=20
/** 2023 began on a Sunday. */
const weekday=(locale:SupportedLocale,day:number,style:'short'|'long')=>new Date(2023,0,1+day).toLocaleDateString(intlLocale(locale),{weekday:style})
const inWeek=(days:readonly number[])=>[1,2,3,4,5,6,0].filter(day=>days.includes(day))
/** With the year only when that is another one. */
const dayText=(value:string,locale:SupportedLocale)=>{const date=dateOf(value.slice(0,10));return date.toLocaleDateString(intlLocale(locale),{month:'short',day:'numeric',...(date.getFullYear()!==new Date().getFullYear()&&{year:'numeric'})})}

function onText(on:RepeatPlan['on'],t:T,locale:SupportedLocale) {
  if(!on||on==='last') return t('The last day')
  return 'day' in on?t('Day {day}',{day:on.day}):t(PLACES[on.nth]!,{weekday:weekday(locale,on.weekday,'long')})
}
/** How a task repeats, in one line. A rule that Solum cannot say in words stands as it is. */
export function repeatText({rule,at,fromDone}:Pick<TaskRepeat,'rule'|'at'|'fromDone'>,t:T,locale:SupportedLocale):string {
  const plan=planOf(rule,at,fromDone)
  if(!plan) return rule
  const {unit,every,days,on,month,day,until,count}=plan, [one,many]=EVERY[unit]
  const when=days?inWeek(days).map(item=>weekday(locale,item,'short')).join(', '):on?onText(on,t,locale):day?new Date(2024,month!-1,day).toLocaleDateString(intlLocale(locale),{month:'long',day:'numeric'}):''
  let text=every===1?t(one):t(many,{count:formatNumber(locale,every)})
  if(when) text=t('{rule}: {when}',{rule:text,when})
  if(fromDone) text=t('{rule}, counted from the day it was done',{rule:text})
  return until?t('{rule}, until {date}',{rule:text,date:dayText(until,locale)}):count?t('{rule}, {count} left',{rule:text,count:formatNumber(locale,count)}):text
}

const isOpen=({status}:Pick<OneDbRecord,'status'>)=>status!=='done'&&status!=='archived'
/** The date of a record in a list. An open task that stands for several missed ones says since when. */
export function DueText({record}:{record:OneDbRecord}) {
  const {t,locale}=useI18n(), date=record.dueAt||record.startAt, {repeat}=record
  if(!date) return null
  if(!repeat) return <>{shortDate(date,locale)}</>
  const how=repeatText(repeat,t,locale)
  return <span className="inline-flex items-center gap-1">{isOpen(record)&&hasMissed(repeat,Date.now(),zoneHere())?t('since {date}',{date:shortDate(date,locale)}):shortDate(date,locale)}
    <span role="img" aria-label={how} title={how}><Repeat size={13} aria-hidden="true"/></span></span>
}

/** What the form knows of how the task repeats. No plan is one that does not. */
export interface RepeatDraft {plan?:RepeatPlan;fromDone:boolean;touched:boolean}
export const draftFrom=(repeat?:TaskRepeat):RepeatDraft=>({plan:repeat&&planOf(repeat.rule,repeat.at,repeat.fromDone),fromDone:!!repeat?.fromDone,touched:false})
/** What is sent. Undefined while the plan is not complete, such as a week without a day. */
export const inputOf=({plan,fromDone}:RepeatDraft)=>{const rule=plan&&ruleOf(plan,fromDone);return rule?{rule,...(fromDone&&{fromDone:true})}:undefined}

/** `due` is the date in the form, as the record would have it. */
export function RepeatFields({record,records,due,draft,change,busy,blocked,skip,stop,open}:{
  record?:OneDbRecord;records:OneDbRecord[];due?:string;draft:RepeatDraft;change:(draft:RepeatDraft)=>void;busy:boolean;
  /** Something in the form is not saved. */
  blocked:boolean;skip:()=>void;stop:()=>void;open?:(record:OneDbRecord)=>void
}) {
  const {t,locale}=useI18n(), {plan,fromDone,touched}=draft, repeat=record?.repeat, zone=zoneHere()
  const [now]=useState(()=>Date.now())
  const earlier=repeat?records.filter(one=>one.id!==record!.id&&one.repeat?.series===repeat.series&&one.repeat.closed).sort((a,b)=>b.repeat!.closed!.localeCompare(a.repeat!.closed!)):[]
  const history=!!earlier.length&&<Disclosure title={t('Earlier times: {count}',{count:formatNumber(locale,earlier.length)})}><ul className="space-y-1">{earlier.slice(0,EARLIER).map(one=>{
    const text=t(one.repeat!.skipped?'Skipped {date}':'Done {date}',{date:dayText(dayKey(new Date(one.repeat!.closed!)),locale)})+(one.dueAt?' · '+t('Due date')+': '+dayText(atOfDue(one.dueAt,zone),locale):'')
    return <li key={one.id}>{open?<button type="button" className="text-left hover:text-accent" onClick={()=>open(one)}>{text}</button>:text}</li>
  })}</ul></Disclosure>
  if(repeat?.elsewhere) return <p className="muted break-words">{t('The list that this task came from repeats it: {rule}. Solum does not change that, and waits for the list to bring the next date.',{rule:repeatText(repeat,t,locale)})}</p>
  if(record&&repeat?.closed) return <div className="space-y-2"><p className="muted break-words">{t('This is one time of a task that repeats: {rule}',{rule:repeatText(repeat,t,locale)})}</p>{history}</div>
  const canStop=!!repeat&&isOpen(record!), actions=canStop&&<div className="flex flex-wrap gap-2">
    <button type="button" className="btn" disabled={busy||blocked} onClick={skip}>{t('Skip this time')}</button>
    <button type="button" className="btn" disabled={busy||blocked} onClick={stop}>{t('Stop repeating')}</button></div>
  // One from another program, that Solum goes by without being able to change it.
  if(repeat&&!touched&&!plan) return <div className="space-y-2"><p className="muted break-words">{t('This task repeats by a rule that Solum cannot change: {rule}',{rule:repeat.rule})}</p>{actions}{history}</div>
  const at=due&&atOfDue(due,zone), set=(next:Partial<RepeatPlan>)=>change({...draft,plan:{...plan!,...next},touched:true})
  const whole=(value:string)=>Math.max(1,Math.min(999,Math.round(Number(value))||1))
  const rule=plan&&ruleOf(plan,fromDone), series=at&&rule?touched||!repeat?{rule,at,fromDone:fromDone||undefined}:repeat:undefined
  const dates=series&&comingUp(series,3,now,zone).map(date=>dayText(date,locale))
  const nth=at&&weekdayPlace(at), on=plan?.on==='last'?'last':plan?.on&&'nth' in plan.on?'weekday':'day', end=plan?.until?'day':plan?.count?'count':'never'
  return <div className="space-y-3">
    <div className="grid grid-cols-2 gap-4">
      <label>{t('Repeats')}<select className="field" disabled={!at} value={at&&plan?plan.unit:''} onChange={e=>change({fromDone,plan:e.target.value?planFrom(e.target.value as RepeatPlan['unit'],at!):undefined,touched:true})}>
        <option value="">{t('Does not repeat')}</option>{REPEAT_UNITS.map(unit=><option key={unit} value={unit}>{t(EVERY[unit][0])}</option>)}</select></label>
      {at&&plan&&<>
        <label>{t(HOW_MANY[plan.unit])}<input type="number" className="field" min={1} max={999} step={1} required value={plan.every} onChange={e=>set({every:whole(e.target.value)})}/></label>
        <label>{t('Counts from')}<select className="field" value={fromDone?'done':'date'} onChange={e=>{
          const done=e.target.value==='done', {unit,every,until,count}=plan
          change({fromDone:done,touched:true,plan:done?{unit,every,...(until&&{until}),...(count&&{count})}:{...planFrom(unit,at),every,...(until&&{until}),...(count&&{count})}})
        }}><option value="date">{t('The due date')}</option><option value="done">{t('The day it was done')}</option></select></label>
        {plan.unit==='month'&&!fromDone&&nth&&<label>{t('Which day')}<select className="field" value={on} onChange={e=>set({on:e.target.value==='last'?'last':e.target.value==='weekday'?nth:{day:Number(at.slice(8,10))}})}>
          <option value="day">{onText(plan.on&&plan.on!=='last'&&'day' in plan.on?plan.on:{day:Number(at.slice(8,10))},t,locale)}</option><option value="last">{t('The last day')}</option>
          <option value="weekday">{onText(plan.on&&plan.on!=='last'&&'nth' in plan.on?plan.on:nth,t,locale)}</option></select></label>}
        <label>{t('Ends')}<select className="field" value={end} onChange={e=>set({until:e.target.value==='day'?at.slice(0,10):undefined,count:e.target.value==='count'?10:undefined})}>
          <option value="never">{t('Never')}</option><option value="day">{t('On a day')}</option><option value="count">{t('After a number of times')}</option></select></label>
        {end==='day'&&<label>{t('Last day')}<input type="date" className="field" required min={at.slice(0,10)} value={plan.until} onChange={e=>{if(e.target.value) set({until:e.target.value})}}/></label>}
        {end==='count'&&<label>{t('How many times, with this one')}<input type="number" className="field" min={1} max={999} step={1} required value={plan.count} onChange={e=>set({count:whole(e.target.value)})}/></label>}
      </>}
    </div>
    {!at&&<p className="muted">{t('Choose a due date first. A task that repeats counts from there.')}</p>}
    {at&&plan?.days&&!fromDone&&<fieldset className="flex flex-wrap gap-3"><legend className="mb-1">{t('On these days')}</legend>{inWeek([0,1,2,3,4,5,6]).map(day=><label key={day} className="flex items-center gap-1">
      <input type="checkbox" checked={plan.days!.includes(day)} onChange={e=>set({days:e.target.checked?[...plan.days!,day]:plan.days!.filter(other=>other!==day)})}/><span>{weekday(locale,day,'short')}</span></label>)}</fieldset>}
    {at&&plan&&<p role="status" className="muted">{!rule?t('Choose at least one day of the week.'):!dates?.length?t('This is the last time.'):t(fromDone?'Next, if each is done on its day: {dates}':'Next: {dates}',{dates:dates.join(' · ')})}
      {repeat&&touched&&rule?' '+t('A change of how it repeats counts from this one on.'):''}</p>}
    {actions}{history}
  </div>
}
