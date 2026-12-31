// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { DEFAULT_SOLUM_SETTINGS } from '../../../packages/core/src/settings/settings'
import { createDashboardPreset } from '../../../packages/core/src/settings/layoutPresets'
import { createDefaultDashboardLayout, moveDashboardCard, readDashboardLayout, removeDashboardCard, restoreDashboardLayout, setDashboardCardHidden, type DashboardLayout } from '../../../packages/core/src/settings/dashboardLayout'
import { api, type Bootstrap } from './api'
import { FirstScreen } from './components/FirstScreen'
import { initializeI18n } from './i18n'
import { layRows, pointer } from './rowPointer'

const data = { settings: DEFAULT_SOLUM_SETTINGS, records: [], jobs: [], nextRuns: {}, models: [], dashboards: [], evaluatedDashboards: [], memoryStatuses: [], activeMemorySystem: 'memory-forest', budget: { limitUsd: 0, spentUsd: 0, callsWithoutCost: 0, warning: false, usedUp: false, models: [] } } as unknown as Bootstrap
const activity = { running: 0, waiting: 0, items: [], groups: [], projects: [], recent: [] }
const START = ['What Solum is doing', 'Today', 'Tasks', 'Notices', 'Latest notes', 'Connections', 'Usage']
/** What solumd has: the text that it stored, or nothing. */
let stored: unknown, refresh: ReturnType<typeof vi.fn<() => Promise<unknown>>>
const answer = () => ({ usedDefault: !stored, layout: stored ? restoreDashboardLayout(stored).layout : createDefaultDashboardLayout() })
beforeEach(() => {
  stored = undefined; refresh = vi.fn(async () => undefined)
  vi.spyOn(api, 'dashboardLayout').mockImplementation(async () => answer())
  vi.spyOn(api, 'saveDashboardLayout').mockImplementation(async layout => { stored = readDashboardLayout(JSON.parse(JSON.stringify(layout))); return answer() })
  vi.spyOn(api, 'resetDashboardLayout').mockImplementation(async () => { stored = undefined; return answer() })
  vi.spyOn(api, 'notices').mockResolvedValue({ notices: [], unchecked: [] })
  act(() => initializeI18n().setPreference('en'))
})
afterEach(() => { cleanup(); vi.useRealTimers(); vi.restoreAllMocks(); delete (document as Partial<Document>).elementFromPoint })

const show = async () => { render(<FirstScreen data={data} activity={activity} refresh={refresh} open={() => {}} go={() => {}} openModelSettings={() => {}} chat={null}/>); await act(async () => {}) }
const shown = () => [...document.querySelectorAll('.first-card')].map(card => card.getAttribute('aria-label'))
const arrange = () => screen.getByRole('button', { name: 'Arrange the first screen' })
const list = () => screen.getByRole('list', { name: 'Arrange the first screen' })
const rows = () => within(list()).getAllByRole('listitem').map(({ textContent }) => textContent)
const press = async (name: string) => { await act(async () => { fireEvent.click(screen.getByRole('button', { name })) }) }
const focus = () => document.activeElement?.getAttribute('aria-label') ?? document.activeElement?.textContent
const said = () => document.querySelector('[role=status].sr-only')!.textContent

it('moves a part with the buttons, says where it is, keeps the focus, and has it after another start', async () => {
  await show(); expect(shown()).toEqual(START)
  await press('Arrange the first screen')
  expect(rows()).toEqual(START); expect(focus()).toBe('Move What Solum is doing down')
  await press('Move Latest notes up'); await press('Move Latest notes up')
  expect(shown()).toEqual(['What Solum is doing', 'Today', 'Latest notes', 'Tasks', 'Notices', 'Connections', 'Usage'])
  expect([focus(), said()]).toEqual(['Move Latest notes up', 'Latest notes is now at place 3 of 7.'])
  // At the edge, the other arrow has the focus.
  await press('Move Today up'); expect([focus(), shown()[0]]).toEqual(['Move Today down', 'Today'])
  await press('Done'); expect(document.activeElement).toBe(arrange()); expect(screen.queryByRole('list', { name: 'Arrange the first screen' })).toBeNull()
  const order = shown(); cleanup(); await show(); expect(shown()).toEqual(order)
})

it('moves a part with the pointer to before or after another, and saves nothing for its own place', async () => {
  await show(); await press('Arrange the first screen'); layRows(list)
  const drag = async (from: number, y: number, x = 10) => { await act(async () => { pointer('down', list().children[from]!, 10, from * 100 + 44); pointer('move', window, x, y); pointer('up', window, x, y) }) }
  await drag(6, 10); expect(rows()).toEqual(['Usage', ...START.slice(0, 6)])
  await drag(0, 680); expect(rows()).toEqual(START); expect(shown()).toEqual(START)
  expect(said()).toBe('Usage is now at place 7 of 7.')
  vi.mocked(api.saveDashboardLayout).mockClear()
  await drag(2, 180); await drag(2, 310); await drag(2, 10, 900); expect(api.saveDashboardLayout).not.toHaveBeenCalled()
})

it('hides a part and shows it again, and a hidden one loads nothing, also before the layout is there', async () => {
  stored = setDashboardCardHidden(createDefaultDashboardLayout(), 'notifications', true)
  await show(); expect(shown()).not.toContain('Notices'); expect(api.notices).not.toHaveBeenCalled()
  await press('Arrange the first screen'); expect(rows()[3]).toBe('Notices · Hidden')
  await press('Show Notices on the first screen')
  expect(shown()).toEqual(START); expect(api.notices).toHaveBeenCalled(); expect(focus()).toBe('Hide Notices on the first screen')
  await press('Hide Today on the first screen'); expect(shown()).not.toContain('Today'); expect(document.querySelector('.first-clock')).toBeNull()
})

it('says in one line that everything is hidden and how to get it back, and then looks for nothing', async () => {
  vi.useFakeTimers()
  stored = createDefaultDashboardLayout().cards.reduce((layout, { id }) => setDashboardCardHidden(layout, id, true), createDefaultDashboardLayout())
  await show()
  const line = () => screen.queryByText('Every part is hidden. Under “Arrange the first screen”, the eye shows one again.')
  expect(shown()).toEqual([]); expect(line()).toBeTruthy()
  await act(() => vi.advanceTimersByTimeAsync(180_000)); expect([refresh.mock.calls.length, vi.mocked(api.notices).mock.calls.length]).toEqual([0, 0])
  await press('Arrange the first screen'); await press('Show Usage on the first screen'); expect(shown()).toEqual(['Usage']); expect(line()).toBeNull()
  await act(() => vi.advanceTimersByTimeAsync(60_000)); expect(refresh).toHaveBeenCalledOnce()
})

it('puts everything back as it was at first, only after a yes', async () => {
  await show(); await press('Arrange the first screen')
  expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Reset' }).disabled).toBe(true)
  await press('Hide Tasks on the first screen'); await press('Move Usage up'); await press('Reset')
  const ask = () => screen.queryByRole('group', { name: 'Reset' })
  expect(document.activeElement).toBe(within(ask()!).getByRole('button', { name: 'Reset' }))
  fireEvent.keyDown(ask()!, { key: 'Escape' }); expect([ask(), focus()]).toEqual([null, 'Reset']); expect(api.resetDashboardLayout).not.toHaveBeenCalled()
  await press('Reset'); await act(async () => { fireEvent.click(within(ask()!).getByRole('button', { name: 'Reset' })) })
  expect(shown()).toEqual(START); expect(stored).toBeUndefined(); expect(said()).toBe('The first screen is as it was at first.')
})

it('shows a part that a later version brought at its usual place, keeps the rest as arranged, and leaves out what it does not know', async () => {
  const own = setDashboardCardHidden(moveDashboardCard(createDefaultDashboardLayout(), 'notifications', 0), 'usage', true)
  const older = removeDashboardCard(own, 'notes')
  stored = { ...older, cards: [...older.cards, { id: 'weather', kind: 'weather' }] }
  await show()
  expect(shown()).toEqual(['Notices', 'What Solum is doing', 'Today', 'Tasks', 'Latest notes', 'Connections'])
  // From the next change on, the layout has it.
  await press('Arrange the first screen'); await press('Move Latest notes down')
  expect((stored as DashboardLayout).cards.map(({ kind }) => kind)).toEqual(['notifications', 'live-activity', 'today-calendar', 'onedb-board', 'connections', 'notes', 'usage'])
})

it('keeps the small layout small, and offers the other parts', async () => {
  stored = createDashboardPreset('minimal')
  await show(); expect(shown()).toEqual(['What Solum is doing'])
  await press('Arrange the first screen'); expect(rows().filter(row => row!.endsWith('Hidden'))).toHaveLength(6)
})

it('changes nothing on the screen when it was not saved, and asks to look again', async () => {
  await show(); await press('Arrange the first screen')
  vi.mocked(api.saveDashboardLayout).mockRejectedValueOnce(new Error('offline'))
  await press('Move Usage up')
  expect(shown()).toEqual(START); expect(screen.getByRole('alert').textContent).toBe('The arrangement could not be read or saved. Refresh before changing it.'); expect([focus(), said()]).toEqual(['Refresh', ''])
  expect(screen.getByRole<HTMLFieldSetElement>('group', { name: 'Arrange the first screen' }).disabled).toBe(true)
  await press('Refresh'); expect(screen.queryByRole('alert')).toBeNull(); await press('Move Usage up'); expect(shown()[5]).toBe('Usage')
})

it('has every part when solumd does not answer, and lets nothing be changed until it does', async () => {
  vi.mocked(api.dashboardLayout).mockRejectedValueOnce(new Error('away'))
  await show(); expect(shown()).toEqual(START)
  await press('Arrange the first screen'); expect(focus()).toBe('Done')
  await press('Move Usage up'); expect(api.saveDashboardLayout).not.toHaveBeenCalled()
  await press('Refresh'); await press('Move Usage up'); expect(shown()[5]).toBe('Usage')
})
