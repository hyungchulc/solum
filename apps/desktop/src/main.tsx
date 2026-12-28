import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import App from './App'
import { QuickCaptureWindow, isCaptureWindow } from './components/QuickCapture'
import './index.css'
import { initializeTheme } from './theme'

initializeTheme()

createRoot(document.getElementById('root')!).render(<StrictMode>{isCaptureWindow() ? <QuickCaptureWindow /> : <App />}</StrictMode>)
