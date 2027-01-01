import { useEffect, useState } from 'react'
import type { SolumSettings } from '../../../packages/core/src/types'
import { usesManagedDaemon } from './daemonConnection'
import { createNativeCaptureController, isNativeQuickCapture, type NativeCaptureStatus } from './nativeQuickCapture'
import type { QuickWriteEvent, QuickWriteInserted, QuickWriteNative, QuickWriteSeen } from './quickWrite'
import { readQuickWriteAccess } from './quickWritePermission'
import { isApplePlatform } from './shortcuts'

/** Only the packaged Mac app can put text into other apps. */
export const isNativeQuickWrite = () => isNativeQuickCapture() && isApplePlatform() && usesManagedDaemon()
export const isQuickWriteWindow = () => usesManagedDaemon() && new URLSearchParams(location.search).get('quickWrite') === 'window'

const call = async <T>(command: string, args?: Record<string, unknown>) => (await import('@tauri-apps/api/core')).invoke<T>(command, args)
/** The other side is apps/desktop/src-tauri/src/quick_write.rs, which looks again right before it reads or inserts anything. */
export const nativeQuickWrite: QuickWriteNative = {
  accessibility: () => quickWriteAccessibility(),
  events: () => call<QuickWriteEvent[]>('quick_write_events'),
  check: ticket => call<QuickWriteSeen>('quick_write_read', { ticket, around: false, checkOnly: true }).then(result => result.why),
  read: (ticket, around) => call<QuickWriteSeen>('quick_write_read', { ticket, around }),
  show: (ticket, stage) => call<void>('quick_write_show', { ticket, stage }),
  insert: (ticket, text) => call<QuickWriteInserted>('quick_write_insert', { ticket, text }),
  copy: text => call<boolean>('quick_write_copy', { text }),
  close: ticket => call<void>('quick_write_close', { ticket }),
  settings: pane => call<boolean>('quick_write_settings', { pane }),
}
/** Asks nobody. `undefined` where nothing can tell. */
export const quickWriteAccessibility = () => call<unknown>('quick_write_accessibility').then(readQuickWriteAccess, () => undefined)

type General = SolumSettings['general']
/** The three actions, with the setting that holds the keys of each. */
export const QUICK_WRITE_SHORTCUTS = { dictate: 'quickWriteDictateShortcut', write: 'quickWriteAskShortcut', type: 'quickWriteTypeShortcut' } as const satisfies Record<string, keyof General>
export type QuickWriteShortcut = keyof typeof QUICK_WRITE_SHORTCUTS
export type QuickWriteStatus = Record<QuickWriteShortcut, NativeCaptureStatus>
const actions = Object.keys(QUICK_WRITE_SHORTCUTS) as QuickWriteShortcut[]
const controllers = actions.map(action => createNativeCaptureController((command, args) => call(command, { ...args, action }), 'set_quick_write_shortcut'))

/** Has the Mac app listen to the keys of now, while Quick write is on and the workspace is ready. */
export function useQuickWriteShortcuts(general: General | undefined, ready: boolean): QuickWriteStatus {
  const [status, setStatus] = useState<QuickWriteStatus>({ dictate: 'inactive', write: 'inactive', type: 'inactive' })
  const keys = actions.map(action => ready && general?.quickWrite ? general[QUICK_WRITE_SHORTCUTS[action]] : null)
  useEffect(() => {
    if (!isNativeQuickWrite()) return
    actions.forEach((action, index) => void controllers[index]!.register(keys[index] ?? null, next => setStatus(now => ({ ...now, [action]: next }))))
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [keys.join()])
  return status
}
