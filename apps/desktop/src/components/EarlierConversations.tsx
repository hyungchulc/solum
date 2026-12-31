import { useEffect, useRef, useState } from 'react'
import { LoaderCircle, Square, Undo2 } from 'lucide-react'
import type { AgentHistorySource, Bootstrap, HistoryPagesPreview, HistoryRun } from '../api'
import { defaultModelOf, isChoosing } from '../../../../packages/core/src/settings/settings'
import { formatDate, formatNumber, useI18n, type MessageKey } from '../i18n'
import { errorText } from '../i18n/said'
import { MODE_NAMES } from '../modelChoice'
import { useApi } from '../workspace'
import { useLearnChoice } from './LearnConsent'
import { ModelPicker, OnDeviceSwitch } from './ModelPicker'
import { formatBytes } from './StoragePanel'
import { errorMessage, useAction, type ViewProps } from './ui'

const LOCAL = 'solum-local'
const PERIODS = [['30', 'The last 30 days'], ['90', 'The last 90 days'], ['365', 'The last year'], ['', 'Everything']] as const satisfies readonly (readonly [string, MessageKey])[]
const WHY: Record<AgentHistorySource['state'], MessageKey> = { available: 'Available', missing: 'Nothing found', denied: 'This computer does not let Solum read it', unsupported: 'Solum cannot read this one yet' }
const PAGE_STATES: Record<HistoryRun['pages'][number]['state'], MessageKey> = { making: 'Not made yet', pending: 'Waits for your yes', saved: 'Saved', rejected: 'Rejected', gone: 'Not there any more', unknown: 'Its memory is not connected' }
/** Counts of what stays out, in the order in which they matter to somebody who decides. */
const LEFT_OUT: [keyof HistoryPagesPreview['counts'], MessageKey][] = [
  ['excluded', 'Outside of these days, in a folder that you left out, or with a word that you left out: {count}'],
  ['otherPeople', 'In the home folder of another person on this computer: {count}'], ['private', 'Marked as private: {count}'],
  ['data', 'What tools were asked and answered: {count}'], ['leftOut', 'Instructions and work of the programs themselves: {count}'],
  ['duplicates', 'Brought in before, or there twice: {count}'], ['malformed', 'Lines that cannot be read: {count}'], ['unreadable', 'Files that cannot be read: {count}'],
]
const dayBefore = (days: number) => { const day = new Date(Date.now() - days * 86_400_000); return new Date(day.getTime() - day.getTimezoneOffset() * 60_000).toISOString().slice(0, 10) }

interface Choice { sources: { id: string; path?: string }[]; scope: { since?: string; excludeTerms: string[]; excludeProjects: string[] } }

/** Who gets the text. Without a model at first, because nobody has chosen one for this yet. */
function useMaker(data: Bootstrap, start = { modelId: LOCAL, onDevice: false }) {
  const [picked, setPicked] = useState(start.modelId), [onDevice, setOnDevice] = useState(start.onDevice)
  const defaultModel = defaultModelOf(data.settings.models), modelId = picked || defaultModel, model = data.models.find(({ id }) => id === modelId)
  // Whatever is said to stay here is also asked for that way, so solumd refuses if the model has moved elsewhere since.
  return { picked, setPicked, setOnDevice, onDevice, defaultModel, modelId, here: modelId !== LOCAL && (onDevice || model?.kind === 'local'), name: model?.name ?? modelId }
}

function Maker({ data, maker, requests, characters, disabled }: { data: Bootstrap; maker: ReturnType<typeof useMaker>; requests?: number; characters?: number; disabled: boolean }) {
  const { t, locale } = useI18n(), learn = useLearnChoice(data), { modelId, here, name } = maker
  const count = formatNumber(locale, characters ?? 0)
  return <div className="space-y-2">
    <div className="flex flex-wrap items-center gap-3">
      <ModelPicker models={data.models} label={t('Who writes the pages')} picked={maker.picked} defaultModel={maker.defaultModel} disabled={disabled} onChange={maker.setPicked} learn={learn}/>
      {modelId !== LOCAL && <OnDeviceSwitch checked={maker.onDevice} disabled={disabled} onChange={maker.setOnDevice}/>}
    </div>
    <p className="muted">{modelId === LOCAL ? t('No model gets anything. Each page only lists the days, the program and how each conversation began.')
      : characters === undefined ? here ? t('The conversations stay on this computer.') : isChoosing(modelId) ? t('{mode} gives what is left of the conversations to the models that it picks.', { mode: t(MODE_NAMES[modelId]) }) : t('{model} gets what is left of the conversations.', { model: name })
      : here ? t('A model on this computer reads the conversations, {count} characters. They stay here.', { count })
      : isChoosing(modelId) ? t('{mode} gives the conversations, {count} characters, to the models that it picks. More than one can get them.', { mode: t(MODE_NAMES[modelId]), count })
      : t('{model} gets the conversations, {count} characters. They leave this computer when it runs elsewhere.', { model: name, count })}
      {modelId !== LOCAL && requests !== undefined && ` ${t('Requests to the model: {count}', { count: formatNumber(locale, requests) })}`}</p>
  </div>
}

function Preview({ data, preview, choice, busy, again, make }: {
  data: Bootstrap; preview: HistoryPagesPreview; choice: Choice; busy: boolean; again: (excludeProjects: string[]) => void; make: (maker: { modelId: string; onDevice: boolean }) => void
}) {
  const { t, locale } = useI18n(), maker = useMaker(data), { counts, projects } = preview
  const [out, setOut] = useState<string[]>(choice.scope.excludeProjects)
  const changed = out.length !== choice.scope.excludeProjects.length || out.some(folder => !choice.scope.excludeProjects.includes(folder))
  const toggle = (folder: string) => setOut(out.includes(folder) ? out.filter(other => other !== folder) : [...out, folder])
  const day = (at: string) => formatDate(locale, at), number = (value: number) => formatNumber(locale, value), sum = (of: 'requests' | 'characters') => projects.reduce((all, project) => all + project[of], 0)
  const left = LEFT_OUT.filter(([name]) => counts[name] > 0)
  return <div role="group" aria-label={t('What would come in')} className="card space-y-3" aria-live="polite">
    <h4>{t('What would come in')}</h4>
    {counts.records ? <p>{t('Conversations: {conversations} · Messages: {messages} · From {from} to {until}', { conversations: number(counts.sessions), messages: number(counts.records), from: day(preview.since!), until: day(preview.until!) })}</p> : <p>{t('Nothing is left to bring in with this choice.')}</p>}
    {!!(projects.length + out.length) && <fieldset className="space-y-1" disabled={busy}><legend>{t('One page for each folder')}</legend>
      {projects.map(({ folder, name, sessions, since, until }) => <label key={folder} className="flex items-start gap-2"><input type="checkbox" checked={!out.includes(folder)} onChange={() => toggle(folder)}/>
        <span className="min-w-0 break-words">{name} <span className="muted">{t('Conversations: {count}', { count: number(sessions) })} · {since.slice(0, 10) === until.slice(0, 10) ? day(until) : `${day(since)} – ${day(until)}`}<span className="block font-mono break-all">{folder}</span></span></span></label>)}
      {choice.scope.excludeProjects.map(folder => <label key={folder} className="flex items-start gap-2"><input type="checkbox" checked={!out.includes(folder)} onChange={() => toggle(folder)}/><span className="muted font-mono break-all">{folder || t('Conversations without a folder')}</span></label>)}
    </fieldset>}
    {(!!left.length || counts.redacted > 0) && <div><h4>{t('Left out')}</h4><ul className="list-disc pl-5">
      {left.map(([name, text]) => <li key={name}>{t(text, { count: number(counts[name]) })}</li>)}
      {counts.redacted > 0 && <li>{t('Messages in which something that looks like a password or key is covered: {count}', { count: number(counts.redacted) })}</li>}
    </ul></div>}
    <p className="muted">{t('Solum finds passwords and keys by their form, so it can miss one. Look at each page before you approve it.')}</p>
    {changed ? <button type="button" className="btn" disabled={busy} onClick={() => again(out)}>{t('Show it with these folders')}</button>
      : preview.readOnly ? <p role="alert">{t('Solum only reads the memory in use, so it can propose nothing there. Switch to a memory of Solum first.')}</p>
      : !!projects.length && <>
        <Maker data={data} maker={maker} requests={sum('requests')} characters={sum('characters')} disabled={busy}/>
        {maker.modelId !== LOCAL && preview.shortened > 0 && <p className="muted">{t('Of very long messages, the model gets the first 4,000 characters: {count}', { count: number(preview.shortened) })}</p>}
        <button type="button" className="btn primary" disabled={busy} onClick={() => make({ modelId: maker.modelId, onDevice: maker.here })}>{t('Propose these pages: {count}', { count: number(projects.length) })}</button>
      </>}
  </div>
}

function Run({ data, run, busy, act }: { data: Bootstrap; run: HistoryRun; busy: boolean; act: { stop: () => void; goOn: (maker: { modelId: string; onDevice: boolean }) => void; takeBack: () => void } }) {
  const { t, locale } = useI18n(), [asked, setAsked] = useState(false), maker = useMaker(data, { modelId: run.maker.modelId, onDevice: !!run.maker.onDevice })
  const has = (state: HistoryRun['pages'][number]['state']) => run.pages.filter(page => page.state === state).length
  return <article className="card space-y-3" aria-label={t('Pages from {date}', { date: formatDate(locale, run.startedAt) })}>
    <h4>{t('Pages from {date}', { date: formatDate(locale, run.startedAt) })}</h4>
    {run.state === 'working' ? <div className="flex flex-wrap items-center gap-2"><p role="status" className="flex items-center gap-2"><LoaderCircle className="animate-spin"/>{t('Making the pages: step {done} of {steps}', { done: run.done, steps: run.steps })}</p>
        <button type="button" className="btn" disabled={busy} onClick={act.stop}><Square/>{t('Stop')}</button></div>
      : run.state === 'done' ? <p role="status">{t('Waiting for your yes in Memory: {pending} · Saved: {saved}', { pending: has('pending'), saved: has('saved') })}</p>
      : <>
        <p role={run.state === 'failed' ? 'alert' : 'status'}>{t('Stopped after step {done} of {steps}.', { done: run.done, steps: run.steps })}{run.problem && ` ${errorText(run.problem.error, run.problem.text, locale)}`}</p>
        <Maker data={data} maker={maker} disabled={busy}/>
        <button type="button" className="btn primary" disabled={busy} onClick={() => act.goOn({ modelId: maker.modelId, onDevice: maker.here })}>{t('Go on')}</button>
      </>}
    {run.state === 'working' && <p className="muted">{t('You can close this window. It goes on, also after a restart, and takes in nothing that has come since.')}</p>}
    <ul>{run.pages.map(({ name, folder, path, state }) => <li key={folder} className="flex flex-wrap gap-2"><span className="break-all">{path ?? name}</span><span className="muted">{t(PAGE_STATES[state])}</span></li>)}</ul>
    {asked ? <div role="group" aria-label={t('Take it all back')} className="space-y-2">
      <p>{t('The proposals and pages from this go out of the memory again, and Solum forgets the conversations that it read for them. A page that was changed since then stays. The conversations themselves are not touched.')}</p>
      <div className="actions"><button type="button" className="btn" disabled={busy} onClick={() => setAsked(false)}>{t('Cancel')}</button><button type="button" className="btn danger" disabled={busy} onClick={act.takeBack}>{t('Take it all back')}</button></div>
    </div> : <button type="button" className="btn" disabled={busy} onClick={() => setAsked(true)}><Undo2/>{t('Take it all back')}</button>}
  </article>
}

/** Nothing is looked for before the button, nothing is read before the choice, and nothing is in the memory before a yes to each page. */
export function EarlierConversations({ data, refresh }: ViewProps) {
  const api = useApi(), { t, locale } = useI18n(), { busy, error, run: act } = useAction()
  const [runs, setRuns] = useState<HistoryRun[]>(), [problem, setProblem] = useState(''), [kept, setKept] = useState<string[]>()
  const [sources, setSources] = useState<AgentHistorySource[]>(), [picked, setPicked] = useState<string[]>([])
  const [exported, setExported] = useState(''), [days, setDays] = useState('90'), [words, setWords] = useState('')
  const [shown, setShown] = useState<{ choice: Choice; preview: HistoryPagesPreview }>()
  const working = runs?.some(({ state }) => state === 'working') ?? false, unfinished = runs?.some(({ state }) => state !== 'done')
  const latest = useRef(refresh)
  latest.current = refresh

  useEffect(() => {
    let here = true
    // The first look, and then again and again while it is at work. The review in Memory gets each page as it comes.
    const look = () => api.historyRuns().then(next => { if (here) { setRuns(next); setProblem('') } }, failure => { if (here) setProblem(errorMessage(failure)) })
    void look()
    const timer = working ? setInterval(() => void look(), 1500) : undefined
    return () => { here = false; clearInterval(timer) }
  }, [api, working])
  const made = runs?.reduce((sum, { pages }) => sum + pages.filter(({ state }) => state !== 'making').length, 0), before = useRef<number>(undefined)
  useEffect(() => {
    if (made === undefined) return
    if (before.current !== undefined && before.current !== made) void latest.current()
    before.current = made
  }, [made])

  const change = (then: () => void) => { then(); setShown(undefined) }
  const show = (excludeProjects: string[]) => act('show', async () => {
    const choice: Choice = {
      sources: (sources ?? []).filter(({ id, state }) => state === 'available' && picked.includes(id)).map(({ id, kind, root }) => ({ id, ...(kind === 'export' && { path: root }) })),
      scope: { ...(days && { since: dayBefore(Number(days)) }), excludeTerms: words.split(',').map(word => word.trim()).filter(Boolean), excludeProjects },
    }
    setShown(undefined)
    setShown({ choice, preview: await api.previewHistories({ ...choice, language: locale }) })
  })
  return <div className="space-y-4 p-4">
    <p className="muted">{t('Your earlier conversations with Claude Code and Codex on this computer can become pages of your memory, so that Solum does not start with nothing. Solum reads only what you choose here, and each page waits for your yes.')}</p>
    {kept && <p role="status">{kept.length ? t('Taken back. These pages stay, because they were changed since or their earlier version is gone: {pages}', { pages: kept.join(', ') }) : t('Taken back.')}</p>}
    {runs?.map(run => <Run key={run.receipt + run.state} data={data} run={run} busy={!!busy} act={{
      stop: () => void act('stop', async () => setRuns(await api.stopHistories(run.receipt))),
      goOn: maker => void act('go', async () => setRuns(await api.goOnWithHistories(run.receipt, maker))),
      takeBack: () => void act('back', async () => { const { runs, result } = await api.takeBackHistories(run.receipt); setRuns(runs); setKept(result.kept); setShown(undefined); await refresh() }),
    }}/>)}
    {!unfinished && runs && <>
      <form className="flex flex-wrap items-end gap-2" onSubmit={event => { event.preventDefault(); void act('look', async () => { change(() => setPicked([])); setKept(undefined); setSources(await api.lookForHistories(exported.trim() || undefined)) }) }}>
        <label className="flex-1 min-w-52">{t('An export of ChatGPT or Claude, too (optional)')}<input className="field" value={exported} disabled={!!busy} spellCheck={false} placeholder={t('Folder, zip or JSON file')} onChange={event => setExported(event.target.value)}/></label>
        <button className="btn" disabled={!!busy}>{t(busy === 'look' ? 'Looking…' : 'Look for conversations')}</button>
      </form>
      {sources && <form className="space-y-3" onSubmit={event => { event.preventDefault(); void show([]) }}>
        <fieldset className="space-y-1" disabled={!!busy}><legend>{t('Which of these may Solum read?')}</legend>
          {sources.map(({ id, name, state, root, files, sessions, bytes, since, until }) => <label key={id} className="flex items-start gap-2">
            <input type="checkbox" disabled={state !== 'available'} checked={picked.includes(id)} onChange={() => change(() => setPicked(picked.includes(id) ? picked.filter(other => other !== id) : [...picked, id]))}/>
            <span className="min-w-0">{name} <span className="muted">{state !== 'available' ? t(WHY[state]) : [sessions ? t('Conversations: {count}', { count: formatNumber(locale, sessions) }) : t('Files: {count}', { count: formatNumber(locale, files) }), formatBytes(locale, bytes), ...(since && until ? [`${formatDate(locale, since)} – ${formatDate(locale, until)}`] : [])].join(' · ')}<span className="block font-mono break-all">{root}</span></span></span></label>)}
        </fieldset>
        <div className="flex flex-wrap items-end gap-3">
          <label>{t('From when')}<select className="field" value={days} disabled={!!busy} onChange={event => change(() => setDays(event.target.value))}>{PERIODS.map(([value, name]) => <option key={value} value={value}>{t(name)}</option>)}</select></label>
          <label className="flex-1 min-w-52">{t('Leave out messages with these words')}<input className="field" value={words} disabled={!!busy} placeholder={t('Separated by commas')} onChange={event => change(() => setWords(event.target.value))}/></label>
          <button className="btn" disabled={!!busy || !picked.length}>{t(busy === 'show' ? 'Looking…' : 'Show what would come in')}</button>
        </div>
        <p className="muted">{t('The words from Privacy that keep notifications out count here, too.')}</p>
      </form>}
      {shown && <Preview key={shown.preview.receipt} data={data} preview={shown.preview} choice={shown.choice} busy={!!busy} again={folders => void show(folders)} make={maker => void act('start', async () => {
        setKept(undefined)
        try { setRuns(await api.startHistories({ ...shown.choice, language: locale, receipt: shown.preview.receipt, ...maker })); setShown(undefined); setSources(undefined); setPicked([]) }
        // What was shown is over. The next look shows what is there now.
        catch (failure) { setShown(undefined); throw failure }
      })}/>}
    </>}
    {(error || problem) && <p role="alert">{error || problem}</p>}
  </div>
}
