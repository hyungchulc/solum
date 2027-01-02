// @vitest-environment jsdom
import { readdirSync, readFileSync } from 'node:fs'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { computerAbilities, type ComputerAbilities } from '../../../packages/core/src/onboarding/computer'
import { DEFAULT_SOLUM_SETTINGS, mergeSettings } from '../../../packages/core/src/settings/settings'
import { isTakenShortcut } from '../../../packages/core/src/shortcuts/shortcuts'
import type { SettingsPatch, SolumSettings } from '../../../packages/core/src/types'
import { api, showWorkspace, type Bootstrap } from './api'
import App, { navigation } from './App'
import { captionsDevice } from './captionsOverlay'
import { Timeline } from './components/Timeline'
import { settingsTabs } from './components/SettingsModal'
import { ComputerHere } from './computer'
import { helpTopics } from './help'
import { homeSnapshot } from './homeTestFixture'
import { initializeI18n, translate } from './i18n'
import { en, type MessageKey } from './i18n/locales/en'
import { nativeCapturePreference, nativeFreezePreference, nativeTimelinePreference } from './nativeQuickCapture'
import { ariaKeys, shortcuts, shownKeys, type ShortcutId } from './shortcuts'
import { initializeTheme } from './theme'

const mac = computerAbilities('darwin'), windows = computerAbilities('win32'), x11 = computerAbilities('linux', { XDG_SESSION_TYPE: 'x11', DISPLAY: ':0' })
const wayland = computerAbilities('linux', { XDG_SESSION_TYPE: 'wayland', WAYLAND_DISPLAY: 'wayland-0', DISPLAY: ':0' })
const others = { windows, x11, wayland }
const { general } = DEFAULT_SOLUM_SETTINGS

/** What only a Mac has, by the name that it has there. */
const ONLY_THERE = /\bFinder\b|\bSystem Settings\b|\b[Mm]enu bar\b/
const macTexts = (Object.keys(en) as MessageKey[]).filter(key => ONLY_THERE.test(key))

describe('the keys of Solum on Windows and Linux', () => {
  const ids = Object.keys(shortcuts) as ShortcutId[]
  it('need no Windows key, and none is Ctrl and Alt with a letter', () => {
    for (const id of ids) for (const keys of shownKeys(id, general, false)) {
      expect(keys, id).not.toMatch(/Win/)
      // On many keyboards that is AltGr, which writes a letter.
      expect(keys, id).not.toMatch(/Ctrl\+Alt\+(Shift\+)?[A-Z]$/)
    }
    expect([shownKeys('settings', general, false), shownKeys('sidebar', general, false), shownKeys('inspector', general, false)]).toEqual([['Ctrl+,'], ['Ctrl+Shift+S'], ['Ctrl+Shift+I']])
  })
  it('are the ones of before on a Mac', () => {
    expect([shownKeys('settings', general, true), shownKeys('sidebar', general, true), shownKeys('inspector', general, true)]).toEqual([['⌘,'], ['⌘⌥S'], ['⌘⌥I']])
    expect([ariaKeys('settings', general, true), ariaKeys('sidebar', general, true), ariaKeys('inspector', general, true), ariaKeys('palette', general, true)]).toEqual(['Meta+,', 'Meta+Alt+S', 'Meta+Alt+I', 'Meta+K'])
  })
  it('cannot be chosen for something else, on either kind of computer', () => {
    for (const id of ids) {
      const row = shortcuts[id]
      if ('elsewhere' in row) for (const keys of row.elsewhere) expect([isTakenShortcut(keys), isTakenShortcut(keys.replace('Control', 'CommandOrControl'))], id).toEqual([true, true])
    }
  })
  it('are none of the shortcuts that Solum begins with', () => {
    const chosen = ids.flatMap(id => 'setting' in shortcuts[id] ? shownKeys(id, general, false) : [])
    for (const id of ids) if (shortcuts[id].place === 'app' && 'keys' in shortcuts[id]) for (const keys of shownKeys(id, general, false)) expect(chosen, id).not.toContain(keys)
  })
})

describe('what only a Mac has', () => {
  /** Where such a name may stand, and what keeps it from the screen of another computer. */
  const guarded: Record<string, string> = {
    'desktop/components/QuickWriteWindow.tsx': 'only the packaged Mac app opens this window',
    'desktop/quickWrite.ts': 'only the Mac app can ask to open the permission pane',
    'desktop/components/AppleConnections.tsx': 'Connections shows it only where Apple apps are', 'desktop/components/AppleContacts.tsx': 'the same', 'desktop/components/AppleLocation.tsx': 'the same', 'desktop/components/AppleMail.tsx': 'the same', 'desktop/components/AppleNotes.tsx': 'the same',
    'core/connectors/appleContacts.ts': 'refuses with “only on a Mac” first', 'core/calendar/macServer.ts': 'refuses with “only the Solum app on a Mac” first', 'core/connectors/appleMail.ts': 'the same', 'core/connectors/appleNotes.ts': 'the same', 'core/texts.ts': 'the list of the texts of those three', 'core/models/appleModel.ts': 'only with the helper of the Mac app, and no such model is listed without it',
    'desktop/desktopFiles.ts': 'an error that is not shown, after a link that only a Mac follows', 'desktop/macSpeech.ts': 'only with the helper of the Mac app', 'desktop/components/voiceParts.tsx': 'only after a problem of that helper', 'desktop/components/MeetingSpeech.tsx': 'only where solumd has that helper',
    'desktop/components/DevicePermissions.tsx': 'only on a Mac', 'desktop/components/ShortcutSettings.tsx': 'the same', 'desktop/components/MeetingSettings.tsx': 'Settings shows it only there', 'desktop/components/PositionFound.tsx': 'the answers of the location helper, which only a Mac has', 'desktop/components/Captions.tsx': 'the microphone settings link is shown only on a Mac', 'desktop/components/RecordingBar.tsx': 'the microphone settings link is shown only on a Mac', 'desktop/components/VoiceSettings.tsx': 'the microphone settings link is shown only on a Mac', 'desktop/components/RemovalPanel.tsx': 'goes by the platform that solumd tells', 'desktop/components/ScreenRecording.tsx': 'only after the Mac app has started solumd with its helper', 'desktop/components/ScreenFreeze.tsx': 'only after the Mac app has started solumd with its helper', 'desktop/components/SettingsModal.tsx': 'the hint of a Mac, and the login item of the Mac app',
  }
  it('is named only where it is known that this is a Mac', () => {
    const found: string[] = []
    for (const [name, at] of [['desktop', '.'], ['core', '../../../packages/core/src'], ['daemon', '../../../packages/daemon/src']] as const) {
      const dir = new URL(at + '/', import.meta.url)
      for (const file of readdirSync(dir, { recursive: true }) as string[]) {
        const path = file.replaceAll('\\', '/')
        if (!/\.tsx?$/.test(path) || /\.test\.tsx?$|i18n\/locales\//.test(path)) continue
        const code = readFileSync(new URL(path, dir), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
        if (ONLY_THERE.test(code)) found.push(`${name}/${path}`)
      }
    }
    expect(found.sort()).toEqual(Object.keys(guarded).sort())
    expect(macTexts.length).toBeGreaterThan(10)
  })
})

let stored: SolumSettings, computer: ComputerAbilities, saves: SettingsPatch[]
const bootstrap = (): Bootstrap => ({
  settings: structuredClone(stored), workspaceDir: '/workspace/solum', workspaceKey: 'key', databaseRights: 'private', nextRuns: {}, schedulerTimeZone: 'UTC',
  budget: { limitUsd: 0, spentUsd: 0, callsWithoutCost: 0, since: '2026-12-01T00:00:00Z', resetsAt: '2027-01-01T00:00:00Z', warning: false, usedUp: false, models: [] },
  models: [], savedViews: [], captures: { total: 0, listed: 0 }, records: [], dashboards: [], evaluatedDashboards: [], activeMemorySystem: 'memory-forest',
  memoryStatuses: [{ kind: 'memory-forest', rootDir: '/f', fileCount: 1, pendingProposals: 0, currentRevision: '1' }], memoryProposals: [],
  jobs: [], runs: [], overlaps: [], channels: [], agentServices: [], grokBotBridge: { command: '' }, grokBotMcpConfig: { mcpServers: { solum: { type: 'http', url: 'http://localhost:47821/mcp' } } },
  exclusionRules: { excludeApps: [], excludeNotifications: { apps: [], keywords: [] } }, audit: [], computer,
  incognito: { chats: [], holds: { chats: 0, turns: 0, files: 0, unanswered: 0 }, mark: ':0' },
  capture: { supported: false, state: 'off', permission: 'unknown' },
})
const send = vi.fn(async (url: string, init: RequestInit = {}) => {
  const path = url.replace('/api/', '')
  if (path === 'bootstrap') return Response.json(bootstrap())
  if (path.startsWith('home/conversation')) return Response.json(homeSnapshot('key'))
  if (path === 'settings') { const patch = JSON.parse(init.body as string) as SettingsPatch; saves.push(patch); stored = mergeSettings(stored, patch); return Response.json({ settings: stored }) }
  if (path.startsWith('timeline')) return Response.json(path.includes('lines') ? { lines: [] } : { frames: [], older: false, newer: false })
  if (path === 'permissions') return Response.json({ since: '2026-12-01T00:00:00Z', permissions: [{ id: 'capture', kind: 'capture', name: '', level: 'on', tracked: false }], more: 0 })
  if (path.startsWith('conversations')) return Response.json({ conversations: [] })
  return Response.json({ error: 'Not for this test.' }, { status: 404 })
})

beforeEach(() => {
  stored = structuredClone(DEFAULT_SOLUM_SETTINGS); stored.general.onboardingCompleted = true; stored.general.language = 'en'; computer = wayland; saves = []
  vi.stubGlobal('fetch', send)
  window.matchMedia = vi.fn(() => Object.assign(new EventTarget(), { matches: false })) as unknown as typeof window.matchMedia
  HTMLDialogElement.prototype.showModal = function () { this.open = true }
  HTMLDialogElement.prototype.close = function () { this.open = false }
  localStorage.clear()
  act(() => { initializeTheme().syncFromSettings(stored.appearance); initializeI18n().syncFromSettings(stored.general) })
})
afterEach(async () => {
  // What is imported or asked for in the background may still arrive.
  cleanup(); await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)) })
  showWorkspace(undefined); send.mockClear(); vi.unstubAllGlobals(); vi.restoreAllMocks()
})

/** Also what only a screen reader gets or a pointer shows. */
const onScreen = () => [document.body.textContent, ...[...document.querySelectorAll('[title],[aria-label],[placeholder]')].flatMap(item => ['title', 'aria-label', 'placeholder'].map(name => item.getAttribute(name) ?? ''))].join('\n')
const open = async () => { render(<App/>); await screen.findByText('Solum', { selector: '.brand span' }); await act(async () => {}) }
const button = (name: string | RegExp) => screen.getByRole('button', { name })
const native = (invoke = vi.fn(async (_command: string, args?: Record<string, unknown>): Promise<unknown> => args?.shortcut ? { active: true, reason: 'active' } : { active: false, reason: 'disabled' })) => {
  vi.stubGlobal('__TAURI_INTERNALS__', { transformCallback: () => 1, invoke: async (command: string, args?: Record<string, unknown>) => command.startsWith('plugin:') ? 1 : invoke(command, args) })
  vi.stubGlobal('__TAURI_EVENT_PLUGIN_INTERNALS__', { unregisterListener: () => {} })
  return invoke
}
const settle = () => act(async () => { for (let i = 0; i < 4; i++) await new Promise(resolve => setTimeout(resolve, 8)) })
const switches = ['globalShortcut', 'quickCaptureShortcut', 'captionsShortcut', 'answerShortcut'].map(setting => `settings-general-${setting}-anywhere`)
/** The frozen screen is only in the Mac app (#954). */
const macSwitches = [...switches, 'settings-general-freezeShortcut-anywhere']
const there = (...found: string[]) => found.filter(id => document.getElementById(id))

describe('Solum on a computer that is no Mac', () => {
  it('names nothing of a Mac and promises no capture, in every view, setting and topic of Help, and in each language', async () => {
    // Chosen on a Mac, before the workspace came here.
    stored.connections.repriseCaptureEnabled = true
    for (const [name, here] of Object.entries(others)) for (const locale of ['en', 'ko', 'ja'] as const) {
      computer = here; stored.general.language = locale
      const t = (key: MessageKey) => translate(locale, key), seen: string[] = []
      native(); await open(); await settle()
      const look = () => seen.push(onScreen())
      for (const { label } of navigation) {
        if (label === 'Usage') continue
        fireEvent.click(within(document.querySelector<HTMLElement>('#workspace-sidebar nav')!).getByRole('button', { name: t(label) })); await act(async () => {}); look()
      }
      fireEvent.click(document.querySelector('.settings-entry')!)
      for (const { id } of settingsTabs) { fireEvent.click(document.getElementById('settings-tab-' + id)!); await act(async () => {}); look() }
      fireEvent.keyDown(document.body, { key: 'Escape' })
      fireEvent.click(document.querySelectorAll('.toolbar-actions button[aria-haspopup="dialog"]')[2]!); await act(async () => {}); look()
      expect(document.querySelector('.timeline-empty')?.textContent, name).toBe(t('No captures') + t('Solum cannot capture the screen of this computer. Captures from an import or a backup appear here.'))
      const all = seen.join('\n')
      if (locale === 'en') expect(ONLY_THERE.exec(all)?.[0], name).toBeUndefined()
      expect(macTexts.map(t).filter(text => all.includes(text)), name + locale).toEqual([])
      for (const promise of ['No captures yet', 'Set up screen recording', 'Record the screen', 'Only the Mac app can record the screen.', 'Permission of macOS', 'Capture interval (sec)', 'Apple device connections',
        'Skip capture while a password field is active', 'Shrink old capture pictures (days)', 'Pictures and text of the whole screen in use, while recording is on.', 'Transcript and summary after a recording', 'After a normal Stop, Solum tries to transcribe and summarize on this computer only, if local speech recognition is allowed. You can turn this off in Settings.', 'Waiting until you leave: capture and OCR, the recording of meetings and their completion, scheduled jobs, messengers, the inbox for agents, changes by agents, Task proposals, imports, and tools of MCP servers.'] as const)
        expect(all.includes(t(promise)), `${name} ${locale}: ${promise}`).toBe(false)
      cleanup(); await settle()
    }
    for (const topic of helpTopics) for (const text of topic.text) expect(text, topic.id).not.toMatch(ONLY_THERE)
    // Nothing of it was changed for the way back.
    expect([saves, stored.connections.repriseCaptureEnabled]).toEqual([[], true])
  }, 90_000)

  it('looks as before on a Mac', async () => {
    computer = mac; native(); await open(); await settle()
    fireEvent.click(document.querySelector('.settings-entry')!); fireEvent.click(document.getElementById('settings-tab-shortcuts')!)
    expect(there(...macSwitches)).toEqual(macSwitches)
    screen.getByText(/Command\+Shift\+C no longer works in Finder/)
    fireEvent.click(document.getElementById('settings-tab-advanced')!)
    expect(there('settings-advanced-shrinkCapturePicturesDays')).toHaveLength(1)
    fireEvent.click(document.getElementById('settings-tab-privacy')!); await act(async () => {})
    expect(there('settings-privacy-skipSecureFields', 'settings-privacy-meetingAutoSummary')).toHaveLength(2)
    // This solumd was not started by the Mac app, so there is no switch that would do nothing.
    screen.getByText('Only the Mac app can record the screen.'); expect(screen.queryByRole('switch', { name: 'Record the screen' })).toBeNull()
    expect(screen.getByText('Screen Recording')).toBeTruthy()
    fireEvent.keyDown(document.body, { key: 'Escape' }); fireEvent.click(button('Timeline'))
    expect(await screen.findByRole('heading', { name: 'No captures yet' })).toBeTruthy()
  })

  it('says in Setup nothing of a capture or of a Mac', async () => {
    stored.general.onboardingCompleted = false; await act(async () => { render(<App/>) })
    await screen.findByRole('dialog', { name: 'Setup Wizard' })
    expect(onScreen()).not.toMatch(ONLY_THERE)
    expect(onScreen()).not.toMatch(/captur/i)
  })

  it('names the same key in Help, on the buttons and for a screen reader, and it works', async () => {
    for (const [platform, keys] of [['Linux x86_64', ['Ctrl+,', 'Control+,', 'Ctrl+Shift+S', 'Control+Shift+S', 'Ctrl+Shift+I', 'Control+Shift+I', 'Ctrl+K', 'Control+K']], ['Win32', ['Ctrl+,', 'Control+,', 'Ctrl+Shift+S', 'Control+Shift+S', 'Ctrl+Shift+I', 'Control+Shift+I', 'Ctrl+K', 'Control+K']],
      ['MacIntel', ['⌘,', 'Meta+,', '⌘⌥S', 'Meta+Alt+S', '⌘⌥I', 'Meta+Alt+I', '⌘K', 'Meta+K']]] as const) {
      vi.spyOn(navigator, 'platform', 'get').mockReturnValue(platform)
      computer = platform === 'MacIntel' ? mac : platform === 'Win32' ? windows : wayland
      await open()
      const [settings, sidebar, inspector, palette] = [document.querySelector('.settings-entry')!, button('Toggle sidebar'), button('Toggle inspector'), document.querySelector('.command-palette-trigger')!]
      const inKeys = (title: string | null) => /\((.+)\)$/.exec(title ?? '')?.[1]
      expect([settings.querySelector('kbd')!.textContent, settings.getAttribute('aria-keyshortcuts'), inKeys(sidebar.getAttribute('title')), sidebar.getAttribute('aria-keyshortcuts'),
        inKeys(inspector.getAttribute('title')), inspector.getAttribute('aria-keyshortcuts'), palette.querySelector('kbd')!.textContent, palette.getAttribute('aria-keyshortcuts')]).toEqual(keys)
      fireEvent.keyDown(document.body, { key: '?', shiftKey: true })
      const help = within(screen.getByRole('dialog', { name: 'Solum Help' })), row = (does: string) => help.getByRole('rowheader', { name: does }).parentElement!.querySelector('kbd')!.textContent
      expect([row('Open or close Settings'), row('Show or hide the sidebar'), row('Show or hide the inspector'), row('Open or close the command palette')]).toEqual([keys[0], keys[2], keys[4], keys[6]])
      cleanup()
    }
    vi.spyOn(navigator, 'platform', 'get').mockReturnValue('Win32'); await open()
    const sidebar = document.getElementById('workspace-sidebar')!, inspector = document.getElementById('workspace-inspector')!, was = inspector.hidden
    fireEvent.keyDown(document.body, { key: 'S', code: 'KeyS', ctrlKey: true, shiftKey: true }); expect(sidebar.hidden).toBe(true)
    fireEvent.keyDown(document.body, { key: 'I', code: 'KeyI', ctrlKey: true, shiftKey: true }); expect(inspector.hidden).toBe(!was)
    fireEvent.keyDown(document.body, { key: 'ś', code: 'KeyS', ctrlKey: true, altKey: true }); fireEvent.keyDown(document.body, { key: 's', code: 'KeyS', metaKey: true, altKey: true }); expect(sidebar.hidden).toBe(true)
    fireEvent.keyDown(document.body, { key: ',', code: 'Comma', ctrlKey: true }); expect(screen.getByRole('dialog', { name: 'Settings' })).toBeTruthy()
    fireEvent.keyDown(document.body, { key: ',', code: 'Comma', ctrlKey: true }); expect(screen.queryByRole('dialog', { name: 'Settings' })).toBeNull()
  }, 20_000)
})

describe('a key for every app', () => {
  it('is promised by no switch under Wayland and asked for from no system, whatever was switched on before', async () => {
    const invoke = native()
    for (const { setEnabled } of [nativeCapturePreference, nativeTimelinePreference, captionsDevice.preference, nativeFreezePreference]) setEnabled(true)
    await open(); await settle()
    for (const command of ['set_quick_capture_shortcut', 'set_timeline_shortcut', 'set_captions_shortcut', 'set_answer_shortcut', 'set_freeze_shortcut'])
      expect(invoke.mock.calls.filter(([name]) => name === command).map(([, args]) => args!.shortcut).filter(Boolean), command).toEqual([])
    fireEvent.click(document.querySelector('.settings-entry')!); fireEvent.click(document.getElementById('settings-tab-shortcuts')!)
    expect(there(...switches)).toEqual([])
    expect(screen.getByText(/^This system has no key that works in every app\./).textContent).toContain(`“${translate('en', 'Write a note or a task')}”`)
    expect(onScreen()).not.toMatch(/In every app|no longer copies/)
  })
  it('is there on Windows and with X11, with what it can take from other apps there', async () => {
    for (const here of [windows, x11]) {
      computer = here; native(); nativeCapturePreference.setEnabled(true); await open(); await settle()
      fireEvent.click(document.querySelector('.settings-entry')!); fireEvent.click(document.getElementById('settings-tab-shortcuts')!)
      expect(there(...switches)).toEqual(switches)
      screen.getByText(/Ctrl\+Shift\+C no longer copies in most terminals/)
      expect(screen.queryByText(/^This system has no key/)).toBeNull()
      cleanup(); await settle()
    }
  })
  it('has the quick note of the tray in its place, once Setup is done', async () => {
    const invoke = native(), opened = () => invoke.mock.calls.filter(([name]) => name === 'open_quick_capture').length, press = async () => { act(() => { window.dispatchEvent(new Event('solum:tray-open-note')) }); await settle() }
    stored.general.onboardingCompleted = false; render(<App/>); await screen.findByRole('dialog', { name: 'Setup Wizard' }); await press(); expect(opened()).toBe(0); cleanup()
    stored.general.onboardingCompleted = true; await open(); await press(); expect(opened()).toBe(1)
    expect(screen.queryByRole('dialog', { name: 'Quick note' })).toBeNull()
    // Without its window, Solum itself takes the note.
    invoke.mockImplementation(async command => { if (command === 'open_quick_capture') throw new Error('no window') }); await press()
    expect(screen.getByRole('dialog', { name: 'Quick note' })).toBeTruthy()
  })
})

describe('captures that came from elsewhere', () => {
  it('are shown as ever on a computer that captures nothing', async () => {
    const frame = { id: 'c1', at: Date.parse('2026-12-20T10:00:00Z'), app: 'Notes', title: 'Launch checklist', text: 'Review it on Thursday', bookmarked: false }
    vi.spyOn(api, 'timeline').mockResolvedValue({ frames: [frame], older: false, newer: false })
    vi.spyOn(api, 'timelineLines').mockResolvedValue({ lines: [] })
    render(<ComputerHere value={wayland}><Timeline shortcut="CommandOrControl+Shift+Space" close={() => {}}/></ComputerHere>)
    await waitFor(() => expect(screen.getByText('Launch checklist')).toBeTruthy())
    expect(document.querySelector('.timeline-empty')).toBeNull()
    expect([...document.querySelectorAll('footer kbd')].map(key => key.textContent)).toEqual(['←', '→', 'Shift+←', 'Shift+→', 'Ctrl+Shift+Space'])
    expect(screen.getByRole('button', { name: '30 s', description: '30 seconds back (Shift+←)' })).toBeTruthy()
  })
})
