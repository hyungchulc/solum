import { useCallback, useEffect, useRef, useState } from 'react'
import { LoaderCircle, Sparkles, Square } from 'lucide-react'
import { SUMMARY_HEADINGS, summaryOf, withSummary, type SpokenLine } from '../../../../packages/core/src/meetings/transcript'
import type { MeetingSummary as Summary } from '../../../../packages/core/src/meetings/summary'
import type { Bootstrap, OneDbRecord } from '../api'
import { formatNumber, useI18n, type MessageKey } from '../i18n'
import { useApi } from '../workspace'
import { Markdown } from './Markdown'
import { ModelPicker, OnDeviceSwitch } from './ModelPicker'
import { RulesUsed } from './RulesUsed'
import { errorMessage, type useAction } from './ui'

const LOCAL = 'solum-local'

/** A summary that is being made, or is made and not saved yet. */
export interface SummaryWork { busy?: boolean; text?: string; from?: Pick<Summary, 'modelsUsed' | 'rules'>; problem?: string }

/** By meeting, and beside the page of one, so nothing is lost by a look at another meeting. */
export function useSummaries() {
  const api = useApi()
  const { t } = useI18n()
  const [work, setWork] = useState<Record<string, SummaryWork>>({})
  const running = useRef(new Map<string, AbortController>())
  useEffect(() => () => running.current.forEach(controller => controller.abort()), [])
  const set = useCallback((id: string, next?: SummaryWork) => setWork(({ [id]: _, ...rest }) => next ? { ...rest, [id]: next } : rest), [])
  const make = async (meeting: OneDbRecord, modelId: string, onDevice: boolean) => {
    if (running.current.has(meeting.id)) return
    const controller = new AbortController()
    running.current.set(meeting.id, controller)
    set(meeting.id, { busy: true })
    try {
      const { summary: { decisions, todos, points, modelsUsed, rules } } = await api.summarize(meeting.id, { seen: meeting.body, modelId, onDevice }, controller.signal)
      const list = (name: MessageKey, items: string[]) => items.length ? [`**${t(name)}**\n\n${items.map(item => '- ' + item).join('\n')}`] : []
      const text = [...list('Decisions', decisions), ...list('To do', todos), ...list('Main points', points)].join('\n\n')
      if (!controller.signal.aborted) set(meeting.id, text ? { text, from: { modelsUsed, rules } } : { problem: t('Nothing was found that stands out.') })
    } catch (failure) {
      set(meeting.id, controller.signal.aborted ? undefined : { problem: errorMessage(failure) })
    } finally { running.current.delete(meeting.id) }
  }
  return { work, set, make, stop: (id: string) => running.current.get(id)?.abort() }
}

export function MeetingSummary({ meeting, lines, data, defaultModel, summaries, busy, run }: {
  meeting: OneDbRecord; lines: SpokenLine[]; data: Bootstrap; defaultModel: string; summaries: ReturnType<typeof useSummaries>; busy: boolean; run: ReturnType<typeof useAction>['run']
}) {
  const { t, locale } = useI18n()
  const api = useApi()
  const saved = summaryOf(meeting.body)
  const work = summaries.work[meeting.id]
  // Not the default of the workspace, because that may be a model somewhere else.
  const [picked, setPicked] = useState(LOCAL)
  const [onDevice, setOnDevice] = useState(false)
  const modelId = picked || defaultModel
  const model = data.models.find(({ id }) => id === modelId)
  // Whatever is said to stay here is also asked for that way, so solumd refuses if the model has moved elsewhere since.
  const here = onDevice || modelId === LOCAL || model?.kind === 'local'
  const count = formatNumber(locale, lines.reduce((sum, { text }) => sum + text.length, 0))
  const nameOf = (id: string) => data.models.find(item => item.id === id)?.name ?? id
  const save = () => run('summary', async () => {
    await api.update(meeting.id, { body: withSummary(meeting.body, work!.text!, SUMMARY_HEADINGS[locale]) }, { body: meeting.body })
    summaries.set(meeting.id)
  })
  if (!lines.length && !saved && !work) return null
  return <section className="space-y-3" aria-label={t('Summary')}>
    <h3>{t('Summary')}</h3>
    {saved && work?.text === undefined && <Markdown text={saved}/>}
    {work?.text !== undefined ? <>
      <p className="muted">{work.from!.modelsUsed.every(id => id === LOCAL) ? t('Solum picked these sentences without a model. It can miss things. Change what you like, and save it.')
        : t('Written by {model}. Check it before you save it.', { model: work.from!.modelsUsed.map(nameOf).join(', ') })}</p>
      {!!work.from!.rules.length && <RulesUsed ids={work.from!.rules} models={data.models}/>}
      <textarea className="field" rows={12} aria-label={t('Summary')} value={work.text} onChange={event => summaries.set(meeting.id, { ...work, text: event.target.value })}/>
      <div className="actions"><button className="btn" disabled={busy} onClick={() => summaries.set(meeting.id)}>{t('Discard')}</button>
        <button className="btn primary" disabled={busy || !work.text.trim()} onClick={() => void save()}>{t(saved ? 'Replace the summary' : 'Save the summary')}</button></div>
    </> : work?.busy ? <div className="flex flex-wrap items-center gap-2"><p role="status" className="flex items-center gap-2"><LoaderCircle className="animate-spin"/>{t('Writing the summary…')}</p>
        <button className="btn" onClick={() => summaries.stop(meeting.id)}><Square/>{t('Stop')}</button></div>
      : !!lines.length && <>
        {work?.problem && <p role="alert">{work.problem}</p>}
        <div className="flex flex-wrap items-center gap-3">
          <ModelPicker models={data.models} label={t('Model for summaries')} picked={picked} defaultModel={defaultModel} disabled={false} onChange={setPicked}/>
          <OnDeviceSwitch checked={onDevice} disabled={false} onChange={setOnDevice}/>
          <button className="btn" onClick={() => void summaries.make(meeting, modelId, here)}><Sparkles/>{t('Summarize')}</button>
        </div>
        <p className="muted">{modelId === LOCAL ? t('Solum picks the sentences that sound like a decision or something to do. No model gets the transcript.')
          : here ? t('The transcript stays on this computer.')
          : t('{model} gets the name of the meeting and the whole transcript, {count} characters.', { model: modelId === 'auto' ? t('the model that Auto picks') : nameOf(modelId), count })}</p>
      </>}
  </section>
}
