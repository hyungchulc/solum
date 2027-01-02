import { useI18n, type MessageKey } from '../i18n'
import { isNativeNoticeAvailable, nativeNotices } from '../nativeNotices'
import { appleConnectionClient } from '../appleConnections'
import type { PermissionId } from '../macPermissions'
import { DevicePermissions } from './DevicePermissions'
import { RECORDING } from './ScreenRecording'
import type { ViewProps } from './ui'

/** App switches are separate choices, never implied by a macOS permission. */
export interface SetupFeatures {
  screen?: boolean
  accessibility?: boolean
  notifications?: boolean
  restart?: boolean
}
const switches = {
  screen: ['Record the screen', RECORDING],
  accessibility: ['Quick write', 'Puts what you say, or what a model writes for you, at the cursor of any app. Off by default. Its shortcuts can override those of other apps.'],
  notifications: ['System notifications on this device', 'Off by default. Only a generic message is shown, while Solum is open. Your operating system may block delivery.'],
} as const satisfies Record<Exclude<keyof SetupFeatures, 'restart'>, readonly [MessageKey, MessageKey]>

export function SetupPermissions({ data, busy, features, change, selection }: {
  data: ViewProps['data']; busy: boolean
  selection: { chosen: ReadonlySet<PermissionId>; change: (next: ReadonlySet<PermissionId>) => void }
  features: SetupFeatures; change: (features: SetupFeatures) => void
}) {
  const { t } = useI18n()
  const feature = (id: PermissionId) => {
    if (id !== 'screen' && id !== 'accessibility' && id !== 'notifications') return
    if (id === 'screen' && (!data.capture?.supported || data.capture.state !== 'off' || data.incognito?.session)) return
    if (id === 'accessibility' && data.settings.general.quickWrite) return
    if (id === 'notifications' && nativeNotices.enabled()) return
    const [label, hint] = switches[id]
    return <label className="flex items-start gap-2 py-2">
      <input type="checkbox" disabled={busy} checked={features[id] ?? false}
        onChange={event => change({ ...features, [id]: event.target.checked })}/>
      <span>{t(label)}<span className="block muted">{t(hint)}</span></span>
    </label>
  }
  if (!appleConnectionClient.here()) return <div className="setup-device space-y-3">
    <p className="muted">{t('Solum asks to use your microphone when you start a recording. You can change access in system settings.')}</p>
    <DevicePermissions/>
    {isNativeNoticeAvailable() && feature('notifications')}
  </div>
  return <DevicePermissions disabled={busy} feature={feature} selection={selection} restartSelected={features.restart}
    reopen={<label className="flex items-center gap-2">
      <input type="checkbox" disabled={busy} checked={features.restart ?? false}
        onChange={event => change({ ...features, restart: event.target.checked })}/>
      {t('Reopen Solum after setup')}
    </label>}/>
}
