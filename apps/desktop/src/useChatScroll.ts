import {useCallback,useLayoutEffect,useRef} from 'react'

/** How far from the end still counts as following the conversation. */
const NEAR=80
/** Keeps the end of the chat in view while the user is there, and leaves them alone while they read further up. A question of
 * their own goes to the end again. `grown` changes with everything that the chat gets, and `first` when earlier messages come on top:
 * what was in view stays there then. So it does when `turns` grows above an answer that is read while it is written. That one is
 * marked with `data-answering`. When nothing but `turns` grows, an answer has come all at once, and is read from its start. */
export function useChatScroll(visible:boolean,asked:string|undefined,grown:string,first?:number,turns?:number) {
  const height=useRef(0),top=useRef(first)
  const log=useRef<HTMLDivElement>(null),reading=useRef<number|undefined>(undefined),last=useRef(asked)
  const count=useRef(turns),text=useRef(grown),writing=useRef<{of:Element;at:number}|undefined>(undefined),room=useRef<ResizeObserver|undefined>(undefined)
  /** Where the answer that is being written begins. */
  const look=useCallback(()=>{
    const view=log.current,of=view?.querySelector('[data-answering]')
    return writing.current=view&&of?{of,at:of.getBoundingClientRect().top-view.getBoundingClientRect().top+view.scrollTop}:undefined
  },[])
  const onScroll=useCallback(()=>{
    const view=log.current
    // A chat that is hidden has no height, and its place is kept.
    if(!view?.clientHeight)return
    reading.current=view.scrollHeight-view.scrollTop-view.clientHeight>NEAR?view.scrollTop:undefined
    look()
  },[look])
  // Together with what has come, so that nobody sees it further down first.
  useLayoutEffect(()=>{
    const before=writing.current,now=look(),atOnce=!now&&turns!==count.current&&asked===last.current&&grown===text.current&&first===top.current
    if(asked&&asked!==last.current)reading.current=undefined
    last.current=asked
    if(reading.current!==undefined&&log.current){
      if(first!==undefined&&top.current!==undefined&&first<top.current)reading.current+=log.current.scrollHeight-height.current
      else if(turns!==count.current&&before&&before.of===now?.of&&reading.current>=before.at)reading.current+=now.at-before.at
    }
    top.current=first;count.current=turns;text.current=grown
    if(visible&&log.current&&!atOnce)log.current.scrollTop=reading.current??log.current.scrollHeight
  },[visible,asked,grown,first,turns,look])
  const ref=useCallback((view:HTMLDivElement|null)=>{
    log.current=view;room.current?.disconnect();room.current=undefined
    if(!view||typeof ResizeObserver==='undefined')return
    // What comes above the field takes room from the chat. Whoever is at its end stays there.
    let was=view.clientHeight
    room.current=new ResizeObserver(()=>{
      const now=view.clientHeight
      if(now&&now<was&&view.scrollHeight-view.scrollTop-was<=NEAR)view.scrollTop=view.scrollHeight
      if(now)was=now
    })
    room.current.observe(view)
  },[])
  /** Right before earlier messages are asked for. Whoever does that reads further up. */
  const beforeEarlier=useCallback(()=>{if(log.current){height.current=log.current.scrollHeight;reading.current??=log.current.scrollTop}},[])
  return {ref,onScroll,beforeEarlier}
}

/** What is in the chat has got taller by `more` on its own, such as a card that has just read its state. Whoever was at the end stays there. */
export function keepChatEnd(inside:Element|null,more:number) {
  const view=inside?.closest('[role="log"]')
  if(view&&more>0&&view.scrollHeight-view.scrollTop-view.clientHeight-more<=NEAR)view.scrollTop=view.scrollHeight
}
