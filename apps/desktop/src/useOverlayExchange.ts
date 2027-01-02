import {useReducer,useRef} from 'react'
import {turnCount,type HomeSnapshot} from './useCanonicalHome'
import {answersOverlayAsk} from './overlayPlace'
import {homeTurns,type useAskedHere} from './useHomeTurn'

type Turn=HomeSnapshot['turns'][number]
/** What was seen of the conversation last. Turns are counted from its beginning. */
type Seen={workspace:string;conversation:string|null;length:number;last?:Turn
  /** The first one that this window shows. */
  from:number
  /** How many there were when the last question was sent from here, until that one is seen. */
  sent?:number}
const sameTurn=(a:Turn|undefined,b:Turn|undefined)=>a===b||!!a&&!!b&&a.createdAt===b.createdAt&&a.message===b.message&&a.reply===b.reply&&a.modelUsed===b.modelUsed
/** A small window is not a new conversation: it shows what has come since it was opened. The answers to what was asked in it stay, in the
 * order in which they come, so that none goes away while it is read because another question is answered too. Of all others it is only the
 * newest. The next question puts them away. With `resumes`, a window that opens again begins with the answer to its own last question.
 * It never filters or changes the snapshot that the composer gets. */
export function useOverlayExchange(workspaceKey:string,snapshot:HomeSnapshot|undefined,asked:ReturnType<typeof useAskedHere>,resumes=true) {
  const seen=useRef<Seen|undefined>(undefined),[,redraw]=useReducer((count:number)=>count+1,0)
  let turns:Turn[]=[]
  if(!snapshot||snapshot.workspaceKey!==workspaceKey)seen.current=undefined
  else{
    const before=seen.current,conversation=snapshot.conversation?.id??null,length=turnCount(snapshot),earlier=snapshot.earlier?.count??0,last=snapshot.turns.at(-1)
    // A first conversation can be created and answered between two looks. Another one in the place of this one is a new beginning.
    const goesOn=before?.workspace===workspaceKey&&length>=before.length&&(before.conversation===conversation||before.conversation===null&&before.length===0)&&
      (before.length===0||sameTurn(before.last,snapshot.turns[before.length-1-earlier]))
    // The window was closed while its own question was answered, or right after. What it opens with is that answer.
    const resumed=resumes&&before?.workspace!==workspaceKey&&answersOverlayAsk(workspaceKey,conversation,length,last?.createdAt)
    const now:Seen=seen.current={workspace:workspaceKey,conversation,length,last,from:goesOn?before.from:resumed?length-1:length,...(goesOn&&{sent:before.sent})}
    const since=(from:number)=>snapshot.turns.slice(Math.max(0,from-earlier))
    if(now.sent!==undefined&&[...since(now.sent),...homeTurns(snapshot),...(snapshot.next??[])].some(asked.isNewest))Object.assign(now,{from:Math.max(now.from,now.sent),sent:undefined})
    turns=since(now.from).filter((turn,index,all)=>asked.has(turn)||index===all.length-1)
  }
  return {turns,
    /** Right before a question is sent from here. */
    sends:()=>{if(seen.current)seen.current.sent=seen.current.length},
    /** The user has read them, or writes something new. */
    dismiss:()=>{if(seen.current){seen.current.from=seen.current.length;redraw()}}}
}
