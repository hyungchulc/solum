// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import axe from 'axe-core'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_SOLUM_SETTINGS } from '../../../packages/core/src/settings/settings'
import { api, showWorkspace, type Bootstrap, type SolumSettings } from './api'
import { HomeView } from './components/HomeView'
import { speakSoon, WhereVoiceRuns } from './components/VoiceInput'
import { mockHome } from './homeTestFixture'
import { initializeI18n } from './i18n'
import { microphone } from './microphone'
import { speech, voiceSpeech } from './speech'
import { LONGEST_MS } from './voice'

/** A recognition that hears only what a test says. No test has a real one, or a microphone. */
class Engine {
  static made: Engine[] = []
  static here = 'available'
  static available = vi.fn(async () => Engine.here)
  lang = ''; processLocally = false
  onstart: (() => void) | null = null; onend: (() => void) | null = null
  onresult: ((event: unknown) => void) | null = null; onerror: ((event: { error: string }) => void) | null = null
  start = vi.fn(); abort = vi.fn(); stop = vi.fn()
  constructor() { Engine.made.push(this) }
}
/** The ones that were started. One is also made only to look at it. */
const started = () => Engine.made.filter(({ start }) => start.mock.calls.length)
const newest = () => started().at(-1)!
const pass = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms))
const say = (...said: [text: string, final: boolean][]) => act(() => newest().onresult!({ resultIndex: 0, results: said.map(([transcript, isFinal]) => Object.assign([{ transcript }], { isFinal })) }))
const field = () => screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Message Solum' })
const button = () => screen.getByRole<HTMLButtonElement>('button', { name: 'Speak' })
const said = () => screen.getAllByRole('status').map(({ textContent }) => textContent).join(' ')
const type = (value: string) => fireEvent.change(field(), { target: { value } })
const cursor = (at: number) => { field().focus(); field().setSelectionRange(at, at) }
const hold = async () => { fireEvent.pointerDown(button()); await pass(0); await act(async () => newest()?.onstart?.()) }
/** What the engine still had, then its end. */
const letGo = async (...last: [string, boolean][]) => {
  await pass(500); fireEvent.pointerUp(button()); fireEvent.click(button(), { detail: 1 })
  if (last.length) await say(...last)
  await act(async () => newest().onend?.()); await pass(0)
}

type Patch = { [S in keyof SolumSettings]?: Partial<SolumSettings[S]> }
let daemon: ReturnType<typeof mockHome>
const refresh = vi.fn(async () => {})
async function home(patch: Patch = {}, more: object = {}) {
  const view = (patch: Patch, visible = true, more: object = {}) => {
    const settings = Object.fromEntries(Object.entries(DEFAULT_SOLUM_SETTINGS).map(([name, section]) => [name, { ...section, ...patch[name as keyof Patch] }]))
    const data = { settings, workspaceKey: 'key', workspaceDir: '/w', models: [{ id: 'claude', name: 'Claude', kind: 'cli', available: true, note: '' }], evaluatedDashboards: [], records: [], savedViews: [], memoryStatuses: [], ...more } as unknown as Bootstrap
    return <HomeView data={data} refresh={refresh} visible={visible} picked="" defaultModel="claude" selectModel={() => {}}/>
  }
  const page = render(view(patch, true, more))
  await pass(0)
  return { ...page, show: async (visible: boolean, next = more) => { page.rerender(view(patch, visible, next)); await pass(0) } }
}
const incognito = { incognito: { session: { id: 's', since: 'x', reads: true }, chats: [], holds: {}, mark: '' } }

beforeEach(() => {
  vi.useFakeTimers(); vi.stubGlobal('SpeechRecognition', Engine); Engine.made = []; Engine.here = 'available'; showWorkspace('key')
  act(() => initializeI18n().setPreference('en'))
  daemon = mockHome('key')
  vi.spyOn(api, 'mcpServers').mockResolvedValue({ servers: [], grants: {} } as never)
  vi.spyOn(api, 'incognito').mockResolvedValue({ incognito: {} } as never)
})
afterEach(() => {
  cleanup(); speech.clear(); showWorkspace(undefined)
  expect([microphone.used(), voiceSpeech.get().step]).toEqual([false, 'off'])
  vi.restoreAllMocks(); vi.clearAllMocks(); vi.unstubAllGlobals(); vi.useRealTimers()
})

it('puts what is said while the button is held at the cursor, and leaves it there to be read', async () => {
  await home(); type('회의는 내일'); cursor(3)
  expect(button().getAttribute('aria-pressed')).toBe('false')
  await hold()
  expect([button().getAttribute('aria-pressed'), said(), newest().lang, newest().processLocally, microphone.used()]).toEqual(['true', expect.stringContaining('Listening'), 'en-US', true, true])
  await say(['세 시', false])
  // It is shown as it comes, but not in the field, and a screen reader gets only what is settled.
  expect([screen.getByText('세 시').getAttribute('aria-hidden'), said().includes('세 시'), field().value]).toEqual(['true', false, '회의는 내일'])
  await say(['세 시에', true]); expect(said()).toContain('세 시에')
  await letGo(['만나기로 했고', true])
  expect([field().value, field().selectionStart, document.activeElement === field(), microphone.used()]).toEqual(['회의는 세 시에 만나기로 했고 내일', 16, true, false])
  expect([daemon.ask.mock.calls.length, button().getAttribute('aria-pressed'), said().includes('The words are in the message.')]).toEqual([0, 'false', true])
  await pass(300); expect(daemon.read().draft.value).toBe('회의는 세 시에 만나기로 했고 내일')
})

it('is held with the space bar too, and leaves the focus where it is', async () => {
  await home(); button().focus()
  fireEvent.keyDown(button(), { key: ' ' }); await pass(0); await act(async () => newest().onstart!())
  for (let i = 0; i < 5; i++) { fireEvent.keyDown(button(), { key: ' ', repeat: true }); await pass(100) }
  await say(['hello', true]); fireEvent.keyUp(button(), { key: ' ' }); expect(newest().stop).toHaveBeenCalledOnce()
  await act(async () => newest().onend!())
  expect([field().value, document.activeElement === button(), started().length]).toEqual(['hello', true, 1])
  // Not into the button of something else: whoever leaves it while holding is not heard any more.
  fireEvent.keyDown(button(), { key: ' ' }); await pass(400); await act(async () => newest().onstart!()); fireEvent.blur(button()); expect(microphone.used()).toBe(false)
  await act(async () => newest().onend!())
})

describe('the key for speaking', () => {
  const down = (more: KeyboardEventInit = {}, at: Element = document.activeElement!) => fireEvent.keyDown(at, { key: 'd', code: 'KeyD', ctrlKey: true, ...more })
  const up = (key: string, code: string) => fireEvent.keyUp(document.activeElement!, { key, code })
  const begun = async () => { await pass(0); await act(async () => newest().onstart!()) }

  it('listens while it is held, puts the words at the cursor and leaves it there', async () => {
    await home(); type('Meet at noon'); cursor(5)
    expect([button().getAttribute('aria-keyshortcuts'), button().title.endsWith('(Ctrl+D)')]).toEqual(['Control+D', true])
    // The browser would keep a bookmark with it, and App would open Home.
    expect(down()).toBe(false); await begun(); expect(button().getAttribute('aria-pressed')).toBe('true')
    for (let i = 0; i < 5; i++) { down({ repeat: true }); await pass(100) }
    await say(['Sam', true]); expect([newest().stop.mock.calls.length, started().length]).toEqual([0, 1])
    up('d', 'KeyD'); expect(newest().stop).toHaveBeenCalledOnce()
    await act(async () => newest().onend!()); await pass(0)
    expect([field().value, document.activeElement === field(), field().selectionStart]).toEqual(['Meet Sam at noon', true, 8])
  })

  it('ends with Command on a Mac, which says nothing of a letter that is let go of under it', async () => {
    vi.spyOn(navigator, 'platform', 'get').mockReturnValue('MacIntel')
    await home(); field().focus()
    down(); await pass(500); expect(started()).toHaveLength(0)
    down({ ctrlKey: false, metaKey: true }); await begun(); await say(['hello', true]); await pass(500)
    up('Shift', 'ShiftLeft'); expect(newest().stop).not.toHaveBeenCalled()
    up('Meta', 'MetaLeft'); expect(newest().stop).toHaveBeenCalledOnce()
    await act(async () => newest().onend!()); await pass(0); expect(field().value).toBe('hello')
  })

  it('goes on after a short press until the next one, and Escape gives the cursor back', async () => {
    await home(); type('mine'); field().focus()
    down(); up('Control', 'ControlLeft'); await begun(); await say(['one', true]); await pass(20_000); expect(newest().stop).not.toHaveBeenCalled()
    down(); expect(newest().stop).toHaveBeenCalledOnce(); await act(async () => newest().onend!()); await pass(0); expect(field().value).toBe('mine one')
    field().focus(); down(); await begun(); await say(['never mind', true]); fireEvent.keyDown(document.body, { key: 'Escape' }); await pass(3000)
    expect([field().value, document.activeElement === field()]).toEqual(['mine one', true])
  })

  it('leaves keys to what the user had given them to before', async () => {
    await home({ general: { meetingShortcut: 'CommandOrControl+D' } }); field().focus(); expect(down()).toBe(true); await pass(500)
    expect([started().length, button().hasAttribute('aria-keyshortcuts'), button().title.includes('Ctrl')]).toEqual([0, false, false])
  })

  it('does nothing under a window in front, for a syllable that is being written, or where nobody sees the button', async () => {
    const page = await home(), front = document.body.appendChild(Object.assign(document.createElement('dialog'), { open: true }))
    down(); front.remove(); down({ isComposing: true }); down({ shiftKey: true }); await page.show(false); down(); await pass(500)
    expect(started()).toHaveLength(0)
    await page.show(true); down(); await begun(); up('Control', 'ControlLeft'); fireEvent.keyDown(document.body, { key: 'Escape' }); await pass(3000)
  })

  it('begins as soon as the chat is open when it was pressed elsewhere, and only then', async () => {
    const pressedNow = () => ({ shortcut: 'CommandOrControl+D', since: new Event('keydown').timeStamp })
    speakSoon(pressedNow()); await home(); await begun(); await say(['from afar', true]); await pass(500)
    up('Control', 'ControlLeft'); expect(newest().stop).toHaveBeenCalledOnce(); await act(async () => newest().onend!()); await pass(0); expect(field().value).toBe('from afar')
    // One that was let go of before goes on until the next press.
    cleanup(); speakSoon(pressedNow()); up('d', 'KeyD'); await home(); await begun(); await pass(5000); expect(newest().stop).not.toHaveBeenCalled(); down(); await act(async () => newest().onend!()); await pass(0)
    // A chat that opens much later was not meant.
    cleanup(); speakSoon(pressedNow()); await pass(3000); await home(); await pass(500); expect(started()).toHaveLength(2)
  })
})

it('begins for a command too, in view or soon to be, and goes on until the next press', async () => {
  const page = await home(), end = async () => { fireEvent.click(button(), { detail: 0 }); await act(async () => newest().onend!()); await pass(0) }
  act(() => speakSoon()); await pass(0); await act(async () => newest().onstart!()); await say(['here', true]); await pass(5000)
  expect([started().length, newest().stop.mock.calls.length]).toEqual([1, 0])
  await end(); expect(field().value).toBe('here')
  await page.show(false); act(() => speakSoon()); await pass(500); expect(started()).toHaveLength(1)
  await page.show(true); await pass(0); await act(async () => newest().onstart!()); expect(started()).toHaveLength(2); await end()
})

it('takes a press for as long as it was, however late a busy window hears of it', async () => {
  await home()
  const at = (type: string, timeStamp: number) => { const event = new MouseEvent(type, { bubbles: true, cancelable: true }); Object.defineProperty(event, 'timeStamp', { value: timeStamp }); fireEvent(button(), event) }
  at('pointerdown', 1000); await pass(0); await act(async () => newest().onstart!()); await pass(2000)
  at('pointerup', 1080); await say(['short', true]); await pass(5000); expect(newest().stop).not.toHaveBeenCalled()
  at('pointerdown', 9000); expect(newest().stop).toHaveBeenCalledOnce(); at('pointerup', 9050); await act(async () => newest().onend!()); await pass(0)
  at('pointerdown', 20_000); await pass(0); await act(async () => newest().onstart!()); at('pointerup', 20_400); expect(newest().stop).toHaveBeenCalledOnce(); await act(async () => newest().onend!()); await pass(0)
})

it('goes on after a short press until the next one, also for Enter and the press of a screen reader', async () => {
  await home()
  const tap = () => { fireEvent.pointerDown(button()); fireEvent.pointerUp(button()); fireEvent.click(button(), { detail: 1 }) }
  for (const press of [tap, () => { fireEvent.click(button(), { detail: 0 }) }]) {
    type(''); press(); await pass(0); await act(async () => newest().onstart!()); await say(['one', true]); await pass(20_000)
    expect([newest().stop.mock.calls.length, button().getAttribute('aria-pressed')]).toEqual([0, 'true'])
    press(); expect(newest().stop).toHaveBeenCalledOnce(); await act(async () => newest().onend!()); expect(field().value).toBe('one')
  }
  expect(started()).toHaveLength(2)
})

it('leaves the field as it was after Escape, and keeps Escape from closing anything', async () => {
  await home(); type('as it was'); await hold(); await say(['never mind', true])
  const outside = vi.fn(); window.addEventListener('keydown', outside)
  // One that ends a syllable is none.
  fireEvent.keyDown(field(), { key: 'Escape', keyCode: 229 }); expect(button().getAttribute('aria-pressed')).toBe('true')
  fireEvent.keyDown(field(), { key: 'Escape' }); window.removeEventListener('keydown', outside); await pass(3000); fireEvent.pointerUp(button()); await pass(3000)
  expect([field().value, outside.mock.calls.length, microphone.used(), said().includes('Cancelled. The message is as it was.')]).toEqual(['as it was', 1, false, true])
  // Also while the last words are awaited.
  await hold(); await say(['no', true]); await pass(500); fireEvent.pointerUp(button()); fireEvent.keyDown(document.body, { key: 'Escape' }); await pass(3000); expect(field().value).toBe('as it was')
})

it('says so when nothing was heard, or when it was let go of too soon', async () => {
  await home(); type('mine'); await hold(); await letGo()
  expect([field().value, said().includes('Nothing was heard, so nothing was added.')]).toEqual(['mine', true])
  fireEvent.pointerDown(button()); await pass(400); fireEvent.pointerUp(button()); await pass(0)
  expect([field().value, said().includes('It was let go of before Solum could listen.'), microphone.used()]).toEqual(['mine', true, false])
  // The question of the computer for the microphone takes the window away from whoever holds the button.
  fireEvent.pointerDown(button()); await pass(50); fireEvent(window, new Event('blur')); expect(said()).toContain('It was let go of before Solum could listen.')
})

it('sends when it is let go of only if the user has that on, and never when something else ended it', async () => {
  await home({ general: { voiceSendOnRelease: true } }); type('Please:')
  await hold(); await say(['approve it', true]); await pass(LONGEST_MS); await act(async () => newest().onend!()); await pass(500)
  expect([daemon.ask.mock.calls.length, field().value, said().includes('two minutes at most')]).toEqual([0, 'Please: approve it', true])
  fireEvent.pointerUp(button())
  // The computer has no microphone any more.
  await hold(); await say(['now', true]); await act(async () => newest().onerror!({ error: 'audio-capture' })); await pass(500)
  expect([daemon.ask.mock.calls.length, field().value, said().includes('No microphone was found.')]).toEqual([0, 'Please: approve it now', true])
  await hold(); await letGo(['thanks', true]); await pass(500)
  expect(daemon.ask.mock.calls.map(([{ message }]) => message)).toEqual(['Please: approve it now thanks'])
})

it('says nothing to a call that waits for a yes, whatever is spoken', async () => {
  daemon.set({ active: { id: 'a', message: 'Look', phase: 'waiting', modelId: 'claude', waiting: { id: 'c', server: 'Birds', tool: 'look', input: {} } } } as never)
  const decide = vi.spyOn(api, 'decideHomeCall')
  await home({ general: { voiceSendOnRelease: true } }); await hold(); await letGo(['yes, allow it', true]); await pass(500)
  expect([decide.mock.calls.length, daemon.ask.mock.calls.length, field().value]).toEqual([0, 0, 'yes, allow it'])
})

it('listens only after a clear yes where the sound may leave this computer', async () => {
  Engine.here = 'unavailable'; const update = vi.spyOn(api, 'updateSettings').mockResolvedValue({ settings: DEFAULT_SOLUM_SETTINGS })
  await home(); fireEvent.pointerDown(button()); await pass(500); fireEvent.pointerUp(button())
  expect([started().length, said().includes('may send the sound to its maker, such as Apple or Google, and you have not allowed that')]).toEqual([0, true])
  fireEvent.click(screen.getByRole('button', { name: 'Allow it for voice input' })); await pass(0)
  expect([update.mock.calls, refresh.mock.calls.length, started().length]).toEqual([[[{ general: { voiceElsewhere: true } }]], 1, 0])
  cleanup(); await home({ general: { voiceElsewhere: true } }); await hold(); expect(newest().processLocally).toBe(false); await letGo(['ok', true]); expect(field().value).toBe('ok')
})

it.each([['a chat that stays here', { homeLocalOnly: true }], ['private mode', { privateMode: true }]])('never sends the sound away for %s, whatever was allowed', async (_, privacy) => {
  Engine.here = 'unavailable'; await home({ general: { voiceElsewhere: true }, privacy })
  fireEvent.pointerDown(button()); await pass(500)
  expect([started().length, said().includes('This chat stays on this computer or private mode is on'), screen.queryByRole('button', { name: 'Allow it for voice input' })]).toEqual([0, true, null])
  Engine.here = 'available'; fireEvent.pointerUp(button()); await hold(); await letGo(['here', true]); expect(field().value).toBe('here')
})

it('lets go of the microphone when nobody looks at it any more, and keeps what was said', async () => {
  const page = await home(), hidden = vi.spyOn(document, 'visibilityState', 'get')
  const ends: [string, () => Promise<void>][] = [
    ['hidden', async () => { hidden.mockReturnValue('hidden'); fireEvent(document, new Event('visibilitychange')); hidden.mockReturnValue('visible') }],
    ['blur', async () => { fireEvent(window, new Event('blur')) }], ['cancelled', async () => { fireEvent.pointerCancel(button()) }], ['view', () => page.show(false)],
    ['solumd', async () => { vi.mocked(api.incognito).mockRejectedValueOnce(new Error('gone')); await pass(3000) }],
  ]
  for (const [name, end] of ends) {
    type(''); await hold(); await say([name, true]); await end()
    expect([name, microphone.used(), newest().stop.mock.calls.length]).toEqual([name, false, 1])
    await act(async () => newest().onend!()); await page.show(true); expect(field().value).toBe(name)
    fireEvent.pointerUp(button()); await pass(0)
  }
  // It goes on when solumd answers.
  type(''); await hold(); await pass(10_000); expect(microphone.used()).toBe(true); await letGo()
})

it('waits for the end of a syllable that is being written', async () => {
  await home(); type('가'); cursor(1); await hold(); fireEvent.compositionStart(field()); type('가나'); field().setSelectionRange(2, 2)
  await letGo(['다', true]); expect(field().value).toBe('가나')
  type('가난'); field().setSelectionRange(2, 2); fireEvent.compositionEnd(field()); await pass(0); expect(field().value).toBe('가난 다')
})

it('ends the half written syllable before it listens', async () => {
  await home(); type('안녀'); cursor(2); const left = vi.fn(); field().addEventListener('blur', left)
  await hold(); expect(left).toHaveBeenCalledOnce(); await letGo()
})

it('leaves the captions alone, and gives way to them', async () => {
  await home(); act(() => speech.start('key', 'en-US', false)); act(() => newest().onstart!())
  fireEvent.pointerDown(button()); await pass(500); fireEvent.pointerUp(button())
  expect([started().length, said().includes('The captions listen now. Stop them first'), speech.get().step]).toEqual([1, true, 'listening'])
  act(() => speech.stop()); await hold(); await say(['mine', true]); const mine = newest()
  act(() => speech.start('key', 'en-US', false)); expect(mine.stop).toHaveBeenCalledOnce(); await act(async () => mine.onend!())
  expect([field().value, speech.get().step, said().includes('because the captions listen now')]).toEqual(['mine', 'starting', true])
  fireEvent.pointerUp(button())
})

it('says that a recording has the microphone too where it cannot be shared, and does not end it', async () => {
  await home(); const recording = microphone.hold('recording', false, () => {})
  await hold(); screen.getByText(/^A meeting is being recorded\./); expect(button().title).toContain('A meeting is being recorded.')
  // The captions are told about a recording only.
  expect(speech.beside()).toBe(true); await letGo(['x', true]); expect(microphone.used()).toBe(true)
  act(() => recording.release()); await hold(); expect(speech.beside()).toBe(false); await letGo()
})

it('drops what was said when incognito begins, and speaks into the incognito chat only in memory', async () => {
  const page = await home(); await hold(); await say(['secret', true]); await page.show(true, incognito)
  await pass(3000); expect([field().value, microphone.used(), daemon.read().draft.value]).toEqual(['', false, ''])
  const chat = vi.spyOn(api, 'chatIncognito')
  await hold(); await letGo(['only here', true]); await pass(500)
  expect([field().value, daemon.save.mock.calls.length, chat.mock.calls.length]).toEqual(['only here', 0, 0])
})

it('puts nothing that was said in one workspace into the message of another', async () => {
  const page = await home(); await hold(); await say(['for the first', true])
  act(() => showWorkspace('other')); await pass(0)
  expect([field().value, microphone.used(), said().includes('Another workspace was opened')]).toEqual(['', false, true])
  // Also when it only waits for a syllable.
  act(() => showWorkspace('key')); fireEvent.pointerUp(button()); fireEvent.compositionStart(field()); await hold(); await letGo(['late', true])
  await page.show(true, { workspaceKey: 'other' }); fireEvent.compositionEnd(field()); await pass(0); expect(field().value).toBe('')
})

it('listens in the language of voice input, else of the captions, else of the app', async () => {
  for (const [patch, language] of [[{ general: { voiceLanguage: 'ja-JP' }, appearance: { captionSpoken: 'ko-KR' } }, 'ja-JP'], [{ appearance: { captionSpoken: 'ko-KR' } }, 'ko-KR']] as [Patch, string][]) {
    await home(patch); await hold(); expect(newest().lang).toBe(language); await letGo(); cleanup()
  }
  act(() => initializeI18n().setPreference('ko')); await home()
  fireEvent.pointerDown(screen.getByRole('button', { name: '말하기' })); await pass(0); expect(newest().lang).toBe('ko-KR')
})

it('has no button where no speech can be recognized, and is a button that everybody can use', async () => {
  await home(); await hold(); await say(['word', true]); vi.useRealTimers()
  const { violations } = await axe.run(document.querySelector('.composer')!, { rules: { 'color-contrast': { enabled: false } } }); expect(violations).toEqual([])
  cleanup(); vi.useFakeTimers(); vi.stubGlobal('SpeechRecognition', undefined); await home(); expect(screen.queryByRole('button', { name: 'Speak' })).toBeNull(); field()
})

it('says in the settings where the speech is recognized, as it is here and not as it usually is', async () => {
  const page = render(<WhereVoiceRuns data={{} as Bootstrap} language="ko-KR"/>); await pass(0); expect(said()).toBe('The speech is recognized on this computer.')
  Engine.here = 'unavailable'; page.rerender(<WhereVoiceRuns data={{} as Bootstrap} language="ja-JP"/>); expect(said()).toBe('Checking…'); await pass(0); expect(said()).toContain('cannot promise that the sound stays on this computer')
  vi.stubGlobal('SpeechRecognition', undefined); page.rerender(<WhereVoiceRuns data={{} as Bootstrap} language="en-US"/>); await pass(0); expect(said()).toBe('This app cannot recognize speech here.')
})
