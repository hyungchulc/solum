// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import axe from 'axe-core'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { SpeechFailure } from '../../../packages/core/src/meetings/meetingCompletion'
import { DEFAULT_SOLUM_SETTINGS } from '../../../packages/core/src/settings/settings'
import { api, showWorkspace, type Bootstrap, type SolumSettings, type SpokenWords } from './api'
import { HomeView } from './components/HomeView'
import { WhereVoiceRuns } from './components/VoiceInput'
import { mockHome } from './homeTestFixture'
import { initializeI18n } from './i18n'
import { macSpeech } from './macSpeech'
import { microphone } from './microphone'
import { MICROPHONE_SETTINGS } from './microphonePermission'
import { voiceSpeech } from './speech'
import { requestSpeechPermission } from './speechPermission'
import { LONGEST_MS } from './voice'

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
class Node { port = { postMessage: () => {}, onmessage: null as ((event: { data: Float32Array }) => void) | null }; constructor() { give.push(data => this.port.onmessage?.({ data })) } }

const pass = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms))
const speak = (seconds = 1, loud = 0.5) => act(async () => give.forEach(one => one(new Float32Array(16_000 * seconds).fill(loud))))
const field = () => screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Message Solum' })
const button = () => screen.getByRole<HTMLButtonElement>('button', { name: 'Speak' })
const said = () => screen.getAllByRole('status').map(({ textContent }) => textContent).join(' ')
const hold = async () => { fireEvent.pointerDown(button()); await pass(500) }
const letGo = async () => { fireEvent.pointerUp(button()); fireEvent.click(button(), { detail: 1 }); await pass(0) }

type Patch = { [S in keyof SolumSettings]?: Partial<SolumSettings[S]> }
const incognito = { incognito: { session: { id: 's', since: 'x', reads: true }, chats: [], holds: {}, mark: '' } }
let daemon: ReturnType<typeof mockHome>
const check = vi.fn<(language: string) => Promise<{ reason?: SpeechFailure; languages?: string[] }>>(), recognize = vi.fn<(language: string, wavBase64: string, signal: AbortSignal) => Promise<SpokenWords>>()
/** An answer that waits until the test gives it. */
const later = () => { let answer!: (words: SpokenWords) => void; recognize.mockImplementationOnce(() => new Promise(resolve => { answer = resolve })); return (words: SpokenWords) => act(async () => answer(words)) }
const dataOf = (patch: Patch = {}, more: object = {}) => ({ settings: Object.fromEntries(Object.entries(DEFAULT_SOLUM_SETTINGS).map(([name, section]) => [name, { ...section, ...patch[name as keyof Patch] }])), speaksHere: true, workspaceKey: 'key', workspaceDir: '/w', models: [{ id: 'claude', name: 'Claude', kind: 'cli', available: true, note: '' }], evaluatedDashboards: [], records: [], savedViews: [], memoryStatuses: [], ...more }) as unknown as Bootstrap
async function home(patch: Patch = {}, more: object = {}) {
  const view = (more: object) => <HomeView data={dataOf(patch, more)} refresh={async () => {}} visible picked="" defaultModel="claude" selectModel={() => {}}/>
  const page = render(view(more)); await pass(0)
  return { show: async (more: object) => { page.rerender(view(more)); await pass(0) } }
}

beforeEach(() => {
  vi.useFakeTimers(); vi.stubGlobal('SpeechRecognition', Engine); vi.stubGlobal('AudioContext', Context); vi.stubGlobal('AudioWorkletNode', Node)
  Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getUserMedia: ask } })
  Engine.started = 0; Engine.here = 'unavailable'; give = []; showWorkspace('key'); act(() => initializeI18n().setPreference('en'))
  daemon = mockHome('key'); check.mockResolvedValue({}); recognize.mockResolvedValue({ lines: ['see you', 'at three'], gaps: 0 })
  vi.spyOn(api, 'mcpServers').mockResolvedValue({ servers: [], grants: {} } as never); vi.spyOn(api, 'incognito').mockResolvedValue({ incognito: {} } as never)
  vi.spyOn(api, 'checkSpoken').mockImplementation(check); vi.spyOn(api, 'recognizeSpoken').mockImplementation(recognize)
})
afterEach(() => {
  cleanup(); showWorkspace(undefined)
  expect([microphone.used(), macSpeech.get().step, voiceSpeech.get().step]).toEqual([false, 'off', 'off'])
  vi.restoreAllMocks(); vi.resetAllMocks(); ask.mockImplementation(async () => { track = { stop: vi.fn(), onended: null }; return { getTracks: () => [track], getAudioTracks: () => [track] } })
  Engine.available.mockImplementation(async () => Engine.here); vi.unstubAllGlobals(); vi.useRealTimers(); Reflect.deleteProperty(navigator, 'mediaDevices')
})

it('gives the sound to this Mac once the button is let go of, and puts the words into the message', async () => {
  await home(); fireEvent.change(field(), { target: { value: 'Then ' } })
  const answer = later(); await hold(); await speak(2)
  expect([said().includes('Listening'), recognize.mock.calls.length, check.mock.calls]).toEqual([true, 0, [['auto']]])
  await letGo()
  // The microphone is closed before anything is recognized.
  expect([microphone.used(), track.stop.mock.calls.length, said().includes('Turning it into text…'), field().value]).toEqual([false, 1, true, 'Then '])
  const [language, sound] = recognize.mock.calls[0]!, bytes = Uint8Array.from(atob(sound), one => one.charCodeAt(0)), view = new DataView(bytes.buffer)
  expect([language, bytes.length, new TextDecoder().decode(bytes.slice(0, 4)), view.getUint32(24, true), view.getUint32(40, true), view.getInt16(1000, true)]).toEqual(['auto', 44 + 64_000, 'RIFF', 16_000, 64_000, 0x4000])
  await answer({ lines: ['see you', 'at three'], gaps: 0 })
  expect([field().value, said().includes('The words are in the message.'), Engine.started, daemon.ask.mock.calls.length]).toEqual(['Then see you at three', true, 0, 0])
})

it('makes exactly the header that solumd asks for', async () => {
  // Only here, because the core needs Node and the app has none.
  const { wavHeader } = await vi.importActual<{ wavHeader: (bytes: number) => Uint8Array }>('../../../packages/core/src/meetings/recordings')
  await home(); await hold(); await speak(); await letGo()
  expect(atob(recognize.mock.calls[0]![1]).slice(0, 44)).toBe(String.fromCharCode(...wavHeader(32_000)))
})

it('drops everything after Escape, while it listens and while it is recognized', async () => {
  await home(); fireEvent.change(field(), { target: { value: 'as it was' } })
  await hold(); await speak(); fireEvent.keyDown(field(), { key: 'Escape' }); await letGo()
  expect([recognize.mock.calls.length, microphone.used(), said().includes('Cancelled. The message is as it was.')]).toEqual([0, false, true])
  const answer = later(); await hold(); await speak(); await letGo()
  const signal = recognize.mock.calls[0]![2]; expect(signal.aborted).toBe(false)
  fireEvent.keyDown(document.body, { key: 'Escape' }); expect(signal.aborted).toBe(true)
  await answer({ lines: ['late'], gaps: 0 }); expect([field().value, said().includes('Cancelled.')]).toEqual(['as it was', true])
})

it.each([['another workspace', async () => { act(() => showWorkspace('other')) }], ['incognito', (page: Awaited<ReturnType<typeof home>>) => page.show(incognito)]])('drops what is being recognized when %s begins', async (_, begin) => {
  const page = await home(), answer = later(); await hold(); await speak(); await letGo(); await begin(page); await pass(0)
  expect(recognize.mock.calls[0]![2].aborted).toBe(true); await answer({ lines: ['for the first'], gaps: 0 }); expect(field().value).toBe('')
})

it('ends after two minutes, with no more sound than solumd takes, and never sends that', async () => {
  await home({ general: { voiceSendOnRelease: true } }); await hold(); await speak(119); await speak(3); await pass(LONGEST_MS)
  expect([atob(recognize.mock.calls[0]![1]).length, field().value, daemon.ask.mock.calls.length, said().includes('two minutes at most')]).toEqual([44 + 120 * 32_000, 'see you at three', 0, true])
  await letGo()
})

it('sends what was let go of only when all of it is there and nothing was written meanwhile', async () => {
  await home({ general: { voiceSendOnRelease: true } })
  let answer = later(); await hold(); await speak(); await letGo(); await answer({ lines: ['half of it'], gaps: 1 }); await pass(500)
  expect([field().value, daemon.ask.mock.calls.length, said().includes('A part of what you said is missing')]).toEqual(['half of it', 0, true])
  answer = later(); await hold(); await speak(); await letGo(); fireEvent.change(field(), { target: { value: 'half of it, but' } }); fireEvent.click(button(), { detail: 0 }); await answer({ lines: ['more'], gaps: 0 }); await pass(500)
  expect([field().value, daemon.ask.mock.calls.length]).toEqual(['half of it, but more', 0])
  await hold(); await speak(); await letGo(); await pass(500)
  expect(daemon.ask.mock.calls.map(([{ message }]) => message)).toEqual(['half of it, but more see you at three'])
})

it('gives only silence to nobody, and says when the sound could not be turned into text', async () => {
  await home(); await hold(); await speak(1, 0); await letGo()
  expect([recognize.mock.calls.length, said().includes('Nothing was heard')]).toEqual([0, true])
  for (const [answer, note] of [[{ reason: 'recognitionFailed' }, 'could not be turned into text'], [{ reason: 'timedOut' }, 'could not be turned into text'], [{ reason: 'busy' }, 'is writing down a recording now'], [{ reason: 'authorizationDenied' }, 'switched off for Solum']] as const) {
    recognize.mockResolvedValueOnce(answer); await hold(); await speak(); await letGo(); expect([answer, said().includes(note)]).toEqual([answer, true])
  }
  recognize.mockRejectedValueOnce(new Error('gone')); await hold(); await speak(); await letGo()
  expect([said().includes('could not be turned into text'), field().value, Engine.started]).toEqual([true, '', 0])
})

it('keeps what was said until the microphone was gone, and says when there is none', async () => {
  await home({ general: { voiceSendOnRelease: true } }); await hold(); await speak()
  ask.mockRejectedValueOnce(Object.assign(new Error('no'), { name: 'NotAllowedError' })); await act(async () => track.onended!()); await pass(500)
  expect([field().value, said().includes('The microphone is gone'), daemon.ask.mock.calls.length]).toEqual(['see you at three', true, 0]); await letGo()
  ask.mockRejectedValueOnce(Object.assign(new Error('no'), { name: 'NotAllowedError' })); await hold(); await letGo(); expect(said()).toContain('Solum may not use the microphone.')
  expect(screen.getByRole('link', { name: 'Open System Settings' }).getAttribute('href')).toBe(MICROPHONE_SETTINGS)
  expect(said()).not.toContain('speech recognition')
})

it('goes on with the next microphone, and does not send the message by itself after that', async () => {
  await home({ general: { voiceSendOnRelease: true } }); await hold(); await speak(); await act(async () => track.onended!()); await pass(500); expect(said()).toContain('Listening')
  await speak(); await letGo(); expect([field().value, said().includes('A part of what you said is missing'), daemon.ask.mock.calls.length, ask.mock.calls.length]).toEqual(['see you at three', true, 0, 2])
})

it('sends the message when the first microphone never gave a sound, because nothing of it is missing', async () => {
  await home({ general: { voiceSendOnRelease: true } }); await hold(); await speak(1, 0); await act(async () => track.onended!()); await pass(1000); expect([said().includes('Listening'), ask.mock.calls.length]).toEqual([true, 2])
  await speak(); await letGo(); expect([said().includes('A part of what you said is missing'), daemon.ask.mock.calls.map(([{ message }]) => message)]).toEqual([false, ['see you at three']])
})

it('says so when nothing but zeros came, and nothing when it was only quiet', async () => {
  await home(); await hold(); await speak(2, 0.001); await letGo(); expect(said()).not.toContain('No sound came')
  await hold(); await speak(2, 0); await letGo(); expect([said().includes('No sound came from the microphone of your computer.'), recognize.mock.calls.length]).toEqual([true, 0])
})

it('never goes over to a recognition that may send the sound away without a word', async () => {
  const update = vi.spyOn(api, 'updateSettings').mockResolvedValue({ settings: DEFAULT_SOLUM_SETTINGS }), why = 'This Mac cannot recognize this language by itself yet.'
  check.mockResolvedValue({ reason: 'onDeviceUnsupported' })
  await home(); await hold(); await letGo()
  expect([Engine.started, said().includes(why), said().includes('you have not allowed that'), ask.mock.calls.length]).toEqual([0, true, true, 0])
  fireEvent.click(screen.getByRole('button', { name: 'Allow it for voice input' })); await pass(0); expect(update).toHaveBeenCalledWith({ general: { voiceElsewhere: true } })
  cleanup(); await home({ general: { voiceElsewhere: true }, privacy: { privateMode: true } }); await hold(); await letGo(); expect([Engine.started, said().includes(why), said().includes('private mode is on')]).toEqual([0, true, true])
  // Allowed, it listens, and says where the sound goes and why.
  cleanup(); await home({ general: { voiceElsewhere: true } }); await hold()
  expect([Engine.started, said().includes(why), said().includes('It may send the sound to its maker, such as Apple or Google, as you have allowed.')]).toEqual([1, true, true]); await letGo()
  // An engine that keeps it here needs no yes.
  Engine.here = 'available'; cleanup(); await home(); await hold(); expect([Engine.started, said().includes(why)]).toEqual([2, false]); await letGo()
})

it('lets macOS ask only after a press for that, and offers nothing else while macOS does not allow it', async () => {
  const permission = vi.mocked(requestSpeechPermission); check.mockResolvedValue({ reason: 'authorizationNotDetermined' })
  await home({ general: { voiceElsewhere: true } }); await hold(); await letGo()
  expect([permission.mock.calls.length, Engine.started, said().includes('macOS asks once whether Solum may recognize speech.')]).toEqual([0, 0, true])
  const allow = () => screen.getByRole('button', { name: 'Allow speech recognition' })
  permission.mockResolvedValueOnce('prompt'); fireEvent.click(allow()); await pass(0); screen.getByText('macOS has no answer yet. Try again.')
  permission.mockResolvedValueOnce('granted'); fireEvent.click(allow()); await pass(0); expect(said()).toContain('Solum may recognize speech on this Mac now.')
  await hold(); await letGo(); permission.mockResolvedValueOnce('denied'); fireEvent.click(allow()); await pass(0)
  expect([said().includes('Speech recognition is switched off for Solum.'), screen.getByRole('link', { name: 'Open System Settings' }).getAttribute('href')]).toEqual([true, 'x-apple.systempreferences:speech'])
  vi.useRealTimers(); const { violations } = await axe.run(document.querySelector('.composer')!, { rules: { 'color-contrast': { enabled: false } } }); expect(violations).toEqual([])
  expect(Engine.started).toBe(0)
})

it('names speech recognition alone when only that is refused, and opens its own settings page', async () => {
  check.mockResolvedValue({ reason: 'authorizationDenied' })
  await home({ general: { voiceElsewhere: true } }); await hold(); await letGo()
  expect([ask.mock.calls.length, Engine.started, said().includes('Speech recognition is switched off for Solum. Switch it on in System Settings, and try again.'), said().includes('Solum may not use the microphone'), screen.getByRole('link', { name: 'Open System Settings' }).getAttribute('href')])
    .toEqual([0, 0, true, false, 'x-apple.systempreferences:speech'])
})

it('does not use the file of the helper in incognito, and says so', async () => {
  await home({}, incognito); await hold(); await letGo()
  expect([check.mock.calls.length, recognize.mock.calls.length, Engine.started, said().includes('needs the sound in a file for a moment')]).toEqual([0, 0, 0, true])
})

it('has one microphone with a recording, and warns about none', async () => {
  await home(); const recording = microphone.hold('recording', false, () => {}); await act(async () => { await recording.stream() })
  await hold(); await speak(); expect([ask.mock.calls.length, screen.queryByText(/^A meeting is being recorded\./), button().title.includes('A meeting')]).toEqual([1, null, false])
  await letGo(); expect([microphone.used(), track.stop.mock.calls.length, field().value]).toEqual([true, 0, 'see you at three']); act(() => recording.release())
})

it('is there without any recognition of the window, and asks this Mac nothing where the helper is not', async () => {
  vi.stubGlobal('SpeechRecognition', undefined); await home(); await hold(); await speak(); await letGo(); expect(field().value).toBe('see you at three')
  cleanup(); check.mockClear(); vi.stubGlobal('SpeechRecognition', Engine); await home({}, { speaksHere: false }); await hold(); await letGo()
  expect([check.mock.calls.length, said().includes('Solum did not listen. The speech recognition of this app may send')]).toEqual([0, true])
})

it('listens only for the language that was picked', async () => {
  await home({ general: { voiceLanguage: 'ja-JP' } }); await hold(); await speak(2); await letGo()
  expect([check.mock.calls, recognize.mock.calls[0]![0]]).toEqual([[['ja-JP']], 'ja-JP'])
})

it('says in the settings who would recognize the next message, and looks again when the user comes back', async () => {
  const line = async (more: object = {}) => { cleanup(); render(<WhereVoiceRuns data={dataOf({}, more)} language="ko-KR"/>); await pass(0); return said() }
  expect(await line()).toBe('The speech is recognized on this Mac once you let go. The sound is sent nowhere, and is removed right after.')
  check.mockResolvedValue({ languages: ['en-US', 'ko-KR'] }); expect(await line()).toMatch(/removed right after\. It listens for American English and Korean \(South Korea\)\.$/)
  expect(await line({ settings: dataOf({ general: { voiceLanguage: 'ko-KR' } }).settings })).toMatch(/removed right after\.$/)
  // whisper.cpp knows nearly all of them, so there is nothing to list.
  check.mockResolvedValue({ languages: ['auto'] }); expect(await line()).toMatch(/removed right after\.$/)
  check.mockResolvedValue({ reason: 'authorizationDenied' }); expect(await line()).toBe('Speech recognition is switched off for Solum. Switch it on in System Settings, and try again.')
  check.mockResolvedValue({}); act(() => { window.dispatchEvent(new Event('focus')) }); await pass(0); expect(said()).toContain('recognized on this Mac')
  check.mockResolvedValue({ reason: 'onDeviceUnsupported' }); expect(await line()).toMatch(/^This Mac cannot recognize this language by itself yet\..* may send it to its maker, such as Apple or Google\.$/)
  expect(await line(incognito)).toMatch(/^The speech recognition of this Mac needs the sound in a file.* may send it to its maker/)
})
