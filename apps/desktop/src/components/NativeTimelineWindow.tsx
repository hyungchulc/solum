import type {Identity} from './AssistantIdentity'
import { useEffect,useRef,useState,type CSSProperties } from 'react'
import { api,apiOf,showWorkspace } from '../api'
import { WorkspaceApi } from '../workspace'
import { initializeI18n,useI18n } from '../i18n'
import { initializeTheme } from '../theme'
import { nativeTimelineWindow,overlayEdge } from '../nativeTimelineWindow'
import { beginTimelineClose, timelineClosing, timelineGeneration, timelineQuery } from '../timelinePresentation'
import { Timeline } from './Timeline'
import { DrawAndAsk } from './DrawAndAsk'
import {QuickAskOverlay} from './QuickAskOverlay'
import {isNativeQuickAskWindow} from '../nativeQuickAsk'
import { Part } from './Part'
import { isImeEvent } from '../commandPalette'
import { errorMessage } from './ui'

const LATE_FRAME_MS = 120

/** Native-only history reader. Never bootstrap the full workspace or register shortcuts here. */
export function NativeTimelineWindow(){
  const {t}=useI18n()
  const quickAsk=isNativeQuickAskWindow()
  const opening = timelineGeneration()
  const [context,setContext]=useState<{workspaceKey:string;shortcut:string;identity?:Identity;homeLocalOnly:boolean;defaultModel:string;pictureOutside:import('../../../../packages/core/src/types').PictureOutsideChoice;captionSpoken:import('../../../../packages/core/src/types').SolumSettings['appearance']['captionSpoken'];voice:Awaited<ReturnType<typeof api.timelineContext>>['voice']}>()
  const [error,setError]=useState('')
  const [tries,retry]=useState(0)
  const [closing,setClosing]=useState(false)
  const closingNow=useRef(false)
  const readySent=useRef(false)
  const [failed, setFailed] = useState(false)
  const [firstFrame, setFirstFrame] = useState(false)
  const [drawing] = useState(() => timelineQuery().get('freeze') === '1')
  const [shown, setShown] = useState(false)
  const close=()=>{if(closingNow.current || opening !== timelineGeneration())return;closingNow.current=true;setClosing(true);showWorkspace(undefined);void nativeTimelineWindow.close().catch(()=>{closingNow.current=false;setClosing(false);setError(t(quickAsk?'Quick Ask could not be opened.':'The timeline could not be loaded.'))})}
  useEffect(()=>{
    if(closing)return
    const stop=new AbortController()
    let timer:ReturnType<typeof setTimeout>|undefined,workspace:string|undefined
    function accept(next:Awaited<ReturnType<typeof api.timelineContext>>){
      if(stop.signal.aborted||closingNow.current||timelineClosing())return
      if(workspace&&workspace!==next.workspaceKey){close();return}
      workspace=next.workspaceKey
      showWorkspace(next.workspaceKey)
      initializeTheme().syncFromSettings(next.appearance)
      initializeI18n().setPreference(next.language)
      setContext({workspaceKey:next.workspaceKey,shortcut:next.shortcut,identity:next.identity,homeLocalOnly:next.homeLocalOnly,defaultModel:next.defaultModel,pictureOutside:next.pictureOutside,captionSpoken:next.appearance.captionSpoken,voice:next.voice});setError('')
    }
    const refresh=async()=>{
      if(timelineClosing())return
      try {accept(await api.timelineContext(stop.signal))}
      catch(failure){if(!stop.signal.aborted&&!closingNow.current&&!timelineClosing()){setContext(undefined);showWorkspace(undefined);setError(errorMessage(failure))}}
      finally{if(!stop.signal.aborted&&!closingNow.current&&!timelineClosing())timer=setTimeout(()=>void refresh(),1000)}
    }
    void refresh()
    return()=>{stop.abort();clearTimeout(timer);showWorkspace(undefined)}
  },[tries,closing])
  useEffect(()=>{
    // Quick Ask has no picture to wait for.
    if(closing || readySent.current || (!error && (!context || !quickAsk && !firstFrame && !failed))) return
    // Until the first fresh WebKit paint, the native cover stays in place, or the screen itself to draw on it.
    let raf: number | undefined, late: ReturnType<typeof setTimeout> | undefined
    const send = () => {
      clearTimeout(late)
      if (readySent.current || opening !== timelineGeneration()) return
      readySent.current=true
      void nativeTimelineWindow.ready(initializeTheme().getSnapshot().resolved).then(()=>setShown(true),()=>close())
    }
    if (opening && typeof requestAnimationFrame === 'function') {
      raf = requestAnimationFrame(() => { raf = requestAnimationFrame(send) })
      // macOS can hold back the frames of a window that is not seen yet.
      if (drawing) late = setTimeout(send, LATE_FRAME_MS)
      return () => { if (raf !== undefined) cancelAnimationFrame(raf); clearTimeout(late) }
    }
    send()
  },[context,error,closing,firstFrame,failed,quickAsk,drawing,opening])
  useEffect(()=>{
    const key=(event:KeyboardEvent)=>{if(!context&&event.key==='Escape'&&!isImeEvent(event)){event.preventDefault();close()}}
    window.addEventListener('keydown',key)
    return()=>window.removeEventListener('keydown',key)
  },[context])
  useEffect(() => {
    if ((!error && !failed) || closing) return
    // The error view has no conversation to acknowledge the native close ticket.
    let live = true
    const listening = import('@tauri-apps/api/event').then(({listen}) =>
      listen<number>('solum:timeline-before-close', ({payload}) => {
        if (live && Number.isSafeInteger(payload) && payload > 0 && beginTimelineClose(payload))
          void nativeTimelineWindow.finishClose(payload, true).catch(() => {})
      }),
    ).catch(() => undefined)
    return () => { live = false; void listening.then(stop => stop?.()) }
  }, [error, failed, closing])
  const style={'--timeline-top':overlayEdge('top')+'px'} as CSSProperties
  return <main className={quickAsk?"native-quick-ask-window":drawing?"draw-ask-window":"native-timeline-window"} style={quickAsk||drawing?undefined:style}>
    {!closing&&context?<WorkspaceApi value={apiOf(context.workspaceKey)}><Part key={context.workspaceKey} kind="window" close={close} onFailureVisible={setFailed}>{quickAsk?<QuickAskOverlay key={context.workspaceKey} workspaceKey={context.workspaceKey} identity={context.identity} policyLocalOnly={context.homeLocalOnly} modelDefault={context.defaultModel} pictureChoice={context.pictureOutside} close={close}/>:drawing?<DrawAndAsk key={context.workspaceKey} workspaceKey={context.workspaceKey} policyLocalOnly={context.homeLocalOnly} modelDefault={context.defaultModel} voice={{...context.voice,captionSpoken:context.captionSpoken}} shown={shown} onShown={()=>setFirstFrame(true)} toHome={()=>opening === timelineGeneration() ? nativeTimelineWindow.expandHome(context.workspaceKey) : undefined} close={close}/>:<Timeline key={context.workspaceKey} onFirstFrame={setFirstFrame} shortcut={context.shortcut} close={close} workspaceKey={context.workspaceKey} identity={context.identity} policyLocalOnly={context.homeLocalOnly} pictureChoice={context.pictureOutside} modelDefault={context.defaultModel} onExpandHome={()=>opening === timelineGeneration() ? nativeTimelineWindow.expandHome(context.workspaceKey) : undefined} nativeOverlay localShortcut={timelineQuery().get('global')!=='1'}/>}</Part></WorkspaceApi>:
      !closing && error && <div className="card space-y-3"><p role="alert">{error}</p><button className="btn" onClick={()=>retry(n=>n+1)}>{t('Retry')}</button><button className="btn" onClick={close}>{t('Close')}</button></div>}
  </main>
}
