import { useI18n, type MessageKey } from '../i18n'
import { nativeNotices } from '../nativeNotices'
import { DevicePermissions } from './DevicePermissions'
import { RECORDING } from './ScreenRecording'
import type { ViewProps } from './ui'

/** App switches are separate choices, never implied by a macOS permission. */
export interface SetupFeatures {
  screen?: boolean
  accessibility?: boolean
  notifications?: boolean
}
const switches = {
  screen: ['Record the screen', RECORDING],
  accessibility: ['Quick write', 'Puts what you say, or what a model writes for you, at the cursor of any app. Off by default. Its shortcuts can override those of other apps.'],
  notifications: ['System notifications on this device', 'Off by default. Only a generic message is shown, while Solum is open. Your operating system may block delivery.'],
} as const satisfies Record<keyof SetupFeatures, readonly [MessageKey, MessageKey]>

export function SetupPermissions({ data, formId, busy, invalid, features, change, restart }: {
  data: ViewProps['data']; formId: string; busy: boolean; invalid: boolean
  features: SetupFeatures; change: (features: SetupFeatures) => void; restart: () => void
}) {
  const { t } = useI18n()
  return <DevicePermissions disabled={busy}
    reopen={<button type="submit" form={formId} disabled={invalid} className="btn" onClick={restart}>{t('Finish setup and open again')}</button>}
    feature={id => {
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
    }}/>
}
