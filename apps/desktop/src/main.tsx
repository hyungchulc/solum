import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import App from './App'
import { NativeQuickCaptureWindow } from './components/NativeQuickCaptureWindow'
import { isNativeCaptureWindow } from './nativeQuickCapture'
import './index.css'
import { initializeTheme } from './theme'

initializeTheme()

createRoot(document.getElementById('root')!).render(<StrictMode>{isNativeCaptureWindow() ? <NativeQuickCaptureWindow/> : <App/>}</StrictMode>)
