import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type KeyboardEvent } from 'react'
import { ClipboardPaste, X } from 'lucide-react'
import { WorkspaceGone, type Api } from '../api'
import { useApi } from '../workspace'
import { isImeEvent } from '../commandPalette'
import { isApplePlatform, pressed } from '../shortcuts'
import { useI18n, type MessageKey } from '../i18n'
import { SegmentedControl, errorMessage } from './ui'
import { buildQuickCaptureRecord, type QuickCaptureType } from '../../../../packages/core/src/capture/quickCapture'
import { formatShortcut } from '../../../../packages/core/src/shortcuts/shortcuts'

interface Capture {
  /** The folder of the workspace. The key also changes when a backup is restored in it. */
  folder?: string
  text: string; type: QuickCaptureType; tags: string; dueDate: string
  /** solumd has not answered yet. Until then the text cannot be changed, so nothing is typed that would be lost. */
  saving?: boolean
  /** The paste that is waited for. An answer to any other one comes too late. */
  pasting?: object
  problem?: MessageKey | Error
  saved?: { title: string; type: QuickCaptureType }
}
const EMPTY: Capture = { text: '', type: 'note', tags: '', dueDate: '' }

/**
 * What is written, by the key of the workspace. It outlives the panel, so that closing it, another view or another workspace loses
 * nothing. Only a save or the user lets go of it. What was written before a restore is offered after it, and is saved there only when
 * the user wants that. It is never written to the disk.
 */
export const quickCaptures = (() => {
  const captures = new Map<string, Capture>(), watchers = new Set<() => void>()
  const get = (workspace: string) => captures.get(workspace) ?? EMPTY
  const put = (workspace: string, capture: Capture) => { captures.set(workspace, capture); watchers.forEach(tell => tell()) }
  return {
    get, put,
    /** Not saved in the same folder, before a backup was restored in it. The same object until something changes. */
    before: (folder: string, workspace: string) => {
      for (const [key, capture] of captures) if (key !== workspace && capture.folder === folder && isWritten(capture) && !capture.saving) return key
    },
    drop: (workspace: string) => { captures.delete(workspace); watchers.forEach(tell => tell()) },
    change: (workspace: string, change: Partial<Capture>) => put(workspace, { ...get(workspace), ...change }),
    clear: () => { captures.clear(); watchers.forEach(tell => tell()) },
    watch: (tell: () => void) => { watchers.add(tell); return () => { watchers.delete(tell) } },
  }
})()

const isWritten = ({ text, tags, dueDate }: Capture) => !!(text || tags || dueDate)

/** Saves what is there now. `failed` gets the reason, for when nobody looks at the panel any more. */
async function save(api: Api, workspace: string, saved: () => void, failed: (problem: Error) => void) {
  const now = quickCaptures.get(workspace)
  if (now.saving || now.saved) return
  let record
  try { record = buildQuickCaptureRecord(now) }
  catch (problem) { quickCaptures.change(workspace, { problem: problem as Error }); return }
  if (!record) { quickCaptures.change(workspace, { problem: 'Write something first.' }); return }
  quickCaptures.change(workspace, { saving: true, pasting: undefined, problem: undefined })
  try {
    const { title } = await api.create(record).then(answer => answer.record, problem => {
      // Saved, only that the app had moved on when the answer came.
      if (problem instanceof WorkspaceGone && problem.done) return record
      throw problem
    })
    quickCaptures.put(workspace, { ...EMPTY, type: now.type, saved: { title, type: now.type } })
    saved()
  } catch (problem) {
    quickCaptures.change(workspace, { saving: false, problem: problem as Error })
    failed(problem as Error)
  }
}

/** Reads the clipboard only when the user asks. What it holds is text to save and never an instruction. */
async function paste(workspace: string, folder: string) {
  const pasting = {}
  quickCaptures.change(workspace, { folder, pasting, problem: undefined })
  let clip = '', problem: MessageKey | undefined
  try { clip = await navigator.clipboard.readText(); if (!clip) problem = 'The clipboard has no text.' }
  catch { problem = 'Solum could not read the clipboard. Paste with the keyboard instead.' }
  const { pasting: awaited, text } = quickCaptures.get(workspace)
  if (awaited !== pasting) return
  quickCaptures.change(workspace, { pasting: undefined, problem, ...(clip && { text: text ? text + '\n' + clip : clip }) })
}

/** One text, note or task, tags and a day. `asked` counts how often the user has asked for it, also while it is open. */
export function QuickCapture({ workspace, folder, shortcut, asked, close, onSaved, onFailed }: {
  /** Its key. */
  workspace: string; folder: string; shortcut: string; asked: number; close: () => void; onSaved: () => void; onFailed: (problem: Error) => void
}) {
  const { t } = useI18n()
  const api = useApi()
  const earlier = useSyncExternalStore(quickCaptures.watch, () => quickCaptures.before(folder, workspace))
  const capture = useSyncExternalStore(quickCaptures.watch, () => quickCaptures.get(workspace))
  const { text, type, tags, dueDate, saving = false, problem, saved } = capture
  /** One line the first time this window is used, then never again. */
  const [intro, setIntro] = useState(() => { try { return localStorage.getItem('solum.quickNote.intro') !== '1' } catch { return false } })
  useEffect(() => { if (saved) { setIntro(false); try { localStorage.setItem('solum.quickNote.intro', '1') } catch { /* private or full storage */ } } }, [saved])
  const dialog = useRef<HTMLDialogElement>(null), field = useRef<HTMLTextAreaElement>(null)
  const change = (next: Partial<Capture>) => quickCaptures.change(workspace, { folder, ...next })

  useLayoutEffect(() => {
    const element = dialog.current!
    element.showModal()
    return () => element.close()
  }, [workspace])
  useEffect(() => {
    return () => {
      // What was said has been read, and nobody waits for the clipboard any more. The text stays.
      const now = quickCaptures.get(workspace)
      if (now.saved) quickCaptures.put(workspace, EMPTY)
      else if (now.pasting) quickCaptures.change(workspace, { pasting: undefined })
    }
  }, [workspace])
  useEffect(() => {
    if (quickCaptures.get(workspace).saved) quickCaptures.change(workspace, { saved: undefined })
    field.current?.focus()
  }, [workspace, asked])
  useEffect(() => { if (!saved) field.current?.focus() }, [saved])

  const submit = () => save(api, workspace, onSaved, onFailed)
  /** Beside what is written here already. */
  const takeOver = (key: string) => {
    const old = quickCaptures.get(key)
    quickCaptures.drop(key)
    change(isWritten(capture) ? { text: [text, old.text].filter(Boolean).join('\n'), tags: [tags, old.tags].filter(Boolean).join(' '), dueDate: dueDate || old.dueDate }
      : { text: old.text, type: old.type, tags: old.tags, dueDate: old.dueDate, problem: undefined })
    field.current?.focus()
  }
  const onKeyDown = (event: KeyboardEvent) => {
    if (isImeEvent(event)) return
    // Not for Settings or anything else behind this.
    if (pressed(event, 'close')) { event.preventDefault(); event.stopPropagation(); close(); return }
    if (!pressed(event, 'save') || (event.target as HTMLElement).closest('button')) return
    event.preventDefault()
    if (!event.repeat) void submit()
  }

  return <dialog ref={dialog} className="quick-capture" aria-label={t('Quick note')} onKeyDown={onKeyDown} onCancel={event => { event.preventDefault(); close() }}
    onMouseDown={event => { if (event.target === event.currentTarget) close() }}>
    <div className="quick-capture-body">
      <div className="quick-capture-header"><h2>{t('Quick note')}</h2><button type="button" className="icon" aria-label={t('Close')} onClick={close}><X/></button></div>
      {intro && !saved && <p className="muted">{t('Write something down without leaving your app.')}</p>}
      {saved ? <>
        <p role="status">{t(saved.type === 'task' ? 'Saved the task “{title}” in the inbox of One DB.' : 'Saved the note “{title}” in the inbox of One DB.', { title: saved.title })}</p>
        <footer><button type="button" className="btn" autoFocus onClick={() => change({ saved: undefined })}>{t('Write another')}</button>
          <button type="button" className="btn primary" onClick={close}>{t('Done')}</button></footer>
      </> : <>
        {earlier !== undefined && <div role="group" className="card space-y-2" aria-label={t('Written before the restore')}>
          <p>{t('You wrote this here before a backup was restored, and it is not saved:')}</p>
          <p className="max-h-24 overflow-y-auto whitespace-pre-wrap break-words">{quickCaptures.get(earlier).text}</p>
          <div className="actions"><button type="button" className="btn" disabled={saving} onClick={() => { quickCaptures.drop(earlier); field.current?.focus() }}>{t('Discard')}</button>
            <button type="button" className="btn" disabled={saving} onClick={() => takeOver(earlier)}>{t('Go on with it here')}</button></div>
        </div>}
        <textarea ref={field} className="quick-capture-text" rows={5} readOnly={saving} aria-label={t('Note or task')} value={text}
          placeholder={t('Write down a thought. The first line becomes the title, and #tags become tags.')} onChange={event => change({ text: event.target.value })}/>
        <div className="quick-capture-options">
          <SegmentedControl label={t('Type')} value={type} options={[{ value: 'note', label: t('Note') }, { value: 'task', label: t('Task') }]} onChange={next => { if (!saving) change({ type: next }) }}/>
          <input className="field" readOnly={saving} aria-label={t('Tags')} placeholder={t('Tags')} value={tags} onChange={event => change({ tags: event.target.value })}/>
          <input className="field" type="date" readOnly={saving} aria-label={t('Due date')} value={dueDate} onChange={event => change({ dueDate: event.target.value })}/>
        </div>
        {problem && <p role="alert">{typeof problem === 'string' ? t(problem) : errorMessage(problem)}</p>}
        <p className="muted">{t('Enter saves, Shift+Enter starts a new line. Esc closes this and keeps what you wrote.')} <kbd>{formatShortcut(shortcut, isApplePlatform())}</kbd></p>
        <footer>
          <button type="button" className="btn" disabled={saving} onClick={() => { void paste(workspace, folder); field.current?.focus() }}><ClipboardPaste/>{t('Paste from the clipboard')}</button>
          {isWritten(capture) && <button type="button" className="btn" disabled={saving} onClick={() => { quickCaptures.put(workspace, { ...EMPTY, type }); field.current?.focus() }}>{t('Discard')}</button>}
          <button type="button" className="btn primary" disabled={saving} onClick={() => void submit()}>{t(saving ? 'Saving…' : 'Save')}</button>
        </footer>
      </>}
    </div>
  </dialog>
}
