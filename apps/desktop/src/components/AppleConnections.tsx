import {useEffect,useRef,useState} from 'react'
import {useI18n,type MessageKey} from '../i18n'
import {appleConnectionClient,appleServices,type AppleConnectionClient,type ApplePermissionRow,type AppleService} from '../appleConnections'
import {StatusPill} from './ui'

const names:Record<AppleService,MessageKey>={contacts:'Contacts',calendar:'Calendar',reminders:'Reminders',location:'Location',photos:'Photos'}
const descriptions:Record<AppleService,MessageKey>={
  contacts:'Prepare local Contacts access. Apple may allow reading and writing; Solum does not read contact items or write anything here.',
  calendar:'Apple requires full Calendar access to read events. Solum does not read event items or write anything here.',
  reminders:'Apple requires full Reminders access. Solum does not read reminder items or write anything here.',
  location:'Prepare optional system Location permission. Solum does not obtain your location here.',
  photos:'Prepare optional Photos permission. Apple may allow reading and writing; Solum does not read photo assets or write anything here.',
}
const states:Record<ApplePermissionRow['permission'],MessageKey>={
  'not-asked':'Not asked yet',restricted:'Restricted by system',denied:'Not allowed',allowed:'Permission allowed','write-only':'Write-only permission',limited:'Limited permission',unknown:'Unknown',
}
const deferred=[
  {name:'Mail',note:'Mail requires a separate scoped mailbox or Apple Automation integration.'},
  {name:'Messages',note:'Messages requires a separate verified integration. Solum does not read the Messages database.'},
  {name:'Notes',note:'Notes requires a separate verified integration.'},
] as const satisfies readonly {name:MessageKey;note:MessageKey}[]
const canVerify=(row:ApplePermissionRow)=>row.service!=='location'&&row.service!=='photos'&&!row.pending&&(row.permission==='allowed'||(row.service==='contacts'&&row.permission==='limited'))
export function AppleConnections({client=appleConnectionClient}:{client?:AppleConnectionClient}) {
  const {t}=useI18n()
  const [rows,setRows]=useState<ApplePermissionRow[]>([])
  const [busy,setBusy]=useState<AppleService>()
  const busyRef=useRef<AppleService|undefined>(undefined)
  const setOperation=(service?:AppleService)=>{busyRef.current=service;setBusy(service)}
  const [counts,setCounts]=useState<Partial<Record<AppleService,number>>>({})
  const [error,setError]=useState(false)
  const [available,setAvailable]=useState(client.here())
  const generation=useRef(0)
  const timer=useRef<ReturnType<typeof setTimeout>|undefined>(undefined)
  const load=async(mine:number,initial=false)=>{
    try {
      const next=await client.status()
      if(mine!==generation.current)return
      setRows(next);setAvailable(true);setError(false)
      // Counts were observations at an earlier time, never enduring access.
      setCounts({})
      return next
    } catch {
      if(mine!==generation.current)return
      if(initial)setAvailable(false)
      else setError(true)
      setRows([]);setCounts({})
    }
  }
  useEffect(()=>{
    const mine=++generation.current
    if(client.here())void load(mine,true)
    // Returning from System Settings rechecks statuses only; no permission
    // request or container list access is made automatically.
    const focus=()=>{if(client.here()&&!busyRef.current)void load(++generation.current)}
    window.addEventListener('focus',focus)
    return()=>{generation.current++;clearTimeout(timer.current);window.removeEventListener('focus',focus);busyRef.current=undefined}
  },[client])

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
    {error&&<p role="alert">{t('Apple permission or access check could not be completed. Check again in System Settings.')}</p>}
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
          <p className="muted">{t('Data connector not ready yet')}</p>
          {row&&(row.permission==='denied'||row.permission==='restricted')&&<p className="muted">{t('Review this permission in System Settings under Privacy & Security.')}</p>}
          {available&&row&&<div className="actions">
            {requestable&&<button className="btn" disabled={!!busy||row.pending} onClick={()=>void request(service)}>{t('Allow on Mac')}</button>}
            {canVerify(row)&&<button className="btn" disabled={!!busy||row.pending} onClick={()=>void verify(service)}>{t('Verify local access')}</button>}
            <button className="btn" disabled={!!busy} onClick={()=>void openSettings(service)}>{t('Open System Settings')}</button>
          </div>}
          {row?.pending&&<p role="status">{t('Waiting for the system permission choice.')}</p>}
          {count!==undefined&&<p role="status">{t('Local access checked. Available containers or lists: {count}',{count})}</p>}
        </article>
      })}
      {deferred.map(item=><article key={item.name} className="card space-y-3">
        <div className="flex flex-wrap items-center gap-2"><h3>{t(item.name)}</h3><StatusPill tone="neutral">{t('Not available yet')}</StatusPill></div>
        <p>{t(item.note)}</p>
      </article>)}
    </div>
    {client.here()&&<button className="btn" disabled={!!busy} onClick={()=>{void load(++generation.current)}}>{t('Check permissions again')}</button>}
    <p className="muted">{t('For custom services, configure an MCP server below. That connection has its own permissions.')}</p>
  </section>
}
