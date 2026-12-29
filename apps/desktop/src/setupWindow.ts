// The first-run presentation stays in the trusted main renderer. No additional
// webview gets setup or provider privileges.
export const nativeSetupAvailable=()=>typeof window!=='undefined' && '__TAURI_INTERNALS__' in window && /Mac/.test(navigator.platform)
export async function setNativeSetupWindow(active:boolean):Promise<void>{
  if(!nativeSetupAvailable())return
  const {invoke}=await import('@tauri-apps/api/core')
  await invoke('setup_window_mode',{active})
}
