// @vitest-environment jsdom
import { useState } from 'react'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { SpeechFailure } from '../../../packages/core/src/meetings/meetingCompletion'
import { api, type SpokenWords } from './api'
import { DrawAndAsk } from './components/DrawAndAsk'
import { mockHomeNext } from './homeNextFixture'
import { initializeI18n } from './i18n'
import { macSpeech } from './macSpeech'
import { microphone } from './microphone'
import { MICROPHONE_SETTINGS } from './microphonePermission'
import { voiceSpeech } from './speech'
import { requestSpeechPermission } from './speechPermission'
import { WorkspaceApi } from './workspace'

vi.mock('./speechPermission', () => ({ requestSpeechPermission: vi.fn(), SPEECH_SETTINGS: 'x-apple.systempreferences:speech' }))

/** The recognition of the window, which may send the sound away here. No test has a real one, a microphone or a helper. */
class Engine {
  static started = 0
  static available = async () => 'unavailable'
  processLocally = false; onstart: (() => void) | null = null; onend: (() => void) | null = null
  start = () => { Engine.started++; this.onstart?.() }
  stop = () => this.onend?.(); abort = () => {}
}
/** What the made-up microphone gives to whoever has it. */
let give: ((samples: Float32Array) => void)[]
const microphoneOf = vi.fn<() => Promise<unknown>>()
class Context { sampleRate = 16_000; state = 'running'; audioWorklet = { addModule: async () => {} }; createMediaStreamSource = () => ({ connect: () => {}, disconnect: () => {} }); resume = async () => {}; close = async () => {} }
class Node { port = { postMessage: () => {}, onmessage: null as ((event: { data: Float32Array }) => void) | null }; constructor() { give.push(data => this.port.onmessage?.({ data })) } }

type Voice = Parameters<typeof DrawAndAsk>[0]['voice']
const VOICE: Voice = { language: '', elsewhere: false, privateMode: false, speaksHere: true, incognito: false, sendOnRelease: false, captionSpoken: '' }
const check = vi.fn<(language: string) => Promise<{ reason?: SpeechFailure }>>(), recognize = vi.fn<(language: string, wavBase64: string, signal: AbortSignal) => Promise<SpokenWords>>()
let home: ReturnType<typeof mockHomeNext>, close: ReturnType<typeof vi.fn<() => void>>
const pass = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms))
const flush = async (times = 8) => { for (let i = 0; i < times; i++) await pass(0) }
const speak = () => act(async () => give.forEach(one => one(new Float32Array(16_000).fill(0.5))))
const speakButton = () => screen.getByRole<HTMLButtonElement>('button', { name: 'Speak' }), field = () => screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Ask about the marked part' })
const said = () => screen.getAllByRole('status').map(({ textContent }) => textContent).join(' ')

function Window({ voice }: { voice: Voice }) {
  const [shown, setShown] = useState(false)
  return <WorkspaceApi value={api}><DrawAndAsk workspaceKey="key" voice={voice} shown={shown} onShown={() => setShown(true)} toHome={() => {}} close={close}/></WorkspaceApi>
}
/** Draws around a part, which opens the question. */
async function marked(voice: Partial<Voice> = {}) {
  const page = render(<Window voice={{ ...VOICE, ...voice }}/>)
  await flush()
  const surface = screen.getByRole('application')
  for (const [type, x, y] of [['pointerDown', 200, 100], ['pointerMove', 600, 300], ['pointerUp', 600, 300]] as const) fireEvent[type](surface, { clientX: x, clientY: y, button: 0, pointerId: 1 })
  await flush()
  expect(document.activeElement).toBe(field())
  return { become: (voice: Partial<Voice>) => page.rerender(<Window voice={{ ...VOICE, ...voice }}/>) }
}
const press = async () => { fireEvent.pointerDown(speakButton()); fireEvent.pointerUp(speakButton()); fireEvent.click(speakButton(), { detail: 1 }); await flush() }
const space = { down: (more: object = {}) => fireEvent.keyDown(document.activeElement!, { key: ' ', ...more }), up: () => fireEvent.keyUp(document.activeElement!, { key: ' ' }) }

beforeEach(() => {
  vi.useFakeTimers(); vi.stubGlobal('SpeechRecognition', Engine); vi.stubGlobal('AudioContext', Context); vi.stubGlobal('AudioWorkletNode', Node)
  Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getUserMedia: microphoneOf } })
  microphoneOf.mockReset().mockImplementation(async () => { const track = { stop: () => {}, onended: null }; return { getTracks: () => [track], getAudioTracks: () => [track] } })
  Engine.started = 0; give = []
  act(() => initializeI18n().setPreference('en'))
  window.matchMedia = vi.fn(() => Object.assign(new EventTarget(), { matches: false })) as unknown as typeof window.matchMedia
  Object.assign(document.defaultView!, { PointerEvent: class extends MouseEvent { pointerId = 1 } })
  vi.stubGlobal('Path2D', class {})
  vi.spyOn(HTMLImageElement.prototype, 'naturalWidth', 'get').mockReturnValue(1000)
  vi.spyOn(HTMLImageElement.prototype, 'naturalHeight', 'get').mockReturnValue(500)
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue({ left: 0, top: 0, width: 1000, height: 500 } as DOMRect)
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(new Proxy({}, { get: () => vi.fn(), set: () => true }) as never)
  vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue('data:image/jpeg;base64,/9j/')
  home = mockHomeNext()
  vi.spyOn(api, 'homeModelChoices').mockResolvedValue({ workspaceKey: 'key', defaultModel: 'claude', models: [{ id: 'claude', name: 'Claude', kind: 'cli', available: true, note: '' }] })
  vi.spyOn(api, 'mcpServers').mockResolvedValue({ servers: [], grants: { chat: '', meeting: '' } } as never)
  vi.spyOn(api, 'freezeScreen').mockResolvedValue({ freeze: { state: 'frozen', id: '12345678-1234-4234-8234-123456789abc', at: '2027-01-02T01:30:00.000Z', app: 'Browser', title: 'A projector page', picture: '/9j/AAAA' } })
  vi.spyOn(api, 'releaseFreeze').mockResolvedValue({ released: true })
  vi.spyOn(api, 'homeMoment').mockResolvedValue({ attachment: { id: 'text' } } as never)
  check.mockReset().mockResolvedValue({}); recognize.mockReset().mockResolvedValue({ lines: ['how', 'does', 'it', 'work'], gaps: 0 })
  vi.spyOn(api, 'checkSpoken').mockImplementation(check); vi.spyOn(api, 'recognizeSpoken').mockImplementation(recognize)
  close = vi.fn()
})
afterEach(() => {
  cleanup()
  expect([microphone.used(), macSpeech.get().step, voiceSpeech.get().step]).toEqual([false, 'off', 'off'])
  vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.useRealTimers(); Reflect.deleteProperty(navigator, 'mediaDevices')
})

it('listens after one press until the next, and the words wait for Return', async () => {
  await marked()
  await press()
  expect(said()).toContain('Listening')
  await speak(); await press()
  expect([check.mock.calls, recognize.mock.calls.length, field().value]).toEqual([[['en-US']], 1, 'how does it work'])
  expect(home.ask).not.toHaveBeenCalled()
  // The words are to be seen in the field, where the cursor is again.
  expect(document.activeElement).toBe(field())
  expect(document.querySelector('.draw-question-field')!.hasAttribute('data-seen')).toBe(true)
  fireEvent.keyDown(field(), { key: 'Enter' })
  await flush()
  expect(home.ask).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ message: 'how does it work', attachmentIds: ['text'] }))
})

it('listens while the space bar is held in the empty field, and types a space everywhere else', async () => {
  await marked()
  // A short press is nothing: no text begins with a space.
  expect(space.down()).toBe(false)
  await pass(100); space.up(); await pass(500)
  expect([said().includes('Listening'), field().value]).toEqual([false, ''])
  space.down(); await pass(400); await flush()
  for (let i = 0; i < 5; i++) { expect(space.down({ repeat: true })).toBe(false); await pass(30) }
  expect(said()).toContain('Listening')
  await speak(); space.up(); await flush()
  expect([field().value, home.ask.mock.calls.length]).toEqual(['how does it work', 0])
  expect(space.down()).toBe(true)
  fireEvent.change(field(), { target: { value: '' } })
  expect([space.down({ isComposing: true }), space.down({ shiftKey: true })]).toEqual([true, true])
  expect(microphoneOf).toHaveBeenCalledOnce()
})

it('asks by itself when the space bar or the button is let go of, where that is switched on', async () => {
  await marked({ sendOnRelease: true })
  space.down(); await pass(400); await flush(); await speak(); space.up(); await flush()
  expect(home.ask).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ message: 'how does it work' }))
  await pass(500)
  expect(field().value).toBe('')
})

it('ends the microphone with Escape before the question', async () => {
  await marked()
  await press()
  fireEvent.keyDown(document.activeElement!, { key: 'Escape' }); await flush()
  expect([said().includes('Cancelled. The message is as it was.'), recognize.mock.calls.length, !!field()]).toEqual([true, 0, true])
  fireEvent.keyDown(document.activeElement!, { key: 'Escape' }); await flush()
  expect([screen.queryByRole('textbox'), close.mock.calls.length]).toEqual([null, 0])
})

it('says why it cannot listen, and where that is changed', async () => {
  const link = () => screen.queryByRole('link', { name: 'Open System Settings' })?.getAttribute('href')
  await marked()
  check.mockResolvedValue({ reason: 'authorizationDenied' })
  await press()
  expect([said().includes('Speech recognition is switched off for Solum.'), link(), microphoneOf.mock.calls.length]).toEqual([true, 'x-apple.systempreferences:speech', 0])
  check.mockResolvedValue({})
  microphoneOf.mockRejectedValueOnce(Object.assign(new Error('no'), { name: 'NotAllowedError' }))
  await press()
  expect([said().includes('Solum may not use the microphone.'), link()]).toEqual([true, MICROPHONE_SETTINGS])
  microphoneOf.mockRejectedValueOnce(Object.assign(new Error('none'), { name: 'NotFoundError' }))
  await press()
  expect(said()).toContain('No microphone was found.')
  expect([field().value, recognize.mock.calls.length, home.ask.mock.calls.length]).toEqual(['', 0, 0])
})

it('hears nothing while Solum is incognito, also when that begins while it listens', async () => {
  const sentence = 'Solum is incognito, so it does not listen. Leave incognito and try again.'
  const page = await marked({ incognito: true })
  await press()
  expect([check.mock.calls.length, microphoneOf.mock.calls.length, said().includes(sentence)]).toEqual([0, 0, true])
  page.become({}); await flush(); await press()
  expect(said()).toContain('Listening')
  await speak(); page.become({ incognito: true }); await flush()
  expect([recognize.mock.calls.length, said().includes(sentence), field().value]).toEqual([0, true, ''])
})

it('takes no recognition that may send the sound away without a yes', async () => {
  check.mockResolvedValue({ reason: 'onDeviceUnsupported' })
  const page = await marked()
  await press()
  expect([Engine.started, said().includes('you have not allowed that'), screen.queryByRole('button', { name: 'Allow it for voice input' })]).toEqual([0, true, null])
  page.become({ privateMode: true, elsewhere: true }); await press()
  expect([Engine.started, said().includes('private mode is on')]).toEqual([0, true])
})

it('lets macOS ask for speech recognition only after a press', async () => {
  vi.mocked(requestSpeechPermission).mockResolvedValueOnce('granted')
  check.mockResolvedValue({ reason: 'authorizationNotDetermined' })
  await marked()
  await press()
  expect(requestSpeechPermission).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: 'Allow speech recognition' })); await flush()
  expect([vi.mocked(requestSpeechPermission).mock.calls.length, said().includes('Solum may recognize speech on this Mac now.')]).toEqual([1, true])
})

it('has no microphone, and a space bar that does nothing, where no speech can be recognized', async () => {
  vi.stubGlobal('SpeechRecognition', undefined)
  await marked({ speaksHere: false })
  expect(screen.queryByRole('button', { name: 'Speak' })).toBeNull()
  expect(space.down()).toBe(true)
})
