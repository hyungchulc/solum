// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { OneDbRecord } from '../../../packages/core/src/types'
import { showWorkspace, type Api } from './api'
import { createMicrophone, microphone } from './microphone'
import type { MicrophonePermission } from './microphonePermission'
import { createRecorder, RATE } from './recorder'
import { createSpeech, type RecognitionEngine } from './speech'

interface Track { onended: (() => void) | null; stop: ReturnType<typeof vi.fn>; label?: string; getSettings?: () => { deviceId: string } }
const streamOf = (track: Track) => ({ getTracks: () => [track], getAudioTracks: () => [track] }) as unknown as MediaStream
/** Every microphone that was opened, in its order, and the one permission of this computer. */
let plugged: unknown, tracks: Track[], permission: { state: string; onchange: (() => void) | null }, speak: (samples: Float32Array) => void
const newTrack = () => { const track: Track = { onended: null, stop: vi.fn() }; tracks.push(track); return track }
const getUserMedia = vi.fn(async (_: MediaStreamConstraints) => streamOf(newTrack()))
const open = () => tracks.filter(({ stop }) => !stop.mock.calls.length).length
/** What the engine is asked for: with the sound of the speakers in it, or without that. */
const wanted = (echoless: boolean) => ({ audio: { channelCount: 1, echoCancellation: echoless, noiseSuppression: true, autoGainControl: true } })

class Engine {
  static made: Engine[] = []
  onstart: (() => void) | null = null; onend: (() => void) | null = null; onresult: ((event: unknown) => void) | null = null; onerror: ((event: { error: string }) => void) | null = null
  start = vi.fn((_track?: unknown) => {}); abort = vi.fn()
  constructor() { Engine.made.push(this) }
}
const engine = () => Engine as unknown as RecognitionEngine
const newest = () => Engine.made.at(-1)!
const api = {
  startRecording: vi.fn(async () => ({ record: { id: 'm' } as OneDbRecord, lease: '' })), addRecording: vi.fn(async (_: string, offset: number, content: string) => ({ bytes: offset + atob(content).length })),
  endRecording: vi.fn(async (_: object) => ({ record: { id: 'm' } as OneDbRecord })),
} as unknown as Api
const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms)
const seconds = (count: number) => { for (let i = 0; i < count; i++) speak(new Float32Array(RATE).fill(0.5)) }
/** An engine that listens to a track that it is given, or one that only opens the microphone itself, as on macOS. */
const inChromium = () => vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Mozilla/5.0 Chrome/140.0.0.0 Safari/537.36')
const both = () => ({ recorder: createRecorder(), speech: createSpeech(engine) })

/** What is plugged in now. */
let devices: { kind: string; deviceId: string }[] = []
const device = (id: string) => { const track = newTrack(); track.label = id; track.getSettings = () => ({ deviceId: id }); return streamOf(track) }
const next = (id: string) => getUserMedia.mockImplementationOnce(async () => device(id))

beforeEach(() => {
  vi.useFakeTimers(); showWorkspace('key'); tracks = []; Engine.made = []; permission = { state: 'granted', onchange: null }
  vi.stubGlobal('AudioContext', class { state = 'running'; sampleRate = RATE; audioWorklet = { addModule: async () => {} }; createMediaStreamSource(stream: MediaStream) { return { connect: () => { plugged = stream.getTracks()[0] }, disconnect: () => { plugged = undefined } } } async resume() {} async close() {} })
  vi.stubGlobal('AudioWorkletNode', class { port = { postMessage: () => {}, set onmessage(listener: (event: { data: Float32Array }) => void) { speak = data => listener({ data }) } } })
  Object.assign(navigator, { mediaDevices: Object.assign(new EventTarget(), { getUserMedia, enumerateDevices: async () => devices }), permissions: { query: async () => permission } })
})
afterEach(() => { showWorkspace(undefined); expect([microphone.used(), open()]).toEqual([false, 0]); vi.restoreAllMocks(); vi.clearAllMocks(); vi.unstubAllGlobals(); vi.useRealTimers() })

it('gives a recording and the captions one microphone, and closes it when the last of them stops', async () => {
  inChromium()
  for (const first of ['captions', 'recording'] as const) {
    tracks = []; Engine.made = []; getUserMedia.mockClear()
    const { recorder, speech } = both()
    await recorder.start(api, 'key', 'Weekly'); speech.start('key', 'en-US', false); await pass(0)
    expect([getUserMedia.mock.calls.length, newest().start.mock.calls, recorder.get().step]).toEqual([1, [[tracks[0]]], 'recording'])
    if (first === 'captions') {
      speech.stop(); expect(open()).toBe(1)
      seconds(2); expect(recorder.get()).toMatchObject({ step: 'recording', ms: 2000 })
      recorder.stop()
    } else {
      seconds(1); recorder.stop(); await pass(1); expect([recorder.get().step, open()]).toEqual(['off', 1])
      // The next round after a silence goes on with the same one.
      await pass(5000); newest().onend!(); await pass(250)
      expect([Engine.made.length, newest().start.mock.calls, getUserMedia.mock.calls.length]).toEqual([2, [[tracks[0]]], 1])
      speech.stop()
    }
    expect([open(), tracks[0]!.stop.mock.calls.length]).toEqual([0, 1])
    await pass(1)
  }
})

it('lets both go on where they cannot share it, says so before a press, and stops each on its own', async () => {
  const { recorder, speech } = both(), heard = vi.fn()
  microphone.watch(heard)
  speech.start('key', 'en-US', false); expect([newest().start.mock.calls, speech.beside(), getUserMedia.mock.calls.length]).toEqual([[[]], false, 0])
  await recorder.start(api, 'key', 'Weekly'); newest().onstart!()
  // One of the recording, and what the engine opens by itself.
  expect([recorder.get().step, speech.get().step, speech.beside(), open()]).toEqual(['recording', 'listening', true, 1])
  // The stream of the recording is closed with it, and does not wait for an engine that never had it.
  seconds(1); recorder.stop(); expect([open(), speech.get().step, speech.beside(), microphone.used()]).toEqual([0, 'listening', false, true]); await pass(1)
  await recorder.start(api, 'key', 'Weekly'); speech.stop(); expect([recorder.get().step, open()]).toEqual(['recording', 1])
  // What takes the microphone away takes it from both.
  speech.start('key', 'en-US', false); await pass(0); heard.mockClear(); microphone.end('incognito')
  expect([recorder.get().step, speech.get().step, open(), microphone.used(), heard.mock.calls.length]).toEqual(['ending', 'off', 0, false, 1])
  const rounds = Engine.made.length; await pass(60_000); expect(Engine.made).toHaveLength(rounds)
})

it('ends everybody when the microphone is gone and no other one is there, it is not allowed any more, or Solum goes incognito, and nobody begins again', async () => {
  inChromium()
  const texts = { gone: [/^The microphone is gone\. What was recorded/, /^The microphone is gone, so nobody/], denied: [/^Solum may not use the microphone any more\. What was recorded/, /^Solum may not use the microphone\. Allow it in the settings/], incognito: [undefined, /^Solum went incognito/] } as const
  for (const why of ['gone', 'denied', 'incognito'] as const) {
    getUserMedia.mockClear(); tracks = []; Engine.made = []; permission = { state: 'granted', onchange: null }
    const { recorder, speech } = both(), ended = vi.fn()
    await recorder.start(api, 'key', 'Weekly', ended); speech.start('key', 'en-US', false); await pass(0)
    seconds(1); const { onend } = newest()
    if (why === 'gone') { getUserMedia.mockRejectedValueOnce(new DOMException('No', 'NotAllowedError')); tracks[0]!.onended!(); await pass(0) }
    // Only a no counts, and not that it was asked for or allowed again.
    else if (why === 'denied') { permission.onchange!(); expect(open()).toBe(1); permission.state = 'denied'; permission.onchange!() }
    else microphone.end('incognito')
    expect([open(), recorder.get().step, speech.get().step, newest().abort.mock.calls.length]).toEqual([0, why === 'gone' ? 'off' : 'ending', 'off', 1])
    onend!(); await pass(60_000)
    expect([getUserMedia.mock.calls.length, Engine.made.length, recorder.get().step, ended.mock.calls.length, permission.onchange]).toEqual([why === 'gone' ? 2 : 1, 1, 'off', 1, null])
    const said = [(recorder.get().problem as Error | undefined)?.message, speech.get().problem]
    texts[why].forEach((text, index) => text ? expect(said[index]).toMatch(text) : expect(said[index]).toBeUndefined())
  }
})

it('asks macOS first, once, and opens no microphone when macOS does not allow it', async () => {
  const ask = vi.fn(async () => streamOf(newTrack()))
  let answer: MicrophonePermission | undefined = 'granted'
  const owner = createMicrophone(ask, async () => answer)
  const take = async () => {
    const hold = owner.hold('recording', false, vi.fn())
    try { return await hold.stream() } catch (error) { return error } finally { hold.release() }
  }
  expect(await take()).not.toBeInstanceOf(Error)
  expect(ask).toHaveBeenCalledTimes(1)
  // macOS already said no, or Solum is restricted, or macOS never answered: no microphone is opened.
  for (const refused of ['denied', 'restricted', 'prompt'] as const) {
    answer = refused
    const error = await take()
    expect(error).toBeInstanceOf(DOMException)
    expect((error as DOMException).name).toBe('NotAllowedError')
  }
  // The web engine asks, or the system asks for itself, where there is no answer of the Mac app.
  answer = undefined
  expect(await take()).not.toBeInstanceOf(Error)
  expect(ask).toHaveBeenCalledTimes(2)
})

it('takes the microphone from an engine of its own too', async () => {
  const { speech } = both()
  speech.start('key', 'en-US', false); const { onend } = newest(); await pass(0)
  permission.state = 'denied'; permission.onchange!()
  expect([speech.get().step, newest().abort.mock.calls.length]).toEqual(['off', 1])
  onend!(); await pass(60_000); expect(Engine.made).toHaveLength(1)
})

it('closes it for both when another workspace is shown', async () => {
  inChromium()
  const { recorder, speech } = both()
  await recorder.start(api, 'key', 'Weekly'); speech.start('key', 'en-US', false); await pass(0)
  showWorkspace('other')
  expect([open(), recorder.get().step, speech.get().step]).toEqual([0, 'off', 'off'])
  await pass(60_000); expect(getUserMedia).toHaveBeenCalledTimes(1)
})

it('asks once for two who come together, and closes what is allowed after everybody has left', async () => {
  let allow = (_: MediaStream) => {}
  const ask = vi.fn(() => new Promise<MediaStream>(resolve => { allow = resolve })), owner = createMicrophone(ask)
  const one = owner.hold('recording', false, vi.fn()), two = owner.hold('captions', false, vi.fn()), first = one.stream(), second = two.stream()
  await pass(0); expect(ask).toHaveBeenCalledTimes(1)
  one.release(); two.release(); two.release()
  // Somebody else comes before the answer to the question from before, and has one of their own.
  const next = owner.hold('captions', false, vi.fn()), before = allow, third = next.stream(); await pass(0)
  const late = newTrack(), now = newTrack()
  before(streamOf(late)); await expect(first).rejects.toThrow(); await expect(second).rejects.toThrow()
  allow(streamOf(now)); await third
  expect([ask.mock.calls.length, late.stop.mock.calls.length, now.stop.mock.calls.length]).toEqual([2, 1, 0])
  next.release(); expect(now.stop).toHaveBeenCalledTimes(1)
  await expect(next.stream()).rejects.toThrow(); expect(ask).toHaveBeenCalledTimes(2)
})

it('leaves the one that waits its microphone when the other gives up, and asks again after a no', async () => {
  let answer = { yes: (_: MediaStream) => {}, no: (_: Error) => {} }
  const ask = vi.fn(() => new Promise<MediaStream>((yes, no) => { answer = { yes, no } })), owner = createMicrophone(ask)
  const one = owner.hold('recording', false, vi.fn()), two = owner.hold('captions', false, vi.fn()), gaveUp = one.stream().catch((error: Error) => error.name), waits = two.stream(); await pass(0)
  one.release(); const track = newTrack(); answer.yes(streamOf(track))
  expect([await gaveUp, (await waits).getTracks()]).toEqual(['AbortError', [track]])
  two.release()
  const three = owner.hold('captions', false, vi.fn()), refused = three.stream(); await pass(0)
  answer.no(new DOMException('No', 'NotAllowedError')); await expect(refused).rejects.toThrow('No')
  void three.stream().catch(() => {}); await pass(0); expect(ask).toHaveBeenCalledTimes(3)
  three.release(); answer.yes(streamOf(newTrack())); await pass(0)
})

it('takes the stream of a conversation away with it, and gives whoever comes a new one', async () => {
  const owner = createMicrophone(), ended = vi.fn(), lost = vi.fn(), talk = owner.hold('talk', false, ended), stream = await talk.stream()
  expect(getUserMedia.mock.calls.at(-1)).toEqual([wanted(true)])
  // One recognition of the conversation itself has the same one, and may leave first.
  const words = owner.hold('voice', false, lost); expect(await words.stream()).toBe(stream); words.release(); expect(open()).toBe(1)
  const recording = owner.hold('recording', false, lost); expect([owner.has('recording'), owner.others('talk'), owner.others('recording')]).toEqual([true, true, true])
  talk.release(); expect([open(), lost.mock.calls.length]).toEqual([0, 0])
  expect(await recording.stream()).not.toBe(stream); expect(getUserMedia.mock.calls.at(-1)).toEqual([wanted(false)])
  // Whoever still listens to the one that goes is told.
  recording.release(); const again = owner.hold('talk', false, ended), late = owner.hold('voice', false, lost); await again.stream(); await late.stream(); again.release()
  expect([open(), lost.mock.calls, ended.mock.calls.length, owner.used()]).toEqual([0, [['gone']], 0, false])
})

it('goes on with the next microphone for a recording and the captions when a headset is unplugged, and says which one', async () => {
  inChromium()
  const { recorder, speech } = both()
  next('Headset'); await recorder.start(api, 'key', 'Weekly'); speech.start('key', 'en-US', false); await pass(0); newest().onstart!()
  seconds(1); expect(recorder.get().moved).toBeUndefined()
  // The computer needs a moment until it has another one.
  getUserMedia.mockRejectedValueOnce(new DOMException('None', 'NotFoundError')); next('Built-in')
  const engine = newest() as Engine & { stop?: () => void }; engine.stop = vi.fn()
  tracks[0]!.onended!(); await pass(0); engine.onerror!({ error: 'audio-capture' })
  expect([open(), recorder.get().step, speech.get().step]).toEqual([0, 'recording', 'listening'])
  await pass(1000)
  expect([open(), plugged, recorder.get(), speech.get()]).toMatchObject([1, tracks[1], { step: 'recording', moved: 'Built-in' }, { step: 'listening', moved: 'Built-in' }])
  // The engine says what it had, and its next round is with the new one.
  expect(engine.stop).toHaveBeenCalledOnce(); engine.onend!(); await pass(500); expect(newest().start.mock.calls).toEqual([[tracks[1]]])
  // Half a second was without any microphone, and is silence now.
  seconds(1); expect([recorder.get().ms, recorder.get().problem]).toEqual([2500, undefined])
  // The same one again is no news.
  next('Built-in'); tracks[1]!.onended!(); await pass(0)
  expect([plugged, recorder.get().moved]).toEqual([tracks[2], 'Built-in'])
  speech.stop(); recorder.stop(); expect(open()).toBe(0); await pass(1)
})

it('gives up after a few tries and after a question that nobody answers, keeps the recording, and opens nothing for whoever has left meanwhile', async () => {
  for (const how of ['none', 'silent', 'left'] as const) {
    tracks = []
    const recorder = createRecorder(), ended = vi.fn()
    await recorder.start(api, 'key', 'Weekly', ended); seconds(3)
    let late = (_: MediaStream) => {}
    getUserMedia.mockImplementation(how === 'none' ? async () => { throw new DOMException('None', 'NotFoundError') } : () => new Promise(resolve => { late = resolve }))
    tracks[0]!.onended!(); await pass(4900); expect(recorder.get().step).toBe('recording')
    if (how === 'left') recorder.stop()
    await pass(16_000)
    expect([recorder.get().step, (recorder.get().problem as Error | undefined)?.message, ended.mock.calls.length]).toEqual(['off', how === 'left' ? undefined : 'The microphone is gone. What was recorded until then is kept.', 1])
    if (how !== 'none') late(streamOf(newTrack()))
    await pass(0); expect([open(), microphone.used()]).toEqual([0, false])
    getUserMedia.mockImplementation(async () => streamOf(newTrack())); recorder.seen()
  }
})

it('leaves a device that is not there any more although nobody said so, and one that gives nothing at all', async () => {
  const recorder = createRecorder()
  devices = [{ kind: 'audioinput', deviceId: 'Headset' }, { kind: 'audioinput', deviceId: 'Built-in' }]
  next('Headset'); await recorder.start(api, 'key', 'Weekly')
  const changed = async () => { navigator.mediaDevices.dispatchEvent(new Event('devicechange')); await pass(0) }
  devices.push({ kind: 'audioinput', deviceId: 'Another' }); await changed(); expect(getUserMedia).toHaveBeenCalledTimes(1)
  // Without names or ids nothing is known.
  devices = [{ kind: 'audioinput', deviceId: '' }]; await changed(); expect(getUserMedia).toHaveBeenCalledTimes(1)
  devices = [{ kind: 'audioinput', deviceId: 'Built-in' }]; next('Built-in'); await changed()
  expect([getUserMedia.mock.calls.length, recorder.get().moved, open()]).toEqual([2, 'Built-in', 1])
  // Silence is sound too.
  for (let i = 0; i < 20; i++) { speak(new Float32Array(RATE)); await pass(1000) }
  expect([getUserMedia.mock.calls.length, recorder.get().quiet]).toEqual([2, true])
  next('Built-in'); await pass(12_000); expect([getUserMedia.mock.calls.length, open()]).toEqual([3, 1])
  recorder.stop(); await changed(); await pass(20_000); expect([getUserMedia.mock.calls.length, open()]).toEqual([3, 0])
})

it('ends a conversation with the microphone that it had, and does not take that from a recording that comes after it', async () => {
  const owner = createMicrophone(), ended = vi.fn(), moved = vi.fn(), talk = owner.hold('talk', false, ended), other = owner.hold('recording', false, vi.fn(), moved)
  await talk.stream(); await other.stream(); other.heard(); tracks[0]!.onended!(); await pass(0)
  expect([ended.mock.calls, moved.mock.calls.length, open(), getUserMedia.mock.calls.at(-1)]).toEqual([[['gone']], 1, 1, [wanted(false)]])
  talk.release(); expect(open()).toBe(1); other.release()
})

it('opens a microphone that ends at once with the speakers taken out of it once more with them, keeps that in mind, and asks again for another one', async () => {
  const owner = createMicrophone(), ended = vi.fn(), moved = vi.fn(), asked = () => getUserMedia.mock.calls.slice(-2).map(([wants]) => wants)
  const talk = () => owner.hold('talk', false, ended, moved)
  next('Two in one'); next('Two in one')
  const first = talk(); await first.stream(); expect([asked(), owner.echoes()]).toEqual([[wanted(true)], false])
  tracks[0]!.onended!(); await pass(0)
  expect([asked(), owner.echoes(), open(), ended.mock.calls.length]).toEqual([[wanted(true), wanted(false)], true, 1, 0])
  expect(moved.mock.calls.map(([stream, name]) => [stream.getTracks()[0] === tracks[1], name])).toEqual([[true, undefined]]); first.release()
  next('Two in one'); const second = talk(); await second.stream(); expect([getUserMedia.mock.calls.length, asked()[1], owner.echoes()]).toEqual([3, wanted(false), true]); second.release()
  next('Headset'); next('Headset'); const third = talk(); await third.stream()
  expect([getUserMedia.mock.calls.length, asked(), owner.echoes(), open()]).toEqual([5, [wanted(false), wanted(true)], false, 1])
  // It has worked that way, so only the headset is gone, and a part of a sentence with it.
  third.heard(); tracks.at(-1)!.onended!(); await pass(0)
  expect([getUserMedia.mock.calls.length, owner.echoes(), ended.mock.calls, open()]).toEqual([5, false, [['gone']], 0])
})

it('does not hold it against a microphone that it was unplugged before its first sound', async () => {
  const owner = createMicrophone(), ended = vi.fn(), talk = owner.hold('talk', false, ended, vi.fn())
  next('Headset'); await talk.stream()
  getUserMedia.mockImplementationOnce(async () => { throw new DOMException('None', 'NotFoundError') }); next('Headset')
  tracks[0]!.onended!(); await pass(1000)
  expect([getUserMedia.mock.calls.map(([wants]) => wants), owner.echoes(), open(), ended.mock.calls.length]).toEqual([[wanted(true), wanted(false), wanted(true)], false, 1, 0]); talk.release()
})

it('says that one is gone when it was open for a while, also when nobody had said a word yet', async () => {
  const owner = createMicrophone(), ended = vi.fn(), captions = owner.hold('captions', false, ended, vi.fn())
  await captions.stream()
  for (let i = 0; i < 8; i++) { await pass(6000); tracks.at(-1)!.onended!(); await pass(0) }
  expect([ended.mock.calls.length, open()]).toEqual([0, 1])
  await pass(6000); getUserMedia.mockImplementation(async () => { throw new DOMException('None', 'NotFoundError') })
  tracks.at(-1)!.onended!(); await pass(10_000)
  expect(ended.mock.calls).toEqual([['gone']]); getUserMedia.mockImplementation(async () => streamOf(newTrack()))
})

it('says that no sound came when every microphone ends before it gives any, and that it is gone when one did', async () => {
  const ends = async () => { const track = newTrack(); setTimeout(() => { speak(new Float32Array(RATE)); track.onended?.() }, 100); return streamOf(track) }
  for (const [before, text] of [[0, 'No sound came from the microphone of your computer. Choose another one in its sound settings, and try again.'], [1, 'The microphone is gone. What was recorded until then is kept.']] as const) {
    getUserMedia.mockClear(); const recorder = createRecorder(), ended = vi.fn()
    if (!before) getUserMedia.mockImplementation(ends)
    await recorder.start(api, 'key', 'Weekly', ended); seconds(before)
    if (before) { getUserMedia.mockImplementation(ends); tracks.at(-1)!.onended!() }
    await pass(20_000)
    expect([recorder.get().step, (recorder.get().problem as Error | undefined)?.message, ended.mock.calls.length, open()]).toEqual(['off', text, 1, 0])
    expect(getUserMedia.mock.calls.length).toBeLessThan(15); getUserMedia.mockImplementation(async () => streamOf(newTrack())); recorder.seen()
  }
})
