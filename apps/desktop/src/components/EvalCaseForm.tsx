import { useId, useState } from 'react'
import type { AnswerEvalExpectation, Bootstrap, NewEvalCase } from '../api'
import { useI18n, type MessageKey } from '../i18n'
import { isChoosing } from '../../../../packages/core/src/settings/settings'
import { useAction } from './ui'

const LOCAL = 'solum-local'
type Kind = AnswerEvalExpectation['kind']
export const EXPECTS: Record<Kind, MessageKey> = {
  cites: 'It cites these sources', 'says-it-does-not-know': 'It says that it does not know', 'expected-answer': 'It says this',
}

/** Who can answer as Home does. Not Solum Local, and nobody who picks for each message. */
export const pickable = (models: Bootstrap['models']) => models.filter(({ id, available }) => available && id !== LOCAL && !isChoosing(id))

/** What to ask again, what a right answer has to do, and who answers. The same form changes a saved case. */
export function EvalCaseForm({ question, pages, records = {}, onDevice, models, expectation, runWith, save, close }: {
  question: string; pages: string[]; /** The titles of the records that it can go by. */ records?: Record<string, string>; onDevice: boolean; models: Bootstrap['models']; expectation?: AnswerEvalExpectation; runWith?: string
  save: (made: NewEvalCase & { question: string; runWith: string }) => Promise<void>; close: () => void
}) {
  const { t } = useI18n()
  const { busy, error, run } = useAction()
  const name = useId()
  const [asked, setAsked] = useState(question)
  const [kind, setKind] = useState<Kind>(expectation?.kind ?? (pages.length || Object.keys(records).length ? 'cites' : 'expected-answer'))
  // All that a case knows of, also when it goes by some of them only.
  const cites = expectation?.kind === 'cites' ? expectation : undefined
  const known = [...new Set([...pages, ...(cites?.pageIds ?? [])])].map(id => ({ key: 'page ' + id, id, page: true, name: id }))
    .concat([...new Set([...Object.keys(records), ...(cites?.recordIds ?? [])])].map(id => ({ key: 'record ' + id, id, page: false, name: records[id] ?? t('A record that is gone') })))
  const [chosen, setChosen] = useState<string[]>(cites ? [...cites.pageIds.map(id => 'page ' + id), ...cites.recordIds.map(id => 'record ' + id)] : known.slice(0, 1).map(({ key }) => key))
  const idsOf = (page: boolean) => known.filter(one => one.page === page && chosen.includes(one.key)).map(({ id }) => id)
  const [text, setText] = useState(expectation?.kind === 'expected-answer' ? expectation.text : '')
  const kinds = (Object.keys(EXPECTS) as Kind[]).filter(one => one !== 'cites' || known.length)
  const answers = pickable(models).filter(({ kind }) => !onDevice || kind === 'local')
  // The one that gave the answer, where it can be asked again. One that cannot answer any more is for the user to change.
  const [who, setWho] = useState(answers.some(({ id }) => id === runWith) || expectation ? runWith ?? '' : answers[0]?.id ?? '')
  const model = models.find(({ id }) => id === who), leaves = model?.kind !== 'local'
  const ready = !!asked.trim() && !!who && who !== LOCAL && (kind === 'cites' ? !!chosen.length : kind !== 'expected-answer' || !!text.trim())
  return <form className="card space-y-3" aria-label={t('Test this again later…')} onSubmit={event => {
    event.preventDefault()
    if (ready) void run('save', () => save({
      question: asked.trim(), runWith: who,
      expectation: kind === 'cites' ? { kind, recordIds: idsOf(false), pageIds: idsOf(true) } : kind === 'expected-answer' ? { kind, text: text.trim() } : { kind },
    }))
  }}>
    <label className="block">{t('Question')}<textarea className="field" rows={2} maxLength={10_000} required value={asked} onChange={event => setAsked(event.target.value)}/></label>
    <p className="muted">{t('It is asked without the chat before it, so write it so that it stands by itself.')}</p>
    <fieldset className="space-y-2"><legend className="font-medium">{t('A right answer')}</legend>
      {kinds.map(one => <div key={one}><label className="flex items-center gap-2"><input type="radio" name={name} checked={kind === one} onChange={() => setKind(one)}/>{t(EXPECTS[one])}</label>
        {one === kind && one === 'cites' && <div className="ms-6 space-y-1">{known.map(({ key, name }) => <label key={key} className="flex items-center gap-2 wrap-anywhere"><input type="checkbox" checked={chosen.includes(key)}
          onChange={event => setChosen(event.target.checked ? [...chosen, key] : chosen.filter(other => other !== key))}/>{name}</label>)}
          <p className="muted">{t('The answer has to cite each of them, as answers on Home do.')}</p></div>}
        {one === kind && one === 'expected-answer' && <div className="ms-6"><textarea className="field" rows={2} maxLength={20_000} aria-label={t('The right answer')} value={text} onChange={event => setText(event.target.value)}/>
          <p className="muted">{t('Every number in it and most of its words have to be in the answer. Keep it short.')}</p></div>}
      </div>)}
    </fieldset>
    <label className="block">{t('Who answers')}<select className="field" value={who} onChange={event => setWho(event.target.value)}>{answers.map(({ id, name: label }) => <option key={id} value={id}>{label}</option>)}
      {!answers.some(({ id }) => id === who) && <option value={who}>{models.find(({ id }) => id === who)?.name ?? who}</option>}</select></label>
    <p className="muted">{!who || who === LOCAL ? t('Solum Local cannot answer as Home does. Pick an AI for this case.') : leaves ? t('Each run asks {model} as on Home, without saving a chat. It gets the question, your rules and what it looks up in your memory and records, and this counts as usage.', { model: model?.name ?? who }) : t('Nothing leaves this computer when it runs.')}
      {onDevice && ' ' + t('You asked this for this computer only, so it can only be answered here.')}</p>
    {error && <p role="alert">{error}</p>}
    <div className="actions"><button type="button" className="btn" disabled={!!busy} onClick={close}>{t('Cancel')}</button><button className="btn primary" disabled={!!busy || !ready}>{t('Save')}</button></div>
  </form>
}
