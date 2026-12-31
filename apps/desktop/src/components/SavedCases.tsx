import { useEffect, useState } from 'react'
import { Pencil, ThumbsDown, Trash2 } from 'lucide-react'
import type { AnswerEvalExpectation, Bootstrap, SavedEvalCase } from '../api'
import { useI18n, type MessageKey } from '../i18n'
import { errorText } from '../i18n/said'
import { useApi } from '../workspace'
import { EvalCaseForm, EXPECTS } from './EvalCaseForm'
import { RatedAnswers } from './RatedAnswers'
import { Disclosure, errorMessage, StatusPill, stamp, useAction, type StatusTone } from './ui'

const OUTCOMES: Record<SavedEvalCase['results'][number]['outcome'], { text: MessageKey; tone: StatusTone }> = {
  pass: { text: 'Passed', tone: 'success' }, fail: { text: 'Failed', tone: 'destructive' }, error: { text: 'No answer', tone: 'warning' },
}
const wanted = (expectation: AnswerEvalExpectation, records: Record<string, string>, gone: string) => expectation.kind === 'cites' ? [...expectation.pageIds, ...expectation.recordIds.map(id => records[id] ?? gone)].join(', ') : expectation.kind === 'expected-answer' ? expectation.text : ''

/** The questions that the user has saved from rated answers, and how each of them went. `latest` changes when a run has finished. */
export function SavedCases({ models, latest, openChat }: { models: Bootstrap['models']; latest?: string; openChat?: (chat: string, turn: number) => void }) {
  const api = useApi()
  const { t, locale } = useI18n()
  const [cases, setCases] = useState<SavedEvalCase[]>()
  const [records, setRecords] = useState<Record<string, string>>({})
  const [failure, setFailure] = useState('')
  const [editing, setEditing] = useState<string>()
  const [deleting, setDeleting] = useState<string>()
  const [rated, setRated] = useState(false)
  const { busy, error, run } = useAction()
  useEffect(() => {
    let current = true
    api.evalCases().then(({ cases, records }) => { if (current) { setCases(cases); setRecords(records); setFailure('') } }, e => { if (current) setFailure(errorMessage(e)) })
    return () => { current = false }
  }, [api, latest])
  const nameOf = (id: string) => models.find(model => model.id === id)?.name ?? id
  return <section className="space-y-3" aria-label={t('Your saved cases')}>
    <div className="flex flex-wrap items-center gap-3"><h3 className="me-auto">{t('Your saved cases')}</h3>
      <button type="button" className="btn" onClick={() => setRated(true)}><ThumbsDown/>{t('Answers rated down')}</button></div>
    {(failure || error) && <p role="alert">{failure || error}</p>}
    {cases && !cases.length && <p className="muted">{t('Rate an answer in a chat, and choose to test it again later. The question is then asked again each time this eval runs.')}</p>}
    <ul className="divide-y divide-[var(--separator)]">{cases?.map(one => {
      const [last] = one.results
      return <li key={one.id} className="py-3 space-y-2">
        <div className="flex flex-wrap items-start gap-2">
          <StatusPill tone={last ? OUTCOMES[last.outcome].tone : 'neutral'}>{t(last ? OUTCOMES[last.outcome].text : 'Not run yet')}</StatusPill>
          <span className="flex-1 min-w-48 break-words font-medium">{one.question}</span>
          <button type="button" className="icon" disabled={!!busy} title={t('Edit')} aria-label={t('Change {item}', { item: one.question })} onClick={() => { setEditing(one.id); setDeleting(undefined) }}><Pencil/></button>
          <button type="button" className="icon" disabled={!!busy} title={t('Delete')} aria-label={t('Delete {item}', { item: one.question })} onClick={() => { setDeleting(one.id); setEditing(undefined) }}><Trash2/></button>
        </div>
        <p className="muted break-words">{t(EXPECTS[one.expectation.kind])}{wanted(one.expectation, records, t('A record that is gone')) && `: ${wanted(one.expectation, records, t('A record that is gone'))}`} · {nameOf(one.runWith)}{last && ` · ${stamp(last.at, locale)}`}</p>
        {deleting === one.id && <div role="group" aria-label={t('Delete {item}', { item: one.question })} className="actions"><button type="button" className="btn" autoFocus onClick={() => setDeleting(undefined)}>{t('Cancel')}</button>
          <button type="button" className="btn danger" disabled={!!busy} onClick={() => void run(one.id, async () => { await api.deleteEvalCase(one.id); setCases(list => list?.filter(({ id }) => id !== one.id)); setDeleting(undefined) })}>{t('Delete')}</button></div>}
        {editing === one.id && <EvalCaseForm question={one.question} pages={one.cited.pageIds} records={Object.fromEntries([...one.cited.recordIds, ...(one.expectation.kind === 'cites' ? one.expectation.recordIds : [])].flatMap(id => records[id] ? [[id, records[id]]] : []))} onDevice={one.onDevice} models={models} expectation={one.expectation} runWith={one.runWith} close={() => setEditing(undefined)}
          save={async made => { const { case: changed } = await api.changeEvalCase(one.id, made); setCases(list => list?.map(other => other.id === one.id ? changed : other)); setEditing(undefined) }}/>}
        {!!one.results.length && <Disclosure title={t('Results ({count})', { count: one.results.length })}><ul className="space-y-2">{one.results.map((result, index) => <li key={index}>
          <p className="muted">{t(OUTCOMES[result.outcome].text)} · {nameOf(result.model)} · {stamp(result.at, locale)}</p><p className="whitespace-pre-line break-words">{result.problem ? errorText(result.answer, result.problem, locale) : result.answer}</p></li>)}</ul></Disclosure>}
      </li>
    })}</ul>
    {rated && <RatedAnswers models={models} open={openChat} close={() => setRated(false)}/>}
  </section>
}
