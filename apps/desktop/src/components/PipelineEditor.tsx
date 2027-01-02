import { useCallback, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import { ArrowDown, ArrowUp, Copy, FileCheck, GripVertical, ListTree, Pencil, Plus, RotateCcw, ScrollText, Square, Trash2 } from 'lucide-react'
import { isChoosing } from '../../../../packages/core/src/settings/settings'
import { RUN_TEXTS } from '../../../../packages/core/src/texts'
import type { Bootstrap, MemoryAdapterStatus, NewStep, PageChange, PassOffer, PassSettings, PipelineReply, PipelineStep, PromptSettings, RunDetail, SchedulerJob, StepInfo, StepRun, StepState } from '../api'
import { nightlyMemoryOf, type NightlyMemory } from '../../../../packages/core/src/scheduler/memorySource'
import { useApi } from '../workspace'
import { formatNumber, intlLocale, useI18n, type MessageKey, type SupportedLocale } from '../i18n'
import { errorText, inLocale, saidLines } from '../i18n/said'
import { jobName } from '../i18n/jobLabels'
import { lateText, summaryText, waitText } from '../runText'
import { modelName } from '../modelChoice'
import { describeSchedule } from '../schedule'
import { ModelOptions, OnDeviceSwitch } from './ModelPicker'
import { useRowDrag, type RowPlace } from './rowDrag'
import { formatBytes } from './StoragePanel'
import { dialogPart } from './Part'
import { Markdown } from './Markdown'
import { OpenPage } from './PageWindow'
import { ChangedText, Disclosure, errorMessage, Modal, stamp, StatusPill, Toggle, useAction, type StatusTone } from './ui'

const POLL = 2000
const LOCAL = 'solum-local'
/** The one line that names the memory that the steps of the night work on, before the first run. */
const NIGHTLY_MEMORY: Record<NightlyMemory['works'], MessageKey> = {
  own: "Works on Solum's own memory. Your other memories stay as they are.",
  connected: "Works on the connected memory. Your other memories stay as they are.",
  'read-only': "Solum only reads this memory. Its night work is done elsewhere, and these steps are left out.",
  away: "The connected memory cannot be reached right now. The night run waits for it.",
}

const states: Record<StepState, [MessageKey, StatusTone]> = {
  waiting: ['Waiting', 'neutral'], running: ['Running…', 'info'], ok: ['Done', 'success'], error: ['Failed', 'destructive'], skipped: ['Skipped', 'neutral'],
  stopped: ['Stopped', 'neutral'], interrupted: ['Cut off', 'warning'], not_run: ['Not run', 'warning'], off: ['Off', 'neutral'],
}
const StatePill = ({ state }: { state: StepState }) => { const { t } = useI18n(), [label, tone] = states[state]; return <StatusPill tone={tone}>{t(label)}</StatusPill> }

function duration(from: string, to: string, locale: SupportedLocale) {
  const seconds = Math.max(0, Date.parse(to) - Date.parse(from)) / 1000
  const say = (value: number, unit: string, digits = 0) => new Intl.NumberFormat(intlLocale(locale), { style: 'unit', unit, unitDisplay: 'short', maximumFractionDigits: digits }).format(value)
  return seconds < 1 ? say(Math.ceil(seconds * 1000), 'millisecond') : seconds < 60 ? say(seconds, 'second', 1) : say(seconds / 60, 'minute', 1)
}

/** Only numbers that the step has counted. One that it says nothing about is not there. */
function Counts({ info, run }: { info: StepInfo; run: StepRun }) {
  const { t, locale } = useI18n()
  const found = Object.entries(info.counts).flatMap(([key, label]) => {
    const value = run.metrics[key]
    return label && typeof value === 'number' ? [[label, key.endsWith('Pct') ? formatNumber(locale, value) + '%' : /bytes$/i.test(key) ? formatBytes(locale, value) : formatNumber(locale, value)] as const] : []
  })
  return found.length ? <ul className="flex flex-wrap gap-2" aria-label={t('What it counted')}>{found.map(([label, value]) => <li key={label} className="chip">{t(label)} <strong className="tabular-nums">{value}</strong></li>)}</ul> : null
}

/** What came of a step. An error can be in anyone's words, everything else is Solum's. */
function Outcome({ run }: { run: StepRun }) {
  const { locale } = useI18n()
  if (!run.summary) return null
  return run.state === 'error' ? <p role="alert" className="whitespace-pre-line break-words">{errorText(run.summary, run.problem, locale)}</p>
    : <p className="muted whitespace-pre-line">{saidLines(run.summary, RUN_TEXTS, locale)}</p>
}

const changes: Record<PageChange['change'], MessageKey> = { added: 'New', changed: 'Changed', removed: 'Taken out' }

/** The pages of a forest that a pass has changed, each with its lines. */
function Pages({ pages }: { pages: PageChange[] }) {
  const { t } = useI18n()
  return <ul className="space-y-1" aria-label={t('Pages')}>{pages.map(({ path, change, diff }) => <li key={path}><details><summary><span className="chip">{t(changes[change])}</span> <span className="break-all">{path}</span></summary>
    <div className="pipeline-text" tabIndex={0}><ChangedText diff={diff}/></div></details></li>)}</ul>
}

function StepItem({ step, index, info, models, open, told }: { step: RunDetail['steps'][number]; index: number; info?: StepInfo; models: Bootstrap['models']; open: boolean; /** Its answer stands above already. */ told: boolean }) {
  const { t, locale } = useI18n()
  return <li className="py-3 space-y-2">
    <div className="flex flex-wrap items-center gap-2"><strong className="font-medium me-auto">{index + 1}. {step.name ?? (info ? t(info.title) : step.kind)}</strong>
      {step.startedAt && step.finishedAt && <span className="muted tabular-nums">{duration(step.startedAt, step.finishedAt, locale)}</span>}<StatePill state={step.state}/></div>
    {step.waits && <p className="muted">{waitText(step.waits, t, locale)}</p>}
    <Outcome run={step}/>
    {info && <Counts info={info} run={step}/>}
    {step.prompt && <details><summary className="muted">{t('The prompt, for {model}', { model: modelName(models, step.prompt.modelId, t) })}</summary><pre className="pipeline-text">{step.prompt.prompt}</pre></details>}
    {!!step.pages?.length && <Pages pages={step.pages}/>}
    {step.log !== undefined && !told && <details open={open}><summary className="muted">{t(step.kind === 'prompt' ? 'The answer' : 'Log')}</summary><pre className="pipeline-text">{step.log}</pre></details>}
  </li>
}

interface RunOf { jobId: string; runId: string; catalog?: StepInfo[]; models: Bootstrap['models'] }
/** Every step of one run as it was then, with its log. Reads again while the run goes on. */
export function RunDetails({ jobId, runId, catalog, models }: RunOf) {
  const api = useApi()
  const { t, locale } = useI18n()
  const [detail, setDetail] = useState<RunDetail>()
  const [kinds, setKinds] = useState(catalog)
  const [error, setError] = useState('')
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined, gone = false
    const load = async () => {
      try {
        const { detail: found } = await api.jobRun(jobId, runId)
        // Only a job with steps has a list of what they can be.
        const all = catalog ?? (found.steps.length ? (await api.pipeline(jobId)).catalog : [])
        if (gone) return
        setDetail(found); setKinds(all); setError('')
        if (!found.run) timer = setTimeout(() => void load(), POLL)
      } catch (e) { if (!gone) setError(errorMessage(e)) }
    }
    void load()
    return () => { gone = true; clearTimeout(timer) }
  }, [api, jobId, runId])
  const run = detail?.run, answer = detail?.steps.length === 1 && detail.steps[0]!.kind === 'prompt' ? detail.steps[0]!.log : undefined
  const steps = detail && <ol className="divide-y">{detail.steps.map((step, index) => <StepItem key={index} step={step} index={index} info={kinds?.find(({ kind }) => kind === step.kind)} models={models} told={answer !== undefined} open={detail.steps.filter(({ hasLog }) => hasLog).length === 1}/>)}</ol>
  return <>
    {error && <p role="alert">{error}</p>}
    {!detail ? !error && <p role="status">{t('Loading…')}</p> : <div className="space-y-4">
      <p className="flex flex-wrap items-center gap-2">
        <StatusPill tone={!run ? 'info' : run.status === 'ok' ? 'success' : run.status === 'error' ? 'destructive' : 'neutral'}>{t(!run ? 'Running…' : run.status === 'ok' ? 'Succeeded' : run.status === 'error' ? 'Failed' : 'Stopped')}</StatusPill>
        <span className="muted">{t('Began: {date}', { date: stamp(detail.startedAt, locale) })}{run && ' · ' + duration(run.startedAt, run.finishedAt, locale)}</span></p>
      {run?.late && <p className="muted">{t('Not on time.')} {lateText(run.late, t, locale)}</p>}
      {run && !detail.steps.length && <p className="whitespace-pre-line break-words">{summaryText(run, locale)}</p>}
      {answer === undefined ? steps : <><Markdown text={answer}/><Disclosure title={t('Details')}>{steps}</Disclosure></>}
    </div>}
  </>
}
/** `toScheduler` is the way to the page of the jobs, where something else led to the run. */
export const RunView = dialogPart(function RunView({ toScheduler, close, ...run }: RunOf & { toScheduler?: () => void; close: () => void }) {
  const { t } = useI18n()
  return <Modal size="record" reading title={t('What this run did')} close={close} actions={<OpenPage page="Scheduler" go={toScheduler}/>}><div className="page"><RunDetails {...run}/></div></Modal>
})

/** What the form is about: a new prompt, a copy of one, or one that is there. */
interface Writing { of?: PipelineStep; first: PromptSettings }

const PromptForm = dialogPart(function PromptForm({ writing: { of, first }, now, models, busy, error, save, close }: {
  writing: Writing; /** The step as it is by now. */ now?: PipelineStep; models: Bootstrap['models']; busy: boolean; error: string; save: (prompt: PromptSettings) => void; close: () => void
}) {
  const { t } = useI18n()
  const [draft, setDraft] = useState(first)
  const [leaving, setLeaving] = useState(false)
  const change = (patch: Partial<PromptSettings>) => { setDraft({ ...draft, ...patch }); setLeaving(false) }
  const model = models.find(({ id }) => id === draft.modelId)
  // Whatever is said to stay here is also asked for that way, so solumd refuses if the model has moved elsewhere since.
  const here = draft.onDevice || model?.kind === 'local'
  const elsewhere = draft.onDevice && !!model && model.kind !== 'local' && !isChoosing(model.id)
  const gone = !!of && !now
  const theirs = of && now && JSON.stringify(of.prompt) !== JSON.stringify(now.prompt) ? now.prompt : undefined
  const leave = () => { if (JSON.stringify(draft) === JSON.stringify(first) || leaving) close(); else setLeaving(true) }
  return <Modal title={t(of ? 'Change your prompt' : 'Add your own prompt')} close={leave} busy={busy}>
    <form className="space-y-4" onSubmit={event => { event.preventDefault(); save({ ...draft, onDevice: here }) }}>
      <label>{t('Name')}<input className="field" required maxLength={80} value={draft.name} onChange={event => change({ name: event.target.value })}/></label>
      <label>{t('Prompt')}<textarea className="field" required rows={7} maxLength={20_000} value={draft.prompt} onChange={event => change({ prompt: event.target.value })}/></label>
      <label>{t('Model')}<select className="field" required value={draft.modelId} onChange={event => change({ modelId: event.target.value })}>
        <option value="" disabled>{t('Choose a model')}</option>
        <ModelOptions models={models.filter(({ id }) => id !== LOCAL)} picked={draft.modelId}/>
      </select></label>
      <OnDeviceSwitch checked={draft.onDevice} disabled={busy} onChange={onDevice => change({ onDevice })}/>
      {elsewhere ? <p role="alert">{t('This message may only go to a model on this computer. Choose one of those.')}</p> : draft.modelId && <p className="muted">{here ? t('Each time it runs, a model on this computer gets this prompt and nothing else of yours.')
        : isChoosing(draft.modelId) ? t('Each time it runs, Solum chooses who gets this prompt, and nothing else of yours.')
        : t('Each time it runs, {model} gets this prompt and nothing else of yours.', { model: modelName(models, draft.modelId, t) })}</p>}
      {gone && <p role="alert">{t('This step was removed somewhere else meanwhile. Copy what you want to keep, and add it as a new one.')}</p>}
      {theirs && <div role="alert" className="space-y-2"><p>{t('This step was changed somewhere else meanwhile. When you save, yours takes the place of this:')}</p><pre className="pipeline-text">{theirs.name + '\n\n' + theirs.prompt}</pre></div>}
      {error && <p role="alert">{error}</p>}
      {leaving && <p role="alert">{t('What you wrote is not saved. Press again to discard it.')}</p>}
      <div className="actions"><button type="button" className="btn" disabled={busy} onClick={leave}>{t(leaving ? 'Discard' : 'Cancel')}</button>
        <button className="btn primary" disabled={busy || gone || elsewhere}>{t(of ? 'Save' : 'Add this step')}</button></div>
    </form>
  </Modal>
})

/** A pass in the forest: with which model, and the yes to exactly what stands here. Another model needs another yes. */
const PassForm = dialogPart(function PassForm({ info, step, busy, error, save, close }: { info: StepInfo; /** The one that is there. */ step?: PipelineStep; busy: boolean; error: string; save: (pass: PassSettings) => void; close: () => void }) {
  const api = useApi()
  const { t, locale } = useI18n()
  const [offer, setOffer] = useState<PassOffer>()
  const [failure, setFailure] = useState('')
  const [modelId, setModelId] = useState(step?.pass?.modelId ?? '')
  const [agreed, setAgreed] = useState('')
  useEffect(() => {
    let here = true
    // After a refusal something is another one by now.
    api.forestPasses().then(reply => { if (here) { setOffer(reply.offer); setFailure('') } }, e => { if (here) setFailure(errorMessage(e)) })
    return () => { here = false }
  }, [api, error])
  const { forest, keeper, models = [] } = offer ?? {}
  const able = models.filter(({ why }) => !why), model = able.find(({ id }) => id === modelId), yes = offer?.yes[info.pass!]?.[modelId]
  return <Modal title={t(info.title)} close={close} busy={busy}><form className="space-y-4" onSubmit={event => { event.preventDefault(); if (yes && agreed === yes) save({ modelId, yes }) }}>
    <p>{t(info.does)}</p>
    {failure && <p role="alert">{failure}</p>}
    {!offer ? !failure && <p role="status">{t('Loading…')}</p>
      : !forest ? <p role="alert">{t('Solum is not set up in a forest yet. Do that first, in Memory under Agent Memory Forest.')}</p>
      : !keeper?.self ? <p role="alert">{keeper ? (keeper.name ? t('{name} keeps this forest now, so Solum does not. Only one agent may do that.', { name: keeper.name }) : t('Another agent keeps this forest now, so Solum does not. Only one agent may do that.')) : t('Solum does not keep this forest. Let it do that first, in Memory under Agent Memory Forest.')}</p>
      : <>
        <label>{t('Model')}<select className="field" required value={model ? modelId : ''} disabled={busy} onChange={event => { setModelId(event.target.value); setAgreed('') }}>
          <option value="" disabled>{t('Choose a model')}</option>
          {able.map(({ id, name, available }) => <option key={id} value={id} disabled={!available}>{name}{available ? '' : ' · ' + t('Unavailable')}</option>)}
        </select></label>
        <details><summary className="muted">{t('Why other models are not here')}</summary><ul className="pipeline-list">{models.map(({ id, name, why }) => why && <li key={id}>{name}: {inLocale(why, locale) ?? why.key}</li>)}</ul></details>
        {model && yes && <div role="group" aria-label={t('What you say yes to')} className="card space-y-2">
          <dl className="pipeline-facts"><div><dt>{t('Forest')}</dt><dd className="break-all">{forest.dir}</dd></div><div><dt>{t('Agent')}</dt><dd>{forest.agent}</dd></div><div><dt>{t('Model')}</dt><dd>{model.name}</dd></div></dl>
          <ul className="pipeline-list">
            <li>{t('{model} reads the pages and the raw turns of every agent in this forest, and they go to its provider. What has words that you exclude, or looks like a secret, is kept back.', { model: model.name })}</li>
            <li>{t('It gets tools for a copy of the forest and for the forest command, and nothing else: no web, no shell, no other files, and none of your settings, servers and skills.')}</li>
            <li>{t('That its other tools stay off is up to the program of {model}. Solum starts it that way, and ends it when it sees another tool.', { model: model.name })}</li>
            <li>{t('The pages are put into the forest only when its own checks find nothing worse than before and nobody has changed it meanwhile. Whether what they say is right, no check can tell. Each run shows every change.')}</li>
            <li>{t('Each time can take up to 45 minutes and much of your limit. Nothing is asked once the month’s budget is used up.')}</li>
          </ul>
          <label className="flex items-center gap-2"><input type="checkbox" checked={agreed === yes} disabled={busy} onChange={event => setAgreed(event.target.checked ? yes : '')}/>{t('Yes, {model} may do this in this forest each time the job runs.', { model: model.name })}</label>
        </div>}
      </>}
    {error && <p role="alert">{error}</p>}
    <div className="actions"><button type="button" className="btn" disabled={busy} onClick={close}>{t('Cancel')}</button><button className="btn primary" disabled={busy || !yes || agreed !== yes}>{t(step ? 'Save' : 'Add this step')}</button></div>
  </form></Modal>
})

/** The steps of a job. Every change is made for the version that is on the screen, so one from another window is never written over. */
export function PipelineEditor({ job, jobs, models, memory, workspaceDir, latest, starting = false, actions }: {
  job: SchedulerJob; jobs: SchedulerJob[]; models: Bootstrap['models']; /** The memory in use, which the night works on. */ memory?: MemoryAdapterStatus; workspaceDir: string; /** The user has just started it from here. */ starting?: boolean; /** Of the runs. Changes when one is over, so the steps are read again. */ latest?: string; actions?: ReactNode
}) {
  const api = useApi()
  const { t, locale } = useI18n()
  const { run, busy, error, clear } = useAction()
  const [reply, setReply] = useState<PipelineReply>()
  const [failure, setFailure] = useState('')
  const [said, setSaid] = useState('')
  /** The run that the user has stopped. It still ends the steps that are at work. */
  const [stopped, setStopped] = useState<string>()
  const [adding, setAdding] = useState(false)
  const [writing, setWriting] = useState<Writing>()
  const [allowing, setAllowing] = useState<{ info: StepInfo; step?: PipelineStep }>()
  const [offer, setOffer] = useState<PassOffer>()
  const [removing, setRemoving] = useState<string>()
  const [resetting, setResetting] = useState<PipelineReply['pipeline']>()
  const [shownRun, setShownRun] = useState<string>()
  const asked = useRef(0), sending = useRef(false), list = useRef<HTMLOListElement>(null), focus = useRef<{ id: string; control: string }>(undefined)
  const { held, over, hold } = useRowDrag(list, job.id, drop)

  const load = useCallback(async () => {
    // What it would read can be from before the change.
    if (sending.current) return
    const mine = ++asked.current
    try { const found = await api.pipeline(job.id); if (asked.current === mine) { setReply(found); setFailure('') } }
    catch (e) { if (asked.current === mine) setFailure(errorMessage(e)) }
  }, [api, job.id])
  useEffect(() => { void load(); return () => { asked.current++ } }, [load, latest])
  const passes = !!reply?.pipeline.steps.some(({ pass }) => pass)
  // Whether what the user said yes to is still what it was.
  useEffect(() => { if (passes) api.forestPasses().then(found => setOffer(found.offer), () => setOffer(undefined)) }, [api, reply, passes])
  const running = starting || !!reply?.pipeline.running
  // Seldom while nothing runs, because the job can begin by itself at any time.
  useEffect(() => { const timer = setInterval(() => void load(), running ? POLL : POLL * 10); return () => clearInterval(timer) }, [load, running])
  // The row has moved, and a browser takes the focus away from what moves.
  useLayoutEffect(() => {
    const { id, control } = focus.current ?? {}
    if (!id) return
    focus.current = undefined
    ;[...list.current?.querySelectorAll<HTMLElement>('[data-control]') ?? []].find(item => item.dataset.step === id && item.dataset.control === control)?.focus()
  }, [reply])

  if (!reply) return failure ? <p role="alert">{failure}</p> : <p role="status" className="muted">{t('Loading…')}</p>
  const { pipeline, catalog } = reply, { steps } = pipeline
  const infoOf = ({ kind }: { kind: string }) => catalog.find(info => info.kind === kind)!
  const nameOf = (step: PipelineStep) => step.prompt?.name ?? t(infoOf(step).title)

  /** `words` are spoken when it worked. When it did not, the error is, and the steps are read again if they are others by now. */
  const send = (action: () => Promise<PipelineReply>, words: string, next?: { id: string; control: string }) => {
    setSaid('')
    return run('steps', async () => {
      asked.current++
      sending.current = true
      try {
        const now = await action()
        sending.current = false
        focus.current = next
        setReply(now); setFailure(''); setSaid(words)
      } catch (e) {
        sending.current = false
        if ((e as { status?: number }).status === 409) await load()
        throw e
      }
    })
  }
  const change = (next: NewStep[], words: string, control?: { id: string; control: string }) => send(() => api.savePipeline(job.id, pipeline.version, next), words, control)
  const patch = (step: PipelineStep, more: Partial<PipelineStep>, words: string) => change(steps.map(item => item.id === step.id ? { ...item, ...more } : item), words)

  /** `to` is the place among the others. */
  function move(step: PipelineStep, to: number, control?: string) {
    const from = steps.indexOf(step)
    if (to < 0 || to >= steps.length) { setSaid(''); setTimeout(() => setSaid(t(to < 0 ? '{step} is the first already.' : '{step} is the last already.', { step: nameOf(step) }))); return }
    if (from === to) return
    const rest = steps.filter(item => item !== step)
    void change([...rest.slice(0, to), step, ...rest.slice(to)], t('{step} is now number {place} of {count}.', { step: nameOf(step), place: to + 1, count: steps.length }), control ? { id: step.id, control } : undefined)
  }
  function drop(id: string, at: RowPlace) {
    const step = steps.find(item => item.id === id), target = steps.find(item => item.id === at.id)
    if (!step || !target || step === target) return
    move(step, steps.filter(item => item !== step).indexOf(target) + (at.after ? 1 : 0))
  }
  const byKey = (event: KeyboardEvent, step: PipelineStep, index: number) => {
    if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return
    event.preventDefault()
    move(step, index + (event.key === 'ArrowUp' ? -1 : 1), 'handle')
  }
  const alsoRuns = (info: StepInfo) => {
    const other = info.job && jobs.find(item => item.type === info.job && item.enabled && item.owner === 'solum_daemon')
    return other && <p className="muted">{t('The same also runs as a job of its own: {when}.', { when: describeSchedule(other.schedule, locale, t) })}</p>
  }
  const open = catalog.filter(info => info.twice || !steps.some(({ kind }) => kind === info.kind))
  const add = (info: StepInfo) => {
    setAdding(false)
    if (info.pass) { clear(); setAllowing({ info }); return }
    if (info.kind === 'prompt') { clear(); setWriting({ first: { name: '', prompt: '', modelId: '', onDevice: false } }); return }
    void change([...steps, { kind: info.kind, enabled: true, onFailure: 'continue' }], t('{step} was added at the end.', { step: t(info.title) }))
  }
  const savePrompt = async (prompt: PromptSettings) => {
    const { of } = writing!
    const done = of ? await patch(of, { prompt }, t('{step} was changed.', { step: prompt.name }))
      : await change([...steps, { kind: 'prompt', enabled: true, onFailure: 'continue', prompt }], t('{step} was added at the end.', { step: prompt.name }))
    if (done) setWriting(undefined)
  }
  const savePass = async (pass: PassSettings) => {
    const { info, step } = allowing!, name = t(info.title)
    const done = step ? await patch(step, { pass }, t('{step} was changed.', { step: name }))
      : await change([...steps, { kind: info.kind, enabled: true, onFailure: 'continue', pass }], t('{step} was added at the end.', { step: name }))
    if (done) setAllowing(undefined)
  }
  const isStale = (step: PipelineStep) => !!step.pass && !!offer && (!offer.keeper?.self || offer.yes[infoOf(step).pass!]?.[step.pass.modelId] !== step.pass.yes)
  const remove = (step: PipelineStep, index: number) => {
    const next = steps[index + 1] ?? steps[index - 1]
    setRemoving(undefined)
    void change(steps.filter(item => item !== step), t('{step} was removed.', { step: nameOf(step) }), next && { id: next.id, control: 'handle' })
  }
  const goes = resetting?.steps.filter(step => !resetting.defaults.some(({ id }) => id === step.id)) ?? []
  const back = resetting?.defaults.filter(step => !resetting.steps.some(({ id, enabled }) => id === step.id && enabled)) ?? []
  const working = pipeline.running
  const words = said || (working && working.id === stopped ? t('The run ends after the steps that are at work.') : '')

  return <section className="space-y-3" aria-label={t('Steps of {job}', { job: jobName(job.id, job.type, job.name, t) })}>
    <div className="flex flex-wrap items-center gap-2"><h2 className="me-auto flex items-center gap-2"><ListTree className="text-accent"/>{t('Steps of {job}', { job: jobName(job.id, job.type, job.name, t) })} <span className="chip">{steps.length}</span></h2>
      {working && <><button className="btn" onClick={() => setShownRun(working.id)}><ScrollText/>{t('Watch this run')}</button>
        <button className="btn" onClick={() => void run('stop', async () => { await api.stopRun(job.id); setSaid(''); setStopped(working.id); await load() })}><Square/>{t('Stop')}</button></>}
      {!working && actions}</div>
    <p className="muted">{t('These steps run by themselves: {when}. Those that have nothing to do with each other run at the same time, and one that works on the same as a step above it waits for that. Drag one to another place, or use its arrows.', { when: describeSchedule(job.schedule, locale, t) })}
      {!job.enabled && ' ' + t('The job is off, so none of them runs.')}</p>
    <p className="muted">{t(NIGHTLY_MEMORY[nightlyMemoryOf(memory, workspaceDir).works])}</p>
    {working && <p className="muted">{t('It runs right now, with the steps that it began with. What you change counts from the next run on.')}</p>}
    {(failure || error && !writing && !allowing) && <p role="alert">{failure || error}</p>}
    {pipeline.warnings.map((warning, index) => <p key={index} className="warning rounded-lg p-3">{inLocale(warning, locale) ?? warning.key}</p>)}
    {/* Always there, because a screen reader hears only what changes in it. */}
    <p role="status" className={words ? 'muted' : 'sr-only'}>{words}</p>
    <ol className="space-y-3" ref={list}>{steps.map((step, index) => {
      const info = infoOf(step), name = nameOf(step), now = working?.steps.find(({ stepId, state }) => stepId === step.id && state !== 'off'), last = pipeline.last[step.id]
      // What it does right now, or what it did the last time.
      const shown = now && now.state !== 'waiting' ? now : last
      const handles = { 'data-step': step.id }
      return <li key={step.id} data-id={step.id} className={'card pipeline-step space-y-3 select-none' + (held === step.id ? ' cursor-grabbing opacity-70' : '')} data-off={!step.enabled || undefined} data-drop={over?.id === step.id ? (over.after ? 'after' : 'before') : undefined}
        onPointerDown={event => { if (!busy) hold(event, step.id) }}>
        <div className="flex items-center gap-2">
          <span role="button" tabIndex={0} className="icon pipeline-handle touch-none" {...handles} data-control="handle" aria-label={t('Move {step} with the arrow keys up and down', { step: name })} title={t('Drag, or use the arrow keys')} onKeyDown={event => byKey(event, step, index)}><GripVertical/></span>
          <h3 className="me-auto min-w-0 break-words"><span className="muted tabular-nums">{index + 1}</span> {name}</h3>
          {now && <StatePill state={now.state}/>}
          <Toggle label={t('Run {step}', { step: name })} checked={step.enabled} onChange={enabled => void patch(step, { enabled }, t(enabled ? '{step} is on.' : '{step} is off.', { step: name }))}/>
        </div>
        <p>{t(info.does)}</p>
        {now?.waits && <p className="muted">{waitText(now.waits, t, locale)}</p>}
        {step.prompt && <pre className="pipeline-text line-clamp-3">{step.prompt.prompt}</pre>}
        {alsoRuns(info)}
        {isStale(step) && <p className="warning rounded-lg p-3">{t('This step does nothing now: Solum does not keep the forest, or it is not the one that you said yes to. Look at it again.')}</p>}
        <dl className="pipeline-facts">
          <div><dt>{t('Goes in')}</dt>{info.reads.map(text => <dd key={text}>{t(text)}</dd>)}</div>
          <div><dt>{t('Comes out')}</dt>{info.writes.map(text => <dd key={text}>{t(text)}</dd>)}</div>
          <div><dt>{t('Model')}</dt><dd>{step.pass ? modelName(models, step.pass.modelId, t) : step.prompt ? modelName(models, step.prompt.modelId, t) + (step.prompt.onDevice ? ' · ' + t('Only on this computer') : '') : t(info.model === 'own' ? 'What you picked for this eval' : 'No model')}</dd></div>
          <div><dt><label htmlFor={'failure-' + step.id}>{t('If it fails')}</label></dt><dd><select id={'failure-' + step.id} className="field" value={step.onFailure}
            onChange={event => void patch(step, { onFailure: event.target.value as PipelineStep['onFailure'] }, t('{step} was changed.', { step: name }))}>
            <option value="stop">{t('Steps that wait for it do not run')}</option><option value="continue">{t('All other steps go on')}</option></select></dd></div>
        </dl>
        <div className="space-y-2">
          <p className="muted flex flex-wrap items-center gap-2">{!shown ? t('This step has not run yet.') : <>{shown === now ? t('Right now') : t('Last run: {date}', { date: shown.startedAt ? stamp(shown.startedAt, locale) : '—' })}
            {shown.startedAt && shown.finishedAt && <span className="tabular-nums">{duration(shown.startedAt, shown.finishedAt, locale)}</span>}{shown !== now && <StatePill state={shown.state}/>}</>}</p>
          {shown && <><Outcome run={shown}/><Counts info={info} run={shown}/></>}
        </div>
        {removing === step.id && <div role="group" aria-label={t('Remove {name}', { name })} className="space-y-2"><p>{t('Your prompt goes with the step. Runs from before keep it.')}</p>
          <div className="actions"><button className="btn" onClick={() => setRemoving(undefined)}>{t('Cancel')}</button>
            <button className="btn danger" onClick={() => remove(step, index)}>{t('Remove')}</button></div></div>}
        <div className="flex flex-wrap items-center gap-1">
          <button className="icon" {...handles} data-control="up" aria-disabled={index === 0} aria-label={t('Move {step} up', { step: name })} title={t('Move up')} onClick={() => move(step, index - 1, 'up')}><ArrowUp/></button>
          <button className="icon" {...handles} data-control="down" aria-disabled={index === steps.length - 1} aria-label={t('Move {step} down', { step: name })} title={t('Move down')} onClick={() => move(step, index + 1, 'down')}><ArrowDown/></button>
          {step.prompt && <><button className="icon" aria-label={t('Change {step}', { step: name })} title={t('Edit')} onClick={() => { clear(); setWriting({ of: step, first: step.prompt! }) }}><Pencil/></button>
            <button className="icon" aria-label={t('Make another like {step}', { step: name })} title={t('Duplicate')} onClick={() => { clear(); setWriting({ first: step.prompt! }) }}><Copy/></button></>}
          {step.pass && <button className="icon" aria-label={t('Look at {step} and its model', { step: name })} title={t('Model and yes')} onClick={() => { clear(); setAllowing({ info, step }) }}><FileCheck/></button>}
          <button className="icon me-auto" aria-label={t('Remove {name}', { name })} title={t('Remove')} onClick={() => step.prompt ? setRemoving(step.id) : remove(step, index)}><Trash2/></button>
          {shown && <button className="btn" aria-label={t('Log of {step}', { step: name })} onClick={() => setShownRun(shown.runId)}><ScrollText/>{t('Log')}</button>}
        </div>
      </li>
    })}</ol>
    {!steps.length && <p className="empty">{t('There is no step, so a run does nothing. Add one, or go back to the default.')}</p>}
    <div className="flex flex-wrap gap-2"><button className="btn" onClick={() => setAdding(true)}><Plus/>{t('Add a step')}</button>
      <button className="btn" disabled={pipeline.isDefault} onClick={() => { clear(); setResetting(pipeline) }}><RotateCcw/>{t('Back to the default')}</button></div>

    {adding && <Modal title={t('Add a step')} close={() => setAdding(false)}><ul className="divide-y">{open.map(info => <li key={info.kind} className="py-3 space-y-2">
      <div className="flex items-center gap-2"><strong className="font-medium me-auto">{t(info.title)}</strong><button className="btn" aria-label={t('Add {step}', { step: t(info.title) })} onClick={() => add(info)}><Plus/>{t('Add')}</button></div>
      <p className="muted">{t(info.does)}</p>{alsoRuns(info)}</li>)}</ul></Modal>}
    {writing && <PromptForm writing={writing} now={steps.find(({ id }) => id === writing.of?.id)} models={models} busy={busy === 'steps'} error={error} save={prompt => void savePrompt(prompt)} close={() => { clear(); setWriting(undefined) }}/>}
    {allowing && <PassForm info={allowing.info} step={allowing.step} busy={busy === 'steps'} error={error} save={pass => void savePass(pass)} close={() => { clear(); setAllowing(undefined) }}/>}
    {resetting && <Modal title={t('Back to the default')} close={() => setResetting(undefined)} busy={!!busy}><div className="space-y-4">
      {!!goes.length && <div><p>{t('These steps go:')}</p><ul className="pipeline-list">{goes.map(step => <li key={step.id}>{nameOf(step)}{step.prompt && <pre className="pipeline-text">{step.prompt.prompt}</pre>}</li>)}</ul></div>}
      {!!back.length && <div><p>{t('These steps come back or are on again:')}</p><ul className="pipeline-list">{back.map(step => <li key={step.id}>{nameOf(step)}</li>)}</ul></div>}
      <p>{t('The order, and what happens when a step fails, are as they were at first. The schedule, all runs and their logs stay.')}</p>
      <div className="actions"><button className="btn" disabled={!!busy} onClick={() => setResetting(undefined)}>{t('Cancel')}</button>
        <button className="btn danger" disabled={!!busy} onClick={() => void send(() => api.resetPipeline(job.id, resetting.version), t('The steps are the default again.')).then(() => setResetting(undefined))}>{t('Go back to the default')}</button></div>
    </div></Modal>}
    {shownRun && <RunView jobId={job.id} runId={shownRun} catalog={catalog} models={models} close={() => setShownRun(undefined)}/>}
  </section>
}
