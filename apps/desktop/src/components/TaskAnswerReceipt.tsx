import type { ToolStep } from '../api'
import { useI18n } from '../i18n'

type Told = NonNullable<ToolStep['taskAnswer']>
const by = ({ place, model }: Told['workers'][number]) => place === 'here' ? model.replace(/^ollama\//, '') : place

/** Whose work an answer comes of, and the way to the task that it belongs to. */
export function TaskAnswerReceipts({ steps, onOpenRecord }: { steps?: readonly ToolStep[]; onOpenRecord?: (id: string) => Promise<unknown> | void }) {
  const { t } = useI18n()
  return <>{(steps ?? []).flatMap(({ taskAnswer: told }) => told ? [<p key={told.runId} className="muted">
    {told.model && <>{t('Put together from the work of {names}.', { names: [...new Set(told.workers.filter(({ state }) => state === 'done').map(by))].join(', ') })} </>}
    {onOpenRecord && <button type="button" className="underline" onClick={() => void onOpenRecord(told.recordId)}>{t('Open task in One DB')}</button>}
  </p>] : [])}</>
}
