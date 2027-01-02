import type { Api } from './api'
import { appleConnectionClient, appleServices, type ApplePermission, type AppleService, type MailReadPreflight } from './appleConnections'
import { openSettingsPane } from './desktopFiles'
import { readNativePermissions } from './devicePermissions'
import type { MessageKey } from './i18n'
import { nativeQuickWrite, quickWriteAccessibility } from './nativeQuickWrite'
import { quickWritePermission } from './quickWritePermission'
import { requestSpeechPermission } from './speechPermission'

export const permissionEvent = 'solum:device-permissions'
export const initialPermissions = ['screen', 'microphone', 'speech', 'accessibility', 'notifications'] as const
export type PermissionId = typeof initialPermissions[number] | AppleService | 'mail' | 'notes' | 'messages'
export const permissionStatus = {
  granted: 'Allowed', missing: 'Not allowed', denied: 'Not allowed', prompt: 'Not asked yet',
  restricted: 'Restricted by system', limited: 'Limited permission', 'write-only': 'Write-only permission',
  closed: 'Mail must already be open.', unavailable: 'Unavailable', unknown: 'Unknown',
} as const satisfies Record<string, MessageKey>
type State = keyof typeof permissionStatus
export interface MacPermission {
  id: PermissionId
  name: MessageKey
  purpose: MessageKey
  state: State
  pending?: boolean
  status?: MessageKey
  help?: MessageKey
}

const serviceNames = {
  contacts: 'Contacts', calendar: 'Calendar', reminders: 'Reminders', location: 'Location', photos: 'Photos',
} as const satisfies Record<AppleService, MessageKey>
const serviceUse = {
  contacts: 'Look up people in Contacts.',
  calendar: 'Read events from the calendars you choose.',
  reminders: 'Read reminders from the lists you choose.',
  location: 'Find your location when you ask.',
  photos: 'Prepare optional Photos permission. Apple may allow reading and writing; Solum does not read photo assets or write anything here.',
} as const satisfies Record<AppleService, MessageKey>
const serviceStates = {
  'not-asked': 'prompt', allowed: 'granted', denied: 'denied', restricted: 'restricted',
  'write-only': 'write-only', limited: 'limited', unknown: 'unknown',
} satisfies Record<ApplePermission, State>
const mailStates = {
  'target-not-running': 'closed', 'event-permitted': 'granted', 'consent-required': 'prompt',
  'not-permitted': 'denied', unavailable: 'unknown',
} satisfies Record<MailReadPreflight, State>

/** Status only. No connector verification, recording, or permission requests. */
export async function readMacPermissions(): Promise<MacPermission[]> {
  const [native, access, services, mail, notes] = await Promise.all([
    readNativePermissions(), quickWriteAccessibility(),
    appleConnectionClient.status().catch(() => []),
    appleConnectionClient.mailPreflight().catch(() => 'unavailable' as const),
    appleConnectionClient.notesPreflight().catch(() => 'unavailable' as const),
  ])
  const quick = quickWritePermission(access)
  const apple = (id: AppleService): MacPermission => {
    const row = services.find(item => item.service === id)
    return { id, name: serviceNames[id], purpose: serviceUse[id], state: serviceStates[row?.permission ?? 'unknown'], pending: row?.pending }
  }
  return [
    { id: 'screen', name: 'Screen & System Audio Recording', purpose: 'Record the screen for Timeline or include other voices in meetings.', state: native.screen },
    { id: 'microphone', name: 'Microphone', purpose: 'Use your voice for dictation and meetings.', state: native.microphone },
    { id: 'speech', name: 'Speech Recognition', purpose: 'Turn speech into text on this Mac.', state: native.speech },
    { id: 'accessibility', name: quick.name, purpose: 'Insert Quick write text into other apps.', status: quick.status, help: quick.steps,
      state: access?.scope === 'some' ? 'limited' : quick.granted ? 'granted' : access?.scope === 'none' ? 'missing' : 'unknown' },
    { id: 'notifications', name: 'System notifications', purpose: 'Show Solum alerts outside the app.', state: native.notifications },
    apple('calendar'), apple('reminders'), apple('contacts'), apple('photos'), apple('location'),
    { id: 'mail', name: 'Mail', purpose: 'Allow Automation for Apple Mail. This checks permission only.', state: mailStates[mail] },
    { id: 'notes', name: 'Apple Notes', purpose: 'Check Automation access without reading notes.', state: mailStates[notes],
      ...(notes === 'target-not-running' && { status: 'Open Notes to check access.' as const }) },
    { id: 'messages', name: 'Messages', purpose: 'Use BlueBubbles for iMessage. Solum does not read the Messages database.', state: 'unavailable' },
  ]
}

/** The screen, as a helper that has just been started sees it. This process does not see a change of it before it is opened again. */
export async function readScreenPermission(api: Pick<Api, 'capturePermission'>): Promise<'granted' | 'missing' | undefined> {
  const status = await api.capturePermission(false).catch(() => undefined)
  if (!status?.supported || status.why === 'incognito' || status.why === 'disk') return undefined
  return status.permission === 'allowed' ? 'granted' : status.permission === 'missing' ? 'missing' : undefined
}

export function canRequest(row: MacPermission) {
  return !row.pending && (row.state === 'prompt' || row.state === 'write-only' || row.state === 'missing' || row.state === 'denied')
}

export function opensSettings(row: MacPermission, screenAsked: boolean) {
  return row.state === 'denied' || row.state === 'limited' || row.id === 'accessibility' || (row.id === 'screen' && screenAsked)
}

/** Put trips to System Settings last. A refusal in this run never causes a second request. */
export function requestOrder(rows: MacPermission[], chosen: ReadonlySet<PermissionId>, screenAsked: boolean) {
  const order = (row: MacPermission) => opensSettings(row, screenAsked) ? 2 : row.id === 'screen' ? 1 : 0
  return rows.filter(row => chosen.has(row.id) && canRequest(row)).sort((a, b) => order(a) - order(b)).map(row => row.id)
}

export async function askPermission({ id }: MacPermission, settings: boolean) {
  if (id === 'messages') return
  if (id === 'accessibility') {
    if (!await nativeQuickWrite.settings('accessibility')) throw Error('Settings unavailable')
    return
  }
  if (id === 'screen' || id === 'microphone' || id === 'speech') {
    if (settings) return openSettingsPane(id)
    if (id === 'speech') { await requestSpeechPermission(); return }
  }
  if (id !== 'mail' && id !== 'notes' && id !== 'notifications' && id !== 'screen' && id !== 'microphone') {
    if (appleServices.includes(id)) return settings ? appleConnectionClient.openSettings(id) : appleConnectionClient.request(id)
    return
  }
  const { invoke } = await import('@tauri-apps/api/core')
  if (id === 'mail' && !settings) return invoke<void>('request_mail_automation')
  if (id === 'notes' && !settings) return invoke<void>('request_notes_automation')
  const action = id === 'mail' || id === 'notes' ? 'automation-settings' : id === 'notifications' && settings ? 'notification-settings' : id
  await invoke('device_permission_action', { action })
}

const restartKey = (workspace: string) => 'solum.permissions.resume.' + workspace
export async function reopenForPermissions(workspace: string) {
  const { invoke } = await import('@tauri-apps/api/core')
  localStorage.setItem(restartKey(workspace), 'true')
  try { await invoke('reopen_for_permissions') }
  catch (error) { localStorage.removeItem(restartKey(workspace)); throw error }
}

export function consumePermissionResume(workspace: string) {
  try {
    const key = restartKey(workspace)
    if (localStorage.getItem(key) !== 'true') return false
    localStorage.removeItem(key)
    return true
  } catch { return false }
}
