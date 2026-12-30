import {useCallback,useLayoutEffect,useRef} from 'react'

/** How far from the end still counts as following the conversation. */
const NEAR=80
/** Keeps the end of the chat in view while the user is there, and leaves them alone while they read further up. A question of
 * their own goes to the end again. `grown` changes with everything that the chat gets. */
export function useChatScroll(visible:boolean,asked:string|undefined,grown:string) {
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
    if(visible&&log.current)log.current.scrollTop=reading.current??log.current.scrollHeight
  },[visible,asked,grown])
  return {ref:log,onScroll}
}
