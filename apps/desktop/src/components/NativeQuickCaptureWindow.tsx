import { onWindowFocus } from '../windowFocus'
import { useEffect,useRef,useState } from 'react'
import { api,apiOf,showWorkspace,type Bootstrap } from '../api'
import { WorkspaceApi } from '../workspace'
import { useI18n } from '../i18n'
import { nativeQuickCapture } from '../nativeQuickCapture'
import { QuickCapture } from './QuickCapture'
import { syncSettingsPresentation } from './SettingsModal'
import { Part } from './Part'
import { errorMessage } from './ui'

/** The one native capture webview. Hiding unmounts only the dialog, not its workspace-scoped draft store. */
export function NativeQuickCaptureWindow() {
  const {t}=useI18n()
  const [data,setData]=useState<Bootstrap>()
  const [error,setError]=useState('')
  const [asked,setAsked]=useState(1)
  const [visible,setVisible]=useState(true)
  const request=useRef(0)
  const visibleNow=useRef(true)
  async function refresh() {
    const mine=++request.current
    try {
      const next=await api.bootstrap()
      if(mine!==request.current||!visibleNow.current)return
      showWorkspace(next.workspaceKey)
      syncSettingsPresentation(next.settings)
      setData(next);setError('')
    } catch(failure) {
      if(mine===request.current&&visibleNow.current){showWorkspace(undefined);setData(undefined);setError(errorMessage(failure))}
    }
  }
  function open() {
    if(!visibleNow.current)setData(undefined)
    visibleNow.current=true;setVisible(true);setAsked(n=>n+1);void refresh()
  }
  function hidden() {
    visibleNow.current=false;++request.current;setVisible(false)
  }
  function close() {
    hidden()
    void nativeQuickCapture.hide().catch(failure=>{setError(errorMessage(failure));open()})
  }
  useEffect(()=>{
    const focus=()=>{if(visibleNow.current)void refresh()}
    window.addEventListener('solum:quick-capture-open',open)
    window.addEventListener('solum:quick-capture-hide',hidden)
    const stopFocus = onWindowFocus(focus)
    void refresh()
    return ()=>{++request.current;window.removeEventListener('solum:quick-capture-open',open);window.removeEventListener('solum:quick-capture-hide',hidden);stopFocus()}
  // The events carry no page or draft data.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  },[])
  return <main className="native-quick-capture-window">
    {visible&&data&&<WorkspaceApi value={apiOf(data.workspaceKey)}><Part key={data.workspaceKey} kind="window" close={close}><QuickCapture key={data.workspaceKey} workspace={data.workspaceKey} folder={data.workspaceDir} shortcut={data.settings.general.quickCaptureShortcut} asked={asked} close={close} onSaved={()=>void refresh()} onFailed={problem=>{if((problem as {status?:number}).status===409)void refresh()}}/></Part></WorkspaceApi>}
    {visible&&!data&&<div className="card space-y-3"><p role={error?'alert':'status'}>{error||t('Loading…')}</p><button className="btn" onClick={()=>void refresh()}>{t('Retry')}</button><button className="btn" onClick={close}>{t('Close')}</button></div>}
  </main>
}
