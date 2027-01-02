// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { OneDbRecord } from '../../../packages/core/src/types'
import { showWorkspace, WorkspaceGone, type Api } from './api'
import type { MicrophoneEnd } from './microphone'
import { createConverter, createRecorder, openMicrophone, problemOn, RATE, RecorderProblem } from './recorder'

/** That of solumd. By a name that the compiler does not follow, because the packages that solumd stands on can be built after this one. */
interface OthersSound { add(at: number, pcm: Uint8Array): void; mix(fresh: Uint8Array, ends: number, resumed?: boolean): Uint8Array; kept(): void }
const callSound: string = '../../../packages/daemon/src/callSound'
const { CallSound } = await import(callSound) as { CallSound: new (clock?: () => number) => OthersSound }

const record = { id: 'm', title: 'Weekly' } as OneDbRecord
let speak: (samples: Float32Array) => void, unplug: (why?: MicrophoneEnd) => void, move: (name?: string) => void
const close = vi.fn()
const open = vi.fn(async (samples: typeof speak, ended: typeof unplug, _signal: AbortSignal, _use?: string, moved?: typeof move) => { speak = samples; unplug = ended; move = moved!; return { rate: RATE, close } })
/** solumd, which can be away. */
let kept: number[], away = false
const api = {
  startRecording: vi.fn(async (_title: string, lease: string, _signal?: AbortSignal) => ({ record, lease })),
  recordsOf: vi.fn(async (_ids: string[]) => ({ records: [record] })),
  addRecording: vi.fn(async (_lease: string, offset: number, content: string, _signal?: AbortSignal) => {
    if (away) throw new TypeError('Failed to fetch')
    const bytes = Uint8Array.from(atob(content), char => char.charCodeAt(0))
    bytes.forEach((byte, i) => { kept[offset + i] = byte })
    return { bytes: kept.length }
  }),
  endRecording: vi.fn(async (_which: { lease: string;completed?:boolean;language?:string }) => ({ record: kept.length ? record : null })),
}
const seconds = (count: number, value = 0.5) => { for (let i = 0; i < count; i++) speak(new Float32Array(RATE).fill(value)) }
const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms)
const begin = async () => {
  const ended = vi.fn(), recorder = createRecorder(open)
  await recorder.start(api as unknown as Api, 'key', 'Weekly', ended)
  return { recorder, ended }
}

beforeEach(() => { vi.useFakeTimers(); kept = []; away = false; showWorkspace('key') })
afterEach(() => { showWorkspace(undefined); vi.clearAllMocks(); vi.useRealTimers() })

describe('the converter', () => {
  it('keeps the rate, limits what is too loud, and goes on between two pieces', () => {
    const same = createConverter(RATE)
    expect([...same(Float32Array.of(0, 1, -1, 2)), ...same(Float32Array.of(0.5, 0))]).toEqual([0, 0, 0x7fff, -0x8000, 0x7fff, 0x4000])
    // A second is a second, however it is cut, and a straight line stays one.
    for (const rate of [48_000, 44_100, 8_000]) {
      const convert = createConverter(rate), out: number[] = []
      for (let i = 0; i < 10; i++) out.push(...convert(Float32Array.from({ length: rate / 10 }, (_, j) => (i * rate / 10 + j) / rate)))
      expect(Math.abs(out.length - RATE)).toBeLessThan(2)
      expect(Math.max(...out.map((value, i) => Math.abs(value / 0x7fff - i / RATE)))).toBeLessThan(0.001)
    }
  })
})

describe('the microphone', () => {
  it('is as loud as it is when it has a second channel without a sound, and the mean of two that have one', () => {
    const given: Float32Array[] = []
    let Recorder!: new () => { process(inputs: Float32Array[][]): boolean; port: { onmessage: () => void } }
    class Processor { port = { postMessage: (samples: Float32Array) => given.push(samples), onmessage: () => {} } }
    new Function('AudioWorkletProcessor', 'registerProcessor', 'sampleRate', readFileSync(join(dirname(fileURLToPath(import.meta.url)), '../public/recorder-worklet.js'), 'utf8'))(Processor, (_: string, made: typeof Recorder) => { Recorder = made }, 1280)
    const sound = (value: number) => new Float32Array(128).fill(value), loud = (...inputs: Float32Array[][]) => { const one = new Recorder(); given.length = 0; inputs.forEach(input => one.process([input])); return given.map(([first]) => Math.round(first! * 100) / 100) }
    expect(loud([sound(0.5), sound(0)], [sound(0), sound(0)], [sound(0.5), sound(0)])).toEqual([0.5, 0, 0.5])
    expect(loud([sound(0.5), sound(0.1)], [sound(0.5), sound(0)])).toEqual([0.3, 0.25])
    expect(loud([sound(0)], [], [sound(0.5)])).toEqual([0, 0.5])
    // What is known about one does not count for the next.
    const one = new Recorder(); one.process([[sound(0.5), sound(0.5)]]); one.port.onmessage(); given.length = 0; one.process([[sound(0.5), sound(0)]])
    expect(given.map(([first]) => first)).toEqual([0.5])
  })
  it('goes on by itself when the system has suspended the sound, and not after it was closed', async () => {
    let context!: Context
    class Context {
      state = 'running'; sampleRate = RATE; onstatechange?: () => void
      audioWorklet = { addModule: async () => {} }
      constructor() { context = this }
      createMediaStreamSource() { return { connect: () => {} } }
      change(state: string) { this.state = state; this.onstatechange?.() }
      resume = vi.fn(async () => { this.change('running') })
      close = vi.fn(async () => { this.change('closed') })
    }
    vi.stubGlobal('AudioContext', Context)
    vi.stubGlobal('AudioWorkletNode', class { port = {} })
    vi.stubGlobal('navigator', { mediaDevices: { getUserMedia: async () => ({ getTracks: () => [{ stop: () => {} }] }) } })
    try {
      const microphone = await openMicrophone(() => {}, () => {}, new AbortController().signal)
      context.resume.mockClear()
      // While something else has the sound, it cannot. It is asked for again when that has let go.
      context.resume.mockRejectedValueOnce(new Error('interrupted'))
      context.change('interrupted'); await pass(0); expect(context.state).toBe('interrupted')
      context.change('suspended'); await pass(0); expect(context.state).toBe('running')
      microphone.close(); await pass(0)
      expect([context.state, context.resume.mock.calls.length]).toEqual(['closed', 2])
    } finally { vi.unstubAllGlobals() }
  })

  it('says why there is none, also in the words of WebKitGTK, and on Linux where the yes is given', async () => {
    let name = ''
    vi.stubGlobal('AudioWorkletNode', class {})
    vi.stubGlobal('navigator', { mediaDevices: { getUserMedia: async () => { throw new DOMException('no', name) } } })
    const why = async (now: string) => { name = now; return openMicrophone(() => {}, () => {}, new AbortController().signal).then(() => undefined, (error: RecorderProblem) => error.key) }
    try {
      expect(await Promise.all([await why('NotFoundError'), await why('OverconstrainedError'), await why('NotReadableError')])).toEqual(['No microphone was found.', 'No microphone was found.', 'The microphone could not be opened.'])
      const refused = (await why('NotAllowedError'))!
      expect([problemOn('mac', refused), problemOn('linux', refused), problemOn('linux', 'No microphone was found.')]).toEqual([
        'Solum may not use the microphone. Allow it in the settings of your computer, and try again.', 'Solum may not use the microphone. Try again and choose “Allow”.', 'No microphone was found.'])
    } finally { vi.unstubAllGlobals() }
  })
})

describe('the recorder', () => {
  it('sends what it has every two seconds, and ends when everything is kept', async () => {
    const { recorder, ended } = await begin()
    expect(recorder.get()).toMatchObject({ step: 'recording', workspace: 'key', record })
    seconds(3); expect(recorder.get()).toMatchObject({ ms: 3000, keptMs: 0 })
    await pass(2000); expect(recorder.get().keptMs).toBe(3000)
    seconds(1); recorder.stop()
    expect([recorder.get().step, close.mock.calls.length]).toEqual(['ending', 1])
    seconds(1)
    await pass(1)
    expect([recorder.get(), kept.length, ended.mock.calls]).toEqual([{ step: 'off', ms: 0, keptMs: 0, quiet: false, waiting: false, problem: undefined }, 4 * 32_000, [[record]]])
    expect(new Int16Array(new Uint8Array(kept).buffer)[5000]).toBe(0x4000)
    expect(api.endRecording.mock.lastCall?.[0].completed).toBe(true)
  })

  it('waits for solumd, sends a lost piece again and leaves no gap', async () => {
    const { recorder } = await begin()
    seconds(1); await pass(2000)
    // It was kept, but the answer was lost.
    api.addRecording.mockImplementationOnce(async (_lease, offset, content) => { [...atob(content)].forEach((char, i) => { kept[offset + i] = char.charCodeAt(0) }); throw new TypeError('Failed to fetch') })
    seconds(1, 0.25); await pass(2000)
    expect(recorder.get()).toMatchObject({ waiting: true, keptMs: 1000, ms: 2000 })
    away = true; seconds(68); await pass(20_000); expect(recorder.get().waiting).toBe(true)
    away = false; recorder.stop(); await pass(10_000)
    expect([recorder.get().step, kept.length, api.endRecording.mock.calls.length]).toEqual(['off', 70 * 32_000, 1])
    const samples = new Int16Array(new Uint8Array(kept).buffer)
    expect([samples[8000], samples[24_000], samples[40_000]]).toEqual([0x4000, 0x2000, 0x4000])
    // Never more than two megabytes at once.
    expect(Math.max(...api.addRecording.mock.calls.map(([, , content]) => content.length))).toBeLessThan(2.9 * 1024 * 1024)
  })

  it('says when nothing is heard, and that it is still there while it pauses', async () => {
    const { recorder } = await begin()
    for (let i = 0; i < 12; i++) { seconds(1, 0); await pass(1000) }
    expect(recorder.get().quiet).toBe(true)
    seconds(1); expect(recorder.get().quiet).toBe(false)
    recorder.pause(); seconds(5); await pass(2000)
    api.addRecording.mockClear(); await pass(40_000)
    expect([recorder.get().ms, ...api.addRecording.mock.calls.map(([, offset, content]) => [offset, content])]).toEqual([13_000, [13 * 32_000, ''], [13 * 32_000, '']])
    recorder.resume(); seconds(1); expect(recorder.get().ms).toBe(14_000)
  })

  it('says so when the microphone hands on nothing at all any more, as after sleep', async () => {
    const { recorder } = await begin()
    seconds(1); await pass(2000); expect(recorder.get()).toMatchObject({ step: 'recording', quiet: false })
    await pass(12_000)
    expect(recorder.get()).toMatchObject({ step: 'recording', quiet: true, ms: 1000 })
    seconds(1); expect(recorder.get()).toMatchObject({ quiet: false, ms: 2000 })
    recorder.pause(); await pass(20_000); expect(recorder.get()).toMatchObject({ step: 'paused', quiet: false })
  })

  it('says for how long the microphone gave nothing, as while the computer slept, and counts no pause as that', async () => {
    const { recorder, ended } = await begin()
    seconds(2); await pass(2000); recorder.pause(); await pass(600_000); recorder.resume()
    seconds(1); await pass(1000); expect(recorder.get().gapMs).toBeUndefined()
    // It slept for an hour, and goes on after that, because the user has not ended it.
    vi.setSystemTime(Date.now() + 3_600_000); speak(new Float32Array(RATE / 10).fill(0.5))
    expect(recorder.get()).toMatchObject({ step: 'recording', ms: 3100, gapMs: 3_599_900 })
    recorder.stop(); await pass(1)
    expect([recorder.get(), ended.mock.calls]).toEqual([{ step: 'off', ms: 0, keptMs: 0, quiet: false, waiting: false, problem: undefined, gapMs: 3_599_900 }, [[record]]])
    recorder.seen(); expect(recorder.get().gapMs).toBeUndefined()
    // Sound that comes late, because the window was busy, is no gap.
    await recorder.start(api as unknown as Api, 'key', 'Next'); await pass(8000); seconds(1); expect(recorder.get().gapMs).toBe(7000)
    seconds(7); expect(recorder.get().gapMs).toBeUndefined()
    recorder.stop(); await pass(1); expect(recorder.get()).toMatchObject({ step: 'off', gapMs: undefined })
  })

  it('keeps what was recorded when the microphone may not be used any more, and says that', async () => {
    const { recorder, ended } = await begin()
    seconds(1); unplug('denied'); await pass(1)
    expect([(recorder.get().problem as Error).message, kept.length, ended.mock.calls]).toEqual(['Solum may not use the microphone any more. What was recorded until then is kept.', 32_000, [[record]]])
  })

  it('makes nothing without a microphone, and closes it when solumd refuses', async () => {
    open.mockRejectedValueOnce(new RecorderProblem('No microphone was found.'))
    const recorder = createRecorder(open)
    await recorder.start(api as unknown as Api, 'key', 'x')
    expect([recorder.get().step, (recorder.get().problem as Error).message, api.startRecording.mock.calls.length]).toEqual(['off', 'No microphone was found.', 0])
    recorder.seen(); expect(recorder.get().problem).toBeUndefined()
    api.startRecording.mockRejectedValueOnce(Object.assign(new Error('Another recording is still running.'), { status: 400 }))
    await recorder.start(api as unknown as Api, 'key', 'x')
    expect([recorder.get().step, close.mock.calls.length]).toEqual(['off', 1])
  })

  it('goes on when solumd is only starting again or its database is taken for a moment, and loses nothing', async () => {
    const { recorder, ended } = await begin()
    seconds(3)
    for (const [status, message] of [[503, 'Solum is starting.'], [500, 'database is locked']] as const) api.addRecording.mockRejectedValueOnce(Object.assign(new Error(message), { status }))
    await pass(2000)
    expect(recorder.get()).toMatchObject({ step: 'recording', waiting: true })
    seconds(4); await pass(10_000)
    expect(recorder.get()).toMatchObject({ step: 'recording', waiting: false, keptMs: 7000 })
    recorder.stop()
    api.endRecording.mockRejectedValueOnce(Object.assign(new Error('database is locked'), { status: 500 }))
    await pass(10_000)
    expect([recorder.get().step, recorder.get().problem, ended.mock.calls]).toEqual(['off', undefined, [[record]]])
  })

  it('stops when it was ended elsewhere, when the workspace changes, and when the microphone is gone', async () => {
    const one = await begin()
    api.addRecording.mockRejectedValueOnce(Object.assign(new Error('Stale recording'), { status: 409 }))
    seconds(1); await pass(2000)
    expect([one.recorder.get().step, (one.recorder.get().problem as Error).message, close.mock.calls.length, one.ended.mock.calls]).toEqual(['off', 'Stale recording', 1, [[null]]])

    const two = await begin()
    api.addRecording.mockRejectedValueOnce(new WorkspaceGone(false))
    seconds(1); await pass(2000)
    expect([two.recorder.get().step, (two.recorder.get().problem as Error).message]).toEqual(['off', expect.stringContaining('Another workspace was opened.')])

    const three = await begin()
    seconds(1); unplug(); await pass(1)
    expect([three.recorder.get().step, (three.recorder.get().problem as Error).message, kept.length, three.ended.mock.calls]).toEqual(['off', expect.stringContaining('The microphone is gone.'), 32_000, [[record]]])
    expect(api.endRecording.mock.lastCall?.[0].completed).toBe(false)
  })

  it('does not fill the memory when solumd stays away', async () => {
    const recorder = createRecorder(open, 10 * 32_000)
    await recorder.start(api as unknown as Api, 'key', 'Weekly')
    away = true; seconds(9); await pass(15_000)
    expect(recorder.get().step).toBe('recording')
    // Exactly up to the limit, also in the middle of what the microphone gives.
    seconds(1, 0.5); speak(new Float32Array(RATE / 2).fill(0.5))
    expect([recorder.get().step, recorder.get().ms, close.mock.calls.length]).toEqual(['ending', 10_000, 1])
    away = false; await pass(20_000)
    expect([recorder.get().step, kept.length]).toEqual(['off', 10 * 32_000])
    expect((recorder.get().problem as Error).message).toContain('solumd could not be reached for too long.')
  })

  describe('while solumd holds a request and never answers', () => {
    const never = () => new Promise<never>(() => undefined)

    it('stops at the limit, tries the same piece again, and keeps everything in the end', async () => {
      const recorder = createRecorder(open, 10 * 32_000), ended = vi.fn()
      await recorder.start(api as unknown as Api, 'key', 'Weekly', ended)
      api.addRecording.mockImplementationOnce(never).mockImplementationOnce(never)
      seconds(1); await pass(2000); expect(api.addRecording).toHaveBeenCalledTimes(1)
      seconds(30)
      expect(recorder.get()).toMatchObject({ step: 'ending', ms: 10_000, keptMs: 0 })
      expect(close).toHaveBeenCalledTimes(1)
      const signal = api.addRecording.mock.calls[0]![3]!
      await pass(9000); expect([signal.aborted, recorder.get().waiting]).toEqual([false, false])
      await pass(1000); expect([signal.aborted, recorder.get().waiting]).toEqual([true, true])
      await pass(30_000)
      expect(api.addRecording.mock.calls.slice(0, 3).map(([, offset]) => offset)).toEqual([0, 0, 0])
      expect([recorder.get().step, kept.length, ended.mock.calls]).toEqual(['off', 10 * 32_000, [[record]]])
      expect(recorder.get().lostMs).toBeUndefined()
    })

    it('closes the microphone the moment that another workspace is shown, and ignores the late answer', async () => {
      const { recorder, ended } = await begin()
      seconds(1); await pass(2000)
      let answer = (_: { bytes: number }) => {}
      api.addRecording.mockImplementationOnce(() => new Promise(resolve => { answer = resolve }))
      seconds(3); await pass(2000)
      const late = speak
      showWorkspace('other')
      expect(close).toHaveBeenCalledTimes(1)
      expect(recorder.get()).toMatchObject({ step: 'off', ms: 0, lostMs: 3000 })
      expect((recorder.get().problem as Error).message).toContain('Another workspace was opened.')
      expect(api.addRecording.mock.calls[1]![3]!.aborted).toBe(true)
      expect(ended).toHaveBeenCalledWith(null)
      // Neither the old answer nor the old microphone gets into a new recording.
      await recorder.start(api as unknown as Api, 'other', 'Next')
      answer({ bytes: 999 }); late(new Float32Array(RATE).fill(0.5)); await pass(10)
      expect(recorder.get()).toMatchObject({ step: 'recording', ms: 0, keptMs: 0, workspace: 'other' })
    })

    it('can end without the rest', async () => {
      const { recorder } = await begin()
      seconds(2); await pass(2000)
      away = true; seconds(4); recorder.leaveRest(); recorder.stop(); await pass(2000)
      expect(recorder.get()).toMatchObject({ step: 'ending', waiting: true })
      recorder.leaveRest()
      expect(recorder.get()).toMatchObject({ step: 'off', lostMs: 4000 })
      api.addRecording.mockClear(); await pass(60_000); expect(api.addRecording).not.toHaveBeenCalled()
      recorder.seen(); expect([recorder.get().problem, recorder.get().lostMs]).toEqual([undefined, undefined])
    })

    it('finds the record when only the answer to the end was lost', async () => {
      const { recorder, ended } = await begin()
      seconds(1); api.endRecording.mockImplementationOnce(never).mockRejectedValueOnce(Object.assign(new Error('Stale recording'), { status: 409 }))
      recorder.stop(); await pass(20_000)
      expect([recorder.get().step, recorder.get().problem, api.recordsOf.mock.calls, ended.mock.calls]).toEqual(['off', undefined, [[['m']]], [[record]]])
    })
  })

  describe('while it starts', () => {
    it('can be stopped before the microphone is allowed, and closes one that comes after that', async () => {
      let allow = () => {}
      open.mockImplementationOnce((_samples, _ended, _signal) => new Promise(resolve => { allow = () => resolve({ rate: RATE, close }) }))
      const recorder = createRecorder(open), ended = vi.fn()
      const starting = recorder.start(api as unknown as Api, 'key', 'x', ended)
      expect(recorder.get().step).toBe('starting')
      recorder.stop(); await starting
      expect([recorder.get().step, recorder.get().problem, open.mock.calls[0]![2].aborted]).toEqual(['off', undefined, true])
      allow(); await pass(1)
      expect([close.mock.calls.length, api.startRecording.mock.calls.length, ended.mock.calls.length]).toEqual([1, 0, 0])
    })

    it('gives up without an answer, and ends what may have been made', async () => {
      const never = () => new Promise<never>(() => undefined)
      for (const how of ['time', 'stop', 'workspace'] as const) {
        vi.clearAllMocks(); showWorkspace('key')
        api.startRecording.mockImplementationOnce(never)
        const recorder = createRecorder(open), starting = recorder.start(api as unknown as Api, 'key', 'x')
        await pass(1); expect([recorder.get().step, close.mock.calls.length]).toEqual(['starting', 0])
        if (how === 'time') await pass(10_000)
        else if (how === 'stop') recorder.stop()
        else showWorkspace('other')
        expect([recorder.get().step, close.mock.calls.length, api.startRecording.mock.calls[0]![2]!.aborted]).toEqual(['off', 1, true])
        await starting
        const lease = api.startRecording.mock.calls[0]![1]
        expect(lease).toMatch(/^[\w-]{20,80}$/)
        if (how !== 'workspace') expect(api.endRecording.mock.calls[0]![0]).toEqual({ lease })
        const text = (recorder.get().problem as Error | undefined)?.message
        expect(text).toEqual({ time: 'solumd did not answer, so nothing was recorded.', stop: undefined, workspace: expect.stringContaining('Another workspace') }[how])
      }
    })
  })
})

it('knows while it goes on that the disk is almost full, and why solumd has ended it',async()=>{
  const recorder=createRecorder(open)
  await recorder.start(api as unknown as Api,'key','x')
  api.addRecording.mockResolvedValueOnce({bytes:32_000,freeBytes:1e9} as never)
  seconds(1);await pass(2000)
  expect(recorder.get()).toMatchObject({step:'recording',keptMs:1000,freeBytes:1e9})
  api.addRecording.mockRejectedValueOnce(Object.assign(new Error('The disk is almost full, so this recording was ended. What was recorded until then is kept.'),{status:507}))
  seconds(1);await pass(2000)
  expect(recorder.get()).toMatchObject({step:'off',problem:expect.objectContaining({message:expect.stringContaining('is kept')}),lostMs:1000})
  expect(recorder.get().freeBytes).toBeUndefined()
})

it('pins the spoken locale of the owning recording and sends it only with that lease on normal Stop',async()=>{
  const recorder=createRecorder(open)
  await recorder.start(api as unknown as Api,'key','Locale fixture',undefined,'ja-JP')
  seconds(1);recorder.stop();await pass(1)
  expect(api.endRecording.mock.lastCall?.[0]).toMatchObject({completed:true,language:'ja-JP',lease:expect.any(String)})
  expect(api.endRecording.mock.lastCall?.[0].lease).toBe(api.startRecording.mock.lastCall?.[1])
})

describe('a call', () => {
  it('is named to solumd only for a recording that begins by itself, and stays with it until it is over', async () => {
    const recorder = createRecorder(open)
    await recorder.start(api as unknown as Api, 'key', 'Zoom', undefined, undefined, 'call-1')
    expect([recorder.get().own, (api.startRecording.mock.calls[0] as unknown[])[3]]).toEqual(['call-1', 'call-1'])
    seconds(1); recorder.stop(); await pass(0)
    expect([recorder.get().step, recorder.get().own]).toEqual(['off', undefined])
    await recorder.start(api as unknown as Api, 'key', 'By hand')
    expect([recorder.get().own, api.startRecording.mock.calls[1]!.length]).toEqual([undefined, 3])
    recorder.stop(); await pass(0)
  })
  it('that is over before the microphone is open records nothing', async () => {
    api.startRecording.mockRejectedValueOnce(Object.assign(new Error('Stale call'), { status: 409 }))
    const recorder = createRecorder(open)
    await recorder.start(api as unknown as Api, 'key', 'Zoom', undefined, undefined, 'call-1')
    expect([recorder.get().step, recorder.get().own, close.mock.calls.length, kept]).toEqual(['off', undefined, 1, []])
  })
  it('has the sound of the others, and solumd learns when each piece was heard', async () => {
    api.startRecording.mockResolvedValueOnce({ record, lease: '', others: true } as never)
    const { recorder } = await begin()
    expect(recorder.get().others).toEqual({ state: 'waiting' })
    api.addRecording.mockResolvedValueOnce({ bytes: 2 * 1024 * 1024, others: { state: 'on', app: 'Zoom', heard: true } } as never)
    seconds(100); await pass(2000); await pass(10)
    const [first, second] = api.addRecording.mock.calls as unknown as unknown[][]
    // The rest was heard after the first piece, so that one is so much older. The last sample came two seconds before the first request.
    expect([first![4], second![4]]).toEqual([{ others: true, behind: 102 * 32_000 - 2 * 1024 * 1024 }, { others: true, behind: 2001 * 32 }])
    recorder.stop(); await pass(0)
    api.addRecording.mockClear(); const alone = await begin(); seconds(1); await pass(2000)
    expect([alone.recorder.get().others, (api.addRecording.mock.calls[0] as unknown[]).length]).toEqual([undefined, 4])
    alone.recorder.stop(); await pass(0)
  })
  /** The real sound of solumd, with somebody else in it who says all the time which tenth of a second it is. */
  const withOthers = () => {
    const plain = api.addRecording.getMockImplementation()!
    let others: OthersSound, began = 0, tenth = 0, lost = false
    api.addRecording.mockImplementation((async (_lease: string, offset: number, content: string, _signal: AbortSignal, mixed: { behind: number; resumed?: boolean }) => {
      if (away) throw new TypeError('Failed to fetch')
      const bytes = Uint8Array.from(atob(content), char => char.charCodeAt(0)), fresh = bytes.subarray(kept.length - offset)
      if (fresh.length) others.mix(fresh, Date.now() - mixed.behind / 32, mixed.resumed).forEach(byte => kept.push(byte))
      others.kept()
      if (lost) { lost = false; throw new TypeError('Failed to fetch') }
      return { bytes: kept.length }
    }) as never)
    /** Every tenth of a second both come: silence from the microphone, and from the others a sound that says which tenth it is. */
    const go = async (until: number, silent = false) => {
      while (tenth < until) {
        await vi.advanceTimersByTimeAsync(began + ++tenth * 100 - Date.now())
        others.add((tenth - 1) * 1600, new Uint8Array(new Int16Array(1600).fill(tenth).buffer)); if (!silent) speak(new Float32Array(1600))
      }
    }
    const heard = () => { const samples = new Int16Array(new Uint8Array(kept).buffer); return Array.from({ length: samples.length / 1600 }, (_, i) => samples[i * 1600 + 800]) }
    const range = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => from + i)
    /** A tenth more or less, for how the sound comes in pieces. */
    const near = (is: number[], wanted: number[]) => { expect(is.filter((tenth, i) => !(Math.abs(tenth - wanted[i]!) <= 1)), is.join()).toEqual([]); expect(Math.abs(is.length - wanted.length)).toBeLessThan(2) }
    const make = async () => {
      api.startRecording.mockResolvedValueOnce({ record, lease: '', others: true } as never)
      kept = []; others = new CallSound(() => Date.now()); const { recorder } = await begin(); began = Date.now() - tenth * 100
      return { recorder, from: tenth }
    }
    return { go, heard, range, near, make, lose: () => { lost = true }, over: () => { api.addRecording.mockImplementation(plain) } }
  }
  it('has nothing of the others from inside a pause and all of them from before it, with the real sound of solumd', async () => {
    const { go, heard, range, make, lose, over } = withOthers()
    try {
      // A long pause, one that is over before anything is sent, one that is hardly one, and two in the same two seconds.
      for (const pauses of [[[30, 50]], [[22, 28]], [[23, 25]], [[21, 24], [27, 33]]]) {
        const { recorder, from } = await make(), wanted: number[] = []; let at = 0
        for (const [pause, resume] of pauses) { await go(from + pause!); recorder.pause(); wanted.push(...range(from + at + 1, from + pause!)); await go(from + resume!); recorder.resume(); at = resume! }
        await go(from + 70); recorder.stop(); wanted.push(...range(from + at + 1, from + 70)); await pass(10)
        expect([recorder.get().step, heard()]).toEqual(['off', wanted])
      }
      // The same while solumd is away over the whole pause, when an answer is lost, and when it is ended while solumd is away.
      const { recorder, from } = await make()
      await go(from + 25); away = true; await go(from + 30); recorder.pause(); await go(from + 60); recorder.resume(); await go(from + 65); away = false; lose()
      await go(from + 150); away = true; await go(from + 155); recorder.stop(); await go(from + 170); away = false; await pass(20_000)
      expect([recorder.get().step, heard()]).toEqual(['off', [...range(from + 1, from + 30), ...range(from + 61, from + 155)]])
    } finally { over() }
  })
  it('has all of the others at their place when another microphone takes over, with the real sound of solumd', async () => {
    const { go, heard, range, near, make, over } = withOthers()
    try {
      // Another microphone takes over after a moment without any. The others went on meanwhile, so nothing of them is lost, and all of it is at its place.
      for (const [gone, there] of [[25, 35], [41, 43], [39, 61], [20, 60]]) {
        const { recorder, from } = await make()
        await go(from + gone!); await go(from + there!, true); move('Headset'); await go(from + 100); recorder.stop(); await pass(10)
        expect([recorder.get().step, recorder.get().gapMs]).toEqual(['off', undefined]); near(heard(), range(from + 1, from + 100))
      }
      // The first sound of the next one comes in the middle of a tenth, the change takes a while in the sending too, and there are two of them.
      const twice = await make()
      await go(twice.from + 23); await go(twice.from + 30, true); move('Headset'); await pass(50); away = true; await go(twice.from + 45); await go(twice.from + 57, true); move('Microphone'); await go(twice.from + 70); away = false; await go(twice.from + 120)
      twice.recorder.stop(); await pass(10); near(heard(), range(twice.from + 1, twice.from + 120))
      // What was paused stays out, also when the microphone changes in it, or is still on its way at its end.
      const rested = await make()
      await go(rested.from + 25); rested.recorder.pause(); await go(rested.from + 40, true); move('Headset'); await go(rested.from + 50); rested.recorder.resume(); await go(rested.from + 80)
      rested.recorder.pause(); await go(rested.from + 90, true); rested.recorder.resume(); await go(rested.from + 95, true); move('Microphone'); await go(rested.from + 120); rested.recorder.stop(); await pass(10)
      near(heard(), [...range(rested.from + 1, rested.from + 25), ...range(rested.from + 51, rested.from + 80), ...range(rested.from + 91, rested.from + 120)])
      // One that was away for longer is said, as after a sleep. That time is not in the recording, and what comes after it is at its place.
      const long = await make()
      await go(long.from + 25); await go(long.from + 100, true); move('Headset'); await go(long.from + 130); expect(long.recorder.get().gapMs).toBeGreaterThan(7000); long.recorder.stop(); await pass(10)
      near(heard(), [...range(long.from + 1, long.from + 25), ...range(long.from + 101, long.from + 130)])
    } finally { over() }
  })
})
