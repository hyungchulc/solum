import { useEffect, useRef, useState } from 'react'
import { X } from 'lucide-react'
import { isImeEvent } from '../commandPalette'
import { isApplePlatform } from '../shortcuts'
import { useI18n } from '../i18n'
import { formatShortcut, shortcutFromEvent } from '../../../../packages/core/src/shortcuts/shortcuts'

/** Takes the next keys that are pressed together as the shortcut. Escape and Tab leave the one from before. With `onClear` it can also have none. */
export function ShortcutRecorder({ id, label, value, disabled, onSave, onClear }: { id: string; label: string; value: string; disabled?: boolean; onSave: (shortcut: string) => Promise<unknown>; onClear?: () => unknown }) {
  const { t } = useI18n()
  const mac = isApplePlatform()
  const [recording, setRecording] = useState(false)
  const [wrong, setWrong] = useState(false)
  const button = useRef<HTMLButtonElement>(null)
  const shown = value ? formatShortcut(value, mac) : t('Off')

  useEffect(() => {
    if (!recording) return
    const onKey = (event: KeyboardEvent) => {
      if (isImeEvent(event)) return
      // The keys are for here, and not for what they do elsewhere in the app.
      event.stopPropagation()
      if (event.key === 'Tab' && !event.metaKey && !event.ctrlKey && !event.altKey) { setRecording(false); return }
      event.preventDefault()
      if (event.key === 'Escape') { setRecording(false); return }
      if (event.repeat || ['Meta', 'Control', 'Alt', 'Shift', 'AltGraph'].includes(event.key)) return
      const shortcut = shortcutFromEvent(event, mac)
      setWrong(!shortcut)
      if (!shortcut) return
      setRecording(false)
      if (shortcut !== value) void onSave(shortcut)
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [recording, mac, value, onSave])

  return <div className="shortcut-recorder">
    <span className="flex items-center gap-1">
      {onClear && value && !recording && <button type="button" className="icon" disabled={disabled} aria-label={t('Switch off') + ': ' + label} title={t('Switch off')}
        onClick={() => { button.current!.focus(); void onClear() }}><X aria-hidden="true"/></button>}
      <button ref={button} id={id} type="button" className="btn" disabled={disabled} aria-label={label + ': ' + shown} aria-pressed={recording}
        // Safari gives a button no focus when it is clicked, and then it never loses it either.
        onClick={event => { event.currentTarget.focus(); setRecording(!recording); setWrong(false) }} onBlur={() => setRecording(false)}>
        {recording ? t('Press the new shortcut…') : value ? <kbd>{shown}</kbd> : shown}
      </button>
    </span>
    {recording && <span className="muted" role="status">{t(wrong ? 'Hold Command, Control, Alt or Option and press another key.' : 'Esc keeps the shortcut of now.')}</span>}
  </div>
}
