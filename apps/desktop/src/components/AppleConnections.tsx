import { onWindowFocus } from '../windowFocus'
import {useEffect,useRef,useState} from 'react'
import {useI18n,type MessageKey} from '../i18n'
import {appleConnectionClient,type AppleConnectionClient,type ApplePermissionRow,type AppleService,type MailReadPreflight} from '../appleConnections'
import {StatusPill} from './ui'

const names:Record<AppleService,MessageKey>={contacts:'Contacts',calendar:'Calendar',reminders:'Reminders',location:'Location',photos:'Photos'}
const states:Record<ApplePermissionRow['permission'],MessageKey>={
  'not-asked':'Not asked yet',restricted:'Restricted by system',denied:'Not allowed',allowed:'Permission allowed','write-only':'Write-only permission',limited:'Limited permission',unknown:'Unknown',
}
const mailPreflightText:Record<MailReadPreflight,MessageKey>={
  'target-not-running':'Mail must already be open.',
  'event-permitted':'macOS allows Solum to ask Mail for messages. Choose the mailboxes Solum may read.',
  'consent-required':'Mail needs your permission.',
  'not-permitted':'macOS has denied access to Mail.',
  'unavailable':'Solum could not check Mail permission.',
}
const canVerify=(row:ApplePermissionRow)=>row.service!=='location'&&row.service!=='photos'&&!row.pending&&(row.permission==='allowed'||(row.service==='contacts'&&row.permission==='limited'))
export function AppleConnections({services,mail=false,client=appleConnectionClient}:{services:readonly AppleService[];mail?:boolean;client?:AppleConnectionClient}) {
  const {t}=useI18n()
  const [rows,setRows]=useState<ApplePermissionRow[]>([])
  const [busy,setBusy]=useState<AppleService>()
  const busyRef=useRef<AppleService|undefined>(undefined)
  const setOperation=(service?:AppleService)=>{busyRef.current=service;setBusy(service)}
  const [counts,setCounts]=useState<Partial<Record<AppleService,number>>>({})
  const [stale,setStale]=useState(false)
  const [error,setError]=useState(false)
  const [available,setAvailable]=useState(client.here())
  const [mailStatus,setMailStatus]=useState<MailReadPreflight>()
  const [mailBusy,setMailBusy]=useState(false)
  const mailGeneration=useRef(0)
  const mailBusyRef=useRef(false)
  const generation=useRef(0)
  const timer=useRef<ReturnType<typeof setTimeout>|undefined>(undefined)
  const load=async(mine:number,reason:'initial'|'focus'|'requested'='requested')=>{
    try {
      const next=await client.status()
      if(mine!==generation.current)return
      setRows(next);setAvailable(true);setError(false);setStale(false)
      // Counts were observations at an earlier time, never enduring access.
      setCounts({})
      return next
    } catch {
      if(mine!==generation.current)return
      if(reason==='initial')setAvailable(false)
      else if(reason==='focus')setStale(true)
      else {setRows([]);setError(true)}
      setCounts({})
    }
  }
  useEffect(()=>{
    const mine=++generation.current
    setRows([]);setCounts({});setError(false);setStale(false);setAvailable(client.here())
    if(services.length && client.here())void load(mine,'initial')
    // Returning from System Settings rechecks statuses only; no permission
    // request or container list access is made automatically.
    const clearMail=()=>{mailGeneration.current++;mailBusyRef.current=false;setMailBusy(false);setMailStatus(undefined)}
    const focus=()=>{clearMail();if(services.length && client.here()&&!busyRef.current)void load(++generation.current,'focus')}
    const stopFocus = onWindowFocus(focus)
    window.addEventListener('blur',clearMail)
    return()=>{generation.current++;mailGeneration.current++;mailBusyRef.current=false;clearTimeout(timer.current);stopFocus();window.removeEventListener('blur',clearMail);busyRef.current=undefined}
  },[client,services])

  async function checkMail(){
    if(!client.here()||busyRef.current||mailBusyRef.current)return
    const mine=++mailGeneration.current
    mailBusyRef.current=true;setMailBusy(true);setMailStatus(undefined)
    try{
      const result=await client.mailPreflight()
      if(mine===mailGeneration.current)setMailStatus(result)
    }catch{if(mine===mailGeneration.current)setMailStatus('unavailable')}
    finally{if(mine===mailGeneration.current){mailBusyRef.current=false;setMailBusy(false)}}
  }
  async function request(service:AppleService){
    const mine=++generation.current
    clearTimeout(timer.current);setOperation(service);setError(false);setCounts({})
    try {
      await client.request(service)
      if(mine!==generation.current)return
      const deadline=Date.now()+30_000
      const poll=async()=>{
        const next=await load(mine)
        if(mine!==generation.current)return
        if(next?.some(row=>row.service===service&&row.pending)&&Date.now()<deadline){
          timer.current=setTimeout(()=>void poll(),750);return
        }
        setOperation(undefined)
      }
      await poll()
    } catch {if(mine===generation.current){await load(mine);if(mine===generation.current){setError(true);setOperation(undefined)}}}
  }
  async function verify(service:AppleService){
    const before=rows.find(row=>row.service===service)
    if(!before||!canVerify(before))return
    const mine=++generation.current
    clearTimeout(timer.current);setOperation(service);setError(false);setCounts({})
    try {
      const count=await client.verify(service)
      if(mine!==generation.current)return
      const next=await load(mine)
      if(mine===generation.current&&next?.some(row=>row.service===service&&row.permission===before.permission&&canVerify(row)))
        setCounts(old=>({...old,[service]:count}))
    } catch {if(mine===generation.current){await load(mine);if(mine===generation.current){setError(true);setCounts({})}}}
    finally {if(mine===generation.current)setOperation(undefined)}
  }
  async function openSettings(service:AppleService){
    const mine=++generation.current
    clearTimeout(timer.current);setOperation(service);setError(false);setCounts({})
    try{await client.openSettings(service)}
    catch{if(mine===generation.current)setError(true)}
    finally{if(mine===generation.current)setOperation(undefined)}
  }
  return <section className="space-y-3" aria-label={t('Permissions')}>
    {!available&&<p className="muted" role="status">{t('Apple permission controls require the packaged macOS app.')}</p>}
    {(error||stale)&&<p role={error?"alert":"status"}>{t('Apple permission or access check could not be completed. Check again in System Settings.')}</p>}
    {services.map(service=>{
      const row=rows.find(item=>item.service===service), count=counts[service]
      return <article key={service} className="space-y-2">
        <div className="flex flex-wrap items-center gap-2"><h4>{t(names[service])}</h4><StatusPill tone="neutral">{t(row?states[row.permission]:'Unknown')}</StatusPill></div>
        {row&&(row.permission==='denied'||row.permission==='restricted')&&<p className="muted">{t('Review this permission in System Settings under Privacy & Security.')}</p>}
        {available&&row&&<div className="actions">
          {(row.permission==='not-asked'||row.permission==='write-only')&&<button type="button" className="btn" disabled={stale||!!busy||row.pending} onClick={()=>void request(service)}>{t('Allow on Mac')}</button>}
          {canVerify(row)&&<button type="button" className="btn" disabled={stale||!!busy} onClick={()=>void verify(service)}>{t('Check available lists')}</button>}
          <button type="button" className="btn" disabled={!!busy} onClick={()=>void openSettings(service)}>{t('Open System Settings')}</button>
        </div>}
        {row?.pending&&<p role="status">{t('Waiting for the system permission choice.')}</p>}
        {count!==undefined&&<p role="status">{t('Local access checked. Available containers or lists: {count}',{count})}</p>}
      </article>
    })}
    {mail&&available&&<>
      <p className="muted">{t('The check does not open Mail, read messages, send an event, or request permission.')}</p>
      <button type="button" className="btn" disabled={mailBusy} onClick={()=>void checkMail()}>{t('Check Mail permission')}</button>
      {mailStatus&&<p role="status">{t(mailPreflightText[mailStatus])}</p>}
    </>}
    {!!services.length&&client.here()&&<button type="button" className="btn" disabled={!!busy} onClick={()=>void load(++generation.current)}>{t('Check permissions again')}</button>}
  </section>
}
