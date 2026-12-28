import { useEffect,useRef,useState } from 'react'
import { api,type Bootstrap } from '../api'
import { useI18n } from '../i18n'
import { nativeQuickCapture } from '../nativeQuickCapture'
import { QuickCapture } from './QuickCapture'
import { syncSettingsPresentation } from './SettingsModal'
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
      syncSettingsPresentation(next.settings)
      setData(next);setError('')
    } catch(failure) {
      if(mine===request.current&&visibleNow.current){setData(undefined);setError(errorMessage(failure))}
    }
  }
  function open() {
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
    window.addEventListener('focus',focus)
    void refresh()
    return ()=>{++request.current;window.removeEventListener('solum:quick-capture-open',open);window.removeEventListener('solum:quick-capture-hide',hidden);window.removeEventListener('focus',focus)}
  // The events carry no page or draft data.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  },[])
  return <main className="native-quick-capture-window">
    {visible&&data&&<QuickCapture key={data.workspaceDir} workspace={data.workspaceDir} shortcut={data.settings.general.quickCaptureShortcut} asked={asked} close={close} onSaved={()=>void refresh()} onFailed={problem=>{if((problem as {status?:number}).status===409)void refresh()}}/>}
    {visible&&!data&&<div className="card space-y-3"><p role={error?'alert':'status'}>{error||t('Loading…')}</p><button className="btn" onClick={()=>void refresh()}>{t('Retry')}</button><button className="btn" onClick={close}>{t('Close')}</button></div>}
  </main>
}
