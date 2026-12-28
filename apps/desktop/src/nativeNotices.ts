import type { SupportedLocale } from './i18n'

type Plugin = {
  isPermissionGranted(): Promise<boolean>
  requestPermission(): Promise<string>
  showGenericNotice(locale:SupportedLocale): Promise<void>
}
type Env = {isNative():boolean; storage:Pick<Storage,'getItem'|'setItem'>; load():Promise<Plugin>}
const KEY = 'solum.native-notices.enabled'
export type NativeNoticeResult = 'enabled'|'disabled'|'denied'|'unavailable'

/** Device-local consent is never restored from the workspace database or exposed to MCP/settings writes. */
export function createNativeNoticeController(env:Env) {
  let generation = 0
  let suppressFirst = true
  let storageFailed = false
  function enabled() {
    if (!env.isNative() || storageFailed) return false
    try { return env.storage.getItem(KEY)==='true' } catch { return false }
  }
  async function setEnabled(value:boolean):Promise<NativeNoticeResult> {
    if (!env.isNative()) return 'unavailable'
    const mine = ++generation
    suppressFirst = true
    try {
      // Disable immediately. An older pending permission request cannot re-enable it.
      env.storage.setItem(KEY,'false')
      storageFailed = false
      if (!value) return 'disabled'
      const plugin=await env.load()
      if (mine!==generation) return 'disabled'
      let allowed=await plugin.isPermissionGranted()
      if(mine!==generation) return 'disabled'
      if(!allowed) allowed=await plugin.requestPermission()==='granted'
      if(mine!==generation) return 'disabled'
      if(!allowed) return 'denied'
      env.storage.setItem(KEY,'true')
      return 'enabled'
    } catch { storageFailed=true; return 'unavailable' }
  }
  /** Called once per accepted list. No notice IDs, summaries, titles, paths, model names or counts reach the OS. */
  async function observe(hasNew:boolean,locale:SupportedLocale,current=()=>true) {
    if(!enabled()) return
    if(suppressFirst){suppressFirst=false;return}
    if(!hasNew || !current()) return
    const mine=generation
    try {
      const plugin=await env.load()
      if(mine!==generation || !enabled() || !current()) return
      // Polling never asks for permission. Desktop plugin permission status is not proof of OS delivery.
      if(!await plugin.isPermissionGranted() || mine!==generation || !enabled() || !current()) return
      await plugin.showGenericNotice(locale)
    } catch { /* A missing plugin or denied OS request must not break the in-app notices. */ }
  }
  return {enabled,setEnabled,observe}
}

export const isNativeNoticeAvailable=()=>typeof window!=='undefined' && '__TAURI_INTERNALS__' in window
export const nativeNotices=createNativeNoticeController({
  isNative:isNativeNoticeAvailable,
  storage:{getItem:key=>window.localStorage.getItem(key),setItem:(key,value)=>window.localStorage.setItem(key,value)},
  load:async()=>{
    const [{isPermissionGranted,requestPermission},{invoke}]=await Promise.all([import('@tauri-apps/plugin-notification'),import('@tauri-apps/api/core')])
    return {isPermissionGranted,requestPermission,showGenericNotice:locale=>invoke<void>('show_generic_notice',{locale})}
  },
})
