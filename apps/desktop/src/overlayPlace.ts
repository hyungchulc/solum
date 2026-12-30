/** Where the user was in the Timeline or Quick Ask window. That window is destroyed when it closes, and it closes as soon as
 * another app gets the focus, so its own state cannot keep this. Ids, counts and times only, never words, for this computer. */
export const OVERLAY_PLACE_MS=30*60_000
const askKey='solum.overlay-ask',momentKey='solum.timeline-moment'
export type OverlayAsk={conversation:string|null;turns:number;at:number}
export type TimelineMoment={id:string;time:number;at:number}
const finite=(value:unknown):value is number=>typeof value==='number'&&Number.isFinite(value)
function read(key:string,workspace:string):Record<string,unknown>|undefined {
  try{
    const value:unknown=JSON.parse(window.localStorage.getItem(key)??'null')
    if(value&&typeof value==='object'&&(value as {workspace?:unknown}).workspace===workspace&&finite((value as {at?:unknown}).at))return value as Record<string,unknown>
  }catch{/* Without it, the window opens as it does for the first time. */}
}
function write(key:string,value?:object) {
  try{if(value)window.localStorage.setItem(key,JSON.stringify(value));else window.localStorage.removeItem(key)}catch{/* as above */}
}
const recent=(at:number,now=Date.now())=>at<=now&&now-at<OVERLAY_PLACE_MS

/** The question that was sent from this window, by how long the conversation was then. `ahead` counts what is answered before it. */
export const noteOverlayAsk=(workspace:string,conversation:string|null,turns:number,ahead=0)=>write(askKey,{workspace,conversation,turns,ahead,at:Date.now()})
/** Whether the last turn answers the question that this window has sent, or one before it, and is new enough to be what the user comes back for. */
export function answersOverlayAsk(workspace:string,conversation:string|null,turns:number,answeredAt:string|undefined):boolean {
  const ask=read(askKey,workspace)
  if(!ask||turns<=Number(ask.turns)||turns>Number(ask.turns)+1+(Number(ask.ahead)||0)||ask.conversation!==null&&ask.conversation!==conversation)return false
  const answered=Date.parse(answeredAt??'')
  return recent(ask.at as number)||recent(answered)
}

/** The capture that the user went back to. None while they are at the newest one, so that the timeline opens at the newest then. */
export const noteTimelineMoment=(workspace:string,moment?:{id:string;time:number})=>write(momentKey,moment&&{workspace,...moment,at:Date.now()})
export function timelineMoment(workspace:string):TimelineMoment|undefined {
  const moment=read(momentKey,workspace)
  return moment&&typeof moment.id==='string'&&finite(moment.time)&&recent(moment.at as number)?moment as TimelineMoment:undefined
}
