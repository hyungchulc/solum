import { microphone } from './microphone'

export interface ToRead {
  sentences: readonly string[]
  /** Of the text, such as `ko-KR` or only `ko`. */
  language: string
  /** The address of the voice that the user chose. It is only used for its own language. */
  voice?: string
  speed?: number
}
/** `none`: no voice of this computer speaks this language. `stopped`: by the user, or because something else uses the microphone. */
export type HowRead = 'done' | 'stopped' | 'none' | 'failed'
export const SPEEDS = { slow: 0.8, normal: 1, fast: 1.25, faster: 1.5 } as const

const main = (language: string) => language.replace('_', '-').toLowerCase()
/**
 * Only a voice that says of itself that it is on this computer. Any other gets the text at its maker, and what an answer says is nobody's
 * business. When there is none for the language, nothing is read: another voice would only make noise of it.
 */
export function pickVoice(voices: readonly SpeechSynthesisVoice[], language: string, chosen = ''): SpeechSynthesisVoice | undefined {
  const wanted = main(language), here = voices.filter(voice => voice.localService === true && main(voice.lang).split('-')[0] === wanted.split('-')[0])
  return here.find(voice => voice.voiceURI === chosen) ?? here.find(voice => main(voice.lang) === wanted && voice.default) ?? here.find(voice => main(voice.lang) === wanted) ?? here.find(voice => voice.default) ?? here[0]
}

/** The list of an engine can be empty until it has looked for its voices. */
const VOICES_MS = 1000
/** After this without an end, the engine has lost the sentence. A slow voice says about ten letters in a second, or four syllables of Korean. */
const lostAfter = (text: string, speed: number) => 5000 + text.length * 400 / speed

/**
 * Reads one text after another aloud, with the voices of the system. It is quiet while the microphone is used for anything but a
 * conversation: a recording would have the voice in it, and somebody who speaks a message wants to be heard.
 */
export function createSpeaker(engine = () => typeof speechSynthesis === 'undefined' ? undefined : speechSynthesis, owner = microphone) {
  let state: { reading: boolean; voices: readonly SpeechSynthesisVoice[] } = { reading: false, voices: [] }, run: { stop: () => void } | undefined, watched: unknown
  const listeners = new Set<() => void>()
  const set = (next: Partial<typeof state>) => { state = { ...state, ...next }; listeners.forEach(listener => listener()) }
  function look() {
    const synth = engine()
    if (!synth) { if (state.voices.length) set({ voices: [] }); return [] }
    if (watched !== synth) { watched = synth; synth.addEventListener?.('voiceschanged', look) }
    const voices = synth.getVoices()
    // Told only when something changed, because an engine makes a new list for every look.
    if (voices.length !== state.voices.length || voices.some((voice, index) => { const old = state.voices[index]!; return voice.voiceURI !== old.voiceURI || voice.localService !== old.localService || voice.lang !== old.lang })) set({ voices })
    return voices
  }
  const end = () => { const mine = run; run = undefined; mine?.stop(); if (state.reading) set({ reading: false }) }
  owner.watch(() => { if (run && owner.others('talk')) end() })
  const found = (synth: SpeechSynthesis) => new Promise<void>(resolve => { const timer = setTimeout(resolve, VOICES_MS); synth.addEventListener?.('voiceschanged', () => { clearTimeout(timer); resolve() }, { once: true }) })

  return {
    get: () => state,
    watch: (listener: () => void) => { listeners.add(listener); look(); return () => { listeners.delete(listener) } },
    supported: () => engine() !== undefined,
    stop: end,
    /** `begins` once there is a voice for it. */
    async read({ sentences, language, voice: chosen, speed = 1 }: ToRead, begins?: () => void): Promise<HowRead> {
      end()
      const synth = engine()
      if (!synth) return 'none'
      if (owner.others('talk')) return 'stopped'
      let stop = () => {}
      const mine = run = { stop: () => { synth.cancel(); stop() } }
      if (!look().length) await found(synth)
      if (run !== mine) return 'stopped'
      const voice = pickVoice(look(), language, chosen)
      if (!voice) { run = undefined; return 'none' }
      set({ reading: true }); begins?.()
      for (const text of sentences) {
        const said = await new Promise<boolean>(resolve => {
          // Held here until it is over, because an engine can forget one that nobody holds, and its end with it.
          const utterance = new SpeechSynthesisUtterance(text), timer = setTimeout(() => resolve(false), lostAfter(text, speed))
          stop = () => { clearTimeout(timer); resolve(false) }
          utterance.voice = voice; utterance.lang = voice.lang; utterance.rate = speed
          utterance.onend = () => { clearTimeout(timer); resolve(true) }
          utterance.onerror = () => { clearTimeout(timer); resolve(false) }
          synth.speak(utterance)
        })
        if (run !== mine) return 'stopped'
        if (!said) { end(); return 'failed' }
      }
      run = undefined; set({ reading: false })
      return 'done'
    },
  }
}

export const speaker = createSpeaker()
