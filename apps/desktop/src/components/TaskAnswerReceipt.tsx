import { EFFORT_NAMES } from '../modelChoice'
import type { ToolStep } from '../api'
import { useI18n, type MessageKey } from '../i18n'

type Told = NonNullable<ToolStep['taskAnswer']>
export function TaskThinking({ value }: { value: Told['thinking'] }) {
  const { t } = useI18n()
  const label = value === 'default' ? 'Provider default' : value === 'unsupported' ? 'Not supported' : value && EFFORT_NAMES[value]
  return <span className="task-thinking">{label ? t('Thinking: {level}', { level: t(label) }) : t('Thinking levels: not stated')}</span>
}
/** Receipts of earlier versions say `unclear` of what had not come back. */
const OUTCOMES = { done: 'Done', failed: 'Failed', interrupted: 'Interrupted', unclear: 'Interrupted', not_run: 'Did not run', cancelled: 'Cancelled' } as const satisfies Record<Told['workers'][number]['state'] | 'unclear', MessageKey>
export const WHY = {
  not_approved: 'No model put the results together, because only the workers were approved.',
  changed: 'No model put the results together, because the settings or the Task changed after the approval.',
  cancelled: 'No model put the results together, because the Task was stopped.',
  budget: 'No model put the results together, because a worker used more than was planned.',
  no_results: 'There was nothing to put together, because no worker returned a result.',
  not_sent: 'No model put the results together, because it could not be asked.',
  no_answer: 'The model was asked to put the results together, but no answer arrived. It is not asked again.',
  interrupted: 'No model put the results together, because Solum was closed or incognito when the workers were done.',
} as const satisfies Record<NonNullable<Told['why']>, MessageKey>

/** Who gave what, as Solum has it in its receipts. The text of the answer says it too, but that is the word of a model. */
export function TaskAnswerReceipts({ steps, onOpenRecord }: { steps?: readonly ToolStep[]; onOpenRecord?: (id: string) => Promise<unknown> | void }) {
  const { t } = useI18n()
  return <>{(steps ?? []).flatMap(({ taskAnswer: told }) => told ? [<section key={told.runId} className="task-receipt" aria-label={t('Results of the Task')}>
    <strong className="break-words">{told.title}</strong>
    <p className="muted">{told.model ? t('Put together from the results of the workers by {model}. It has not checked them.', { model: told.model }) : told.why ? t(WHY[told.why]) : t('Results of the Task')} {told.model && told.thinking && <TaskThinking value={told.thinking}/>}</p>
    <ol className="task-receipt-workers">{told.workers.map((worker, index) => <li key={index}><strong>{index + 1}. {worker.role}</strong> <span className="muted">{worker.place} ({worker.model}) · {t(OUTCOMES[worker.state])}</span> <TaskThinking value={worker.thinking}/></li>)}</ol>
    {onOpenRecord && <div className="actions"><button type="button" className="btn" onClick={() => void onOpenRecord(told.recordId)}>{t('Open task in One DB')}</button></div>}
  </section>] : [])}</>
}
