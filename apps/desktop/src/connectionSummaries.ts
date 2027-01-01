import { onWindowFocus } from './windowFocus'
import { useEffect, useState } from 'react'
import type { AppleContactsStatus, CalendarAccountInfo, McpServerInfo } from './api'
import { appleConnectionClient } from './appleConnections'
import { locationClient } from './appleLocation'
import { googleAccountRows, readAllowed } from './components/GoogleAccountsPanel'
import type { MessageKey } from './i18n'
import { useApi } from './workspace'

export interface ConnectionSummary {
  label: MessageKey
  /** Can be true even when a different account of this service needs attention. */
  connected: boolean
  lastRead?: string
  permission?:MessageKey
}

export function calendarSummary(accounts: CalendarAccountInfo[]): ConnectionSummary {
  const active = accounts.filter(account=>account.enabled)
  const connected = active.some(account=>!account.problem)
  const label = active.some(account=>account.problem?.signIn) ? 'Sign-in needed'
    : active.some(account=>account.problem) ? 'Needs a look'
    : connected ? 'Connected' : accounts.length ? 'Off' : 'Not connected'
  const lastRead = accounts.flatMap(account=>account.lastOk ? [account.lastOk] : []).sort().at(-1)
  return { label, connected, lastRead }
}

function appleSummary({supported,state}: Pick<AppleContactsStatus,'supported'|'state'>, on: boolean): ConnectionSummary {
  const connected = supported && state==='allowed' && on
  const label = !supported ? 'Unavailable' : state==='refused' ? 'Not allowed' : state==='no-answer' ? 'Did not answer'
    : state==='unknown' ? 'Unknown' : connected ? 'Connected' : 'Not connected'
  return {label,connected}
}

export function serverSummary(server: McpServerInfo): ConnectionSummary {
  const connected = server.enabled && server.check.ok && (!server.account || server.account.state==='in')
  return {connected,label:!server.enabled?'Off':server.account && server.account.state!=='in'?'Sign-in needed':connected?'Connected':'Did not answer'}
}

/** Read recorded state only. Opening the directory must never start a sync, test a server or ask for access. */
export function useConnectionSummaries(visible:boolean,appleApps:boolean,managed:boolean) {
  const api = useApi()
  const [summaries,setSummaries] = useState<Record<string,ConnectionSummary>>({})
  const [servers,setServers] = useState<McpServerInfo[]>([])
  useEffect(()=>{
    if(!visible)return
    let generation=0
    const look=()=>{
      const mine=++generation
      const get=(id:string,read:()=>Promise<ConnectionSummary>)=>{
        void Promise.resolve().then(read).catch(():ConnectionSummary=>({label:'Unknown',connected:false})).then(summary=>{
          if(mine===generation)setSummaries(current=>({...current,[id]:summary}))
        })
      }
      get('calendar',async()=>{
        const permission=appleApps && appleConnectionClient.here()
          ? appleConnectionClient.status().then(rows=>rows.find(row=>row.service==='calendar')?.permission).catch(()=>undefined)
          : undefined
        const [{accounts},current]=await Promise.all([api.calendars(),permission])
        const summary=calendarSummary(accounts)
        if(current==='denied'||current==='restricted'||current==='write-only')summary.permission='Calendar access on this Mac is limited.'
        return summary
      })
      if(managed)get('google',async()=>{
        const accounts=googleAccountRows(await api.googleAccounts())
        const connected=accounts.some(account=>account.verified && account.services.some(readAllowed))
        const expired=accounts.some(account=>account.state==='needs_reauth'||account.services.some(service=>service.state==='needs_reauth'))
        return {connected,label:expired?'Sign-in needed':connected?'Connected':'Not connected'}
      })
      if(appleApps){
        get('contacts',async()=>{const {status}=await api.appleContacts();return appleSummary(status,status.on)})
        get('mail',async()=>{const {status}=await api.appleMail();return appleSummary(status,status.on&&status.chosen.length>0)})
        get('notes',async()=>{const {status}=await api.appleNotes();return appleSummary(status,status.chosen.length>0)})
        get('location',async()=>{
          const {status}=await api.appleLocation()
          if(!status.on || !status.supported)return {connected:false,label:status.supported?'Off':'Unavailable'}
          if(!locationClient.here())return {connected:false,label:'Unavailable'}
          const {permission}=await locationClient.state()
          const label:MessageKey=permission==='allowed'?'Connected':permission==='not-asked'?'Not asked yet':permission==='services-off'?'Location Services are off':permission==='unknown'?'Unknown':'Not allowed'
          return {connected:permission==='allowed',label}
        })
      }
      void api.mcpServers().then(({servers})=>{if(mine===generation)setServers(servers)},()=>{if(mine===generation)setServers([])})
    }
    look()
    const stopFocus=onWindowFocus(look,60_000)
    return ()=>{generation++;stopFocus()}
  },[api,visible,appleApps,managed])
  return {summaries,servers}
}
