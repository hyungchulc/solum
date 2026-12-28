/** Native commands carry only the configured shortcut and fixed window events, never the draft. */
export type NativeCaptureStatus = 'checking' | 'active' | 'fallback'
type Registration = { active: boolean; reason: string }
type Invoke = (command: string, args?: Record<string, unknown>) => Promise<unknown>
export const isNativeQuickCapture = () => typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window
export const isNativeCaptureWindow = () => isNativeQuickCapture() && new URLSearchParams(location.search).get('quickCapture') === 'window'
const call: Invoke = async (command,args) => (await import('@tauri-apps/api/core')).invoke(command,args)

/** Serialize updates; a stale registration result must not report success for a newer preference. */
export function createNativeCaptureController(invoke:Invoke) {
  let tail=Promise.resolve()
  let generation=0
  async function register(shortcut:string, report:(status:NativeCaptureStatus)=>void) {
    const mine=++generation
    report('checking')
    tail=tail.then(async()=>{
      if(mine!==generation)return
      let result:Registration|undefined
      try { result=await invoke('set_quick_capture_shortcut',{shortcut}) as Registration }
      catch { /* Native adapter unavailable. The application shortcut still works. */ }
      if(mine===generation)report(result?.active===true?'active':'fallback')
    })
    await tail
  }
  return {register,open:()=>invoke('open_quick_capture'),hide:()=>invoke('hide_quick_capture')}
}
export const nativeQuickCapture=createNativeCaptureController(call)
