import { useState } from 'react'
import { isImeEvent } from '../commandPalette'
import { useI18n } from '../i18n'
import { dialogPart } from './Part'
import { Modal } from './ui'

/** The small form behind "Rename" in a right-click menu: a record, a meeting or a memory page's heading. */
export const RenameDialog = dialogPart(function RenameDialog({ heading, label, initial, busy = false, error = '', close, save }: {
  /** What the dialog is called, such as "Rename". */
  heading: string
  /** What the field is, such as "Title". */
  label: string
  initial: string
  busy?: boolean
  error?: string
  close: () => void
  save: (name: string) => void
}) {
  const { t } = useI18n()
  const [name, setName] = useState(initial), trimmed = name.trim()
  return <Modal title={heading} close={close} busy={busy}>
    <form className="space-y-4" onSubmit={event => { event.preventDefault(); if (trimmed && !busy) save(trimmed) }}>
      <label>{label}<input autoFocus className="field" value={name} maxLength={200} onChange={event => setName(event.target.value)}
        onKeyDown={event => { if (event.key === 'Enter' && isImeEvent(event)) event.preventDefault() }}/></label>
      {error && <p role="alert">{error}</p>}
      <div className="actions">
        <button type="button" className="btn" disabled={busy} onClick={close}>{t('Cancel')}</button>
        <button type="submit" className="btn primary" disabled={busy || !trimmed}>{t('Save')}</button>
      </div>
    </form>
  </Modal>
})
