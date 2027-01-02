import { useCallback, useEffect, useRef, useState } from 'react'
import { History, Pencil, Play, Plus, Square, Trash2 } from 'lucide-react'
import { isChoosing } from '../../../../packages/core/src/settings/settings'
import type { Bootstrap, OwnJob, OwnJobChat, OwnJobPreview, OwnJobSettings, SchedulerJob, SchedulerRunRecord, ToolStep } from '../api'
import { formatNumber, intlLocale, useI18n, type SupportedLocale } from '../i18n'
import { lastFailure, lateText, summaryText } from '../runText'
import { describeSchedule, readSchedule, writeSchedule, type Every } from '../schedule'
import { useApi } from '../workspace'
import { modelLabel, OnDeviceSwitch } from './ModelPicker'
import { RunView } from './PipelineEditor'
import { dialogPart } from './Part'
import { ScheduleFields } from './ScheduleForm'
import { errorMessage, Modal, stamp, StatusDot, StatusPill, Toggle, useAction } from './ui'

const LOCAL = 'solum-local'
const KINDS: readonly Every[] = ['day', 'workdays', 'week', 'hour', 'once', 'event', 'custom']
/** How long one run holds up the next, in minutes. */
const PAUSES = [15, 60, 240, 1440]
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
      // Of an event nobody may know when it comes, and then the yes does not hang on it.
      if (preview.nextRuns[0]) later = setTimeout(() => setTurn(count => count + 1), Math.min(LONGEST, Math.max(1000, Date.parse(preview.nextRuns[0]) - Date.now() + 500)))
    }, error => { if (here) setFound({ key, error: errorMessage(error) }) }), 200)
    return () => { here = false; clearTimeout(soon); clearTimeout(later) }
  }, [api, key, turn])
  return { ...(found?.key === key ? found : undefined), again: useCallback(() => setTurn(count => count + 1), []) }
}

const pauseText = (minutes: number, t: ReturnType<typeof useI18n>['t']) => minutes % 60 ? t('At most once every {count} minutes', { count: minutes }) : minutes === 60 ? t('At most once an hour') : minutes === 1440 ? t('At most once a day') : t('At most once every {count} hours', { count: minutes / 60 })
/** A day without a time. In UTC, so that no zone moves it. */
const dayText = (day: string, locale: SupportedLocale) => new Date(day + 'T00:00:00Z').toLocaleDateString(intlLocale(locale), { dateStyle: 'medium', timeZone: 'UTC' })
const ENDED = { until: 'It has ended: its last day is over. Change its end to let it go on.', runs: 'It has ended: it has run as many times as you wanted. Change its end to let it go on.', when: 'It has ended: the model said that what you wait for is true. Switch it on if that is wrong.' } as const

/** All that a yes is for. `chat` is the one of the job, and missing for one that is not connected any more. */
function Facts({ job, zoneName, zoneSource, nextRuns, active = true, models, chat, answers = 0 }: { job: OwnJobSettings; zoneName?: string; zoneSource?: OwnJobPreview['timeZoneSource']; nextRuns?: string[]; active?: boolean; models: Bootstrap['models']; chat?: Omit<OwnJobChat, 'on'>; answers?: number }) {
  const { t, locale } = useI18n(), { event, stop, result } = job
  const reads = [event && !result.task && t('What has happened: title, times, place and text'), job.reads.records && t('One DB: events and open tasks of the next 7 days, what is new since the last run, and what matches the prompt. No screen captures.'), job.reads.memory && t('Memory pages that match the prompt')].filter(Boolean)
  return <>
    <pre className="pipeline-text">{job.prompt}</pre>
    <dl className="pipeline-facts">
      <div><dt>{t('Runs')}</dt><dd>{describeSchedule(job.schedule, locale, t)}{event?.about && ' · ' + t('Only with “{words}” in the title', { words: event.about })}</dd>{event && <dd>{pauseText(event.everyMinutes, t)}. {t('What comes in between is one run.')}</dd>}{zoneName && <dd>{zoneName}{zoneSource === 'computer' && ' · ' + t('Moves with this computer')}</dd>}</div>
      {zoneName && !!nextRuns?.length && <div><dt>{t(event ? 'The next ones that are known now' : 'Next times')}</dt>{nextRuns.map(time => <dd key={time}><time dateTime={time}>{moment(time, zoneName, locale)}</time></dd>)}</div>}
      {stop && <div><dt>{t('Ends by itself')}</dt>{stop.until && <dd>{t('After {date}', { date: dayText(stop.until, locale) })}</dd>}
        {stop.runs && <dd>{answers ? t('Number of times: {count}, {done} so far', { count: stop.runs, done: answers }) : t('Number of times: {count}', { count: stop.runs })}</dd>}{stop.when && <dd>{t('When the model says that this is true: {words}', { words: stop.when })}</dd>}</div>}
      <div><dt>{t('Model')}</dt><dd>{modelLabel(job.modelId, models, t)}{job.onDevice && ' · ' + t('Only on this computer')}</dd></div>
      <div><dt>{t('Reads')}</dt>{reads.length ? reads.map((text, index) => <dd key={index}>{text}</dd>) : <dd>{t('Nothing but the prompt')}</dd>}</div>
      <div><dt>{t('The answer goes to')}</dt>{result.note && <dd>{t('A new note in One DB')}</dd>}{result.notice && <dd>{t('A notice at the bell')}</dd>}
        {result.chat && <dd>{chat ? `${chat.messenger} · ${chat.name} · ${t('Read there by: {people}', { people: chat.people.join(', ') })}` : t('A chat that is not connected any more. Choose another one.')}</dd>}
        {result.task && <dd>{t('No answer: each time, a Task with this prompt that waits for your approval')}</dd>}</div>
      {!result.task && <div><dt>{t('When it tells you')}</dt><dd>{job.watch ? t('Only when there is something new. A run that finds nothing new stays silent.') : t('Every time it runs, whether or not anything has changed.')}</dd></div>}
    </dl>
    {!active && <p className="warning rounded-lg p-3">{t('Solum starts no job by itself right now, because the schedule is paused or Solum is incognito or in safe mode. The times count once that is over.')}</p>}
  </>
}

/** What nobody should have to find out by a job that did not run. */
const Limits = ({ job }: { job: OwnJobSettings }) => {
  const { t } = useI18n()
  return <p className="muted">{[job.result.task ? t('No model gets anything before you have looked at the Task and approved it. While one waits, there is no second one.')
    : t(job.onDevice ? 'Each time, a model on this computer gets the prompt and what the job reads.' : isChoosing(job.modelId) ? 'Each time, the prompt and what the job reads go to a model of your list.' : 'Each time, the prompt and what the job reads go to this model.'),
    job.event ? t('It runs only while this computer is awake and Solum runs. What happened in the day before that is made up for in one run.') : t('It runs only while this computer is awake and Solum runs. Of the times that it missed, only the latest runs, once Solum is there again.'),
    !job.result.task && t('It has no web and no tools: it writes its answer, and changes nothing else.'),
    job.result.chat && t('What cannot be sent to the chat right then is not sent later. It stays with the run.')].filter(Boolean).join(' ')}</p>
}

/** Read when it is needed, because a chat can be connected at any time. */
function usePlaces(wanted: boolean) {
  const api = useApi(), [places, setPlaces] = useState<Awaited<ReturnType<typeof api.ownJobPlaces>>>()
  useEffect(() => {
    let here = true
    // Without it no chat is offered, and solumd says why a job cannot be saved.
    if (wanted) api.ownJobPlaces().then(found => { if (here) setPlaces(found) }, () => {})
    return () => { here = false }
  }, [api, wanted])
  return places
}
const ChatChoice = ({ chats, value, none, change }: { chats: readonly OwnJobChat[]; value: string; none: string; change: (id: string) => void }) => {
  const { t } = useI18n()
  return <label>{t('A chat in a messenger')}<select className="field" value={value} onChange={event => change(event.target.value)}><option value="">{none}</option>
    {value && !chats.some(({ id }) => id === value) && <option value={value}>{t('Not connected any more')}</option>}
    {chats.map(({ id, messenger, name, on }) => <option key={id} value={id} disabled={!on && id !== value}>{messenger} · {name}{on ? '' : ' · ' + t('Off')}</option>)}</select></label>
}

const empty = (modelId: string): OwnJobSettings => ({ name: '', prompt: '', modelId, onDevice: false, schedule: '0 8 * * *', timeZone: '', reads: { records: true, memory: false }, result: { note: true, notice: true } })

/** For a new job, one that is there, or one that was proposed. What it shows below the fields is what is saved. */
const OwnJobForm = dialogPart(function OwnJobForm({ first, of, proposalId, models, timeZone, saved, close }: {
  first: OwnJobSettings; of?: OwnJob; proposalId?: string; models: Bootstrap['models']; /** Of the schedule of Solum, when it is known. */ timeZone?: string; saved: () => Promise<unknown> | void; close: () => void
}) {
  const api = useApi(), { t } = useI18n(), { run, busy, error } = useAction()
  const [draft, setDraft] = useState(first), [choice, setChoice] = useState(() => readSchedule(first.schedule)), [leaving, setLeaving] = useState(false)
  const places = usePlaces(true), task = !!draft.result.task, stop = choice.every === 'once' ? undefined : draft.stop
  const { event: _, stop: __, ...rest } = draft
  const job: OwnJobSettings = { ...rest, schedule: writeSchedule(choice), ...(choice.every === 'event' && { event: draft.event ?? { about: '', everyMinutes: PAUSES[0] } }), ...(stop && Object.values(stop).some(Boolean) && { stop }) }
  const { preview, error: problem, again } = usePreview(job.name.trim() && job.prompt.trim() && job.modelId ? job : undefined)
  const change = (patch: Partial<OwnJobSettings>) => { setDraft({ ...draft, ...patch }); setLeaving(false) }
  const setWatch = (watch: boolean) => { const { watch: _watch, ...withoutWatch } = draft; setDraft(watch ? { ...draft, watch: true } : withoutWatch); setLeaving(false) }
  const end = (patch: NonNullable<OwnJobSettings['stop']>) => change({ stop: { ...draft.stop, ...patch } })
  const goesTo = (patch: Partial<OwnJobSettings['result']>) => change({ result: { ...draft.result, ...patch } })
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
      {job.event && <><label>{t('Only when the title has')}<input className="field" maxLength={100} placeholder={t('All of them')} value={job.event.about} onChange={event => change({ event: { ...job.event!, about: event.target.value } })}/></label>
        <label>{t('How often')}<select className="field" value={job.event.everyMinutes} onChange={event => change({ event: { ...job.event!, everyMinutes: Number(event.target.value) } })}>
          {[...new Set([...PAUSES, job.event.everyMinutes])].sort((a, b) => a - b).map(minutes => <option key={minutes} value={minutes}>{pauseText(minutes, t)}</option>)}</select></label></>}
      <label>{t('Time zone')}<select className="field" value={draft.timeZone} onChange={event => change({ timeZone: event.target.value })}>
        <option value="">{t('That of the schedule of Solum')}{shared && ' · ' + shared}</option>
        {[...new Set([...(draft.timeZone ? [draft.timeZone] : []), ...Intl.supportedValuesOf('timeZone')])].map(zone => <option key={zone} value={zone}>{zone}</option>)}
      </select></label>
      <label>{t('Model')}<select className="field" required value={draft.modelId} onChange={event => change({ modelId: event.target.value })}>
        <option value="" disabled>{t('Choose a model')}</option>
        {draft.modelId && !models.some(({ id }) => id === draft.modelId) && <option value={draft.modelId}>{draft.modelId}</option>}
        {models.filter(({ id }) => id !== LOCAL).map(({ id, available }) => <option key={id} value={id} disabled={!available && id !== draft.modelId}>{modelLabel(id, models, t)}{available ? '' : ' · ' + t('Unavailable')}</option>)}
      </select></label>
      {(places?.tasks || task) && <label className="flex items-center gap-2"><input type="checkbox" checked={task} onChange={event => change(event.target.checked
        ? { onDevice: false, reads: { records: false, memory: false }, result: { note: false, notice: false, task: true }, watch: undefined, ...(draft.stop && { stop: { ...draft.stop, when: undefined } }) } : { reads: first.reads, result: { note: true, notice: true } })}/>{t('Put down a Task that waits for my approval, instead of an answer')}</label>}
      {!task && <><OnDeviceSwitch checked={draft.onDevice} disabled={!!busy} onChange={onDevice => change({ onDevice })}/>
      <div className="space-y-1"><label className="flex items-center gap-2"><input type="checkbox" checked={!!draft.watch} disabled={!!busy} onChange={event => setWatch(event.target.checked)}/>{t('Only tell me when something changes')}</label>
        <p className="muted">{t('Without this, the job tells you every time it runs, also when little has changed.')}</p></div>
      <fieldset className="space-y-1"><legend>{t('Reads')}</legend>
        <label className="flex items-center gap-2"><input type="checkbox" checked={draft.reads.records} onChange={event => change({ reads: { ...draft.reads, records: event.target.checked } })}/>{t('One DB')}</label>
        <label className="flex items-center gap-2"><input type="checkbox" checked={draft.reads.memory} onChange={event => change({ reads: { ...draft.reads, memory: event.target.checked } })}/>{t('Memory')}</label></fieldset>
      <fieldset className="space-y-1"><legend>{t('The answer goes to')}</legend>
        <label className="flex items-center gap-2"><input type="checkbox" checked={draft.result.note} onChange={event => goesTo({ note: event.target.checked })}/>{t('A new note in One DB')}</label>
        <label className="flex items-center gap-2"><input type="checkbox" checked={draft.result.notice} onChange={event => goesTo({ notice: event.target.checked })}/>{t('A notice at the bell')}</label>
        {(!!places?.chats.length || draft.result.chat) && <ChatChoice chats={places?.chats ?? []} value={draft.result.chat ?? ''} none={t('No chat')} change={chat => goesTo({ chat: chat || undefined })}/>}</fieldset></>}
      {choice.every !== 'once' && <fieldset className="space-y-1"><legend>{t('Ends by itself')}</legend>
        <label>{t('Last day')}<input className="field" type="date" value={draft.stop?.until ?? ''} onChange={event => end({ until: event.target.value || undefined })}/></label>
        <label>{t('How many times')}<input className="field" type="number" min={1} max={1000} step={1} value={draft.stop?.runs ?? ''} onChange={event => end({ runs: Number(event.target.value) || undefined })}/></label>
        {!task && <label>{t('When this is true')}<input className="field" maxLength={300} placeholder={t('Such as: the parcel has arrived')} value={draft.stop?.when ?? ''} onChange={event => end({ when: event.target.value || undefined })}/></label>}
        <p className="muted">{t(task ? 'Leave them empty for a job that goes on until you stop it.' : 'Leave them empty for a job that goes on until you stop it. Whether something is true, the model judges by what the job reads. It can be wrong.')}</p></fieldset>}
      {preview && <div role="group" aria-label={t('What is saved')} className="card space-y-2"><strong>{preview.job.name}</strong><Facts job={preview.job} zoneName={preview.zoneName} zoneSource={preview.timeZoneSource} nextRuns={preview.nextRuns} active={preview.active} models={models} chat={preview.chat}/><Limits job={preview.job}/></div>}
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
        <p className="muted whitespace-pre-line break-words">{summaryText(run, locale)}</p>
        {run.late && <p className="muted">{t('Not on time.')} {lateText(run.late, t, locale)}</p>}
      </li>)}</ul>}
  </Modal>{shown && <RunView jobId={job.id} runId={shown} catalog={[]} models={models} close={() => setShown(undefined)}/>}</>
})

/** The user's own jobs in the Scheduler. */
export function OwnJobs({ jobs, models, timeZone, nextRuns, defaultModel, refresh }: { jobs: SchedulerJob[]; models: Bootstrap['models']; timeZone: string; nextRuns: Bootstrap['nextRuns']; defaultModel: string; refresh: () => Promise<void> }) {
  const api = useApi(), { t, locale } = useI18n(), { run, busy, error } = useAction(refresh)
  const [own, setOwn] = useState<OwnJob[]>([]), [failure, setFailure] = useState(''), [form, setForm] = useState<{ first: OwnJobSettings; of?: OwnJob }>(), [history, setHistory] = useState<OwnJob>(), [deleting, setDeleting] = useState<string>(), [looked, setLooked] = useState(0)
  // What the list of jobs says of them changes with every run and every change.
  const known = JSON.stringify(jobs), asked = useRef(0)
  useEffect(() => {
    const mine = ++asked.current
    if (jobs.length) api.ownJobs().then(found => { if (asked.current === mine) { setOwn(found); setFailure('') } }, problem => { if (asked.current === mine) setFailure(errorMessage(problem)) })
    return () => { asked.current++ }
  }, [api, known, looked])
  const chats = usePlaces(own.some(({ result }) => result.chat))?.chats
  return <section className="space-y-3" aria-label={t('Your own jobs')}>
    <div className="flex flex-wrap items-center gap-3"><h2 className="me-auto">{t('Your own jobs')} <span className="chip">{jobs.length}</span></h2>
      <button type="button" className="btn" disabled={!!busy} onClick={() => setForm({ first: empty(defaultModel === LOCAL ? '' : defaultModel) })}><Plus/>{t('New job')}</button></div>
    {!jobs.length && <p className="muted">{t('A prompt that runs by itself at the times that you choose or when something happens, such as a plan of the day at eight, or the next steps after a meeting. You can also ask for one in Home.')}</p>}
    {(failure || error) && <p role="alert">{failure || error}</p>}
    {jobs.map(job => {
      const one = own.find(({ id }) => id === job.id), running = busy === 'run/' + job.id
      return <article key={job.id} className="card space-y-3" aria-label={job.name}>
        <div className="flex items-center gap-2"><StatusDot label={t(job.lastStatus === 'error' ? 'Last run failed' : job.enabled ? 'On' : 'Off')} tone={job.lastStatus === 'error' ? 'destructive' : job.enabled ? 'success' : 'neutral'}/><h3 className="me-auto min-w-0 break-words">{job.name}</h3>
          <Toggle label={t('Enable {job}', { job: job.name })} checked={job.enabled} disabled={!!busy} onChange={enabled => void run('toggle/' + job.id, () => api.toggleJob(job.id, enabled))}/></div>
        {one && <Facts job={one} zoneName={one.timeZone || timeZone} nextRuns={nextRuns[job.id] ? [nextRuns[job.id]] : []} models={models} chat={chats?.find(({ id }) => id === one.result.chat)} answers={one.answers}/>}
        {one?.ended && !job.enabled && <p role="status">{t(ENDED[one.ended])}</p>}
        <p className="muted">{job.lastRunAt ? t('Last run: {date}', { date: stamp(job.lastRunAt, locale) }) : t('No runs yet')}</p>
        {!!one?.silentRuns && <p className="muted">{one.silentRuns === 1 ? t('Looked once since yesterday, nothing new.') : t('Looked {count} times since yesterday, nothing new.', { count: formatNumber(locale, one.silentRuns) })}</p>}
        {job.lastStatus === 'error' && <p role="alert">{t('Last run failed.')} {lastFailure(job, locale)}</p>}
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
    {!!jobs.length && <p className="muted">{t('It runs only while this computer is awake and Solum runs. Of the times that it missed, only the latest runs, once Solum is there again.')} {t('It has no web and no tools: it writes its answer, and changes nothing else.')}</p>}
    {form && <OwnJobForm {...form} models={models} timeZone={timeZone} saved={async () => { await refresh(); setLooked(count => count + 1) }} close={() => setForm(undefined)}/>}
    {history && <JobHistory job={history} models={models} close={() => setHistory(undefined)}/>}
  </section>
}
const settingsOf = ({ id: _, version: __, proposalId: ___, answers: ____, ended: _____, silentRuns: ______, ...settings }: OwnJob): OwnJobSettings => settings

/** A job that a message has asked for. It is saved by the yes here, and only as it stands here. */
function JobProposal({ proposal: { id, job: proposed, pickChat }, models, visible }: { proposal: NonNullable<ToolStep['jobProposal']>; models: Bootstrap['models']; visible: boolean }) {
  const api = useApi(), { t } = useI18n(), { run, busy, error } = useAction()
  // Undefined until solumd has said whether there is a job of it already.
  const [made, setMade] = useState<OwnJob | null>(), [failure, setFailure] = useState(''), [changing, setChanging] = useState(false)
  // Which chat gets it is for the user to say, also when there is only one.
  const [picked, setPicked] = useState(''), places = usePlaces(visible && (!!made?.result.chat || made === null && !!pickChat)), job = picked ? { ...proposed, result: { ...proposed.result, chat: picked } } : proposed
  const alive = useRef(true)
  const look = useCallback(() => api.ownJobs().then(jobs => { if (alive.current) { setMade(jobs.find(one => one.proposalId === id) ?? null); setFailure('') } }, problem => { if (alive.current) setFailure(errorMessage(problem)) }), [api, id])
  useEffect(() => { alive.current = true; if (visible) void look(); return () => { alive.current = false } }, [look, visible])
  const { preview, error: problem, again } = usePreview(visible && made === null && (!pickChat || picked) ? job : undefined)
  const save = async () => { if (preview && !await run('save', () => api.saveOwnJob(preview, { proposalId: id }))) again(); await look() }
  return <section className="task-receipt space-y-2" aria-label={t('Proposed job')}>
    <header className="flex gap-2 items-center justify-between"><strong className="break-words">{made?.name ?? job.name}</strong><span role="status" className="muted text-xs">{t(made ? 'Saved' : made === null ? 'Waiting for your approval' : 'Loading…')}</span></header>
    {made ? <><Facts job={made} models={models} chat={places?.chats.find(({ id }) => id === made.result.chat)}/><p className="muted">{t('Change, pause or delete it in the Scheduler.')}</p></> : <>
      <Facts job={preview?.job ?? job} zoneName={preview?.zoneName} zoneSource={preview?.timeZoneSource} nextRuns={preview?.nextRuns} active={preview?.active} models={models} chat={preview?.chat ?? places?.chats.find(one => one.id === picked)}/><Limits job={job}/>
      {pickChat && made === null && (places && !places.chats.some(({ on }) => on) ? <p className="muted">{t('No chat of a messenger is connected and on. Connect one in Connections, or press “Change it first” and choose another place for the answer.')}</p>
        : places && <ChatChoice chats={places.chats} value={picked} none={t('Choose the chat')} change={setPicked}/>)}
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
