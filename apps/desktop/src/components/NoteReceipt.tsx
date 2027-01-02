import { useEffect, useRef, useState } from 'react'
import type { SavedNoteState, ToolStep } from '../api'
import { useI18n } from '../i18n'
import { useApi } from '../workspace'
import { DoneCard } from './DoneCard'
import { errorMessage } from './ui'

/** A note that a message in the chat has saved. "Undo" moves it to the trash, and is not offered any more once somebody has worked on it. */
function NoteReceipt({ note: { recordId, title, receiptId }, visible, onOpenRecord }: { note: NonNullable<ToolStep['savedNote']>; visible: boolean; onOpenRecord?: (id: string) => Promise<unknown> | void }) {
  const { t } = useI18n(), api = useApi()
  const [state, setState] = useState<'unknown' | SavedNoteState['state']>('unknown')
  const [now, setNow] = useState(title)
  const [busy, setBusy] = useState(false), [failure, setFailure] = useState('')
  const alive = useRef(true)
  const show = (next: SavedNoteState) => { if (!alive.current) return; setState(next.state); if (next.title) setNow(next.title) }
  // When it cannot be asked, nothing is claimed and nothing is offered.
  const look = () => api.savedNote(recordId,receiptId).then(show).catch(() => { if (alive.current) setState('unknown') })
  useEffect(() => {
    alive.current = true
    if (visible) void look()
    return () => { alive.current = false }
  }, [api, recordId, receiptId, visible])
  const undo = async () => {
    setBusy(true); setFailure('')
    // solumd compares and moves in one step. When somebody has changed the note meanwhile, it stays, and what it is now shows here.
    try { show(await api.undoSavedNote(recordId,receiptId)) } catch (error) {
      if (alive.current) setFailure(errorMessage(error))
      if ((error as { status?: number }).status === 409) await look()
    } finally { if (alive.current) setBusy(false) }
  }
  const over = state === 'trash' || state === 'missing'
  return <DoneCard label={t('Saved note')} title={now} line={t(state === 'trash' ? 'It is in the trash.' : state === 'missing' ? 'It is not in Solum any more.' : 'Note')} over={over}
    open={onOpenRecord && !over && state !== 'unknown' ? () => void onOpenRecord(recordId) : undefined} undo={state === 'new' ? { busy, run: () => void undo() } : undefined} failure={failure}/>
}

export const NoteReceipts = ({ steps, visible = true, onOpenRecord }: { steps?: readonly ToolStep[]; visible?: boolean; onOpenRecord?: (id: string) => Promise<unknown> | void }) =>
  <>{steps?.flatMap(({ savedNote }) => savedNote ? [<NoteReceipt key={savedNote.receiptId} note={savedNote} visible={visible} onOpenRecord={onOpenRecord}/>] : [])}</>
