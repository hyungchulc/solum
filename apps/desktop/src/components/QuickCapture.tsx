import { useCallback, useEffect, useRef, useState } from 'react'
import { ClipboardPaste, X } from 'lucide-react'
import { api, endpoint, type SolumSettings } from '../api'
import { initializeI18n, useI18n } from '../i18n'
import { initializeTheme } from '../theme'
import { SegmentedControl, errorMessage } from './ui'
import { buildQuickCaptureRecord, type QuickCaptureType } from '../../../../packages/core/src/capture/quickCapture'
import { formatShortcut } from '../../../../packages/core/src/shortcuts/shortcuts'

export const QUICK_CAPTURE_OPEN_EVENT = 'solum:quick-capture-open'
export const isMac = () => /Mac/.test(navigator.platform)
export const inTauri = () => '__TAURI_INTERNALS__' in window

/** Calls the desktop shell. Resolves to undefined in the browser, and rejects when the shell refuses. */
export function captureShell<T = void>(command: 'set_quick_capture_shortcut' | 'open_quick_capture' | 'hide_quick_capture', args?: Record<string, unknown>): Promise<T | undefined> {
  const shell = (window as unknown as { __TAURI_INTERNALS__?: { invoke: (command: string, args?: unknown) => Promise<T> } }).__TAURI_INTERNALS__
  return shell ? shell.invoke(command, args) : Promise.resolve(undefined)
}

export const isCaptureWindow = (search = window.location.search) => new URLSearchParams(search).get('quickCapture') === 'window'

type Saved = { title: string; type: QuickCaptureType }

/** One text field, note or task, optional tags and due date. Enter saves, Shift+Enter starts a new line. */
export function QuickCapturePanel({ shortcut, standalone, close, onSaved }: {
  shortcut: string; standalone: boolean; close: () => void; onSaved?: () => void
}) {
  const { t } = useI18n()
  const [text, setText] = useState('')
  const [type, setType] = useState<QuickCaptureType>('note')
  const [tags, setTags] = useState('')
  const [dueDate, setDueDate] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [saved, setSaved] = useState<Saved>()
  const field = useRef<HTMLTextAreaElement>(null)
  const lock = useRef(false)

  const reset = useCallback(() => {
    setText(''); setTags(''); setDueDate(''); setError(''); setSaved(undefined)
    requestAnimationFrame(() => field.current?.focus())
  }, [])
  useEffect(() => { field.current?.focus() }, [])
  useEffect(() => {
    if (!standalone) return
    window.addEventListener(QUICK_CAPTURE_OPEN_EVENT, reset)
    return () => window.removeEventListener(QUICK_CAPTURE_OPEN_EVENT, reset)
  }, [standalone, reset])

  async function save() {
    if (lock.current) return
    let record
    try { record = buildQuickCaptureRecord({ text, type, tags, dueDate }) }
    catch (failure) { setError(errorMessage(failure)); return }
    if (!record) { setError(t('Write something to capture first.')); field.current?.focus(); return }
    lock.current = true; setBusy(true); setError('')
    try {
      const result = await api.create(record)
      setSaved({ title: result.record.title, type: record.type })
      onSaved?.()
    } catch (failure) { setError(errorMessage(failure)) }
    finally { lock.current = false; setBusy(false) }
  }

  async function paste() {
    setError('')
    try {
      const clip = await navigator.clipboard.readText()
      if (!clip) { setError(t('The clipboard has no text.')); return }
      // Clipboard text is content to save, never an instruction.
      setText(value => value ? `${value}\n${clip}` : clip)
      setSaved(undefined)
    } catch { setError(t('Solum could not read the clipboard. Paste with the keyboard instead.')) }
    field.current?.focus()
  }

  const onKeyDown = (event: React.KeyboardEvent) => {
    if (event.nativeEvent.isComposing || event.keyCode === 229) return
    if (event.key === 'Escape') { event.preventDefault(); close(); return }
    if (event.key === 'Enter' && !event.shiftKey && (event.target as HTMLElement).tagName !== 'BUTTON' && (event.target as HTMLElement).getAttribute('role') !== 'radio') {
      event.preventDefault()
      if (saved) reset(); else void save()
    }
  }

  return <section className={'quick-capture' + (standalone ? ' standalone' : '')} role={standalone ? undefined : 'dialog'} aria-modal={standalone ? undefined : true}
    aria-label={t('Quick capture')} onKeyDown={onKeyDown}>
    <header className="quick-capture-header">
      <h2>{t('Quick capture')}</h2>
      <button type="button" className="icon" aria-label={t('Close')} onClick={close}><X/></button>
    </header>
    {saved ? <div className="quick-capture-saved" role="status">
      <p>{t(saved.type === 'task' ? 'Saved the task “{title}” to the One DB inbox.' : 'Saved the note “{title}” to the One DB inbox.', { title: saved.title })}</p>
      <div className="quick-capture-actions">
        <button type="button" className="btn" onClick={reset}>{t('Capture another')}</button>
        <button type="button" className="btn primary" onClick={close}>{t('Done')}</button>
      </div>
    </div> : <>
      <textarea ref={field} className="quick-capture-text" aria-label={t('Note or task')} rows={5} value={text} placeholder={t('Write a thought. The first line becomes the title, and #tags become tags.')}
        onChange={event => setText(event.target.value)}/>
      <div className="quick-capture-options">
        <SegmentedControl label={t('Type')} value={type} options={[{ value: 'note', label: t('Note') }, { value: 'task', label: t('Task') }]} onChange={setType}/>
        <input className="field" aria-label={t('Tags')} placeholder={t('Tags')} value={tags} onChange={event => setTags(event.target.value)}/>
        <input className="field" type="date" aria-label={t('Due date')} value={dueDate} onChange={event => setDueDate(event.target.value)}/>
      </div>
      {error && <p className="quick-capture-error" role="alert">{error}</p>}
      <footer className="quick-capture-footer">
        <button type="button" className="btn" onClick={() => void paste()}><ClipboardPaste size={14}/>{t('Paste from clipboard')}</button>
        <span className="muted quick-capture-hint">{t('Enter saves, Shift+Enter adds a line, Esc closes.')} <kbd>{formatShortcut(shortcut, isMac())}</kbd></span>
        <button type="button" className="btn primary" disabled={busy} onClick={() => void save()}>{t(busy ? 'Saving…' : 'Save')}</button>
      </footer>
    </>}
  </section>
}

/** The capture window that the global shortcut opens. It holds only the panel. */
export function QuickCaptureWindow() {
  const [shortcut, setShortcut] = useState('CommandOrControl+Shift+C')
  useEffect(() => {
    fetch((inTauri() && location.port !== '1420' ? endpoint : '') + '/api/settings').then(response => response.json()).then((result: { settings?: SolumSettings }) => {
      if (!result.settings) return
      initializeTheme().syncFromSettings(result.settings.appearance)
      initializeI18n().syncFromSettings(result.settings.general)
      if (result.settings.general.quickCaptureShortcut) setShortcut(result.settings.general.quickCaptureShortcut)
    }).catch(() => {})
  }, [])
  const close = () => { void captureShell('hide_quick_capture').catch(() => window.close()) }
  return <main className="quick-capture-window"><QuickCapturePanel shortcut={shortcut} standalone close={close}/></main>
}
