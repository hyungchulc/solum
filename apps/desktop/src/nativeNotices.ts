import type { SupportedLocale } from './i18n'
import { appleConnectionClient } from './appleConnections'

type ActionEvent = { actionId?: unknown; notification?: { id?: unknown } | null }
type ActionListener = { unregister(): Promise<void> }
type Plugin = {
  isPermissionGranted(): Promise<boolean>
  requestPermission(): Promise<string>
  /** `id` is a number that the click comes back with, and the only thing that goes along. */
  showGenericNotice(locale:SupportedLocale,id:number): Promise<void>
  onAction(listener:(event:ActionEvent)=>void): Promise<ActionListener>
}
type Env = {isNative():boolean; storage:Pick<Storage,'getItem'|'setItem'>; load():Promise<Plugin>}
const KEY = 'solum.native-notices.enabled'
/** How many shown notifications are remembered. A click on an older one opens the list. */
const REMEMBERED = 50
export type NativeNoticeResult = 'enabled'|'disabled'|'denied'|'unavailable'

/** Device-local consent is never restored from the workspace database or exposed to MCP/settings writes. */
export function createNativeNoticeController(env:Env) {
  let generation = 0
  let suppressFirst = true
  let storageFailed = false
  /** The active click listener and the exact consent generation it was registered for. */
  let listener: { generation:number; handle:ActionListener } | undefined
  /** A registration still resolving, with the generation that asked for it. */
  let listening: { generation:number; promise:Promise<void> } | undefined
  const taps = new Set<(about: readonly string[]) => void>()
  /** Which notices each shown notification was for. Only here, in memory. */
  const shown = new Map<number, readonly string[]>()
  // Not from 1 again after a reload, when a notification from before can still be clicked.
  let nextId = Math.floor(Math.random() * 2 ** 30)
  function enabled() {
    if (!env.isNative() || storageFailed) return false
    try { return env.storage.getItem(KEY)==='true' } catch { return false }
  }
  /**
   * A click on the system notification is reported only while a click listener exists, so the listener is
   * registered before any notification is shown. What reaches it is the generic notification Solum sent,
   * which holds no notice content but its number, and by that this controller knows which notices it was for.
   *
   * Every registration and callback is bound to the consent generation that asked for it. A registration that
   * resolves after consent was switched off — or off and on again — is removed on arrival and can never act,
   * so an old listener cannot double-open the notices, also when its unregister fails.
   */
  async function ensureListener(plugin?:Plugin) {
    if (!enabled()) return
    const mine = generation
    if (listener?.generation===mine) return
    if (listening?.generation===mine) return listening.promise
    if (listener) await stopListener()
    const registration = (async()=>{
      try {
        const source = plugin ?? await env.load()
        if (generation!==mine || !enabled()) return
        const handle = await source.onAction(event=>{
          if (event?.actionId!=='tap' || generation!==mine || !enabled()) return
          const id = event.notification?.id, about = typeof id==='number' ? shown.get(id) ?? [] : []
          for (const tap of [...taps]) {
            try { tap(about) } catch { /* A listener error must not reach the native event loop. */ }
          }
        })
        // The consent this registration was for is gone, even if it was switched on again since: the older
        // listener is stale and removed, never kept as the active one.
        if (generation!==mine || !enabled()) { await handle.unregister().catch(()=>{}); return }
        listener = { generation:mine, handle }
      } catch { /* A missing listener must not keep notices from being shown. */ }
    })()
    const pending = { generation:mine, promise:registration }
    listening = pending
    try { await registration } finally { if (listening===pending) listening = undefined }
  }
  async function stopListener() {
    const current = listener
    listener = undefined
    if (current) await current.handle.unregister().catch(()=>{})
  }
  async function setEnabled(value:boolean):Promise<NativeNoticeResult> {
    if (!env.isNative()) return 'unavailable'
    const mine = ++generation
    suppressFirst = true
    try {
      // Disable immediately. An older pending permission request cannot re-enable it.
      env.storage.setItem(KEY,'false')
      storageFailed = false
      await stopListener()
      if (!value) return 'disabled'
      const plugin=await env.load()
      if (mine!==generation) return 'disabled'
      let allowed=await plugin.isPermissionGranted()
      if(mine!==generation) return 'disabled'
      if(!allowed) allowed=await plugin.requestPermission()==='granted'
      if(mine!==generation) return 'disabled'
      if(!allowed) return 'denied'
      env.storage.setItem(KEY,'true')
      await ensureListener(plugin)
      return 'enabled'
    } catch { storageFailed=true; await stopListener(); return 'unavailable' }
  }
  /** Called once per accepted list. `about` are the new notices, for a click on what is shown. No notice IDs, summaries, titles, paths, model names or counts reach the OS. */
  async function observe(hasNew:boolean,locale:SupportedLocale,current=()=>true,about:readonly string[]=[]) {
    if(!enabled()) return
    if(suppressFirst){suppressFirst=false;return}
    if(!hasNew || !current()) return
    const mine=generation
    try {
      const plugin=await env.load()
      if(mine!==generation || !enabled() || !current()) return
      // Polling never asks for permission. Desktop plugin permission status is not proof of OS delivery.
      if(!await plugin.isPermissionGranted() || mine!==generation || !enabled() || !current()) return
      await ensureListener(plugin)
      if(mine!==generation || !enabled() || !current()) return
      const id = nextId++
      shown.set(id, about)
      if (shown.size>REMEMBERED) shown.delete(shown.keys().next().value!)
      await plugin.showGenericNotice(locale, id)
    } catch { /* A missing plugin or denied OS request must not break the in-app notices. */ }
  }
  /** Calls `handler` with the notices it was for when the user clicks a system notification Solum sent while this listener existed. None when that is not known. */
  function onTap(handler:(about:readonly string[])=>void) {
    taps.add(handler)
    void ensureListener()
    return () => { taps.delete(handler) }
  }
  return {enabled,setEnabled,observe,onTap}
}

export const isNativeNoticeAvailable=()=>typeof window!=='undefined' && '__TAURI_INTERNALS__' in window
export const nativeNotices=createNativeNoticeController({
  isNative:isNativeNoticeAvailable,
  storage:{getItem:key=>window.localStorage.getItem(key),setItem:(key,value)=>window.localStorage.setItem(key,value)},
  load:async()=>{
    const [{isPermissionGranted,requestPermission,onAction},{invoke}]=await Promise.all([import('@tauri-apps/plugin-notification'),import('@tauri-apps/api/core')])
    const permissions = appleConnectionClient.here() ? {
      isPermissionGranted: async () => {
        const { readNativePermissions } = await import('./devicePermissions')
        const { notifications } = await readNativePermissions()
        return notifications === 'granted' || notifications === 'limited'
      },
      // macOS prompts are owned by the permission page, never a background observer.
      requestPermission: async () => 'denied',
    } : {isPermissionGranted,requestPermission}
    return {...permissions,onAction,showGenericNotice:(locale,id)=>invoke<void>('show_generic_notice',{locale,id})}
  },
})
