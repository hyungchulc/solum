import { languageOfMessage } from '../../../../packages/core/src/languages'
import type { ToolStep } from '../api'
import { translate, useI18n } from '../i18n'

type Told = NonNullable<ToolStep['taskAnswer']>
const by = ({ place, model }: Told['workers'][number]) => place === 'here' ? model.replace(/^ollama\//, '') : place

/** Whose work an answer comes of, and the way to the task that it belongs to. In the language of the answer. */
export function TaskAnswerReceipts({ steps, reply, onOpenRecord }: { steps?: readonly ToolStep[]; reply: string; onOpenRecord?: (id: string) => Promise<unknown> | void }) {
  const app = useI18n(), locale = languageOfMessage(reply, app.locale)
  return <>{(steps ?? []).flatMap(({ taskAnswer: told }) => told ? [<p key={told.runId} className="muted mt-2">
    {told.model && <>{translate(locale, 'Put together from the work of {names}.', { names: [...new Set(told.workers.filter(({ state }) => state === 'done').map(by))].join(', ') })} </>}
    {onOpenRecord && <button type="button" className="underline" onClick={() => void onOpenRecord(told.recordId)}>{translate(locale, 'Open task in One DB')}</button>}
  </p>] : [])}</>
}
