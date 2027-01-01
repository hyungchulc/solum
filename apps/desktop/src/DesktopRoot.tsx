import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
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
import {isNativeQuickAskWindow} from './nativeQuickAsk'
import { isImeEvent } from './commandPalette'
import { useI18n } from './i18n'
import { isCaptionsOverlay } from './captionsOverlay'
import { CaptionsOverlay } from './components/CaptionsOverlay'
import { publishTrayLabels,trayLabels } from './nativeTray'
import { publishMenuLanguage } from './nativeMenu'
import { ContextMenuLayer, installContextMenu } from './contextMenu'

function WorkspaceRoot() {return isNativeTimelineWindow()?<NativeTimelineWindow/>:isNativeCaptureWindow() ? <NativeQuickCaptureWindow/> : <App/>}
function TimelinePending({starting}:{starting:boolean}) {
  const {t}=useI18n()
  const close=()=>void nativeTimelineWindow.close().catch(()=>{})
  useEffect(()=>{const key=(event:KeyboardEvent)=>{if(event.key==='Escape'&&!isImeEvent(event))close()};window.addEventListener('keydown',key);return()=>window.removeEventListener('keydown',key)},[])
  return <main className="loading-screen"><p role="status">{t(starting?(isNativeQuickAskWindow()?'Loading Quick Ask…':'Loading the timeline…'):'Packaged workspace connection unavailable')}</p><button className="btn" onClick={close}>{t('Close')}</button></main>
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
  if (isCaptionsOverlay()) return <><CaptionsOverlay/><ContextMenuLayer/></>
  return <>{usesManagedDaemon()?<ManagedRoot/>:<WorkspaceRoot/>}<ContextMenuLayer/></>
}
