import { useState } from 'react'
import { ThumbsDown, ThumbsUp } from 'lucide-react'
import type { Bootstrap, FeedbackRating, FeedbackReason, Rated } from '../api'
import { useI18n, type MessageKey } from '../i18n'
import { useApi } from '../workspace'
import { EvalCaseForm } from './EvalCaseForm'
import { useAction } from './ui'

export const REASONS: Record<FeedbackReason, MessageKey> = {
  wrong: 'It is wrong', 'not-from-my-notes': 'Not from my notes', 'missed-the-point': 'Missed the point', 'too-long': 'Too long', other: 'Something else',
}

/** Under an answer. What the user says stays in One DB, and pressing the same thumb again takes it back. */
export function AnswerRating({ chat, turn, rated, question, pages, onDevice, models, changed }: {
  chat: string; turn: number; rated?: Rated; question: string; pages: string[]; onDevice: boolean; models: Bootstrap['models']; changed: (rated?: Rated) => unknown
}) {
  const api = useApi()
  const { t } = useI18n()
  const { busy, error, run } = useAction()
  /** Rated just now. Later only the thumb tells of it, so that a chat with many ratings stays quiet. */
  const [fresh, setFresh] = useState(false)
  /** What it can go by and who gave the answer, once the user wants to save it. */
  const [saving, setSaving] = useState<{ model?: string; records: Record<string, string> }>()
  const [saved, setSaved] = useState(false)
  const rate = (rating: FeedbackRating, reason?: FeedbackReason) => run('rate', async () => { await changed((await api.rateAnswer(chat, turn, rating, reason)).rated); setFresh(true); setSaved(false) })
  const thumb = (rating: FeedbackRating) => void (rated?.rating === rating ? run('rate', async () => { await api.unrateAnswer(chat, turn); await changed(undefined); setSaving(undefined); setSaved(false) }) : rate(rating))
  return <>
    <div className="answer-thumbs flex" role="group" aria-label={t('Rate this answer')}>
      <button type="button" className="icon" disabled={!!busy} aria-pressed={rated?.rating === 'up'} title={t('Good answer')} aria-label={t('Good answer')} onClick={() => thumb('up')}><ThumbsUp className={rated?.rating === 'up' ? 'text-accent' : undefined}/></button>
      <button type="button" className="icon" disabled={!!busy} aria-pressed={rated?.rating === 'down'} title={t('Bad answer')} aria-label={t('Bad answer')} onClick={() => thumb('down')}><ThumbsDown className={rated?.rating === 'down' ? 'text-accent' : undefined}/></button>
    </div>
    {(rated || error) && <div className="answer-rating space-y-2">
      {rated && <div className="flex flex-wrap items-center gap-1">
        {fresh && rated.rating === 'down' && (Object.keys(REASONS) as FeedbackReason[]).map(reason => <button key={reason} type="button" className="btn" disabled={!!busy} aria-pressed={rated.reason === reason}
          onClick={() => void rate('down', rated.reason === reason ? undefined : reason)}>{rated.reason === reason && '✓ '}{t(REASONS[reason])}</button>)}
        {!saving && <button type="button" className="btn" disabled={!!busy} onClick={() => void run('sources', async () => { setSaving(await api.answerSources(rated.id)); setSaved(false) })}>{t('Test this again later…')}</button>}
      </div>}
      {error && <p role="alert">{error}</p>}
      {saved && <p role="status" className="muted">{t('Saved. It runs with the answer eval, and the result is under Scheduler.')}</p>}
      {rated && saving && <EvalCaseForm question={question} pages={pages} records={saving.records} runWith={saving.model} onDevice={onDevice} models={models} close={() => setSaving(undefined)}
        save={async made => { await api.addEvalCase(rated.id, made); setSaving(undefined); setSaved(true) }}/>}
    </div>}
  </>
}
