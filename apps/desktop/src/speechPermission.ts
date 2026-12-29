export type SpeechPermission = 'granted' | 'denied' | 'restricted' | 'prompt'

/** Lets macOS ask whether Solum may recognize speech. Only from a press, and only the app itself can ask. `prompt` means that nobody has answered. */
export async function requestSpeechPermission(): Promise<SpeechPermission> {
  if (typeof window === 'undefined' || !('__TAURI_INTERNALS__' in window)) return 'prompt'
  const { invoke } = await import('@tauri-apps/api/core')
  return invoke<SpeechPermission>('request_speech_recognition')
}
export const SPEECH_SETTINGS = 'x-apple.systempreferences:com.apple.preference.security?Privacy_SpeechRecognition'
