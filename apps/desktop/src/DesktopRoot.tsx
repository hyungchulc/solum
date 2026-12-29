import { useEffect, useSyncExternalStore } from 'react'
import App from './App'
import { NativeQuickCaptureWindow } from './components/NativeQuickCaptureWindow'
import { PackagedConnectionUnavailable } from './components/PackagedConnectionUnavailable'
import { managedDaemonSnapshot, refreshManagedDaemon, retryManagedDaemon, resetManagedDaemon, usesManagedDaemon, watchManagedDaemon } from './daemonConnection'
import { showWorkspace } from './api'
import { isNativeCaptureWindow, isNativeQuickCapture } from './nativeQuickCapture'
import { useI18n } from './i18n'
import { publishTrayLabels, trayLabels } from './nativeTray'

function WorkspaceRoot() {return isNativeCaptureWindow() ? <NativeQuickCaptureWindow/> : <App/>}
function ManagedRoot() {
  const status=useSyncExternalStore(watchManagedDaemon,managedDaemonSnapshot)
  useEffect(()=>{
    let active=true,timer:ReturnType<typeof setTimeout>|undefined
    const poll=async()=>{
      await refreshManagedDaemon()
      if(active)timer=setTimeout(poll,1000)
    }
    void poll()
    return()=>{active=false;clearTimeout(timer);resetManagedDaemon();showWorkspace(undefined)}
  },[])
  useEffect(()=>{if(status.state!=='ready')showWorkspace(undefined)},[status.state])
  // Only the verified native host's current state can open either window.
  return status.state==='ready'?<WorkspaceRoot/>:<PackagedConnectionUnavailable starting={status.state==='starting'} reason={status.reason} retry={isNativeCaptureWindow()?undefined:()=>void retryManagedDaemon()}/>
}
export function DesktopRoot() {
  const {t,locale}=useI18n()
  useEffect(()=>{
    if (!isNativeQuickCapture() || isNativeCaptureWindow()) return
    void publishTrayLabels(trayLabels(key=>t(key))).catch(()=>{})
  },[locale,t])
  return usesManagedDaemon()?<ManagedRoot/>:<WorkspaceRoot/>
}
