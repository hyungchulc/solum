import { useEffect, useRef, useState } from 'react'
import { readDevicePermissions, type DevicePermission } from '../devicePermissions'
import { useI18n, type MessageKey } from '../i18n'
import { useComputer } from '../computer'

const names = {
  screen: 'Screen Recording', microphone: 'Microphone', speech: 'Speech Recognition', accessibility: 'Accessibility',
} as const satisfies Record<DevicePermission['id'], MessageKey>

const states = {
  granted: 'Allowed', denied: 'Not allowed', prompt: 'Not asked yet', unknown: 'Unknown', 'not-here': 'Not on this computer',
} as const satisfies Record<DevicePermission['state'], MessageKey>

/** What the computer lets Solum use. Only a look: each one is asked for by the feature that needs it, when it is used first. */
export function DevicePermissions() {
  const { t } = useI18n(), mac = useComputer().system === 'mac'
  const [permissions, setPermissions] = useState<DevicePermission[]>([])
  const alive = useRef(true)
  const look = () => void readDevicePermissions().then(next => { if (alive.current) setPermissions(next) })
  useEffect(() => { alive.current = true; look(); return () => { alive.current = false } }, [])
  return <div className="space-y-3 p-3">
    {permissions.filter(({ id }) => mac || id === 'microphone').map(item => <article key={item.id} className="flex items-center gap-3 py-2 border-b">
      <div className="min-w-0 flex-1"><strong>{t(names[item.id])}</strong><p className="muted">{t(states[item.state])}</p></div>
      {mac && item.settingsUrl ? <a className="btn" href={item.settingsUrl}>{t('Open System Settings')}</a>
        : mac && <span className="muted">{t('System Settings links are for the Mac app.')}</span>}
    </article>)}
    <button type="button" className="btn" onClick={look}>{t('Check again')}</button>
  </div>
}
