import { useId, useState } from 'react'
import type { AnswerEvalExpectation, Bootstrap, NewEvalCase } from '../api'
import { useI18n, type MessageKey } from '../i18n'
import { isChoosing } from '../../../../packages/core/src/settings/settings'
import { useAction } from './ui'

const LOCAL = 'solum-local'
type Kind = AnswerEvalExpectation['kind']
export const EXPECTS: Record<Kind, MessageKey> = {
  cites: 'It goes by these pages', 'says-it-does-not-know': 'It says that it does not know', 'expected-answer': 'It says this',
}

/** What to ask again, what a right answer has to do, and who answers. The same form changes a saved case. */
export function EvalCaseForm({ question, pages, onDevice, models, expectation, runWith = LOCAL, save, close }: {
  question: string; pages: string[]; onDevice: boolean; models: Bootstrap['models']; expectation?: AnswerEvalExpectation; runWith?: string
  save: (made: NewEvalCase & { question: string; runWith: string }) => Promise<void>; close: () => void
}) {
  const { t } = useI18n()
  const { busy, error, run } = useAction()
  const name = useId()
  const [asked, setAsked] = useState(question)
  const [kind, setKind] = useState<Kind>(expectation?.kind ?? (pages.length ? 'cites' : 'expected-answer'))
  // All that a case knows of, also when it goes by some of them only.
  const known = [...new Set([...pages, ...(expectation?.kind === 'cites' ? expectation.pageIds : [])])]
  const [chosen, setChosen] = useState<string[]>(expectation?.kind === 'cites' ? expectation.pageIds : known.slice(0, 1))
  const [text, setText] = useState(expectation?.kind === 'expected-answer' ? expectation.text : '')
  const [who, setWho] = useState(runWith)
  const kinds = (Object.keys(EXPECTS) as Kind[]).filter(one => one !== 'cites' || known.length)
  const answers = models.filter(model => model.id === who || (model.available && !isChoosing(model.id) && (!onDevice || model.kind === 'builtin' || model.kind === 'local')))
  const model = models.find(({ id }) => id === who), leaves = who !== LOCAL && model?.kind !== 'local'
  const ready = !!asked.trim() && (kind === 'cites' ? !!chosen.length : kind !== 'expected-answer' || !!text.trim())
  return <form className="card space-y-3" aria-label={t('Test this again later…')} onSubmit={event => {
    event.preventDefault()
    if (ready) void run('save', () => save({
      question: asked.trim(), runWith: who,
      expectation: kind === 'cites' ? { kind, recordIds: [], pageIds: chosen } : kind === 'expected-answer' ? { kind, text: text.trim() } : { kind },
    }))
  }}>
    <label className="block">{t('Question')}<textarea className="field" rows={2} maxLength={10_000} required value={asked} onChange={event => setAsked(event.target.value)}/></label>
    <p className="muted">{t('It is asked without the chat before it, so write it so that it stands by itself.')}</p>
    <fieldset className="space-y-2"><legend className="font-medium">{t('A right answer')}</legend>
      {kinds.map(one => <div key={one}><label className="flex items-center gap-2"><input type="radio" name={name} checked={kind === one} onChange={() => setKind(one)}/>{t(EXPECTS[one])}</label>
        {one === kind && one === 'cites' && <div className="ms-6 space-y-1">{known.map(page => <label key={page} className="flex items-center gap-2 break-all"><input type="checkbox" checked={chosen.includes(page)}
          onChange={event => setChosen(event.target.checked ? [...chosen, page] : chosen.filter(other => other !== page))}/>{page}</label>)}
          <p className="muted">{t('Each page has to be found for the question, and the answer has to have words of it.')}</p></div>}
        {one === kind && one === 'expected-answer' && <div className="ms-6"><textarea className="field" rows={2} maxLength={20_000} aria-label={t('The right answer')} value={text} onChange={event => setText(event.target.value)}/>
          <p className="muted">{t('Every number in it and most of its words have to be in the answer. Keep it short.')}</p></div>}
      </div>)}
    </fieldset>
    <label className="block">{t('Who answers')}<select className="field" value={who} onChange={event => setWho(event.target.value)}>{answers.map(({ id, name: label }) => <option key={id} value={id}>{label}</option>)}
      {!answers.some(({ id }) => id === who) && <option value={who}>{who}</option>}</select></label>
    <p className="muted">{leaves ? t('Each run sends the question, your rules and the memory pages that fit to {model}, and counts as usage.', { model: model?.name ?? who }) : t('Nothing leaves this computer when it runs.')}
      {onDevice && ' ' + t('You asked this for this computer only, so it can only be answered here.')}</p>
    {error && <p role="alert">{error}</p>}
    <div className="actions"><button type="button" className="btn" disabled={!!busy} onClick={close}>{t('Cancel')}</button><button className="btn primary" disabled={!!busy || !ready}>{t('Save')}</button></div>
  </form>
}
