// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { OneDbRecord } from '../../../packages/core/src/types'
import { showWorkspace, WorkspaceGone, type Api } from './api'
import { createConverter, createRecorder, RATE, RecorderProblem } from './recorder'

const record = { id: 'm', title: 'Weekly' } as OneDbRecord
let speak: (samples: Float32Array) => void, unplug: () => void
const close = vi.fn()
const open = vi.fn(async (samples: typeof speak, ended: typeof unplug) => { speak = samples; unplug = ended; return { rate: RATE, close } })
/** solumd, which can be away. */
let kept: number[], away = false
const api = {
  startRecording: vi.fn(async (_title: string) => ({ record, lease: 'lease' })),
  addRecording: vi.fn(async (_lease: string, offset: number, content: string) => {
    if (away) throw new TypeError('Failed to fetch')
    const bytes = Uint8Array.from(atob(content), char => char.charCodeAt(0))
    bytes.forEach((byte, i) => { kept[offset + i] = byte })
    return { bytes: kept.length }
  }),
  endRecording: vi.fn(async (_which: { lease: string }) => ({ record: kept.length ? record : null })),
}
const seconds = (count: number, value = 0.5) => { for (let i = 0; i < count; i++) speak(new Float32Array(RATE).fill(value)) }
const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms)
const begin = async () => {
  const ended = vi.fn(), recorder = createRecorder(open)
  await recorder.start(api as unknown as Api, 'key', 'Weekly', ended)
  return { recorder, ended }
}

beforeEach(() => { vi.useFakeTimers(); kept = []; away = false; showWorkspace('key') })
afterEach(() => { vi.clearAllMocks(); vi.useRealTimers(); showWorkspace(undefined) })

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
    expect([recorder.get().ms, api.addRecording.mock.calls]).toEqual([13_000, [['lease', 13 * 32_000, ''], ['lease', 13 * 32_000, '']]])
    recorder.resume(); seconds(1); expect(recorder.get().ms).toBe(14_000)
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
  })

  it('does not fill the memory when solumd stays away', async () => {
    const recorder = createRecorder(open, 10 * 32_000)
    await recorder.start(api as unknown as Api, 'key', 'Weekly')
    away = true; seconds(9); await pass(15_000)
    expect(recorder.get().step).toBe('recording')
    seconds(2); await pass(15_000)
    expect([recorder.get().step, close.mock.calls.length]).toEqual(['ending', 1])
    away = false; await pass(20_000)
    expect([recorder.get().step, kept.length]).toEqual(['off', 11 * 32_000])
    expect((recorder.get().problem as Error).message).toContain('solumd could not be reached for too long.')
  })
})
