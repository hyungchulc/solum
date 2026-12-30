import { watchWorkspace } from './api'
import { microphone, type MicrophoneEnd, type MicrophoneHold } from './microphone'

/** The speech recognition of the browser engine. TypeScript knows only its events, and not in every version. */
interface Recognition {
  lang: string; continuous: boolean; interimResults: boolean; processLocally?: boolean
  onstart: (() => void) | null; onend: (() => void) | null
  onresult: ((event: { resultIndex: number; results: ArrayLike<ArrayLike<{ transcript: string }> & { isFinal: boolean }> }) => void) | null
  onerror: ((event: { error: string }) => void) | null
  start: (track?: MediaStreamTrack) => void; abort: () => void
}
export interface RecognitionEngine {
  new(): Recognition
  /** Only newer engines have it, and only they can be told to keep the sound here. */
  available?: (options: { langs: string[]; processLocally: boolean }) => Promise<string>
}
const engineOf = (): RecognitionEngine | undefined => {
  const { SpeechRecognition, webkitSpeechRecognition } = window as unknown as Record<string, RecognitionEngine | undefined>
  return SpeechRecognition ?? webkitSpeechRecognition
}
/**
 * Whether the engine listens to a track that it is given, so that it and a recording have one microphone. Chromium does since 135. An
 * engine that does not would say nothing and open the microphone once more, so only one that is known to counts. The one of macOS does not.
 */
const takesTrack = () => Number(/\bChrome\/(\d+)/.exec(navigator.userAgent)?.[1]) >= 135

const PROBLEMS = [
  'This app cannot recognize speech here.', 'Solum may not use the microphone or the speech recognition. Allow it in the settings of your computer, and try again.', 'No microphone was found.',
  'This language cannot be recognized here.', 'The speech recognition stopped working. Try again later.', 'Another workspace was opened, so nobody listens any more.', 'The speech recognition cannot keep the sound on this computer.',
  'A meeting is being recorded, and here the speech recognition cannot share the microphone with it. End the recording first.', 'The microphone is gone, so nobody listens any more.',
  'Solum went incognito or left it, so nobody listens any more.',
] as const
/** One of the texts above, for the user to read in their language. */
export type SpeechProblem = typeof PROBLEMS[number]
const ENDED: Record<MicrophoneEnd, SpeechProblem> = {
  gone: 'The microphone is gone, so nobody listens any more.', incognito: 'Solum went incognito or left it, so nobody listens any more.',
  denied: 'Solum may not use the microphone or the speech recognition. Allow it in the settings of your computer, and try again.',
}
export const TAKEN: SpeechProblem = 'A meeting is being recorded, and here the speech recognition cannot share the microphone with it. End the recording first.'

export interface HeardLine { id: number; text: string; at: number }
export interface SpeechState {
  step: 'off' | 'starting' | 'listening'
  /** Another one after every start. */
  session: number
  /** What it listens for. */
  language: string
  /** The newest ones of this session. They are only in the memory of this window, and go away when it ends. */
  lines: HeardLine[]
  /** What is being said right now, which can still change. */
  interim: string
  /** False when the engine may send the sound to its maker. */
  local: boolean
  problem?: SpeechProblem
}
const OFF: SpeechState = { step: 'off', session: 0, language: '', lines: [], interim: '', local: true }
const MOST_LINES = 200, MOST_CHARACTERS = 1000
/** An engine ends by itself after a silence. When it ends sooner than this without having heard anything, that counts as a failure. */
const WORKED_MS = 3000, FAILURES = 6

/** The one that listens in this window. It is bound to the workspace in which it began, and what was heard goes away with that. */
export function createSpeech(engine: () => RecognitionEngine | undefined = engineOf, owner = microphone) {
  let state = OFF, run: { stop: () => void } | undefined, last = 0
  const listeners = new Set<() => void>()
  const set = (next: Partial<SpeechState>) => { state = { ...state, ...next }; listeners.forEach(listener => listener()) }

  /** Whatever comes from the engine after this is dropped. */
  const stop = (problem?: SpeechProblem) => {
    const mine = run
    // First, because an engine can say something while it is being stopped.
    run = undefined
    mine?.stop()
    if (state.step !== 'off' || problem) set({ step: 'off', lines: [], interim: '', problem })
  }

  /** Only when the engine knows the switch for it, and says that it has what this language needs. */
  async function staysHere(language: string): Promise<boolean> {
    const Engine = engine()
    try { return !!Engine?.available && 'processLocally' in new Engine() && await Engine.available({ langs: [language], processLocally: true }) === 'available' } catch { return false }
  }

  return {
    get: () => state,
    watch: (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener) } },
    supported: () => engine() !== undefined,
    /** Whether the engine can do this language without sending the sound anywhere. */
    staysHere,
    /** Something else has the microphone now and cannot share it with the engine. */
    taken: () => owner.blocks('captions', !takesTrack()) !== undefined,
    /** With `local`, the engine is told to keep the sound on this computer, and refuses when it cannot. */
    start(workspace: string, language: string, local: boolean) {
      if (run) return
      const Engine = engine()
      if (!Engine) { set({ problem: 'This app cannot recognize speech here.' }); return }
      const shares = takesTrack()
      let hold: MicrophoneHold
      // Before anything is opened, and before the engine gets to open it.
      try { hold = owner.hold('captions', !shares, why => { if (run === mine) stop(ENDED[why]) }) } catch { set({ problem: TAKEN }); return }
      let current: Recognition | undefined, timer: ReturnType<typeof setTimeout> | undefined, failures = 0
      const unwatch = watchWorkspace(key => { if (run === mine && key !== workspace) stop('Another workspace was opened, so nobody listens any more.') })
      const letGo = () => {
        const gone = current
        current = undefined
        if (!gone) return
        gone.onstart = gone.onend = gone.onresult = gone.onerror = null
        try { gone.abort() } catch { /* It had ended by itself. */ }
      }
      const mine = run = { stop: () => { clearTimeout(timer); unwatch(); letGo(); hold.release() } }

      const listen = (track?: MediaStreamTrack) => {
        let recognition: Recognition
        try {
          recognition = new Engine()
          Object.assign(recognition, { lang: language, continuous: true, interimResults: true, ...(local && { processLocally: true }) })
        } catch { stop(local ? 'The speech recognition cannot keep the sound on this computer.' : 'The speech recognition stopped working. Try again later.'); return }
        // This one has to have taken it. An engine can have the switch and not obey it.
        if (local && recognition.processLocally !== true) { stop('The speech recognition cannot keep the sound on this computer.'); return }
        current = recognition
        // An engine can still deliver what it had begun after it was stopped.
        const late = () => run !== mine || current !== recognition
        const began = Date.now()
        let heard = false
        recognition.onstart = () => { if (!late()) set({ step: 'listening' }) }
        recognition.onresult = ({ resultIndex, results }) => {
          if (late()) return
          heard = true; failures = 0
          const done: HeardLine[] = []
          let interim = ''
          for (let i = resultIndex; i < results.length; i++) {
            const text = results[i]![0]!.transcript.replace(/\s+/g, ' ').trim()
            if (!results[i]!.isFinal) interim += (interim && ' ') + text
            // A long one becomes several lines, so that none is too long to show or to translate.
            else for (let from = 0; from < text.length; from += MOST_CHARACTERS) done.push({ id: ++last, text: text.slice(from, from + MOST_CHARACTERS), at: Date.now() })
          }
          set({ step: 'listening', interim: interim.slice(-MOST_CHARACTERS), ...(done.length && { lines: [...state.lines, ...done].slice(-MOST_LINES) }) })
        }
        recognition.onerror = ({ error }) => {
          if (late()) return
          if (error === 'not-allowed' || error === 'service-not-allowed') stop('Solum may not use the microphone or the speech recognition. Allow it in the settings of your computer, and try again.')
          else if (error === 'audio-capture') stop('No microphone was found.')
          else if (error === 'language-not-supported') stop('This language cannot be recognized here.')
        }
        recognition.onend = () => {
          if (late()) return
          letGo()
          if (heard || Date.now() - began >= WORKED_MS) failures = 0
          else if (++failures === FAILURES) { stop('The speech recognition stopped working. Try again later.'); return }
          set({ interim: '' })
          timer = setTimeout(begin, 250 * 2 ** failures)
        }
        try { if (track) recognition.start(track); else recognition.start() } catch { stop('The speech recognition stopped working. Try again later.') }
      }
      const hear = () => {
        if (!shares) { listen(); return }
        hold.stream().then(stream => {
          if (run !== mine) return
          const [track] = stream.getAudioTracks()
          // Without one, the engine would open the microphone itself.
          if (track) listen(track); else stop('No microphone was found.')
        }, (error: DOMException) => {
          if (run === mine) stop(error.name === 'NotAllowedError' ? ENDED.denied : error.name === 'NotFoundError' ? 'No microphone was found.' : 'The speech recognition stopped working. Try again later.')
        })
      }
      // Before every round, because what was known when the page was drawn can be something else by now.
      const begin = () => {
        if (!local) { hear(); return }
        void staysHere(language).then(yes => {
          if (run !== mine) return
          if (yes) hear()
          else stop('The speech recognition cannot keep the sound on this computer.')
        })
      }
      set({ step: 'starting', session: state.session + 1, language, lines: [], interim: '', problem: undefined, local })
      begin()
    },
    stop: () => stop(),
    /** Also forgets what was heard. */
    clear() { stop(); state = { ...OFF, session: state.session }; set({}) },
  }
}

export const speech = createSpeech()
