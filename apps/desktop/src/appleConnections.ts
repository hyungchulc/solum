/** Local native-only permission/status and bounded count verification. No data API. */
import {isNativeCaptureWindow} from './nativeQuickCapture'
import {usesManagedDaemon} from './daemonConnection'
import {isNativeTimelineWindow} from './nativeTimelineWindow'
export const appleServices=['contacts','calendar','reminders','location','photos'] as const
export type AppleService=typeof appleServices[number]
export type ApplePermission='not-asked'|'restricted'|'denied'|'allowed'|'write-only'|'limited'|'unknown'
export interface ApplePermissionRow {service:AppleService;permission:ApplePermission;pending:boolean}
const permissions:readonly ApplePermission[]=['not-asked','restricted','denied','allowed','write-only','limited','unknown']
export type MailReadPreflight='target-not-running'|'event-permitted'|'consent-required'|'not-permitted'|'unavailable'
const mailPreflights:readonly MailReadPreflight[]=['target-not-running','event-permitted','consent-required','not-permitted','unavailable']
type Invoke=(command:string,args?:Record<string,unknown>)=>Promise<unknown>
export interface AppleConnectionClient {
  here:()=>boolean
  status:()=>Promise<ApplePermissionRow[]>
  request:(service:AppleService)=>Promise<void>
  openSettings:(service:AppleService)=>Promise<void>
  verify:(service:AppleService)=>Promise<number>
  mailPreflight:()=>Promise<MailReadPreflight>
  notesPreflight:()=>Promise<MailReadPreflight>
}
export function createAppleConnectionClient(invoke:Invoke,here:()=>boolean):AppleConnectionClient {
  const available=()=>{if(!here())throw Error('Apple connections are not available in this window.')}
  return {
    here,
    async status(){
      available()
      const rows=await invoke('apple_connection_permissions')
      if(!Array.isArray(rows)||rows.length!==appleServices.length)throw Error('Invalid Apple permission status.')
      const checked=rows.map(row=>{
        if(!row||typeof row!=='object'||!appleServices.includes(row.service)||!permissions.includes(row.permission)||typeof row.pending!=='boolean')
          throw Error('Invalid Apple permission status.')
        return {service:row.service,permission:row.permission,pending:row.pending} as ApplePermissionRow
      })
      if(new Set(checked.map(row=>row.service)).size!==appleServices.length)throw Error('Invalid Apple permission status.')
      return checked
    },
    async request(service){available();if(!appleServices.includes(service))throw Error('Invalid service.');await invoke('request_apple_connection_permission',{service})},
    async openSettings(service){available();if(!appleServices.includes(service))throw Error('Invalid service.');await invoke('open_apple_permission_settings',{service})},
    async mailPreflight(){
      available()
      const result=await invoke('check_apple_mail_read_permission')
      if(typeof result!=='string'||!mailPreflights.includes(result as MailReadPreflight))throw Error('Invalid Mail read preflight.')
      return result as MailReadPreflight
    },
    async notesPreflight(){
      available()
      const result=await invoke('check_apple_notes_read_permission')
      if(typeof result!=='string'||!mailPreflights.includes(result as MailReadPreflight))throw Error('Invalid Notes read preflight.')
      return result as MailReadPreflight
    },
    async verify(service){
      available()
      if(service==='location'||service==='photos'||!appleServices.includes(service))throw Error('This connection does not support count verification.')
      const count=await invoke('verify_apple_connection_access',{service})
      if(typeof count!=='number'||!Number.isSafeInteger(count)||count<0||count>0x7fffffff)throw Error('Invalid local access check.')
      return count
    },
  }
}
export const appleConnectionClient=createAppleConnectionClient(
  async(command,args)=>{const{invoke}=await import('@tauri-apps/api/core');return invoke(command,args)},
  ()=>usesManagedDaemon()&&!isNativeCaptureWindow()&&!isNativeTimelineWindow()&&navigator.userAgent.includes('Macintosh')
)
