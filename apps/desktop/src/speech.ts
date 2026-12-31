import { watchWorkspace } from './api'
import { microphone, type MicrophoneEnd, type MicrophoneUse } from './microphone'

/** From when until when something was said. */
export interface Said { from: number; to: number }
/** The speech recognition of the browser engine. TypeScript knows only its events, and not in every version. */
export interface Recognition {
  lang: string; continuous: boolean; interimResults: boolean; processLocally?: boolean
  onstart: (() => void) | null; onend: (() => void) | null
  onresult: ((event: { resultIndex: number; results: ArrayLike<ArrayLike<{ transcript: string }> & { isFinal: boolean; /** Only the one of Solum knows when it was said. */ said?: Said }> }) => void) | null
  onerror: ((event: { error: string }) => void) | null
  start: (track?: MediaStreamTrack) => void; stop: () => void; abort: () => void
  /** Goes on with another track. Only the one of Solum can (`macCaptions.ts`). */
  follow?: (track: MediaStreamTrack) => void
}
export interface RecognitionEngine {
  new(): Recognition
  /** It never opens a microphone itself. */
  readonly takesTrack?: true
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
  'The microphone is gone, so nobody listens any more.',
  'Solum went incognito or left it, so nobody listens any more.',
] as const
/** One of the texts above, for the user to read in their language. */
export type SpeechProblem = typeof PROBLEMS[number]
const ENDED: Record<MicrophoneEnd, SpeechProblem> = {
  gone: 'The microphone is gone, so nobody listens any more.', incognito: 'Solum went incognito or left it, so nobody listens any more.',
  denied: 'Solum may not use the microphone or the speech recognition. Allow it in the settings of your computer, and try again.',
}

/** `from` and `to` are at least the time in which it was said, which can be long before it came. */
export interface HeardLine extends Said { id: number; text: string }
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
  /** The microphone that took the place of one that was gone. */
  moved?: string
  problem?: SpeechProblem
}
const OFF: SpeechState = { step: 'off', session: 0, language: '', lines: [], interim: '', local: true }
const MOST_LINES = 200, MOST_CHARACTERS = 1000
/** An engine ends by itself after a silence. When it ends sooner than this without having heard anything, that counts as a failure. */
const WORKED_MS = 3000, FAILURES = 6
/** How long an engine gets for its last words after it was told that nothing more comes. */
const LAST_WORDS_MS = 2000
/** The engine of a browser does not say when something was said. While it is about this late with one line, the next one is said already. */
const LATE_MS = 2000

/**
 * One that listens in this window, for the captions unless it is said otherwise. It is bound to the workspace in which it began, and
 * what was heard goes away with that. What is heard for `voice` becomes one text, so nothing of it is cut or left out.
 */
export function createSpeech(engine: () => RecognitionEngine | undefined = engineOf, owner = microphone, use: Exclude<MicrophoneUse, 'recording'> = 'captions') {
  interface Run { stop: () => void; finish: () => void; over?: () => void; finished?: Promise<void> }
  let state = OFF, run: Run | undefined, last = 0
  const most = use === 'voice' ? Infinity : MOST_CHARACTERS
  const listeners = new Set<() => void>()
  const set = (next: Partial<SpeechState>) => { state = { ...state, ...next }; listeners.forEach(listener => listener()) }

  /** Whatever comes from the engine after this is dropped. */
  const stop = (problem?: SpeechProblem) => {
    const mine = run
    // First, because an engine can say something while it is being stopped.
    run = undefined
    mine?.stop()
    if (state.step !== 'off' || problem) set({ step: 'off', lines: [], interim: '', problem })
    mine?.over?.()
  }

  /** Only when the engine knows the switch for it, and says that it has what this language needs. */
  async function staysHere(language: string, own?: RecognitionEngine): Promise<boolean> {
    const Engine = own ?? engine()
    try { return !!Engine?.available && 'processLocally' in new Engine() && await Engine.available({ langs: [language], processLocally: true }) === 'available' } catch { return false }
  }

  return {
    get: () => state,
    watch: (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener) } },
    supported: () => engine() !== undefined,
    /** Whether the engine can do this language without sending the sound anywhere. */
    staysHere,
    /** A recording has the microphone now, and the engine would open it once more beside that. */
    beside: () => owner.beside(use, !takesTrack()) === 'recording',
    /** With `local`, the engine is told to keep the sound on this computer, and refuses when it cannot. `own` takes the place of the one of the browser. */
    start(workspace: string, language: string, local: boolean, own?: RecognitionEngine) {
      if (run) return
      const Engine = own ?? engine()
      if (!Engine) { set({ problem: 'This app cannot recognize speech here.' }); return }
      const shares = own?.takesTrack ?? takesTrack()
      const hold = owner.hold(use, !shares, why => { if (run === mine) stop(ENDED[why]) }, (stream, name) => {
        if (run !== mine || finishing) return
        if (name !== undefined) set({ moved: name })
        const [track] = stream.getAudioTracks()
        // One that cannot go on says what it has, and the next round begins with the new one.
        if (track && current?.follow) current.follow(track); else try { current?.stop() } catch { /* It has ended with the track, and the next round begins by itself. */ }
      })
      let current: Recognition | undefined, timer: ReturnType<typeof setTimeout> | undefined, failures = 0, finishing = false
      const unwatch = watchWorkspace(key => { if (run === mine && key !== workspace) stop('Another workspace was opened, so nobody listens any more.') })
      const letGo = () => {
        const gone = current
        current = undefined
        if (!gone) return
        gone.onstart = gone.onend = gone.onresult = gone.onerror = null
        try { gone.abort() } catch { /* It had ended by itself. */ }
      }
      const mine: Run = run = {
        stop: () => { clearTimeout(timer); unwatch(); letGo(); hold.release() },
        finish: () => {
          clearTimeout(timer)
          // Before it listens and between two rounds, there is nothing to wait for.
          if (!current || state.step !== 'listening') { stop(); return }
          finishing = true
          try { current.stop() } catch { stop(); return }
          // At once, and not only when the engine is done with what it has.
          hold.release()
          timer = setTimeout(() => { if (run === mine) stop() }, LAST_WORDS_MS)
        },
      }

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
        let heard = false, /** Nothing of the next line was said before. */ since = began
        recognition.onstart = () => { if (late()) return; if (!heard) since = Date.now(); set({ step: 'listening' }) }
        recognition.onresult = ({ resultIndex, results }) => {
          if (late()) return
          heard = true; failures = 0
          const done: HeardLine[] = [], now = Date.now()
          let interim = ''
          for (let i = resultIndex; i < results.length; i++) {
            const { from: began, to } = results[i]!.said ?? { from: since, to: now }, text = results[i]![0]!.transcript.replace(/\s+/g, ' ').trim()
            if (!results[i]!.isFinal) interim += (interim && ' ') + text
            // A long one becomes several lines, so that none is too long to show or to translate.
            else for (let from = 0; from < text.length; from += most) done.push({ id: ++last, text: text.slice(from, from + most), from: began, to })
          }
          if (done.length) since = Math.max(since, now - LATE_MS)
          set({ step: 'listening', interim: interim.slice(-most), ...(done.length && { lines: [...state.lines, ...done].slice(-MOST_LINES) }) })
        }
        recognition.onerror = ({ error }) => {
          // It can miss the microphone that was just closed. Its end comes after this.
          if (late() || finishing) return
          if (error === 'not-allowed' || error === 'service-not-allowed') stop('Solum may not use the microphone or the speech recognition. Allow it in the settings of your computer, and try again.')
          // One that is gone is looked for already.
          else if (error === 'audio-capture') { if (!shares || !hold.moving()) stop('No microphone was found.') }
          else if (error === 'broken') stop('The speech recognition stopped working. Try again later.')
          else if (error === 'language-not-supported') stop('This language cannot be recognized here.')
        }
        recognition.onend = () => {
          if (late()) return
          if (finishing) { stop(); return }
          letGo()
          if (heard || Date.now() - began >= WORKED_MS) failures = 0
          else if (++failures === FAILURES) { stop('The speech recognition stopped working. Try again later.'); return }
          set({ interim: '', ...(use === 'voice' && state.interim && { lines: [...state.lines, { id: ++last, text: state.interim, from: since, to: Date.now() }] }) })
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
        void staysHere(language, own).then(yes => {
          if (run !== mine) return
          if (yes) hear()
          else stop('The speech recognition cannot keep the sound on this computer.')
        })
      }
      set({ step: 'starting', session: state.session + 1, language, lines: [], interim: '', moved: undefined, problem: undefined, local })
      begin()
    },
    stop: () => stop(),
    /** Closes the microphone now and lets the engine say its last words, which are in the state before this is over. */
    finish(): Promise<void> {
      const mine = run
      if (!mine) return Promise.resolve()
      return mine.finished ??= new Promise(resolve => { mine.over = resolve; mine.finish() })
    },
    /** Also forgets what was heard. */
    clear() { stop(); state = { ...OFF, session: state.session }; set({}) },
  }
}

export const speech = createSpeech()
/** For the message field of a chat. Its own, because what it hears is no caption, and what the captions hear is no message. */
export const voiceSpeech = createSpeech(engineOf, microphone, 'voice')
