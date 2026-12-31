import type { ProjectRules } from '../api'
import { TASK_PROGRAMS } from '../../../../packages/core/src/profiles/taskPrograms'
import { useI18n } from '../i18n'
import { useApi } from '../workspace'
import { Disclosure, useAction } from './ui'

const NAMES = { claude: 'Claude', codex: 'Codex' } as const satisfies Record<typeof TASK_PROGRAMS[number], string>

/** What this project adds to the settings. It can only take away, so there is no choice here that lets it do more. */
export function ProjectRulesForm({ id, rules, changed }: { id: string; rules: ProjectRules; changed: (rules: ProjectRules) => void }) {
  const api = useApi(), { t } = useI18n(), { busy, error, run } = useAction()
  const save = (next: ProjectRules) => void run('rules', async () => changed((await api.setProjectRules(id, next)).rules))
  const may = (program: string) => !rules.programs || rules.programs.includes(program)
  const programs = (program: string, on: boolean) => {
    const next = TASK_PROGRAMS.filter(one => one === program ? on : may(one))
    save({ privateMode: rules.privateMode, ...(next.length < TASK_PROGRAMS.length && { programs: next }) })
  }
  return <Disclosure title={t('What this project may use')}>
    <div className="space-y-2">
      <label className="flex items-start gap-2"><input type="checkbox" checked={rules.privateMode} disabled={!!busy} onChange={event => save({ ...rules, privateMode: event.target.checked })}/>
        <span>{t('Private mode')} <span className="muted block">{t('For its Tasks, and for a message that has the name of the project in it. A message that a model puts here by itself has gone out before that, and is covered from then on.')}</span></span></label>
      <fieldset disabled={!!busy}><legend>{t('Programs that may work on its Tasks')}</legend>
        {TASK_PROGRAMS.map(program => <label key={program} className="flex items-center gap-2"><input type="checkbox" checked={may(program)} onChange={event => programs(program, event.target.checked)}/> {NAMES[program]}</label>)}</fieldset>
      <p className="muted">{t('This only takes away from what the settings allow. A worker of a Task gets your message and its instructions, and no tools, records or files, so there is nothing more to take away.')}</p>
      {error && <p role="alert">{error}</p>}
    </div>
  </Disclosure>
}
