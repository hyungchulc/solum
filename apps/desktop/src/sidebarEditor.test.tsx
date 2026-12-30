// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { DEFAULT_SOLUM_SETTINGS } from '../../../packages/core/src/settings/settings'
import { createSidebarPreset } from '../../../packages/core/src/settings/layoutPresets'
import { addSidebarItem, readSidebarLayout, type SidebarLayout } from '../../../packages/core/src/settings/sidebarLayout'
import { DEFAULT_VIEW } from '../../../packages/core/src/db/recordViews'
import { api, showWorkspace, type Bootstrap, type OneDbRecord } from './api'
import App from './App'
import { homeSnapshot } from './homeTestFixture'

const record = (id: string, title: string, type: OneDbRecord['type'] = 'note'): OneDbRecord => ({ id, title, type, body: '', status: 'todo', priority: 'medium', tags: [], properties: {}, provenance: 'user_direct', attachments: [], createdAt: '2026-12-01T00:00:00Z', updatedAt: '2026-12-01T00:00:00Z' })
let stored: SidebarLayout, data: Bootstrap
beforeEach(() => {
  stored = createSidebarPreset('default')
  const settings = structuredClone(DEFAULT_SOLUM_SETTINGS); settings.general.onboardingCompleted = true
  data = {
    settings, workspaceDir: '/workspace', workspaceKey: 'key', databaseRights: 'private', nextRuns: {}, schedulerTimeZone: 'UTC',
    budget: { limitUsd: 0, spentUsd: 0, callsWithoutCost: 0, since: '2026-12-01T00:00:00Z', resetsAt: '2027-01-01T00:00:00Z', warning: false, usedUp: false, models: [] },
    models: [], savedViews: [{ id: 'v1', name: 'Work this week', pinned: false, view: DEFAULT_VIEW }], captures: { total: 1, listed: 1 }, records: [record('r1', 'Garden plan'), record('c1', 'A window', 'capture')], dashboards: [], evaluatedDashboards: [],
    activeMemorySystem: 'memory-forest', memoryStatuses: [{ kind: 'memory-forest', name: 'Memory Forest', instance: 'one', rootDir: '/f', fileCount: 1, pendingProposals: 0, currentRevision: '1' }], memoryProposals: [],
    jobs: [{ id: 'brief', name: 'Morning', type: 'custom', schedule: '0 9 * * *', owner: 'solum_daemon', enabled: true, description: '' }], runs: [], overlaps: [], channels: [], agentServices: [], grokBotBridge: { command: '' }, grokBotMcpConfig: { mcpServers: {} },
    exclusionRules: { excludeApps: [], excludeNotifications: { apps: [], keywords: [] } }, incognito: { chats: [], holds: { chats: 0, turns: 0, files: 0, unanswered: 0 }, mark: ':0' },
    repriseStatus: { enabled: false, note: '', config: {} }, databaseIntegrity: { status: 'ok' }, audit: [],
  } as unknown as Bootstrap
  vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 200 })))
  window.matchMedia = vi.fn(() => Object.assign(new EventTarget(), { matches: false, media: '' })) as unknown as typeof window.matchMedia
  HTMLDialogElement.prototype.showModal = function () { this.open = true }
  HTMLDialogElement.prototype.close = function () { this.open = false }
  vi.spyOn(api, 'homeConversation').mockResolvedValue(homeSnapshot('key'))
  vi.spyOn(api, 'activity').mockResolvedValue({ running: 0, waiting: 0, items: [], groups: [], projects: [], recent: [] })
  vi.spyOn(api, 'mcpServers').mockResolvedValue({ servers: [], grants: { chat: 'c', meeting: 'm' } } as never)
  vi.spyOn(api, 'bootstrap').mockImplementation(async () => data)
  vi.spyOn(api, 'sidebarLayout').mockImplementation(async () => ({ usedDefault: false, layout: stored }))
  // What solumd does: a strict reading of the whole layout.
  vi.spyOn(api, 'saveSidebarLayout').mockImplementation(async layout => { stored = readSidebarLayout(JSON.parse(JSON.stringify(layout))); return { usedDefault: false, repaired: false, ignored: 0, layout: stored } })
  vi.spyOn(api, 'memoryPages').mockResolvedValue({ instance: 'one', readOnly: false, listed: true, pages: [{ path: 'plans/2027.md', title: 'Plans for 2027', layer: 'ltm' }], dailyNotes: [], dailyFolder: '' } as never)
  vi.spyOn(api, 'memoryPage').mockImplementation(async (instance, path) => ({ instance, path, title: 'Plans for 2027', layer: 'ltm', content: 'The plan', seen: 's', links: [], backlinks: [], backlinkCount: 0, listed: true }) as never)
})
afterEach(() => { cleanup(); showWorkspace(undefined); vi.unstubAllGlobals(); vi.restoreAllMocks() })

const nav = () => screen.getByRole('navigation', { name: 'Workspace navigation' })
const shown = () => [...nav().querySelectorAll('.nav-group h2, .nav-group .source-row')].map(({ textContent }) => textContent)
const editor = () => within(screen.getByRole('list', { name: 'Arrange the sidebar' }))
const press = async (name: string) => { await act(async () => { fireEvent.click(editor().getByRole('button', { name })) }) }
const idle = () => waitFor(() => expect(screen.getByRole<HTMLFieldSetElement>('group', { name: 'Arrange the sidebar' }).disabled).toBe(false))
async function open() {
  render(<App/>); await screen.findByRole('heading', { name: 'Home' })
  fireEvent.keyDown(window, { key: ',', code: 'Comma', metaKey: true })
  fireEvent.click(within(screen.getByRole('dialog', { name: 'Settings' })).getByRole('tab', { name: 'Appearance' }))
  await screen.findByRole('list', { name: 'Arrange the sidebar' }); await idle()
}
const close = () => fireEvent.keyDown(window, { key: 'Escape' })
async function add(kind: string, choice: string, value: string) {
  fireEvent.change(screen.getByRole('combobox', { name: 'Add to the sidebar' }), { target: { value: kind } })
  const select = await screen.findByRole<HTMLSelectElement>('combobox', { name: choice })
  fireEvent.change(select, { target: { value } })
  await act(async () => { fireEvent.click(screen.getAllByRole('button', { name: 'Add' }).find(button => button.closest('fieldset')?.contains(select))!) }); await idle()
}

it('hides, shows and moves the pages, also with the keyboard into another section, and keeps the focus there', async () => {
  await open()
  expect(shown()).toEqual(['Workspace', 'Home', 'One DB', 'Memory', 'Meetings', 'Automation', 'Scheduler', 'Rules', 'Connections', 'Security'])
  // Neither of the two that left the sidebar is offered here.
  expect(editor().queryByText(/Search|Usage/)).toBeNull()
  await press('Hide Rules in the sidebar'); await idle()
  expect(shown()).not.toContain('Rules')
  expect(document.activeElement?.getAttribute('aria-label')).toBe('Show Rules in the sidebar')
  await press('Move Scheduler up'); await idle()
  expect(shown()).toEqual(['Workspace', 'Home', 'One DB', 'Memory', 'Meetings', 'Scheduler', 'Automation', 'Connections', 'Security'])
  expect(document.activeElement?.getAttribute('aria-label')).toBe('Move Scheduler up')
  await press('Move Scheduler down'); await press('Move Automation up'); await press('Show Rules in the sidebar')
  expect(shown()).toEqual(['Automation', 'Scheduler', 'Rules', 'Connections', 'Security', 'Workspace', 'Home', 'One DB', 'Memory', 'Meetings'])
  expect(screen.getByText('Current sidebar layout: Custom sidebar')).toBeTruthy()
  // They are the user's own from now on, after another start too.
  cleanup(); render(<App/>); await screen.findByRole('heading', { name: 'Home' }); await waitFor(() => expect(shown()[0]).toBe('Automation'))
}, 20_000)

it('keeps what was in a section of the user when it is removed, and its name when the field is left empty', async () => {
  await open()
  const field = screen.getByRole('textbox', { name: 'Name of a new section' })
  fireEvent.change(field, { target: { value: '내 일' } }); fireEvent.keyDown(field, { key: 'Enter', keyCode: 229 }); expect(api.saveSidebarLayout).not.toHaveBeenCalled()
  await act(async () => { fireEvent.keyDown(field, { key: 'Enter' }) }); await idle()
  await press('Move Security down'); await idle()
  // Without anything in it, a section is not in the sidebar.
  expect(shown().slice(-2)).toEqual(['내 일', 'Security'])
  const name = () => editor().getByRole<HTMLInputElement>('textbox')
  fireEvent.change(name(), { target: { value: '  ' } }); await act(async () => { fireEvent.blur(name()) }); expect(name().value).toBe('내 일')
  fireEvent.change(name(), { target: { value: 'Mine' } }); await act(async () => { fireEvent.blur(name()) }); await idle()
  expect(shown().slice(-2)).toEqual(['Mine', 'Security'])
  await press('Remove Mine from Sidebar'); await idle()
  expect(shown().slice(-2)).toEqual(['Connections', 'Security'])
})

it('adds a view, a record, a memory page, a job, a settings tab, a command and a link, and opens each of them', async () => {
  await open()
  await add('view', 'Saved view', 'view:v1')
  await add('record', 'Record', 'record:r1')
  await add('memory', 'Memory page', 'memory:plans/2027.md')
  await add('job', 'Scheduled job', 'job:brief')
  await add('settings', 'Settings tab', 'settings:usage')
  await add('command', 'Command', 'command:action:quick-capture')
  fireEvent.change(screen.getByRole('combobox', { name: 'Add to the sidebar' }), { target: { value: 'record' } })
  // It is there already, and captures are not offered.
  expect(screen.getByText('There is nothing here to add.')).toBeTruthy()
  fireEvent.change(screen.getByRole('combobox', { name: 'Add to the sidebar' }), { target: { value: 'link' } })
  const address = screen.getByRole('textbox', { name: 'Address' })
  fireEvent.change(address, { target: { value: 'javascript:alert(1)' } }); fireEvent.keyDown(address, { key: 'Enter' })
  expect([stored.sections[0]!.items.some(({ target }) => target.kind === 'link'), !!screen.getByText(/^An address begins with/)]).toEqual([false, true])
  fireEvent.change(address, { target: { value: 'https://example.com/board' } }); fireEvent.change(screen.getByRole('textbox', { name: 'Name' }), { target: { value: 'Team board' } })
  await act(async () => { fireEvent.keyDown(address, { key: 'Enter' }) }); await idle(); close()
  expect(shown().slice(5, 12)).toEqual(['Work this week', 'Garden plan', 'Plans for 2027', 'Morning', 'Settings: Usage', 'Quick capture', 'Team board'])

  const go = async (name: string) => { await act(async () => { fireEvent.click(within(nav()).getByRole('button', { name })) }) }
  await go('Work this week')
  expect(within(nav()).getAllByRole('button').filter(button => button.getAttribute('aria-current')).map(({ textContent }) => textContent)).toEqual(['Work this week'])
  await go('Plans for 2027'); expect(api.memoryPage).toHaveBeenCalledWith('one', 'plans/2027.md'); expect(await screen.findByText('The plan')).toBeTruthy()
  await go('Morning'); expect(screen.getByRole('heading', { level: 1, name: 'Scheduler' })).toBeTruthy()
  await go('Quick capture'); expect(screen.getByRole('dialog', { name: 'Quick capture' })).toBeTruthy(); fireEvent.keyDown(screen.getByRole('dialog', { name: 'Quick capture' }).querySelector('textarea')!, { key: 'Escape' })
  await go('Settings: Usage'); expect(screen.getByRole('tab', { name: 'Usage', selected: true })).toBeTruthy(); close()
  await go('Garden plan'); expect(await screen.findByDisplayValue('Garden plan')).toBeTruthy()
  const link = within(nav()).getByRole<HTMLAnchorElement>('link', { name: 'Team board' })
  expect([link.href, link.target, link.rel]).toEqual(['https://example.com/board', '_blank', 'noreferrer'])
}, 20_000)

it('keeps an item whose target is gone, says so, and lets it be removed', async () => {
  stored = addSidebarItem(addSidebarItem(stored, { target: { kind: 'view', viewId: 'gone' } }), { target: { kind: 'command', commandId: 'action:theme' }, label: 'Theme' })
  await open()
  const buttons = within(nav()).getAllByRole<HTMLButtonElement>('button').filter(({ disabled }) => disabled)
  expect(buttons.map(({ textContent }) => textContent)).toEqual(['Unavailable sidebar itemUnavailable', 'ThemeUnavailable'])
  await press('Remove Unavailable sidebar item from Sidebar'); await idle(); await press('Remove Theme from Sidebar')
  expect(stored).toEqual(createSidebarPreset('default'))
})

it('changes nothing on the screen when the save fails, and asks to look again', async () => {
  await open()
  vi.mocked(api.saveSidebarLayout).mockRejectedValueOnce(new Error('offline'))
  await press('Hide Memory in the sidebar')
  expect(shown()).toContain('Memory')
  expect(screen.queryByRole('list', { name: 'Arrange the sidebar' })).toBeNull()
  await act(async () => { fireEvent.click(within(screen.getByRole('region', { name: 'Sidebar layout presets' })).getByRole('button', { name: 'Refresh' })) })
  expect(screen.getByRole('list', { name: 'Arrange the sidebar' })).toBeTruthy()
})
