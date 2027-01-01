import {timelineGeneration,timelineQuery} from './timelinePresentation'
import {usesManagedDaemon} from './daemonConnection'
import {createNativeCaptureController,createNativeCapturePreference,isNativeQuickCapture} from './nativeQuickCapture'
import {isTakenOnMac,normalizeShortcut,shortcutsClash} from '../../../packages/core/src/shortcuts/shortcuts'
import {isApplePlatform} from './shortcuts'

export const DEFAULT_QUICK_ASK_SHORTCUT='Alt+Space'
const shortcutKey='solum.native-quick-ask.shortcut'
export const isNativeQuickAsk=()=>isNativeQuickCapture()&&isApplePlatform()&&usesManagedDaemon()
export const isNativeQuickAskWindow=()=>usesManagedDaemon()&&new URLSearchParams(location.search).get('timeline')==='window'&&timelineQuery().get('quickAsk')==='1'
export function validQuickAskShortcut(value:string,otherShortcuts:readonly string[]=[]):string|null {
  const normalized=normalizeShortcut(value)
  // Do not take Spotlight, macOS input-source switching, the normal editing/
  // navigation shortcuts, or any other current Solum shortcut.
  return !normalized||isTakenOnMac(normalized)||['Command+Space','Control+Space','Command+Tab','Command+Alt+Space',...otherShortcuts].some(other=>shortcutsClash(normalized,other))?null:normalized
}
export function createQuickAskShortcutPreference(storage:Pick<Storage,'getItem'|'setItem'>,native:()=>boolean) {
  return {
    get:()=>{try{return native()&&validQuickAskShortcut(storage.getItem(shortcutKey)??'')||DEFAULT_QUICK_ASK_SHORTCUT}catch{return DEFAULT_QUICK_ASK_SHORTCUT}},
    set:(value:string,others:readonly string[]=[])=>{const normalized=validQuickAskShortcut(value,others);if(!native()||!normalized)return false;try{storage.setItem(shortcutKey,normalized);return storage.getItem(shortcutKey)===normalized}catch{return false}},
  }
}
const storage={getItem:(key:string)=>window.localStorage.getItem(key),setItem:(key:string,value:string)=>window.localStorage.setItem(key,value)}
export const quickAskPreference=createNativeCapturePreference(storage,isNativeQuickAsk,'solum.native-quick-ask.enabled')
export const quickAskShortcutPreference=createQuickAskShortcutPreference(storage,isNativeQuickAsk)
const call=async(command:string,args?:Record<string,unknown>)=>(await import('@tauri-apps/api/core')).invoke(command,args)
const controller=createNativeCaptureController(call,'set_quick_ask_shortcut')
export type QuickAskApp={id:string;name:string}
export function validatedQuickAskApps(value:unknown):QuickAskApp[] {
  if(!Array.isArray(value)||value.length>12)return []
  const results:QuickAskApp[]=[],seen=new Set<string>()
  for(const row of value) {
    if(!row||typeof row!=='object'||Object.keys(row).length!==2||typeof row.id!=='string'||!(/^[A-Za-z0-9][A-Za-z0-9:_-]{0,127}$/).test(row.id)||typeof row.name!=='string'||!row.name.trim()||row.name.length>128||seen.has(row.id))return []
    seen.add(row.id);results.push({id:row.id,name:row.name})
  }
  return results
}
export const nativeQuickAsk={
  register:controller.register,
  open:async()=>{await call('open_quick_ask_overlay')},
  apps:async(query:string)=>validatedQuickAskApps(await call('quick_ask_apps',{query,generation:timelineGeneration()})),
  launch:async(id:string)=>{await call('launch_quick_ask_app',{id})},
}
