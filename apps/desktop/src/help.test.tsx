// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_SOLUM_SETTINGS, mergeSettings } from '../../../packages/core/src/settings/settings'
import type { SettingsPatch, SolumSettings } from '../../../packages/core/src/types'
import { showWorkspace, type Bootstrap } from './api'
import App, { navigation } from './App'
import { homeSnapshot } from './homeTestFixture'
import { reportDraft } from './components/ReportProblem'
import { settingsTabs } from './components/SettingsModal'
import { helpTopics } from './help'
import { initializeI18n, SUPPORTED_LOCALES, translate } from './i18n'
import { en, type MessageKey } from './i18n/locales/en'
import { initializeTheme } from './theme'

let stored: SolumSettings, key = 'key'
const bootstrap = (): Bootstrap => ({
  settings: structuredClone(stored), workspaceDir: '/workspace/solum', workspaceKey: key, databaseRights: 'private', nextRuns: {}, schedulerTimeZone: 'UTC',
  budget: { limitUsd: 0, spentUsd: 0, callsWithoutCost: 0, since: '2026-12-01T00:00:00Z', resetsAt: '2027-01-01T00:00:00Z', warning: false, usedUp: false, models: [] },
  models: [], savedViews: [], captures: { total: 0, listed: 0 }, records: [], dashboards: [], evaluatedDashboards: [], activeMemorySystem: 'memory-forest',
  memoryStatuses: [{ kind: 'memory-forest', rootDir: '/f', fileCount: 1, pendingProposals: 0, currentRevision: '1' }], memoryProposals: [],
  jobs: [], runs: [], overlaps: [], channels: [], agentServices: [], grokBotBridge: { command: '' }, grokBotMcpConfig: { mcpServers: { solum: { type: 'http', url: 'http://localhost:47821/mcp' } } },
  exclusionRules: { excludeApps: [], excludeNotifications: { apps: [], keywords: [] } }, audit: [],
  repriseStatus: { enabled: false, capturing: false, stage: 'staged', platform: 'linux', platformSupported: true, nativeBackendAvailable: false, requiredPermissions: [], note: 'Staged', config: { enabled: false, captureScreen: true, captureAudio: false, intervalSeconds: 10 } },
})
/** What solumd answers. The real api.ts asks it, so these tests see every request that leaves the app. */
let answer: (body: { description: string; parts: string[] }) => Response | Promise<Response>
const send = vi.fn(async (url: string, init: RequestInit = {}) => {
  const path = url.replace('/api/', ''), body = init.body ? JSON.parse(init.body as string) : undefined
  if (path === 'bootstrap') return Response.json(bootstrap())
  if (path === 'home/conversation') return Response.json(homeSnapshot(key))
  if (path === 'problem-report') return answer(body)
  if (path === 'settings') { stored = mergeSettings(stored, body as SettingsPatch); return Response.json({ settings: stored }) }
  if (path === 'notices') return Response.json({ notices: [], unchecked: [] })
  if (path.startsWith('conversations')) return Response.json({ conversations: [] })
  return Response.json({ error: 'Not for this test.' }, { status: 404 })
})
const reports = () => send.mock.calls.filter(([url]) => url === '/api/problem-report').map(([, init]) => ({ headers: init!.headers, ...JSON.parse(init!.body as string) }))

beforeEach(() => {
  stored = structuredClone(DEFAULT_SOLUM_SETTINGS); stored.general.onboardingCompleted = true
  answer = ({ description, parts }) => Response.json({ report: `Report\n\n${description}\n${parts.join()}\n` })
  vi.stubGlobal('fetch', send)
  window.matchMedia = vi.fn(() => Object.assign(new EventTarget(), { matches: false })) as unknown as typeof window.matchMedia
  HTMLDialogElement.prototype.showModal = function () { this.open = true }
  HTMLDialogElement.prototype.close = function () { this.open = false }
  localStorage.clear(); Object.assign(reportDraft, { workspace: '', text: '' }); key = 'key'
  act(() => { initializeTheme().syncFromSettings(stored.appearance); initializeI18n().syncFromSettings({ ...stored.general, language: 'en' }) })
  stored.general.language = 'en'
})
afterEach(() => { cleanup(); showWorkspace(undefined); send.mockClear(); vi.unstubAllGlobals(); vi.restoreAllMocks(); Reflect.deleteProperty(navigator, 'clipboard') })

const open = async () => { render(<App/>); await screen.findByRole('heading', { name: 'Home', level: 1 }) }
const help = () => screen.queryByRole('dialog', { name: 'Solum Help' })
const inHelp = () => within(help()!)
const press = (key: string, more: KeyboardEventInit = {}) => fireEvent.keyDown(document.activeElement!, { key, ...more })
const button = (name: string) => screen.getByRole('button', { name })
const keysOf = (does: string) => [...inHelp().getByRole('rowheader', { name: new RegExp('^' + does) }).parentElement!.querySelectorAll('kbd')].map(kbd => kbd.textContent)

describe('the topics of Help', () => {
  it('are one for every view and every tab of Settings', () => {
    expect(helpTopics.filter(({ id }) => id.startsWith('view:')).map(({ id }) => id)).toEqual(navigation.map(({ label }) => 'view:' + label))
    expect(helpTopics.filter(({ id }) => id.startsWith('settings:')).map(({ id, title }) => [id, title])).toEqual(settingsTabs.map(({ id, title }) => ['settings:' + id, title]))
  })
  it('are short, in every language, and call what is on the screen as it is called there', () => {
    const quoted = /“([^”]+)”/g
    for (const { id, text } of helpTopics) {
      expect(text.join(' ').length, id).toBeLessThan(700)
      for (const part of text) for (const locale of SUPPORTED_LOCALES) {
        if (locale !== 'en') expect(translate(locale, part), id).not.toBe(part)
        for (const [, name] of part.matchAll(quoted)) {
          expect(Object.hasOwn(en, name!), `${id}: ${name}`).toBe(true)
          expect(translate(locale, part), id).toContain(translate(locale, name as MessageKey))
        }
      }
    }
  })
})

describe('the Help window', () => {
  it('opens on the topic of each view, closes with Escape and gives the focus back', async () => {
    await open()
    for (const { label } of navigation) {
      fireEvent.click(label === 'Usage' ? screen.getByRole('button', { name: /Open usage dashboard/ }) : within(screen.getByRole('navigation', { name: 'Workspace navigation' })).getByRole('button', { name: label }))
      const opener = button('Help: ' + label)
      opener.focus(); fireEvent.click(opener)
      expect(inHelp().getByRole('heading', { name: label, level: 2 })).toBeTruthy()
      const pane = inHelp().getByRole('region', { name: label })
      expect(document.activeElement).toBe(pane)
      expect(pane.textContent).toBe(helpTopics.find(({ id }) => id === 'view:' + label)!.text.join(''))
      press('Escape')
      expect(help()).toBeNull()
      await waitFor(() => expect(document.activeElement).toBe(opener))
    }
  }, 20_000)
  it('opens on the topic of each tab of Settings, and leaves Settings open behind it', async () => {
    await open()
    fireEvent.click(button('Settings ' + 'Win+,'))
    for (const { title } of settingsTabs) {
      const settings = within(screen.getByRole('dialog', { name: 'Settings' }))
      fireEvent.click(settings.getByRole('tab', { name: title }))
      const opener = settings.getByRole('button', { name: 'Help: ' + title })
      opener.focus(); fireEvent.click(opener)
      expect(inHelp().getByRole('region', { name: title })).toBeTruthy()
      press('Escape')
      expect([help(), !!screen.queryByRole('dialog', { name: 'Settings' })]).toEqual([null, true])
      await waitFor(() => expect(document.activeElement).toBe(opener))
    }
    press('Escape')
    expect(screen.queryByRole('dialog', { name: 'Settings' })).toBeNull()
  })
  it('goes from topic to topic, with a name on every button, and closes with its button', async () => {
    await open()
    fireEvent.click(button('Help: Home'))
    const topics = inHelp().getByRole('navigation', { name: 'Help topics' })
    const models = within(within(topics).getByRole('group', { name: 'First steps' })).getByRole('button', { name: 'Connect a model' })
    models.focus(); fireEvent.click(models)
    expect([models.getAttribute('aria-current'), document.activeElement === models]).toEqual(['page', true])
    expect(inHelp().getByRole('region', { name: 'Connect a model' }).textContent).toContain('sign in to it in a terminal')
    for (const each of inHelp().getAllByRole('button')) expect(each.getAttribute('aria-label') || each.textContent).toBeTruthy()
    fireEvent.click(inHelp().getByRole('button', { name: 'Close' }))
    expect(help()).toBeNull()
  })
  it('can be found in the command palette, and the focus goes back to before the palette', async () => {
    await open()
    for (const [words, option, title] of [['report a problem', 'Report a problem', 'Report a problem'], ['keyboard shortcuts', 'Keyboard shortcuts', 'Keyboard shortcuts'], ['help scheduler', 'Help: Scheduler', 'Scheduler'], ['solum help', 'Solum Help', 'Connect a model']] as const) {
      const from = button('Refresh workspace')
      from.focus(); press('k', { ctrlKey: true })
      fireEvent.change(await screen.findByRole('combobox', { name: 'Command palette' }), { target: { value: words } })
      const found = [...document.querySelectorAll('.command-palette-option')].find(item => item.querySelector('.command-palette-title')!.textContent === option)!
      await act(async () => { fireEvent.click(found) })
      expect(inHelp().getByRole('region', { name: title })).toBeTruthy()
      expect(screen.queryByRole('dialog', { name: 'Command palette' })).toBeNull()
      press('Escape')
      await waitFor(() => expect(document.activeElement).toBe(from))
    }
  })
})

describe('the list of shortcuts', () => {
  it('opens with ? when no field has the focus, and only then', async () => {
    await open()
    const composer = screen.getByRole('textbox', { name: 'Message Solum' })
    composer.focus(); press('?', { shiftKey: true }); expect(help()).toBeNull()
    composer.blur(); press('?', { shiftKey: true, isComposing: true }); press('?', { metaKey: true }); expect(help()).toBeNull()
    press('?', { shiftKey: true })
    expect(document.activeElement).toBe(inHelp().getByRole('region', { name: 'Keyboard shortcuts' }))
    // Again from another place of the window. The focus stays in it.
    fireEvent.click(inHelp().getByRole('button', { name: 'Report a problem' }))
    act(() => inHelp().getByRole('region', { name: 'Report a problem' }).focus()); press('?')
    expect(document.activeElement).toBe(inHelp().getByRole('region', { name: 'Keyboard shortcuts' }))
    press('Escape'); expect(help()).toBeNull()
  })
  it('shows the keys as they are set now, also those that change while it is open, and they are what works', async () => {
    stored.general.quickCaptureShortcut = 'Control+Alt+Y'
    await open(); press('?')
    expect([keysOf('Write a note or a task'), keysOf('Open or close the timeline'), keysOf('Open or close the command palette'), keysOf('Next result')]).toEqual([['Ctrl+Alt+Y'], ['Ctrl+Shift+Space'], ['Ctrl+K'], ['↓', 'Tab', 'Ctrl+N']])
    stored.general.quickCaptureShortcut = 'Alt+F2'
    await act(async () => { fireEvent.focus(window) })
    await waitFor(() => expect(keysOf('Write a note or a task')).toEqual(['Alt+F2']))
    press('Escape'); press('F2', { code: 'F2', altKey: true })
    expect(screen.getByRole('dialog', { name: 'Quick capture' })).toBeTruthy()
  })
  it('writes them as a Mac does on a Mac', async () => {
    vi.spyOn(navigator, 'platform', 'get').mockReturnValue('MacIntel')
    await open(); press('?')
    expect([keysOf('Write a note or a task'), keysOf('Open or close Settings'), keysOf('Show or hide the sidebar'), keysOf('30 seconds back')]).toEqual([['⌘⇧C'], ['⌘,'], ['⌘⌥S'], ['⇧←']])
  })
})

describe('the tips', () => {
  const tips = () => screen.queryByRole('region', { name: 'Tips' })
  it('can be read, skipped for good and shown again from Help', async () => {
    await open()
    expect(document.activeElement).toBe(document.body)
    expect(tips()!.textContent).toContain('Press Ctrl+K to go to any view')
    fireEvent.click(button('Next tip')); expect(tips()!.textContent).toContain('Press Ctrl+Shift+C')
    fireEvent.click(button('Back')); expect(tips()!.textContent).toContain('Press Ctrl+K')
    await act(async () => { fireEvent.click(button('Skip the tips')) })
    await waitFor(() => expect(tips()).toBeNull())
    expect([stored.general.showTips, document.activeElement]).toEqual([false, button('Help: Home')])
    fireEvent.click(button('Help: Home'))
    await act(async () => { fireEvent.click(inHelp().getByRole('button', { name: 'Show the tips on Home again' })) })
    await waitFor(() => expect(tips()).toBeTruthy())
    expect([stored.general.showTips, inHelp().queryByRole('button', { name: /tips/ })]).toEqual([true, null])
  })
  it('end with the last one, and are only on Home', async () => {
    await open()
    fireEvent.click(within(screen.getByRole('navigation')).getByRole('button', { name: 'Rules' })); expect(tips()).toBeNull()
    fireEvent.click(within(screen.getByRole('navigation')).getByRole('button', { name: 'Home' }))
    while (screen.queryByRole('button', { name: 'Next tip' })) fireEvent.click(button('Next tip'))
    expect(tips()!.textContent).toContain('Press ? for all keyboard shortcuts.')
    await act(async () => { fireEvent.click(button('Done')) })
    await waitFor(() => expect(tips()).toBeNull())
  })
})

describe('the report about a problem', () => {
  const field = () => inHelp().getByRole('textbox', { name: 'What happened?' }) as HTMLTextAreaElement
  const text = () => inHelp().queryByRole('region', { name: 'Text of the report' })
  const show = () => act(async () => { fireEvent.click(inHelp().getByRole('button', { name: 'Show the report' })) })
  const write = (value: string) => fireEvent.change(field(), { target: { value } })
  const start = async () => { await open(); fireEvent.click(button('Help: Home')); fireEvent.click(inHelp().getByRole('button', { name: 'Report a problem' })) }

  it('is asked for only with a press, from this computer, with what was written and chosen', async () => {
    await start(); write('It stopped.')
    for (const box of inHelp().getAllByRole('checkbox')) expect((box as HTMLInputElement).checked).toBe(true)
    fireEvent.click(inHelp().getByRole('checkbox', { name: /^Setup health/ })); fireEvent.click(inHelp().getByRole('checkbox', { name: /^Settings/ }))
    expect(reports()).toEqual([])
    await show()
    expect(reports()).toEqual([{ headers: { 'Content-Type': 'application/json', 'X-Solum-Workspace': 'key', 'X-Solum-Request': '1' }, description: 'It stopped.', parts: ['system', 'counts', 'jobs'] }])
    expect(document.activeElement).toBe(text())
    // To solumd and nowhere else, before and after it was shown.
    fireEvent.click(inHelp().getByRole('button', { name: 'Copy' }))
    expect(send.mock.calls.every(([url]) => url.startsWith('/api/'))).toBe(true)
  })

  it('is shown, saved and copied as the same bytes', async () => {
    const exact = '  Bericht\r\n\n첫 줄 <b>“굵게”</b> &amp; 🌲\t\u00a0{name}\n\n'
    answer = () => Response.json({ report: exact })
    const files: Blob[] = [], names: string[] = []
    URL.createObjectURL = vi.fn((file: Blob) => { files.push(file); return 'blob:x' })
    URL.revokeObjectURL = vi.fn()
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) { names.push(this.download) })
    const writeText = vi.fn(async (_: string) => {})
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } })
    await start(); await show()
    expect(text()!.textContent).toBe(exact)
    fireEvent.click(inHelp().getByRole('button', { name: 'Save as a file' }))
    const saved = await new Promise<ArrayBuffer>(done => { const reader = new FileReader(); reader.onload = () => done(reader.result as ArrayBuffer); reader.readAsArrayBuffer(files[0]!) })
    expect(Buffer.from(saved).equals(Buffer.from(exact))).toBe(true)
    expect(names).toEqual([expect.stringMatching(/^solum-problem-report-\d{4}-\d\d-\d\d\.txt$/)])
    expect(inHelp().getByText(/should be in your downloads now/)).toBeTruthy()
    await act(async () => { fireEvent.click(inHelp().getByRole('button', { name: 'Copy' })) })
    expect(writeText).toHaveBeenCalledExactlyOnceWith(exact)
    expect(inHelp().getByText('Copied')).toBeTruthy()
    writeText.mockRejectedValueOnce(Error('no'))
    await act(async () => { fireEvent.click(inHelp().getByRole('button', { name: 'Copy' })) })
    expect(inHelp().getByText('Select and copy manually')).toBeTruthy()
    expect(reports()).toHaveLength(1)
  })

  it('goes from the screen when something changes, and one that comes too late never gets there', async () => {
    await start(); await show(); expect(text()).toBeTruthy()
    write('More'); expect([text(), inHelp().queryByRole('button', { name: 'Save as a file' })]).toEqual([null, null])
    expect(inHelp().getByText('You changed something. Show the report again.')).toBeTruthy()
    const waiting: ((response: Response) => void)[] = []
    answer = () => new Promise(resolve => waiting.push(resolve))
    await show(); expect(inHelp().getByRole('button', { name: 'Making the report…' })).toBeTruthy()
    fireEvent.click(inHelp().getByRole('button', { name: 'Making the report…' }))
    fireEvent.click(inHelp().getByRole('checkbox', { name: /^Counts/ }))
    await show()
    await act(async () => waiting[0]!(Response.json({ report: 'Old' }))); expect(text()).toBeNull()
    await act(async () => waiting[1]!(Response.json({ report: 'New' }))); expect(text()!.textContent).toBe('New')
    expect(reports().map(({ parts }) => parts.includes('counts'))).toEqual([true, true, false])
  })

  it('never takes what was written about one workspace into the report about another, and keeps it within the same', async () => {
    const again = () => { fireEvent.click(button('Help: Home')); fireEvent.click(inHelp().getByRole('button', { name: 'Report a problem' })) }
    await start(); write('Only about the first')
    press('Escape'); again()
    expect(field().value).toBe('Only about the first')
    // Another workspace is open now, or this one was restored. The window of Help is still there.
    key = 'other'
    fireEvent.click(button('Refresh workspace'))
    await waitFor(() => expect(field().value).toBe(''))
    await show()
    expect(reports().map(({ description }) => description)).toEqual([''])
    write('About the second')
    // Coming back brings nothing back, also while the window was closed.
    press('Escape')
    key = 'key'
    fireEvent.click(button('Refresh workspace'))
    await act(async () => {})
    again()
    expect(field().value).toBe('')
  })

  it('says when it could not be made, and never loses what was written', async () => {
    answer = () => Response.json({ error: 'Internal error.' }, { status: 500 })
    await start(); write('It took me long to write this.'); await show()
    expect(inHelp().getByRole('alert').textContent).toBe('Internal error.')
    press('Escape')
    fireEvent.click(button('Help: Home')); fireEvent.click(inHelp().getByRole('button', { name: 'Report a problem' }))
    expect(field().value).toBe('It took me long to write this.')
    expect(localStorage.length === 0 || !JSON.stringify({ ...localStorage }).includes('It took me')).toBe(true)
  })

  it('can be reached from Settings, Privacy, which says that nothing is sent', async () => {
    await open(); fireEvent.click(button('Settings Win+,')); fireEvent.click(screen.getByRole('tab', { name: 'Privacy & Security' }))
    expect(screen.getByText(/^Solum never sends diagnostics\./)).toBeTruthy()
    fireEvent.click(button('Report a problem'))
    expect(inHelp().getByText(/sends it nowhere/)).toBeTruthy()
  })
})
