import { useEffect, useRef, useState } from 'react'
import { LoaderCircle, MessageCircleQuestion, Square } from 'lucide-react'
import { CAPTION_LIMITS } from '../../../../packages/core/src/captions/captions'
import type { Bootstrap } from '../api'
import { linesBefore } from '../captions'
import { formatNumber, useI18n } from '../i18n'
import type { SpeechState } from '../speech'
import { useApi } from '../workspace'
import { Markdown } from './Markdown'
import { RulesUsed } from './RulesUsed'
import { errorMessage } from './ui'

interface Given { id: number; about: string; answer: string; modelUsed: string; withheld: number; rules: number[] }
const KEPT = 20

/**
 * Answers to what was said last. What an answer was about is not sent again, and nothing is stored. By itself it asks only while
 * `byItself` is on, once for each pause, and never again after a failure.
 */
export function useTurnHelp({ heard, modelId, onDevice, pauseMs }: { heard: SpeechState; modelId: string; onDevice: boolean; pauseMs: number }) {
  const api = useApi()
  const [allowed, setAllowed] = useState<string>(), [asking, setAsking] = useState(false)
  const [given, setGiven] = useState<Given[]>([]), [problem, setProblem] = useState<unknown>()
  /** The last line that an answer was about. */
  const [done, setDone] = useState(-1), tried = useRef(-1), running = useRef<AbortController>(undefined)
  /** Who gets it, and for which session of the microphone. The switch holds for exactly this. */
  const terms = JSON.stringify([modelId, onDevice, heard.session]), byItself = heard.step !== 'off' && allowed === terms
  const setByItself = (on: boolean) => setAllowed(on ? terms : undefined)
  const fresh = heard.lines.filter(({ id }) => id > done), last = fresh.at(-1)
  // The newest ones without a gap, as many as solumd takes.
  let room = CAPTION_LIMITS.characters
  const newest = fresh.slice(-CAPTION_LIMITS.lines).reverse(), full = newest.findIndex(({ text }) => (room -= text.length) < 0)
  const turn = newest.slice(0, full < 0 ? newest.length : full).reverse()

  /** Taken away first, so that whatever comes late belongs to nobody. */
  const letGo = () => { const mine = running.current; running.current = undefined; mine?.abort() }
  const stop = () => { letGo(); setAsking(false); setAllowed(undefined) }
  const ask = async () => {
    if (!turn.length || running.current) return
    const mine = running.current = new AbortController(), upTo = turn.at(-1)!, before = linesBefore(heard.lines, heard.lines.indexOf(turn[0]!))
    tried.current = upTo.id
    setAsking(true); setProblem(undefined)
    try {
      const { help } = await api.answerTurn({ lines: turn.map(({ text }) => text), before, modelId, onDevice }, mine.signal)
      if (running.current !== mine) return
      setDone(upTo.id)
      setGiven(all => [{ id: upTo.id, about: upTo.text, answer: help.answer, modelUsed: help.modelUsed, withheld: help.withheld.length, rules: help.rules }, ...all].slice(0, KEPT))
    } catch (failure) {
      if (running.current !== mine) return
      setProblem(failure); setAllowed(undefined)
    } finally {
      if (running.current === mine) { running.current = undefined; setAsking(false) }
    }
  }
  const asked = useRef(ask), allowedNow = useRef<string>(undefined)
  asked.current = ask
  allowedNow.current = byItself ? terms : undefined

  useEffect(() => letGo, [])
  // Who gets it is something else now, so what is on its way is let go.
  useEffect(() => { stop(); setProblem(undefined) }, [api, modelId, onDevice])
  // The answers say what was heard, so they go away with it.
  const listening = heard.step !== 'off'
  useEffect(() => { stop(); setProblem(undefined); setGiven([]); setDone(-1); tried.current = -1 }, [listening, heard.session])
  useEffect(() => {
    if (!byItself || heard.step !== 'listening' || heard.interim || asking || !last || tried.current === last.id) return
    const timer = setTimeout(() => { if (allowedNow.current === terms) void asked.current() }, pauseMs)
    return () => clearTimeout(timer)
  }, [byItself, heard.step, heard.interim, asking, last?.id, pauseMs, terms])

  return { byItself, setByItself, asking, given, problem, ready: turn.length > 0 && !asking, ask: () => void asked.current(), stop }
}

export function TurnAnswers({ help, models }: { help: ReturnType<typeof useTurnHelp>; models: Bootstrap['models'] }) {
  const { t, locale } = useI18n()
  const show = (item: Given) => <>
    <p className="muted">{t('About “{text}”', { text: item.about.length > 80 ? item.about.slice(0, 80) + '…' : item.about })} · {models.find(({ id }) => id === item.modelUsed)?.name ?? item.modelUsed}</p>
    <Markdown text={item.answer}/>
    {item.withheld > 0 && <p className="muted">{t('Lines that were not sent because of your excluded words: {count}.', { count: formatNumber(locale, item.withheld) })}</p>}
    {!!item.rules.length && <RulesUsed ids={item.rules} models={models}/>}
  </>
  const [newest, ...older] = help.given
  if (!newest && !help.asking && help.problem === undefined) return null
  return <section className="captions-answers" aria-label={t('Answers')}>
    {help.asking && <p role="status" className="flex items-center gap-2"><LoaderCircle className="animate-spin" size={14}/>{t('Looking for an answer…')}<button className="btn" onClick={help.stop}><Square/>{t('Stop')}</button></p>}
    {help.problem !== undefined && <p role="alert">{errorMessage(help.problem)}</p>}
    {newest && <div aria-live="polite">{show(newest)}</div>}
    {!!older.length && <details><summary>{t('Earlier answers')}</summary>{older.map(item => <div key={item.id}>{show(item)}</div>)}</details>}
  </section>
}

export const AnswerButton = ({ help }: { help: ReturnType<typeof useTurnHelp> }) => {
  const { t } = useI18n()
  return <button className="btn" disabled={!help.ready} onClick={help.ask}><MessageCircleQuestion/>{t('Answer')}</button>
}
