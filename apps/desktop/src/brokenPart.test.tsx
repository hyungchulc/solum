// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { createElement, useEffect, type ComponentType } from 'react'
import { renderToString } from 'react-dom/server'
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest'
import axe from 'axe-core'
import { api, type Bootstrap } from './api'
import App, { navigation } from './App'
import { LastNet, lastTexts } from './components/LastNet'
import { NativeQuickCaptureWindow } from './components/NativeQuickCaptureWindow'
import { NativeTimelineWindow } from './components/NativeTimelineWindow'
import { Part } from './components/Part'
import { faultOf, keptWords, shortReport } from './faults'
import { mockHome } from './homeTestFixture'
import { initializeI18n, SUPPORTED_LOCALES, translate } from './i18n'
import { nativeQuickCapture } from './nativeQuickCapture'
import { nativeTimelineWindow } from './nativeTimelineWindow'
import { DEFAULT_SOLUM_SETTINGS } from '../../../packages/core/src/settings/settings'

/** The parts that fail now, by the name of their component, and how often each was drawn. A made-up name stands for the user's data. */
const state = vi.hoisted(() => ({ broken: new Set<string>(), drawn: new Map<string, number>() }))
const SECRET = 'Mirabel Quint'
const breakable = vi.hoisted(() => async (original: () => Promise<unknown>, ...names: string[]) => {
  const actual = await original() as Record<string, unknown>
  const { createElement } = await import('react')
  return { ...actual, ...Object.fromEntries(names.map(name => [name, (props: object) => {
    state.drawn.set(name, (state.drawn.get(name) ?? 0) + 1)
    if (state.broken.has(name)) throw new TypeError('Mirabel Quint cannot be read')
    return createElement(actual[name] as ComponentType, props)
  }])) }
})
vi.mock('./components/HomeView', original => breakable(original, 'HomeView'))
vi.mock('./components/RulesView', original => breakable(original, 'RulesView'))
vi.mock('./components/OneDbView', original => breakable(original, 'OneDbView'))
vi.mock('./components/MemoryView', original => breakable(original, 'MemoryView'))
vi.mock('./components/MeetingsView', original => breakable(original, 'MeetingsView'))
vi.mock('./components/SchedulerView', original => breakable(original, 'SchedulerView'))
vi.mock('./components/ConnectionsView', original => breakable(original, 'ConnectionsView'))
vi.mock('./components/SecurityView', original => breakable(original, 'SecurityView'))
vi.mock('./components/UsageView', original => breakable(original, 'UsageView'))
vi.mock('./components/WorkspaceFacts', original => breakable(original, 'WorkspaceFacts'))
vi.mock('./components/LiveActivity', original => breakable(original, 'LiveActivity'))
vi.mock('./components/SettingsModal', original => breakable(original, 'SettingsModal'))
vi.mock('./components/HelpWindow', original => breakable(original, 'HelpWindow'))
vi.mock('./components/CommandPalette', original => breakable(original, 'CommandPalette'))
vi.mock('./components/QuickCapture', original => breakable(original, 'QuickCapture'))
vi.mock('./components/Timeline', original => breakable(original, 'Timeline'))
vi.mock('./components/Captions', original => breakable(original, 'Captions'))
vi.mock('./components/NotesEditor', original => breakable(original, 'NotesEditor'))
vi.mock('./components/NoticeCenter', original => breakable(original, 'NoticeCenter'))

const views: Record<typeof navigation[number]['label'], string> = { Home: 'HomeView', 'One DB': 'OneDbView', Memory: 'MemoryView', Meetings: 'MeetingsView', Scheduler: 'SchedulerView', Rules: 'RulesView', Connections: 'ConnectionsView', Usage: 'UsageView', Security: 'SecurityView' }
const fixture = (): Bootstrap => ({
  settings: { ...structuredClone(DEFAULT_SOLUM_SETTINGS), general: { ...DEFAULT_SOLUM_SETTINGS.general, onboardingCompleted: true } },
  budget: { limitUsd: 0, spentUsd: 0, callsWithoutCost: 0, since: '2026-12-01T00:00:00Z', resetsAt: '2027-01-01T00:00:00Z', warning: false, usedUp: false, models: [] },
  databaseRights: 'private', nextRuns: {}, schedulerTimeZone: 'UTC', workspaceDir: '/tmp/solum-test', workspaceKey: 'key',
  models: [{ id: 'solum-local', name: 'Solum Local', kind: 'builtin', available: true, note: '' }],
  savedViews: [], captures: { total: 0, listed: 0 }, records: [], dashboards: [], evaluatedDashboards: [], activeMemorySystem: 'memory-forest',
  memoryStatuses: [{ kind: 'memory-forest', rootDir: '/memory/forest', fileCount: 1, pendingProposals: 0, currentRevision: 'r' }], memoryProposals: [],
  jobs: [], runs: [], overlaps: [], channels: [], agentServices: [], grokBotBridge: { command: 'ssh' }, grokBotMcpConfig: { mcpServers: { solum: { type: 'http', url: 'http://127.0.0.1:47821/mcp' } } },
  exclusionRules: { excludeApps: [], excludeNotifications: { apps: [], keywords: [] } }, incognito: { chats: [], holds: { chats: 0, turns: 0, files: 0, unanswered: 0 }, mark: ':0' },
  capture: { supported: false, state: 'off', permission: 'unknown' }, audit: [],
})
const FAILED = 'Something went wrong here, and the rest of Solum still works.', AGAIN = 'It went wrong again here, and the rest of Solum still works.'
const settle = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 20)) })
const start = async () => { const shown = render(<App/>); await screen.findByRole('navigation', { name: 'Workspace navigation' }); await settle(); return shown }
const go = async (page: string) => {
  const name = page === 'Home' ? /^Home$/ : page
  fireEvent.click(page === 'Usage' ? screen.getByRole('button', { name: /Open usage dashboard/ }) : within(screen.getByRole('navigation', { name: 'Workspace navigation' })).getByRole('button', { name }))
  await settle()
}
const sentence = (text = FAILED) => screen.getByText(text)
const press = async (name: string | RegExp, within_: HTMLElement = document.body) => { fireEvent.click(within(within_).getByRole('button', { name })); await settle() }
let told: MockInstance<typeof api.noteFault>

beforeEach(() => {
  state.broken.clear(); state.drawn.clear(); keptWords.clear()
  mockHome('key')
  vi.spyOn(api, 'bootstrap').mockImplementation(async () => fixture())
  told = vi.spyOn(api, 'noteFault').mockRejectedValue(new Error('404'))
  // Whatever else a view asks for has no answer here, and is not what this is about.
  vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('No solumd here') }))
  vi.spyOn(api, 'rules').mockResolvedValue({ rules: [] }); vi.spyOn(api, 'ruleVersions').mockResolvedValue({ versions: [] })
  vi.spyOn(console, 'error').mockImplementation(() => {})
  window.matchMedia = vi.fn(() => Object.assign(new EventTarget(), { matches: false, media: '' })) as unknown as typeof window.matchMedia
  HTMLDialogElement.prototype.showModal = function () { this.open = true }
  HTMLDialogElement.prototype.close = function () { this.open = false }
  HTMLCanvasElement.prototype.getContext = (() => null) as never
  localStorage.clear(); act(() => initializeI18n().setPreference('en'))
})
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks() })

describe('a view that fails', () => {
  it.each(navigation.map(({ label }) => label))('leaves the sidebar and the other views alone: %s', async page => {
    state.broken.add(views[page]); await start(); if (page !== 'Home') await go(page)
    // The usage is loaded only when it is opened.
    await waitFor(() => expect(document.activeElement).toBe(sentence()))
    expect(sentence().getAttribute('role')).toBe('alert')
    expect(document.body.textContent).not.toContain(SECRET)
    // Another view, and also one that is in the same place of the list.
    for (const other of ['Rules', 'Scheduler', 'Security', 'Home'].filter(name => name !== page)) {
      await go(other)
      expect(screen.getByRole('heading', { level: 1 }).textContent).toBe(other)
      expect(screen.queryAllByText(FAILED).filter(found => !found.closest('[hidden]'))).toEqual([])
    }
    await go(page); expect(document.activeElement).toBe(sentence())
  })

  it('shows itself again after “Try again” when it works by then, and does not go round when it does not', async () => {
    state.broken.add('RulesView'); await start(); await go('Rules')
    const before = state.drawn.get('RulesView')!
    await press('Try again')
    expect(document.activeElement).toBe(sentence(AGAIN)); expect(screen.queryByText(FAILED)).toBeNull()
    // React draws a part a second time before it gives up. Nothing after that.
    const after = state.drawn.get('RulesView')!
    expect(after - before).toBeLessThanOrEqual(2)
    await act(async () => { window.dispatchEvent(new Event('focus')) }); await settle()
    expect(state.drawn.get('RulesView')).toBe(after)
    state.broken.clear(); await press('Try again')
    screen.getByRole('button', { name: 'Save rules' })
    expect(document.activeElement).toBe(document.getElementById('main-content'))
  })

  it('does the same for a mistake in an effect', async () => {
    let bad = true
    const Late = () => { useEffect(() => { if (bad) throw new RangeError(SECRET) }); return <p>Works</p> }
    render(<Part kind="page"><Late/></Part>)
    sentence(); await press('Try again'); sentence(AGAIN)
    bad = false; await press('Try again'); screen.getByText('Works')
  })

  it('opens the report in Help', async () => {
    state.broken.add('MeetingsView'); await start(); await go('Meetings'); await press('Report a problem')
    within(screen.getByRole('dialog', { name: 'Solum Help' })).getByRole('heading', { name: 'Report a problem' })
  })

  it('does not take the focus from what somebody is writing elsewhere', async () => {
    const page = (fails: boolean) => { const Now = () => { if (fails) throw new Error(SECRET); return null }; return <><input aria-label="Mine"/><Part kind="inspector"><Now/></Part></> }
    const { rerender } = render(page(false)); screen.getByLabelText('Mine').focus()
    rerender(page(true)); sentence(); expect(document.activeElement).toBe(screen.getByLabelText('Mine'))
  })

  it('has no violations of accessibility rules', async () => {
    state.broken.add('MemoryView'); await start(); await go('Memory')
    const { violations } = await axe.run(document.body, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] }, rules: { 'color-contrast': { enabled: false } } })
    expect(violations.map(({ id }) => id)).toEqual([])
  })
})

it('keeps chat usable when Home workspace facts fail and leaves other pages free of the inspector', async () => {
  vi.stubGlobal('innerWidth', 1400)
  state.broken.add('WorkspaceFacts'); await start()
  const inspector = document.getElementById('workspace-inspector')!
  if (inspector.hidden) await press('Toggle inspector')
  within(inspector).getByText(FAILED); expect(document.querySelector('[data-home-composer]')).not.toBeNull()
  state.broken.clear(); await press('Try again', inspector)
  within(inspector).getByText('Your local workspace')
  await go('Rules')
  expect(inspector.hidden).toBe(true)
  expect(screen.queryByRole('button', { name: 'Toggle inspector' })).toBeNull()
  expect(within(inspector).queryByText('Your local workspace')).toBeNull()
  screen.getByRole('button', { name: 'Save rules' })
  await go('Home')
  expect(inspector.hidden).toBe(false)
  within(inspector).getByText('Your local workspace')
})

describe('a dialog that fails', () => {
  it.each([['SettingsModal', /^Settings/], ['CommandPalette', /Open command palette/], ['QuickCapture', 'Quick note'], ['Timeline', 'Timeline'], ['HelpWindow', 'Help: Home']] as const)('can be closed, and the window works on: %s', async (name, opener) => {
    state.broken.add(name); await start(); await press(opener)
    const dialog = screen.getByRole('dialog', { name: 'Something went wrong' })
    expect(document.activeElement).toBe(within(dialog).getByText(FAILED))
    if (name === 'HelpWindow') {
      // Help cannot take it, so a short one is made here.
      await press('Report a problem', dialog); expect(dialog.textContent).toMatch(/Kind: TypeError/); expect(dialog.textContent).not.toContain(SECRET)
    }
    await press('Close', dialog); expect(screen.queryByRole('dialog')).toBeNull()
    await go('Rules'); screen.getByRole('button', { name: 'Save rules' })
    state.broken.clear(); await press(name === 'HelpWindow' ? 'Help: Rules' : opener)
    expect(screen.queryByText(FAILED)).toBeNull()
  })

  it('leaves the captions beside the workspace instead of over it', async () => {
    state.broken.add('Captions'); await start(); await press('Live captions')
    sentence(); expect(screen.queryByRole('dialog')).toBeNull()
    await press('Close', sentence().closest<HTMLElement>('.refresh-notice')!); expect(screen.queryByText(FAILED)).toBeNull()
  })

  it('leaves the view that has opened it', async () => {
    state.broken.add('NotesEditor'); await start(); await go('One DB')
    fireEvent.click(screen.getAllByRole('button', { name: /New Record/i })[0]!); await settle()
    await press('Close', screen.getByRole('dialog', { name: 'Something went wrong' }))
    expect(screen.queryByText(FAILED)).toBeNull(); screen.getByRole('radio', { name: 'Table' })
  })
})

it('has a part around every dialog that a view opens', () => {
  const folder = join(import.meta.dirname, 'components')
  const files = readdirSync(folder).filter(name => name.endsWith('.tsx') && name !== 'Part.tsx').map(name => ({ name, text: readFileSync(join(folder, name), 'utf8') })).filter(({ text }) => text.includes('return <Modal'))
  expect(files.length).toBeGreaterThan(5)
  // As many as there are components that are nothing but a dialog.
  expect(files.filter(({ text }) => text.split('return <Modal').length > text.split('= dialogPart(').length).map(({ name }) => name)).toEqual([])
})

it('can close a small window of its own, also with Escape, and makes the report there', async () => {
  const close = vi.fn()
  render(<Part kind="window" close={close}>{createElement(() => { throw new Error(SECRET) })}</Part>)
  await press('Report a problem'); expect(document.body.textContent).toContain('Kind: Error'); expect(document.body.textContent).not.toContain(SECRET)
  await press('Close'); fireEvent.keyDown(window, { key: 'Escape' }); expect(close).toHaveBeenCalledTimes(2)
})

it('shows the timeline window and the quick capture window with the sentence, and closes them', async () => {
  const ready = vi.spyOn(nativeTimelineWindow, 'ready').mockResolvedValue(), close = vi.spyOn(nativeTimelineWindow, 'close').mockResolvedValue(), hide = vi.spyOn(nativeQuickCapture, 'hide').mockResolvedValue(undefined as never)
  vi.spyOn(api, 'timelineContext').mockResolvedValue({ workspaceKey: 'key', shortcut: 'Command+Shift+Space', language: 'en', homeLocalOnly: false, defaultModel: 'auto', pictureOutside: '', identity: { assistantName: '', assistantIcon: 'solum' }, appearance: DEFAULT_SOLUM_SETTINGS.appearance, voice: { language: '', elsewhere: false, privateMode: false, speaksHere: false, incognito: false, sendOnRelease: false } })
  state.broken.add('Timeline').add('QuickCapture')
  render(<NativeTimelineWindow/>); await settle()
  expect(document.activeElement).toBe(sentence()); expect(ready).toHaveBeenCalledOnce()
  await press('Close'); expect(close).toHaveBeenCalledOnce(); cleanup()
  render(<NativeQuickCaptureWindow/>); await settle(); sentence()
  await press('Close'); expect(hide).toHaveBeenCalledOnce()
})

describe('what somebody was writing', () => {
  it('is still there: in the view when it works again, and to copy until then', async () => {
    await start(); await go('Rules')
    const field = () => screen.getByRole('textbox', { name: /Rules for/ }) as HTMLTextAreaElement
    fireEvent.change(field(), { target: { value: 'Always water the ferns' } })
    state.broken.add('RulesView'); await press('Refresh workspace')
    sentence(); const notice = screen.getByText('What you were writing when something went wrong:').closest('[role=status]') as HTMLElement
    within(notice).getByText('Always water the ferns')
    state.broken.clear(); await press('Try again')
    expect(field().value).toBe('Always water the ferns')
    await press('Close', notice); expect(screen.queryByText(/What you were writing/)).toBeNull()
  })

  it('is shown in the dialog that failed, without passwords and what was only there', () => {
    const page = (fails: boolean) => { const Now = () => { if (fails) throw new Error(SECRET); return null }
      return <Part kind="dialog" close={() => {}}><textarea aria-label="Text"/><input aria-label="Key" type="password"/><input aria-label="Token" autoComplete="off"/><input aria-label="Old" defaultValue="Not typed"/><Now/></Part> }
    const { rerender } = render(page(false))
    for (const [name, value] of [['Text', 'A long thought'], ['Key', 'hunter2'], ['Token', 'abc123']] as const) fireEvent.change(screen.getByLabelText(name), { target: { value } })
    rerender(page(true))
    const { textContent } = screen.getByRole('dialog')
    expect(textContent).toContain('A long thought'); expect(textContent).not.toMatch(/hunter2|abc123|Not typed/)
  })

  it('goes with its workspace and with its incognito session', () => {
    keptWords.showing('a'); keptWords.add(['one']); keptWords.showing('a', 's'); keptWords.add(['two', 'one'])
    expect(keptWords.get().map(({ text }) => text)).toEqual(['one', 'two'])
    keptWords.showing('a'); expect(keptWords.get().map(({ text }) => text)).toEqual(['one'])
    keptWords.showing('b'); expect(keptWords.get()).toEqual([])
  })
})

describe('the last net', () => {
  it('is around the whole window, and offers to load it again', async () => {
    document.body.innerHTML = '<div id="root"></div>'
    vi.doMock('./DesktopRoot', () => ({ DesktopRoot: () => { throw new Error(SECRET) } }))
    await act(async () => { await import('./main') })
    expect(document.activeElement).toBe(screen.getByText(lastTexts.en.sentence)); screen.getByRole('button', { name: 'Reload' })
    await press('Report a problem')
    const text = document.querySelector('.report-text')!.textContent!
    expect(text).toMatch(/^Solum problem report\nVersion: \d+\.\d+\.\d+.*\nTime: .*Z\nKind: Error\nPlace: \S+\nSystem: /)
    expect(document.body.textContent).not.toContain(SECRET)
    document.body.innerHTML = ''; vi.doUnmock('./DesktopRoot')
  })

  it('catches what is in no part of the workspace, with what was written there', async () => {
    const reload = vi.fn()
    render(<LastNet reload={reload}><App/></LastNet>); await screen.findByRole('navigation', { name: 'Workspace navigation' }); await go('Rules')
    fireEvent.change(screen.getByRole('textbox', { name: /Rules for/ }), { target: { value: 'Always water the ferns' } })
    state.broken.add('NoticeCenter'); await press('Refresh workspace')
    screen.getByText(lastTexts.en.sentence); screen.getByText('Always water the ferns')
    await press('Reload'); expect(reload).toHaveBeenCalledOnce()
  })

  it('speaks every language of its own without the catalogs, and says the same as they do', () => {
    for (const locale of SUPPORTED_LOCALES) {
      // Those that are loaded when chosen have no words of their own on this screen: it is in English for them.
      const own = (lastTexts as Partial<Record<string, typeof lastTexts.en>>)[locale], texts = own ?? lastTexts.en
      if (own) expect([texts.report, texts.close, texts.copy, texts.copied, texts.hint, texts.words]).toEqual((['Report a problem', 'Close', 'Copy', 'Copied', 'Copy this and give it to whoever helps you. Solum sends it nowhere.', 'What you were writing when something went wrong:'] as const).map(key => translate(locale, key)))
      act(() => initializeI18n().setPreference(locale)); cleanup()
      render(<LastNet>{createElement(() => { throw new Error(SECRET) })}</LastNet>); screen.getByText(texts.sentence)
    }
  })

  it('costs nothing while all is well', () => { expect(renderToString(<LastNet><p>Fine</p></LastNet>)).toBe('<p>Fine</p>') })
})

describe('what is told about it', () => {
  it('is the kind and the place, once for each window, and never the message', async () => {
    const Bad = () => { throw Object.assign(new SyntaxError(SECRET), { data: SECRET }) }
    render(<><Part kind="page"><Bad/></Part><Part kind="page"><Bad/></Part></>)
    fireEvent.click(screen.getAllByRole('button', { name: 'Try again' })[0]!)
    expect(told.mock.calls).toEqual([['SyntaxError', expect.stringMatching(/^brokenPart\.test\.tsx:\d+:\d+$/)]])
    await settle()
  })

  it('goes to solumd for no workspace', async () => {
    told.mockRestore()
    const fetch = vi.fn(async (_path: string, _init: RequestInit) => new Response('{}')); vi.stubGlobal('fetch', fetch)
    await api.noteFault('TypeError', 'App.tsx:1:2')
    expect(fetch.mock.calls[0]).toEqual(['/api/recovery/errors', expect.objectContaining({ method: 'POST', body: '{"kind":"TypeError","place":"App.tsx:1:2"}', headers: { 'Content-Type': 'application/json', 'X-Solum-Request': '1' } })])
  })

  it('reads the place from the stack of each engine, and nothing that is in the message', () => {
    const of = (stack: string, message = SECRET, name = 'TypeError') => faultOf(Object.assign(new Error(message), { name, stack }), '\n    at MeetingsView (http://localhost/src/MeetingsView.tsx:5:6)\n    at App')
    expect(of(`TypeError: ${SECRET}\n    at format (<anonymous>)\n    at formatDate (http://localhost:1420/src/i18n/index.ts?t=12:50:9)\n    at x (http://localhost/b.js:1:1)`)).toEqual({ kind: 'TypeError', place: 'index.ts:50:9' })
    expect(of('format@[native code]\nXe@tauri://localhost/assets/index-Ab_1-c.js:1:2345\n@tauri://localhost/assets/b.js:3:4')).toEqual({ kind: 'TypeError', place: 'index-Ab_1-c.js:1:2345' })
    const tricky = 'read\n    at Mirabel (/home/mirabel/Quint.ts:1:2)'
    expect(of('TypeError: ' + tricky + '\n    at a (/x/a.js:3:4)', tricky)).toEqual({ kind: 'TypeError', place: 'a.js:3:4' })
    expect(of('', SECRET, SECRET)).toEqual({ kind: 'Error', place: 'MeetingsView' })
    expect(faultOf(SECRET, 'Xe@tauri://localhost/assets/index.js:1:2')).toEqual({ kind: 'string', place: 'Xe' })
    expect(faultOf(undefined)).toEqual({ kind: 'undefined', place: 'unknown' })
    expect(shortReport(faultOf(new Error(SECRET)))).not.toContain(SECRET)
  })
})
