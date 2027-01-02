// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import axe from 'axe-core'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { computerAbilities } from '../../../packages/core/src/onboarding/computer'
import { MicrophoneTest, SpokenAnswerVoice } from './components/VoiceSettings'
import { ComputerHere } from './computer'
import { initializeI18n } from './i18n'
import { microphone } from './microphone'

/** No test has a real microphone or voice. */
let give: (level: number) => void, refuse: boolean
const track = { stop: vi.fn(), onended: null as (() => void) | null }
const synth = Object.assign(new EventTarget(), { voices: [] as object[], getVoices: () => synth.voices, speak: vi.fn((_: { text: string; voice: { voiceURI: string }; rate: number; onend: () => void }) => {}), cancel: vi.fn() })
const pass = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms))
const said = () => screen.getByRole('status').textContent

beforeEach(() => {
  vi.useFakeTimers(); refuse = false; act(() => initializeI18n().setPreference('en'))
  vi.stubGlobal('AudioContext', class { sampleRate = 16_000; state = 'running'; audioWorklet = { addModule: async () => {} }; createMediaStreamSource() { return { connect: () => {} } } async resume() {} async close() {} })
  vi.stubGlobal('AudioWorkletNode', class { port = { postMessage: () => {}, set onmessage(listener: (event: { data: Float32Array }) => void) { give = level => act(() => listener({ data: new Float32Array(1600).fill(level) })) } } })
  Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getUserMedia: async () => { if (refuse) throw new DOMException('no', 'NotAllowedError'); return { getTracks: () => [track], getAudioTracks: () => [track] } } } })
  vi.stubGlobal('speechSynthesis', synth); vi.stubGlobal('SpeechSynthesisUtterance', class { constructor(readonly text: string) {} })
  synth.voices = [{ voiceURI: 'far', name: 'Far', lang: 'ja-JP', localService: false }, { voiceURI: 'Yuna', name: 'Yuna', lang: 'ko-KR', localService: true }, { voiceURI: 'Samantha', name: 'Samantha', lang: 'en-US', localService: true }]
})
afterEach(() => { cleanup(); expect(microphone.used()).toBe(false); vi.clearAllMocks(); vi.unstubAllGlobals(); vi.useRealTimers() })

it('shows in a test that sound arrives, in words too, and lets go of the microphone', async () => {
  render(<MicrophoneTest/>); expect(microphone.used()).toBe(false)
  fireEvent.click(screen.getByRole('button', { name: 'Test the microphone' })); await pass(0)
  const bar = () => screen.getByRole<HTMLProgressElement>('progressbar', { name: 'How loud the microphone is' }).value
  give(0.0005); expect([said(), bar() < 5, microphone.used()]).toEqual(['No sound has arrived yet. Say something.', true, true])
  give(0.1); expect([said(), bar()]).toEqual(['Sound arrives.', 58]); give(0.9); expect(bar()).toBe(100)
  vi.useRealTimers(); expect((await axe.run(document.body, { rules: { 'color-contrast': { enabled: false }, region: { enabled: false } } })).violations).toEqual([]); vi.useFakeTimers()
  fireEvent.click(screen.getByRole('button', { name: 'End the test' })); expect([microphone.used(), said()]).toEqual([false, ''])
  // By itself after a while, with the settings, and when the microphone goes.
  fireEvent.click(screen.getByRole('button')); await pass(20_000); expect(microphone.used()).toBe(false)
  fireEvent.click(screen.getByRole('button')); await pass(0); give(0.1); act(() => track.onended!()); expect(said()).toContain('The microphone is gone')
  fireEvent.click(screen.getByRole('button')); await pass(0); act(() => track.onended!()); expect(said()).toContain('No sound came from the microphone of your computer.')
  refuse = true; fireEvent.click(screen.getByRole('button')); await pass(0); expect(said()).toContain('Solum may not use the microphone.')
  refuse = false; fireEvent.click(screen.getByRole('button')); await pass(0); cleanup(); expect(microphone.used()).toBe(false)
  // On Linux it is Solum that asks.
  refuse = true; render(<ComputerHere value={computerAbilities('linux')}><MicrophoneTest/></ComputerHere>); fireEvent.click(screen.getByRole('button')); await pass(0); expect(said()).toBe('Solum may not use the microphone. Try again and choose “Allow”.')
})

it('lets the voice for answers be heard, and says when there is none on this computer', async () => {
  const page = render(<SpokenAnswerVoice language="ko-KR" voice="" speed="slow"/>)
  expect(said()).toBe('Only voices on this computer are used, so no text is sent away for this.')
  fireEvent.click(screen.getByRole('button', { name: 'Hear the voice' })); await pass(0)
  const [one] = synth.speak.mock.calls[0]!; expect([one.text, one.voice.voiceURI, one.rate]).toEqual(['제 목소리는 이렇습니다.', 'Yuna', 0.8])
  fireEvent.click(screen.getByRole('button', { name: 'Stop' })); expect(synth.cancel).toHaveBeenCalledOnce()
  // The chosen one, in its own language. One that is somewhere else is none.
  page.rerender(<SpokenAnswerVoice language="ko-KR" voice="Samantha" speed="normal"/>); fireEvent.click(screen.getByRole('button', { name: 'Hear the voice' })); await pass(0); expect(synth.speak.mock.calls.at(-1)![0].text).toBe('This is how I sound.')
  page.rerender(<SpokenAnswerVoice language="ja-JP" voice="far" speed="normal"/>); expect([said()!.startsWith('This computer has no voice of its own for this language'), screen.queryByRole('button', { name: 'Hear the voice' })]).toEqual([true, null])
  await act(async () => synth.speak.mock.calls.at(-1)![0].onend()); await pass(0)
})

it('lets a voice of each language of the app speak its own', async () => {
  for (const [lang, text] of [['de-AT', 'So klingt meine Stimme.'], ['zh-TW', '我的聲音聽起來是這樣的。'], ['zh_CN', '我的声音听起来是这样的。'], ['pt-PT', 'É assim que eu falo.']] as const) {
    synth.voices = [{ voiceURI: lang, name: lang, lang, localService: true }]; synth.dispatchEvent(new Event('voiceschanged'))
    render(<SpokenAnswerVoice language={lang.replace('_', '-')} voice="" speed="normal"/>)
    fireEvent.click(screen.getByRole('button', { name: 'Hear the voice' })); await pass(0)
    expect(synth.speak.mock.calls.at(-1)![0].text).toBe(text)
    await act(async () => synth.speak.mock.calls.at(-1)![0].onend()); await pass(0); cleanup()
  }
})
