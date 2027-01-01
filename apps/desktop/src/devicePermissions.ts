import { microphonePermission, MICROPHONE_SETTINGS } from './microphonePermission'

export type PermissionState = 'granted' | 'denied' | 'prompt' | 'unknown' | 'not-here'

export interface DevicePermission {
  id: 'screen' | 'microphone' | 'speech' | 'accessibility'
  state: PermissionState
  /** A System Settings address on macOS. Empty when this computer has no such page. */
  settingsUrl: string
}

export const SCREEN_SETTINGS = 'x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture'
const MAC_SETTINGS: Record<DevicePermission['id'], string> = {
  screen: SCREEN_SETTINGS,
  microphone: MICROPHONE_SETTINGS,
  speech: 'x-apple.systempreferences:com.apple.preference.security?Privacy_SpeechRecognition',
  accessibility: 'x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility',
}

const isMac = () => /Mac|iPhone|iPad/.test(navigator.platform) || /Mac OS X/.test(navigator.userAgent)

async function microphoneState(): Promise<PermissionState> {
  // On the Mac app macOS is the one that decides, not the web engine of the window.
  const native = await microphonePermission()
  if (native) return native === 'restricted' ? 'denied' : native
  try {
    const status = await navigator.permissions?.query({ name: 'microphone' as PermissionName })
    if (status?.state === 'granted' || status?.state === 'denied' || status?.state === 'prompt') return status.state
  } catch {
    // Some browsers do not name the microphone. The user can still open System Settings.
  }
  return 'unknown'
}

/** Tells when the user takes the microphone away in the settings while it is used. It asks for nothing, and where the engine cannot say it, the track ends. */
export function onMicrophoneDenied(tell: () => void): () => void {
  let status: PermissionStatus | undefined, over = false
  void (async () => {
    const found = await navigator.permissions?.query({ name: 'microphone' as PermissionName })
    if (over || !found) return
    status = found
    found.onchange = () => { if (found.state === 'denied') tell() }
  })().catch(() => undefined)
  return () => { over = true; if (status) status.onchange = null }
}

/** What this window can tell about the permissions that capture, meetings and the timeline need. */
export async function readDevicePermissions(): Promise<DevicePermission[]> {
  const mac = isMac()
  const microphone = await microphoneState()
  const rest: PermissionState = mac ? 'unknown' : 'not-here'
  return (['screen', 'microphone', 'speech', 'accessibility'] as const).map((id) => ({
    id,
    state: id === 'microphone' ? microphone : rest,
    settingsUrl: mac ? MAC_SETTINGS[id] : '',
  }))
}
