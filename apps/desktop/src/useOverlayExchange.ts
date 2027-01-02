import {useLayoutEffect,useRef,useState} from 'react'
import type {ConversationTurn} from './api'
import {turnCount,type HomeSnapshot} from './useCanonicalHome'
import {answersOverlayAsk} from './overlayPlace'

type Observation={workspace:string;conversation:string|null;length:number;last?:ConversationTurn;show:boolean}
const sameTurn=(a:ConversationTurn|undefined,b:ConversationTurn|undefined)=>a===b||!!a&&!!b&&a.createdAt===b.createdAt&&a.message===b.message&&a.reply===b.reply&&a.modelUsed===b.modelUsed
/** A compact overlay is not a new conversation. Remember the first observed
 * persisted boundary, display at most the latest appended exchange, and never
 * filter or mutate the canonical snapshot supplied to the composer. With `resumes`, one that opens again begins with the answer to
 * its own last question. */
export function useOverlayExchange(workspaceKey:string,snapshot:HomeSnapshot|undefined,resumes=true):HomeSnapshot["turns"][number]|undefined {
  const observed=useRef<Observation|undefined>(undefined)
  const [shown,setShown]=useState<Observation|undefined>()
  useLayoutEffect(()=>{
    if(!snapshot||snapshot.workspaceKey!==workspaceKey){observed.current=undefined;setShown(undefined);return}
    const previous=observed.current,conversation=snapshot.conversation?.id??null,length=turnCount(snapshot),last=snapshot.turns.at(-1)
    const sameScope=previous?.workspace===workspaceKey
    // A first conversation can be created and answered between two polls.
    // Replacing/resetting an existing conversation is instead a new baseline.
    const sameConversation=sameScope&&previous.conversation===conversation
    const firstCreation=sameScope&&previous.conversation===null&&previous.length===0&&conversation!==null
    const appended=!!(previous&&(sameConversation||firstCreation)&&length>previous.length&&
      (previous.length===0||sameTurn(previous.last,snapshot.turns[previous.length-1-(snapshot.earlier?.count??0)])))
    const retained=!!(previous?.show&&sameConversation&&length===previous.length&&sameTurn(previous.last,last))
    // The window was closed while its own question was answered, or right after. What it opens with is that answer.
    const resumed=resumes&&!sameScope&&answersOverlayAsk(workspaceKey,conversation,length,last?.createdAt)
    const next={workspace:workspaceKey,conversation,length,last,show:appended||retained||resumed}
    observed.current=next;setShown(current=>next.show?(current?.workspace===next.workspace&&current.conversation===next.conversation&&current.length===next.length&&sameTurn(current.last,next.last)?current:next):undefined)
  },[workspaceKey,snapshot,resumes])
  if(!snapshot||snapshot.workspaceKey!==workspaceKey||shown?.workspace!==workspaceKey||shown.conversation!==(snapshot.conversation?.id??null)||
      shown.length!==turnCount(snapshot)||!sameTurn(shown.last,snapshot.turns.at(-1)))return undefined
  return snapshot.turns.at(-1)
}
