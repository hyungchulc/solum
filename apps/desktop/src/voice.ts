import type { MessageKey } from './i18n'
import { macSpeech, whereNow, WHY_NOT, type Mac, type MacProblem } from './macSpeech'
import { speech, voiceSpeech, type SpeechProblem } from './speech'
import { joinSpoken } from './voiceText'

/** Nobody speaks one message for longer, and a button that was pressed once can be forgotten. */
export const LONGEST_MS = 120_000

/** Whether the sound may go to the maker of the recognition: the user has allowed it, has not been asked yet, or wants all of this to stay here. */
export type Elsewhere = 'allowed' | 'ask' | 'never'
/** What ended it besides the user. What was said until then is kept, and never sent. */
export type VoiceEnd = 'limit' | 'away' | 'captions' | 'solumd'

const ENDED = {
  limit: 'Nobody listens any more, because a message can be spoken for two minutes at most.',
  away: 'Nobody listens any more, because you went somewhere else.',
  captions: 'Nobody listens for the message any more, because the captions listen now.',
  solumd: 'Nobody listens any more, because solumd does not answer.',
} as const satisfies Record<VoiceEnd, MessageKey>
type Problem = SpeechProblem | MacProblem
export type VoiceNote = (typeof ENDED)[VoiceEnd] | Problem | typeof OTHERS[number]
const OTHERS = [
  'The words are in the message.', 'Nothing was heard, so nothing was added.', 'It was let go of before Solum could listen. Wait for “Listening” and then speak.',
  'Cancelled. The message is as it was.', 'The captions listen now. Stop them first, and then speak the message.',
  'Solum did not listen. The speech recognition of this app may send the sound to its maker, such as Apple or Google, and you have not allowed that for voice input.',
  'Solum did not listen. This chat stays on this computer or private mode is on, and the speech recognition of this app may send the sound to its maker, such as Apple or Google.',
  'Solum may recognize speech on this Mac now. Hold the button and speak.',
  'Solum is incognito, so it does not listen. Leave incognito and try again.',
] as const satisfies readonly MessageKey[]

export interface VoiceState {
  step: 'off' | 'starting' | 'listening' | 'ending'
  /** This Mac writes it down by itself, and only once nobody speaks any more. */
  onMac?: boolean
  /** What will not change any more, and all of it with what still can. */
  settled: string; text: string
  note?: VoiceNote
  /** Why it is not this Mac that recognizes it, where the sound may go somewhere else instead. */
  why?: MacProblem
  /** The user can allow what the note is about. */
  asks?: boolean
}
/** After these, the message field is another one, and what was said was not for that. */
const ELSEWHERE: readonly (Problem | undefined)[] = ['Another workspace was opened, so nobody listens any more.', 'Solum went incognito or left it, so nobody listens any more.']
const OFF: VoiceState = { step: 'off', onMac: undefined, settled: '', text: '', note: undefined, why: undefined, asks: false }

/**
 * Who hears the next message, or why nobody may. Asked before every one, also of a conversation, because whether the sound stays here can
 * be something else by now.
 */
export async function whoHears(language: string, elsewhere: () => Elsewhere, mac: Mac | undefined, web: Parameters<typeof whereNow>[2]): Promise<{ by: 'mac' | 'here' | 'away'; why?: MacProblem } | { by?: undefined; note: VoiceNote; asks?: boolean; why?: MacProblem }> {
  const { by, why } = await whereNow(language, mac, web), said = why && WHY_NOT[why]
  if (by === 'none') return { note: said ?? 'This app cannot recognize speech here.' }
  if (by !== 'away') return { by }
  const allowed = elsewhere()
  // `why` also when it was allowed: never without a word.
  if (allowed === 'allowed') return { by, why: said }
  return allowed === 'ask' ? { note: 'Solum did not listen. The speech recognition of this app may send the sound to its maker, such as Apple or Google, and you have not allowed that for voice input.', asks: true, why: said }
    : { note: 'Solum did not listen. This chat stays on this computer or private mode is on, and the speech recognition of this app may send the sound to its maker, such as Apple or Google.', why: said }
}

/**
 * Speaking into a message, from a press until it is let go of. It hears with `macSpeech` where the Mac app can, else with
 * `voiceSpeech`, and gives what it heard to `write`: a text and nothing else, so nothing that was said is ever a yes or an order.
 * `released` is only true when the user ended it.
 */
export function createVoice(web = voiceSpeech, captions = speech, onMac = macSpeech) {
  interface Run { hears: Pick<typeof onMac, 'stop' | 'finish'>; write: (text: string, released: boolean) => void; quiet: () => void; released: boolean; why?: VoiceEnd; heard: boolean }
  let state = OFF, run: Run | undefined
  const listeners = new Set<() => void>()
  const set = (next: Partial<VoiceState>) => { state = { ...state, ...next }; listeners.forEach(listener => listener()) }
  const refuse = (note: VoiceNote, asks = false, why?: MacProblem) => set({ ...OFF, note, asks, why })

  /** Over, with the words that are there. */
  function settle(mine: Run, problem?: Problem) {
    if (run !== mine) return
    run = undefined; mine.quiet()
    const text = ELSEWHERE.includes(problem) ? '' : state.text,
      // The question for the microphone also takes the user somewhere else.
      ended = mine.why && (mine.heard || mine.why !== 'away') ? ENDED[mine.why] : undefined
    refuse(problem ?? ended ?? (text ? 'The words are in the message.' : mine.heard ? 'Nothing was heard, so nothing was added.' : 'It was let go of before Solum could listen. Wait for “Listening” and then speak.'))
    // One that went wrong or was ended for the user is for them to look at first.
    if (text) mine.write(text, mine.released && !problem)
  }
  function finish(mine: Run) {
    // Nobody has said anything yet, and the engine may only be asking for the microphone.
    if (state.step === 'starting') { mine.hears.stop(); settle(mine); return }
    set({ step: 'ending' })
    void mine.hears.finish().then(() => settle(mine))
  }

  const end = (why: VoiceEnd) => { if (run && state.step !== 'ending') { run.why = why; finish(run) } }

  return {
    get: () => state,
    watch: (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener) } },
    /** After a press only. Whether the sound stays here is asked every time, because it can be something else by now. */
    async start(workspace: string, language: string, elsewhere: Elsewhere, write: Run['write'], mac?: Mac) {
      if (run) return
      // An engine has one recognition at a time, so one would end the other.
      if (captions.get().step !== 'off') { refuse('The captions listen now. Stop them first, and then speak the message.'); return }
      const mine: Run = run = { hears: web, write, quiet: () => {}, released: false, heard: false }
      set({ ...OFF, step: 'starting' })
      const who = await whoHears(language, () => elsewhere, mac, web), { by, why } = who
      if (run !== mine) return
      if (!by) { run = undefined; refuse(who.note, who.asks, why); return }
      const hears = by === 'mac' ? onMac : web
      mine.hears = hears
      set({ onMac: by === 'mac', why })
      const unwatch = hears.watch(() => {
        if (run !== mine) return
        const { step, lines, interim, problem } = hears.get()
        // The microphone was taken away, and what it heard until then is written down.
        if (step === 'writing' && state.step === 'listening') set({ step: 'ending' })
        // With `ending`, `finish` says when it is over.
        if (step === 'off') { if (problem || state.step !== 'ending') settle(mine, problem); return }
        const settled = joinSpoken(lines.map(({ text }) => text))
        mine.heard ||= step === 'listening'
        set({ settled, text: joinSpoken([settled, interim]), ...(step === 'listening' && state.step === 'starting' && { step }) })
      })
      const unwatchCaptions = captions.watch(() => { if (captions.get().step !== 'off') end('captions') })
      const timer = setTimeout(() => end('limit'), LONGEST_MS)
      mine.quiet = () => { clearTimeout(timer); unwatch(); unwatchCaptions() }
      if (by === 'mac') onMac.start(workspace, mac!.language, mac!.api)
      else web.start(workspace, language, by === 'here')
    },
    /** The user let go, or pressed again. */
    release() { if (run && state.step !== 'ending') { run.released = true; finish(run) } },
    end,
    /** Also while it waits for the last words. Nothing is written. */
    cancel(note: VoiceNote | undefined = 'Cancelled. The message is as it was.') {
      const mine = run
      if (!mine) return
      run = undefined; mine.quiet(); mine.hears.stop(); refuse(note)
    },
    /** Something else to say while nobody listens. */
    tell(note: VoiceNote) { if (!run) refuse(note) },
    /** Takes away what was said about the last time. */
    forget() { if (!run && state.note) set(OFF) },
  }
}
