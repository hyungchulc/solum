import { useCallback, useEffect, useReducer, useRef, useSyncExternalStore, type RefObject } from 'react'
import { AudioLines } from 'lucide-react'
import type { ConversationTurn } from '../../../../packages/core/src/db/conversations'
import { isImeEvent } from '../commandPalette'
import { useI18n } from '../i18n'
import { speaker, SPEEDS, type ToRead } from '../speaker'
import { languageOf, toSpoken } from '../spokenText'
import { NO_VOICE, NOT_READ, type createTalk } from '../talk'
import { insertSpoken } from '../voiceText'
import { useApi } from '../workspace'
import { answerText } from './ChatAnswer'
import type { VoiceProps } from './VoiceInput'
import { elsewhereOf, macOf, spokenLanguage, useAlive, VoiceHelp } from './voiceParts'

/** Whoever looks at something else for a moment comes back. */
const HIDDEN_MS = 60_000

/** A message that was spoken, until its answer is there. */
export interface SpokenMessage {
  words: string
  /** What was the newest answer then. */
  key: string
  /** How long the conversation was. */
  before: number
  /** Of a conversation, which goes on with the answer, and whether the sending of it is over. */
  talks?: boolean; sent?: boolean
}
const newestOf = ({ count, turns }: VoiceProps['chat']) => `${count}/${turns.at(-1)?.id ?? turns.at(-1)?.createdAt ?? ''}`
export const spokenNow = (words: string, chat: VoiceProps['chat']): SpokenMessage => ({ words, key: newestOf(chat), before: chat.count })
/** The answer to it. Another one, to what was asked before, can have come in after it. */
const answerTo = ({ words, key, before }: SpokenMessage, chat: VoiceProps['chat']) => newestOf(chat) === key ? undefined
  : chat.turns.slice(-Math.max(1, chat.count - before)).find(turn => turn.message.includes(words))

interface Props extends VoiceProps {
  talk: ReturnType<typeof createTalk>
  /** A single message is being spoken. */
  taken: boolean
  awaited: RefObject<SpokenMessage | undefined>
  composing: RefObject<boolean>
  /** Puts it into the message for the user to read. */
  keep: (text: string) => void
}

/**
 * The button for a conversation without hands, and everything that is read aloud. What was said goes the way of a typed message, and
 * whatever that asks for is answered with a button: this has no way to say yes to anything.
 */
export function TalkButton(props: Props) {
  const { data, refresh, visible, disabled, send, chat, draft, talk, taken, awaited, composing, keep } = props
  const { t, locale } = useI18n(), api = useApi()
  const { step, note, ended, why, asks } = useSyncExternalStore(talk.watch, talk.get), { reading } = useSyncExternalStore(speaker.watch, speaker.get)
  const [, look] = useReducer((count: number) => count + 1, 0)
  const now = useRef(props); now.current = props
  /** The message when it began to listen. What changes in it after that is not finished yet. */
  const began = useRef(draft)
  const button = useRef<HTMLButtonElement>(null)
  const on = step !== 'off', aloud = !on && reading, language = spokenLanguage(data.settings, locale)

  const toRead = (turn: ConversationTurn): ToRead | undefined => {
    const { voiceAnswers, voiceAnswerVoice, voiceAnswerSpeed } = data.settings.general
    if (!voiceAnswers) return
    const text = answerText(turn, t, locale), spoken = languageOf(text, language)
    return { sentences: toSpoken(text, { code: t('There is code here, which is on the screen.'), table: t('There is a table here, which is on the screen.'), link: t('a link'), picture: t('a picture') }, spoken), language: spoken, voice: voiceAnswerVoice, speed: SPEEDS[voiceAnswerSpeed] }
  }
  const stop = () => { awaited.current = undefined; talk.end('stopped'); speaker.stop() }

  useEffect(() => { if (step === 'listening') began.current = now.current.draft }, [step])
  useEffect(() => { if (chat.asking) talk.end('approval') }, [chat.asking, talk])
  useEffect(() => {
    const mine = awaited.current, turn = mine && answerTo(mine, chat)
    if (!mine) return
    if (turn && !turn.unfinished) {
      awaited.current = undefined
      const read = toRead(turn)
      if (mine.talks && talk.get().step === 'thinking') {
        if (!turn.tools?.some(step => step.taskProposal || step.jobProposal || step.widgetProposal)) { void talk.answered(read); return }
        talk.end('approval')
      }
      if (read?.sentences.length && visible) void speaker.read(read).then(how => { if (how === 'none') talk.tell(NO_VOICE); else if (how === 'failed') talk.tell(NOT_READ) })
    } else if (turn || mine.talks && mine.sent && !chat.going.some(text => text.includes(mine.words))) {
      awaited.current = undefined
      if (mine.talks) talk.end('unanswered')
    }
  })
  // Another workspace, or incognito that begins or ends, is another chat.
  useEffect(() => () => { talk.cancel(); speaker.stop() }, [talk])
  useEffect(() => { if (!visible) { awaited.current = undefined; talk.end('away'); talk.forget(); speaker.stop() } }, [visible, talk, awaited])
  useEffect(() => { if (taken) talk.forget() }, [taken, talk])
  useAlive(on, useCallback(() => talk.end('solumd'), [talk]))
  useEffect(() => {
    if (!on) return
    let timer: ReturnType<typeof setTimeout> | undefined
    const look = () => { clearTimeout(timer); timer = document.visibilityState === 'hidden' ? setTimeout(() => talk.end('hidden'), HIDDEN_MS) : undefined }
    look(); document.addEventListener('visibilitychange', look)
    return () => { clearTimeout(timer); document.removeEventListener('visibilitychange', look) }
  }, [on, talk])
  const stopNow = useRef(stop); stopNow.current = stop
  useEffect(() => {
    if (!on && !aloud) return
    // First of all, because Escape also closes things.
    const key = (event: KeyboardEvent) => { if (event.key === 'Escape' && !isImeEvent(event)) { event.preventDefault(); event.stopPropagation(); stopNow.current() } }
    document.addEventListener('keydown', key, true)
    return () => document.removeEventListener('keydown', key, true)
  }, [on, aloud])

  const say = (words: string) => {
    const { draft, send, disabled, chat } = now.current
    // What else is being answered goes on beside it. The conversation listens again only after the answer to this one.
    if (!send || disabled || composing.current || draft !== began.current) { talk.end('unsent', words); return }
    const mine: SpokenMessage = awaited.current = { ...spokenNow(words, chat), talks: true }
    // With what was written before, as when the button is let go of.
    void Promise.resolve(send(insertSpoken(draft, draft.length, words).value)).catch(() => {}).then(() => { mine.sent = true; look() })
  }
  const start = () => {
    speaker.stop(); awaited.current = undefined
    talk.start({ workspace: data.workspaceKey, language, elsewhere: () => elsewhereOf(now.current.data, now.current.onDevice), mac: () => macOf(now.current.data, api), say, keep })
  }

  /** Whoever pressed a button that goes away with this stays where they are. */
  const back = (does: () => void) => () => { does(); button.current?.focus() }

  const how = t('Talk with Solum without touching anything. It sends what you said after a pause, and then listens again. Escape ends it.')
  return <>
    <button ref={button} type="button" className="btn !px-2" aria-label={t('Voice conversation')} title={how} aria-pressed={on} disabled={!on && (disabled || taken || !send)} onClick={on ? stop : start}><AudioLines/></button>
    {/* In a row of its own below the buttons, so that none of them moves. */}
    <div className={on || aloud || note ? 'order-last w-full min-w-0 muted' : 'sr-only'}>
      <span role="status">{[step === 'starting' ? t('Starting…') : step === 'listening' ? t('Listening') : step === 'thinking' ? t('Solum is thinking. The microphone is off.') : step === 'speaking' || aloud ? t('Reading the answer aloud') : '',
        ended && t('The conversation has ended.'), note && why && t(why), note && t(note),
        on && why && t(why) + ' ' + t('The speech recognition of this app listens instead. It may send the sound to its maker, such as Apple or Google, as you have allowed.')].filter(Boolean).join(' ')}</span>
      {!on && <VoiceHelp note={note} asks={asks} refresh={refresh} forget={talk.forget} tell={talk.tell}/>}
      {on && <> <button type="button" className="btn" onClick={back(stop)}>{t('End the conversation')}</button></>}
      {(step === 'speaking' || aloud) && <> <button type="button" className="btn" onClick={back(on ? talk.hush : stop)}>{t('Stop reading')}</button></>}
    </div>
  </>
}
