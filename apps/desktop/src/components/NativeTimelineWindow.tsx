import type {Identity} from './AssistantIdentity'
import { useEffect,useRef,useState,type CSSProperties } from 'react'
import { api,apiOf,showWorkspace } from '../api'
import { WorkspaceApi } from '../workspace'
import { initializeI18n,useI18n } from '../i18n'
import { initializeTheme } from '../theme'
import { nativeTimelineWindow,timelineInsets } from '../nativeTimelineWindow'
import { Timeline } from './Timeline'
import {QuickAskOverlay} from './QuickAskOverlay'
import {isNativeQuickAskWindow} from '../nativeQuickAsk'
import { Part } from './Part'
import { isImeEvent } from '../commandPalette'
import { errorMessage } from './ui'

/** Native-only history reader. Never bootstrap the full workspace or register shortcuts here. */
export function NativeTimelineWindow(){
  const {t}=useI18n()
  const quickAsk=isNativeQuickAskWindow()
  const [context,setContext]=useState<{workspaceKey:string;shortcut:string;identity?:Identity;homeLocalOnly:boolean;defaultModel:string;pictureOutside:import('../../../../packages/core/src/types').PictureOutsideChoice}>()
  const [error,setError]=useState('')
  const [tries,retry]=useState(0)
  const [closing,setClosing]=useState(false)
  const closingNow=useRef(false)
  const readySent=useRef(false)
  const close=()=>{if(closingNow.current)return;closingNow.current=true;setClosing(true);showWorkspace(undefined);void nativeTimelineWindow.close().catch(()=>{closingNow.current=false;setClosing(false);setError(t(quickAsk?'Quick Ask could not be opened.':'The timeline could not be loaded.'))})}
  useEffect(()=>{
    if(closing)return
    const stop=new AbortController()
    let timer:ReturnType<typeof setTimeout>|undefined,workspace:string|undefined
    function accept(next:Awaited<ReturnType<typeof api.timelineContext>>){
      if(stop.signal.aborted||closingNow.current)return
      if(workspace&&workspace!==next.workspaceKey){close();return}
      workspace=next.workspaceKey
      showWorkspace(next.workspaceKey)
      initializeTheme().syncFromSettings(next.appearance)
      initializeI18n().setPreference(next.language)
      setContext({workspaceKey:next.workspaceKey,shortcut:next.shortcut,identity:next.identity,homeLocalOnly:next.homeLocalOnly,defaultModel:next.defaultModel,pictureOutside:next.pictureOutside});setError('')
    }
    const refresh=async()=>{
      try {accept(await api.timelineContext(stop.signal))}
      catch(failure){if(!stop.signal.aborted&&!closingNow.current){setContext(undefined);showWorkspace(undefined);setError(errorMessage(failure))}}
      finally{if(!stop.signal.aborted&&!closingNow.current)timer=setTimeout(()=>void refresh(),1000)}
    }
    void refresh()
    return()=>{stop.abort();clearTimeout(timer);showWorkspace(undefined)}
  },[tries,closing])
  // Child Timeline's layout effect has opened the themed dialog by this
  // passive effect. The native window is still hidden until this handshake.
  useEffect(()=>{
    if(closing||readySent.current||(!context&&!error))return
    readySent.current=true
    void nativeTimelineWindow.ready(initializeTheme().getSnapshot().resolved).catch(()=>close())
  },[context,error,closing])
  useEffect(()=>{
    const key=(event:KeyboardEvent)=>{if(!context&&event.key==='Escape'&&!isImeEvent(event)){event.preventDefault();close()}}
    window.addEventListener('keydown',key)
    return()=>window.removeEventListener('keydown',key)
  },[context])
  const inset=timelineInsets()
  const style={'--timeline-top':inset.top+'px','--timeline-right':inset.right+'px','--timeline-bottom':inset.bottom+'px','--timeline-left':inset.left+'px'} as CSSProperties
  return <main className={quickAsk?"native-quick-ask-window":"native-timeline-window"} style={quickAsk?undefined:style}>
    {!closing&&context?<WorkspaceApi value={apiOf(context.workspaceKey)}><Part key={context.workspaceKey} kind="window" close={close}>{quickAsk?<QuickAskOverlay key={context.workspaceKey} workspaceKey={context.workspaceKey} identity={context.identity} policyLocalOnly={context.homeLocalOnly} modelDefault={context.defaultModel} pictureChoice={context.pictureOutside} close={close}/>:<Timeline key={context.workspaceKey} shortcut={context.shortcut} close={close} workspaceKey={context.workspaceKey} identity={context.identity} policyLocalOnly={context.homeLocalOnly} pictureChoice={context.pictureOutside} modelDefault={context.defaultModel} onExpandHome={()=>nativeTimelineWindow.expandHome(context.workspaceKey)} nativeOverlay localShortcut={new URLSearchParams(location.search).get('global')!=='1'}/>}</Part></WorkspaceApi>:
      <div className="card space-y-3"><p role={error?'alert':'status'}>{error||t(quickAsk?'Loading Quick Ask…':'Loading the timeline…')}</p>{!closing&&<button className="btn" onClick={()=>retry(n=>n+1)}>{t('Retry')}</button>}<button className="btn" onClick={close}>{t('Close')}</button></div>}
  </main>
}
