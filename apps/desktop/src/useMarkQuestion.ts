import { useEffect, useRef, useState } from 'react'
import { isChoosing } from '../../../packages/core/src/settings/settings'
import type { Api } from './api'
import { answerText } from './components/ChatAnswer'
import { useMyTools } from './components/ChatTools'
import { availabilityOfChoice } from './components/HomeModelControls'
import { errorMessage } from './components/ui'
import { isAbout } from './drawAsk'
import { helpOf, offersTools, searchesWeb } from './homeHelp'
import { useI18n } from './i18n'
import { modelName } from './modelChoice'
import { holdTimelineDraft } from './timelinePresentation'
import { turnCount, useCanonicalHome, type HomeSnapshot, type SharedHomeDraft } from './useCanonicalHome'
import { homeTurns, isRunning, useDecision, useHomeSend, useLiveAnswer } from './useHomeTurn'
import { useApi } from './workspace'

type Canonical = ReturnType<typeof useCanonicalHome>
type Words = Pick<SharedHomeDraft, 'value' | 'attachmentIds' | 'onDevice' | 'privateMode'>
const NOTHING: Words = { value: '', attachmentIds: [], onDevice: false, privateMode: undefined }
const isEmpty = (draft: Words) => !draft.value.trim() && !draft.attachmentIds.length

export interface QuestionPlace {
  /** Nothing is read before the picture is on the screen. */
  shown: boolean
  policyLocalOnly?: boolean
  modelDefault?: string
}
const AGAIN = 2000
/** Which model answers, by the same rules as in Timeline and Quick Ask. */
function useAnsweringModel({ workspaceKey, draft, editDraft }: Canonical, { shown, policyLocalOnly = false, modelDefault }: QuestionPlace) {
  const api = useApi(), { t } = useI18n(), tools = useMyTools('chat', shown, true)
  const [known, setKnown] = useState<Awaited<ReturnType<Api['homeModelChoices']>>>()
  useEffect(() => {
    if (!shown) return
    const stop = new AbortController()
    let timer: ReturnType<typeof setTimeout> | undefined
    const read = () => void api.homeModelChoices(stop.signal).then(next => { if (!stop.signal.aborted && next.workspaceKey === workspaceKey) setKnown(next) },
      () => { if (!stop.signal.aborted) timer = setTimeout(read, AGAIN) })
    read()
    return () => { stop.abort(); clearTimeout(timer) }
  }, [api, workspaceKey, shown])
  const models = known?.models ?? [], isLocal = (id: string) => isChoosing(id) || id === 'solum-local' || models.some(item => item.id === id && item.kind === 'local')
  // What is switched on in Home holds for the words that are there, and without any for the next message, which is this one.
  const localOnly = policyLocalOnly || draft.onDevice && isEmpty(draft)
  const standard = modelDefault || known?.defaultModel, wanted = draft.modelId ?? standard, id = wanted && localOnly && !isLocal(wanted) ? 'quota' : wanted, same = id === wanted
  const named = (id: string) => modelName(models, id, t)
  /** Only what the daemon said for this window: Home asks for the yes, and there it can be given. */
  const learns = (id: string) => models.find(item => item.id === id)?.learns === true
  const available = known && !!id && availabilityOfChoice(models, id) && (!localOnly || isLocal(id))
  return {
    named, localOnly, available, needsYes: !!id && learns(id),
    /** Why it cannot answer. */
    blocked: available === false ? t(id === 'solum-local' ? 'Connect a language model to ask your assistant. See Help under “Connect a model”.'
      : !draft.modelId ? 'The default model from Settings is not available now. Choose another one here, or change it in Settings → Models. What you wrote stays.' : 'This model is not available now. Choose another one here. What you wrote stays.')
      : id && learns(id) ? t('{model} may learn from what you send. Choose it in Home first, where you can agree to that. What you wrote stays.', { model: named(id) }) : undefined,
    asks: { modelId: same ? draft.modelId : id, effort: same ? draft.effort : undefined, failed: tools.look,
      more: ({ onDevice }: SharedHomeDraft) => ({ ...(id && helpOf(onDevice, id, !localOnly && searchesWeb(models, id), !localOnly && offersTools(id, tools) ? tools.grant : undefined)), quick: true as const }) },
    choice: known && standard ? { models: models.filter(item => !localOnly || isLocal(item.id)), picked: same ? draft.modelId ?? '' : id!, defaultModel: localOnly && !isLocal(standard) ? 'quota' : standard,
      effort: same ? draft.effort : undefined, defaultEffort: known.defaultEffort, needsConsentInHome: learns, change: (next: Pick<SharedHomeDraft, 'modelId' | 'effort'>) => editDraft(next) } : undefined,
  }
}

/** `turns` and `before` are what the conversation had before it, so that an older question with the same words is not taken for it. */
interface Asked { question: string; typed: string; turns: number; before: string[] }
function find(asked: Asked | undefined, snapshot: HomeSnapshot | undefined) {
  if (!asked || !snapshot) return {}
  const here = (item: Parameters<typeof isAbout>[1]) => isAbout(asked.question, item)
  const active = homeTurns(snapshot).findLast(turn => here(turn) && (!asked.before.includes(turn.id) || turn.additions?.some(here)))
  if (active) return { active }
  const waiting = snapshot.next?.find(here)
  return waiting ? { waiting } : { done: snapshot.turns.slice(Math.max(0, asked.turns - (snapshot.earlier?.count ?? 0))).findLast(here) }
}

/**
 * Asks about what was marked in the one conversation of Home. All windows have one draft together, so the question lies in it only for
 * the moment of sending, and what somebody was writing in Home stands there again after that.
 */
export function useMarkQuestion(workspaceKey: string, place: QuestionPlace) {
  const api = useApi(), { t, locale } = useI18n(), canonical = useCanonicalHome(workspaceKey, place.shown), model = useAnsweringModel(canonical, place)
  const { snapshot, draft, ready, conflict, editDraft, flush, look } = canonical
  const [text, setText] = useState(''), [problem, setProblem] = useState(''), [stopping, setStopping] = useState(false)
  /** From the press until solumd has it: the files of the mark are made, what Home had in the draft goes aside, and it is sent. */
  const [going, setGoing] = useState<{ question: string; typed: string; files?: string[]; sent?: true }>()
  const [asked, setAsked] = useState<Asked>()
  const attempt = useRef(0), aside = useRef<Words>(undefined), last = useRef<string>(undefined)
  const { send, sending, why, error, setError } = useHomeSend(canonical, { onDevice: model.localOnly, available: model.available, needsYes: model.needsYes, ...model.asks })
  const live = useLiveAnswer(canonical), { deciding, decide } = useDecision(canonical, setProblem)
  const { active, waiting, done } = find(asked, snapshot), newest = active === snapshot?.active ? live : undefined
  const latest = useRef({ canonical, going, asked }); latest.current = { canonical, going, asked }
  const say = (problem: string) => { setError(''); setProblem(problem) }
  /** solumd gives a question without an answer back into the draft. */
  const isOwn = (draft: Words) => draft.attachmentIds.join() === last.current

  /** `taken`: solumd has it. Otherwise it goes out of the draft again, and stays in the field. */
  const end = async (taken: boolean) => {
    const { conflict, useRemote } = latest.current.canonical, back = aside.current
    aside.current = undefined
    setGoing(undefined)
    if (taken) setText('')
    else setAsked(undefined)
    if (conflict) await useRemote()
    editDraft(now => {
      if (!back) return isOwn(now) && !taken ? NOTHING : {}
      // Behind what another window has written meanwhile.
      return isOwn(now) || isEmpty(now) ? back : { ...back, value: now.value.trimEnd() + '\n\n' + back.value, attachmentIds: [...new Set([...now.attachmentIds, ...back.attachmentIds])], onDevice: now.onDevice || back.onDevice }
    })
  }
  useEffect(() => {
    if (!going?.files || going.sent || !ready || conflict || model.available === undefined) return
    if (!isEmpty(draft)) {
      if (!isOwn(draft)) aside.current = { value: draft.value, attachmentIds: draft.attachmentIds, onDevice: draft.onDevice, privateMode: draft.privateMode }
      // Words that were only for this computer keep the next ones there as well, so solumd gets the empty draft in between.
      editDraft(NOTHING)
      void flush()
      return
    }
    if (why) { say(t(why.key)); void end(false); return }
    last.current = going.files.join()
    setGoing({ ...going, sent: true })
    setAsked({ question: going.question, typed: going.typed, turns: turnCount(snapshot), before: homeTurns(snapshot).map(turn => turn.id) })
    void send(going.question, going.files)
  })
  useEffect(() => { if (going?.sent && !sending) void end(!!(active || waiting || done)) }, [going, sending])
  // Nothing of this window stays in the draft, so there is nothing to choose between.
  useEffect(() => { if (conflict && !going?.sent) void canonical.useRemote() }, [conflict, snapshot])
  const over = !!asked && !going && !waiting && !done && !isRunning(active)
  useEffect(() => {
    if (!over) return
    setText(now => now || asked!.typed)
    // It was taken back, or the conversation is a new one.
    if (!active) setAsked(undefined)
  }, [over])

  return {
    text, setText, active, waiting, done, stopping, deciding, decide, named: model.named, localOnly: model.localOnly, canonical,
    /** What there is of the answer. */
    answer: active ? newest?.partial ?? active.partial ?? '' : done ? answerText(done, t, locale) : '', doing: newest?.doing ?? active?.doing,
    problem: problem || error,
    blocked: model.blocked ?? (snapshot?.queue.length ? t('A previous message is kept. New requests wait until it is resolved.') : undefined), choice: model.blocked ? model.choice : undefined,
    /** solumd does not have the question yet. */
    sending: !!going,
    /** From the press until the answer is there. */
    busy: !!going || isRunning(active) || !!waiting,
    /** `attach` makes the files of the mark, or gives those that it has made. */
    ask: async (typed: string, attach: () => Promise<string[]>) => {
      if (going || isRunning(active) || waiting) return
      const mine = ++attempt.current, question = { question: typed.trim() || t('Explain the part that I marked.'), typed }
      say(''); setGoing(question)
      try {
        const files = await attach()
        if (mine === attempt.current) setGoing({ ...question, files })
      } catch (failure) {
        if (mine === attempt.current) { setGoing(undefined); say(errorMessage(failure)) }
      }
    },
    stop: async () => {
      if (stopping || !active && !waiting) return
      setStopping(true)
      try { await (active ? api.cancelHome(active.id) : api.takeBackHomeNext(waiting!.id)) }
      catch (failure) { say(errorMessage(failure)) }
      finally { await look(); setStopping(false) }
    },
    /** Nobody waits for the answer here any more. It stands in Home all the same, and what is written in the field stays. */
    drop: () => {
      attempt.current++
      if (going && !going.sent) void end(false)
      setAsked(undefined); say('')
    },
    /** Before the window goes. Whether the draft is saved as Home had it. */
    leave: async () => {
      const { going, asked } = latest.current
      attempt.current++
      if (going) { const { active, waiting, done } = find(asked, going.sent && await look()); await end(!!(active || waiting || done)) }
      const { canonical } = latest.current
      if (!canonical.ready || await canonical.flush()) return true
      const unsaved = canonical.unsyncedDraft()
      if (unsaved) holdTimelineDraft(workspaceKey, unsaved)
      return false
    },
  }
}
export type MarkQuestion = ReturnType<typeof useMarkQuestion>
