import { useEffect, useRef, useState } from 'react'
import { Undo2 } from 'lucide-react'
import type { ChangeState, RecordField, ToolStep } from '../api'
import { intlLocale, useI18n } from '../i18n'
import { useApi } from '../workspace'
import { fields, useFieldText } from './RecordHistory'
import { dateOf, errorMessage } from './ui'

const DATES = ['startAt', 'endAt', 'dueAt'] as const satisfies readonly RecordField[]
type Similar = NonNullable<NonNullable<ToolStep['change']>['similar']>
type Change = { recordId: string; receiptId: string; title: string; similar?: Similar }
type SimilarRow = { recordId: string; title: string }

/** A change that the assistant or an agent has made. "Undo" is offered only while the record is just as the change left it. What it says comes from the receipt in One DB. */
export function ChangeReceipt({ change, visible = true, onOpenRecord, onUndone }: { change: Change; visible?: boolean; onOpenRecord?: (id: string) => Promise<unknown> | void; onUndone?: () => unknown }) {
  const { recordId, receiptId, title, similar } = change
  const { t, locale } = useI18n(), api = useApi(), text = useFieldText()
  const [now, setNow] = useState<ChangeState>(), [busy, setBusy] = useState(false), [failure, setFailure] = useState('')
  const [similarRows, setSimilarRows] = useState<SimilarRow[]>([])
  const alive = useRef(true)
  // When it cannot be asked, nothing is claimed and nothing is offered.
  const look = () => api.recordChange(recordId, receiptId).then(next => { if (alive.current) setNow(next) }, () => { if (alive.current) setNow(undefined) })
  useEffect(() => {
    alive.current = true
    if (visible) void look()
    return () => { alive.current = false }
  }, [api, recordId, receiptId, visible])
  // issue 903: the new record may look like one that is here already. Only ids and why were kept with the step, so the records are
  // read fresh by id: one that is gone leaves nothing to show. Nothing is merged or dropped because of it.
  const notes = [...(similar?.candidates ?? []), ...(similar?.staysFinished ?? [])], noteKey = notes.map(({ recordId: id }) => id).join(',')
  useEffect(() => {
    if (!visible || !notes.length) { setSimilarRows([]); return }
    let live = true
    api.recordsOf(notes.map(({ recordId: id }) => id)).then(({ records }) => {
      if (!live) return
      const found = new Map(records.map(one => [one.id, one]))
      setSimilarRows(notes.flatMap(({ recordId: id }) => { const one = found.get(id); return one ? [{ recordId: id, title: one.title }] : [] }))
    }, () => { if (live) setSimilarRows([]) })
    return () => { live = false }
  }, [api, visible, noteKey])
  const undo = async () => {
    setBusy(true); setFailure('')
    // solumd compares and writes in one step. When somebody has changed the record meanwhile, it stays, and what differs shows here.
    try { const next = await api.undoRecordChange(recordId, receiptId); if (alive.current) setNow(next); void onUndone?.() } catch (error) {
      if (alive.current) setFailure(errorMessage(error))
      if ((error as { status?: number }).status === 409) await look()
    } finally { if (alive.current) setBusy(false) }
  }
  // With the year and the time, because the model has worked them out from the words of the user.
  const shown = (field: RecordField, value: unknown) => DATES.some(date => date === field) && typeof value === 'string'
    ? dateOf(value).toLocaleString(intlLocale(locale), { dateStyle: 'medium', ...(value.length > 10 && { timeStyle: 'short' }) }) : text(field, value)
  const name = now?.title ?? title, state = now?.state
  const said = state === 'undone' ? t('Undone. “{title}” is as it was before.', { title: name }) : state === 'trash' ? t('The record “{title}” is in the trash.', { title: name })
    : state === 'missing' ? t('The record “{title}” is not in Solum any more.', { title: name }) : state === 'unverified' ? t('Another record is in the place of “{title}” now, or its history no longer has this change. So it cannot be undone.', { title: name }) : ''
  const line = (field: RecordField, from: unknown, to: unknown) => t('{field}: {from} → {to}', { field: t(fields[field]), from: shown(field, from), to: shown(field, to) })
  const what = now?.made === 'edit' ? (Object.keys(now.after ?? {}) as RecordField[]).map(field => line(field, now.before?.[field], now.after?.[field]))
    : ([...DATES, 'repeat'] as const).filter(field => now?.after?.[field]).map(field => `${t(fields[field])}: ${shown(field, now!.after![field])}`)
  return <div className="flex flex-wrap items-center gap-2" role="group" aria-label={t('Change of a record')}>
    {said ? <span role="status" className="muted">{said}</span> : <>
      {onOpenRecord && state ? <button type="button" className="btn min-w-0" onClick={() => void onOpenRecord(recordId)}><span className="truncate">{name}</span></button> : <strong className="min-w-0 break-words">{name}</strong>}
      {what.map(words => <span key={words} className="muted min-w-0 break-words">{words}</span>)}
      {state === 'current' && <button type="button" className="btn" disabled={busy} aria-label={t('Undo: {what}', { what: name })} onClick={() => void undo()}><Undo2/>{t('Undo')}</button>}
      {state === 'changed' && <span className="muted min-w-0 break-words">{t('It was changed or used elsewhere after that, so it cannot be undone here.')} {now?.differs?.map(({ field, left, now: is }) => line(field, left, is)).join(' · ')}</span>}
      {!!similarRows.length && <div className="flex flex-wrap items-center gap-2 basis-full">
        <span className="muted">{t('Maybe the same as a record already here:')}</span>
        {similarRows.map(one => onOpenRecord
          ? <button key={one.recordId} type="button" className="btn min-w-0" aria-label={t('Open: {title}', { title: one.title })} onClick={() => void onOpenRecord(one.recordId)}><span className="truncate">{one.title}</span></button>
          : <strong key={one.recordId} className="min-w-0 break-words">{one.title}</strong>)}
      </div>}
    </>}
    {failure && <p role="alert">{failure}</p>}
  </div>
}

export const ChangeReceipts = ({ steps, visible, onOpenRecord }: { steps?: readonly ToolStep[]; visible?: boolean; onOpenRecord?: (id: string) => Promise<unknown> | void }) =>
  <>{steps?.flatMap(({ change }) => change ? [<ChangeReceipt key={change.receiptId} change={change} visible={visible} onOpenRecord={onOpenRecord}/>] : [])}</>
