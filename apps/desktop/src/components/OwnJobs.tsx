import { useCallback, useEffect, useRef, useState } from 'react'
import { History, Pencil, Play, Plus, Square, Trash2 } from 'lucide-react'
import { isChoosing } from '../../../../packages/core/src/settings/settings'
import { RUN_TEXTS } from '../../../../packages/core/src/texts'
import type { Bootstrap, OwnJob, OwnJobPreview, OwnJobSettings, SchedulerJob, SchedulerRunRecord, ToolStep } from '../api'
import { intlLocale, useI18n, type SupportedLocale } from '../i18n'
import { saidLines } from '../i18n/said'
import { describeSchedule, readSchedule, writeSchedule, type Every } from '../schedule'
import { useApi } from '../workspace'
import { modelLabel, OnDeviceSwitch } from './ModelPicker'
import { RunView } from './PipelineEditor'
import { dialogPart } from './Part'
import { ScheduleFields } from './ScheduleForm'
import { errorMessage, Modal, stamp, StatusDot, StatusPill, Toggle, useAction } from './ui'

const LOCAL = 'solum-local'
const KINDS: readonly Every[] = ['day', 'workdays', 'week', 'hour', 'once', 'custom']
/** The longest that a timer of a browser can wait. */
const LONGEST = 2 ** 31 - 1

/** In the zone of the job, with its day, because that is where it runs. */
const moment = (iso: string, timeZone: string, locale: SupportedLocale) => new Date(iso).toLocaleString(intlLocale(locale), { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZone })

/** What solumd makes of a job, with its next times. Asked again when the first of these has passed, since a yes counts only for what is shown. */
function usePreview(job?: OwnJobSettings) {
  const api = useApi(), key = job && JSON.stringify(job)
  const [found, setFound] = useState<{ key: string; preview?: OwnJobPreview; error?: string }>()
  const [turn, setTurn] = useState(0)
  useEffect(() => {
    if (!key) return
    let here = true, later: ReturnType<typeof setTimeout> | undefined
    const soon = setTimeout(() => api.previewOwnJob(JSON.parse(key) as OwnJobSettings).then(preview => {
      if (!here) return
      setFound({ key, preview })
      later = setTimeout(() => setTurn(count => count + 1), Math.min(LONGEST, Math.max(1000, Date.parse(preview.nextRuns[0]) - Date.now() + 500)))
    }, error => { if (here) setFound({ key, error: errorMessage(error) }) }), 200)
    return () => { here = false; clearTimeout(soon); clearTimeout(later) }
  }, [api, key, turn])
  return { ...(found?.key === key ? found : undefined), again: useCallback(() => setTurn(count => count + 1), []) }
}

/** All that a yes is for. */
function Facts({ job, zoneName, zoneSource, nextRuns, active = true, models }: { job: OwnJobSettings; zoneName?: string; zoneSource?: OwnJobPreview['timeZoneSource']; nextRuns?: string[]; active?: boolean; models: Bootstrap['models'] }) {
  const { t, locale } = useI18n()
  const reads = [job.reads.records && t('One DB: events and open tasks of the next 7 days, what is new since the last run, and what matches the prompt. No screen captures.'), job.reads.memory && t('Memory pages that match the prompt')].filter(Boolean)
  return <>
    <pre className="pipeline-text">{job.prompt}</pre>
    <dl className="pipeline-facts">
      <div><dt>{t('Runs')}</dt><dd>{describeSchedule(job.schedule, locale, t)}</dd>{zoneName && <dd>{zoneName}{zoneSource === 'computer' && ' · ' + t('Moves with this computer')}</dd>}</div>
      {zoneName && !!nextRuns?.length && <div><dt>{t('Next times')}</dt>{nextRuns.map(time => <dd key={time}><time dateTime={time}>{moment(time, zoneName, locale)}</time></dd>)}</div>}
      <div><dt>{t('Model')}</dt><dd>{modelLabel(job.modelId, models, t)}{job.onDevice && ' · ' + t('Only on this computer')}</dd></div>
      <div><dt>{t('Reads')}</dt>{reads.length ? reads.map((text, index) => <dd key={index}>{text}</dd>) : <dd>{t('Nothing but the prompt')}</dd>}</div>
      <div><dt>{t('The answer goes to')}</dt>{job.result.note && <dd>{t('A new note in One DB')}</dd>}{job.result.notice && <dd>{t('A notice at the bell')}</dd>}</div>
    </dl>
    {!active && <p className="warning rounded-lg p-3">{t('Solum starts no job by itself right now, because the schedule is paused or Solum is incognito or in safe mode. The times count once that is over.')}</p>}
  </>
}

/** What nobody should have to find out by a job that did not run. */
const Limits = ({ job }: { job: OwnJobSettings }) => {
  const { t } = useI18n()
  return <p className="muted">{t(job.onDevice ? 'Each time, a model on this computer gets the prompt and what the job reads.' : isChoosing(job.modelId) ? 'Each time, the prompt and what the job reads go to a model of your list.' : 'Each time, the prompt and what the job reads go to this model.')}
    {' ' + t('It runs only while this computer is awake and Solum runs. Of the times that it missed, only the latest runs, once Solum is there again. It has no web and no tools: it writes its answer, and changes nothing else.')}</p>
}

const empty = (modelId: string): OwnJobSettings => ({ name: '', prompt: '', modelId, onDevice: false, schedule: '0 8 * * *', timeZone: '', reads: { records: true, memory: false }, result: { note: true, notice: true } })

/** For a new job, one that is there, or one that was proposed. What it shows below the fields is what is saved. */
const OwnJobForm = dialogPart(function OwnJobForm({ first, of, proposalId, models, timeZone, saved, close }: {
  first: OwnJobSettings; of?: OwnJob; proposalId?: string; models: Bootstrap['models']; /** Of the schedule of Solum, when it is known. */ timeZone?: string; saved: () => Promise<unknown> | void; close: () => void
}) {
  const api = useApi(), { t } = useI18n(), { run, busy, error } = useAction()
  const [draft, setDraft] = useState(first), [choice, setChoice] = useState(() => readSchedule(first.schedule)), [leaving, setLeaving] = useState(false)
  const job = { ...draft, schedule: writeSchedule(choice) }
  const { preview, error: problem, again } = usePreview(job.name.trim() && job.prompt.trim() && job.modelId ? job : undefined)
  const change = (patch: Partial<OwnJobSettings>) => { setDraft({ ...draft, ...patch }); setLeaving(false) }
  const leave = () => { if (JSON.stringify(job) === JSON.stringify(first) || leaving) close(); else setLeaving(true) }
  const save = async () => {
    if (!preview) return
    if (await run('save', () => api.saveOwnJob(preview, { of, proposalId }))) { await saved(); close() } else again()
  }
  const shared = preview && preview.timeZoneSource !== 'job' ? preview.zoneName : timeZone
  return <Modal title={t(of ? 'Change your job' : 'New job')} close={leave} busy={!!busy}>
    <form className="space-y-4" onSubmit={event => { event.preventDefault(); void save() }}>
      <label>{t('Name')}<input className="field" required maxLength={80} value={draft.name} onChange={event => change({ name: event.target.value })}/></label>
      <label>{t('What to do each time')}<textarea className="field" required rows={5} maxLength={20_000} value={draft.prompt} onChange={event => change({ prompt: event.target.value })}/></label>
      <ScheduleFields choice={choice} kinds={KINDS} timeZone={draft.timeZone || shared || t('this computer')} change={next => { setChoice(next); setLeaving(false) }}/>
      <label>{t('Time zone')}<select className="field" value={draft.timeZone} onChange={event => change({ timeZone: event.target.value })}>
        <option value="">{t('That of the schedule of Solum')}{shared && ' · ' + shared}</option>
        {[...new Set([...(draft.timeZone ? [draft.timeZone] : []), ...Intl.supportedValuesOf('timeZone')])].map(zone => <option key={zone} value={zone}>{zone}</option>)}
      </select></label>
      <label>{t('Model')}<select className="field" required value={draft.modelId} onChange={event => change({ modelId: event.target.value })}>
        <option value="" disabled>{t('Choose a model')}</option>
        {draft.modelId && !models.some(({ id }) => id === draft.modelId) && <option value={draft.modelId}>{draft.modelId}</option>}
        {models.filter(({ id }) => id !== LOCAL).map(({ id, available }) => <option key={id} value={id} disabled={!available && id !== draft.modelId}>{modelLabel(id, models, t)}{available ? '' : ' · ' + t('Unavailable')}</option>)}
      </select></label>
      <OnDeviceSwitch checked={draft.onDevice} disabled={!!busy} onChange={onDevice => change({ onDevice })}/>
      <fieldset className="space-y-1"><legend>{t('Reads')}</legend>
        <label className="flex items-center gap-2"><input type="checkbox" checked={draft.reads.records} onChange={event => change({ reads: { ...draft.reads, records: event.target.checked } })}/>{t('One DB')}</label>
        <label className="flex items-center gap-2"><input type="checkbox" checked={draft.reads.memory} onChange={event => change({ reads: { ...draft.reads, memory: event.target.checked } })}/>{t('Memory')}</label></fieldset>
      <fieldset className="space-y-1"><legend>{t('The answer goes to')}</legend>
        <label className="flex items-center gap-2"><input type="checkbox" checked={draft.result.note} onChange={event => change({ result: { ...draft.result, note: event.target.checked } })}/>{t('A new note in One DB')}</label>
        <label className="flex items-center gap-2"><input type="checkbox" checked={draft.result.notice} onChange={event => change({ result: { ...draft.result, notice: event.target.checked } })}/>{t('A notice at the bell')}</label></fieldset>
      {preview && <div role="group" aria-label={t('What is saved')} className="card space-y-2"><strong>{preview.job.name}</strong><Facts job={preview.job} zoneName={preview.zoneName} zoneSource={preview.timeZoneSource} nextRuns={preview.nextRuns} active={preview.active} models={models}/><Limits job={preview.job}/></div>}
      {(error || problem) && <p role="alert">{error || problem}</p>}
      {leaving && <p role="alert">{t('What you wrote is not saved. Press again to discard it.')}</p>}
      <div className="actions"><button type="button" className="btn" disabled={!!busy} onClick={leave}>{t(leaving ? 'Discard' : 'Cancel')}</button>
        <button className="btn primary" disabled={!!busy || !preview}>{t(of ? 'Save' : 'Save this job')}</button></div>
    </form>
  </Modal>
})

const JobHistory = dialogPart(function JobHistory({ job, models, close }: { job: OwnJob; models: Bootstrap['models']; close: () => void }) {
  const api = useApi(), { t, locale } = useI18n()
  const [runs, setRuns] = useState<SchedulerRunRecord[]>(), [error, setError] = useState(''), [shown, setShown] = useState<string>()
  useEffect(() => {
    let here = true
    api.jobRuns(job.id, 100).then(reply => { if (here) setRuns(reply.runs) }, failure => { if (here) setError(errorMessage(failure)) })
    return () => { here = false }
  }, [api, job.id])
  return <><Modal title={t('Runs of {job}', { job: job.name })} close={close}>
    {error ? <p role="alert">{error}</p> : !runs ? <p role="status">{t('Loading…')}</p> : !runs.length ? <p className="empty">{t('No runs yet')}</p>
      : <ul className="divide-y">{runs.map(run => <li key={run.id} className="py-3 space-y-1">
        <p className="flex flex-wrap items-center gap-2"><strong className="font-medium me-auto">{stamp(run.startedAt, locale)}</strong>
          <StatusPill tone={run.status === 'ok' ? 'success' : run.status === 'stopped' ? 'neutral' : 'destructive'}>{t(run.status === 'ok' ? 'Succeeded' : run.status === 'stopped' ? 'Stopped' : 'Failed')}</StatusPill>
          <button type="button" className="btn" aria-label={t('What the run from {date} did', { date: stamp(run.startedAt, locale) })} onClick={() => setShown(run.id)}>{t('Show')}</button></p>
        <p className="muted whitespace-pre-line break-words">{run.status === 'error' ? run.summary : saidLines(run.summary, RUN_TEXTS, locale)}</p>
      </li>)}</ul>}
  </Modal>{shown && <RunView jobId={job.id} runId={shown} catalog={[]} models={models} close={() => setShown(undefined)}/>}</>
})

/** The user's own jobs in the Scheduler. */
export function OwnJobs({ jobs, models, timeZone, nextRuns, defaultModel, refresh }: { jobs: SchedulerJob[]; models: Bootstrap['models']; timeZone: string; nextRuns: Bootstrap['nextRuns']; defaultModel: string; refresh: () => Promise<void> }) {
  const api = useApi(), { t, locale } = useI18n(), { run, busy, error } = useAction(refresh)
  const [own, setOwn] = useState<OwnJob[]>([]), [failure, setFailure] = useState(''), [form, setForm] = useState<{ first: OwnJobSettings; of?: OwnJob }>(), [history, setHistory] = useState<OwnJob>(), [deleting, setDeleting] = useState<string>()
  // What the list of jobs says of them changes with every run and every change.
  const known = JSON.stringify(jobs), asked = useRef(0)
  useEffect(() => {
    const mine = ++asked.current
    if (jobs.length) api.ownJobs().then(found => { if (asked.current === mine) { setOwn(found); setFailure('') } }, problem => { if (asked.current === mine) setFailure(errorMessage(problem)) })
    return () => { asked.current++ }
  }, [api, known])
  return <section className="space-y-3" aria-label={t('Your own jobs')}>
    <div className="flex flex-wrap items-center gap-3"><h2 className="me-auto">{t('Your own jobs')} <span className="chip">{jobs.length}</span></h2>
      <button type="button" className="btn" disabled={!!busy} onClick={() => setForm({ first: empty(defaultModel === LOCAL ? '' : defaultModel) })}><Plus/>{t('New job')}</button></div>
    {!jobs.length && <p className="muted">{t('A prompt that runs by itself at the times that you choose, such as a plan of the day at eight. You can also ask for one in Home.')}</p>}
    {(failure || error) && <p role="alert">{failure || error}</p>}
    {jobs.map(job => {
      const one = own.find(({ id }) => id === job.id), running = busy === 'run/' + job.id
      return <article key={job.id} className="card space-y-3" aria-label={job.name}>
        <div className="flex items-center gap-2"><StatusDot label={t(job.lastStatus === 'error' ? 'Last run failed' : job.enabled ? 'On' : 'Off')} tone={job.lastStatus === 'error' ? 'destructive' : job.enabled ? 'success' : 'neutral'}/><h3 className="me-auto min-w-0 break-words">{job.name}</h3>
          <Toggle label={t('Enable {job}', { job: job.name })} checked={job.enabled} disabled={!!busy} onChange={enabled => void run('toggle/' + job.id, () => api.toggleJob(job.id, enabled))}/></div>
        {one && <Facts job={one} zoneName={one.timeZone || timeZone} nextRuns={nextRuns[job.id] ? [nextRuns[job.id]] : []} models={models}/>}
        <p className="muted">{job.lastRunAt ? t('Last run: {date}', { date: stamp(job.lastRunAt, locale) }) : t('No runs yet')}</p>
        {job.lastStatus === 'error' && <p role="alert">{t('Last run failed.')} {job.lastSummary}</p>}
        {one && deleting === job.id && <div role="group" aria-label={t('Delete {name}', { name: job.name })} className="space-y-2"><p>{t('The job goes, and so does its history with every answer. The notes that it has made stay.')}</p>
          <div className="actions"><button type="button" className="btn" onClick={() => setDeleting(undefined)}>{t('Cancel')}</button><button type="button" className="btn danger" disabled={!!busy} onClick={() => { setDeleting(undefined); void run('delete', () => api.deleteOwnJob(one)) }}>{t('Delete')}</button></div></div>}
        {one && <div className="flex flex-wrap items-center gap-2">
          <button type="button" className="btn" disabled={!!busy || !job.enabled} title={job.enabled ? undefined : t('Enable this job to run it')} onClick={() => void run('run/' + job.id, () => api.run(job.id))}><Play/>{t(running ? 'Running…' : 'Run Now')}</button>
          {running && <button type="button" className="btn" onClick={() => void api.stopRun(job.id).catch(problem => setFailure(errorMessage(problem)))}><Square/>{t('Stop')}</button>}
          <button type="button" className="btn" disabled={!!busy} onClick={() => setForm({ first: settingsOf(one), of: one })}><Pencil/>{t('Edit')}</button>
          <button type="button" className="btn" onClick={() => setHistory(one)}><History/>{t('Past runs')}</button>
          <button type="button" className="btn" disabled={!!busy} onClick={() => setDeleting(job.id)}><Trash2/>{t('Delete')}</button>
        </div>}
      </article>
    })}
    {!!jobs.length && <p className="muted">{t('It runs only while this computer is awake and Solum runs. Of the times that it missed, only the latest runs, once Solum is there again. It has no web and no tools: it writes its answer, and changes nothing else.')}</p>}
    {form && <OwnJobForm {...form} models={models} timeZone={timeZone} saved={refresh} close={() => setForm(undefined)}/>}
    {history && <JobHistory job={history} models={models} close={() => setHistory(undefined)}/>}
  </section>
}
const settingsOf = ({ id: _, version: __, proposalId: ___, ...settings }: OwnJob): OwnJobSettings => settings

/** A job that a message has asked for. It is saved by the yes here, and only as it stands here. */
function JobProposal({ proposal: { id, job }, models, visible }: { proposal: NonNullable<ToolStep['jobProposal']>; models: Bootstrap['models']; visible: boolean }) {
  const api = useApi(), { t } = useI18n(), { run, busy, error } = useAction()
  // Undefined until solumd has said whether there is a job of it already.
  const [made, setMade] = useState<OwnJob | null>(), [failure, setFailure] = useState(''), [changing, setChanging] = useState(false)
  const alive = useRef(true)
  const look = useCallback(() => api.ownJobs().then(jobs => { if (alive.current) { setMade(jobs.find(one => one.proposalId === id) ?? null); setFailure('') } }, problem => { if (alive.current) setFailure(errorMessage(problem)) }), [api, id])
  useEffect(() => { alive.current = true; if (visible) void look(); return () => { alive.current = false } }, [look, visible])
  const { preview, error: problem, again } = usePreview(visible && made === null ? job : undefined)
  const save = async () => { if (preview && !await run('save', () => api.saveOwnJob(preview, { proposalId: id }))) again(); await look() }
  return <section className="task-receipt space-y-2" aria-label={t('Proposed job')}>
    <header className="flex gap-2 items-center justify-between"><strong className="break-words">{made?.name ?? job.name}</strong><span role="status" className="muted text-xs">{t(made ? 'Saved' : made === null ? 'Waiting for your approval' : 'Loading…')}</span></header>
    {made ? <><Facts job={made} models={models}/><p className="muted">{t('Change, pause or delete it in the Scheduler.')}</p></> : <>
      <Facts job={preview?.job ?? job} zoneName={preview?.zoneName} zoneSource={preview?.timeZoneSource} nextRuns={preview?.nextRuns} active={preview?.active} models={models}/><Limits job={job}/>
      {(error || problem || failure) && <p role="alert">{error || problem || failure}</p>}
      <div className="actions"><button type="button" className="btn" disabled={!!busy || made !== null} onClick={() => setChanging(true)}><Pencil/>{t('Change it first')}</button>
        <button type="button" className="btn primary" disabled={!!busy || !preview || made !== null} onClick={() => void save()}>{t('Save this job')}</button></div>
    </>}
    {changing && <OwnJobForm first={job} proposalId={id} models={models} saved={look} close={() => setChanging(false)}/>}
  </section>
}

export const JobProposals = ({ steps, models, visible = true, onReviewHome }: { steps?: readonly ToolStep[]; models: Bootstrap['models']; visible?: boolean; onReviewHome?: () => void | Promise<void> }) => {
  const { t } = useI18n()
  return <>{steps?.flatMap(({ jobProposal: proposal }) => !proposal ? [] : onReviewHome
    ? [<section key={proposal.id} className="task-receipt" aria-label={t('Proposed job')}><strong>{proposal.job.name}</strong><div className="actions"><button type="button" className="btn" onClick={() => void onReviewHome()}>{t('Look at it in Home')}</button></div></section>]
    : [<JobProposal key={proposal.id} proposal={proposal} models={models} visible={visible}/>])}</>
}
