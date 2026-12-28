import { useEffect, useState } from 'react'
import { formatShortcut, isValidShortcut, shortcutFromEvent } from '../../../../packages/core/src/shortcuts/shortcuts'
import { useI18n } from '../i18n'
import { isMac } from './QuickCapture'

/** Records the next key press with a modifier and saves it as a shortcut. Esc keeps the current one. */
export function ShortcutRecorder({ id, label, value, onSave }: { id: string; label: string; value: string; onSave: (shortcut: string) => Promise<boolean> }) {
  const { t } = useI18n()
  const mac = isMac()
  const [recording, setRecording] = useState(false)
  const [problem, setProblem] = useState('')

  useEffect(() => {
    if (!recording) return
    const onKey = (event: KeyboardEvent) => {
      // While Korean or another IME composes, the key belongs to the composition.
      if (event.isComposing || event.keyCode === 229) return
      event.preventDefault()
      event.stopPropagation()
      if (event.key === 'Escape') { setRecording(false); setProblem(''); return }
      if (['Meta', 'Control', 'Alt', 'Shift', 'AltGraph'].includes(event.key)) return
      const shortcut = shortcutFromEvent(event, mac)
      if (!shortcut || !isValidShortcut(shortcut)) { setProblem(t('Use Command, Control or Option, with or without Shift.')); return }
      setRecording(false)
      setProblem('')
      if (shortcut !== value) void onSave(shortcut)
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [recording, mac, value, onSave, t])

  return <div className="shortcut-recorder">
    <button id={id} type="button" className={'shortcut-button' + (recording ? ' recording' : '')} aria-label={label}
      aria-pressed={recording} onClick={() => { setRecording(value => !value); setProblem('') }} onBlur={() => setRecording(false)}>
      {recording ? t('Press the new shortcut…') : <kbd>{formatShortcut(value, mac)}</kbd>}
    </button>
    <span className="muted shortcut-hint">{problem || t(recording ? 'Esc keeps the current shortcut.' : 'Click, then press a shortcut.')}</span>
  </div>
}
