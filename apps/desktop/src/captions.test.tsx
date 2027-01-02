// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { DEFAULT_SOLUM_SETTINGS } from '../../../packages/core/src/settings/settings'
import type { SpeechFailure } from '../../../packages/core/src/meetings/meetingCompletion'
import type { TurnAnswer } from '../../../packages/core/src/captions/answer'
import type { Api, Bootstrap, SolumSettings, ToolCall, ToolStep } from './api'
import { nowPlaying } from './captions'
import { Captions } from './components/Captions'
import { initializeI18n } from './i18n'
import { microphone } from './microphone'
import { speech, type SpeechState } from './speech'
import { requestSpeechPermission } from './speechPermission'
import { WorkspaceApi } from './workspace'

vi.mock('./speechPermission', () => ({ requestSpeechPermission: vi.fn(), SPEECH_SETTINGS: 'x-apple.systempreferences:speech' }))

const models = [{ id: 'auto', name: 'Solum chooses', kind: 'builtin', available: true }, { id: 'claude', name: 'Claude', kind: 'cli', available: true }]
const checkSpoken = vi.fn(async (_: string): Promise<{ reason?: SpeechFailure }> => ({}))
const api = { checkSpoken, translateCaptions: vi.fn(async ({ lines }: { lines: string[]; before?: string[] }, _signal: AbortSignal) => ({ translations: lines.map((line): string | null => line.toUpperCase()), modelUsed: 'claude' })),
  answerTurn: vi.fn(async ({ lines }: { lines: string[]; before?: string[] }, _signal: AbortSignal) => ({ help: { answer: 'About ' + lines.at(-1), modelUsed: 'claude', withheld: [] as number[], rules: [] as number[] } as TurnAnswer } as { help: TurnAnswer; waiting?: undefined } | { waiting: ToolCall; tools: ToolStep[] })),
  mcpServers: vi.fn(async () => ({ servers: [] as object[], grants: { chat: 'c', meeting: 'm' } })), dropCall: vi.fn(async (_: string) => ({ dropped: true })),
  decideTurnCall: vi.fn(async (_: string, approved: boolean, _signal: AbortSignal) => ({ help: { answer: approved ? 'It flies on Friday' : 'Nobody knows', modelUsed: 'claude', withheld: [], rules: [],
    tools: [{ server: 'Birds', tool: 'look', input: { q: 'heron' }, outcome: approved ? 'answered' : 'declined', text: '' }] } })) }
const savePause = vi.fn(), save = vi.fn(async (_: Partial<SolumSettings['appearance']>) => {}), close = vi.fn(), openRecord = vi.fn()
const start = vi.spyOn(speech, 'start'), clear = vi.spyOn(speech, 'clear'), here = vi.spyOn(speech, 'staysHere')
let state: SpeechState, tell: () => void
const hear = (next: Partial<SpeechState>) => act(() => { state = { ...state, ...next }; tell() })
const show = async (look: Partial<SolumSettings['appearance']> = {}, more: { speaksHere?: true; incognito?: object; excludeApps?: string[] } = {}) => {
  const view = (look: Partial<SolumSettings['appearance']>, defaultModel = 'claude', asked = 0) => {
    const { excludeApps = DEFAULT_SOLUM_SETTINGS.privacy.excludeApps, ...rest } = more
    const data = { workspaceKey: 'key', models, ...rest, settings: { ...DEFAULT_SOLUM_SETTINGS, privacy: { ...DEFAULT_SOLUM_SETTINGS.privacy, excludeApps }, appearance: { ...DEFAULT_SOLUM_SETTINGS.appearance, ...look } } } as unknown as Bootstrap
    return <WorkspaceApi value={api as unknown as Api}><Captions data={data} defaultModel={defaultModel} asked={asked} save={save} savePause={savePause} close={close} openRecord={openRecord}/></WorkspaceApi>
  }
  const page = render(view(look))
  await act(async () => {})
  /** As after a refresh, when another window has changed the settings. */
  return { ...page, settings: async (look: Partial<SolumSettings['appearance']>, defaultModel?: string) => { page.rerender(view(look, defaultModel)); await act(async () => {}) },
    shortcut: (count: number) => page.rerender(view(look, undefined, count)) }
}
const button = (name: string) => screen.getByRole('button', { name }) as HTMLButtonElement
const box = () => screen.getByRole('region', { name: 'Live captions' })
const shown = () => [...box().querySelectorAll('.captions-lines p')].map(line => line.textContent)
const said = (...texts: string[]) => texts.map((text, id) => ({ id, text, from: 0, to: 0 }))
/** What is left of it when the oldest lines are forgotten. */
const later = (from: number, ...texts: string[]) => texts.map((text, index) => ({ id: from + index, text, from: 0, to: 0 }))

beforeEach(() => {
  act(() => initializeI18n().setPreference('en'))
  state = { step: 'off', session: 0, language: 'en-US', lines: [], interim: '', local: true }
  vi.spyOn(speech, 'supported').mockReturnValue(true); vi.spyOn(speech, 'get').mockImplementation(() => state)
  vi.spyOn(speech, 'watch').mockImplementation(listener => { tell = listener; return () => {} })
  start.mockReturnValue(undefined); clear.mockReturnValue(undefined); here.mockResolvedValue(false)
})
afterEach(() => { cleanup(); act(() => nowPlaying.set(undefined)); vi.clearAllMocks() })

it('listens only after a yes when the sound may leave this computer, and asks again the next time', async () => {
  await show({ captionSpoken: 'ko-KR' })
  expect([button('Listen').disabled, here.mock.calls]).toEqual([true, [['ko-KR']]])
  fireEvent.click(screen.getByRole('checkbox', { name: /Send the sound away for this/ })); fireEvent.click(button('Listen'))
  expect(start).toHaveBeenCalledExactlyOnceWith('key', 'ko-KR', false)
  cleanup(); expect(clear).toHaveBeenCalled()
  await show(); expect([button('Listen').disabled, start.mock.calls.length]).toEqual([true, 1])
  cleanup(); here.mockResolvedValue(true); await show()
  screen.getByText('The speech is recognized on this computer.'); fireEvent.click(button('Listen'))
  expect(start).toHaveBeenLastCalledWith('key', 'en-US', true)
})

it('says before a press that a recording has the microphone too, where it cannot be shared', async () => {
  here.mockResolvedValue(true)
  const recording = microphone.hold('recording', false, () => {})
  await show()
  expect(button('Listen').disabled).toBe(false); screen.getByText(/^A meeting is being recorded\. The speech recognition of this computer opens the microphone once more/)
  act(() => recording.release())
  expect([button('Listen').disabled, screen.queryByText(/^A meeting is being recorded/), start.mock.calls.length]).toEqual([false, null, 0])
})

it('listens with the helper of the Mac app where it can, beside a recording too, and says what helps where it cannot', async () => {
  const recording = microphone.hold('recording', false, () => {})
  await show({ captionSpoken: 'ko-KR' }, { speaksHere: true })
  screen.getByText(/^The speech is recognized on this Mac, and the words come after each short pause/)
  // One microphone for both, so there is nothing to warn of and nothing to allow.
  expect([screen.queryByText(/opens the microphone once more/), screen.queryByRole('checkbox', { name: /Send the sound away/ }), checkSpoken.mock.calls]).toEqual([null, null, [['ko-KR']]])
  fireEvent.click(button('Listen')); expect(start).toHaveBeenCalledExactlyOnceWith('key', 'ko-KR', true, expect.objectContaining({ takesTrack: true }))
  act(() => recording.release()); cleanup(); start.mockClear()

  // While it writes down a recording, what is said waits.
  checkSpoken.mockResolvedValueOnce({ reason: 'busy' }); await show({}, { speaksHere: true }); screen.getByText(/^This Mac is writing down a recording now/); expect(button('Listen').disabled).toBe(false); cleanup()
  // A language that it does not have, and incognito, which wants no file: only with a yes to the other way.
  checkSpoken.mockResolvedValueOnce({ reason: 'onDeviceUnsupported' }); await show({}, { speaksHere: true }); screen.getByText(/^This Mac cannot recognize this language/)
  expect(button('Listen').disabled).toBe(true); fireEvent.click(screen.getByRole('checkbox', { name: /Send the sound away/ })); fireEvent.click(button('Listen')); expect(start.mock.calls).toEqual([['key', 'en-US', false]]); cleanup()
  checkSpoken.mockClear(); await show({}, { speaksHere: true, incognito: { session: { id: 's', reads: true } } }); screen.getByText(/does not use it while it is incognito/); expect([button('Listen').disabled, checkSpoken.mock.calls.length]).toEqual([true, 0]); cleanup()

  checkSpoken.mockResolvedValueOnce({ reason: 'authorizationNotDetermined' }); await show({}, { speaksHere: true })
  expect([button('Listen').disabled, screen.queryByRole('checkbox', { name: /Send the sound away/ })]).toEqual([true, null])
  vi.mocked(requestSpeechPermission).mockResolvedValueOnce('granted'); await act(async () => { fireEvent.click(button('Allow speech recognition')) })
  expect(button('Listen').disabled).toBe(false); screen.getByText(/^The speech is recognized on this Mac, and/)
})

it('leaves what was said while an excluded app was in front out of answers and translations, by the list as it is now', async () => {
  vi.useFakeTimers(); let front: object | null = { id: 'us.zoom.xos', name: 'Zoom' }
  const invoke = vi.fn(async (command: string) => { if (command !== 'app_in_front') throw new Error(command); if (front) return front; throw new Error('Nobody knows') })
  vi.stubGlobal('__TAURI_INTERNALS__', { invoke })
  const wait = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })
  /** It took this long to say it, and comes at once. */
  const say = (ms: number, ...texts: string[]) => hear({ lines: [...state.lines, ...texts.map((text, index) => ({ id: state.lines.length + index, text, from: Date.now() - ms, to: Date.now() }))] })
  const note = 'Left out of answers and translations, because an app that you have excluded was in front', unknown = 'Left out of answers and translations, because Solum could not tell which app was in front'
  try {
    const page = await show({ captionTarget: 'ko-KR', captionLines: 6 }, { excludeApps: ['1Password'] }); await wait(1000); expect(invoke).not.toHaveBeenCalled()
    hear({ step: 'listening', session: 1 }); await vi.dynamicImportSettled(); await wait(1200); say(900, 'When do we ship?')
    // Nobody has looked since it was said, so it waits for that. Nothing is said about it, because that takes a moment only.
    expect([shown(), button('Answer').disabled]).toEqual([['When do we ship?'], true]); await wait(500); expect(button('Answer').disabled).toBe(false)
    front = { id: 'com.1password.1password', name: '1Password' }; await wait(1000); say(400, 'My code is blue', 'and seven')
    front = { id: 'us.zoom.xos', name: 'Zoom' }; await wait(500); say(300, 'Still about that'); await wait(1500); say(400, 'On Friday?'); await wait(500)
    // The app can still have been there when the line after it began.
    expect(shown()).toEqual(['When do we ship?', 'My code is blue' + note, 'and seven' + note, 'Still about that' + note, 'On Friday?'])
    await act(async () => { fireEvent.click(button('Answer')) })
    expect(api.answerTurn.mock.calls[0]![0]).toMatchObject({ lines: ['When do we ship?', 'My code is blue', 'and seven', 'Still about that', 'On Friday?'], apart: [1, 2, 3] })
    await act(async () => { fireEvent.click(button('Translate')) }); await wait(100)
    expect(api.translateCaptions.mock.calls.map(([ask]) => ask)).toMatchObject([{ lines: ['When do we ship?'], before: [], after: 'My code is blue' }, { lines: ['On Friday?'], before: ['When do we ship?', 'My code is blue', 'and seven', 'Still about that'], apart: [-1, -2, -3] }])
    fireEvent.click(button('Stop translating'))
    // A look that fails ends nothing: what is said meanwhile is left out, and what is said once it works again is not.
    front = null; await wait(1000); say(400, 'Who knows?'); await wait(500); expect([shown().at(-1), button('Answer').disabled]).toEqual(['Who knows?' + unknown, true])
    front = { id: 'us.zoom.xos', name: 'Zoom' }; await wait(1500); say(400, 'And who tests?'); await wait(500); expect([shown().at(-1), button('Answer').disabled]).toEqual(['And who tests?', false])
    screen.getByText(/What is said while an app that you have excluded is in front is left out, and so is what is said while Solum cannot tell/)
    // Nobody is asked any more once nobody listens.
    hear({ step: 'off', lines: [] }); await wait(100); invoke.mockClear(); await wait(3000); expect(invoke).not.toHaveBeenCalled()
    // Where it never works, everything stays here, and the screen says why.
    front = null; hear({ step: 'listening', session: 2 }); await wait(1000); say(500, 'Hello'); await wait(500); expect([shown(), button('Answer').disabled]).toEqual([['Hello' + unknown], true])
    // Without an excluded app nobody has to know it.
    page.unmount(); await show({}, { excludeApps: [] }); await wait(100); expect([shown(), button('Answer').disabled, screen.queryByText(/is in front is left out/)]).toEqual([['Hello'], false, null])
  } finally { cleanup(); vi.unstubAllGlobals(); vi.useRealTimers() }
})

it('translates only after a press, on this computer unless one chooses otherwise, and stops when it is closed', async () => {
  const page = await show({ captionTarget: 'ko-KR' })
  hear({ step: 'listening', lines: said('one', 'two', 'three'), interim: 'fo' })
  expect([shown(), api.translateCaptions.mock.calls.length]).toEqual([['two', 'three', 'fo'], 0])
  screen.getByText('Only a model on this computer gets what is said.')
  fireEvent.click(screen.getByRole('checkbox', { name: 'Only on this computer' }))
  screen.getByText(/^Claude gets every caption while it translates, and what was said last for every answer/)
  fireEvent.click(button('Translate'))
  await waitFor(() => expect(shown()).toEqual(['TWOtwo', 'THREEthree', 'fo']))
  expect(api.translateCaptions.mock.calls[0]![0]).toEqual({ lines: ['two', 'three'], before: ['one'], to: 'ko-KR', modelId: 'claude', onDevice: false })
  hear({ lines: later(1, 'two', 'three', 'four'), interim: '' })
  await waitFor(() => expect(shown()).toEqual(['THREEthree', 'FOURfour']))
  expect(api.translateCaptions.mock.calls.map(([{ lines }]) => lines)).toEqual([['two', 'three'], ['four']])
  expect(api.translateCaptions.mock.calls[1]![0].before).toEqual(['two', 'three'])
  api.translateCaptions.mockResolvedValueOnce({ translations: [null], modelUsed: 'claude' }); hear({ lines: later(2, 'three', 'four', 'the code') })
  await waitFor(() => expect(shown()).toEqual(['FOURfour', 'the codeNot sent, because of your excluded words']))
  hear({ lines: later(1, 'two', 'three', 'four') })
  // What was translated is not shown once that was stopped.
  fireEvent.click(button('Stop translating')); expect(shown()).toEqual(['three', 'four'])
  api.translateCaptions.mockImplementationOnce(() => new Promise(() => {}))
  fireEvent.click(button('Translate')); page.unmount()
  expect(api.translateCaptions.mock.calls.at(-1)![1].aborted).toBe(true)
})

it('says why nothing is translated any more', async () => {
  await show({ captionTarget: 'ko-KR' }); hear({ step: 'listening', lines: said('one') })
  vi.useFakeTimers()
  try {
    api.translateCaptions.mockRejectedValueOnce(new Error('Limit')).mockRejectedValueOnce(new Error('Limit'))
    fireEvent.click(button('Translate')); await act(() => vi.advanceTimersByTimeAsync(2000))
    expect(screen.getByRole('alert').textContent).toBe('Limit Try again')
    fireEvent.click(button('Try again')); await act(() => vi.advanceTimersByTimeAsync(0))
    expect([screen.queryByRole('alert'), shown()]).toEqual([null, ['ONEone']])
  } finally { vi.useRealTimers() }
})

it('follows a recording that is played, and translates what comes next', async () => {
  await show({ captionTarget: 'ko-KR', captionLines: 1 }); hear({ lines: said('from before') })
  act(() => nowPlaying.set({ key: 'm', title: 'Weekly', lines: ['a', 'b', 'c'], index: 1 }))
  expect([shown(), within(box()).getByRole('status').textContent]).toEqual([['b'], 'Weekly'])
  fireEvent.click(button('Translate')); await waitFor(() => expect(shown()).toEqual(['Bb']))
  expect(api.translateCaptions.mock.calls[0]![0].lines).toEqual(['b', 'c'])
  act(() => nowPlaying.set({ key: 'm', title: 'Weekly', lines: ['a', 'b', 'c'], index: 2 })); expect(shown()).toEqual(['Cc'])
})

it('can be moved with the keys and the mouse, but never out of the window', async () => {
  await show({ captionX: 97, captionY: 50 })
  const grip = button('Move the captions')
  fireEvent.keyDown(grip, { key: 'ArrowRight' }); expect(save).toHaveBeenLastCalledWith({ captionX: 100, captionY: 50 })
  await act(async () => {})
  vi.spyOn(box(), 'getBoundingClientRect').mockReturnValue({ left: 100, top: 100, width: 224, height: 168 } as DOMRect)
  // jsdom has no PointerEvent.
  const at = (type: string, clientX: number, clientY: number) => fireEvent(grip, new MouseEvent(type, { bubbles: true, clientX, clientY }))
  at('pointerdown', 110, 110); at('pointermove', 410, 310); at('pointermove', 9999, -50)
  expect([box().style.left, box().style.top]).toEqual(['100%', '0%'])
  at('pointermove', 410, 310); at('pointerup', 410, 310)
  expect(save).toHaveBeenLastCalledWith({ captionX: 50, captionY: 50 })
})

it('changes its look', async () => {
  await show()
  fireEvent.change(screen.getByRole('combobox', { name: 'Text size' }), { target: { value: '42' } })
  fireEvent.change(screen.getByRole('combobox', { name: 'Text color' }), { target: { value: 'black' } })
  expect(save.mock.calls).toEqual([[{ captionSize: 42 }], [{ captionColor: 'black' }]])
  const lines = box().querySelector<HTMLElement>('.captions-lines')!
  expect([lines.style.fontSize, lines.dataset.color]).toEqual(['42px', 'black'])
  fireEvent.click(button('Close')); expect(close).toHaveBeenCalled()
})

it('answers what was said last when it is asked to, and does not send that again', async () => {
  const page = await show()
  expect(button('Answer').disabled).toBe(true)
  hear({ step: 'listening', lines: said('Hello', 'When do we ship?') })
  expect(api.answerTurn).not.toHaveBeenCalled()
  fireEvent.click(button('Answer'))
  const answers = within(await screen.findByRole('region', { name: 'Answers' }))
  await answers.findByText('About When do we ship?')
  expect(api.answerTurn.mock.calls[0]![0]).toEqual({ lines: ['Hello', 'When do we ship?'], before: [], modelId: 'claude', onDevice: true })
  expect(button('Answer').disabled).toBe(true)
  hear({ lines: said('Hello', 'When do we ship?', 'And who tests?') })
  api.answerTurn.mockResolvedValueOnce({ help: { answer: 'Bob', modelUsed: 'claude', withheld: [0], rules: [] } })
  // The shortcut asks once each time.
  page.shortcut(1); page.shortcut(1)
  await answers.findByText('Bob')
  expect(api.answerTurn.mock.calls.slice(1).map(([ask]) => ask)).toEqual([{ lines: ['And who tests?'], before: ['Hello', 'When do we ship?'], modelId: 'claude', onDevice: true }])
  answers.getByText('Lines that were not sent because of your excluded words: 1.'); answers.getByText('Earlier answers')
})

it('gives records to a model, and lets it search, only for this session and this model', async () => {
  const records = () => screen.getByRole('checkbox', { name: 'Use my records and memory' }) as HTMLInputElement, web = () => screen.getByRole('checkbox', { name: 'Look it up on the web' }) as HTMLInputElement
  const view = await show()
  expect([records().disabled, web().disabled]).toEqual([true, true])
  hear({ step: 'listening', session: 1, lines: said('When does it fly?') })
  fireEvent.click(screen.getByRole('checkbox', { name: 'Only on this computer' }))
  fireEvent.click(records()); fireEvent.click(web())
  api.answerTurn.mockResolvedValueOnce({ help: { answer: 'Friday [1], far [3].', modelUsed: 'claude', withheld: [], rules: [], leftOut: 2, searched: ['heron flight', 'heron speed'], sources: [
    { number: 1, cited: true, kind: 'record', id: 'plan', title: 'Heron plan' }, { number: 2, cited: false, kind: 'memory', path: '02-ltm/heron.md', title: 'Heron page' },
    { number: 3, cited: true, kind: 'page', title: 'Birds', url: 'https://birds.example/heron' }] } })
  fireEvent.click(button('Answer'))
  const answers = within(await screen.findByRole('region', { name: 'Answers' }))
  await answers.findByText('Searched the web for: heron flight · heron speed')
  expect(api.answerTurn.mock.calls[0]![0]).toMatchObject({ records: true, web: true })
  answers.getByText('Also given, but not named in the answer: 1'); answers.getByText('Sources that were not sent because of your excluded words: 2.')
  expect([answers.getByRole('link', { name: 'Birds' }).getAttribute('href'), answers.getByRole('link', { name: 'Birds' }).getAttribute('rel')]).toEqual(['https://birds.example/heron', 'noreferrer'])
  fireEvent.click(answers.getByRole('button', { name: 'Heron plan' })); expect(openRecord).toHaveBeenCalledWith('plan')
  // Switching one off lets go of what is on its way with it.
  hear({ lines: said('When does it fly?', 'And why?') })
  api.answerTurn.mockImplementationOnce(() => new Promise<never>(() => {})); fireEvent.click(button('Answer')); fireEvent.click(records())
  expect([api.answerTurn.mock.calls.at(-1)![1].aborted, records().checked, web().checked]).toEqual([true, false, true])
  fireEvent.click(records())
  // Another session begins without them, and so does another way to choose the model. One on this computer cannot search.
  hear({ session: 2, lines: said('Hello') }); expect([records().checked, web().checked]).toEqual([false, false])
  fireEvent.click(web()); fireEvent.click(records())
  fireEvent.click(screen.getByRole('checkbox', { name: 'Only on this computer' }))
  expect([records().checked, web().checked, web().disabled]).toEqual([false, false, true])
  screen.getByText('Only Claude and Codex can search the web here.')
  // Coming back is not a yes, neither to the same way nor to the same model, and what was on its way does not come.
  const model = screen.getByRole('combobox', { name: 'Model for translations and answers' })
  const roundTrips = [() => { fireEvent.click(screen.getByRole('checkbox', { name: 'Only on this computer' })); fireEvent.click(screen.getByRole('checkbox', { name: 'Only on this computer' })) },
    () => { fireEvent.change(model, { target: { value: 'auto' } }); fireEvent.change(model, { target: { value: 'claude' } }) }]
  fireEvent.click(screen.getByRole('checkbox', { name: 'Only on this computer' })); fireEvent.change(model, { target: { value: 'claude' } })
  for (const goAndComeBack of roundTrips) {
    fireEvent.click(records()); fireEvent.click(web()); expect([records().checked, web().checked]).toEqual([true, true])
    api.answerTurn.mockImplementationOnce(() => new Promise<never>(() => {})); fireEvent.click(button('Answer'))
    const { aborted } = api.answerTurn.mock.calls.at(-1)![1]; goAndComeBack()
    expect([aborted, api.answerTurn.mock.calls.at(-1)![1].aborted, records().checked, web().checked]).toEqual([false, true, false, false])
    fireEvent.click(button('Answer')); await act(async () => {})
    const [asked] = api.answerTurn.mock.calls.at(-1)!
    expect(asked).toMatchObject({ modelId: 'claude', onDevice: false }); expect(['records' in asked, 'web' in asked]).toEqual([false, false])
    hear({ lines: [...state.lines, { id: state.lines.length, text: 'More', from: 0, to: 0 }] })
  }
  // An answer from a search that names no page says so.
  api.answerTurn.mockResolvedValueOnce({ help: { answer: 'Perhaps.', modelUsed: 'claude', withheld: [], rules: [], searched: ['heron'], sources: [] } })
  fireEvent.click(web()); fireEvent.click(button('Answer'))
  await screen.findByText('The search named no page, so check this answer yourself.')
  view.unmount()
})

it('looks for answers by itself only while that is on, once for each pause', async () => {
  await show(); vi.useFakeTimers()
  try {
    const pass = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms))
    hear({ step: 'listening', lines: said('One?') }); await pass(60_000); expect(api.answerTurn).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('checkbox', { name: 'Look for an answer after every pause' }))
    await pass(2000); hear({ interim: 'and' }); await pass(60_000); expect(api.answerTurn).not.toHaveBeenCalled()
    hear({ interim: '', lines: said('One?', 'and two?') }); await pass(2499); expect(api.answerTurn).not.toHaveBeenCalled()
    await pass(1); expect(api.answerTurn.mock.calls.map(([{ lines }]) => lines)).toEqual([['One?', 'and two?']])
    await pass(60_000); expect(api.answerTurn).toHaveBeenCalledTimes(1)
    // A failure turns it off, because every try can cost something.
    api.answerTurn.mockRejectedValueOnce(new Error('Limit'))
    hear({ lines: said('One?', 'and two?', 'three?') }); await pass(2500)
    expect([screen.getByRole('alert').textContent, (screen.getByRole('checkbox', { name: 'Look for an answer after every pause' }) as HTMLInputElement).checked]).toEqual(['Limit', false])
    hear({ lines: said('One?', 'and two?', 'three?', 'four?') }); await pass(60_000); expect(api.answerTurn).toHaveBeenCalledTimes(2)
  } finally { vi.useRealTimers() }
})

it('lets an answer go when somebody else would get it, when it is stopped and when it is closed', async () => {
  const never = () => new Promise<never>(() => {}), signal = () => api.answerTurn.mock.calls.at(-1)![1]
  const page = await show(); hear({ step: 'listening', lines: said('One?') })
  api.answerTurn.mockImplementationOnce(never); fireEvent.click(button('Answer')); screen.getByText('Looking for an answer…')
  fireEvent.click(screen.getByRole('checkbox', { name: 'Only on this computer' }))
  expect([signal().aborted, screen.queryByText('Looking for an answer…')]).toEqual([true, null])
  api.answerTurn.mockImplementationOnce(never); fireEvent.click(button('Answer')); expect(signal().aborted).toBe(false)
  fireEvent.click(button('Stop')); expect([signal().aborted, button('Answer').disabled]).toEqual([true, false])
  // Stop also ends the answers that come by themselves.
  const byItself = () => screen.getByRole('checkbox', { name: 'Look for an answer after every pause' }) as HTMLInputElement
  fireEvent.click(byItself()); api.answerTurn.mockImplementationOnce(never); fireEvent.click(button('Answer')); fireEvent.click(button('Stop'))
  expect([signal().aborted, byItself().checked]).toEqual([true, false])
  api.answerTurn.mockImplementationOnce(never); fireEvent.click(button('Answer')); page.unmount(); expect(signal().aborted).toBe(true)
})

it('ends the answers with the session of the microphone', async () => {
  await show(); const byItself = () => screen.getByRole('checkbox', { name: 'Look for an answer after every pause' }) as HTMLInputElement
  expect(byItself().disabled).toBe(true)
  hear({ step: 'listening', session: 1, lines: said('One?') }); fireEvent.click(byItself()); expect(byItself().checked).toBe(true)
  let answer = (_: unknown) => {}
  fireEvent.click(button('Answer')); await screen.findByText('About One?'); api.answerTurn.mockClear()
  fireEvent.click(byItself()); fireEvent.click(byItself()); hear({ lines: said('One?', 'Two?') })
  api.answerTurn.mockImplementationOnce(() => new Promise(resolve => { answer = resolve as typeof answer })); fireEvent.click(button('Answer'))
  hear({ step: 'off', lines: [] }); await act(async () => answer({ help: { answer: 'LATE', modelUsed: 'claude', withheld: [], rules: [] } }))
  expect([screen.queryByText('LATE'), screen.queryByRole('region', { name: 'Answers' })]).toEqual([null, null])
  expect([api.answerTurn.mock.calls[0]![1].aborted, byItself().checked, button('Answer').disabled]).toEqual([true, false, true])
  hear({ step: 'listening', session: 2, lines: said('One?') }); expect([byItself().checked, button('Answer').disabled]).toEqual([false, false])
})

it('asks for no answer by itself with a model that is another one by now', async () => {
  const page = await show(); vi.useFakeTimers()
  try {
    hear({ step: 'listening', session: 1, lines: said('One?') })
    fireEvent.click(screen.getByRole('checkbox', { name: 'Look for an answer after every pause' }))
    await page.settings({}, 'auto'); await act(() => vi.advanceTimersByTimeAsync(60_000))
    expect(api.answerTurn).not.toHaveBeenCalled()
  } finally { vi.useRealTimers() }
})

it('saves how long a pause is', async () => {
  await show(); fireEvent.change(screen.getByRole('combobox', { name: 'Length of a pause' }), { target: { value: '4000' } })
  expect(savePause).toHaveBeenCalledWith(4000)
})

it('needs another yes after every end, and in another language', async () => {
  await show()
  const allow = () => screen.getByRole('checkbox', { name: /Send the sound away for this/ }) as HTMLInputElement
  fireEvent.click(allow()); fireEvent.click(button('Listen'))
  hear({ step: 'listening', session: 1, lines: said('one'), local: false }); hear({ step: 'off', lines: [] })
  expect([allow().checked, button('Listen').disabled, shown()]).toEqual([false, true, ['What is said appears here.']])
  // What is known about one language says nothing about another one, also before the answer is here.
  let answer = (_: boolean) => {}
  here.mockResolvedValueOnce(true)
  fireEvent.click(allow()); fireEvent.change(screen.getByRole('combobox', { name: 'Spoken language' }), { target: { value: 'ko-KR' } })
  await act(async () => {}); expect([screen.queryByRole('checkbox', { name: /Send the sound away/ }), button('Listen').disabled]).toEqual([null, false])
  here.mockImplementationOnce(() => new Promise(resolve => { answer = resolve }))
  fireEvent.change(screen.getByRole('combobox', { name: 'Spoken language' }), { target: { value: 'ja-JP' } })
  expect(button('Listen').disabled).toBe(true)
  await act(async () => answer(false)); expect([allow().checked, button('Listen').disabled]).toEqual([false, true])
})

it('translates only what it was allowed for', async () => {
  await show({ captionTarget: 'ko-KR' })
  expect(button('Translate').disabled).toBe(true)
  const weekly = { key: 'm', title: 'Weekly', lines: ['a', 'b'], index: 0 }, sent = () => api.translateCaptions.mock.calls.map(([{ lines }]) => lines)
  hear({ step: 'listening', session: 1, lines: said('one') }); fireEvent.click(button('Translate')); await act(async () => {})
  // Neither the recording that is played now nor the next session of the microphone.
  act(() => nowPlaying.set(weekly)); await act(async () => {})
  expect([shown(), sent(), button('Translate').disabled]).toEqual([['a'], [['one']], false])
  act(() => nowPlaying.set(undefined)); hear({ lines: said('one', 'two') }); expect(shown()).toEqual(['one', 'two'])
  let signal: AbortSignal | undefined
  api.translateCaptions.mockImplementationOnce((_, given) => { signal = given; return new Promise(() => {}) })
  fireEvent.click(button('Translate')); hear({ lines: said('one', 'two', 'three') }); hear({ step: 'off', lines: [] })
  expect(signal!.aborted).toBe(true)
  hear({ step: 'listening', session: 2, lines: said('four') }); await act(async () => {})
  expect([shown(), sent()]).toEqual([['four'], [['one'], ['one', 'two']]])
  hear({ step: 'off', lines: [] })
  // A recording can pause and go on. Another one is another question.
  act(() => nowPlaying.set(weekly)); fireEvent.click(button('Translate')); await act(async () => {}); expect(shown()).toEqual(['Aa'])
  act(() => nowPlaying.set(undefined)); act(() => nowPlaying.set({ ...weekly, index: 1 })); expect(shown()).toEqual(['Aa', 'Bb'])
  act(() => nowPlaying.set({ key: 'n', title: 'Weekly', lines: ['c'], index: 0 })); await act(async () => {})
  expect([shown(), sent().slice(2)]).toEqual([['c'], [['a', 'b']]])
})

it('ends a translation when a setting that it was allowed with changes elsewhere', async () => {
  for (const [look, model] of [[{ captionTarget: 'ja-JP' }], [{ captionTarget: '' }], [{ captionTarget: 'ko-KR' }, 'auto']] as const) {
    const page = await show({ captionTarget: 'ko-KR' }); api.translateCaptions.mockClear()
    hear({ step: 'listening', session: 1, lines: said('one') })
    let signal: AbortSignal | undefined
    api.translateCaptions.mockImplementationOnce((_, given) => { signal = given; return new Promise(() => {}) })
    fireEvent.click(button('Translate')); hear({ lines: said('one', 'two') })
    await page.settings(look, model)
    expect([signal!.aborted, screen.queryByRole('button', { name: 'Stop translating' })]).toEqual([true, null])
    hear({ lines: said('one', 'two', 'three') }); await act(async () => {})
    expect([shown(), api.translateCaptions.mock.calls.length]).toEqual([['two', 'three'], 1])
    cleanup(); state = { ...state, step: 'off', lines: [] }
  }
})

it('stops listening when another language is spoken now', async () => {
  const stop = vi.spyOn(speech, 'stop').mockReturnValue(undefined)
  const page = await show(); hear({ step: 'listening', session: 1, lines: said('one') })
  await page.settings({ captionSize: 42 }); expect(stop).not.toHaveBeenCalled()
  await page.settings({ captionSpoken: 'ja-JP' }); expect(stop).toHaveBeenCalled()
  stop.mockRestore()
})

it('says that several models can get the captions when Solum chooses', async () => {
  await show({ captionTarget: 'ko-KR' }); hear({ step: 'listening', lines: said('one') })
  fireEvent.click(screen.getByRole('checkbox', { name: 'Only on this computer' }))
  fireEvent.change(screen.getByRole('combobox', { name: 'Model for translations and answers' }), { target: { value: 'auto' } })
  screen.getByText(/more than one model can get them/)
})

it('has the words before the first line on the screen looked at, also after a jump in a recording', async () => {
  const lines = ['The verification', 'code is', '482913', 'ok', 'fine', 'bye', 'a', 'b', 'c', 'd', 'e']
  await show({ captionTarget: 'ko-KR', captionLines: 1 })
  hear({ step: 'listening', session: 1, lines: said(...lines.slice(0, 3)) })
  fireEvent.click(button('Translate')); await act(async () => {})
  expect(api.translateCaptions.mock.calls.map(([ask]) => ask)).toMatchObject([{ lines: ['482913'], before: ['The verification', 'code is'] }])
  fireEvent.click(button('Stop translating')); api.translateCaptions.mockClear()
  act(() => nowPlaying.set({ key: 'm', title: 'Weekly', lines, index: 9 }))
  fireEvent.click(button('Translate')); await act(async () => {})
  act(() => nowPlaying.set({ key: 'm', title: 'Weekly', lines, index: 2 })); await act(async () => {})
  expect(api.translateCaptions.mock.calls.map(([ask]) => ask)).toMatchObject([
    { lines: ['d', 'e'], before: ['b', 'c'] }, { lines: ['482913', 'ok', 'fine', 'bye', 'a', 'b', 'c'], before: ['The verification', 'code is'], after: 'd' }])
})

it('asks again before it translates a recording that was edited, and sends nothing that waited', async () => {
  const release: (() => void)[] = []
  const hold = () => api.translateCaptions.mockImplementationOnce(({ lines }) => new Promise(resolve => { release.push(() => resolve({ translations: lines, modelUsed: 'claude' })) }))
  const play = async (lines: string[] | undefined, index: number) => { act(() => nowPlaying.set(lines && { key: 'm', title: 'Weekly', lines, index })); await act(async () => {}) }
  const sent = () => api.translateCaptions.mock.calls.flatMap(([{ lines }]) => lines)
  const first = ['one', 'two', ...Array.from({ length: 8 }, (_, i) => 'n' + i), 'the token', 'end'], edited = first.with(9, 'verification code')
  await show({ captionTarget: 'ko-KR', captionLines: 1 })
  await play(first, 0); hold(); fireEvent.click(button('Translate')); await act(async () => {})
  // It waits behind the first request, with what was before it then.
  await play(first, 10); await play(edited, 10)
  await act(async () => release[0]!())
  expect([sent().includes('the token'), button('Translate').disabled]).toEqual([false, false])
  // The same when it is edited during a pause.
  api.translateCaptions.mockClear(); hold(); await play(first, 0); fireEvent.click(button('Translate')); await act(async () => {})
  await play(first, 10); await play(undefined, 0)
  await act(async () => release[1]!())
  expect(sent()).not.toContain('the token')
  // Nothing was edited, so it goes on.
  await play(first, 10)
  expect([sent().includes('the token'), screen.queryByRole('button', { name: 'Translate' })]).toEqual([true, null])
  await play(undefined, 0); await play(edited, 10); button('Translate')
})

it('lets a model use tools only while that is on, and shows each call that needs a yes', async () => {
  const tools = () => screen.getByRole('checkbox', { name: 'Use my tools' }) as HTMLInputElement, look = (mode: string, readOnly = true, meeting = 'm1') => ({ servers: [{ name: 'Birds', enabled: true, tools: [{ name: 'look', mode, readOnly }] }], grants: { chat: 'c', meeting } })
  const waiting = { id: 'c1', server: { id: 'b', name: 'Birds' }, tool: 'look', readOnly: true, input: { q: 'heron' } }, waits = () => api.answerTurn.mockResolvedValueOnce({ waiting, tools: [] })
  const again = async () => { fireEvent.click(button('Options')); fireEvent.click(button('Options')); await act(async () => {}) }
  // One that changes something is none for a meeting.
  api.mcpServers.mockResolvedValue(look('ask', false))
  await show()
  hear({ step: 'listening', session: 1, lines: said('When does the heron fly?') })
  fireEvent.click(screen.getByRole('checkbox', { name: 'Only on this computer' }))
  expect(tools().disabled).toBe(true); screen.getByText('Switch a tool that changes nothing on under Connections first.')
  api.mcpServers.mockResolvedValue(look('ask')); await again()
  fireEvent.click(tools()); waits(); fireEvent.click(button('Answer'))
  const question = within(await screen.findByRole('group', { name: 'Allow this call?' }))
  question.getByText('Claude wants to use look of Birds. It gets exactly this:'); question.getByText(/"q": "heron"/)
  expect([api.answerTurn.mock.calls[0]![0], api.decideTurnCall.mock.calls.length]).toEqual([expect.objectContaining({ tools: true, toolsGrant: 'm1' }), 0])
  fireEvent.click(question.getByRole('button', { name: 'Allow once' }))
  await screen.findByText('It flies on Friday'); screen.getByText('Tools used (1)')
  expect(api.decideTurnCall.mock.calls.map(([id, approved]) => [id, approved])).toEqual([['c1', true]])

  // What waits is let go by a stop, the end of the switch, another model and the end of the listening. None of them is a yes or a no.
  const model = screen.getByRole('combobox', { name: 'Model for translations and answers' }), ends = [() => fireEvent.click(button('Stop')), () => fireEvent.click(tools()),
    () => { fireEvent.change(model, { target: { value: 'auto' } }); fireEvent.change(model, { target: { value: 'claude' } }) }, () => hear({ step: 'off' })]
  for (const [index, end] of ends.entries()) {
    if (!tools().checked) fireEvent.click(tools())
    hear({ lines: [...state.lines, { id: index + 1, text: 'And then?', from: 0, to: 0 }] })
    waits(); fireEvent.click(button('Answer')); await screen.findByRole('group', { name: 'Allow this call?' })
    end(); await act(async () => {})
    expect([screen.queryByRole('group', { name: 'Allow this call?' }), api.dropCall.mock.calls.length, api.decideTurnCall.mock.calls.length]).toEqual([null, index + 1, 1])
  }
  expect(tools().checked).toBe(false)

  // When no tool is left, one that comes back is no new yes.
  hear({ step: 'listening', session: 2, lines: said('Hello') }); fireEvent.click(tools()); expect(tools().checked).toBe(true)
  api.mcpServers.mockResolvedValue(look('off')); await again(); expect(tools().checked).toBe(false)
  api.mcpServers.mockResolvedValue(look('free', true, 'm2')); await again(); expect([tools().checked, tools().disabled]).toEqual([false, false])
  // Neither are other ones in place of these, which are shown by their names.
  fireEvent.click(tools()); screen.getByText('Birds: look')
  api.mcpServers.mockResolvedValue(look('free', true, 'm3')); await again(); expect(tools().checked).toBe(false)
  // Another window has changed them. solumd refuses, and the app looks again.
  fireEvent.click(tools()); api.mcpServers.mockResolvedValue(look('free', true, 'm4'))
  api.answerTurn.mockRejectedValueOnce(new Error('Your tools have changed')); fireEvent.click(button('Answer'))
  await screen.findByText('Your tools have changed'); await waitFor(() => expect(tools().checked).toBe(false))
  fireEvent.click(tools()); hear({ lines: [...state.lines, { id: 1, text: 'And now?', from: 0, to: 0 }] }); fireEvent.click(button('Answer')); await act(async () => {})
  expect(api.answerTurn.mock.calls.at(-1)![0]).toMatchObject({ toolsGrant: 'm4' })
  // Allowed for good from the question. The answer comes all the same, and only then the tools count as other ones.
  api.decideTurnCall.mockClear(); hear({ step: 'listening', session: 9, lines: said('When does the heron fly?') }); fireEvent.click(tools()); waits(); fireEvent.click(button('Answer')); await screen.findByRole('group', { name: 'Allow this call?' })
  api.mcpServers.mockResolvedValue(look('free', true, 'm5')); fireEvent.click(button('Always allow this tool…')); fireEvent.click(button('Allow it always'))
  await waitFor(() => expect(tools().checked).toBe(false)); expect(api.decideTurnCall.mock.calls).toEqual([['c1', true, expect.any(AbortSignal), { warned: false }]]); screen.getAllByText('It flies on Friday')
})
