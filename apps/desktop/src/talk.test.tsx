// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import axe from 'axe-core'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SpeechFailure } from '../../../packages/core/src/meetings/meetingCompletion'
import { DEFAULT_SOLUM_SETTINGS } from '../../../packages/core/src/settings/settings'
import { api, showWorkspace, type Bootstrap, type SolumSettings, type SpokenWords } from './api'
import { HomeView } from './components/HomeView'
import { mockHome, type HomeReply } from './homeTestFixture'
import { initializeI18n } from './i18n'
import { microphone } from './microphone'
import { speaker } from './speaker'
import { speech, voiceSpeech } from './speech'
import { SILENT_MS } from './talk'

/** No test has a real microphone, recognition or voice. This is the recognition of the window. */
class Engine {
  static made: Engine[] = []
  static here = 'available'
  static available = vi.fn(async () => Engine.here)
  lang = ''; processLocally = false
  onstart: (() => void) | null = null; onend: (() => void) | null = null
  onresult: ((event: unknown) => void) | null = null; onerror: ((event: { error: string }) => void) | null = null
  start = vi.fn((_track?: unknown) => { Engine.made.push(this); this.onstart?.() }); abort = vi.fn(); stop = vi.fn(() => { setTimeout(() => this.onend?.(), 50) })
}
const hears = (...said: [text: string, final: boolean][]) => act(() => Engine.made.at(-1)!.onresult!({ resultIndex: 0, results: said.map(([transcript, isFinal]) => Object.assign([{ transcript }], { isFinal })) }))
interface Track { stop: ReturnType<typeof vi.fn>; onended: (() => void) | null; getSettings: () => { deviceId?: string } }
let tracks: Track[], device: string | undefined, nodes: ((samples: Float32Array) => void)[]
const ask = vi.fn(async (_: MediaStreamConstraints) => { const track: Track = { stop: vi.fn(), onended: null, getSettings: () => ({ deviceId: device }) }; tracks.push(track); return { getTracks: () => [track], getAudioTracks: () => [track] } })
const open = () => tracks.filter(({ stop }) => !stop.mock.calls.length).length
/** What the engine is asked for: with the sound of the speakers in it, or without that. */
const wanted = (echoless: boolean) => ({ audio: { channelCount: 1, echoCancellation: echoless, noiseSuppression: true, autoGainControl: true } })
class Context { sampleRate = 16_000; state = 'running'; audioWorklet = { addModule: async () => {} }; createMediaStreamSource = () => ({ connect: () => {}, disconnect: () => {} }); resume = async () => {}; close = async () => {} }
class Node { port = { postMessage: () => {}, onmessage: null as ((event: { data: Float32Array }) => void) | null }; constructor() { nodes.push(data => this.port.onmessage?.({ data })) } }
/** The voices of the computer, which speak until a test lets a sentence end. */
class Synth extends EventTarget {
  voices = [{ voiceURI: 'Samantha', name: 'Samantha', lang: 'en-US', localService: true, default: true }, { voiceURI: 'Yuna', name: 'Yuna', lang: 'ko-KR', localService: true, default: false }]
  said: { text: string; voice: { voiceURI: string }; rate: number; onend: () => void; onerror: () => void }[] = []
  getVoices = () => this.voices; speak = (one: never) => { this.said.push(one) }; cancel = vi.fn()
}
let synth: Synth

const pass = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms))
/** Sound as it comes from a microphone, in tenths of a second. */
const sound = async (ms: number, loud: number) => { for (let at = 0; at < ms; at += 100) { act(() => nodes.at(-1)?.(new Float32Array(1600).fill(loud))); await pass(100) } }
/** Somebody says something and is quiet after it. */
const sentence = async (loud = 0.1) => { await sound(800, loud); await sound(1300, 0.001) }
const readOn = async () => { act(() => synth.said.at(-1)!.onend()); await pass(0) }
const field = () => screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Message Solum' })
const button = () => screen.getByRole<HTMLButtonElement>('button', { name: 'Voice conversation' })
const said = () => screen.getAllByRole('status').map(({ textContent }) => textContent).join(' ')
const on = () => button().getAttribute('aria-pressed') === 'true'
const begin = async () => { fireEvent.click(button()); await pass(0) }
const messages = () => daemon.ask.mock.calls.map(([{ message }]) => message)

type Patch = { [S in keyof SolumSettings]?: Partial<SolumSettings[S]> }
const incognito = { incognito: { session: { id: 's', since: 'x', reads: true }, chats: [], holds: {}, mark: '' } }
let daemon: ReturnType<typeof mockHome>
const check = vi.fn<(language: string) => Promise<{ reason?: SpeechFailure }>>(), recognize = vi.fn<(language: string, wavBase64: string, signal: AbortSignal) => Promise<SpokenWords>>()
const understood = (...texts: string[]) => texts.forEach(text => recognize.mockResolvedValueOnce({ lines: text ? [text] : [], gaps: 0 }))
/** An answer to a message, when the test gives it. */
const later = () => {
  let answer!: (reply?: Partial<HomeReply>) => void, fail!: () => void
  daemon.ask.mockImplementationOnce(req => new Promise((resolve, reject) => { answer = reply => resolve(daemon.accept(req, reply)); fail = () => reject(new Error('The provider is not reached.')) }))
  return { answer: async (reply?: Partial<HomeReply>) => { answer(reply); await pass(0) }, fail: async () => { fail(); await pass(0) } }
}
const aloud: Patch = { general: { voiceAnswers: true } }
async function home(patch: Patch = {}, more: object = { speaksHere: true }) {
  const view = (visible: boolean, more: object, patch: Patch) => {
    const settings = Object.fromEntries(Object.entries(DEFAULT_SOLUM_SETTINGS).map(([name, section]) => [name, { ...section, ...patch[name as keyof Patch] }]))
    return <HomeView data={{ settings, workspaceKey: 'key', workspaceDir: '/w', models: [{ id: 'claude', name: 'Claude', kind: 'cli', available: true, note: '' }], evaluatedDashboards: [], records: [], savedViews: [], memoryStatuses: [], ...more } as unknown as Bootstrap} refresh={async () => {}} visible={visible} picked="" defaultModel="claude" selectModel={() => {}}/>
  }
  const page = render(view(true, more, patch)); await pass(0)
  return { ...page, show: async (next: { visible?: boolean; more?: object; patch?: Patch }) => { page.rerender(view(next.visible ?? true, { ...more, ...next.more }, next.patch ?? patch)); await pass(0) } }
}

beforeEach(() => {
  vi.useFakeTimers(); synth = new Synth(); tracks = []; device = undefined; nodes = []; Engine.made = []; Engine.here = 'available'
  vi.stubGlobal('SpeechRecognition', Engine); vi.stubGlobal('AudioContext', Context); vi.stubGlobal('AudioWorkletNode', Node); vi.stubGlobal('speechSynthesis', synth)
  vi.stubGlobal('SpeechSynthesisUtterance', class { constructor(readonly text: string) {} })
  Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getUserMedia: ask } })
  showWorkspace('key'); act(() => initializeI18n().setPreference('en'))
  daemon = mockHome('key'); check.mockResolvedValue({}); recognize.mockResolvedValue({ lines: ['what is on today'], gaps: 0 })
  vi.spyOn(api, 'checkSpoken').mockImplementation(check); vi.spyOn(api, 'recognizeSpoken').mockImplementation(recognize as never)
  vi.spyOn(api, 'mcpServers').mockResolvedValue({ servers: [], grants: {} } as never)
  vi.spyOn(api, 'incognito').mockResolvedValue({ incognito: {} } as never)
})
afterEach(async () => {
  cleanup(); speech.clear(); showWorkspace(undefined); await vi.advanceTimersByTimeAsync(5000)
  expect([microphone.used(), open(), voiceSpeech.get().step, speaker.get().reading]).toEqual([false, 0, 'off', false])
  vi.restoreAllMocks(); recognize.mockReset(); check.mockReset(); ask.mockClear(); vi.unstubAllGlobals(); vi.useRealTimers()
})

it('listens, sends what was said after a pause, and listens again, with the microphone off in between', async () => {
  await home(); expect([on(), microphone.used()]).toEqual([false, false])
  await begin()
  expect([on(), said().includes('Listening'), ask.mock.calls[0]![0], open()]).toEqual([true, true, wanted(true), 1])
  const first = later(); await sentence()
  expect([messages(), said().includes('Solum is thinking. The microphone is off.'), open()]).toEqual([['what is on today'], true, 0])
  await pass(20_000); await first.answer(); expect([said().includes('Listening'), open(), synth.said.length, field().value]).toEqual([true, 1, 0, ''])
  understood('and tomorrow'); await sentence(); await pass(0)
  expect([messages(), on(), open()]).toEqual([['what is on today', 'and tomorrow'], true, 1])
  // The sound is a WAV of what was said with a little before it, and not of all the time that it listened.
  await sound(20_000, 0.001); await sentence(); const bytes = atob(recognize.mock.calls[2]![1]).length - 44
  expect(bytes / 32_000).toBeGreaterThan(1.9); expect(bytes / 32_000).toBeLessThan(3.2)
  fireEvent.click(screen.getByRole('button', { name: 'End the conversation' }))
  expect([on(), said().includes('The conversation has ended.'), microphone.used(), document.activeElement === button()]).toEqual([false, true, false, true])
})

it('starts with the keyboard, and ends with Escape, which closes nothing else', async () => {
  await home(); button().focus(); expect(document.activeElement).toBe(button()); await begin(); await sound(500, 0.1)
  const outside = vi.fn(); window.addEventListener('keydown', outside)
  fireEvent.keyDown(field(), { key: 'Escape', keyCode: 229 }); expect(on()).toBe(true)
  fireEvent.keyDown(document.body, { key: 'Escape' }); window.removeEventListener('keydown', outside); await pass(3000)
  expect([on(), outside.mock.calls.length, open(), recognize.mock.calls.length, field().value]).toEqual([false, 1, 0, 0, ''])
})

it('reads the answer aloud when that is on, sentence by sentence, and listens after it', async () => {
  await home({ general: { voiceAnswers: true, voiceAnswerSpeed: 'fast' } }); await begin(); const one = later(); await sentence(); await one.answer({ reply: '**Two** meetings [1]. See `x`.\n\n```\ncode\n```' })
  expect([said().includes('Reading the answer aloud'), synth.said.map(({ text, voice, rate }) => [text, voice.voiceURI, rate]), open()]).toEqual([true, [['Two meetings.', 'Samantha', 1.25]], 1])
  await readOn(); await readOn(); await readOn()
  expect([synth.said.map(({ text }) => text), said().includes('Listening'), said().includes('Reading')]).toEqual([['Two meetings.', 'See x.', 'There is code here, which is on the screen.'], true, false])
  // Only the voice stops.
  const two = later(); await sentence(); await two.answer({ reply: 'One. Two.' }); fireEvent.click(screen.getByRole('button', { name: 'Stop reading' })); await pass(0)
  expect([synth.cancel.mock.calls.length, on(), said().includes('Listening'), synth.said.at(-1)!.text]).toEqual([1, true, true, 'One.'])
})

it('is interrupted by a voice, which becomes the next message from its first word, and not by its own', async () => {
  await home(aloud); await begin(); const one = later(); await sentence(); await one.answer({ reply: 'A long answer. It goes on.' })
  // What the echo cancellation leaves of its own voice: louder than the room, and no louder than that.
  await sound(10_000, 0.02); expect([synth.cancel.mock.calls.length, said().includes('Reading the answer aloud')]).toEqual([0, true])
  understood('stop, only tomorrow'); await sound(500, 0.3); expect([synth.cancel.mock.calls.length, said().includes('Listening'), said().includes('Reading')]).toEqual([1, true, false])
  await sound(500, 0.05); await sound(1300, 0.001); await pass(0)
  expect([messages().at(-1), synth.said.length]).toEqual(['stop, only tomorrow', 2])
  expect((atob(recognize.mock.calls[1]![1]).length - 44) / 32_000).toBeGreaterThan(2.2)
})

it('goes on with a microphone that only works with the speakers in it, and does not listen while it reads the answer', async () => {
  const wants = () => ask.mock.calls.map(([{ audio }]) => (audio as MediaTrackConstraints).echoCancellation)
  device = 'Two in one'; await home(aloud); await begin(); act(() => tracks[0]!.onended!()); await pass(0)
  expect([wants(), on(), said().includes('Listening'), open()]).toEqual([[true, false], true, true, 1])
  const one = later(); await sentence(); await one.answer({ reply: 'A long answer. It goes on.' })
  expect([messages(), said().includes('Reading the answer aloud'), open()]).toEqual([['what is on today'], true, 0])
  await readOn(); await readOn(); expect(open()).toBe(0); await pass(1000)
  expect([said().includes('Listening'), open(), wants().slice(2), synth.cancel.mock.calls.length]).toEqual([true, 1, [false], 0])
  // The voice stops by the button then.
  const two = later(); understood('and tomorrow'); await sentence(); await two.answer({ reply: 'One. Two.' }); fireEvent.click(screen.getByRole('button', { name: 'Stop reading' })); await pass(1000)
  expect([messages().at(-1), synth.cancel.mock.calls.length, said().includes('Listening'), open()]).toEqual(['and tomorrow', 1, true, 1])
  // Another microphone may be able to.
  fireEvent.click(button()); device = 'Headset'; await begin(); expect([wants().slice(-2), on(), open()]).toEqual([[false, true], true, 1])
})

it('closes a microphone that begins to hear the speakers in the middle of an answer, until that is read', async () => {
  device = 'Two in one'; await home(aloud); await begin()
  const one = later(); await sentence(); await one.answer({ reply: 'A long answer. It goes on.' })
  expect([said().includes('Reading the answer aloud'), open()]).toEqual([true, 1])
  act(() => tracks.at(-1)!.onended!()); await pass(0)
  expect([ask.mock.calls.at(-1)![0], open(), on()]).toEqual([wanted(false), 0, true])
  await sound(1000, 0.1); expect([synth.cancel.mock.calls.length, messages()]).toEqual([0, ['what is on today']])
  await readOn(); await readOn(); await pass(1000)
  expect([said().includes('Listening'), open(), messages()]).toEqual([true, 1, ['what is on today']])
})

it('ends at once when its microphone is gone after it had worked', async () => {
  await home(); await begin(); const asked = ask.mock.calls.length
  await sound(300, 0.1); act(() => tracks.at(-1)!.onended!()); await pass(0)
  expect([ask.mock.calls.length - asked, on(), open(), said()]).toEqual([0, false, 0, expect.stringContaining('The microphone is gone')])
})

it('says so when no voice of this computer has the language, sends no text to another, and goes on', async () => {
  synth.voices = [{ ...synth.voices[0]! }, { ...synth.voices[1]!, localService: false }]
  await home(aloud); await begin(); const one = later(); await sentence(); await one.answer({ reply: '회의가 두 개 있습니다.' }); await pass(1000)
  expect([synth.said.length, said().includes('No voice of this computer speaks the language of this answer'), said().includes('Listening'), on()]).toEqual([0, true, true, true])
  await sentence(); expect([synth.said.length, said().includes('No voice')]).toEqual([1, false])
  // It says so too when the voice fails.
  act(() => synth.said.at(-1)!.onerror()); await pass(0); expect([said().includes('The answer could not be read aloud.'), said().includes('Listening')]).toEqual([true, true])
})

it('hears silence and noise without sending anything, and ends when nobody has said a word for three minutes', async () => {
  await home(); await begin(); understood('')
  await sentence(); await pass(0); expect([messages(), recognize.mock.calls.length, on(), open()]).toEqual([[], 1, true, 1])
  await pass(SILENT_MS - 5000); expect(on()).toBe(true); await pass(5000)
  expect([on(), said().includes('Nobody has said anything for three minutes.'), microphone.used(), recognize.mock.calls.length]).toEqual([false, true, false, 1])
  // Words begin the three minutes again.
  await begin(); await pass(SILENT_MS - 10_000); await sentence(); await pass(SILENT_MS - 10_000); expect([on(), messages().length]).toEqual([true, 1])
})

it('leaves a message of more than two minutes in the field, and does not send it', async () => {
  await home(); await begin()
  for (let i = 0; i < 119 && on(); i++) { await sound(900, 0.1); await sound(100, 0.001) }
  await pass(0)
  expect([on(), field().value, messages(), said().includes('A message can be spoken for two minutes at most.'), open()]).toEqual([false, 'what is on today', [], true, 0])
  expect((atob(recognize.mock.calls[0]![1]).length - 44) / 32_000).toBeLessThanOrEqual(120)
})

it('stops for a question that waits for a yes, says so, and takes no spoken one', async () => {
  const decide = vi.spyOn(api, 'decideHomeCall').mockImplementation(async () => { daemon.set({ active: undefined, turns: [{ message: 'what is on today', reply: 'Done.', modelUsed: 'claude', onDevice: false, context: [], files: [], createdAt: 'later' }] }); return {} as never })
  await home(aloud); await begin()
  daemon.ask.mockImplementationOnce(async req => { daemon.set({ draft: { ...daemon.read().draft, value: '', revision: 9 }, active: { id: 'a', message: req.message, phase: 'waiting', startedAt: 'x', onDevice: false, modelId: 'claude', waiting: { id: 'c', server: 'Birds', tool: 'look', input: {} } } } as never); return { waiting: true } as never })
  await sentence(); await pass(0)
  expect([on(), microphone.used(), said().includes('Something waits for your yes.'), button().disabled]).toEqual([false, false, true, true])
  understood('yes, allow it'); await sentence(); await pass(3000); expect([decide.mock.calls.length, messages().length, recognize.mock.calls.length]).toEqual([0, 1, 1])
  // The answer that comes after their own press is still one to a spoken message.
  fireEvent.click(screen.getByRole('button', { name: /^Allow/ })); await pass(0)
  expect([decide.mock.calls.length, synth.said.map(({ text }) => text), on()]).toEqual([1, ['Done.'], false])
})

it('ends with an answer that proposes work to start', async () => {
  await home(aloud); await begin(); const one = later(); await sentence()
  vi.spyOn(api, 'taskRun').mockRejectedValue(new Error('none'))
  await one.answer({ reply: 'Shall I?', tools: [{ server: 'solum', tool: 'propose', input: {}, text: '', outcome: 'answered', taskProposal: { runId: 'r', recordId: 't', title: 'Work', workers: 1, state: 'admitted', start: 'not_started' } }] as never })
  expect([on(), said().includes('Something waits for your yes.'), synth.said.map(({ text }) => text), microphone.used()]).toEqual([false, true, ['Shall I?'], false])
})

it('ends with an answer that proposes a job at set times', async () => {
  await home(aloud); await begin(); const one = later(); await sentence()
  const job = { name: 'Plan', prompt: 'Sort my plans.', modelId: 'claude', onDevice: false, schedule: '0 8 * * *', timeZone: 'Asia/Seoul', reads: { records: true, memory: false }, result: { note: true, notice: true } }
  await one.answer({ reply: 'This is the job as Solum would save it. Nothing is saved before your yes.', tools: [{ server: 'Solum', tool: 'plan_job', input: {}, text: '', outcome: 'answered', jobProposal: { id: 'one', job } }] as never })
  expect([on(), said().includes('Something waits for your yes.'), microphone.used()]).toEqual([false, true, false])
})

describe('beside another answer', () => {
  const other = { id: 'other', message: 'typed', phase: 'running', startedAt: 'x', onDevice: false, modelId: 'claude' }
  const turn = (message: string, reply: string, more = {}) => ({ message, reply, modelUsed: 'claude', onDevice: false, context: [], files: [], createdAt: message + reply, ...more })
  /** What solumd does with the spoken message. The turn is over when a test says so. */
  const taken = (put: (message: string) => object, answer: object | Promise<never> = new Promise<never>(() => {})) => daemon.ask.mockImplementationOnce(async ({ message }) => {
    const { draft } = daemon.read()
    daemon.set({ draft: { ...draft, value: '', revision: draft.revision + 1 }, ...put(message) } as never)
    return answer as never
  })
  beforeEach(async () => { daemon.set({ active: other } as never); await home(aloud); expect(button().disabled).toBe(false); await begin() })

  it('sends what is said during one, and waits for its own answer', async () => {
    taken(message => ({ beside: [other], active: { ...other, id: 'mine', message } })); await sentence(); await pass(0)
    expect([messages(), said().includes('Solum is thinking.')]).toEqual([['what is on today'], true])
    daemon.set({ beside: [], turns: [turn('typed', 'Not for the ear.')] } as never); await pass(5000)
    expect([on(), said().includes('Solum is thinking.'), synth.said.length]).toEqual([true, true, 0])
    daemon.set({ active: undefined, turns: [turn('typed', 'Not for the ear.'), turn('what is on today', 'Two meetings.')] } as never); await pass(5000)
    expect([on(), synth.said.map(({ text }) => text)]).toEqual([true, ['Two meetings.']])
  })

  it('waits for the one that the words were added to', async () => {
    taken(message => ({ active: { ...other, additions: [{ id: 'more', message }] } }), { next: { id: 'more' } }); await sentence(); await pass(5000)
    expect([on(), said().includes('Solum is thinking.')]).toEqual([true, true])
    daemon.set({ active: undefined, turns: [turn('typed\n\nwhat is on today', 'Both.')] } as never); await pass(5000)
    expect([on(), synth.said.map(({ text }) => text)]).toEqual([true, ['Both.']])
  })

  it('ends when its own is stopped, and reads nothing of it', async () => {
    taken(message => ({ beside: [other], active: { ...other, id: 'mine', message } })); await sentence(); await pass(0)
    daemon.set({ active: undefined, turns: [turn('what is on today', 'Two mee', { unfinished: 'stopped' })] } as never); await pass(5000)
    expect([on(), said().includes('There was no answer to your message.'), synth.said.length]).toEqual([false, true, 0])
  })
})

it('ends when there is no answer, and leaves the message where it is', async () => {
  await home(aloud); await begin(); const one = later(); await sentence(); await one.fail()
  expect([on(), said().includes('There was no answer to your message.'), screen.getByRole('alert').textContent, field().value, synth.said.length, open()]).toEqual([false, true, 'The provider is not reached.', 'what is on today', 0, 0])
})

it('ends when the words could not be recognized, and keeps what there is of them unsent', async () => {
  await home(); await begin(); recognize.mockResolvedValueOnce({ lines: ['the half'], gaps: 1 }); await sentence(); await pass(0)
  expect([on(), field().value, messages(), said().includes('A part of what you said is missing')]).toEqual([false, 'the half', [], true])
  await begin(); recognize.mockRejectedValueOnce(new Error('gone')); await sentence(); await pass(0)
  expect([on(), field().value, said().includes('could not be turned into text')]).toEqual([false, 'the half', true])
})

it('sends what was written before along, but nothing that was changed meanwhile', async () => {
  await home(); fireEvent.change(field(), { target: { value: 'Shortly:' } }); await begin(); await sentence(); await pass(0); expect(messages()).toEqual(['Shortly: what is on today'])
  await sound(500, 0.1); fireEvent.change(field(), { target: { value: 'I am writ' } }); await sound(1300, 0.001); await pass(0)
  expect([messages().length, field().value, on(), said().includes('It was not sent, because the message was changed meanwhile')]).toEqual([1, 'I am writ what is on today', false, true])
  // Also when nothing can be sent just now, such as while an earlier message is kept.
  fireEvent.change(field(), { target: { value: '' } }); await pass(200); await begin(); await sound(500, 0.1)
  daemon.set({ queue: [{ id: 'a', message: 'Other', files: [] }] } as never); await pass(1500); await sound(1300, 0.001); await pass(0)
  expect([messages().length, field().value, on()]).toEqual([1, 'what is on today', false])
})

it('ends when Solum goes incognito, in every state, and takes nothing of it there', async () => {
  for (const state of ['listening', 'writing', 'thinking', 'speaking']) {
    const page = await home(aloud); await begin(); const one = later(); let words!: (words: SpokenWords) => void
    if (state === 'writing') recognize.mockImplementationOnce(() => new Promise(resolve => { words = resolve }))
    if (state === 'listening') await sound(500, 0.1); else await sentence()
    if (state === 'speaking') await one.answer({ reply: 'One. Two.' })
    const spoken = synth.said.length
    await page.show({ more: incognito }); act(() => words?.({ lines: ['secret'], gaps: 0 })); await pass(3000)
    expect([state, microphone.used(), open(), on(), field().value, speaker.get().reading]).toEqual([state, false, 0, false, '', false])
    if (state === 'thinking') await one.answer({ reply: 'Too late.' })
    expect([state, synth.said.length]).toEqual([state, spoken]); cleanup(); daemon.ask.mockReset(); daemon = mockHome('key'); recognize.mockReset(); recognize.mockResolvedValue({ lines: ['what is on today'], gaps: 0 })
  }
})

it('ends without a trace when Home goes away in any state', async () => {
  for (const state of ['starting', 'listening', 'thinking', 'speaking']) {
    const page = await home(aloud); const one = later()
    if (state === 'starting') fireEvent.click(button())
    else { await begin(); if (state === 'listening') await sound(500, 0.1); else await sentence(); if (state === 'speaking') await one.answer({ reply: 'One. Two.' }) }
    const spoken = synth.said.length; page.unmount(); await pass(0)
    if (state === 'thinking') await one.answer()
    await pass(3000); expect([state, microphone.used(), open(), speaker.get().reading, synth.said.length]).toEqual([state, false, 0, false, spoken])
    daemon.ask.mockReset(); daemon = mockHome('key')
  }
})

it('gives way to a recording and to the captions, and does not begin beside them', async () => {
  await home(aloud); await begin(); await sound(500, 0.1)
  const stream = vi.fn(); let recording!: ReturnType<typeof microphone.hold>; act(() => { recording = microphone.hold('recording', false, () => {}) })
  expect([on(), said().includes('The recording of a meeting has the microphone now.'), open()]).toEqual([false, true, 0])
  // The recording has a microphone of its own, as if there had been no conversation.
  await act(async () => { await recording.stream().then(stream) }); expect([stream.mock.calls.length, open(), ask.mock.calls.at(-1)![0]]).toEqual([1, 1, wanted(false)])
  await begin(); expect([on(), said().includes('A meeting is being recorded. End the recording first')]).toEqual([false, true])
  act(() => recording.release())
  // An answer that is being read stops too, so that it is not in the recording.
  await begin(); const one = later(); await sentence(); await one.answer({ reply: 'One. Two.' }); expect(speaker.get().reading).toBe(true)
  act(() => { recording = microphone.hold('recording', false, () => {}) }); await pass(0); expect([on(), speaker.get().reading]).toEqual([false, false]); act(() => recording.release())
  await begin(); act(() => speech.start('key', 'en-US', true)); await pass(0); expect([on(), said().includes('The captions listen now.')]).toEqual([false, true])
  await begin(); expect([on(), said().includes('Stop them first, and then start the conversation.')]).toEqual([false, true])
})

it('ends when nobody is there any more', async () => {
  const page = await home(), hidden = vi.spyOn(document, 'visibilityState', 'get')
  const ends: [string, () => Promise<void>][] = [
    ['You went somewhere else.', () => page.show({ visible: false })],
    ['Nobody has looked at Solum for a minute.', async () => { hidden.mockReturnValue('hidden'); fireEvent(document, new Event('visibilitychange')); await pass(59_000); expect(microphone.used()).toBe(true); await pass(1000); hidden.mockReturnValue('visible') }],
    ['Solum\'s background service does not answer.', async () => { vi.mocked(api.incognito).mockRejectedValueOnce(new Error('gone')); await pass(3000) }],
    ['The microphone is gone', async () => { await sound(200, 0.001); act(() => tracks.at(-1)!.onended!()); await pass(0) }],
    ['Another workspace was opened', async () => { act(() => showWorkspace('other')); await pass(0); act(() => showWorkspace('key')) }],
  ]
  for (const [words, end] of ends) {
    await begin(); await end(); expect([words, microphone.used()]).toEqual([words, false])
    if (words.startsWith('You')) await page.show({ visible: true }); else expect(said()).toContain(words)
    expect(on()).toBe(false)
  }
  // A look at something else for a moment ends nothing, and neither does another window in front.
  await begin(); hidden.mockReturnValue('hidden'); fireEvent(document, new Event('visibilitychange')); await pass(30_000); hidden.mockReturnValue('visible'); fireEvent(document, new Event('visibilitychange')); fireEvent(window, new Event('blur')); await pass(60_000); expect(on()).toBe(true)
})

it('listens only as the message button may, and says why not', async () => {
  Engine.here = 'unavailable'; check.mockResolvedValue({ reason: 'authorizationNotDetermined' }); await home(); await begin()
  expect([on(), said().includes('macOS asks once whether Solum may recognize speech.'), said().includes('has ended'), ask.mock.calls.length]).toEqual([false, true, false, 0]); screen.getByRole('button', { name: 'Allow speech recognition' })
  cleanup(); await home({}, {}); await begin()
  expect([on(), said().includes('you have not allowed that for voice input'), ask.mock.calls.length, Engine.made.length]).toEqual([false, true, 0, 0]); screen.getByRole('button', { name: 'Allow it for voice input' })
  // Private mode that comes in the middle of a conversation counts from the next sentence on.
  cleanup(); const page = await home({ general: { voiceElsewhere: true } }, {}); await begin(); expect(on()).toBe(true)
  await page.show({ patch: { general: { voiceElsewhere: true }, privacy: { ...DEFAULT_SOLUM_SETTINGS.privacy, privateMode: true } } }); await hears(['one more', true]); await pass(1200); await pass(100)
  expect([messages(), on(), said().includes('private mode is on')]).toEqual([['one more'], false, true])
})

it('hears with the recognition of the window where the Mac cannot, on the same microphone', async () => {
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Mozilla/5.0 Chrome/140.0.0.0 Safari/537.36')
  await home(aloud, {}); await begin(); expect([said().includes('Listening'), Engine.made.at(-1)!.start.mock.calls, tracks.length]).toEqual([true, [[tracks[0]]], 1])
  const one = later(); await sound(500, 0.1); await hears(['what is', false]); await sound(400, 0.1); await hears(['what is new', true]); await sound(1300, 0.001); await pass(100)
  expect([messages(), open(), Engine.made.length]).toEqual([['what is new'], 0, 1])
  await one.answer({ reply: 'A lot. And more.' })
  // It does not listen to the answer.
  expect([Engine.made.length, open(), said().includes('Reading the answer aloud')]).toEqual([1, 1, true])
  await sound(500, 0.3); expect([Engine.made.length, synth.cancel.mock.calls.length, said().includes('Listening')]).toEqual([2, 1, true])
  await hears(['wait', true]); await sound(1300, 0.001); await pass(100); expect(messages().at(-1)).toBe('wait')
  act(() => Engine.made.at(-1)); fireEvent.keyDown(document.body, { key: 'Escape' }); await pass(0); expect([on(), open()]).toEqual([false, 0])
})

it('goes by the words alone where the microphone gives no sound beside the recognition', async () => {
  await home({}, {}); await begin(); await hears(['hello', false]); await pass(900); expect(messages()).toEqual([])
  await hears(['hello there', true]); await pass(1000); await pass(100); expect([messages(), on()]).toEqual([['hello there'], true])
  // An engine that fails ends it.
  await act(async () => Engine.made.at(-1)!.onerror!({ error: 'audio-capture' })); expect([on(), said().includes('No microphone was found.'), open()]).toEqual([false, true, 0])
})

it('is one of two ways to speak at a time', async () => {
  await home(); await begin(); expect([screen.getByRole<HTMLButtonElement>('button', { name: 'Speak' }).disabled, button().disabled]).toEqual([true, false])
  fireEvent.click(button()); fireEvent.click(screen.getByRole('button', { name: 'Speak' }), { detail: 0 }); await pass(0)
  expect([button().disabled, said().includes('The conversation has ended.')]).toEqual([true, false]); fireEvent.keyDown(document.body, { key: 'Escape' }); await pass(0); expect(button().disabled).toBe(false)
})

it('reads the answer to one spoken message aloud without a conversation, and no other', async () => {
  await home(aloud); fireEvent.change(field(), { target: { value: 'typed' } }); fireEvent.keyDown(field(), { key: 'Enter' }); await pass(100); expect([messages(), synth.said.length]).toEqual([['typed'], 0])
  const speak = screen.getByRole('button', { name: 'Speak' })
  fireEvent.pointerDown(speak); await sound(600, 0.1); fireEvent.pointerUp(speak); fireEvent.click(speak, { detail: 1 }); await pass(0); expect([field().value, synth.said.length]).toEqual(['what is on today', 0])
  fireEvent.change(field(), { target: { value: 'what is on today?' } }); fireEvent.keyDown(field(), { key: 'Enter' }); await pass(100)
  expect([synth.said.map(({ text }) => text), said().includes('Reading the answer aloud'), microphone.used()]).toEqual([['Answer'], true, false])
  fireEvent.keyDown(document.body, { key: 'Escape' }); await pass(0); expect([synth.cancel.mock.calls.length, said().includes('Reading')]).toEqual([1, false])
  fireEvent.change(field(), { target: { value: 'typed again' } }); fireEvent.keyDown(field(), { key: 'Enter' }); await pass(100); expect([messages().length, synth.said.length]).toEqual([3, 1])
})

it('is said once by a screen reader for each state, and is usable by everybody', async () => {
  await home(aloud); await begin(); const heard: string[] = []
  const row = screen.getAllByRole('status').find(item => item.textContent === 'Listening')!
  const watch = new MutationObserver(() => { const text = row.textContent!; if (heard.at(-1) !== text) heard.push(text) }); watch.observe(row, { childList: true, characterData: true, subtree: true })
  const one = later(); await sentence(); await pass(5000); await one.answer({ reply: 'One.' }); await readOn(); await sound(3000, 0.001); watch.disconnect()
  expect(heard).toEqual(['Solum is thinking. The microphone is off.', 'Reading the answer aloud', 'Listening'])
  vi.useRealTimers(); const { violations } = await axe.run(document.querySelector('.composer')!, { rules: { 'color-contrast': { enabled: false } } }); expect(violations).toEqual([]); vi.useFakeTimers()
})
