import { useEffect, useRef, useSyncExternalStore } from 'react'
import { WifiOff } from 'lucide-react'
import { useI18n } from '../i18n'
import { useApi } from '../workspace'

const subscribe = (onChange: () => void) => {
  window.addEventListener('online', onChange)
  window.addEventListener('offline', onChange)
  return () => { window.removeEventListener('online', onChange); window.removeEventListener('offline', onChange) }
}
const snapshot = () => (typeof navigator === 'undefined' ? true : navigator.onLine !== false)

/** Whether this computer says it has a network connection now. */
export function useOnline(): boolean {
  return useSyncExternalStore(subscribe, snapshot, () => true)
}

/** A small notice shown when offline: what keeps working here, and what needs a connection. */
export function OfflineNotice() {
  const online = useOnline()
  const { t } = useI18n()
  const api = useApi(), wasOnline = useRef(online)
  // Only a hint, so that what waits is tried sooner. solumd sees for itself what it can reach.
  useEffect(() => {
    if (online && !wasOnline.current) void api.cameOnline().catch(() => {})
    wasOnline.current = online
  }, [api, online])
  if (online) return null
  return <div className="refresh-notice offline-notice" role="status">
    <WifiOff size={16} aria-hidden="true"/><span><strong>{t('Offline')}</strong> — {t('Local models, memory, records and notes keep working; network models and web search need a connection.')}</span>
  </div>
}
