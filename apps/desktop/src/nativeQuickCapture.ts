/** Native commands carry only the configured shortcut and fixed window events, never the draft. */
export type NativeCaptureStatus = 'inactive' | 'checking' | 'active' | 'fallback' | 'release_failed'
type Registration = { active: boolean; reason: string }
type Invoke = (command: string, args?: Record<string, unknown>) => Promise<unknown>
export const isNativeQuickCapture = () => typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window
export const isNativeCaptureWindow = () => isNativeQuickCapture() && new URLSearchParams(location.search).get('quickCapture') === 'window'
const KEY = 'solum.native-quick-capture.enabled'
/** Device-local opt-in, never restored from a workspace backup or set by an agent. */
export function createNativeCapturePreference(storage:Pick<Storage,'getItem'|'setItem'>,isNative:()=>boolean,key=KEY) {
  let failed=false
  function enabled() {
    try { return isNative()&&!failed&&storage.getItem(key)==='true' } catch { return false }
  }
  function setEnabled(value:boolean) {
    if(!isNative()) return false
    try { storage.setItem(key,String(value));failed=false;return storage.getItem(key)===String(value) }
    catch { failed=true;return false }
  }
  return {enabled,setEnabled}
}
export const nativeCapturePreference=createNativeCapturePreference(
  {getItem:key=>window.localStorage.getItem(key),setItem:(key,value)=>window.localStorage.setItem(key,value)},isNativeQuickCapture)
const call: Invoke = async (command,args) => (await import('@tauri-apps/api/core')).invoke(command,args)

/** Serialize updates; a stale registration result must not report success for a newer preference. */
export function createNativeCaptureController(invoke:Invoke,registrationCommand='set_quick_capture_shortcut') {
  let tail=Promise.resolve()
  let generation=0
  async function register(shortcut:string|null, report:(status:NativeCaptureStatus)=>void) {
    const mine=++generation
    report('checking')
    tail=tail.then(async()=>{
      if(mine!==generation)return
      let result:Registration|undefined
      try { result=await invoke(registrationCommand,{shortcut}) as Registration }
      catch { /* Native adapter unavailable. The application shortcut still works. */ }
      if(mine===generation)report(result?.active===true?'active':result?.reason==='unregister_failed'?'release_failed':shortcut===null?(result?.reason==='disabled'?'inactive':'release_failed'):'fallback')
    })
    await tail
  }
  return {register,open:()=>invoke('open_quick_capture'),hide:()=>invoke('hide_quick_capture')}
}
export const nativeQuickCapture=createNativeCaptureController(call)

/** Independent device consent and registration, sharing the native event owner. */
export const nativeTimelinePreference=createNativeCapturePreference(
  {getItem:key=>window.localStorage.getItem(key),setItem:(key,value)=>window.localStorage.setItem(key,value)},
  isNativeQuickCapture,'solum.native-timeline.enabled')
const timelineController=createNativeCaptureController(call,'set_timeline_shortcut')
export const nativeTimeline={register:timelineController.register}
/** Device consent for the freeze shortcut (#954): off until this device turns it on, in the same native shortcut owner. */
export const nativeFreezePreference=createNativeCapturePreference(
  {getItem:key=>window.localStorage.getItem(key),setItem:(key,value)=>window.localStorage.setItem(key,value)},
  isNativeQuickCapture,'solum.native-freeze.enabled')
const freezeController=createNativeCaptureController(call,'set_freeze_shortcut')
export const freezeDevice={preference:nativeFreezePreference,register:freezeController.register}
