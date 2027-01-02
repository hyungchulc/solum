import {useCallback,useLayoutEffect,useRef} from 'react'

/** How far from the end still counts as following the conversation. */
const NEAR=80
/** Keeps the end of the chat in view while the user is there, and leaves them alone while they read further up. A question of
 * their own goes to the end again. `grown` changes with everything that the chat gets, and `first` when earlier messages come on top:
 * what was in view stays there then. */
export function useChatScroll(visible:boolean,asked:string|undefined,grown:string,first?:number) {
  const height=useRef(0),top=useRef(first)
  const log=useRef<HTMLDivElement>(null),reading=useRef<number|undefined>(undefined),last=useRef(asked)
  const onScroll=useCallback(()=>{
    const view=log.current
    // A chat that is hidden has no height, and its place is kept.
    if(view?.clientHeight)reading.current=view.scrollHeight-view.scrollTop-view.clientHeight>NEAR?view.scrollTop:undefined
  },[])
  // Together with what has come, so that nobody sees it further down first.
  useLayoutEffect(()=>{
    if(asked&&asked!==last.current)reading.current=undefined
    last.current=asked
    if(first!==undefined&&top.current!==undefined&&first<top.current&&reading.current!==undefined&&log.current)reading.current+=log.current.scrollHeight-height.current
    top.current=first
    if(visible&&log.current)log.current.scrollTop=reading.current??log.current.scrollHeight
  },[visible,asked,grown,first])
  /** Right before earlier messages are asked for. Whoever does that reads further up. */
  const beforeEarlier=useCallback(()=>{if(log.current){height.current=log.current.scrollHeight;reading.current??=log.current.scrollTop}},[])
  return {ref:log,onScroll,beforeEarlier}
}

/** What is in the chat has got taller by `more` on its own, such as a card that has just read its state. Whoever was at the end stays there. */
export function keepChatEnd(inside:Element|null,more:number) {
  const view=inside?.closest('[role="log"]')
  if(view&&more>0&&view.scrollHeight-view.scrollTop-view.clientHeight-more<=NEAR)view.scrollTop=view.scrollHeight
}
