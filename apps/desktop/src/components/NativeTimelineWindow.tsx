import type {Identity} from './AssistantIdentity'
import { useEffect,useRef,useState,type CSSProperties } from 'react'
import { api,apiOf,showWorkspace } from '../api'
import { WorkspaceApi } from '../workspace'
import { initializeI18n,useI18n } from '../i18n'
import { initializeTheme } from '../theme'
import { nativeTimelineWindow,timelineInsets } from '../nativeTimelineWindow'
import { beginTimelineClose, timelineClosing, timelineGeneration, timelineQuery } from '../timelinePresentation'
import { Timeline } from './Timeline'
import { ScreenFreeze } from './ScreenFreeze'
import {QuickAskOverlay} from './QuickAskOverlay'
import {isNativeQuickAskWindow} from '../nativeQuickAsk'
import { Part } from './Part'
import { isImeEvent } from '../commandPalette'
import { errorMessage } from './ui'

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
  /** The screen frozen over the Timeline window for a mark, with the same close handshake. A cold opening of the freeze shortcut starts here. */
  const [freezing, setFreezing] = useState(() => timelineQuery().get('freeze') === '1')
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
    // Quick Ask and the frozen screen have no picture of the Timeline to wait for.
    const immediate=quickAsk||freezing
    if(closing || readySent.current || (!error && (!context || !immediate && !firstFrame && !failed))) return
    // The visible native cover stays in place through the first fresh WebKit paint.
    let raf: number | undefined
    const send = () => {
      if (opening !== timelineGeneration()) return
      readySent.current=true
      void nativeTimelineWindow.ready(initializeTheme().getSnapshot().resolved).catch(()=>close())
    }
    if (opening && typeof requestAnimationFrame === 'function') {
      raf = requestAnimationFrame(() => { raf = requestAnimationFrame(send) })
      return () => { if (raf !== undefined) cancelAnimationFrame(raf) }
    }
    send()
  },[context,error,closing,firstFrame,failed,quickAsk,freezing,opening])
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
  const inset=timelineInsets()
  const style={'--timeline-top':inset.top+'px','--timeline-right':inset.right+'px','--timeline-bottom':inset.bottom+'px','--timeline-left':inset.left+'px'} as CSSProperties
  return <main className={quickAsk?"native-quick-ask-window":"native-timeline-window"} style={quickAsk?undefined:style}>
    {!closing&&context?<WorkspaceApi value={apiOf(context.workspaceKey)}><Part key={context.workspaceKey} kind="window" close={close} onFailureVisible={setFailed}>{quickAsk?<QuickAskOverlay key={context.workspaceKey} workspaceKey={context.workspaceKey} identity={context.identity} policyLocalOnly={context.homeLocalOnly} modelDefault={context.defaultModel} pictureChoice={context.pictureOutside} close={close}/>:freezing?<ScreenFreeze key={context.workspaceKey} workspaceKey={context.workspaceKey} identity={context.identity} policyLocalOnly={context.homeLocalOnly} modelDefault={context.defaultModel} pictureChoice={context.pictureOutside} voice={{...context.voice,captionSpoken:context.captionSpoken}} onExpandHome={()=>opening === timelineGeneration() ? nativeTimelineWindow.expandHome(context.workspaceKey) : undefined} close={close}/>:<Timeline key={context.workspaceKey} onFirstFrame={setFirstFrame} onFreeze={()=>setFreezing(true)} shortcut={context.shortcut} close={close} workspaceKey={context.workspaceKey} identity={context.identity} policyLocalOnly={context.homeLocalOnly} pictureChoice={context.pictureOutside} modelDefault={context.defaultModel} onExpandHome={()=>opening === timelineGeneration() ? nativeTimelineWindow.expandHome(context.workspaceKey) : undefined} nativeOverlay localShortcut={timelineQuery().get('global')!=='1'}/>}</Part></WorkspaceApi>:
      !closing && error && <div className="card space-y-3"><p role="alert">{error}</p><button className="btn" onClick={()=>retry(n=>n+1)}>{t('Retry')}</button><button className="btn" onClick={close}>{t('Close')}</button></div>}
  </main>
}
