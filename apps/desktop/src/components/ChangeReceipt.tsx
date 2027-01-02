import { Fragment, useEffect, useRef, useState } from 'react'
import type { ChangeState, RecordField, RecordType, ToolStep } from '../api'
import { intlLocale, useI18n } from '../i18n'
import { useApi } from '../workspace'
import { fields, useFieldText } from './RecordHistory'
import { DoneCard } from './DoneCard'
import { dateOf, errorMessage, recordTypes } from './ui'

const DATES = ['startAt', 'endAt', 'dueAt'] as const satisfies readonly RecordField[]
type Step = NonNullable<ToolStep['change']>
type Change = Pick<Step, 'recordId' | 'receiptId' | 'title' | 'kept' | 'similar'> & { type?: RecordType }
type SimilarRow = { recordId: string; title: string }

/** A change that the assistant or an agent has made. "Undo" is offered only while the record is just as the change left it. What it says comes from the receipt in One DB. */
export function ChangeReceipt({ change, visible = true, onOpenRecord, onUndone }: { change: Change; visible?: boolean; onOpenRecord?: (id: string) => Promise<unknown> | void; onUndone?: () => unknown }) {
  const { recordId, receiptId, title, type, kept, similar } = change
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
  /** With the weekday and the time, because the model has worked them out from the words of the user. The year only where it is another one. */
  const time = (from: unknown, to?: unknown) => {
    if (typeof from !== 'string') return text('startAt', from)
    const start = dateOf(from), end = typeof to === 'string' ? dateOf(to) : start
    const format = new Intl.DateTimeFormat(intlLocale(locale), { weekday: 'short', month: 'short', day: 'numeric', ...(start.getFullYear() !== new Date().getFullYear() && { year: 'numeric' }), ...(from.length > 10 && { hour: 'numeric', minute: '2-digit' }) })
    // A line never breaks inside of a time.
    return (end > start ? format.formatRange(start, end) : format.format(start)).replace(/\s/g, '\u00a0')
  }
  const shown = (field: RecordField, value: unknown) => DATES.some(date => date === field) ? time(value) : text(field, value)
  const line = (field: RecordField, from: unknown, to: unknown) => t('{field}: {from} → {to}', { field: t(fields[field]), from: shown(field, from), to: shown(field, to) })
  const name = now?.title ?? title, state = now?.state, kind = now?.type ?? type
  const over = state === 'undone' ? t('Undone. It is as it was before.') : state === 'trash' ? t('It is in the trash.') : state === 'missing' ? t('It is not in Solum any more.')
    : state === 'unverified' ? t('Its history no longer has this change, so it cannot be undone.') : ''
  const { before, after = {} } = now ?? {}, edit = now?.made === 'edit', changed = Object.keys(after) as RecordField[]
  /** The time of a record is one thing, also when it has a beginning and an end. */
  const whens = ([['startAt', 'endAt'], ['dueAt']] as const).filter(([from]) => edit ? changed.includes(from) : after[from])
    .map(([from, to]) => { const is = time(after[from], to && after[to]); return edit ? `${time(before?.[from], to && before?.[to])} → ${is}` : is })
  const facts = [kind && t(recordTypes[kind]), edit && 'status' in after && `${text('status', before?.status)} → ${text('status', after.status)}`, ...whens, !edit && !!after.repeat && text('repeat', after.repeat)].filter(Boolean).join(' · ')
  // What the line above says, and the notes where they are named below.
  const told: RecordField[] = ['status', 'dueAt', 'startAt', ...(changed.includes('startAt') ? ['endAt'] as const : []), ...(kept ? ['body'] as const : [])], others = edit ? changed.filter(field => !told.includes(field)) : []
  return <DoneCard label={t('Change of a record')} title={name} line={over || facts} over={!!over} open={onOpenRecord && (state === 'current' || state === 'changed' || state === 'undone') ? () => void onOpenRecord(recordId) : undefined}
    undo={state === 'current' ? { busy, run: () => void undo() } : undefined} failure={failure}>{!over && <>
      {others.map(field => <p key={field} className="muted">{line(field, before?.[field], after[field])}</p>)}
      {kept && <p className="muted">{t('Kept in its notes: “{words}”', { words: kept })}</p>}
      {state === 'changed' && <p className="muted">{t('It was changed or used elsewhere after that, so it cannot be undone here.')} {now?.differs?.map(({ field, left, now: is }) => line(field, left, is)).join(' · ')}</p>}
      {!!similarRows.length && <p className="muted">{t('Maybe the same as a record already here:')} {similarRows.map((one, index) => <Fragment key={one.recordId}>{!!index && ' · '}{onOpenRecord
        ? <button type="button" className="done-card-link" aria-label={t('Open: {title}', { title: one.title })} onClick={() => void onOpenRecord(one.recordId)}>{one.title}</button> : <span className="text-primary">{one.title}</span>}</Fragment>)}</p>}
    </>}</DoneCard>
}

export const ChangeReceipts = ({ steps, visible, onOpenRecord }: { steps?: readonly ToolStep[]; visible?: boolean; onOpenRecord?: (id: string) => Promise<unknown> | void }) =>
  <>{steps?.flatMap(({ change }) => change ? [<ChangeReceipt key={change.receiptId} change={change} visible={visible} onOpenRecord={onOpenRecord}/>] : [])}</>
