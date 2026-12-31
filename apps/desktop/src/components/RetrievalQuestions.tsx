import { useEffect, useState } from 'react'
import { Trash2 } from 'lucide-react'
import type { Bootstrap, RetrievalQuestion } from '../api'
import { useI18n } from '../i18n'
import { modelName } from '../modelChoice'
import { useApi } from '../workspace'
import { pickable } from './EvalCaseForm'
import { errorMessage, StatusPill, stamp, useAction } from './ui'

/** What the search of the memory is asked in each run, who writes it, and which of it was not found. `latest` changes when a run has finished. */
export function RetrievalQuestions({ models, picked, pick, latest }: { models: Bootstrap['models']; picked: string; pick: (modelId: string) => Promise<unknown>; latest?: string }) {
  const api = useApi()
  const { t, locale } = useI18n()
  const [questions, setQuestions] = useState<RetrievalQuestion[]>()
  const [failure, setFailure] = useState('')
  const [deleting, setDeleting] = useState<string>()
  const { busy, error, run } = useAction()
  useEffect(() => {
    let current = true
    api.retrievalQuestions().then(({ questions }) => { if (current) { setQuestions(questions); setFailure('') } }, e => { if (current) setFailure(errorMessage(e)) })
    return () => { current = false }
  }, [api, latest])
  const found = ({ leftOut, rank, askedAt }: RetrievalQuestion) => leftOut === 'changed' ? t('Left out, because its page has changed') : leftOut ? t('Left out, because its page is gone')
    : !askedAt ? t('Not asked yet') : rank ? t('Found at place {place}', { place: rank }) : t('Not found')
  const answers = pickable(models), local = models.find(({ id }) => id === picked)?.kind === 'local'
  return <section className="space-y-3" aria-label={t('Questions for the search')}>
    <h3>{t('Questions for the search')}</h3>
    <label className="block">{t('Who writes the questions')}<select className="field" value={picked} disabled={!!busy} onChange={event => { const { value } = event.target; void run('pick', () => pick(value)) }}>
      <option value="">{t('Nobody. Only your saved cases are asked.')}</option>
      {answers.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
      {picked && !answers.some(({ id }) => id === picked) && <option value={picked}>{modelName(models, picked, t)}</option>}</select></label>
    <p className="muted">{t('The model that you pick gets the text of up to 12 pages of the memory in use, chosen at random, and writes one question for each. It gets another page only in place of one that has changed or is gone. This counts as usage.')}
      {local && ' ' + t('Nothing leaves this computer when it runs.')}</p>
    {(failure || error) && <p role="alert">{failure || error}</p>}
    {questions && !questions.length && <p className="muted">{t('There are no questions yet. They are made when this eval runs.')}</p>}
    <ul className="divide-y divide-[var(--separator)]">{questions?.map(one => <li key={one.id} className="py-3 space-y-2">
      <div className="flex flex-wrap items-start gap-2">
        <StatusPill tone={one.leftOut || !one.askedAt ? 'neutral' : !one.rank ? 'destructive' : one.rank === 1 ? 'success' : 'warning'}>{found(one)}</StatusPill>
        <span className="flex-1 min-w-48 break-words font-medium">{one.question}</span>
        {one.madeBy && <button type="button" className="icon" disabled={!!busy} title={t('Delete')} aria-label={t('Delete {item}', { item: one.question })} onClick={() => setDeleting(one.id)}><Trash2/></button>}
      </div>
      <p className="muted break-words">{[one.path, one.madeBy ? t('Written by {model}', { model: modelName(models, one.madeBy, t) }) : t('From a saved case'), one.otherLanguage && t('In another language than the page'), one.askedAt && stamp(one.askedAt, locale)].filter(Boolean).join(' · ')}</p>
      {deleting === one.id && <div role="group" aria-label={t('Delete {item}', { item: one.question })} className="actions"><button type="button" className="btn" autoFocus onClick={() => setDeleting(undefined)}>{t('Cancel')}</button>
        <button type="button" className="btn danger" disabled={!!busy} onClick={() => void run(one.id, async () => { await api.deleteRetrievalQuestion(one.id); setQuestions(list => list?.filter(({ id }) => id !== one.id)); setDeleting(undefined) })}>{t('Delete')}</button></div>}
    </li>)}</ul>
  </section>
}
