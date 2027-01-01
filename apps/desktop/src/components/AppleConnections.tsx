import { onWindowFocus } from '../windowFocus'
import {useEffect,useRef,useState} from 'react'
import {useI18n,type MessageKey} from '../i18n'
import {appleConnectionClient,appleServices,type AppleConnectionClient,type ApplePermissionRow,type AppleService,type MailReadPreflight} from '../appleConnections'
import {StatusPill,useAction} from './ui'

const names:Record<AppleService,MessageKey>={contacts:'Contacts',calendar:'Calendar',reminders:'Reminders',location:'Location',photos:'Photos'}
const descriptions:Record<AppleService,MessageKey>={
  contacts:'Prepare local Contacts access. Apple may allow reading and writing; Solum does not read contact items or write anything here.',
  calendar:'Solum reads only the calendars that you choose. Apple has one permission for reading and changing. Solum changes an event only where you switch that on.',
  reminders:'Solum reads only the lists that you choose. Apple has one permission for reading and changing. Solum changes a reminder only where you switch that on.',
  location:'Prepare optional system Location permission. Solum does not obtain your location here.',
  photos:'Prepare optional Photos permission. Apple may allow reading and writing; Solum does not read photo assets or write anything here.',
}
/** Where to go on, once macOS allows it. */
const next:Record<AppleService,MessageKey>={
  contacts:'People are looked up under Apple Contacts, below.',calendar:'Once it is allowed, you choose the calendars under Calendars, above.',reminders:'Once it is allowed, you choose the lists under Calendars, above.',
  location:'Where you are is looked up under Location, below.',photos:'Data connector not ready yet',
}
const states:Record<ApplePermissionRow['permission'],MessageKey>={
  'not-asked':'Not asked yet',restricted:'Restricted by system',denied:'Not allowed',allowed:'Permission allowed','write-only':'Write-only permission',limited:'Limited permission',unknown:'Unknown',
}
const mailPreflightText:Record<MailReadPreflight,MessageKey>={
  'target-not-running':'Mail must already be open.',
  'event-permitted':'Mail read-event preflight permitted. Mailbox access has not been verified.',
  'consent-required':'Mail read-event preflight would require consent.',
  'not-permitted':'Mail read-event preflight not permitted.',
  'unavailable':'Mail read-event preflight unavailable.',
}
const deferred=[
  {name:'Mail',note:'Mail is looked for under Apple Mail, below.'},
  {name:'Messages',note:'macOS lets other apps send with Messages, but gives them no way to read it. Solum does not read its database, so nothing is connected here. iMessage works over BlueBubbles, under Messaging Channels above.'},
] as const satisfies readonly {name:MessageKey;note:MessageKey}[]
const canVerify=(row:ApplePermissionRow)=>row.service!=='location'&&row.service!=='photos'&&!row.pending&&(row.permission==='allowed'||(row.service==='contacts'&&row.permission==='limited'))
export function AppleConnections({client=appleConnectionClient,openCalendars}:{client?:AppleConnectionClient; /** Looks which calendars and lists there are, and goes to where they are chosen. */ openCalendars?:()=>Promise<void>}) {
  const {t}=useI18n()
  const [rows,setRows]=useState<ApplePermissionRow[]>([])
  const [busy,setBusy]=useState<AppleService>()
  const busyRef=useRef<AppleService|undefined>(undefined)
  const setOperation=(service?:AppleService)=>{busyRef.current=service;setBusy(service)}
  const [counts,setCounts]=useState<Partial<Record<AppleService,number>>>({})
  const [stale,setStale]=useState(false)
  const [error,setError]=useState(false)
  const choosing=useAction()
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
    setRows([]);setCounts({});setStale(false);setAvailable(client.here())
    if(client.here())void load(mine,'initial')
    // Returning from System Settings rechecks statuses only; no permission
    // request or container list access is made automatically.
    const clearMail=()=>{mailGeneration.current++;mailBusyRef.current=false;setMailBusy(false);setMailStatus(undefined)}
    const focus=()=>{clearMail();if(client.here()&&!busyRef.current)void load(++generation.current,'focus')}
    const stopFocus = onWindowFocus(focus)
    window.addEventListener('blur',clearMail)
    return()=>{generation.current++;mailGeneration.current++;mailBusyRef.current=false;clearTimeout(timer.current);stopFocus();window.removeEventListener('blur',clearMail);busyRef.current=undefined}
  },[client])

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
  return <section className="space-y-3">
    <h2>{t('Apple device connections')}</h2>
    <p className="muted">{t('Permission and a local access check are separate from a working data connector. Nothing is synchronized or sent to a model from this section.')}</p>
    {!available&&<p role="status">{t('Apple permission controls require the packaged macOS app.')}</p>}
    {choosing.error&&<p role="alert">{choosing.error}</p>}
    {(error||stale)&&<p role={error?"alert":"status"}>{t('Apple permission or access check could not be completed. Check again in System Settings.')}</p>}
    <div className="grid md:grid-cols-2 gap-4 items-start">
      {appleServices.map(service=>{
        const row=rows.find(item=>item.service===service)
        const count=counts[service]
        const requestable=row&&(row.permission==='not-asked'||row.permission==='write-only')
        return <article key={service} className="card space-y-3">
          <div className="flex flex-wrap items-center gap-2">
            <h3>{t(names[service])}</h3>
            <StatusPill tone="neutral">{t(row?states[row.permission]:'Unknown')}</StatusPill>
          </div>
          <p>{t(descriptions[service])}</p>
          <p className="muted">{t(next[service])}</p>
          {row&&(row.permission==='denied'||row.permission==='restricted')&&<p className="muted">{t('Review this permission in System Settings under Privacy & Security.')}</p>}
          {available&&row&&<div className="actions">
            {requestable&&<button className="btn" disabled={stale||!!busy||row.pending} onClick={()=>void request(service)}>{t('Allow on Mac')}</button>}
            {openCalendars&&(service==='calendar'||service==='reminders')&&row.permission==='allowed'&&!row.pending&&<button className="btn" disabled={stale||!!busy||!!choosing.busy} onClick={()=>void choosing.run(service,openCalendars)}>{t(service==='calendar'?'Choose calendars':'Choose lists')}</button>}
            {canVerify(row)&&<button className="btn" disabled={stale||!!busy||row.pending} onClick={()=>void verify(service)}>{t('Verify local access')}</button>}
            <button className="btn" disabled={!!busy} onClick={()=>void openSettings(service)}>{t('Open System Settings')}</button>
          </div>}
          {row?.pending&&<p role="status">{t('Waiting for the system permission choice.')}</p>}
          {count!==undefined&&<p role="status">{t('Local access checked. Available containers or lists: {count}',{count})}</p>}
        </article>
      })}
      {deferred.map(item=><article key={item.name} className="card space-y-3">
        <div className="flex flex-wrap items-center gap-2"><h3>{t(item.name)}</h3>{item.name==='Messages'&&<StatusPill tone="neutral">{t('Unavailable')}</StatusPill>}</div>
        <p>{t(item.note)}</p>
        {item.name==='Mail'&&available&&<>
          <p className="muted">{t('The check does not open Mail, read messages, send an event, or request permission.')}</p>
          <button type="button" className="btn" disabled={!!busy||mailBusy} onClick={()=>void checkMail()}>{t('Check Mail read-event permission')}</button>
          {mailStatus&&<p role="status">{t(mailPreflightText[mailStatus])}</p>}
        </>}
      </article>)}
    </div>
    {client.here()&&<button className="btn" disabled={!!busy} onClick={()=>{void load(++generation.current)}}>{t('Check permissions again')}</button>}
    <p className="muted">{t('For custom services, configure an MCP server below. That connection has its own permissions.')}</p>
  </section>
}
