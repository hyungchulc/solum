import { useEffect, useRef, useState } from 'react'
import { LoaderCircle, MessageCircleQuestion, Square } from 'lucide-react'
import { CAPTION_LIMITS, WEB_MODELS, type TurnSource } from '../../../../packages/core/src/captions/captions'
import type { Bootstrap, ToolCall, ToolStep } from '../api'
import { linesBefore, type StaysHere } from '../captions'
import { formatNumber, useI18n } from '../i18n'
import type { SpeechState } from '../speech'
import { useApi } from '../workspace'
import { AllowCall, alwaysOf, isAlways, ToolsUsed, useMyTools, type Decision } from './ChatTools'
import { Markdown } from './Markdown'
import { RulesUsed } from './RulesUsed'
import { modelName } from '../modelChoice'
import { Disclosure, errorMessage } from './ui'

interface Given { id: number; about: string; answer: string; modelUsed: string; withheld: number; rules: number[]; sources: TurnSource[]; searched?: string[]; tools: ToolStep[]; leftOut: number }
const KEPT = 20

/**
 * Answers to what was said last. What an answer was about is not sent again, and nothing is stored. By itself it asks only while
 * `byItself` is on, once for each pause, and never again after a failure.
 */
export function useTurnHelp({ heard, modelId, onDevice, pauseMs, looking, session, apart }: { /** Said while an app was in front that the user has excluded. Only looked at, and never part of a question. */ apart: StaysHere; /** Solum is incognito: no tools, and records and memory only when the user lets it. */ session?: { reads: boolean };  heard: SpeechState; modelId: string; onDevice: boolean; pauseMs: number; /** The options are open, so what they offer is looked up again. */ looking: boolean }) {
  const api = useApi()
  const [allowed, setAllowed] = useState<string>(), [asking, setAsking] = useState(false)
  const [given, setGiven] = useState<Given[]>([]), [problem, setProblem] = useState<unknown>()
  /** The last line that an answer was about. */
  const [done, setDone] = useState(-1), tried = useRef(-1), running = useRef<AbortController>(undefined)
  /** Who gets it, and for which session of the microphone. The switch holds for exactly this. */
  const terms = JSON.stringify([modelId, onDevice, heard.session]), byItself = heard.step !== 'off' && allowed === terms
  const setByItself = (on: boolean) => setAllowed(on ? terms : undefined)
  // The same for what the model may get besides, or do. Another model or another session begins without it, and so does coming back.
  const [recordsFor, setRecordsFor] = useState<string>(), [webFor, setWebFor] = useState<string>(), [toolsFor, setToolsFor] = useState<string>()
  const canSearch = !onDevice && WEB_MODELS.includes(modelId.split('/')[0]!)
  const canRead = session?.reads !== false, records = heard.step !== 'off' && canRead && recordsFor === terms, web = heard.step !== 'off' && canSearch && webFor === terms
  const offered = useMyTools('meeting', looking), toolTerms = JSON.stringify([terms, offered.grant]), canUseTools = !session && !onDevice && !!offered.names.length && modelId !== 'solum-local', tools = heard.step !== 'off' && canUseTools && toolsFor === toolTerms
  /** The call that waits for the user, and what ends the waiting. */
  const [deciding, setDeciding] = useState<{ call: ToolCall; decide: (decision: Decision) => void }>()
  const unasked = heard.lines.filter(({ id }) => id > done), fresh = unasked.slice(0, unasked.reduce((end, { id }, index) => apart.has(id) ? end : index + 1, 0)), last = fresh.at(-1)
  // The newest ones without a gap, as many as solumd takes.
  let room = CAPTION_LIMITS.characters
  const newest = fresh.slice(-CAPTION_LIMITS.lines).reverse(), full = newest.findIndex(({ text }) => (room -= text.length) < 0)
  const fits = newest.slice(0, full < 0 ? newest.length : full).reverse(), first = fits.findIndex(({ id }) => !apart.has(id)), turn = first < 0 ? [] : fits.slice(first)

  /** Taken away first, so that whatever comes late belongs to nobody. */
  const letGo = () => { const mine = running.current; running.current = undefined; mine?.abort(); setDeciding(undefined) }
  const forbid = () => { setRecordsFor(undefined); setWebFor(undefined); setToolsFor(undefined) }
  const stop = () => { letGo(); setAsking(false); setAllowed(undefined) }
  const ask = async () => {
    if (!turn.length || running.current) return
    const mine = running.current = new AbortController(), upTo = turn.at(-1)!, around = linesBefore(heard.lines, heard.lines.indexOf(turn[0]!), apart), after = heard.lines[heard.lines.indexOf(upTo) + 1]?.text
    const away = [...around.apart ?? [], ...turn.flatMap(({ id }, index) => apart.has(id) ? [index] : [])]
    tried.current = upTo.id
    setAsking(true); setProblem(undefined)
    let changed = false
    try {
      let result = await api.answerTurn({ lines: turn.map(({ text }) => text), before: around.before, ...(after !== undefined && { after }), ...(away.length && { apart: away }), modelId, onDevice, ...(records && { records }), ...(web && { web }), ...(tools && { tools, toolsGrant: offered.grant }) }, mine.signal)
      while (result.waiting) {
        const { waiting } = result
        const decision = running.current === mine ? await new Promise<Decision | undefined>(decide => {
          setDeciding({ call: waiting, decide })
          mine.signal.addEventListener('abort', () => decide(undefined), { once: true })
        }) : undefined
        if (decision === undefined || running.current !== mine) { void api.dropCall(waiting.id).catch(() => {}); return }
        setDeciding(undefined)
        changed ||= isAlways(decision)
        result = await api.decideTurnCall(waiting.id, decision !== false, mine.signal, ...alwaysOf(waiting, decision))
      }
      if (running.current !== mine) return
      const { help } = result
      setDone(upTo.id)
      setGiven(all => [{ id: upTo.id, about: upTo.text, answer: help.answer, modelUsed: help.modelUsed, withheld: help.withheld.length, rules: help.rules,
        sources: help.sources ?? [], searched: help.searched, tools: help.tools ?? [], leftOut: help.leftOut ?? 0 }, ...all].slice(0, KEPT))
    } catch (failure) {
      if (running.current !== mine) return
      setProblem(failure); setAllowed(undefined)
      if (tools) offered.look()
    } finally {
      if (running.current === mine) { running.current = undefined; setAsking(false) }
      // The tools are other ones by now. Only at the end, because that takes the yes to them away.
      if (changed) offered.look()
    }
  }
  const asked = useRef(ask), allowedNow = useRef<string>(undefined)
  asked.current = ask
  allowedNow.current = byItself ? terms : undefined

  useEffect(() => letGo, [])
  // Other tools need another yes, also when these come back.
  useEffect(() => setToolsFor(undefined), [offered.grant])
  // Who gets it is something else now, so what is on its way is let go.
  useEffect(() => { stop(); forbid(); setProblem(undefined) }, [api, modelId, onDevice, !!session])
  // What it may use has changed while it was asked.
  useEffect(() => { letGo(); setAsking(false) }, [records, web, tools])
  // The answers say what was heard, so they go away with it.
  const listening = heard.step !== 'off'
  useEffect(() => { stop(); forbid(); setProblem(undefined); setGiven([]); setDone(-1); tried.current = -1 }, [listening, heard.session])
  useEffect(() => {
    if (!byItself || heard.step !== 'listening' || heard.interim || asking || !last || tried.current === last.id) return
    const timer = setTimeout(() => { if (allowedNow.current === terms) void asked.current() }, pauseMs)
    return () => clearTimeout(timer)
  }, [byItself, heard.step, heard.interim, asking, last?.id, pauseMs, terms])

  return {
    canRead,
    modelId, records, setRecords: (on: boolean) => setRecordsFor(on ? terms : undefined), web, setWeb: (on: boolean) => setWebFor(on ? terms : undefined), canSearch,
    tools, setTools: (on: boolean) => setToolsFor(on ? toolTerms : undefined), canUseTools, toolNames: offered.names, deciding,
    byItself, setByItself, asking, given, problem, ready: turn.length > 0 && !asking, ask: () => void asked.current(), stop,
  }
}

function Sources({ sources, openRecord }: { sources: TurnSource[]; openRecord: (id: string) => void }) {
  return <ul className="captions-sources">{sources.map(source => <li key={source.number} data-chat-citation={'['+source.number+']'} tabIndex={-1}>[{source.number}] {source.kind === 'page'
    ? <a href={source.url} target="_blank" rel="noreferrer">{source.title}</a>
    : source.kind === 'record' ? <button type="button" className="underline text-left" onClick={() => openRecord(source.id)}>{source.title}</button>
      : <span title={source.path}>{source.title}</span>}{source.kind === 'page' && <span className="muted"> · {new URL(source.url).host}</span>}</li>)}</ul>
}

/** What an answer rests on: the sources that it names, the others that the model got, and what was searched for. */
export function AnswerSources({ sources, searched, openRecord = () => {} }: { sources: TurnSource[]; searched?: string[]; openRecord?: (id: string) => void }) {
  const { t, locale } = useI18n(), others = sources.filter(({ cited }) => !cited)
  return <>
    {others.length < sources.length && <Sources sources={sources.filter(({ cited }) => cited)} openRecord={openRecord}/>}
    {!!others.length && <Disclosure title={t('Also given, but not named in the answer: {count}', { count: formatNumber(locale, others.length) })}>
      <Sources sources={others} openRecord={openRecord}/></Disclosure>}
    {searched && <p className="muted">{searched.length ? t('Searched the web for: {words}', { words: searched.join(' · ') }) : t('Nothing was searched for on the web.')}</p>}
    {!!searched?.length && !sources.some(({ kind }) => kind === 'page') && <p className="muted">{t('The search named no page, so check this answer yourself.')}</p>}
  </>
}

export function TurnAnswers({ help, models, openRecord }: { help: ReturnType<typeof useTurnHelp>; models: Bootstrap['models']; openRecord: (id: string) => void }) {
  const { t, locale } = useI18n(), name = (model: string) => modelName(models, model, t)
  const show = (item: Given) => <>
    <p className="muted">{t('About “{text}”', { text: item.about.length > 80 ? item.about.slice(0, 80) + '…' : item.about })} · {name(item.modelUsed)}</p>
    <Markdown text={item.answer}/>
    <div className="chat-answer-details chat-answer-detail-body">
      <AnswerSources sources={item.sources} searched={item.searched} openRecord={openRecord}/>
      {!!item.tools.length && <ToolsUsed steps={item.tools}/>}
      {item.leftOut > 0 && <p className="muted">{t('Sources that were not sent because of your excluded words: {count}.', { count: formatNumber(locale, item.leftOut) })}</p>}
      {item.withheld > 0 && <p className="muted">{t('Lines that were not sent because of your excluded words: {count}.', { count: formatNumber(locale, item.withheld) })}</p>}
      {!!item.rules.length && <RulesUsed ids={item.rules} models={models}/>}
    </div>
  </>
  const [newest, ...older] = help.given
  if (!newest && !help.asking && help.problem === undefined) return null
  return <section className="captions-answers" aria-label={t('Answers')}>
    {help.deciding && <AllowCall call={help.deciding.call} model={name(help.modelId)} busy={false} decide={help.deciding.decide}/>}
    {help.asking && <p role="status" className="flex items-center gap-2">{!help.deciding && <LoaderCircle className="animate-spin" size={14}/>}{t(help.deciding ? 'It waits for you.' : 'Looking for an answer…')}<button className="btn" onClick={help.stop}><Square/>{t('Stop')}</button></p>}
    {help.problem !== undefined && <p role="alert">{errorMessage(help.problem)}</p>}
    {newest && <div aria-live="polite">{show(newest)}</div>}
    {!!older.length && <details><summary>{t('Earlier answers')}</summary>{older.map(item => <div key={item.id}>{show(item)}</div>)}</details>}
  </section>
}

export const AnswerButton = ({ help }: { help: ReturnType<typeof useTurnHelp> }) => {
  const { t } = useI18n()
  return <button className="btn" disabled={!help.ready} onClick={help.ask}><MessageCircleQuestion/>{t('Answer')}</button>
}
