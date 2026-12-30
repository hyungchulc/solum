import {useCallback,useEffect,useId,useRef,useState} from 'react'
import type {GoogleSetup} from '../api'
import type {GoogleSignIn} from '../../../../packages/core/src/connectors/google'
import {useI18n} from '../i18n'
import {useApi} from '../workspace'
import {GoogleStatusCard} from './GoogleStatusCard'

const SERVICE_IDS=new Set(['gmail','calendar','drive','docs','sheets','slides','tasks','contacts','meet','forms'])
function validConsentAddress(value:unknown):value is string {
  if(typeof value!=='string')return false
  try{const url=new URL(value);return url.protocol==='https:'&&url.hostname==='accounts.google.com'&&!url.port&&!url.username&&!url.password&&url.pathname==='/o/oauth2/v2/auth'&&!url.hash}catch{return false}
}
const active=(state:string|undefined)=>state==='authenticated'||state==='connected'||state==='error'||state==='needs_reauth'
type Attempt=GoogleSignIn&{serviceId:string;opened:boolean}
/** Own Google desktop-client setup and explicit read-only OAuth workflow; only a user click opens consent. */
export function GoogleConnections({workspaceKey}:{workspaceKey:string}) {
  const api=useApi(),{t,locale}=useI18n(),panelId=useId()
  const [open,setOpen]=useState(false),[version,setVersion]=useState(0),[setup,setSetup]=useState<GoogleSetup>()
  const [loadFailed,setLoadFailed]=useState(false),[busy,setBusy]=useState(false),[problem,setProblem]=useState(false)
  const [clientId,setClientId]=useState(''),[secret,setSecret]=useState(''),[serviceId,setServiceId]=useState('gmail')
  const [attempt,setAttempt]=useState<Attempt>(),[disconnecting,setDisconnecting]=useState(false),[notice,setNotice]=useState<'saved'|'connected'|'disabled'|'disconnected'|'localOnly'|'expired'>()
  const epoch=useRef(0), lock=useRef(false)
  const loadStatus=useCallback((signal?:AbortSignal)=>api.googleStatus(signal),[api])
  useEffect(()=>{setSetup(undefined);setLoadFailed(false);setBusy(false);setClientId('');setSecret('');setAttempt(undefined);setDisconnecting(false);setNotice(undefined);setProblem(false);lock.current=false;return()=>{++epoch.current;lock.current=false}},[api,workspaceKey,open])
  useEffect(()=>{
    const controller=new AbortController()
    if(open)void api.googleSetup(controller.signal).then(data=>{if(!controller.signal.aborted){setSetup(data);setLoadFailed(false)}},()=>{if(!controller.signal.aborted)setLoadFailed(true)})
    return()=>controller.abort()
  },[api,workspaceKey,open,version])
  useEffect(()=>{
    if(!attempt?.opened||!open)return
    const controller=new AbortController();let timer:ReturnType<typeof setTimeout>|undefined
    const check=async()=>{
      if(controller.signal.aborted)return
      try{
        const data=await api.googleSetup(controller.signal);if(controller.signal.aborted)return
        setSetup(data);setLoadFailed(false)
        const target=data.services.find(service=>service.serviceId===attempt.serviceId)
        if(target?.enabledRead&&(target.state==='connected'||target.state==='authenticated')){setAttempt(undefined);setNotice('connected');setVersion(value=>value+1);return}
      }catch{if(!controller.signal.aborted)setLoadFailed(true)}
      if(controller.signal.aborted)return
      if(!attempt.until||Date.parse(attempt.until)<=Date.now()){setAttempt(undefined);setNotice('expired');setVersion(value=>value+1);return}
      timer=setTimeout(()=>void check(),2500)
    }
    timer=setTimeout(()=>void check(),2500);return()=>{controller.abort();if(timer)clearTimeout(timer)}
  },[api,workspaceKey,open,attempt])
  const run=async(action:(current:()=>boolean)=>Promise<void>)=>{
    if(lock.current)return
    const mine=epoch.current,current=()=>mine===epoch.current
    lock.current=true;setBusy(true);setProblem(false);setNotice(undefined)
    try{await action(current)}catch{if(current()){setProblem(true);setVersion(value=>value+1)}}finally{if(current()){lock.current=false;setBusy(false)}}
  }
  const services=setup?.services.filter(item=>SERVICE_IDS.has(item.serviceId)&&item.available.includes('read'))??[]
  const selected=services.find(item=>item.serviceId===serviceId)??services[0]
  const submitClient=()=>{
    if(!setup||setup.configured||!clientId.trim())return
    const id=clientId.trim(),value=secret.trim();setSecret('')
    void run(async current=>{const data=await api.saveInitialGoogleClient(id,value||undefined);if(current()){setSetup(data);setClientId('');setNotice('saved');setVersion(n=>n+1)}})
  }
  const connect=()=>{
    if(!selected||!setup?.configured)return
    const id=selected.serviceId;setAttempt(undefined)
    void run(async current=>{const result=await api.connectGoogleRead(id);if(!current())return
      if(result.address===undefined){setVersion(n=>n+1);return}
      if(!validConsentAddress(result.address)||typeof result.until!=='string'||!Number.isFinite(Date.parse(result.until))||Date.parse(result.until)<=Date.now())throw Error('Invalid Google consent URL')
      setAttempt({...result,serviceId:id,opened:false})
    })
  }
  const openConsent=()=>{
    if(!attempt||!validConsentAddress(attempt.address)||!attempt.until||Date.parse(attempt.until)<=Date.now()){setAttempt(undefined);setNotice('expired');return}
    const address=attempt.address
    void run(async current=>{if(!await api.openDesktopLink(address,locale))throw Error('Google consent page not opened');if(current())setAttempt(old=>old?{...old,opened:true}:old)})
  }
  const disable=()=>{if(!selected)return;void run(async current=>{const data=await api.disableGoogleRead(selected.serviceId);if(current()){setSetup(data);setAttempt(undefined);setNotice('disabled');setVersion(n=>n+1)}})}
  const disconnect=()=>{setDisconnecting(false);setAttempt(undefined);void run(async current=>{const answer=await api.disconnectGoogle();if(current()){setNotice(answer.revoked===true?'disconnected':'localOnly');setVersion(n=>n+1)}})}
  return <section className="space-y-3">
    <button type="button" className="btn" aria-expanded={open} aria-controls={panelId} disabled={busy} onClick={()=>setOpen(value=>!value)}>{t('Google Workspace')}</button>
    {open&&<div id={panelId} className="space-y-3">
      <GoogleStatusCard key={`${workspaceKey}:${version}`} workspaceKey={workspaceKey} loadStatus={loadStatus}/>
      <div className="card space-y-3">
        <h3>{t('Google read-only connection')}</h3>
        {loadFailed&&<p role="alert">{t('Google Workspace connection setup is unavailable.')}</p>}
        {!setup&&!loadFailed&&<p role="status">{t('Loading…')}</p>}
        <button type="button" className="btn" disabled={busy} onClick={()=>setVersion(n=>n+1)}>{t('Refresh connection setup')}</button>
        {setup&&!loadFailed&&(!setup.configured?<>
          <p>{t('Use a Google Cloud OAuth desktop-app client. The client secret is stored locally and is never shown again.')}</p>
          <label>{t('Google OAuth client ID')}<input className="field" value={clientId} onChange={e=>setClientId(e.target.value)} disabled={busy} autoComplete="off" spellCheck={false}/></label>
          <label>{t('Google OAuth client secret (optional)')}<input className="field" type="password" value={secret} onChange={e=>setSecret(e.target.value)} disabled={busy} autoComplete="new-password"/></label>
          <button type="button" className="btn primary" disabled={busy||!clientId.trim()} onClick={submitClient}>{t('Save Google OAuth client')}</button>
        </>:<>
          <p>{t('Google OAuth client configured')}</p>
          {selected&&<>
            <label>{t('Google service')}<select className="field" value={selected.serviceId} disabled={busy||!!attempt} onChange={e=>setServiceId(e.target.value)}>{services.map(item=><option key={item.serviceId} value={item.serviceId}>{item.name}</option>)}</select></label>
            {selected.readScopes.length>0&&<><p className="muted">{t('Read-only scopes requested for this service')}</p><ul className="text-sm break-all">{selected.readScopes.map(scope=><li key={scope}>{scope}</li>)}</ul></>}
            <div className="flex flex-wrap gap-2">
              <button type="button" className="btn primary" disabled={busy||!!attempt} onClick={connect}>{t('Request read access')}</button>
              {selected.enabledRead&&<button type="button" className="btn" disabled={busy||!!attempt} onClick={disable}>{t('Disable read access')}</button>}
            </div>
          </>}
          {attempt&&<div className="space-y-2">
            <p>{t('Finish the read-only consent in Google. The app will check the local connection status after the browser opens.')}</p>
            <button type="button" className="btn primary" disabled={busy} onClick={openConsent}>{t('Open Google consent screen')}</button>
            {attempt.opened&&<p role="status">{t('Waiting for Google consent')}</p>}
            <button type="button" className="btn" disabled={busy} onClick={()=>{setAttempt(undefined);setVersion(n=>n+1)}}>{t('Close consent instructions')}</button>
          </div>}
          {(active(setup.accountState)||attempt)&&(!disconnecting?<button type="button" className="btn" disabled={busy} onClick={()=>setDisconnecting(true)}>{t('Disconnect Google Workspace')}</button>:<div className="settings-confirm space-y-2" role="group" aria-label={t('Disconnect Google Workspace')}>
            <p>{t('Disconnecting removes local Google tokens and picked Drive files, cancels sign-in, and requests revocation at Google.')}</p>
            <button type="button" className="btn danger" disabled={busy} onClick={disconnect}>{t('Disconnect')}</button>
            <button type="button" className="btn" disabled={busy} onClick={()=>setDisconnecting(false)}>{t('Cancel')}</button>
          </div>)}
        </>)}
        {problem&&<p role="alert">{t('The Google connection action did not finish. Refresh to check its current state.')}</p>}
        {notice&&<p role="status">{t(({saved:'Google OAuth client saved.',connected:'Google read access is connected.',disabled:'Read access is off in Solum.',disconnected:'Google was disconnected.',localOnly:'The local connection was removed; Google did not confirm revocation.',expired:'Google consent expired or was not completed. Check the connection again.'} as const)[notice])}</p>}
      </div>
    </div>}
  </section>
}
