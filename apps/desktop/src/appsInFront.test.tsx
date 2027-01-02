// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, renderHook, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { TurnAnswer } from '../../../packages/core/src/captions/answer'
import { DEFAULT_SOLUM_SETTINGS } from '../../../packages/core/src/settings/settings'
import { showWorkspace, type Api, type Bootstrap, type SpokenWords } from './api'
import { Captions } from './components/Captions'
import { initializeI18n } from './i18n'
import { RATE } from './recorder'
import { speech, type Recognition } from './speech'
import { WorkspaceApi } from './workspace'

/** The real captions, with a made-up microphone, helper and computer. The words come in the order in which they were said. */
interface Sent { lines: string[]; before?: string[]; apart?: number[] }
let ears: ((samples: Float32Array) => void)[], front: object | null, words: string[], helper: { ms: number; busy: boolean }
const translateCaptions = vi.fn(async ({ lines }: Sent) => ({ translations: lines.map(line => line.toUpperCase()), modelUsed: 'claude' }))
const answerTurn = vi.fn(async (_: Sent) => ({ help: { answer: 'Yes', modelUsed: 'claude', withheld: [], rules: [] } as TurnAnswer }))
const api = {
  translateCaptions, answerTurn, checkSpoken: async () => ({}), mcpServers: async () => ({ servers: [], grants: { chat: 'c', meeting: 'm' } }),
  recognizeSpoken: async (): Promise<SpokenWords | { reason: 'busy' }> => {
    if (helper.busy) return { reason: 'busy' }
    const text = words.shift()!
    await new Promise(resolve => setTimeout(resolve, helper.ms))
    return { lines: [text], gaps: 0 }
  },
} as unknown as Api
const zoom = { id: 'us.zoom.xos', name: 'Zoom' }, secret = { id: 'com.1password.1password', name: '1Password' }
/** In steps, because nothing is drawn within one. */
const pass = async (ms: number) => { do { await act(async () => { await vi.advanceTimersByTimeAsync(Math.min(ms, 500)) }); ms -= 500 } while (ms > 0) }
const hear = async (seconds: number, loud: number) => { for (let i = 0; i < Math.round(seconds * 10); i++) { ears.forEach(ear => ear(new Float32Array(RATE / 10).fill(loud))); await pass(100) } }
/** A sentence in this app. What comes within a moment of the words counts for them too, so there is a pause on both sides. */
const say = async (text: string, app: object) => { front = app; await hear(1.5, 0); words.push(text); await hear(1, 0.5); await hear(2, 0) }
/** All that a model got, and what was only looked at. */
const sent = (calls: Sent[][]) => { const all = calls.map(([ask]) => ask!), gets = all.map(({ lines, apart }) => lines.filter((_, index) => !apart?.includes(index))); return gets.flat() }
const note = 'Left out of answers and translations, because an app that you have excluded was in front'
const lines = () => [...document.querySelectorAll('.captions-lines p:not(.captions-interim)')].map(line => line.textContent!)
const leftOut = () => lines().filter(line => line.includes(note)).map(line => line.replace(note, ''))
const show = async (speaksHere: boolean) => {
  const data = { workspaceKey: 'key', models: [{ id: 'claude', name: 'Claude', kind: 'cli', available: true }], ...(speaksHere && { speaksHere }),
    settings: { ...DEFAULT_SOLUM_SETTINGS, privacy: { ...DEFAULT_SOLUM_SETTINGS.privacy, excludeApps: ['1Password'] }, appearance: { ...DEFAULT_SOLUM_SETTINGS.appearance, captionTarget: 'ko-KR', captionLines: 20 } } } as unknown as Bootstrap
  render(<WorkspaceApi value={api}><Captions data={data} defaultModel="claude" asked={0} save={async () => {}} savePause={() => {}} close={() => {}} openRecord={() => {}}/></WorkspaceApi>)
  await pass(0)
  if (!speaksHere) fireEvent.click(screen.getByRole('checkbox', { name: /Send the sound away for this/ }))
  fireEvent.click(screen.getByRole('button', { name: 'Listen' })); await vi.dynamicImportSettled(); await pass(600)
}
/** From here on nothing needs a press any more. */
const byItself = async () => { fireEvent.click(screen.getByRole('checkbox', { name: 'Look for an answer after every pause' })); fireEvent.click(screen.getByRole('button', { name: 'Translate' })); await pass(0) }

beforeEach(() => {
  act(() => initializeI18n().setPreference('en')); vi.useFakeTimers(); showWorkspace('key'); ears = []; words = []; front = zoom; helper = { ms: 0, busy: false }
  vi.stubGlobal('__TAURI_INTERNALS__', { invoke: async (command: string) => { if (command === 'app_in_front') return front; throw new Error(command) } })
  vi.stubGlobal('MediaStream', class { constructor(readonly tracks: unknown[]) {} })
  vi.stubGlobal('AudioContext', class { state = 'running'; sampleRate = RATE; audioWorklet = { addModule: async () => {} }; createMediaStreamSource() { return { connect: () => {}, disconnect: () => {} } } async resume() {} async close() {} })
  vi.stubGlobal('AudioWorkletNode', class { port = { postMessage: () => {}, onmessage: null as ((event: { data: Float32Array }) => void) | null }; constructor() { ears.push(data => this.port.onmessage?.({ data })) } })
  const track = { stop: () => {} }; Object.assign(navigator, { mediaDevices: { getUserMedia: async () => ({ getTracks: () => [track], getAudioTracks: () => [track] }) } })
})
afterEach(() => { cleanup(); act(() => speech.stop()); showWorkspace(undefined); vi.clearAllMocks(); vi.unstubAllGlobals(); vi.useRealTimers() })

it('goes by the app that was in front while a line was said, with a helper that is slow', async () => {
  helper.ms = 5000; await show(true); await byItself()
  await say('Who brings the cake?', zoom); await say('My code is blue', secret); await say('On Friday?', zoom)
  // Long after the last one: 1Password is in front again when the words from Zoom come.
  front = secret; await pass(30_000)
  expect(leftOut()).toEqual(['My code is blue'])
  expect([sent(translateCaptions.mock.calls), sent(answerTurn.mock.calls)]).toEqual([['Who brings the cake?', 'On Friday?'], ['Who brings the cake?', 'On Friday?']])
})

it('goes by it too with a helper that is busy for minutes, with as many sentences waiting as there can be', async () => {
  await show(true); await byItself(); helper.busy = true
  for (const text of ['My code', 'is blue', 'and seven']) await say(text, secret)
  await say('Back to the plan', zoom); await say('Who ships it?', zoom)
  for (let i = 0; i < 100; i++) { front = i % 2 ? zoom : secret; await pass(1000) }
  await say('One more', secret); await say('On Friday?', zoom)
  // Away for a long time, but the ones from before are known.
  front = secret; await pass(600_000); expect(lines()).toEqual([]); helper.busy = false; front = zoom; await pass(30_000)
  expect(leftOut()).toEqual(['My code', 'is blue', 'and seven', 'One more'])
  const open = ['Back to the plan', 'Who ships it?', 'On Friday?']
  expect([sent(translateCaptions.mock.calls), sent(answerTurn.mock.calls)]).toEqual([open, open])
})

it('goes by all since a while before the last line with the engine of a browser, which only says when the words come', async () => {
  let engine!: Recognition
  vi.stubGlobal('SpeechRecognition', class { constructor() { engine = this as unknown as Recognition } start() {} stop() {} abort() {} })
  await show(false); act(() => engine.onstart!()); await byItself(); await pass(1000)
  const comes = (text: string) => act(() => engine.onresult!({ resultIndex: 0, results: [Object.assign([{ transcript: text }], { isFinal: true })] }))
  await pass(1000); comes('Who brings the cake?'); await pass(3000)
  // The words come a second and a half after the end, and by then Zoom is in front again.
  front = secret; await pass(2000); front = zoom; await pass(1500); comes('My code is blue'); await pass(200); comes('and seven')
  // It could have begun while the engine was still at the one before.
  await pass(4000); comes('Still on that'); await pass(4000); comes('On Friday?'); await pass(5000)
  expect(leftOut()).toEqual(['My code is blue', 'and seven', 'Still on that'])
  expect([sent(translateCaptions.mock.calls), sent(answerTurn.mock.calls)]).toEqual([['Who brings the cake?', 'On Friday?'], ['Who brings the cake?', 'On Friday?']])
})

it('leaves out what was said while nobody could look, and goes on after a question without an answer and after a sleep', async () => {
  const unknown = 'Left out of answers and translations, because Solum could not tell which app was in front'
  let hang = false; vi.stubGlobal('__TAURI_INTERNALS__', { invoke: async () => hang ? new Promise(() => {}) : front })
  await show(true); await byItself()
  await say('One', zoom); hang = true; await say('Two', zoom); await pass(4000); hang = false; await pass(3500); await say('Three', zoom)
  // The computer sleeps: nothing runs, and the clock goes on.
  await hear(0.6, 0); words.push('Four'); await hear(0.5, 0.5); vi.setSystemTime(Date.now() + 60_000); await hear(0.5, 0.5); await hear(1.3, 0); await say('Five', zoom); await pass(5000)
  expect(lines().filter(line => line.includes(unknown)).map(line => line.replace(unknown, ''))).toEqual(['Two', 'Four'])
  expect([sent(translateCaptions.mock.calls), sent(answerTurn.mock.calls)]).toEqual([['One', 'Three', 'Five'], ['One', 'Three', 'Five']])
})

it('waits with a line that was said wholly while a look took long, and does not go by the app before it', async () => {
  const { useSaidBesideExcluded } = await import('./appsInFront')
  let answer: ((app: typeof zoom) => void) | undefined, slow = false
  const ask = () => slow ? new Promise<typeof zoom>(resolve => { answer = resolve }) : Promise.resolve(front as typeof zoom)
  const heard = (lines: object[]) => ({ step: 'listening', session: 1, lines }) as never, began = Date.now()
  const { result, rerender } = renderHook(({ lines }) => useSaidBesideExcluded(heard(lines), ['1Password'], ask), { initialProps: { lines: [] as object[] } })
  await pass(900); slow = true; await pass(300); const asked = Date.now()
  await pass(1200); slow = false; front = secret; await act(async () => { answer!(secret) })
  rerender({ lines: [{ id: 1, text: 'My code is blue', from: asked + 200, to: asked + 1000 }] })
  expect([asked > began, result.current.apart.get(1)]).toEqual([true, 'waiting'])
  await pass(1000); expect(result.current.apart.get(1)).toBe('excluded')
})
