// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createMicrophone } from './microphone'
import { createSpeaker, pickVoice } from './speaker'

const voice = (voiceURI: string, lang: string, localService = true, isDefault = false) => ({ voiceURI, name: voiceURI, lang, localService, default: isDefault }) as SpeechSynthesisVoice
/** The voices of a computer. It says nothing until a test lets a sentence end. */
class Synth extends EventTarget {
  voices: SpeechSynthesisVoice[] = []; said: SpeechSynthesisUtterance[] = []
  getVoices = () => this.voices
  speak = vi.fn((utterance: SpeechSynthesisUtterance) => { this.said.push(utterance) })
  cancel = vi.fn()
}
let synth: Synth, owner: ReturnType<typeof createMicrophone>
const make = () => createSpeaker(() => synth as unknown as SpeechSynthesis, owner)
const pass = (ms = 0) => vi.advanceTimersByTimeAsync(ms)
const over = async () => { synth.said.at(-1)!.onend!({} as SpeechSynthesisEvent); await pass() }

beforeEach(() => {
  vi.useFakeTimers(); synth = new Synth(); owner = createMicrophone()
  synth.voices = [voice('far-ko', 'ko-KR', false, true), voice('Yuna', 'ko_KR'), voice('Samantha', 'en-US', true, true), voice('Daniel', 'en-GB')]
  vi.stubGlobal('SpeechSynthesisUtterance', class { onend = null; onerror = null; constructor(readonly text: string) {} })
})
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers() })

it('takes only voices of this computer, of the language of the text', () => {
  const pick = (language: string, chosen?: string) => pickVoice(synth.voices, language, chosen)?.voiceURI
  expect([pick('ko-KR'), pick('ko'), pick('en-GB'), pick('en'), pick('en-AU')]).toEqual(['Yuna', 'Yuna', 'Daniel', 'Samantha', 'Samantha'])
  // The chosen one for its language, never for another, and never one that sends the text away.
  expect([pick('en-US', 'Daniel'), pick('ko-KR', 'Daniel'), pick('ko-KR', 'far-ko'), pick('ja-JP', 'Yuna')]).toEqual(['Daniel', 'Yuna', 'Yuna', undefined])
  expect(pickVoice([{ ...voice('unknown', 'en-US'), localService: undefined as never }], 'en')).toBeUndefined()
})

it('reads one sentence after another, and says how it ended', async () => {
  const speaker = make(), begins = vi.fn(), how = speaker.read({ sentences: ['One.', 'Two.'], language: 'en-US', voice: 'Daniel', speed: 1.25 }, begins); await pass()
  expect([begins.mock.calls.length, speaker.get().reading, synth.said.map(({ text, voice, rate, lang }) => [text, voice?.voiceURI, rate, lang])]).toEqual([1, true, [['One.', 'Daniel', 1.25, 'en-GB']]])
  await over(); await over(); expect([await how, synth.said.length, speaker.get().reading, synth.cancel.mock.calls.length]).toEqual(['done', 2, false, 0])
})

it('sends no text to a voice that is not here', async () => {
  const speaker = make(); synth.voices = synth.voices.filter(({ voiceURI }) => voiceURI !== 'Yuna')
  const begins = vi.fn(); expect([await speaker.read({ sentences: ['안녕하세요.'], language: 'ko-KR', voice: 'far-ko' }, begins), synth.speak.mock.calls.length, begins.mock.calls.length, speaker.get().reading]).toEqual(['none', 0, 0, false])
  expect(await createSpeaker(() => undefined, owner).read({ sentences: ['x'], language: 'en' })).toBe('none')
})

it('waits for the voices of an engine that has only just been asked', async () => {
  const all = synth.voices; synth.voices = []
  const speaker = make(), how = speaker.read({ sentences: ['One.'], language: 'en' }); await pass(100); expect(synth.said).toEqual([])
  synth.voices = all; synth.dispatchEvent(new Event('voiceschanged')); await pass(); await over(); expect(await how).toBe('done')
  // And not for ever.
  synth = new Synth(); const none = make().read({ sentences: ['One.'], language: 'en' }); await pass(1000); expect(await none).toBe('none')
})

it('stops at once, and what the engine says after that counts for nothing', async () => {
  const speaker = make(), how = speaker.read({ sentences: ['One.', 'Two.'], language: 'en' }); await pass()
  speaker.stop(); expect([await how, synth.cancel.mock.calls.length, speaker.get().reading]).toEqual(['stopped', 1, false])
  await over(); expect(synth.said).toHaveLength(1)
  // A new text takes the place of the old one.
  const first = speaker.read({ sentences: ['Old.'], language: 'en' }); await pass(); const second = speaker.read({ sentences: ['New.'], language: 'en' }); await pass()
  expect([await first, synth.said.at(-1)!.text]).toEqual(['stopped', 'New.']); await over(); expect(await second).toBe('done')
})

it('gives up on an engine that fails or never comes back', async () => {
  const speaker = make(), failed = speaker.read({ sentences: ['One.', 'Two.'], language: 'en' }); await pass()
  synth.said[0]!.onerror!({} as SpeechSynthesisErrorEvent); expect(await failed).toBe('failed')
  const lost = speaker.read({ sentences: ['One.'], language: 'en' }); await pass(10_000); expect([await lost, speaker.get().reading]).toEqual(['failed', false])
})

it('is quiet while a recording, the captions or a spoken message have the microphone, but not for a conversation', async () => {
  const speaker = make(), read = () => speaker.read({ sentences: ['One.'], language: 'en' })
  for (const use of ['recording', 'captions', 'voice'] as const) {
    const how = read(); await pass(); const hold = owner.hold(use, true, () => {})
    expect([use, await how, await read()]).toEqual([use, 'stopped', 'stopped']); hold.release()
  }
  const hold = owner.hold('talk', false, () => {}), how = read(); await pass(); await over(); expect(await how).toBe('done'); hold.release()
})
