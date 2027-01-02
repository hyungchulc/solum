// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { DEFAULT_SOLUM_SETTINGS } from '../../../packages/core/src/settings/settings'
import { createDashboardPreset } from '../../../packages/core/src/settings/layoutPresets'
import { createDefaultDashboardLayout, moveDashboardCard, orderedDashboardCards, readDashboardLayout, removeDashboardCard, restoreDashboardLayout, setDashboardCardHidden, type DashboardLayout } from '../../../packages/core/src/settings/dashboardLayout'
import { api, type Bootstrap } from './api'
import { FirstScreen, droppedOrder } from './components/FirstScreen'
import { initializeI18n } from './i18n'
import { pointer } from './rowPointer'

const data = { settings: DEFAULT_SOLUM_SETTINGS, records: [], jobs: [], nextRuns: {}, models: [], dashboards: [], evaluatedDashboards: [], memoryStatuses: [], activeMemorySystem: 'memory-forest', budget: { limitUsd: 0, spentUsd: 0, callsWithoutCost: 0, warning: false, usedUp: false, models: [] } } as unknown as Bootstrap
const activity = { running: 0, waiting: 0, items: [], groups: [], projects: [], recent: [] }
const START = ['What Solum is doing', 'Today', 'Tasks', 'Notices', 'Latest notes', 'Connections', 'Usage']
/** What solumd has: the text that it stored, or nothing. */
let stored: unknown, refresh: ReturnType<typeof vi.fn<() => Promise<unknown>>>
const answer = () => ({ usedDefault: !stored, layout: stored ? restoreDashboardLayout(stored).layout : createDefaultDashboardLayout() })
beforeEach(() => {
  stored = undefined; refresh = vi.fn(async () => undefined)
  window.matchMedia = vi.fn(() => Object.assign(new EventTarget(), { matches: false })) as unknown as typeof window.matchMedia
  vi.spyOn(api, 'dashboardLayout').mockImplementation(async () => answer())
  vi.spyOn(api, 'saveDashboardLayout').mockImplementation(async layout => { stored = readDashboardLayout(JSON.parse(JSON.stringify(layout))); return answer() })
  vi.spyOn(api, 'resetDashboardLayout').mockImplementation(async () => { stored = undefined; return answer() })
  vi.spyOn(api, 'notices').mockResolvedValue({ notices: [], unchecked: [] })
  vi.spyOn(api, 'usage').mockRejectedValue(new Error('no usage here'))
  act(() => initializeI18n().setPreference('en'))
})
afterEach(() => { cleanup(); vi.useRealTimers(); vi.restoreAllMocks(); delete (document as Partial<Document>).elementFromPoint })

const show = async () => { render(<FirstScreen data={data} activity={activity} refresh={refresh} open={() => {}} go={() => {}} openModelSettings={() => {}} chooseMemory={() => {}}/>); await act(async () => {}) }
const cards = () => [...document.querySelectorAll<HTMLElement>('[data-card-id]')]
const shown = () => cards().map(card => card.getAttribute('aria-label'))
const cardOf = (name: string) => cards().find(card => card.getAttribute('aria-label') === name)!
const press = async (name: string) => { await act(async () => { fireEvent.click(screen.getByRole('button', { name })) }) }
const openMenu = async (name: string) => { await act(async () => { fireEvent.click(within(cardOf(name)).getByRole('button', { name: `Card options for ${name}` })) }) }
const menuPress = async (card: string, item: string) => { await openMenu(card); await act(async () => { fireEvent.click(screen.getByRole('menuitem', { name: item })) }) }
const said = () => document.querySelector('.first-status [role=status]')?.textContent ?? ''
const focused = () => document.activeElement?.getAttribute('aria-label') ?? document.activeElement?.textContent ?? ''
/** jsdom lays nothing out: each card is 800 wide and 100 high, one below the other with a gap of 20. */
const layCards = () => vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
  const own = (this as HTMLElement).closest?.('[data-card-id]') as HTMLElement | null, index = own ? cards().indexOf(own) : -1
  const top = Math.max(0, index) * 120
  return { left: 0, right: 800, top, bottom: top + 100, width: 800, height: 100, x: 0, y: top, toJSON: () => ({}) } as DOMRect
})

it('moves a card with its menu, says where it is, keeps the focus, and has it after another start', async () => {
  await show(); expect(shown()).toEqual(START)
  // The first card cannot go up and the last cannot go down.
  await openMenu('What Solum is doing'); expect(screen.getByRole<HTMLButtonElement>('menuitem', { name: 'Move What Solum is doing up' }).disabled).toBe(true)
  await press('Card options for What Solum is doing')
  await menuPress('Latest notes', 'Move Latest notes up'); await menuPress('Latest notes', 'Move Latest notes up')
  expect(shown()).toEqual(['What Solum is doing', 'Today', 'Latest notes', 'Tasks', 'Notices', 'Connections', 'Usage'])
  expect([focused(), said()]).toEqual(['Card options for Latest notes', 'Latest notes is now at place 3 of 7.'])
  // Undo takes that step back, and the next change has its own.
  await menuPress('Latest notes', 'Move Latest notes down')
  expect(shown()[2]).toBe('Tasks')
  await press('Undo'); expect(shown()[2]).toBe('Latest notes'); expect(said()).toBe('That is taken back.')
  expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull()
  // The next step has its own Undo, and what was saved is there after another start.
  await menuPress('Usage', 'Move Usage up'); cleanup(); await show(); expect(shown()[5]).toBe('Usage')
})

it('hides a card and brings it back from Add a card, and a hidden one loads nothing', async () => {
  stored = setDashboardCardHidden(createDefaultDashboardLayout(), 'notifications', true)
  await show(); expect(shown()).not.toContain('Notices'); expect(api.notices).not.toHaveBeenCalled()
  await press('Add a card'); expect(within(screen.getByRole('region', { name: 'Add a card' })).getByText('Notices')).toBeTruthy()
  await press('Show Notices on the first screen')
  expect(shown()).toEqual(START); expect(api.notices).toHaveBeenCalled()
  await menuPress('Today', 'Hide Today on the first screen')
  expect(shown()).not.toContain('Today'); expect(document.querySelector('.first-clock')).toBeNull()
  expect(said()).toBe('Today is hidden.')
  await press('Undo'); expect(shown()).toEqual(START)
})

it('names each card for VoiceOver with its place, and says in one line that everything is hidden', async () => {
  vi.useFakeTimers()
  stored = createDefaultDashboardLayout().cards.reduce((layout, { id }) => setDashboardCardHidden(layout, id, true), createDefaultDashboardLayout())
  await show()
  const line = () => screen.queryByText('Every part is hidden. Choose “Add a card” to show one again.')
  expect(shown()).toEqual([]); expect(line()).toBeTruthy()
  await act(() => vi.advanceTimersByTimeAsync(180_000)); expect([refresh.mock.calls.length, vi.mocked(api.notices).mock.calls.length]).toEqual([0, 0])
  await press('Add a card'); await press('Show Usage on the first screen'); expect(shown()).toEqual(['Usage']); expect(line()).toBeNull()
  expect(cardOf('Usage').getAttribute('aria-describedby')).toBeTruthy()
  expect(document.getElementById(cardOf('Usage').getAttribute('aria-describedby')!)!.textContent).toBe('Card Usage, 1 of 1')
  await act(() => vi.advanceTimersByTimeAsync(60_000)); expect(refresh).toHaveBeenCalledOnce()
  vi.useRealTimers(); await menuPress('Usage', 'Hide Usage on the first screen')
})

it('puts everything back as it was at first, only after a yes', async () => {
  await show()
  expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Reset' }).disabled).toBe(true)
  await menuPress('Tasks', 'Hide Tasks on the first screen'); await menuPress('Usage', 'Move Usage up')
  await press('Reset')
  const ask = () => screen.queryByRole('group', { name: 'Reset' })
  expect(ask()).toBeTruthy()
  fireEvent.keyDown(ask()!, { key: 'Escape' }); expect(ask()).toBeNull(); expect(api.resetDashboardLayout).not.toHaveBeenCalled()
  await press('Reset'); await act(async () => { fireEvent.click(within(ask()!).getByRole('button', { name: 'Reset' })) })
  expect(shown()).toEqual(START); expect(stored).toBeUndefined(); expect(said()).toBe('The first screen is as it was at first.')
})

it('puts a card that a later version brought at the end and changes nothing else', async () => {
  const own = setDashboardCardHidden(moveDashboardCard(createDefaultDashboardLayout(), 'notifications', 0), 'usage', true)
  stored = removeDashboardCard(own, 'notes')
  await show()
  expect(shown()).toEqual(['Notices', 'What Solum is doing', 'Today', 'Tasks', 'Connections', 'Latest notes'])
  // From the next change on, the layout has the new card at the end, hidden as it came.
  await menuPress('Notices', 'Move Notices down')
  expect((stored as DashboardLayout).cards.map(({ kind }) => kind).at(-1)).toBe('notes')
  expect((stored as DashboardLayout).cards.slice(0, 4).map(({ kind }) => kind)).toEqual(['live-activity', 'notifications', 'today-calendar', 'onedb-board'])
})

it('keeps the small layout small, and offers the other parts', async () => {
  stored = createDashboardPreset('minimal')
  await show(); expect(shown()).toEqual(['What Solum is doing'])
  await press('Add a card'); expect(within(screen.getByRole('region', { name: 'Add a card' })).getAllByRole('listitem')).toHaveLength(6)
})

it('changes nothing on the screen when it was not saved, and asks to look again', async () => {
  await show()
  vi.mocked(api.saveDashboardLayout).mockRejectedValueOnce(new Error('offline'))
  await menuPress('Usage', 'Move Usage up')
  expect(shown()).toEqual(START); expect(screen.getByRole('alert').textContent).toBe('The arrangement could not be read or saved. Refresh before changing it.')
  await press('Refresh'); expect(screen.queryByRole('alert')).toBeNull()
  await menuPress('Usage', 'Move Usage up'); expect(shown()[5]).toBe('Usage')
})

it('has every part when solumd does not answer, and lets nothing be changed until it does', async () => {
  vi.mocked(api.dashboardLayout).mockRejectedValueOnce(new Error('away'))
  await show(); expect(shown()).toEqual(START)
  expect(screen.queryByRole('button', { name: 'Card options for Usage' })).toBeNull()
  await press('Refresh'); await menuPress('Usage', 'Move Usage up'); expect(shown()[5]).toBe('Usage')
})

it('moves a card where it is by its heading, puts it back on Esc, and saves only where it was dropped', async () => {
  await show(); layCards()
  const heading = (name: string) => cardOf(name).querySelector('h3')!
  await act(async () => {
    pointer('down', heading('Usage'), 10, 730); pointer('move', window, 10, 700); pointer('move', window, 10, 10)
  })
  expect(shown()[0]).toBe('Usage'); expect(cardOf('Usage').hasAttribute('data-dragging')).toBe(true)
  fireEvent.keyDown(window, { key: 'Escape' })
  expect(shown()).toEqual(START); expect(cardOf('Usage').hasAttribute('data-dragging')).toBe(false)
  expect(api.saveDashboardLayout).not.toHaveBeenCalled()
  // Dropped where it came from: nothing is saved.
  await act(async () => { pointer('down', heading('Usage'), 10, 730); pointer('move', window, 10, 725); pointer('up', window, 10, 725) })
  expect(api.saveDashboardLayout).not.toHaveBeenCalled()
  // Dropped on the first card: it goes there and stays after another start.
  await act(async () => { pointer('down', heading('Usage'), 10, 730); pointer('move', window, 10, 10); pointer('up', window, 10, 10) })
  expect(shown()[0]).toBe('Usage'); expect(said()).toBe('Usage is now at place 1 of 7.')
  expect(cardOf('Usage').hasAttribute('data-dragging')).toBe(false)
  const order = shown(); cleanup(); await show(); expect(shown()).toEqual(order)
})

it.each([
  ['title', '.first-card-name'],
  ['header gap', 'h3'],
  ['body label', '.first-clock time'],
  ['background', ''],
])('persists the preview when Today moves down from its %s', async (_, selector) => {
  await show(); layCards()
  const today = cardOf('Today'), start = selector ? today.querySelector(selector)! : today
  const surface = document.querySelector('.first-screen')!
  surface.setAttribute('tabindex', '-1')
  await act(async () => {
    const down = Object.assign(new MouseEvent('pointerdown', { bubbles: true, cancelable: true, buttons: 1, clientX: 10, clientY: 150 }), { pointerType: 'mouse', pointerId: 1 })
    expect(fireEvent(start, down)).toBe(false)
    expect(fireEvent(start, new Event('selectstart', { bubbles: true, cancelable: true }))).toBe(false)
    pointer('move', window, 10, 310)
  })
  const preview = shown()
  expect(preview.slice(0, 4)).toEqual(['What Solum is doing', 'Tasks', 'Today', 'Notices'])
  expect(fireEvent(start, new Event('selectstart', { bubbles: true, cancelable: true }))).toBe(false)
  await act(async () => { pointer('up', window, 10, 310) })
  expect(shown()).toEqual(preview)
  expect(fireEvent(start, new Event('selectstart', { bubbles: true, cancelable: true }))).toBe(true)
  cleanup(); await show(); expect(shown()).toEqual(preview)
})

it.each([0, 1])('recognizes a released button only if the initial mask reported it (%i)', async buttons => {
  await show(); layCards()
  const start = cardOf('Today').querySelector('.first-clock')!
  await act(async () => {
    pointer('down', start, 10, 150, { buttons })
    pointer('move', window, 10, 310, { buttons: 0 })
    pointer('up', window, 10, 310)
  })
  expect(shown().indexOf('Today')).toBe(buttons === 0 ? 2 : 1)
  expect(api.saveDashboardLayout).toHaveBeenCalledTimes(buttons === 0 ? 1 : 0)
})

it('cancels a body drag on pointer cancellation, returning to its original slot, or leaving the page', async () => {
  await show(); layCards()
  const start = cardOf('Today').querySelector('.first-clock')!
  const begin = async () => { await act(async () => { pointer('down', start, 10, 150); pointer('move', window, 10, 310) }); expect(shown()).not.toEqual(START) }
  await begin()
  await act(async () => { pointer('cancel', window, 10, 310); pointer('up', window, 10, 310) })
  expect(shown()).toEqual(START)
  await begin()
  await act(async () => { pointer('move', window, 10, 150); pointer('up', window, 10, 150) })
  expect(shown()).toEqual(START)
  await begin(); cleanup(); pointer('up', window, 10, 310)
  expect(api.saveDashboardLayout).not.toHaveBeenCalled()
})

it('preserves card controls, modified text selection, touch scrolling and secondary clicks', async () => {
  await show(); layCards()
  const today = cardOf('Today'), body = today.querySelector('.first-clock')!
  const field = document.createElement('input'), link = document.createElement('a'), editable = document.createElement('span')
  link.href = '#fixture'; editable.setAttribute('contenteditable', 'true')
  today.append(field, link, editable)
  const controls = [field, link, editable, within(today).getByRole('button', { name: 'Connect a calendar' })]
  await act(async () => {
    for (const control of controls) { pointer('down', control, 10, 150); pointer('move', window, 10, 310); pointer('up', window, 10, 310) }
    for (const options of [{ shiftKey: true }, { altKey: true }, { pointerType: 'touch' }, { pointerType: 'pen' }, { button: 2 }]) {
      pointer('down', body, 10, 150, options); pointer('move', window, 10, 310, options); pointer('up', window, 10, 310, options)
    }
  })
  expect(shown()).toEqual(START); expect(api.saveDashboardLayout).not.toHaveBeenCalled()
  await openMenu('Today'); expect(screen.getByRole('menuitem', { name: 'Move Today up' })).toBeTruthy()
})

it('places a card before or after the one it is over', () => {
  const boxes = [{ id: 'a', left: 0, top: 0, right: 100, bottom: 100 }, { id: 'b', left: 0, top: 110, right: 100, bottom: 210 }, { id: 'c', left: 0, top: 220, right: 100, bottom: 320 }]
  expect(droppedOrder(['a', 'b', 'c'], 'c', 50, 20, boxes)).toEqual(['c', 'a', 'b'])
  expect(droppedOrder(['a', 'b', 'c'], 'a', 50, 290, boxes)).toEqual(['b', 'c', 'a'])
  expect(droppedOrder(['a', 'b', 'c'], 'a', 50, 205, boxes)).toEqual(['b', 'a', 'c'])
  expect(droppedOrder(['a'], 'a', 50, 50, boxes)).toBeUndefined()
})

it('makes a card wider and smaller at its corner, with the pointer, the arrow keys and the menu', async () => {
  await show()
  expect(cardOf('Usage').style.gridColumn).toBe('span 1')
  const resize = cardOf('Usage').querySelector<HTMLElement>('.first-card-resize')!
  expect(resize.getAttribute('aria-label')).toBe('Resize Usage')
  await act(async () => { pointer('down', resize, 100, 500); pointer('move', window, 214, 500); pointer('up', window, 214, 500) })
  expect((stored as DashboardLayout).cards.find(card => card.id === 'usage')!.span).toBe(2)
  expect(cardOf('Usage').style.gridColumn).toBe('span 2'); expect(said()).toBe('Usage is now 2 columns wide.')
  await act(async () => { fireEvent.keyDown(resize, { key: 'ArrowRight' }) })
  expect(cardOf('Usage').style.gridColumn).toBe('span 3')
  await press('Undo'); expect(cardOf('Usage').style.gridColumn).toBe('span 2')
  await menuPress('Usage', 'Larger'); expect(cardOf('Usage').style.gridColumn).toBe('span 3')
  await openMenu('Usage'); await act(async () => { fireEvent.click(screen.getByRole('menuitem', { name: 'Smaller' })) })
  expect(cardOf('Usage').style.gridColumn).toBe('span 2')
})

it('keeps an example badge and due date whole when its card is narrow, with the title giving way first', async () => {
  data.records = [{ id: 't1', type: 'task', title: 'A very long example task title that will not fit in one column', body: '', status: 'in_progress', priority: 'medium', tags: [], properties: { demo: true }, provenance: 'tool_output', attachments: [], createdAt: '2026-12-01T00:00:00Z', updatedAt: '2026-12-01T00:00:00Z', dueAt: '2026-12-29' }] as never
  try {
    await show()
    const tasks = within(cardOf('Tasks'))
    const row = tasks.getByRole('button', { name: /A very long example task/ })
    const badge = within(row).getByText('Example')
    const due = within(row).getByText(/Dec 29/)
    expect(badge.className).toContain('example-badge')
    expect(due.className).toContain('first-meta')
    expect(row.querySelector('.first-row-main')).toBeTruthy()
    const css = readFileSync(join(import.meta.dirname, 'index.css'), 'utf8')
    // The card is a query container, its rows wrap, and the badge and date never shrink or clip.
    expect(css).toMatch(/\.first-card \{[^}]*container: first-card \/ inline-size/)
    expect(css).toMatch(/\.first-list button:not\(\.icon\) \{[^}]*flex-wrap: wrap/)
    // Without it, the longest title sets the width of the list, and the list leaves its card.
    expect(css).toMatch(/\.first-list \{[^}]*grid-template-columns: minmax\(0, 1fr\)/)
    expect(css).toMatch(/\.example-badge \{[^}]*flex: none/)
    expect(css).toMatch(/\.first-meta \{[^}]*flex: none/)
    expect(css).toMatch(/@container first-card \(max-width: 190px\)/)
  } finally { data.records = [] }
})

it('keeps the order of the narrow two-column width apart from the wide one', async () => {
  window.matchMedia = vi.fn((query: string) => Object.assign(new EventTarget(), { matches: query.includes('1100px') })) as unknown as typeof window.matchMedia
  await show()
  expect(shown()).toEqual(START)
  expect(cardOf('Usage').querySelector('.first-card-resize')).toBeNull()
  await openMenu('Usage'); expect(screen.queryByRole('menuitem', { name: 'Larger' })).toBeNull()
  await act(async () => { fireEvent.click(screen.getByRole('menuitem', { name: 'Move Usage up' })) })
  expect(shown()[5]).toBe('Usage'); expect(shown()).toHaveLength(7)
  const saved = stored as DashboardLayout
  expect(saved.cards.map(card => card.id)).toEqual(START.map((_, index) => createDefaultDashboardLayout().cards[index]!.id))
  expect(saved.narrowOrder).toBeTruthy()
  expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Reset' }).disabled).toBe(false)
  expect(orderedDashboardCards(saved, 'narrow').findIndex(card => card.kind === 'usage')).toBe(5)
})
