// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_SOLUM_SETTINGS } from '../../../packages/core/src/settings/settings'
import type { SolumSettings } from '../../../packages/core/src/types'
import type { TurnAnswer } from '../../../packages/core/src/captions/answer'
import { api as realApi, type Api, type Bootstrap } from './api'
import App from './App'
import { answerDevice, captionsDevice, createOverlaySender, isCaptionsOverlay, listened, overlayPlace, readPlace, type OverlayAct, type OverlayPlace, type OverlayView } from './captionsOverlay'
import { Captions } from './components/Captions'
import { CaptionsOverlay } from './components/CaptionsOverlay'
import { SettingsModal } from './components/SettingsModal'
import { DesktopRoot } from './DesktopRoot'
import { mockHome } from './homeTestFixture'
import { initializeI18n } from './i18n'
import { speech, type SpeechState } from './speech'
import { initializeTheme } from './theme'
import { WorkspaceApi } from './workspace'

/** The native side under the real API of Tauri. `heard` is who listens to what, and `invoke` gets the commands of Solum. */
type Told = (event: { payload: unknown }) => void
const native = { heard: new Map<string, Told>(), invoke: vi.fn(async (_command: string, _args?: Record<string, unknown>): Promise<unknown> => undefined) }
const tauri = {
  transformCallback: (told: Told) => told,
  invoke: async (command: string, args: Record<string, unknown> = {}) => {
    const event = args.event as string
    if (command === 'plugin:event|listen') { native.heard.set(event, args.handler as Told); return 1 }
    if (command === 'plugin:event|unlisten') { native.heard.delete(event); return }
    return native.invoke(command, args)
  },
}
const calls = (command: string) => native.invoke.mock.calls.filter(([name]) => name === command).map(([, args]) => args!)
/** The API of Tauri is imported when it is called, which takes the test runner a moment. */
const settle = () => act(async () => { for (let i = 0; i < 5; i++) await new Promise(resolve => setTimeout(resolve, 8)) })
const tell = async (event: string, payload: unknown) => { await act(async () => native.heard.get(event)?.({ payload })); await settle() }
const button = (name: string | RegExp) => screen.getByRole('button', { name }) as HTMLButtonElement
const said = (...texts: string[]) => texts.map((text, id) => ({ id, text, from: 0, to: 0 }))

beforeEach(() => {
  vi.stubGlobal('__TAURI_INTERNALS__', tauri); vi.stubGlobal('__TAURI_EVENT_PLUGIN_INTERNALS__', { unregisterListener: () => {} })
  window.matchMedia = vi.fn(() => Object.assign(new EventTarget(), { matches: false })) as unknown as typeof window.matchMedia
  localStorage.clear(); window.history.replaceState({}, '', '/'); listened.before = false
  act(() => { initializeTheme().syncFromSettings(DEFAULT_SOLUM_SETTINGS.appearance); initializeI18n().setPreference('en') })
})
afterEach(async () => { cleanup(); await settle(); native.heard.clear(); native.invoke.mockReset(); native.invoke.mockImplementation(async () => undefined); vi.unstubAllGlobals(); vi.restoreAllMocks() })

describe('the window above other apps', () => {
  const appearance = { ...DEFAULT_SOLUM_SETTINGS.appearance, captionSize: 42, captionColor: 'yellow' as const, captionBackdrop: 50 }
  const view: OverlayView = { language: 'en', appearance, step: 'listening', translating: false, lines: [{ id: 1, text: 'Good morning' }], interim: '', unseen: false, ready: true, asking: false, deciding: false }
  const show = async (next: Partial<OverlayView> = {}) => { render(<CaptionsOverlay/>); await settle(); await tell('solum:captions-view', { ...view, ...next }) }
  const acts = () => calls('act_captions_overlay').map(({ action }) => action as OverlayAct).filter(({ kind }) => kind !== 'ready')

  it('says that it is there, and comes up only when it has drawn something', async () => {
    render(<CaptionsOverlay/>); await settle()
    expect(calls('act_captions_overlay')).toEqual([{ action: { kind: 'ready' } }])
    expect([calls('fit_captions_overlay').length, screen.queryByRole('region')]).toEqual([0, null])
    vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(120)
    await tell('solum:captions-view', view); await tell('solum:captions-view', { ...view, interim: 'and' })
    expect(calls('fit_captions_overlay')).toEqual([{ height: 120 }])
    // Taken away and shown again: it has to come up again, although it is as high as before.
    await tell('solum:captions-view', null); expect(screen.queryByRole('region')).toBeNull()
    await tell('solum:captions-view', view); expect(calls('fit_captions_overlay')).toHaveLength(2)
  })
  it('asks for its size again after a drag', async () => {
    native.invoke.mockImplementationOnce(async () => undefined).mockImplementationOnce(async () => false)
    vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(90)
    await show(); expect(calls('fit_captions_overlay')).toHaveLength(1)
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 700)) })
    expect(calls('fit_captions_overlay')).toEqual([{ height: 90 }, { height: 90 }])
    fireEvent(button('Move the captions'), new MouseEvent('pointerdown', { bubbles: true, button: 0 })); await settle()
    expect(calls('drag_captions_overlay')).toHaveLength(1)
  })
  it('shows the captions as the user has set them', async () => {
    await show({ translatedTo: 'Korean', lines: [{ id: 1, text: 'one', other: '하나' }, { id: 2, text: 'the code', other: null }], interim: 'tw' })
    const lines = document.querySelector<HTMLElement>('.captions-lines')!
    expect([lines.style.fontSize, lines.dataset.color, lines.style.getPropertyValue('--captions-backdrop')]).toEqual(['42px', 'yellow', '50%'])
    expect([...lines.querySelectorAll('p')].map(line => line.textContent)).toEqual(['하나one', 'the codeNot sent, because of your excluded words', 'tw'])
    expect(screen.getByRole('status').textContent).toBe('Listening · Translated to Korean')
    await tell('solum:captions-view', { ...view, language: 'ko' }); expect(screen.getByRole('status').textContent).toBe('듣는 중')
    act(() => initializeI18n().setPreference('en'))
  })
  it('always has a Stop while somebody listens, and only sends what was pressed', async () => {
    await show({ translatedTo: 'Korean' })
    for (const name of ['Stop listening', 'Stop translating', 'Answer', 'Open Solum', 'Close']) fireEvent.click(button(name))
    await settle()
    expect(acts().map(({ kind }) => kind)).toEqual(['stop', 'stopTranslating', 'answer', 'open', 'close'])
    await tell('solum:captions-view', { ...view, step: 'starting' }); button('Stop listening')
    await tell('solum:captions-view', { ...view, step: 'off', ready: false }); screen.getByText('Nobody listens.')
    expect([screen.queryByRole('button', { name: 'Stop listening' }), button('Answer').disabled]).toEqual([null, true])
  })
  it('asks what the captions in Solum ask before anybody listens', async () => {
    const off = { step: 'off' as const, lines: [] }
    await show({ ...off, listen: 'away' })
    expect(button('Listen').disabled).toBe(true)
    fireEvent.click(screen.getByRole('checkbox', { name: /Send the sound away for this/ })); fireEvent.click(button('Listen')); await settle()
    expect([acts(), button('Listen').disabled]).toEqual([[{ kind: 'listen', away: true }], true])
    await tell('solum:captions-view', { ...view, ...off, listen: 'here' }); fireEvent.click(button('Listen')); await settle()
    expect(acts().at(-1)).toEqual({ kind: 'listen', away: false })
    for (const listen of ['first', 'wait', 'never', undefined] as const) {
      await tell('solum:captions-view', { ...view, ...off, listen }); expect(screen.queryByRole('button', { name: 'Listen' }), listen).toBeNull()
    }
  })
  it('shows the answer, and leaves a tool and a link to Solum', async () => {
    await show({ asking: true, deciding: true, answer: { id: 1, about: 'When?', text: 'On **Friday**, see [birds](https://birds.example/heron).', model: 'Claude', withheld: 2, leftOut: 0 } })
    const answers = within(screen.getByRole('region', { name: 'Answers' }))
    answers.getByText('About “When?” · Claude'); answers.getByText('Friday'); answers.getByText('It waits for you.')
    answers.getByText('Lines that were not sent because of your excluded words: 2.')
    expect(fireEvent.click(answers.getByRole('link', { name: 'birds' }))).toBe(false)
    fireEvent.click(answers.getByRole('button', { name: 'Open Solum' })); fireEvent.click(answers.getByRole('button', { name: 'Stop' })); await settle()
    expect(acts().map(({ kind }) => kind)).toEqual(['open', 'stopAnswer'])
  })
  it('says why nobody listens any more', async () => {
    await show({ step: 'off', problem: 'The speech recognition stopped working. Try again later.', unseen: true })
    expect(screen.getByRole('alert').textContent).toContain('The speech recognition stopped working. Try again later. Listening can end while the window of Solum is covered or hidden.')
  })
  it('is a window without a connection to solumd', async () => {
    expect(isCaptionsOverlay()).toBe(false)
    window.history.replaceState({}, '', '/?captions=window')
    const fetched = vi.fn(); vi.stubGlobal('fetch', fetched)
    render(<DesktopRoot/>); await settle(); await tell('solum:captions-view', view)
    screen.getByText('Good morning')
    expect([fetched.mock.calls, [...new Set(native.invoke.mock.calls.map(([command]) => command))].sort()]).toEqual([[], ['act_captions_overlay', 'fit_captions_overlay']])
  })
})

describe('the captions that the main window sends', () => {
  const answerTurn = vi.fn(async ({ lines }: { lines: string[] }) => ({ help: { answer: 'About ' + lines.at(-1), modelUsed: 'claude', withheld: [], rules: [] } as TurnAnswer }))
  const api = { answerTurn, mcpServers: vi.fn(async () => ({ servers: [], grants: { chat: 'c', meeting: 'm' } })), translateCaptions: vi.fn(async ({ lines }: { lines: string[] }) => ({ translations: lines.map(line => line.toUpperCase()), modelUsed: 'claude' })) }
  const close = vi.fn()
  let state: SpeechState, changed: () => void, start: ReturnType<typeof vi.spyOn>, stop: ReturnType<typeof vi.spyOn>
  const hear = async (next: Partial<SpeechState>) => { act(() => { state = { ...state, ...next }; changed() }); await settle() }
  const page = (extra: { overApps?: boolean; incognito?: object; key?: string; /** Nobody can say which app is in front here. */ excludeApps?: string[] } = {}) => {
    const { excludeApps = [], overApps = true, incognito, key = 'key' } = extra
    const data = { workspaceKey: key, models: [{ id: 'claude', name: 'Claude', kind: 'cli', available: true }], settings: { ...DEFAULT_SOLUM_SETTINGS, privacy: { ...DEFAULT_SOLUM_SETTINGS.privacy, excludeApps } }, incognito } as unknown as Bootstrap
    return <WorkspaceApi value={api as unknown as Api}><Captions key={key} data={data} defaultModel="claude" asked={0} overApps={overApps} save={async () => {}} savePause={() => {}} close={close} openRecord={() => {}}/></WorkspaceApi>
  }
  const leave = async () => { act(() => { window.dispatchEvent(new Event('blur')) }); await settle() }
  const comeBack = async () => { act(() => { window.dispatchEvent(new Event('focus')) }); await settle() }
  const sent = () => calls('update_captions_overlay').map(({ view }) => view as OverlayView | null), last = () => sent().at(-1)
  const press = (action: OverlayAct) => tell('solum:captions-act', action)

  beforeEach(() => {
    state = { step: 'off', session: 0, language: 'en-US', lines: [], interim: '', local: true }
    vi.spyOn(document, 'hasFocus').mockReturnValue(true)
    vi.spyOn(speech, 'supported').mockReturnValue(true); vi.spyOn(speech, 'get').mockImplementation(() => state)
    vi.spyOn(speech, 'watch').mockImplementation(listener => { changed = listener; return () => {} })
    vi.spyOn(speech, 'clear').mockReturnValue(undefined); vi.spyOn(speech, 'staysHere').mockResolvedValue(false)
    start = vi.spyOn(speech, 'start').mockReturnValue(undefined); stop = vi.spyOn(speech, 'stop').mockReturnValue(undefined)
    close.mockClear(); answerTurn.mockClear()
  })

  it('are there only while Solum is not in front, and go away with the captions', async () => {
    const view = render(page()); await settle()
    await hear({ step: 'listening', session: 1, lines: said('one') }); expect(sent()).toEqual([])
    await leave()
    expect(last()).toMatchObject({ step: 'listening', lines: [{ id: 0, text: 'one' }], ready: true, appearance: { captionSize: DEFAULT_SOLUM_SETTINGS.appearance.captionSize } })
    await hear({ lines: said('one', 'two'), interim: 'thr' }); expect(last()).toMatchObject({ lines: [{ text: 'one' }, { text: 'two' }], interim: 'thr' })
    await comeBack(); expect(last()).toBeNull()
    await leave(); expect(last()).not.toBeNull()
    view.unmount(); await settle(); expect(last()).toBeNull()
  })
  it('are not sent without the yes of this device, nor while Solum is incognito, nor for another workspace', async () => {
    const view = render(page({ overApps: false })); await settle(); await leave()
    await hear({ step: 'listening', session: 1, lines: said('one') }); expect(calls('update_captions_overlay')).toEqual([])
    view.rerender(page()); await settle(); expect(last()).toMatchObject({ lines: [{ text: 'one' }] })
    view.rerender(page({ incognito: { session: { id: 's', reads: true } } })); await settle(); expect(last()).toBeNull()
    await press({ kind: 'close' }); expect(close).not.toHaveBeenCalled()
    view.rerender(page()); await settle(); expect(last()).not.toBeNull()
    const before = sent().length
    state = { ...state, step: 'off', lines: [] }; view.rerender(page({ key: 'other' })); await settle()
    expect(sent().slice(before).some(view => view?.lines.length)).toBe(false)
  })
  it('open the microphone only as the button in Solum would', async () => {
    render(page()); await settle(); await leave()
    // Showing them starts nothing, and the first time is in Solum.
    expect(last()).toMatchObject({ step: 'off', listen: 'first' })
    await press({ kind: 'listen', away: true }); expect(start).not.toHaveBeenCalled()
    await hear({ step: 'listening', session: 1 }); expect(last()!.listen).toBeUndefined()
    await press({ kind: 'listen', away: true }); expect(start).not.toHaveBeenCalled()
    await hear({ step: 'off' }); expect(last()!.listen).toBe('away')
    // Not without a yes to sending the sound away, whatever the other window says.
    await press({ kind: 'listen', away: false }); expect(start).not.toHaveBeenCalled()
    await press({ kind: 'listen', away: true }); expect(start).toHaveBeenCalledExactlyOnceWith('key', 'en-US', false)
    await comeBack(); await press({ kind: 'listen', away: true }); expect(start).toHaveBeenCalledOnce()
  })
  it('say before the press that a recording has the microphone already', async () => {
    vi.spyOn(speech, 'beside').mockReturnValue(true); listened.before = true
    render(page()); await settle(); await leave(); const sent = last()!
    expect(sent).toMatchObject({ listen: 'away', beside: true }); cleanup()
    render(<CaptionsOverlay/>); await settle(); await tell('solum:captions-view', sent)
    screen.getByText(/^A meeting is being recorded\./)
  })
  it('do what is pressed above the other app, with the answer in the same window', async () => {
    render(page()); await settle(); await leave()
    await hear({ step: 'listening', session: 1, lines: said('When do we ship?') })
    await press({ kind: 'answer' })
    expect(answerTurn.mock.calls[0]![0]).toMatchObject({ lines: ['When do we ship?'], modelId: 'claude', onDevice: true })
    expect(last()).toMatchObject({ ready: false, asking: false, answer: { about: 'When do we ship?', text: 'About When do we ship?', model: 'Claude' } })
    await press({ kind: 'stop' }); expect(stop).toHaveBeenCalled()
    await press({ kind: 'close' }); expect(close).toHaveBeenCalledOnce()
  })
  it('say there too which lines stay here because of the app in front, and give no answer to them', async () => {
    render(page({ excludeApps: ['1Password'] })); await settle(); await leave()
    await hear({ step: 'listening', session: 1, lines: said('My code is blue') }); await waitFor(() => expect(last()).toMatchObject({ ready: false, lines: [{ text: 'My code is blue', apart: 'unknown' }] }))
    await press({ kind: 'answer' }); expect(answerTurn).not.toHaveBeenCalled(); const sent = last()!; cleanup()
    render(<CaptionsOverlay/>); await settle(); await tell('solum:captions-view', sent); screen.getByText(/because Solum could not tell which app was in front$/)
    await tell('solum:captions-view', { ...sent, lines: [{ ...sent.lines[0]!, apart: 'excluded' }] }); screen.getByText(/because an app that you have excluded was in front$/)
  })
  it('are sent again to a window that was not there yet, and remember where it stands', async () => {
    render(page()); await settle(); await leave()
    const { captionX, captionY } = DEFAULT_SOLUM_SETTINGS.appearance
    expect(calls('update_captions_overlay').at(-1)!.place).toEqual({ x: captionX / 100, y: captionY / 100 })
    const before = sent().length; await press({ kind: 'ready' }); expect([sent().length, last()]).toEqual([before + 1, sent()[before - 1]])
    const place: OverlayPlace = { x: 0.25, y: 0.75, screen: [-1920, 0] }
    await tell('solum:captions-moved', place); await comeBack(); await leave()
    expect([calls('update_captions_overlay').at(-1)!.place, overlayPlace.get()]).toEqual([place, place])
  })
})

describe('what goes to the native side', () => {
  it('is one change after the other, and the newest one', async () => {
    const release: (() => void)[] = [], got: unknown[] = []
    const sender = createOverlaySender(view => { got.push(view && (view as unknown as { n: number }).n); return new Promise<void>(resolve => release.push(resolve)) })
    const show = (n: number | null) => sender.show(n === null ? null : { n } as unknown as OverlayView, { x: 0, y: 0 })
    show(null); show(1); show(2); show(3); show(null)
    expect(got).toEqual([1])
    release[0]!(); await settle(); expect(got).toEqual([1, null])
    show(null); release[1]!(); await settle(); expect(got).toEqual([1, null])
  })
  it('tries again after a failure', async () => {
    const send = vi.fn(async () => { throw new Error('no window') }), sender = createOverlaySender(send), view = { step: 'off' } as OverlayView
    sender.show(view, { x: 0, y: 0 }); await settle(); sender.show(view, { x: 0, y: 0 }); await settle()
    expect(send).toHaveBeenCalledTimes(2)
  })
  it('takes only a place that can be one', () => {
    expect(readPlace('{"x":0.5,"y":1,"screen":[0,25]}')).toEqual({ x: 0.5, y: 1, screen: [0, 25] })
    expect(readPlace('{"x":0.5,"y":1,"screen":["a"]}')).toEqual({ x: 0.5, y: 1 })
    for (const text of [null, '', '{}', '{"x":2,"y":0}', '{"x":null,"y":0}', 'null']) expect(readPlace(text), String(text)).toBeUndefined()
  })
})

describe('the shortcuts that work in every app', () => {
  let stored: SolumSettings, incognito: object | undefined
  const fixture = () => ({
    settings: structuredClone(stored), workspaceDir: '/workspace/solum', workspaceKey: 'key', databaseRights: 'private', nextRuns: {}, schedulerTimeZone: 'UTC', incognito,
    budget: { limitUsd: 0, spentUsd: 0, callsWithoutCost: 0, since: '2026-12-01T00:00:00Z', resetsAt: '2027-01-01T00:00:00Z', warning: false, usedUp: false },
    models: [], savedViews: [], captures: { total: 0, listed: 0 }, records: [], dashboards: [], evaluatedDashboards: [], activeMemorySystem: 'memory-forest', memoryStatuses: [], memoryProposals: [],
    jobs: [], runs: [], overlaps: [], channels: [], agentServices: [], grokBotBridge: { command: 'ssh …' }, grokBotMcpConfig: { mcpServers: {} },
    exclusionRules: { excludeApps: [], excludeNotifications: { apps: [], keywords: [] } }, audit: [],
    capture: { supported: false, state: 'off', permission: 'unknown' },
  }) as unknown as Awaited<ReturnType<typeof realApi.bootstrap>>
  const registered = (command: string) => calls(command).at(-1)?.shortcut
  const fromAnywhere = async (event: string) => { act(() => { window.dispatchEvent(new Event(event)) }); await settle() }
  const captions = () => screen.queryByRole('region', { name: 'Live captions' })

  beforeEach(() => {
    mockHome('key'); incognito = undefined
    stored = structuredClone(DEFAULT_SOLUM_SETTINGS); stored.general.onboardingCompleted = true
    HTMLDialogElement.prototype.showModal = function () { this.open = true }
    HTMLDialogElement.prototype.close = function () { this.open = false }
    vi.spyOn(realApi, 'bootstrap').mockImplementation(async () => fixture())
    native.invoke.mockImplementation(async (command, args) => command.endsWith('_shortcut') ? args?.shortcut ? { active: true, reason: 'active' } : { active: false, reason: 'disabled' } : undefined)
  })
  const open = async () => { render(<App/>); await screen.findByRole('heading', { name: 'Home' }); await settle() }

  it('are off until somebody turns them on, and then do nothing', async () => {
    await open()
    expect([registered('set_captions_shortcut'), registered('set_answer_shortcut')]).toEqual([null, null])
    await fromAnywhere('solum:native-captions'); await fromAnywhere('solum:native-answer'); expect(captions()).toBeNull()
    fireEvent.keyDown(window, { key: 'L', code: 'KeyL', ctrlKey: true, shiftKey: true }); expect(captions()).not.toBeNull()
  })
  it('show and hide the captions, and open no microphone', async () => {
    const start = vi.spyOn(speech, 'start')
    captionsDevice.preference.setEnabled(true); answerDevice.preference.setEnabled(true); await open()
    expect([registered('set_captions_shortcut'), registered('set_answer_shortcut')]).toEqual([stored.general.captionsShortcut, stored.general.answerShortcut])
    await fromAnywhere('solum:native-captions'); expect(captions()).not.toBeNull()
    // The same press can also reach the page, and must not undo that.
    fireEvent.keyDown(window, { key: 'L', code: 'KeyL', ctrlKey: true, shiftKey: true }); expect(captions()).not.toBeNull()
    await fromAnywhere('solum:native-captions'); expect(captions()).toBeNull()
    await fromAnywhere('solum:native-answer'); expect(captions()).not.toBeNull()
    expect(start).not.toHaveBeenCalled()
  })
  it('belong to the captions above other apps, and are given back while Solum is incognito', async () => {
    answerDevice.preference.setEnabled(true); await open(); expect(registered('set_answer_shortcut')).toBeNull(); cleanup()
    captionsDevice.preference.setEnabled(true); incognito = { session: { id: 's', reads: true, since: '2026-12-30T00:00:00Z' }, chats: [] }; await open()
    expect([registered('set_captions_shortcut'), registered('set_answer_shortcut')]).toEqual([null, null])
  })
  it('are switched in Settings, which says when another app has the keys', async () => {
    const toggle = vi.fn(), device = { enabled: false, status: 'inactive' as const, failed: false, toggle }
    const view = (captions: object, answer: object = device) => <SettingsModal data={fixture()} initialTab="shortcuts" overApps={{ captions: { ...device, ...captions }, answer: { ...device, ...answer } }} close={() => {}} onSettings={() => {}}/>
    const page = render(view({}))
    const on = (name: string) => screen.getByRole('switch', { name }) as HTMLButtonElement
    expect([on('Live captions in every app').getAttribute('aria-checked'), on('Answer to what was said last in every app').disabled]).toEqual(['false', true])
    fireEvent.click(on('Live captions in every app')); expect(toggle).toHaveBeenCalledExactlyOnceWith(true)
    page.rerender(view({ enabled: true, status: 'active' }, { enabled: true, status: 'fallback' }))
    screen.getByText('Shows and hides them. In every app, they stay in a small window above the one that you use.')
    screen.getByText('The global shortcut is unavailable. The shortcut still works in Solum.')
    expect(on('Answer to what was said last in every app').disabled).toBe(false)
  })
})
