export type MicrophonePermission = 'granted' | 'denied' | 'restricted' | 'prompt'

/** The page of System Settings where macOS lets Solum use the microphone. */
export const MICROPHONE_SETTINGS = 'x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone'

const ANSWERS: readonly string[] = ['granted', 'denied', 'restricted', 'prompt']
const isAnswer = (value: unknown): value is MicrophonePermission => typeof value === 'string' && ANSWERS.includes(value)

/** The Mac app answers; a browser window has no such native call. */
async function call(command: 'microphone_permission' | 'request_microphone_permission'): Promise<MicrophonePermission | undefined> {
  if (typeof window === 'undefined' || !('__TAURI_INTERNALS__' in window)) return undefined
  try {
    const { invoke } = await import('@tauri-apps/api/core')
    const result = await invoke<unknown>(command)
    return isAnswer(result) ? result : undefined
  } catch {
    return undefined
  }
}

/** What macOS says about the microphone now, for Settings. It asks nobody. `undefined` where this window cannot tell. */
export const microphonePermission = (): Promise<MicrophonePermission | undefined> => call('microphone_permission')

/**
 * Asks macOS whether Solum may use the microphone, once, after a press of the user. When macOS was asked before, it only reads its answer.
 * `undefined` where there is no such native question, so the browser or the system asks for itself.
 */
export const requestMicrophonePermission = (): Promise<MicrophonePermission | undefined> => call('request_microphone_permission')
