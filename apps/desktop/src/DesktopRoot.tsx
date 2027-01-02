import { flushSync } from 'react-dom'
import { useLayoutEffect, useEffect, useRef, useState, useSyncExternalStore } from 'react'
import App from './App'
import { NativeQuickCaptureWindow } from './components/NativeQuickCaptureWindow'
import { PackagedConnectionUnavailable } from './components/PackagedConnectionUnavailable'
import { managedDaemonSnapshot, refreshManagedDaemon, retryManagedDaemon, resetManagedDaemon, usesManagedDaemon, watchManagedDaemon } from './daemonConnection'
import { showWorkspace } from './api'
import { openLinksOutside,refuseStrayDrops } from './desktopFiles'
import { isNativeCaptureWindow,isNativeQuickCapture } from './nativeQuickCapture'
import { isNativeTimelineWindow,nativeTimelineWindow } from './nativeTimelineWindow'
import { NativeTimelineWindow } from './components/NativeTimelineWindow'
import { isQuickWriteWindow } from './nativeQuickWrite'
import { QuickWriteWindow } from './components/QuickWriteWindow'
import { nativeQuickAsk } from './nativeQuickAsk'
import { firstOpening, watchTimelineOpenings } from './timelinePresentation'
import { keptWords } from './faults'
import { isImeEvent } from './commandPalette'
import { useI18n } from './i18n'
import { isCaptionsOverlay } from './captionsOverlay'
import { CaptionsOverlay } from './components/CaptionsOverlay'
import { publishTrayLabels,trayLabels } from './nativeTray'
import { publishMenuLanguage } from './nativeMenu'
import { closeContextMenu, ContextMenuLayer, installContextMenu } from './contextMenu'

function WorkspaceRoot() {return isNativeTimelineWindow()?<NativeTimelineWindow/>:isNativeCaptureWindow() ? <NativeQuickCaptureWindow/> : <App/>}
function TimelinePending({starting}:{starting:boolean}) {
  const close=()=>void nativeTimelineWindow.close().catch(()=>{})
  useEffect(()=>{const key=(event:KeyboardEvent)=>{if(event.key==='Escape'&&!isImeEvent(event))close()};window.addEventListener('keydown',key);return()=>window.removeEventListener('keydown',key)},[])
  return <main aria-busy={starting}/>
}

function RetainedTimeline() {
  const [opening, setOpening] = useState<number | undefined>(firstOpening)
  useLayoutEffect(() => watchTimelineOpenings(next => {
    // A warm opening can arrive in the same event loop turn as close.
    // Run unmounts and cancel the old daemon session before accepting it.
    closeContextMenu(false)
    keptWords.clear()
    flushSync(() => setOpening(undefined))
    if (next) setOpening(next)
  }), [])
  return opening === undefined ? null : <><ManagedRoot key={opening}/><ContextMenuLayer/></>
}

/** `freeze`: to draw on the screen and ask. */
type OverlayFailure = {quickAsk: boolean; freeze?: boolean; timeout: boolean}
function OverlayNotice() {
  const {t} = useI18n()
  const [failure, setFailure] = useState<OverlayFailure>()
  const dialog = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const notice = (event: Event) => setFailure((event as CustomEvent<OverlayFailure>).detail)
    window.addEventListener('solum:timeline-failed', notice)
    return () => window.removeEventListener('solum:timeline-failed', notice)
  }, [])
  useLayoutEffect(() => {
    const node = dialog.current
    if (!node) return
    node.showModal()
    return () => node.close()
  }, [failure])
  if (!failure) return null
  const retry = () => {
    setFailure(undefined)
    void (failure.quickAsk ? nativeQuickAsk.open() : failure.freeze ? nativeTimelineWindow.openFreeze() : nativeTimelineWindow.open()).catch(() => setFailure({...failure, timeout: false}))
  }
  const name = t(failure.quickAsk ? 'Quick Ask' : failure.freeze ? 'Draw and ask' : 'Timeline')
  return <dialog ref={dialog} className="card" aria-label={name} onCancel={() => setFailure(undefined)}>
    <p role="alert">{failure.timeout ? t('{name} did not answer within {seconds} seconds.', {name, seconds: 3}) : t(failure.quickAsk ? 'Quick Ask could not be opened.' : failure.freeze ? 'Draw and ask could not be opened.' : 'The timeline could not be loaded.')}</p>
    <button className="btn primary" onClick={retry}>{t('Retry')}</button>
    <button className="btn" onClick={() => setFailure(undefined)}>{t('Close')}</button>
  </dialog>
}

function ManagedRoot() {
  const status=useSyncExternalStore(watchManagedDaemon,managedDaemonSnapshot)
  const wasReady=useRef(false)
  const [linkFailure,setLinkFailure]=useState('')
  const {t}=useI18n()
  useEffect(()=>{
    let active=true,timer:ReturnType<typeof setTimeout>|undefined
    const poll=async()=>{
      await refreshManagedDaemon()
      if(active)timer=setTimeout(poll,1000)
    }
    void poll()
    return()=>{active=false;clearTimeout(timer);resetManagedDaemon();showWorkspace(undefined)}
  },[])
  useEffect(()=>{if(status.state==='ready')wasReady.current=true;else{showWorkspace(undefined);if(wasReady.current&&isNativeTimelineWindow())void nativeTimelineWindow.close().catch(()=>{})}},[status.state])
  // Quick Ask and the timeline show answers with links, too. Quick capture and Quick write have none, and the native owner refuses them.
  useEffect(()=>isNativeCaptureWindow()||isQuickWriteWindow()?undefined:openLinksOutside(setLinkFailure),[])
  // It is hidden until it has something to say, so it also has to say that there is no connection.
  if(isQuickWriteWindow())return <QuickWriteWindow/>
  // Only the verified native host's current state can open either window.
  return status.state==='ready'?<><WorkspaceRoot/>{linkFailure&&<div className="refresh-notice fixed bottom-4 left-4 right-4 z-50" role="alert"><span>{linkFailure}</span><button type="button" className="btn" onClick={()=>setLinkFailure('')}>{t('Close')}</button></div>}</>:isNativeTimelineWindow()?<TimelinePending starting={status.state==='starting'}/>:<PackagedConnectionUnavailable starting={status.state==='starting'} reason={status.reason} progress={status.progress} earlier={status.earlier} restore={status.restore} retry={isNativeCaptureWindow()?undefined:()=>void retryManagedDaemon()}/>
}
export function DesktopRoot() {
  const {t,locale}=useI18n()
  useEffect(refuseStrayDrops,[])
  // The packaged app has Solum's own menus on a right click, and Refresh on ⌘R; a build for development keeps the web view's menu (#950).
  useEffect(() => installContextMenu(), [])
  useEffect(()=>{
    if (!isNativeQuickCapture() || isNativeCaptureWindow() || isNativeTimelineWindow() || isCaptionsOverlay() || isQuickWriteWindow()) return
    void publishTrayLabels(trayLabels(key=>t(key))).catch(()=>{})
    void publishMenuLanguage(locale).catch(()=>{})
  },[locale,t])
  // It has no connection of its own, so there is none to wait for.
  if (isNativeTimelineWindow()) return <RetainedTimeline/>
  if (isCaptionsOverlay()) return <><CaptionsOverlay/><ContextMenuLayer/></>
  return <>{usesManagedDaemon()?<ManagedRoot/>:<WorkspaceRoot/>}<ContextMenuLayer/>{usesManagedDaemon() && !isNativeCaptureWindow() && !isQuickWriteWindow() && <OverlayNotice/>}</>
}
