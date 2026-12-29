import { useEffect } from 'react'
import App from './App'
import { NativeQuickCaptureWindow } from './components/NativeQuickCaptureWindow'
import { PackagedConnectionUnavailable } from './components/PackagedConnectionUnavailable'
import { packagedDaemonUnavailable } from './daemonConnection'
import { useI18n } from './i18n'
import { isNativeQuickCapture, isNativeCaptureWindow } from './nativeQuickCapture'
import { publishTrayLabels, trayLabels } from './nativeTray'

export function DesktopRoot() {
  const { t, locale } = useI18n()
  useEffect(() => {
    if (!isNativeQuickCapture()) return
    void publishTrayLabels(trayLabels(key => t(key))).catch(() => {})
  }, [locale, t])
  if (packagedDaemonUnavailable()) return <PackagedConnectionUnavailable/>
  return isNativeCaptureWindow() ? <NativeQuickCaptureWindow/> : <App/>
}
