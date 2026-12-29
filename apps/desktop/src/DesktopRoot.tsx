import App from './App'
import { NativeQuickCaptureWindow } from './components/NativeQuickCaptureWindow'
import { PackagedConnectionUnavailable } from './components/PackagedConnectionUnavailable'
import { packagedDaemonUnavailable } from './daemonConnection'
import { isNativeCaptureWindow } from './nativeQuickCapture'

export function DesktopRoot() {
  if (packagedDaemonUnavailable()) return <PackagedConnectionUnavailable/>
  return isNativeCaptureWindow() ? <NativeQuickCaptureWindow/> : <App/>
}
