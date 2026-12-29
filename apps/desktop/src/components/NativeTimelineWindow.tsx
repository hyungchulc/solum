import { useEffect,useRef,useState,type CSSProperties } from 'react'
import { api,apiOf,showWorkspace } from '../api'
import { WorkspaceApi } from '../workspace'
import { initializeI18n,useI18n } from '../i18n'
import { initializeTheme } from '../theme'
import { nativeTimelineWindow,timelineInsets,timelineTransfer,type TimelineTransfer } from '../nativeTimelineWindow'
import { Timeline } from './Timeline'
import { errorMessage } from './ui'

/** Native-only history reader. Never bootstrap the full workspace or register shortcuts here. */
export function NativeTimelineWindow(){
  const {t}=useI18n()
  const [context,setContext]=useState<{workspaceKey:string;shortcut:string}>()
  const [initial,setInitial]=useState<TimelineTransfer>()
  const [searchLoaded,setSearchLoaded]=useState(false)
  const [error,setError]=useState('')
  const [tries,retry]=useState(0)
  const [closing,setClosing]=useState(false)
  const closingNow=useRef(false)
  const readySent=useRef(false)
  const incoming=useRef<Promise<TimelineTransfer|null>|undefined>(undefined)
  useEffect(()=>{let live=true;void (incoming.current??=nativeTimelineWindow.takeSearch()).then(value=>{if(live&&value)setInitial(value)}).catch(()=>{}).finally(()=>{if(live)setSearchLoaded(true)});return()=>{live=false}},[])
  const close=()=>{if(closingNow.current)return;closingNow.current=true;setClosing(true);showWorkspace(undefined);void nativeTimelineWindow.close().catch(()=>{closingNow.current=false;setError(t('The timeline could not be loaded.'))})}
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
      setContext({workspaceKey:next.workspaceKey,shortcut:next.shortcut});setError('')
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
    if(closing||readySent.current||!searchLoaded||(!context&&!error))return
    readySent.current=true
    void nativeTimelineWindow.ready(initializeTheme().getSnapshot().resolved).catch(()=>close())
  },[context,error,closing,searchLoaded])
  useEffect(()=>{
    const key=(event:KeyboardEvent)=>{if(event.key==='Escape'&&!event.isComposing){event.preventDefault();close()}}
    window.addEventListener('keydown',key)
    return()=>window.removeEventListener('keydown',key)
  },[])
  const inset=timelineInsets()
  const style={'--timeline-top':inset.top+'px','--timeline-right':inset.right+'px','--timeline-bottom':inset.bottom+'px','--timeline-left':inset.left+'px'} as CSSProperties
  return <main className="native-timeline-window" style={style}>
    {!closing&&context&&searchLoaded?<WorkspaceApi value={apiOf(context.workspaceKey)}><Timeline key={context.workspaceKey} shortcut={context.shortcut} close={close} workspaceKey={context.workspaceKey} initialSearch={initial?.workspaceKey===context.workspaceKey?initial:undefined} onSearchHandoff={input=>{const transfer=timelineTransfer(context.workspaceKey,input);if(transfer)return nativeTimelineWindow.handoff(transfer)}} nativeOverlay localShortcut={new URLSearchParams(location.search).get('global')!=='1'}/></WorkspaceApi>:
      <div className="card space-y-3"><p role={error?'alert':'status'}>{error||t('Loading the timeline…')}</p>{!closing&&<button className="btn" onClick={()=>retry(n=>n+1)}>{t('Retry')}</button>}<button className="btn" onClick={close}>{t('Close')}</button></div>}
  </main>
}
