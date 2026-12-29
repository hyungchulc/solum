import { useEffect, useRef, useState } from 'react'
import { Undo2 } from 'lucide-react'
import type { ToolStep } from '../api'
import { useI18n } from '../i18n'
import { useApi } from '../workspace'
import { errorMessage } from './ui'

/** A note that a message in the chat has saved. "Undo" moves it to the trash, and is not offered any more once somebody has worked on it. */
function NoteReceipt({ note: { recordId, title }, visible, onOpenRecord }: { note: NonNullable<ToolStep['savedNote']>; visible: boolean; onOpenRecord?: (id: string) => Promise<unknown> | void }) {
  const { t } = useI18n(), api = useApi()
  const [state, setState] = useState<'unknown' | 'new' | 'changed' | 'gone'>('unknown')
  const [now, setNow] = useState(title)
  const [busy, setBusy] = useState(false), [failure, setFailure] = useState('')
  const alive = useRef(true)
  useEffect(() => {
    alive.current = true
    if (visible) api.recordsOf([recordId]).then(({ records: [record] }) => {
      if (!alive.current) return
      setState(!record ? 'gone' : record.updatedAt === record.createdAt ? 'new' : 'changed')
      if (record) setNow(record.title)
    }).catch(() => undefined)
    return () => { alive.current = false }
  }, [api, recordId, visible])
  const undo = async () => {
    setBusy(true); setFailure('')
    try { await api.remove(recordId); if (alive.current) setState('gone') } catch (error) { if (alive.current) setFailure(errorMessage(error)) } finally { if (alive.current) setBusy(false) }
  }
  return <div className="flex flex-wrap items-center gap-2" role="group" aria-label={t('Saved note')}>
    {state === 'gone' ? <span role="status" className="muted">{t('“{title}” is in the trash.', { title: now })}</span> : <>
      {onOpenRecord ? <button type="button" className="btn min-w-0" onClick={() => void onOpenRecord(recordId)}><span className="truncate">{now}</span></button> : <strong className="min-w-0 break-words">{now}</strong>}
      {state === 'new' && <button type="button" className="btn" disabled={busy} onClick={() => void undo()}><Undo2/>{t('Undo')}</button>}
    </>}
    {failure && <p role="alert">{failure}</p>}
  </div>
}

export const NoteReceipts = ({ steps, visible = true, onOpenRecord }: { steps?: readonly ToolStep[]; visible?: boolean; onOpenRecord?: (id: string) => Promise<unknown> | void }) =>
  <>{steps?.flatMap(({ savedNote }) => savedNote ? [<NoteReceipt key={savedNote.recordId} note={savedNote} visible={visible} onOpenRecord={onOpenRecord}/>] : [])}</>
