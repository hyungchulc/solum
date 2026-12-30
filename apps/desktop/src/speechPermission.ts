export type SpeechPermission = 'granted' | 'denied' | 'restricted' | 'prompt'

/** Lets macOS ask whether Solum may recognize speech. Only from a press, and only the app itself can ask. `prompt` means that nobody has answered. */
export async function requestSpeechPermission(): Promise<SpeechPermission> {
  if (typeof window === 'undefined' || !('__TAURI_INTERNALS__' in window)) return 'prompt'
  const { invoke } = await import('@tauri-apps/api/core')
  const result=await invoke<unknown>('request_speech_recognition')
  if(result!=='granted'&&result!=='denied'&&result!=='restricted'&&result!=='prompt')throw new Error('Speech recognition permission unavailable.')
  return result
}
export const SPEECH_SETTINGS = 'x-apple.systempreferences:com.apple.preference.security?Privacy_SpeechRecognition'
