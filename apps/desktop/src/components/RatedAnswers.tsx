import { useEffect, useState } from 'react'
import { Download } from 'lucide-react'
import type { Bootstrap, RatedAnswer } from '../api'
import { useI18n } from '../i18n'
import { saveFile } from '../desktopFiles'
import { useApi } from '../workspace'
import { REASONS } from './AnswerRating'
import { Markdown } from './Markdown'
import { RulesUsed } from './RulesUsed'
import { dialogPart } from './Part'
import { modelName } from '../modelChoice'
import { Disclosure, errorMessage, Modal, stamp, useAction } from './ui'

/** The answers that the user did not like, with what they were made from, so that it shows whether the model, the rules or the memory was at fault. */
export const RatedAnswers = dialogPart(function RatedAnswers({ models, open, close }: { models: Bootstrap['models']; /** Shows the chat at this turn. Not where no chat can be opened. */ open?: (chat: string, turn: number) => void; close: () => void }) {
  const api = useApi()
  const { t, locale } = useI18n()
  const [answers, setAnswers] = useState<RatedAnswer[]>()
  const [failure, setFailure] = useState('')
  const [note, setNote] = useState('')
  const { busy, error, run } = useAction()
  useEffect(() => {
    let current = true
    api.ratedAnswers('down').then(({ answers }) => { if (current) setAnswers(answers) }, e => { if (current) setFailure(errorMessage(e)) })
    return () => { current = false }
  }, [api])
  const save = (trusted: boolean) => run('export', async () => {
    const { jsonl = '', download } = await api.exportRated(answers!.map(({ id }) => id)), name = `solum-rated-answers-${new Date().toLocaleDateString('sv')}.jsonl`
    const saved = await saveFile(api, name, download ?? new Blob([jsonl], { type: 'application/x-ndjson;charset=utf-8' }), trusted)
    setNote(saved ? t('{name} should be in your downloads now.', { name: saved }) : '')
  })
  return <Modal title={t('Answers rated down')} close={close}><div className="space-y-4">
    {(failure || error) && <p role="alert">{failure || error}</p>}
    {!answers ? !failure && <p role="status">{t('Loading…')}</p> : !answers.length ? <p className="muted">{t('Answers that you give a thumbs down in a chat are listed here.')}</p> : <>
      <ul className="space-y-3">{answers.map(answer => <li key={answer.id} className="card space-y-2">
        <p className="muted">{[modelName(models, answer.model, t), stamp(answer.updatedAt, locale), answer.reason && t(REASONS[answer.reason])].filter(Boolean).join(' · ')}</p>
        <p className="font-medium break-words">{answer.question}</p>
        <Disclosure title={t('Answer')}><Markdown text={answer.answer}/></Disclosure>
        {!!answer.pages.length && <Disclosure title={t('Memory pages ({count})', { count: answer.pages.length })}><ul>{answer.pages.map(page => <li key={page} className="break-all">{page}</li>)}</ul></Disclosure>}
        {!!answer.context.length && <Disclosure title={t('Context ({count})', { count: answer.context.length })}>{answer.context.map((text, index) => <p key={index} className="mt-2 break-words">{text}</p>)}</Disclosure>}
        {!!answer.rules?.length && <RulesUsed ids={answer.rules} models={models}/>}
        {open && <button type="button" className="btn" onClick={() => { close(); open(answer.conversationId, answer.turnId) }}>{t('Open the chat “{title}”', { title: answer.chat })}</button>}
      </li>)}</ul>
      <div className="space-y-1"><button type="button" className="btn" disabled={!!busy} onClick={event => void save(event.isTrusted)}><Download/>{t('Save as JSONL for other tools')}</button>
        <p className="muted">{t('Model, tokens, reason and rules of each, with the names of OpenTelemetry. The words of questions and answers are in it only while “Keep the exact words, too” is on in Settings, Privacy & Security.')}</p></div>
    </>}
    <p role="status">{note}</p>
  </div></Modal>
})
