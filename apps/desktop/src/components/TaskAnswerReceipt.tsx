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

/** Who gave what, as Solum has it in its receipts. */
export function TaskAnswerReceipts({ steps, onOpenRecord }: { steps?: readonly ToolStep[]; onOpenRecord?: (id: string) => Promise<unknown> | void }) {
  const { t } = useI18n()
  return <>{(steps ?? []).flatMap(({ taskAnswer: told }) => told ? [<section key={told.runId} className="task-receipt" aria-label={t('Results of the Task')}>
    <strong className="break-words">{told.title}</strong>
    <p className="muted">{told.model ? t('Put together from the results of the workers by {model}. It has not checked them.', { model: told.model }) : t('Results of the Task')} {told.model && told.thinking && <TaskThinking value={told.thinking}/>}</p>
    <ol className="task-receipt-workers">{told.workers.map((worker, index) => <li key={index}><strong>{index + 1}. {worker.role}</strong> <span className="muted">{worker.place} ({worker.model}) · {t(OUTCOMES[worker.state])}</span> <TaskThinking value={worker.thinking}/></li>)}</ol>
    {onOpenRecord && <div className="actions"><button type="button" className="btn" onClick={() => void onOpenRecord(told.recordId)}>{t('Open task in One DB')}</button></div>}
  </section>] : [])}</>
}
