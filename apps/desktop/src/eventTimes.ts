import { usualEnd } from '../../../packages/core/src/calendar/eventEnd'
import { dateOf, dayKey } from './components/ui'

// How the start and the end of an event move together in its form. A moment is a day alone, or a day with a time.

export const timeOf=(value?:string)=>{
  if(!value||value.length===10) return ''
  const date=dateOf(value)
  return `${String(date.getHours()).padStart(2,'0')}:${String(date.getMinutes()).padStart(2,'0')}`
}
const dayOf=(value?:string)=>value?dayKey(dateOf(value)):''
export const daysBetween=(from:string,to:string)=>Math.round((dateOf(dayOf(to)).getTime()-dateOf(dayOf(from)).getTime())/86_400_000)
/** The same time so many days later. A date without a time stays one. */
export function later(value:string,days:number) {
  const date=dateOf(value)
  date.setDate(date.getDate()+days)
  return value.length===10?dayKey(date):date.toISOString()
}
/** The end of an event that begins at another time. It goes on for as long as before. One that gets a time, or loses it, keeps only a later last day. */
export function endFor(end:string,from:string,to:string):string|undefined {
  const days=daysBetween(from,to)
  if(from.length===10===(to.length===10)) return timeOf(from)===timeOf(to)||end.length===10?later(end,days):new Date(Date.parse(to)+Date.parse(end)-Date.parse(from)).toISOString()
  const last=dayOf(later(end,days))
  return last>dayOf(to)?last:undefined
}

/** `timed` is how it was when it last had times, so that a time which is typed anew finds its length again. `night`: the end went to the next day by itself. */
export interface Span {start?:string;end?:string;timed?:{start:string;end:string};night?:boolean}

export const spanOf=(start?:string,end?:string):Span=>({start,end,night:isNight(start,end)})
const isNight=(start?:string,end?:string)=>!!start&&!!end&&start.length>10&&end.length>10&&daysBetween(start,end)===1&&timeOf(end)<timeOf(start)

/** It begins at another time. One that has got its first time ends an hour later, until the user says something else. */
export function begins(span:Span,to:string|undefined):Span {
  if(!to||to===span.start) return span
  const {start,end}=span, timed=to.length>10, from=timed&&span.timed?span.timed:start&&end?{start,end}:undefined
  const next=from?endFor(from.end,from.start,to):timed&&(!start||start.length===10)?usualEnd(to):undefined
  return {start:to,end:next,night:isNight(to,next),...(timed?{}:span.timed?{timed:span.timed}:start&&start.length>10&&end&&end.length>10&&{timed:{start,end}})}
}

/** The user has chosen the last day. */
export function endsOn({start}:Span,day:string,at:string):Span {
  if(!start||!day) return {start}
  return {start,end:start.length===10?day:joined(day,at||timeOf(usualEnd(start)))}
}

/** The user has chosen the time of the end. One that is earlier than the start is on the next day, and comes back from there when it was only half typed. */
export function endsAt({start,end,night}:Span,at:string):Span {
  if(!start||start.length===10) return {start,end}
  const day=dayOf(end??start), own=dayOf(start)
  if(!at) return {start,...(end&&{end:night?own:day}),night}
  if(day!==own&&!night) return {start,end:joined(day,at)}
  const over=at<timeOf(start)
  return {start,end:joined(over?later(own,1):own,at),night:over}
}
const joined=(day:string,at:string)=>new Date(`${day}T${at}`).toISOString()

/** The end that is saved. A last day without a time says nothing when it is the day of the start. */
export const endIn=({start,end}:Span)=>start&&end&&start.length>10&&end.length===10&&end===dayOf(start)?undefined:end
export const endsBefore=({start,end}:Span)=>!!start&&!!end&&(start.length===10||end.length===10?dayOf(end)<dayOf(start):Date.parse(end)<Date.parse(start))
