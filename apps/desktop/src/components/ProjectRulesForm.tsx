import { useEffect, useRef, useState } from 'react'
import { Download, Upload } from 'lucide-react'
import type { ProjectRules } from '../api'
import { saveFile } from '../desktopFiles'
import { sameRules, together, widens } from '../../../../packages/core/src/profiles/ruleChange'
import { TASK_PROGRAMS } from '../../../../packages/core/src/profiles/taskPrograms'
import { useI18n } from '../i18n'
import { TASK_PROGRAM_NAMES } from '../taskPrograms'
import { useApi } from '../workspace'
import { readFileText } from './LayoutPresetsCard'
import { useFocusOn } from './settingsParts'
import { Disclosure, useAction } from './ui'

/** The same as in projectProfiles.ts. */
const MAX_FILE = 5_000_000

/** What this project adds to the settings. It can only take away, so there is no choice here that lets it do more. */
export function ProjectRulesForm({ id, rules, changed, others = [] }: { id: string; rules: ProjectRules; changed: (rules: ProjectRules) => void; /** The other projects, to copy from. */ others?: readonly { id: string; title: string }[] }) {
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
        <div className="grid grid-cols-2 sm:grid-cols-3 gap-x-3">{TASK_PROGRAMS.map(program => <label key={program} className="flex items-center gap-2"><input type="checkbox" checked={may(program)} onChange={event => programs(program, event.target.checked)}/> {TASK_PROGRAM_NAMES[program]}</label>)}</div></fieldset>
      <p className="muted">{t('This only takes away from what the settings allow. A worker of a Task gets your message and its instructions, and no records or files. It can search the web while Home may.')}</p>
      {error && <p role="alert">{error}</p>}
      <TakeOver id={id} rules={rules} changed={changed} others={others}/>
    </div>
  </Disclosure>
}

/** What a project may use as a file, and that of a file or of another project for this one. What it would change is shown first, and more than now is allowed only with a tick of its own. */
function TakeOver({ id, rules, changed, others }: { id: string; rules: ProjectRules; changed: (rules: ProjectRules) => void; others: readonly { id: string; title: string }[] }) {
  const api = useApi(), { t } = useI18n(), { busy, error, run } = useAction(), focusOn = useFocusOn()
  const [offer, setOffer] = useState<{ from: string; rules: ProjectRules; more?: boolean }>(), [wide, setWide] = useState(false), [note, setNote] = useState('')
  const chooser = useRef<HTMLInputElement>(null), confirm = useRef<HTMLButtonElement>(null), off = !!busy || !!offer
  useEffect(() => confirm.current?.focus(), [offer])
  const show = (next: typeof offer) => { setWide(false); setNote(''); setOffer(next) }
  const close = () => { setOffer(undefined); focusOn(() => chooser.current) }
  const onOff = (on: boolean) => t(on ? 'On' : 'Off'), line = (field: string, on: boolean) => t('{field}: {from} → {to}', { field, from: onOff(!on), to: onOff(on) })
  const lines = (from: ProjectRules, to: ProjectRules) => {
    const may = ({ programs }: ProjectRules, program: string) => !programs || programs.includes(program)
    return [...(from.privateMode === to.privateMode ? [] : [line(t('Private mode'), to.privateMode)]), ...TASK_PROGRAMS.filter(program => may(from, program) !== may(to, program)).map(program => line(TASK_PROGRAM_NAMES[program], may(to, program)))]
  }
  const more = offer && widens(rules, offer.rules), lets = more && (more.privateMode || more.programs.length > 0), narrow = offer && together(rules, offer.rules), next = wide ? offer?.rules : narrow
  const save = (trusted: boolean) => {
    setNote('')
    void run('export', async () => {
      const { content } = await api.projectRulesFile(id), name = `solum-project-settings-${new Date().toLocaleDateString('sv')}.json`
      const saved = await saveFile(api, name, new Blob([content], { type: 'application/json' }), trusted)
      if (saved) setNote(t('{name} should be in your downloads now.', { name: saved }))
    })
  }
  const read = (file?: File) => { if (file) void run('read', async () => {
    try {
      const { name, ...found } = await api.readProjectRules(file.size > MAX_FILE ? '' : await readFileText(file)); show({ from: name, ...found })
    } catch (error) { focusOn(() => chooser.current); throw (error as { status?: number }).status === 400 ? new Error(t('There are no settings of a project in this file that Solum can use.')) : error }
  }) }
  const copy = (from: string) => { if (from) void run('copy', async () => { const { project, rules } = await api.project(from); show({ from: project.title, rules }) }) }
  const take = () => void run('take', async () => {
    try { changed((await api.setProjectRules(id, next!, rules)).rules) } catch (error) {
      // Another window was faster. What it has set is shown, and the user looks again.
      if ((error as { status?: number }).status === 409) { setWide(false); changed((await api.project(id)).rules) }
      throw error
    }
    setNote(t('Taken over')); close()
  })
  return <div className="space-y-2">
    <div className="flex flex-wrap items-center gap-2">
      <button type="button" className="btn" aria-label={t('Export what this project may use')} disabled={off} onClick={event => save(event.nativeEvent.isTrusted)}><Download/>{t('Export')}</button>
      <label className={'btn' + (off ? ' upload-disabled' : '')}><Upload/>{t('Import')}<input ref={chooser} className="sr-only" type="file" accept=".json,application/json" aria-label={t('Import what this project may use')} disabled={off}
        onChange={event => { const file = event.currentTarget.files?.[0]; event.currentTarget.value = ''; read(file) }}/></label>
      {others.length > 0 && <select className="field !w-auto max-w-full" aria-label={t('Copy from another project')} disabled={off} value="" onChange={event => copy(event.target.value)}>
        <option value="">{t('Copy from another project')}</option>{others.map(({ id, title }) => <option key={id} value={id}>{title}</option>)}</select>}
    </div>
    <p className="muted">{t('The file holds this list and the name of the project, and nothing of what is in it.')}</p>
    {offer && <div role="group" aria-label={t('What would change')} className="card !p-3 space-y-2">
      <p className="break-words">{t('What “{name}” may use, for this project. This would change:', { name: offer.from })}</p>
      {lines(rules, next!).length ? <ul>{lines(rules, next!).map(words => <li key={words}>{words}</li>)}</ul> : <p>{t('Nothing would change.')}</p>}
      {lets && <label className="flex items-start gap-2"><input type="checkbox" checked={wide} onChange={event => setWide(event.target.checked)}/>
        <span>{t('Let this project do more than now, too: {what}', { what: lines(narrow!, offer.rules).join(', ') })}</span></label>}
      {offer.more && <p className="muted">{t('The file also has settings that a project cannot have here. They are left out.')}</p>}
      <div className="flex flex-wrap gap-2"><button type="button" className="btn primary" ref={confirm} disabled={!!busy || sameRules(rules, next!)} onClick={take}>{t('Take over')}</button>
        <button type="button" className="btn" disabled={!!busy} onClick={close}>{t('Cancel')}</button></div>
    </div>}
    {note && <p role="status" className="muted">{note}</p>}
    {error && <p role="alert">{error}</p>}
  </div>
}
