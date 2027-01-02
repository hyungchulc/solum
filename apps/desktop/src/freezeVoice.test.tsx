// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest'
import type { SpeechFailure } from '../../../packages/core/src/meetings/meetingCompletion'
import { DEFAULT_SOLUM_SETTINGS } from '../../../packages/core/src/settings/settings'
import { api, type SpokenWords } from './api'
import { ScreenFreeze, type ScreenFreezeVoice } from './components/ScreenFreeze'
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
  static available = vi.fn(async () => Engine.here)
  static here = 'unavailable'
  processLocally = false; onstart: (() => void) | null = null; onend: (() => void) | null = null
  start = () => { Engine.started++; this.onstart?.() }
  stop = () => this.onend?.(); abort = () => {}
}
/** What the made-up microphone gives to whoever has it. */
let give: ((samples: Float32Array) => void)[], track: { stop: ReturnType<typeof vi.fn>; onended: (() => void) | null }
const ask = vi.fn(async () => { track = { stop: vi.fn(), onended: null }; return { getTracks: () => [track], getAudioTracks: () => [track] } })
class Context { sampleRate = 16_000; state = 'running'; audioWorklet = { addModule: async () => {} }; createMediaStreamSource = () => ({ connect: () => {}, disconnect: () => {} }); resume = async () => {}; close = async () => {} }
class Node { port = { onmessage: null as ((event: { data: Float32Array }) => void) | null }; constructor() { give.push(data => this.port.onmessage?.({ data })) } }

const FROZEN = {
  state: 'frozen' as const, id: '12345678-1234-4234-8234-123456789abc', at: '2027-01-02T01:30:00.000Z',
  app: 'Browser', title: 'A projector page', text: 'The lamp is behind the panel.', picture: '/9j/AAAA',
}
type HomeSnapshot = Awaited<ReturnType<typeof api.homeConversation>>
let home: HomeSnapshot, close: ReturnType<typeof vi.fn>, releaseFreeze: MockInstance<typeof api.releaseFreeze>, askHome: MockInstance<typeof api.askHome>
const file = (n: number) => ({ attachment: { id: 'text-' + n, name: 'A projector page.txt', kind: 'file' } as never, picture: { id: 'part-' + n, name: 'A projector page.jpg', kind: 'image' } as never })
const check = vi.fn<(language: string) => Promise<{ reason?: SpeechFailure }>>(), recognize = vi.fn<(language: string, wavBase64: string, signal: AbortSignal) => Promise<SpokenWords>>()
const VOICE: ScreenFreezeVoice = { language: '', captionSpoken: '', elsewhere: false, privateMode: false, speaksHere: true, incognito: false }
const pass = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms))
const flush = async (times = 4) => { for (let i = 0; i < times; i++) await pass(0) }
const speak = (seconds = 1, loud = 0.5) => act(async () => give.forEach(one => one(new Float32Array(16_000 * seconds).fill(loud))))
const button = (name: string | RegExp) => screen.getByRole<HTMLButtonElement>('button', { name })
const field = () => screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Message Solum' })
const said = () => screen.getAllByRole('status').map(({ textContent }) => textContent).join(' ')

function view(voice: Partial<ScreenFreezeVoice> | undefined = VOICE, workspaceKey = 'fixture') {
  return <WorkspaceApi value={api}><ScreenFreeze workspaceKey={workspaceKey} voice={voice && { ...VOICE, ...voice }} onExpandHome={vi.fn()} close={close}/></WorkspaceApi>
}
const show = (voice?: Partial<ScreenFreezeVoice>) => render(view(voice))
/** Renders the frozen screen, tells the picture its own size, and draws a circle on it to ask about. */
async function drawn(page: ReturnType<typeof render>) {
  void page
  await flush()
  const svg = screen.getByRole('application', { name: 'Frozen screen to draw on' })
  fireEvent.load(svg.parentElement!.querySelector('img')!)
  await flush()
  fireEvent.click(button('Circle'))
  const pointer = (type: 'pointerDown' | 'pointerMove' | 'pointerUp', x: number, y: number) => fireEvent[type](svg, { clientX: x, clientY: y, button: 0, pointerId: 1 })
  pointer('pointerDown', 200, 100); pointer('pointerMove', 600, 300); pointer('pointerUp', 600, 300)
  await flush()
  return svg
}
/** Asks about the marked part, which puts the default question in the field. */
async function asking(page: ReturnType<typeof render> = show()) {
  await drawn(page)
  fireEvent.click(button('Ask about this part'))
  await flush(8)
  expect(field().value).toBe('Explain the part that I marked.')
  expect(field().disabled).toBe(false)
  return field()
}
const hold = async () => { fireEvent.pointerDown(button('Speak')); await pass(500) }
const letGo = async () => { fireEvent.pointerUp(button('Speak')); fireEvent.click(button('Speak'), { detail: 1 }); await flush() }

beforeEach(() => {
  vi.useFakeTimers(); vi.stubGlobal('SpeechRecognition', Engine); vi.stubGlobal('AudioContext', Context); vi.stubGlobal('AudioWorkletNode', Node)
  Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getUserMedia: ask } })
  Engine.started = 0; Engine.here = 'unavailable'; give = []
  act(() => initializeI18n().setPreference('en'))
  window.matchMedia = vi.fn(() => Object.assign(new EventTarget(), { matches: false })) as unknown as typeof window.matchMedia
  Object.assign(document.defaultView!, { PointerEvent: class extends MouseEvent { pointerId = 1 } })
  vi.spyOn(HTMLImageElement.prototype, 'naturalWidth', 'get').mockReturnValue(1000)
  vi.spyOn(HTMLImageElement.prototype, 'naturalHeight', 'get').mockReturnValue(500)
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue({ left: 0, top: 0, width: 1000, height: 500 } as DOMRect)
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ drawImage: vi.fn() } as never)
  vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue('data:image/jpeg;base64,/9j/')
  home = { workspaceKey: 'fixture', conversation: null, turns: [], queue: [], draft: { value: '', onDevice: false, attachmentIds: [], attachments: [], revision: 0 } } as unknown as HomeSnapshot
  vi.spyOn(api, 'homeConversation').mockImplementation(async () => home)
  vi.spyOn(api, 'homeModelChoices').mockResolvedValue({ workspaceKey: 'fixture', defaultModel: 'claude', models: [{ id: 'claude', name: 'Claude', kind: 'cli', available: true, note: '', efforts: ['low', 'high'] }] } as never)
  vi.spyOn(api, 'mcpServers').mockResolvedValue({ servers: [], grants: { chat: '', meeting: '' } } as never)
  vi.spyOn(api, 'saveHomeDraft').mockImplementation(async (value, onDevice, attachmentIds, expectedRevision, selection) => {
    home = { ...home, draft: { ...home.draft, value, onDevice, attachmentIds, ...(selection && Object.hasOwn(selection, 'modelId') && { modelId: selection.modelId }), revision: expectedRevision + 1 } } as unknown as HomeSnapshot
    return { draft: home.draft } as never
  })
  vi.spyOn(api, 'askHome').mockResolvedValue({} as never)
  askHome = vi.mocked(api.askHome)
  vi.spyOn(api, 'freezeScreen').mockResolvedValue({ freeze: FROZEN } as never)
  releaseFreeze = vi.spyOn(api, 'releaseFreeze').mockResolvedValue({ released: true } as never)
  vi.spyOn(api, 'homeMoment').mockResolvedValue(file(1) as never)
  vi.spyOn(api, 'incognito').mockResolvedValue({ incognito: {} } as never)
  check.mockReset().mockResolvedValue({}); recognize.mockReset().mockResolvedValue({ lines: ['how', 'does', 'it', 'work'], gaps: 0 })
  vi.spyOn(api, 'checkSpoken').mockImplementation(check); vi.spyOn(api, 'recognizeSpoken').mockImplementation(recognize)
  close = vi.fn()
})
afterEach(() => {
  cleanup()
  expect([microphone.used(), macSpeech.get().step, voiceSpeech.get().step]).toEqual([false, 'off', 'off'])
  vi.restoreAllMocks(); vi.resetAllMocks(); ask.mockImplementation(async () => { track = { stop: vi.fn(), onended: null }; return { getTracks: () => [track], getAudioTracks: () => [track] } })
  Engine.available.mockImplementation(async () => Engine.here); vi.unstubAllGlobals(); vi.useRealTimers(); Reflect.deleteProperty(navigator, 'mediaDevices')
})

describe('asking by voice on the frozen screen', () => {
  it('puts what is said into the question through this Mac, and never sends before the user presses Ask', async () => {
    await asking()
    await hold()
    expect([said().includes('Listening'), recognize.mock.calls.length, check.mock.calls]).toEqual([true, 0, [['en-US']]])
    await speak(1)
    await letGo()
    expect(recognize.mock.calls[0]![0]).toBe('en-US')
    // The default question was selected, so the spoken words take its place in the field.
    expect([field().value, said().includes('The words are in the message.')]).toEqual(['how does it work', true])
    expect(api.askHome).not.toHaveBeenCalled()
    // The user's own press of Ask is what sends it.
    fireEvent.click(button('Ask'))
    await flush()
    expect(api.askHome).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ message: 'how does it work' }))
  })

  it('keeps the words in the field and sends nothing when the question is left by Escape after speaking', async () => {
    await asking()
    await hold(); await speak(1); await letGo()
    expect(field().value).toBe('how does it work')
    expect(api.askHome).not.toHaveBeenCalled()
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(close).not.toHaveBeenCalled()
    expect(document.querySelector('.screen-freeze')!.getAttribute('data-stage')).toBe('draw')
    expect(api.askHome).not.toHaveBeenCalled()
    fireEvent.keyDown(window, { key: 'Escape' })
    await flush()
    expect(close).toHaveBeenCalledOnce()
    expect(releaseFreeze).toHaveBeenCalledWith(FROZEN.id)
  })

  it('ends the microphone with Escape before it leaves the question', async () => {
    await asking()
    await hold()
    expect(said().includes('Listening')).toBe(true)
    fireEvent.keyDown(window, { key: 'Escape' })
    await flush()
    expect(said()).toContain('Cancelled. The message is as it was.')
    expect(recognize).not.toHaveBeenCalled()
    expect(document.querySelector('.screen-freeze')!.getAttribute('data-stage')).toBe('ask')
    expect(field().value).toBe('Explain the part that I marked.')
    expect(close).not.toHaveBeenCalled()
    // The next Escape leaves the question, as before.
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(document.querySelector('.screen-freeze')!.getAttribute('data-stage')).toBe('draw')
    expect(close).not.toHaveBeenCalled()
  })

  it('fails closed when speech recognition is denied, and offers its settings page', async () => {
    check.mockResolvedValue({ reason: 'authorizationDenied' })
    await asking()
    await hold(); await letGo()
    expect([ask.mock.calls.length, Engine.started, recognize.mock.calls.length]).toEqual([0, 0, 0])
    expect(said()).toContain('Speech recognition is switched off for Solum. Switch it on in System Settings, and try again.')
    expect(screen.getByRole('link', { name: 'Open System Settings' }).getAttribute('href')).toBe('x-apple.systempreferences:speech')
    expect(field().value).toBe('Explain the part that I marked.')
    expect(api.askHome).not.toHaveBeenCalled()
  })

  it('fails closed when the microphone is denied, or there is none', async () => {
    await asking()
    ask.mockRejectedValueOnce(Object.assign(new Error('no'), { name: 'NotAllowedError' }))
    await hold(); await letGo()
    expect(said()).toContain('Solum may not use the microphone.')
    expect(screen.getByRole('link', { name: 'Open System Settings' }).getAttribute('href')).toBe(MICROPHONE_SETTINGS)
    expect([field().value, askHome.mock.calls.length]).toEqual(['Explain the part that I marked.', 0])
    ask.mockRejectedValueOnce(Object.assign(new Error('none'), { name: 'NotFoundError' }))
    await hold(); await letGo()
    expect(said()).toContain('No microphone was found.')
    expect([field().value, askHome.mock.calls.length]).toEqual(['Explain the part that I marked.', 0])
  })

  it('hears nothing while Solum is incognito and says why, also when incognito begins while it listens', async () => {
    await asking(show({ incognito: true }))
    await hold()
    await flush()
    expect([check.mock.calls.length, Engine.started, said().includes('Solum is incognito, so it does not listen. Leave incognito and try again.')]).toEqual([0, 0, true])
    expect([field().value, askHome.mock.calls.length]).toEqual(['Explain the part that I marked.', 0])
    cleanup()
    // Listening ends when incognito begins.
    const page2 = show()
    await asking(page2)
    await hold()
    expect(said().includes('Listening')).toBe(true)
    page2.rerender(view({ incognito: true }))
    await flush()
    expect(recognize).not.toHaveBeenCalled()
    expect(said()).toContain('Solum is incognito, so it does not listen. Leave incognito and try again.')
    expect([field().value, askHome.mock.calls.length]).toEqual(['Explain the part that I marked.', 0])
  })

  it('never takes a recognition that may send the sound away without a yes, and offers no way in a window that cannot change the settings', async () => {
    const update = vi.spyOn(api, 'updateSettings')
    check.mockResolvedValue({ reason: 'onDeviceUnsupported' })
    await asking()
    await hold(); await letGo()
    expect([Engine.started, said().includes('This Mac cannot recognize this language by itself yet.'), said().includes('you have not allowed that')]).toEqual([0, true, true])
    expect(screen.queryByRole('button', { name: 'Allow it for voice input' })).toBeNull()
    expect(update).not.toHaveBeenCalled()
    cleanup()
    // Private mode of the workspace keeps an engine that leaves this computer out too.
    check.mockResolvedValue({ reason: 'onDeviceUnsupported' })
    await asking(show({ privateMode: true }))
    await hold(); await letGo()
    expect([Engine.started, said().includes('private mode is on')]).toEqual([0, true])
  })

  it('lets the system ask macOS for speech recognition only from the button, after a press', async () => {
    const permission = vi.mocked(requestSpeechPermission)
    permission.mockResolvedValueOnce('granted')
    check.mockResolvedValue({ reason: 'authorizationNotDetermined' })
    await asking()
    await hold(); await letGo()
    expect([permission.mock.calls.length, Engine.started, ask.mock.calls.length]).toEqual([0, 0, 0])
    expect(said()).toContain('macOS asks once whether Solum may recognize speech.')
    fireEvent.click(screen.getByRole('button', { name: 'Allow speech recognition' }))
    await flush()
    expect(permission).toHaveBeenCalledOnce()
    expect(said()).toContain('Solum may recognize speech on this Mac now. Hold the button and speak.')
  })

  it('has no microphone button where no speech can be recognized at all', async () => {
    vi.stubGlobal('SpeechRecognition', undefined)
    await asking(show({ speaksHere: false }))
    expect(screen.queryByRole('button', { name: 'Speak' })).toBeNull()
  })
})
