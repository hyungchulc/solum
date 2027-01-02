import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { DesktopRoot } from './DesktopRoot'
import { LastNet } from './components/LastNet'
import './index.css'
import { watchPointer } from './focusRing'
import { initializeTheme } from './theme'

initializeTheme()
watchPointer()

createRoot(document.getElementById('root')!).render(<StrictMode><LastNet><DesktopRoot/></LastNet></StrictMode>)
