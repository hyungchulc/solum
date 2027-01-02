/** Menu bar and tray labels come from the catalogs. The native shell only shows them. */
import type { MessageKey } from './i18n'
import { isNativeQuickCapture } from './nativeQuickCapture'

export interface TrayLabels {
  statusIdle: string
  statusWaiting: string
  statusPermission: string
  captureSettings: string
  statusRecording: string
  /** Of the screen. */
  statusCapturing: string
  statusAgents: string
  statusPaused: string
  /** The service of Solum does not answer, such as while it starts. */
  statusOffline: string
  open: string
  timeline: string
  /** Only in the menu on a Mac. */
  draw: string
  /** Not in the menu on a Mac. */
  note: string
  pause: string
  resume: string
  endRecording: string
  /** Beside the icon and in the first line of the menu while a session is on. */
  incognito: string
  enterIncognito: string
  leaveIncognito: string
  /** On a Mac also in the menu of the app at the top of the screen. */
  updates: string
  quit: string
}

export function trayLabels(t: (key: MessageKey) => string): TrayLabels {
  return {
    statusIdle: t('Idle'),
    statusWaiting: t('Waiting'),
    statusPermission: t('Recording needs your permission'),
    captureSettings: t('Open the settings for it'),
    statusRecording: t('Recording'),
    statusCapturing: t('Recording the screen'),
    statusAgents: t('Running agents'),
    statusPaused: t('Capture paused'),
    statusOffline: t('Not connected'),
    open: t('Open Solum'),
    timeline: t('Open Timeline'),
    draw: t('Draw and ask'),
    note: t('Write a note or a task'),
    pause: t('Pause capture'),
    resume: t('Resume capture'),
    endRecording: t('End the recording'),
    incognito: t('Incognito'),
    enterIncognito: t('Go incognito'),
    leaveIncognito: t('Leave incognito'),
    updates: t('Check for updates'),
    quit: t('Quit Solum'),
  }
}

export async function publishTrayLabels(labels: TrayLabels) {
  if (!isNativeQuickCapture()) return
  const { invoke } = await import('@tauri-apps/api/core')
  await invoke('set_tray_labels', { labels })
}
