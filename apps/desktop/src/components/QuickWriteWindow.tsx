import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { api, apiOf, showWorkspace } from '../api'
import { isImeEvent } from '../commandPalette'
import { packagedDaemonUnavailable, watchManagedDaemon } from '../daemonConnection'
import { initializeI18n, useI18n, type MessageKey } from '../i18n'
import { nativeQuickWrite } from '../nativeQuickWrite'
import { createQuickWrite, type QuickWriteNative, type QuickWritePane } from '../quickWrite'
import { pressed } from '../shortcuts'
import { createVoice } from '../voice'
import { syncSettingsPresentation } from './SettingsModal'
import { errorMessage } from './ui'

/** The window can be loaded for the first press, and then the connection is there a moment later. */
const connected = () => new Promise<void>(resolve => {
  if (!packagedDaemonUnavailable()) { resolve(); return }
  const done = () => { clearTimeout(timer); unwatch(); resolve() }
  const timer = setTimeout(done, 5000), unwatch = watchManagedDaemon(() => { if (!packagedDaemonUnavailable()) done() })
})

/** With the workspace that is open at that press, so an answer about another one is dropped. */
export function connectQuickWrite(native: QuickWriteNative = nativeQuickWrite, voice = createVoice()) {
  let workspace = ''
  const now = () => apiOf(workspace)
  return createQuickWrite(native, {
    async state() { await connected(); const state = await api.quickWriteState(); workspace = state.workspaceKey; showWorkspace(workspace); return state },
    write: (ask, signal) => now().quickWrite(ask, signal), cleanUp: (words, app, signal) => now().cleanUpDictation(words, app, signal), keep: entry => now().keepQuickWrite(entry),
    speech: { checkSpoken: language => now().checkSpoken(language), recognizeSpoken: (language, sound, signal) => now().recognizeSpoken(language, sound, signal) },
  }, voice, () => initializeI18n().getSnapshot().locale, ({ general, appearance }) => syncSettingsPresentation({ general, appearance }))
}

const PANES = { accessibility: 'Open System Settings', microphone: 'Open Microphone settings', speech: 'Open Speech Recognition settings' } as const satisfies Record<QuickWritePane, MessageKey>
const DOES = {
  starting: 'Starting…', listening: 'Listening', ending: 'Turning it into text…', writing: 'Writing…', cleaning: 'Cleaning up the words…', inserting: 'Inserting…',
} as const satisfies Record<string, MessageKey>

/** The preview takes the keyboard while the user may be typing elsewhere, so a key of that is no yes. */
const TYPING_MS = 600

/** The one small window of Quick write. It is hidden while nothing goes on, and has nothing of the last time then. */
export function QuickWriteWindow({ connect = connectQuickWrite }: { connect?: () => ReturnType<typeof createQuickWrite> }) {
  const { t } = useI18n()
  const [quickWrite] = useState(connect)
  const view = useSyncExternalStore(quickWrite.watch, quickWrite.get)
  const { step, action, app, heard, text, written, note, problem, allow, request } = view
  const [draft, setDraft] = useState('')
  const field = useRef<HTMLTextAreaElement>(null), insert = useRef<HTMLButtonElement>(null), since = useRef(0)
  useEffect(() => {
    const wake = () => void quickWrite.wake()
    const key = (event: KeyboardEvent) => { if (!isImeEvent(event) && pressed(event, 'close')) { event.preventDefault(); quickWrite.cancel() } }
    window.addEventListener('solum:quick-write', wake); document.addEventListener('keydown', key)
    // What was pressed before this window was there.
    wake()
    return () => { window.removeEventListener('solum:quick-write', wake); document.removeEventListener('keydown', key); quickWrite.cancel() }
  }, [quickWrite])
  // What was said until something else ended it stands in the field already.
  useEffect(() => { if (step === 'typing') { setDraft(request); field.current?.focus() } else if (step === 'preview') { since.current = Date.now(); insert.current?.focus() } else if (step === 'off') setDraft('') }, [step, request])
  if (step === 'off') return null
  const said = problem === undefined ? '' : typeof problem === 'string' ? t(problem as MessageKey) : errorMessage(problem)
  const send = () => { quickWrite.ask(draft) }
  const used = written?.used
  return <main className="native-quick-ask-window"><section className="quick-ask-panel" aria-label={t('Quick write')}>
    <header className="quick-ask-header"><strong>{t(action === 'dictate' ? 'Dictate' : action === 'type' ? 'Type instead' : 'Write for me')}</strong>{app?.name && <span className="muted">{t('in {app}', { app: app.name })}</span>}</header>
    <div className="flex min-h-0 flex-1 flex-col gap-2 overflow-auto p-3">
      {step in DOES && <p role="status">{t(DOES[step as keyof typeof DOES])}</p>}
      {step === 'listening' && heard && <p aria-hidden="true" className="muted break-words">{heard}</p>}
      {note && <p role={step === 'note' ? 'status' : 'alert'}>{t(note)}</p>}
      {view.permission && <div className="muted" aria-live="polite">
        <strong>{t(view.permission.name)}</strong>
        {view.permission.steps && <p>{t(view.permission.steps)}</p>}
      </div>}
      {said && <p role="alert">{said}</p>}
      {step === 'typing' && <textarea ref={field} className="field" rows={3} aria-label={t('What to write')} placeholder={t('Such as: reply that Thursday works')} maxLength={4000} value={draft} onChange={event => setDraft(event.target.value)}
        onKeyDown={event => { if (!isImeEvent(event) && pressed(event, 'send')) { event.preventDefault(); send() } }}/>}
      {step === 'preview' && <>
        <p className="whitespace-pre-wrap break-words" data-testid="quick-write-text">{text}</p>
        {used && <div className="muted space-y-1">
          <p>{written.place.at === 'here' ? t('Written on this computer. The model got this:') : t('Written by {name}, outside of this computer. It got this:', { name: 'name' in written.place ? written.place.name : written.modelUsed })}</p>
          <ul className="list-disc ps-4">
            {request && <li>{t(action === 'dictate' ? 'What you dictated' : 'What you asked for: {request}', { request })}</li>}
            {used.selection > 0 && <li>{t('What you had selected ({count} characters)', { count: used.selection })}</li>}
            {used.draft > 0 && <li>{t('What is in the field already ({count} characters)', { count: used.draft })}</li>}
            {used.window && <li><details><summary>{t('What the window of {app} shows ({count} characters)', { app: app?.name ?? '', count: used.window.length })}</summary><p className="whitespace-pre-wrap break-words">{used.window}</p></details></li>}
            {used.memory.length > 0 && <li>{t('From your memory: {pages}', { pages: used.memory.map(({ title }) => title).join(', ') })}</li>}
          </ul>
          {used.leftOut > 0 && <p>{t('Left out because of the words that you exclude: {count}', { count: used.leftOut })}</p>}
        </div>}
      </>}
    </div>
    <footer className="flex flex-wrap items-center gap-2 p-3">
      {step === 'typing' && <button type="button" className="btn primary" disabled={!draft.trim()} onClick={send}>{t('Write')}</button>}
      {step === 'preview' && <>
        <button ref={insert} type="button" className="btn primary" onClick={event => { if (event.detail || Date.now() - since.current >= TYPING_MS) quickWrite.insert() }}>{t('Insert')}</button>
        <button type="button" className="btn" onClick={() => void quickWrite.copy()}>{t('Copy')}</button>
        {(written || action !== 'dictate' || said) && <button type="button" className="btn" onClick={() => quickWrite.again()}>{t('Try again')}</button>}
      </>}
      {step === 'failed' && <button type="button" className="btn primary" onClick={() => quickWrite.again()}>{t('Try again')}</button>}
      {allow && <button type="button" className="btn" onClick={() => void quickWrite.allow(allow)}>{t(PANES[allow])}</button>}
      {step !== 'inserting' && <button type="button" className="btn" onClick={() => quickWrite.cancel()}>{t(step === 'preview' ? 'Discard' : step === 'note' ? 'Close' : 'Cancel')}</button>}
      {step !== 'inserting' && <span className="muted">{t('Esc cancels.')}</span>}
    </footer>
  </section></main>
}
