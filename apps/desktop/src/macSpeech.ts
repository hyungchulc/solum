import type { SpeechFailure } from '../../../packages/core/src/meetings/meetingCompletion'
import { watchWorkspace, type Api } from './api'
import type { MessageKey } from './i18n'
import type { MicrophoneEnd } from './microphone'
import { base64, BYTES_PER_SECOND, createConverter, MICROPHONE_DENIED, MICROPHONE_SILENT, openMicrophone, RecorderProblem, type OpenMicrophone } from './recorder'
import type { SpeechProblem } from './speech'
import { joinSpoken } from './voiceText'

/** Why this Mac does not recognize a message by itself now, in a sentence that also says what helps. */
export const WHY_NOT = {
  permission: 'macOS asks once whether Solum may recognize speech. It happens on this Mac, and the sound is sent nowhere.',
  denied: 'Speech recognition is switched off for Solum. Switch it on in System Settings, and try again.',
  restricted: 'This Mac does not allow speech recognition, such as because of a rule of your company.',
  language: 'This Mac cannot recognize this language by itself yet. Choose another one, or add it in System Settings under Keyboard, Dictation.',
  busy: 'This Mac is writing down a recording now, so it cannot recognize a message by itself until that is done.',
  incognito: 'The speech recognition of this Mac needs the sound in a file for a moment, so Solum does not use it while it is incognito.',
  failed: 'The speech recognition of this Mac does not work right now.',
} as const satisfies Record<string, MessageKey>
export type WhyNot = keyof typeof WHY_NOT
const KIND: Partial<Record<SpeechFailure, WhyNot>> = {
  authorizationNotDetermined: 'permission', authorizationUnknown: 'permission', authorizationDenied: 'denied', authorizationRestricted: 'restricted',
  invalidLocale: 'language', onDeviceUnsupported: 'language', unavailable: 'language', busy: 'busy',
}
const LOST = 'What you said could not be turned into text, and nothing of the sound was kept. Say it again.', PARTLY = 'A part of what you said is missing, because it could not be recognized. Read the message before you send it.'
export type MacProblem = (typeof WHY_NOT)[WhyNot] | typeof LOST | typeof PARTLY | RecorderProblem['key']
/** Why nobody listens any more when the microphone was taken away. */
export const TAKEN: Record<MicrophoneEnd, SpeechProblem> = {
  gone: 'The microphone is gone, so nobody listens any more.', incognito: 'Solum went incognito or left it, so nobody listens any more.',
  denied: MICROPHONE_DENIED, silent: MICROPHONE_SILENT,
}

/** The Mac app with the helper that recognizes speech. Not there anywhere else. */
export interface Mac { api: Pick<Api, 'checkSpoken' | 'recognizeSpoken'>; incognito: boolean; /** What it listens for: a language, or `auto`, because it can find out by itself which one is spoken. */ language: string }

/**
 * Who recognizes a message now: this Mac by itself (`mac`), else the engine of the window, on this computer (`here`) or maybe somewhere
 * else (`away`). Asked again before every press, and by the settings. Whoever gets `away` has to say so, with `why` it is not this Mac.
 * `language` is for that engine, which has to be told one.
 */
export async function whereNow(language: string, mac: Mac | undefined, engine: { supported: () => boolean; staysHere: (language: string) => Promise<boolean> }): Promise<{ by: 'mac' | 'here' | 'away' | 'none'; why?: WhyNot; languages?: readonly string[] }> {
  // The helper needs a file, and in incognito nothing of the user gets on the disk.
  const { why, languages } = !mac ? {} : mac.incognito ? { why: 'incognito' as const } : await mac.api.checkSpoken(mac.language).then(({ reason, languages }) => ({ why: reason && (KIND[reason] ?? 'failed'), languages }), () => ({ why: 'failed' as const, languages: undefined }))
  if (mac && !why) return { by: 'mac', languages }
  if (await engine.staysHere(language)) return { by: 'here', why }
  // macOS has one permission for both, so the other engine could not listen either.
  return { by: !engine.supported() || why === 'permission' || why === 'denied' || why === 'restricted' ? 'none' : 'away', why }
}

/** One message is two minutes at most, and solumd takes no more. */
export const MOST_BYTES = 120 * BYTES_PER_SECOND
/** As solumd wants it: 16-bit samples of one channel at 16 kHz, with the header of 44 bytes. */
function wavOf(pieces: readonly Uint8Array[], bytes: number): Uint8Array {
  const out = new Uint8Array(44 + bytes), view = new DataView(out.buffer), text = (at: number, value: string) => out.set(new TextEncoder().encode(value), at)
  text(0, 'RIFF'); view.setUint32(4, 36 + bytes, true); text(8, 'WAVEfmt '); view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true)
  view.setUint32(24, BYTES_PER_SECOND / 2, true); view.setUint32(28, BYTES_PER_SECOND, true); view.setUint16(32, 2, true); view.setUint16(34, 16, true); text(36, 'data'); view.setUint32(40, bytes, true)
  let at = 44
  for (const piece of pieces) { out.set(piece, at); at += piece.length }
  return out
}

/** The answer of the helper to one piece of sound. Nothing of the sound is there after it. */
export const askMac = (api: Mac['api'], language: string, pieces: readonly Uint8Array[], signal: AbortSignal) =>
  api.recognizeSpoken(language, base64(wavOf(pieces, pieces.reduce((sum, piece) => sum + piece.length, 0))), signal)
export const whyOf = (reason: string | undefined): WhyNot | undefined => KIND[reason as SpeechFailure]

/** What this Mac understands of one message, and what of it went wrong. */
export function recognizeOnMac(api: Mac['api'], language: string, pieces: readonly Uint8Array[], signal: AbortSignal): Promise<{ text: string; problem?: MacProblem; /** Nothing of it was recognized. */ failed?: true }> {
  return askMac(api, language, pieces, signal).then(answer => {
    if ('lines' in answer) return { text: joinSpoken(answer.lines), problem: answer.gaps ? PARTLY : undefined }
    const why = whyOf(answer.reason)
    return { text: '', problem: why ? WHY_NOT[why] : LOST, failed: true as const }
  }, () => ({ text: '', problem: LOST, failed: true as const }))
}

export interface MacSpeechState {
  /** `writing` from when the microphone is closed until the words are there. */
  step: 'off' | 'starting' | 'listening' | 'writing'
  lines: { text: string }[]; interim: ''
  problem?: SpeechProblem | MacProblem
}
const OFF: MacSpeechState = { step: 'off', lines: [], interim: '' }

/**
 * Hears one message for the helper of the Mac app, which takes finished sound only. So there are no words while somebody speaks. The
 * sound is in the memory of this window until it is given to solumd, and nowhere else. Same shape as `createSpeech`.
 */
export function createMacSpeech(open: OpenMicrophone = openMicrophone) {
  interface Run { microphone: AbortController; asking: AbortController; finish: () => void; unwatch: () => void; problem?: SpeechProblem | typeof PARTLY; over?: () => void; finished?: Promise<void> }
  let state = OFF, run: Run | undefined
  const listeners = new Set<() => void>()
  const set = (next: Partial<MacSpeechState>) => { state = { ...state, ...next }; listeners.forEach(listener => listener()) }

  /** Whatever comes after this is dropped. An answer that nobody waits for any more ends the helper, and its file goes. */
  function end(problem?: MacSpeechState['problem'], text = '') {
    const mine = run
    run = undefined
    mine?.unwatch(); mine?.microphone.abort(); mine?.asking.abort()
    // Before the end, as the other engine has its last words before that.
    if (text) set({ lines: [{ text }] })
    if (state.step !== 'off' || problem) set({ ...OFF, problem })
    mine?.over?.()
  }

  return {
    get: () => state,
    watch: (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener) } },
    start(workspace: string, language: string, api: Mac['api']) {
      if (run) return
      let pieces: Uint8Array[] = [], bytes = 0, loud = false, sounded = false, convert: ReturnType<typeof createConverter> | undefined
      const mine: Run = run = {
        microphone: new AbortController(), asking: new AbortController(),
        unwatch: watchWorkspace(key => { if (run === mine && key !== workspace) end('Another workspace was opened, so nobody listens any more.') }),
        finish() {
          mine.microphone.abort()
          if (state.step === 'writing') return
          // Only silence is nothing to recognize. Nothing but zeros is not even that: no room is so quiet.
          if (state.step !== 'listening' || !loud) { end(mine.problem ?? (!sounded && bytes > BYTES_PER_SECOND ? MICROPHONE_SILENT : undefined)); return }
          set({ step: 'writing' })
          const sound = pieces
          pieces = []
          void recognizeOnMac(api, language, sound, mine.asking.signal).then(({ text, problem, failed }) => { if (run === mine) end(failed ? problem : mine.problem ?? problem, text) })
        },
      }
      set({ ...OFF, step: 'starting', problem: undefined })
      open(samples => {
        if (run !== mine || !convert || state.step !== 'listening') return
        sounded ||= samples.some(value => value !== 0); loud ||= samples.some(value => Math.abs(value) > 0.002)
        const piece = new Uint8Array(convert(samples).slice().buffer).subarray(0, MOST_BYTES - bytes)
        pieces.push(piece); bytes += piece.length
      }, (why = 'gone') => {
        if (run !== mine) return
        // What was said in incognito, or before it, is not for the other field.
        if (why === 'incognito' || state.step !== 'listening') { if (state.step !== 'writing' || why === 'incognito') end(TAKEN[why]); return }
        mine.problem = TAKEN[why]; mine.finish()
      // A moment is missing between the two microphones, so the user reads it before it is sent. Nothing is, when the first one never gave a sound.
      }, mine.microphone.signal, 'voice', () => { if (loud) mine.problem = PARTLY }).then(({ rate, close }) => {
        if (run !== mine) { close(); return }
        convert = createConverter(rate)
        set({ step: 'listening' })
      }, (error: unknown) => { if (run === mine) end(error instanceof RecorderProblem ? error.key : 'The microphone could not be opened.') })
    },
    stop: () => end(),
    /** Closes the microphone now. The words are in the state before this is over. */
    finish(): Promise<void> {
      const mine = run
      if (!mine) return Promise.resolve()
      return mine.finished ??= new Promise(resolve => { mine.over = resolve; mine.finish() })
    },
  }
}

export const macSpeech = createMacSpeech()
