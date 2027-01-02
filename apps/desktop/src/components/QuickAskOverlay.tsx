import {useEffect,useLayoutEffect,useRef} from 'react'
import {useI18n} from '../i18n'
import {isImeEvent} from '../commandPalette'
import {nativeTimelineWindow} from '../nativeTimelineWindow'
import {timelineGeneration} from '../timelinePresentation'
import {TimelineConversation} from './TimelineConversation'
import type {Identity} from './AssistantIdentity'
import {MenusInFlow} from './MenuButton'

// Measure the intrinsic panel, never the viewport we are resizing. A streamed
// answer may change again while the previous size is on its way to the OS.
function useQuickAskSize() {
  const panel=useRef<HTMLElement>(null)
  useLayoutEffect(()=>{
    const node=panel.current,generation=timelineGeneration()
    if(!node||!generation||typeof ResizeObserver==='undefined')return
    let disposed=false,updating=false,requested=0,sent=0
    const fit=async()=>{
      updating=true
      try{
        const {invoke}=await import('@tauri-apps/api/core')
        while(!disposed&&sent!==requested){
          sent=requested
          const limit=await invoke<number>('resize_quick_ask',{generation,height:sent})
          if(!disposed&&limit>0)node.style.setProperty('--overlay-limit',limit+'px')
        }
      }catch{
        // A closing window refuses resizing. The outer viewport also scrolls
        // if the OS refused it while the panel was still open.
      }finally{updating=false}
    }
    const measure=()=>{
      const height=Math.ceil(node.getBoundingClientRect().height)
      if(!disposed&&height>0&&height!==requested){
        requested=height
        if(!updating)void fit()
      }
    }
    const observer=new ResizeObserver(measure)
    observer.observe(node);measure()
    return()=>{disposed=true;observer.disconnect()}
  },[])
  return panel
}

export function QuickAskOverlay({workspaceKey,identity,policyLocalOnly,modelDefault,pictureChoice,close}:{workspaceKey:string;identity?:Identity;policyLocalOnly:boolean;modelDefault:string;pictureChoice?:import('../../../../packages/core/src/types').PictureOutsideChoice;close:()=>void}) {
  const {t}=useI18n()
  const panel=useQuickAskSize(),beforeClose=useRef<(()=>Promise<boolean>)|undefined>(undefined)
  const closing=useRef(false)
  const closeNow=async()=>{
    if(closing.current)return
    closing.current=true
    try{if((!beforeClose.current||await beforeClose.current())&&panel.current)close()}
    finally{closing.current=false}
  }
  useEffect(()=>{
    const key=(event:KeyboardEvent)=>{
      if(event.defaultPrevented||isImeEvent(event)||event.key!=='Escape')return
      event.preventDefault();event.stopPropagation()
      if(!event.repeat)void closeNow()
    }
    document.addEventListener('keydown',key)
    return()=>document.removeEventListener('keydown',key)
  })
  return <section ref={panel} className="quick-ask-panel" aria-label={t('Quick Ask')}>
    <MenusInFlow.Provider value>
      <TimelineConversation workspaceKey={workspaceKey} identity={identity} policyLocalOnly={policyLocalOnly} modelDefault={modelDefault} pictureChoice={pictureChoice}
        nativeOverlay quickAsk beforeClose={beforeClose} onClose={()=>void closeNow()} onExpandHome={()=>nativeTimelineWindow.expandHome(workspaceKey)}/>
    </MenusInFlow.Provider>
  </section>
}
