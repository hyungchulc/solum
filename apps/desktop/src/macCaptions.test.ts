// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { OneDbRecord } from '../../../packages/core/src/types'
import { showWorkspace, type Api, type SpokenWords } from './api'
import { macEngine, NOT_UNDERSTOOD } from './macCaptions'
import { createMacSpeech } from './macSpeech'
import { microphone } from './microphone'
import { createRecorder, RATE } from './recorder'
import { createSpeech, type RecognitionEngine } from './speech'

/** What the made-up microphone gives to everybody who listens to it. */
let ears: ((samples: Float32Array) => void)[], open: number, tracks: { onended: (() => void) | null; label: string; stop: () => void }[]
const getUserMedia = vi.fn(async () => { open++; const track = { onended: null, label: 'Microphone ' + (tracks.length + 1), stop: () => { open-- } }; tracks.push(track); return { getTracks: () => [track], getAudioTracks: () => [track] } })
const check = vi.fn<Api['checkSpoken']>(), recognize = vi.fn<Api['recognizeSpoken']>()
const api = { checkSpoken: check, recognizeSpoken: recognize, startRecording: vi.fn(async () => ({ record: { id: 'm' } as OneDbRecord, lease: '' })),
  addRecording: vi.fn(async (_: string, offset: number, content: string) => ({ bytes: offset + atob(content).length })), endRecording: vi.fn(async () => ({ record: { id: 'm' } as OneDbRecord })) } as unknown as Api
/** The one of the browser, which would open a microphone of its own. */
const browser = vi.fn()
const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms)
/** A voice, which is loud and soft in turns. */
const speak = async (seconds: number) => { for (let i = 0; i < seconds * 5; i++) { await hear(0.1, 0.5); await hear(0.1, 0.05) } }
/** Tenths of a second, as they come. */
const hear = async (seconds: number, loud: number) => { for (let i = 0; i < Math.round(seconds * 10); i++) { ears.forEach(ear => ear(new Float32Array(RATE / 10).fill(loud))); await pass(100) } }
const secondsOf = (call: number) => (atob(recognize.mock.calls[call]![1]).length - 44) / RATE / 2
const begin = async () => { const speech = createSpeech(() => browser as unknown as RecognitionEngine); speech.start('key', 'ko-KR', true, macEngine(api)); await pass(0); await pass(0); return speech }
const texts = (speech: Awaited<ReturnType<typeof begin>>) => speech.get().lines.map(({ text }) => text)
const says = (...lines: string[]): SpokenWords => ({ lines, gaps: 0 })

beforeEach(() => {
  vi.useFakeTimers(); showWorkspace('key'); ears = []; tracks = []; open = 0; check.mockReset().mockResolvedValue({}); recognize.mockReset().mockResolvedValue(says('hello'))
  vi.stubGlobal('MediaStream', class { constructor(readonly tracks: unknown[]) {} })
  vi.stubGlobal('AudioContext', class { state = 'running'; sampleRate = RATE; audioWorklet = { addModule: async () => {} }; createMediaStreamSource() { return { connect: () => {}, disconnect: () => {} } } async resume() {} async close() {} })
  vi.stubGlobal('AudioWorkletNode', class { port = { postMessage: () => {}, onmessage: null as ((event: { data: Float32Array }) => void) | null }; constructor() { ears.push(data => this.port.onmessage?.({ data })) } })
  Object.assign(navigator, { mediaDevices: { getUserMedia } })
})
afterEach(() => { showWorkspace(undefined); expect([microphone.used(), open, browser.mock.calls.length]).toEqual([false, 0, 0]); vi.clearAllMocks(); vi.unstubAllGlobals(); vi.useRealTimers() })

it('gives a recording and the captions of the Mac one microphone, and each of them all that is said', async () => {
  const recorder = createRecorder()
  await recorder.start(api, 'key', 'Weekly'); const speech = await begin()
  expect([getUserMedia.mock.calls.length, open, speech.get().step, speech.beside()]).toEqual([1, 1, 'listening', true])
  await hear(1, 0); await hear(2, 0.5); expect([speech.get().interim, recognize.mock.calls.length]).toEqual(['…', 0])
  await hear(1.3, 0)
  // With the moment before the first word, so that it is whole.
  expect([texts(speech), speech.get().interim, recognize.mock.calls.length, recognize.mock.calls[0]![0]]).toEqual([['hello'], '', 1, 'ko-KR'])
  expect(secondsOf(0)).toBeGreaterThan(3.5)
  await hear(5, 0); expect([recorder.get().ms, recognize.mock.calls.length]).toEqual([9300, 1])
  speech.stop(); expect([open, recorder.get().step]).toEqual([1, 'recording']); recorder.stop(); await pass(10)
})

it('writes down a long speech in pieces, at a short pause or at the quietest moment, and drops nothing of it', async () => {
  const speech = await begin(); let count = 0
  recognize.mockImplementation(async () => says('part ' + ++count))
  await speak(5); await hear(0.4, 0); expect(texts(speech)).toEqual(['part 1'])
  // No pause at all, only one softer moment.
  await speak(11); await hear(0.1, 0.01); await speak(4)
  expect(recognize).toHaveBeenCalledTimes(2)
  await hear(1.3, 0); expect(texts(speech)).toEqual(['part 1', 'part 2', 'part 3'])
  // All of it, up to the short pause that ends each piece.
  expect([0, 1, 2].map(call => Math.round(secondsOf(call) * 10) / 10)).toEqual([5.3, 11.2, 4.3])
  speech.stop()
})

it('keeps the order, waits for a Mac that is busy, says what it did not understand, and passes over noise', async () => {
  const speech = await begin(), sentence = async () => { await hear(1, 0.5); await hear(1.3, 0) }
  recognize.mockResolvedValueOnce({ reason: 'busy' }).mockResolvedValueOnce(says('one')).mockResolvedValueOnce(says('two')).mockResolvedValueOnce({ reason: 'emptyTranscript' })
    .mockResolvedValueOnce({ reason: 'recognitionFailed' }).mockResolvedValueOnce({ lines: ['half'], gaps: 1 }).mockRejectedValueOnce(new Error('away')).mockResolvedValueOnce(says('back'))
  for (let i = 0; i < 7; i++) await sentence()
  await pass(3000)
  expect([texts(speech), speech.get().interim]).toEqual([['one', 'two', NOT_UNDERSTOOD, 'half […]', NOT_UNDERSTOOD, 'back'], ''])
  // Too much waits, so the oldest is left out, and that is seen.
  recognize.mockReset().mockResolvedValue({ reason: 'busy' }); for (let i = 0; i < 12; i++) await sentence()
  recognize.mockReset().mockResolvedValue(says('late')); await pass(3000)
  expect(texts(speech).slice(6, 8)).toEqual(['[…] late', 'late'])
  speech.stop()
})

it('ends with the reason when macOS does not allow it, solumd is away, or the language is gone, and hears nothing after a stop', async () => {
  for (const [answer, problem] of [[{ reason: 'authorizationDenied' }, /^Solum may not use/], [{ reason: 'onDeviceUnsupported' }, /^This language cannot/], [undefined, /^The speech recognition stopped working/]] as const) {
    if (answer) recognize.mockResolvedValue(answer); else recognize.mockRejectedValue(new Error('away'))
    const speech = await begin()
    for (let i = 0; i < 3 && speech.get().step !== 'off'; i++) { await hear(1, 0.5); await hear(1.3, 0) }
    expect([speech.get().step, open]).toEqual(['off', 0]); expect(speech.get().problem).toMatch(problem)
  }
  // A Mac that is only busy is waited for. Any other no is one.
  check.mockResolvedValue({ reason: 'onDeviceUnsupported' }); expect((await begin()).get().problem).toBe('The speech recognition cannot keep the sound on this computer.')
  check.mockResolvedValue({ reason: 'busy' }); recognize.mockReset(); let signal: AbortSignal | undefined
  recognize.mockImplementation((_language, _sound, given) => { signal = given; return new Promise(() => {}) })
  const speech = await begin(); await hear(1, 0.5); await hear(1.3, 0)
  expect(signal!.aborted).toBe(false); microphone.end('incognito'); expect([signal!.aborted, speech.get().step, speech.get().lines]).toEqual([true, 'off', []])
})

it('goes on with the next microphone when one is unplugged, within a sentence too, and leaves a spoken message to the user after that', async () => {
  const speech = await begin(); await hear(1, 0.5); tracks[0]!.onended!(); await pass(0)
  expect([speech.get().moved, speech.get().interim, open]).toEqual(['Microphone 2', '…', 1])
  await hear(1, 0.5); await hear(1.3, 0); expect([texts(speech), secondsOf(0) > 3]).toEqual([['hello'], true])
  speech.stop()

  const message = createMacSpeech(), seen: string[] = []; message.watch(() => seen.push(...message.get().lines.map(({ text }) => text)))
  message.start('key', 'ko-KR', api); await pass(0); await hear(1, 0.5); tracks[2]!.onended!(); await pass(0); await hear(1, 0.5)
  expect([message.get().step, open]).toEqual(['listening', 1])
  await message.finish(); expect([seen, message.get().problem]).toEqual([['hello'], expect.stringMatching(/^A part of what you said is missing/)])
})
