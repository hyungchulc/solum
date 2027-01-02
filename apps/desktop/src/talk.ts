import { watchWorkspace } from './api'
import type { MessageKey } from './i18n'
import { MOST_BYTES, recognizeOnMac, TAKEN, type Mac, type MacProblem } from './macSpeech'
import { microphone } from './microphone'
import { BYTES_PER_SECOND, createConverter, openMicrophone, RecorderProblem, type OpenMicrophone } from './recorder'
import { speaker, type ToRead } from './speaker'
import { speech, voiceSpeech } from './speech'
import { LONGEST_MS, whoHears, type Elsewhere, type VoiceNote } from './voice'
import { createEar, type Ear } from './voiceEar'
import { joinSpoken } from './voiceText'

/** Nobody has said a word for this long, so nobody may be there any more. */
export const SILENT_MS = 180_000
/** How long the end of a spoken answer is still in the room. */
const ECHO_MS = 300
/** What was said right before it counted as speech, so that no word begins in its middle. */
const BEFORE_BYTES = BYTES_PER_SECOND * 0.8
/** The words of an engine come later than the voice. When none came for this long and nobody speaks, it has them all. */
const WORDS_STILL_MS = 1000
/** solumd takes two minutes, and with what was heard right before the first word it has to stay below that. */
const LONGEST_TURN_MS = LONGEST_MS - 2000

const ENDED = {
  stopped: 'You ended it.',
  approval: 'Something waits for your yes. Read it and press the button yourself, because nothing that is said can allow anything.',
  unanswered: 'There was no answer to your message.',
  unsent: 'It was not sent, because the message was changed meanwhile or cannot be sent now. What you said is in it.',
  silence: 'Nobody has said anything for three minutes.',
  hidden: 'Nobody has looked at Solum for a minute.',
  away: 'You went somewhere else.',
  recording: 'The recording of a meeting has the microphone now.',
  captions: 'The captions listen now.',
  solumd: 'solumd does not answer.',
  limit: 'A message can be spoken for two minutes at most. What you said is in the message, and was not sent.',
} as const satisfies Record<string, MessageKey>
export type TalkEnd = keyof typeof ENDED
const OTHERS = [
  'A meeting is being recorded. End the recording first, and then start the conversation.', 'The captions listen now. Stop them first, and then start the conversation.',
  'No voice of this computer speaks the language of this answer, so it was not read aloud. Others would send the text away.', 'The answer could not be read aloud.',
] as const satisfies readonly MessageKey[]
export type TalkNote = (typeof ENDED)[TalkEnd] | VoiceNote | MacProblem | typeof OTHERS[number]
export const NO_VOICE = OTHERS[2], NOT_READ = OTHERS[3]

export interface TalkState {
  /** The microphone is only open while it listens and, for an interruption, while it speaks. */
  step: 'off' | 'starting' | 'listening' | 'thinking' | 'speaking'
  note?: TalkNote
  /** With a note: it is why the conversation is over, and not only why it did not begin. */
  ended?: boolean
  why?: MacProblem
  /** The user can allow what the note is about. */
  asks?: boolean
}
const OFF: TalkState = { step: 'off', note: undefined, ended: false, why: undefined, asks: false }

export interface TalkWith {
  workspace: string; language: string
  /** Both are asked before every turn. */
  elsewhere: () => Elsewhere
  mac: () => Mac | undefined
  /** Sends it as every other message of the chat, or ends the conversation. `answered` is the way on. */
  say: (text: string) => void
  /** Puts it into the message for the user to read. It is not sent. */
  keep: (text: string) => void
}

/**
 * A conversation without hands: it listens until somebody has finished a sentence, gives that to `say`, waits for `answered`, has it read
 * aloud when the user wants that, and listens again. All of it is one press of the user, and everything that is not expected ends it.
 *
 * It decides nothing about a message. What was said is a text for the ordinary way of a message, so what that asks before it does
 * something is asked here too, and only a button answers. When an end comes in the middle of a sentence, that sentence is dropped.
 */
export function createTalk(web = voiceSpeech, captions = speech, open: OpenMicrophone = openMicrophone, owner = microphone, voice = speaker) {
  interface Run {
    with: TalkWith; quiet: (() => void)[]
    /** Another one after everything that somebody could still be waiting for. */
    turn: number
    by?: 'mac' | 'here' | 'away'; api?: Mac['api']
    ear?: Ear; microphone?: AbortController; asking?: AbortController
    sound: Uint8Array[]; bytes: number
    /** The engine of the window listens, and what it has. */
    engine: boolean; words: string
    /** The voice has the answer. */
    reads: boolean
    /** When somebody last said something, or could have. */
    heardAt: number
    longest?: ReturnType<typeof setTimeout>; still?: ReturnType<typeof setTimeout>; silence?: ReturnType<typeof setTimeout>
  }
  let state = OFF, run: Run | undefined
  const listeners = new Set<() => void>()
  const set = (next: Partial<TalkState>) => { state = { ...state, ...next }; listeners.forEach(listener => listener()) }

  const forget = (mine: Run) => { mine.sound = []; mine.bytes = 0; clearTimeout(mine.longest); mine.longest = undefined }
  function close(mine: Run) {
    mine.microphone?.abort()
    mine.microphone = mine.ear = undefined
    forget(mine); clearTimeout(mine.still); mine.still = undefined; clearTimeout(mine.silence)
  }
  /** `text` is for the message, when there is any that was not sent. */
  function over(mine: Run, note?: TalkNote, text = '', more: Partial<TalkState> = { ended: true }) {
    if (run !== mine) return
    run = undefined
    mine.quiet.forEach(stop => stop()); mine.asking?.abort()
    if (mine.engine) web.stop()
    close(mine)
    if (mine.reads) voice.stop()
    set({ ...OFF, note, ...more })
    if (text) mine.with.keep(text)
  }

  async function openEar(mine: Run, echo: boolean): Promise<boolean> {
    if (mine.ear) return true
    const opening = mine.microphone = new AbortController()
    try {
      let convert: ReturnType<typeof createConverter> | undefined, sounded = false
      const { rate, close: shut } = await open(samples => {
        sounded ||= samples.some(value => value !== 0)
        if (mine.microphone === opening && convert) hear(mine, samples, convert)
      }, why => over(mine, TAKEN[why ?? 'gone']), opening.signal, 'talk', () => {
        if (mine.microphone !== opening) return
        // A part of a sentence would be missing. When the first one never gave a sound, nothing is.
        if (sounded) over(mine, TAKEN.gone)
        else if (mine.reads && owner.echoes()) close(mine)
      })
      if (run !== mine || mine.microphone !== opening) { shut(); return false }
      convert = createConverter(rate); mine.ear = createEar(rate); mine.ear.expectEcho(echo)
      return true
    } catch (error) {
      if (mine.microphone === opening) over(mine, error instanceof RecorderProblem ? error.key : 'The microphone could not be opened.')
      return false
    }
  }

  function hear(mine: Run, samples: Float32Array, convert: ReturnType<typeof createConverter>) {
    const ear = mine.ear
    if (run !== mine || !ear || state.step !== 'listening' && state.step !== 'speaking') return
    const happened = ear.hear(samples)
    // The engine of the window hears for itself, so nothing is kept for that.
    if (mine.by === 'mac') { const piece = new Uint8Array(convert(samples).slice().buffer); mine.sound.push(piece); mine.bytes += piece.length }
    if (happened === 'begins') {
      if (state.step === 'speaking') interrupt(mine, ear)
      if (run === mine) mine.longest ??= setTimeout(() => void finish(mine, true), LONGEST_TURN_MS)
    } else if (happened === 'ends') {
      // Otherwise the last words of the engine are still coming.
      if (mine.still === undefined) void finish(mine)
    } else if (!ear.speaks()) { while (mine.sound.length && mine.bytes - mine.sound[0]!.length >= BEFORE_BYTES) mine.bytes -= mine.sound.shift()!.length }
    // The timer comes late in a window that nobody looks at.
    else if (mine.bytes > MOST_BYTES - BYTES_PER_SECOND) void finish(mine, true)
  }

  /**
   * Somebody speaks while an answer is read, and that is the next message. The helper of the Mac gets it from its first word. The engine
   * of the window only listens from here on, because before that it would have written down the answer, so it can miss the first word.
   */
  function interrupt(mine: Run, ear: Ear) {
    mine.turn++
    ear.expectEcho(false)
    // Before the voice stops, because whoever reads is told of that at once.
    mine.reads = false; set({ step: 'listening', note: undefined }); voice.stop()
    if (mine.by === 'away' && mine.with.elsewhere() !== 'allowed') { over(mine, 'Solum did not listen. This chat stays on this computer or private mode is on, and the speech recognition of this app may send the sound to its maker, such as Apple or Google.'); return }
    mine.heardAt = Date.now(); watchSilence(mine)
    if (mine.by !== 'mac') startEngine(mine)
  }

  function startEngine(mine: Run) {
    mine.words = ''; mine.engine = true
    web.start(mine.with.workspace, mine.with.language, mine.by === 'here')
  }
  /** The engine of the window says what it hears while somebody speaks. Its words count as speech too, for a microphone that gives it no sound beside this one. */
  function words(mine: Run) {
    if (run !== mine || !mine.engine) return
    const { step, lines, interim, problem } = web.get()
    if (step === 'off') { if (problem) { mine.engine = false; over(mine, problem) } return }
    const text = joinSpoken([...lines.map(({ text }) => text), interim])
    if (step === 'listening' && state.step !== 'listening' && !mine.asking) set({ step: 'listening' })
    if (text === mine.words) return
    mine.words = text
    if (state.step !== 'listening') return
    mine.longest ??= setTimeout(() => void finish(mine, true), LONGEST_TURN_MS)
    clearTimeout(mine.still)
    mine.still = setTimeout(() => { mine.still = undefined; if (!mine.ear?.speaks()) void finish(mine) }, WORDS_STILL_MS)
  }

  /** Nobody has to be there for ever. Noise is no word, so it does not count. */
  function watchSilence(mine: Run) {
    clearTimeout(mine.silence)
    mine.silence = setTimeout(() => {
      if (run !== mine) return
      if (mine.ear?.speaks() || mine.words) { mine.heardAt = Date.now() - SILENT_MS + 5000; watchSilence(mine) } else over(mine, ENDED.silence)
    }, Math.max(0, mine.heardAt + SILENT_MS - Date.now()))
  }

  async function listen(mine: Run) {
    const turn = ++mine.turn, mac = mine.with.mac(), who = await whoHears(mine.with.language, mine.with.elsewhere, mac, web)
    if (run !== mine || mine.turn !== turn) return
    if (!who.by) { over(mine, who.note, '', { asks: who.asks, why: who.why, ended: state.step !== 'starting' }); return }
    mine.by = who.by; mine.api = mac?.api
    if (!await openEar(mine, false) || mine.turn !== turn) return
    // What was heard under an answer is not the beginning of a message, unless somebody speaks already.
    if (!mine.ear?.speaks()) forget(mine)
    set({ why: who.why })
    watchSilence(mine)
    if (mine.by === 'mac') set({ step: 'listening' })
    // It says itself when it listens.
    else startEngine(mine)
  }

  async function finish(mine: Run, limit = false) {
    if (run !== mine || state.step !== 'listening') return
    const turn = ++mine.turn, { sound, api, by } = mine, asking = mine.asking = new AbortController()
    let text = '', problem: TalkNote | undefined
    set({ step: 'thinking', note: undefined })
    if (by === 'mac') {
      close(mine);
      ({ text, problem } = await recognizeOnMac(api!, mine.with.language, sound, asking.signal))
    } else {
      const last = web.finish()
      close(mine)
      await last
      mine.engine = false; text = mine.words; mine.words = ''
    }
    if (run !== mine || mine.turn !== turn) return
    mine.asking = undefined
    // One that went wrong or was too long is for the user to look at first.
    if (problem || limit && text) { over(mine, problem ?? ENDED.limit, text); return }
    if (!text) { void listen(mine); return }
    mine.heardAt = Date.now()
    mine.with.say(text)
  }

  return {
    get: () => state,
    watch: (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener) } },
    /** After a press only. */
    start(talkWith: TalkWith) {
      if (run) return
      // It would take turns with a meeting that everybody wants to have whole, and hear the people in it as its user.
      if (owner.has('recording')) { set({ ...OFF, note: OTHERS[0] }); return }
      if (captions.get().step !== 'off') { set({ ...OFF, note: OTHERS[1] }); return }
      const mine: Run = run = { with: talkWith, quiet: [], turn: 0, sound: [], bytes: 0, engine: false, words: '', reads: false, heardAt: Date.now() }
      set({ ...OFF, step: 'starting' })
      mine.quiet.push(
        // Whoever comes for the microphone gets it.
        owner.watch(() => { if (owner.has('recording')) over(mine, ENDED.recording); else if (owner.has('captions')) over(mine, ENDED.captions) }),
        watchWorkspace(key => { if (key !== talkWith.workspace) over(mine, 'Another workspace was opened, so nobody listens any more.') }),
        web.watch(() => words(mine)),
      )
      void listen(mine)
    },
    /** The answer to what `say` got. Without a text to read, it listens again at once. */
    async answered(read?: ToRead) {
      const mine = run
      if (!mine || state.step !== 'thinking' || mine.asking) return
      const turn = ++mine.turn, on = () => run === mine && mine.turn === turn
      if (read?.sentences.length) {
        // First, so that the first word can already be interrupted, and the sound of the computer does not change in the middle of one.
        if (!owner.echoes() && !await openEar(mine, true) || !on()) return
        // One that hears the speakers would take the answer for the next message, so it stays closed until that is read.
        if (owner.echoes()) close(mine)
        mine.reads = true
        const how = await voice.read(read, () => { if (on()) set({ step: 'speaking' }) })
        if (!on()) return
        mine.reads = false
        if (mine.ear) mine.ear.expectEcho(false, ECHO_MS)
        else { await new Promise(resolve => setTimeout(resolve, ECHO_MS)); if (!on()) return }
        set({ note: how === 'none' ? NO_VOICE : how === 'failed' ? NOT_READ : undefined })
      }
      mine.heardAt = Date.now()
      void listen(mine)
    },
    /** Only the voice stops, and it listens again. */
    hush() { if (run?.reads) voice.stop() },
    end(why: TalkEnd, text?: string) { if (run) over(run, ENDED[why], text) },
    /** Without a word, for when nobody is there to read it. */
    cancel() { if (run) over(run, undefined, '', {}) },
    /** Something else to say while there is no conversation. */
    tell(note: TalkNote) { if (!run) set({ ...OFF, note }) },
    forget() { if (!run && state.note) set(OFF) },
  }
}
