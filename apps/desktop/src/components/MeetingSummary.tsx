import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ListChecks, LoaderCircle, Sparkles, Square } from 'lucide-react'
import { lineAt, placeText, summaryItems, writtenNotes } from '../../../../packages/core/src/meetings/notes'
import { leftOpen, tickItems } from '../../../../packages/core/src/meetings/todos'
import { SUMMARY_HEADINGS, summaryOf, transcriptOf, withinSummary, withSummary, type SpokenLine } from '../../../../packages/core/src/meetings/transcript'
import type { MeetingSummary as Summary } from '../../../../packages/core/src/meetings/summary'
import type { Bootstrap, OneDbRecord } from '../api'
import { formatNumber, useI18n } from '../i18n'
import { isChoosing } from '../../../../packages/core/src/settings/settings'
import { everyModel, MODE_NAMES } from '../modelChoice'
import { setTask } from '../markdown/editing'
import { useApi } from '../workspace'
import { Markdown } from './Markdown'
import { MeetingTodos, tasksOfMeeting } from './MeetingTodos'
import { ModelPicker, OnDeviceSwitch } from './ModelPicker'
import { useLearnChoice } from './LearnConsent'
import { RulesUsed } from './RulesUsed'
import { errorMessage, type useAction } from './ui'

const LOCAL = 'solum-local'

/** A summary that is being made, or is made and not saved yet. `of` is the meeting as it was when it was asked for. */
export interface SummaryWork { of: { title: string; body: string }; busy?: boolean; text?: string; from?: Pick<Summary, 'modelsUsed' | 'rules' | 'withheld'>; problem?: string }

/** By meeting, and beside the page of one, so nothing is lost by a look at another meeting. */
/** Notes beside the transcript can change, but not what the summary is about, and not one that somebody else has saved. */
const sameSource = (a: SummaryWork['of'], b: SummaryWork['of']) => a.title === b.title && (a.body === b.body
  || summaryOf(a.body) === summaryOf(b.body) && JSON.stringify(transcriptOf(a.body)) === JSON.stringify(transcriptOf(b.body)))

export function useSummaries() {
  const api = useApi()
  const { t, locale } = useI18n()
  const [work, setWork] = useState<Record<string, SummaryWork>>({})
  const running = useRef(new Map<string, AbortController>())
  useEffect(() => () => running.current.forEach(controller => controller.abort()), [])
  const set = useCallback((id: string, next?: SummaryWork) => setWork(({ [id]: _, ...rest }) => next ? { ...rest, [id]: next } : rest), [])
  const make = async (meeting: OneDbRecord, modelId: string, onDevice: boolean) => {
    if (running.current.has(meeting.id)) return
    const controller = new AbortController()
    running.current.set(meeting.id, controller)
    const of = { title: meeting.title, body: meeting.body }
    set(meeting.id, { of, busy: true })
    try {
      const { summary: { modelsUsed, rules, withheld, ...notes } } = await api.summarize(meeting.id, { seen: of, modelId, onDevice }, controller.signal)
      const text = writtenNotes(notes, locale)
      if (!controller.signal.aborted) set(meeting.id, text ? { of, text, from: { modelsUsed, rules, withheld } } : { of, problem: t('Nothing was found that stands out.') })
    } catch (failure) {
      set(meeting.id, controller.signal.aborted ? undefined : { of, problem: errorMessage(failure) })
    } finally { running.current.delete(meeting.id) }
  }
  return { work, set, make, stop: (id: string) => running.current.get(id)?.abort() }
}

export function MeetingSummary({ meeting, lines, jump, data, defaultModel, summaries, busy, run }: {
  meeting: OneDbRecord; lines: SpokenLine[]; /** Shows a line of the transcript, and plays the recording from there when there is one. */ jump: (line: number) => void; data: Bootstrap; defaultModel: string; summaries: ReturnType<typeof useSummaries>; busy: boolean; run: ReturnType<typeof useAction>['run']
}) {
  const { t, locale } = useI18n()
  const api = useApi()
  const learn = useLearnChoice(data)
  const saved = summaryOf(meeting.body)
  const work = summaries.work[meeting.id]
  // Not the default of the workspace, because that may be a model somewhere else.
  const [picked, setPicked] = useState(LOCAL)
  const [onDevice, setOnDevice] = useState(false)
  const modelId = picked || defaultModel
  const model = everyModel(data).find(({ id }) => id === modelId)
  // Whatever is said to stay here is also asked for that way, so solumd refuses if the model has moved elsewhere since.
  const here = onDevice || modelId === LOCAL || model?.kind === 'local'
  const count = formatNumber(locale, lines.reduce((sum, { text }) => sum + text.length, 0))
  const nameOf = (id: string) => everyModel(data).find(item => item.id === id)?.name ?? id
  const stale = !!work && !sameSource(work.of, meeting)
  // Only over the meeting as it is on the screen, where the user can compare them.
  const save = () => run('summary', async () => {
    await api.update(meeting.id, { body: withSummary(meeting.body, work!.text!, SUMMARY_HEADINGS[locale]) }, { title: meeting.title, body: meeting.body })
    summaries.set(meeting.id)
  })
  // Only places that the transcript has now. Any other stays the text that it is.
  const places = useMemo(() => new Map(summaryItems(meeting.body).flatMap(item => item.places).flatMap(place => {
    const line = lineAt(lines, place)
    return line === undefined ? [] : [[placeText(place), () => jump(line)] as const]
  })), [meeting.body, lines, jump])
  const open = leftOpen(meeting.body, new Set(tasksOfMeeting(data.records, meeting.id).map(task => task.properties.meetingTodo)))
  const change = (body: string) => run('summary', () => api.update(meeting.id, { body }, { body: meeting.body }))
  const tick = busy ? undefined : (line: number, done: boolean) => void change(withinSummary(meeting.body, summary => setTask(summary, line, done) ?? summary))
  if (!lines.length && !saved && !work) return null
  return <section className="space-y-3" aria-label={t('Summary')}>
    <h3>{t('Summary')}</h3>
    {saved && work?.text === undefined && <><Markdown text={saved} citations={places} note={{ records: data.records, tick }}/><MeetingTodos key={meeting.id} meeting={meeting} records={data.records} busy={busy} run={run}/>
      {!!open.length && <div className="flex flex-wrap items-center gap-2"><span className="muted">{t('Not dealt with yet: {count}', { count: formatNumber(locale, open.length) })}</span>
        <button type="button" className="btn" disabled={busy} onClick={() => void change(tickItems(meeting.body, open.map(({ line }) => line), true))}><ListChecks/>{t('Tick the rest')}</button></div>}</>}
    {work?.text !== undefined ? <>
      <p className="muted">{work.from!.modelsUsed.every(id => id === LOCAL) ? t('Solum picked these sentences without a model. It can miss things. Change what you like, and save it.')
        : t('Written by {model}. Check it before you save it.', { model: work.from!.modelsUsed.map(nameOf).join(', ') })}</p>
      {!!work.from!.withheld && <p className="muted">{t('Lines that were not sent because of your excluded words: {count}.', { count: formatNumber(locale, work.from!.withheld) })}</p>}
      {!!work.from!.rules.length && <RulesUsed ids={work.from!.rules} models={data.models}/>}
      {stale && <p role="alert">{t('The name, the transcript or the summary of this meeting has changed since this was written. Compare them before you save it, or discard it and summarize again.')}</p>}
      <textarea className="field" rows={12} aria-label={t('Summary')} value={work.text} onChange={event => summaries.set(meeting.id, { ...work, text: event.target.value })}/>
      <div className="actions"><button className="btn" disabled={busy} onClick={() => summaries.set(meeting.id)}>{t('Discard')}</button>
        <button className="btn primary" disabled={busy || !work.text.trim()} onClick={() => void save()}>{t(stale ? 'Save it anyway' : saved ? 'Replace the summary' : 'Save the summary')}</button></div>
    </> : work?.busy ? <div className="flex flex-wrap items-center gap-2"><p role="status" className="flex items-center gap-2"><LoaderCircle className="animate-spin"/>{t('Writing the summary…')}</p>
        <button className="btn" onClick={() => summaries.stop(meeting.id)}><Square/>{t('Stop')}</button></div>
      : !!lines.length && <>
        {work?.problem && <p role="alert">{work.problem}</p>}
        <div className="flex flex-wrap items-center gap-3">
          <ModelPicker models={data.models} every={everyModel(data)} label={t('Model for summaries')} picked={picked} defaultModel={defaultModel} disabled={false} onChange={setPicked} learn={learn}/>
          <OnDeviceSwitch checked={onDevice} disabled={false} onChange={setOnDevice}/>
          <button className="btn" onClick={() => void summaries.make(meeting, modelId, here)}><Sparkles/>{t('Summarize')}</button>
        </div>
        <p className="muted">{modelId === LOCAL ? t('Solum picks the sentences that sound like a decision or something to do. No model gets the transcript.')
          : here ? t('The transcript stays on this computer.')
          : isChoosing(modelId) ? t('{mode} gives the name of the meeting and the whole transcript, {count} characters, to the models that it picks. A long one goes in parts, and more than one model can get them.', { mode: t(MODE_NAMES[modelId]), count })
          : t('{model} gets the name of the meeting and the whole transcript, {count} characters.', { model: nameOf(modelId), count })}</p>
      </>}
  </section>
}
