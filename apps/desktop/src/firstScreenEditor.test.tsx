// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_SOLUM_SETTINGS } from '../../../packages/core/src/settings/settings'
import { createDashboardPreset } from '../../../packages/core/src/settings/layoutPresets'
import { createDefaultDashboardLayout, moveDashboardCard, readDashboardLayout, removeDashboardCard, restoreDashboardLayout, setDashboardCardHidden, type DashboardLayout } from '../../../packages/core/src/settings/dashboardLayout'
import { api, type Bootstrap } from './api'
import { FirstScreen } from './components/FirstScreen'
import { initializeI18n } from './i18n'
import { layBoard, pointer } from './rowPointer'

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
  vi.spyOn(api, 'usage').mockRejectedValue(new Error('no usage here'))
  act(() => initializeI18n().setPreference('en'))
})
afterEach(() => { cleanup(); vi.useRealTimers(); vi.restoreAllMocks() })

const show = async (go: (place: string) => void = () => {}) => { render(<FirstScreen data={data} activity={activity} refresh={refresh} open={() => {}} go={go} openModelSettings={() => {}} chooseMemory={() => {}}/>); await act(async () => {}) }
const cards = () => [...document.querySelectorAll<HTMLElement>('[data-card-id]')]
const shown = () => cards().map(card => card.getAttribute('aria-label'))
const cardOf = (name: string) => cards().find(card => card.getAttribute('aria-label') === name)!
const press = async (name: string) => { await act(async () => { fireEvent.click(screen.getByRole('button', { name })) }) }
const openMenu = (name: string) => press(`Card options for ${name}`)
const menuPress = async (card: string, item: string) => { await openMenu(card); await act(async () => { fireEvent.click(screen.getByRole('menuitem', { name: item })) }) }
const said = () => document.querySelector('.first-status [role=status]')?.textContent ?? ''
const focused = () => document.activeElement?.getAttribute('aria-label') ?? document.activeElement?.textContent ?? ''

it('moves a card with its menu, says where it is, keeps the focus, and has it after another start', async () => {
  await show(); expect(shown()).toEqual(START)
  // The first card cannot go up and the last cannot go down.
  await openMenu('What Solum is doing'); expect(screen.getByRole('menuitem', { name: 'Move up' }).getAttribute('aria-disabled')).toBe('true')
  await openMenu('What Solum is doing')
  await menuPress('Latest notes', 'Move up'); await menuPress('Latest notes', 'Move up')
  expect(shown()).toEqual(['What Solum is doing', 'Today', 'Latest notes', 'Tasks', 'Notices', 'Connections', 'Usage'])
  expect([focused(), said()]).toEqual(['Card options for Latest notes', 'Latest notes is now at place 3 of 7.'])
  // Undo takes that step back, and the next change has its own.
  await menuPress('Latest notes', 'Move down')
  expect(shown()[2]).toBe('Tasks')
  await press('Undo'); expect(shown()[2]).toBe('Latest notes'); expect(said()).toBe('That is taken back.')
  expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull()
  // The next step has its own Undo, and what was saved is there after another start.
  await menuPress('Usage', 'Move up'); cleanup(); await show(); expect(shown()[5]).toBe('Usage')
})

it('hides a card and brings it back from Add a card, and a hidden one loads nothing', async () => {
  stored = setDashboardCardHidden(createDefaultDashboardLayout(), 'notifications', true)
  await show(); expect(shown()).not.toContain('Notices'); expect(api.notices).not.toHaveBeenCalled()
  await press('Add a card'); expect(within(screen.getByRole('region', { name: 'Add a card' })).getByText('Notices')).toBeTruthy()
  await press('Show Notices on the first screen')
  expect(shown()).toEqual(START); expect(api.notices).toHaveBeenCalled()
  await menuPress('Today', 'Hide')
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
})

it('puts everything back as it was at first, and one Undo has it again', async () => {
  await show()
  expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Reset the dashboard' }).disabled).toBe(true)
  await menuPress('Tasks', 'Hide'); await menuPress('Usage', 'Move up')
  const own = shown()
  await press('Reset the dashboard')
  expect(shown()).toEqual(START); expect(stored).toBeUndefined(); expect(said()).toBe('The first screen is as it was at first.')
  await press('Undo'); expect(shown()).toEqual(own)
  // The menu of each card has it too.
  await menuPress('Today', 'Reset the dashboard'); expect(shown()).toEqual(START)
})

it('puts a card that a later version brought at the end and changes nothing else', async () => {
  const own = setDashboardCardHidden(moveDashboardCard(createDefaultDashboardLayout(), 'notifications', 0), 'usage', true)
  stored = removeDashboardCard(own, 'notes')
  await show()
  expect(shown()).toEqual(['Notices', 'What Solum is doing', 'Today', 'Tasks', 'Connections', 'Latest notes'])
  // From the next change on, the layout has the new card at the end, hidden as it came.
  await menuPress('Notices', 'Move down')
  expect((stored as DashboardLayout).cards.map(({ kind }) => kind).at(-1)).toBe('notes')
  expect((stored as DashboardLayout).cards.slice(0, 4).map(({ kind }) => kind)).toEqual(['live-activity', 'notifications', 'today-calendar', 'onedb-board'])
})

it('keeps the small layout small, and offers the other parts', async () => {
  stored = createDashboardPreset('minimal')
  await show(); expect(shown()).toEqual(['What Solum is doing'])
  await press('Add a card'); expect(within(screen.getByRole('region', { name: 'Add a card' })).getAllByRole('listitem')).toHaveLength(6)
})

it('shows a change at once, puts it back when it was not saved, and asks to look again', async () => {
  await show()
  let fail = (_: Error) => {}
  vi.mocked(api.saveDashboardLayout).mockImplementationOnce(() => new Promise((_, reject) => { fail = reject }))
  await menuPress('Usage', 'Move up'); expect(shown()[5]).toBe('Usage')
  await act(async () => fail(new Error('offline')))
  expect(shown()).toEqual(START); expect(screen.getByRole('alert').textContent).toBe('The arrangement could not be read or saved. Refresh before changing it.')
  await press('Refresh'); expect(screen.queryByRole('alert')).toBeNull()
  await menuPress('Usage', 'Move up'); expect(shown()[5]).toBe('Usage')
})

it('sends one change at a time, and of those that wait only the last one', async () => {
  await show()
  const sent: DashboardLayout[] = [], answers: (() => void)[] = []
  vi.mocked(api.saveDashboardLayout).mockImplementation(layout => new Promise(resolve => { sent.push(layout); answers.push(() => { stored = layout; resolve(answer()) }) }))
  for (let times = 0; times < 4; times++) await menuPress('Usage', 'Move up')
  expect(shown().indexOf('Usage')).toBe(2); expect(sent).toHaveLength(1)
  await act(async () => answers[0]!())
  expect(sent).toHaveLength(2); expect(sent[1]!.cards.findIndex(({ id }) => id === 'usage')).toBe(2)
  // The answer to the first one does not bring the card back to where it was then.
  expect(shown().indexOf('Usage')).toBe(2)
  await act(async () => answers[1]!()); expect(shown().indexOf('Usage')).toBe(2); expect(sent).toHaveLength(2)
})

it('has every part when solumd does not answer, and lets nothing be changed until it does', async () => {
  vi.mocked(api.dashboardLayout).mockRejectedValueOnce(new Error('away'))
  await show(); expect(shown()).toEqual(START)
  expect(screen.queryByRole('button', { name: 'Card options for Usage' })).toBeNull(); expect(screen.queryByRole('button', { name: 'Resize Usage' })).toBeNull()
  await press('Refresh'); await menuPress('Usage', 'Move up'); expect(shown()[5]).toBe('Usage')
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

describe('with the pointer', () => {
  const ROW = 1090
  let row: { width: number; height: (card: HTMLElement) => number }
  beforeEach(() => { row = layBoard({ width: ROW, height: () => 100 }) })
  const boxOf = (name: string) => {
    const { transform, inlineSize, blockSize } = cardOf(name).style, [left, top] = transform.match(/-?\d+/g)!.map(Number) as [number, number]
    return { left, top, width: parseInt(inlineSize), height: blockSize ? parseInt(blockSize) : 100 }
  }
  const boxes = (): Record<string, ReturnType<typeof boxOf>> => Object.fromEntries(shown().map(name => [name!, boxOf(name!)]))
  /** Presses 10 pixels into the card and goes that far. Nothing pulls, unless `pulls` is said. */
  const drag = (name: string, across: number, down: number, { pulls = false, done = true, from = cardOf(name).querySelector<Element>('h3')! } = {}) => act(async () => {
    const { left, top } = boxOf(name), more = { ctrlKey: !pulls }
    pointer('down', from, left + 10, top + 10); pointer('move', window, left + 10 + across / 2, top + 10 + down / 2, more); pointer('move', window, left + 10 + across, top + 10 + down, more)
    if (done) pointer('up', window, left + 10 + across, top + 10 + down, more)
  })
  const edge = (name: string, which: 'end' | 'bottom') => cardOf(name).querySelector(`[data-edge="${which}"]`)!
  const corner = (name: string) => screen.getByRole('button', { name: `Resize ${name}` })
  const stretch = (handle: Element, across: number, down: number, { pulls = false, done = true, ...more } = {} as { pulls?: boolean; done?: boolean } & Parameters<typeof pointer>[4]) => act(async () => {
    pointer('down', handle, 500, 500, more); pointer('move', window, 500 + across, 500 + down, { ctrlKey: !pulls, ...more })
    if (done) pointer('up', window, 500 + across, 500 + down, { ctrlKey: !pulls, ...more })
  })
  const overlap = () => Object.values(boxes()).some((a, at, all) => all.slice(at + 1).some(b => a.left < b.left + b.width && b.left < a.left + a.width && a.top < b.top + b.height && b.top < a.top + a.height))

  it('puts a card where it is let go, with the room beside it left free, and has it there after another start', async () => {
    await show()
    const before = boxes()
    await drag('Usage', 300, -228)
    expect(boxOf('Usage')).toEqual({ ...before.Usage, left: before.Usage!.left! + 300, top: 0 })
    // What was there makes room below, and the rest stays.
    expect(boxOf('Today')).toEqual({ ...before.Today, top: 114 }); expect(boxOf('What Solum is doing')).toEqual(before['What Solum is doing'])
    expect(overlap()).toBe(false); expect(said()).toBe('Usage is now at place 2 of 7.')
    expect(api.saveDashboardLayout).toHaveBeenCalledOnce()
    const after = boxes(); cleanup(); await show(); expect(boxes()).toEqual(after)
    // The same arrangement in a wider window.
    cleanup(); row.width = 1402; await show()
    expect(boxOf('Usage').left / (1402 + 14)).toBeCloseTo(after.Usage!.left! / (ROW + 14), 2); expect(overlap()).toBe(false)
  })

  it('draws where the card will be while it is held, and brings all back on Esc', async () => {
    await show()
    const before = boxes()
    await drag('Usage', 300, -200, { done: false })
    expect(cardOf('Usage').hasAttribute('data-dragging')).toBe(true)
    // The card is under the pointer, and its outline where it lands.
    expect(boxOf('Usage')).toMatchObject({ left: before.Usage!.left! + 300, top: 28 })
    const landing = document.querySelector<HTMLElement>('.first-landing')!
    expect([landing.style.insetInlineStart, landing.style.insetBlockStart, landing.style.inlineSize]).toEqual([`${before.Usage!.left! + 300}px`, '0px', `${before.Usage!.width}px`])
    expect(boxOf('Today').top).toBe(114)
    await act(async () => { fireEvent.keyDown(window, { key: 'Escape' }) })
    expect(boxes()).toEqual(before); expect(document.querySelector('.first-landing')).toBeNull(); expect(cardOf('Usage').hasAttribute('data-dragging')).toBe(false)
    await act(async () => { pointer('up', window, 400, 30) })
    // Put down where it came from, it changes nothing either.
    await drag('Usage', 2, 9, { pulls: true }); expect(boxes()).toEqual(before)
    expect(api.saveDashboardLayout).not.toHaveBeenCalled()
  })

  it('pulls an edge that is near to the one of a neighbour, shows the line, and lets go of it with Control', async () => {
    await show()
    const { left } = boxOf('Notices')
    await drag('Connections', left + 4, 0, { pulls: true, done: false })
    expect(boxOf('Connections').left).toBe(left); expect(document.querySelectorAll('.first-line').length).toBeGreaterThan(0)
    await act(async () => { fireEvent.keyDown(window, { key: 'Control', ctrlKey: true }) })
    expect(boxOf('Connections').left).toBe(left + 4); expect(document.querySelector('.first-line')).toBeNull()
    await act(async () => { pointer('up', window, left + 14, 238, { ctrlKey: true }) })
    expect(boxOf('Connections').left).toBe(left + 4)
    // Command can be down before the press.
    const { top } = boxOf('Connections'), held = { metaKey: true }
    await act(async () => { pointer('down', cardOf('Connections').querySelector('h3')!, left + 14, top + 10, held); pointer('move', window, left + 7, top + 10, held); pointer('up', window, left + 7, top + 10, held) })
    expect(boxOf('Connections').left).toBe(left - 3)
  })

  it.each([
    ['title', '.first-card-name'],
    ['header gap', 'h3'],
    ['body label', '.first-clock time'],
    ['background', ''],
  ])('takes Today by its %s, and selects no text', async (_, selector) => {
    await show()
    const today = cardOf('Today'), start = selector ? today.querySelector(selector)! : today
    const selects = () => !fireEvent(start, new Event('selectstart', { bubbles: true, cancelable: true }))
    await act(async () => {
      const down = Object.assign(new MouseEvent('pointerdown', { bubbles: true, cancelable: true, buttons: 1, clientX: 600, clientY: 50 }), { pointerType: 'mouse', pointerId: 1 })
      expect(fireEvent(start, down)).toBe(false)
      expect(selects()).toBe(true)
      pointer('move', window, 600, 270)
    })
    expect(boxOf('Today').top).toBe(220); expect(selects()).toBe(true)
    await act(async () => { pointer('up', window, 600, 270) })
    expect(selects()).toBe(false)
    // Notices and Latest notes stood below it, and are above it now.
    const now = boxes(); expect(now.Today!.top).toBe(114); cleanup(); await show(); expect(boxes()).toEqual(now)
  })

  it.each([0, 1])('recognizes a released button only if the initial mask reported it (%i)', async buttons => {
    await show()
    const start = cardOf('Today').querySelector('.first-clock')!
    await act(async () => {
      pointer('down', start, 600, 50, { buttons })
      pointer('move', window, 600, 270, { buttons: 0 })
      pointer('up', window, 600, 270)
    })
    expect(boxOf('Today').top).toBe(buttons === 0 ? 114 : 0)
    expect(api.saveDashboardLayout).toHaveBeenCalledTimes(buttons === 0 ? 1 : 0)
  })

  it('breaks off when the pointer is cancelled, the window is left or the page goes', async () => {
    await show()
    const before = boxes(), begin = async () => { await drag('Today', 0, 220, { done: false }); expect(boxes()).not.toEqual(before) }
    await begin(); await act(async () => { pointer('cancel', window, 600, 270); pointer('up', window, 600, 270) }); expect(boxes()).toEqual(before)
    await begin(); await act(async () => { fireEvent.blur(window); pointer('up', window, 600, 270) }); expect(boxes()).toEqual(before)
    await begin(); cleanup(); pointer('up', window, 600, 270)
    expect(api.saveDashboardLayout).not.toHaveBeenCalled()
  })

  it('moves a card by a button or a line in it, which is a click only while the pointer hardly moves', async () => {
    const go = vi.fn(); await show(go)
    const before = boxes(), button = within(cardOf('Today')).getByRole('button', { name: 'Connect a calendar' })
    const hold = (x: number, y: number) => act(async () => { pointer('down', button, 600, 50); pointer('move', window, x, y) })
    /** A browser sends the click right after the press has ended. */
    const letGo = async (x: number, y: number) => { await act(async () => { pointer('up', window, x, y); fireEvent.click(button, { detail: 1 }); await new Promise(done => setTimeout(done)) }); return go.mock.calls.length }
    // A hand that slips.
    await hold(604, 55); expect(await letGo(604, 55)).toBe(1); expect(boxes()).toEqual(before)
    await hold(600, 270); expect(await letGo(600, 270)).toBe(1); expect(boxOf('Today').top).toBe(114)
    await press('Undo'); expect(boxes()).toEqual(before)
    // Broken off, it is no click either, and the next press is one again.
    await hold(600, 270); await act(async () => { fireEvent.keyDown(window, { key: 'Escape' }) }); expect(boxes()).toEqual(before)
    expect(await letGo(600, 270)).toBe(1); await hold(600, 50); expect(await letGo(600, 50)).toBe(2); expect(boxes()).toEqual(before)
  })

  it('leaves fields, modified text selection, touch scrolling and secondary clicks alone', async () => {
    await show()
    const before = boxes(), today = cardOf('Today'), body = today.querySelector('.first-clock')!
    const field = document.createElement('input'), editable = document.createElement('span'), scrolls = document.createElement('div')
    editable.setAttribute('contenteditable', 'true'); scrolls.tabIndex = 0
    today.append(field, editable, scrolls)
    await act(async () => {
      for (const control of [field, editable, scrolls]) { pointer('down', control, 600, 50); pointer('move', window, 600, 270); pointer('up', window, 600, 270) }
      for (const options of [{ shiftKey: true }, { altKey: true }, { pointerType: 'touch' }, { pointerType: 'pen' }, { button: 2 }]) {
        pointer('down', body, 600, 50, options); pointer('move', window, 600, 270, options); pointer('up', window, 600, 270, options)
      }
    })
    expect(boxes()).toEqual(before); expect(api.saveDashboardLayout).not.toHaveBeenCalled()
    await openMenu('Today'); expect(screen.getByRole('menuitem', { name: 'Move up' })).toBeTruthy()
  })

  it('makes a card as large as the pointer says at its corner and its edges, and keeps it', async () => {
    await show()
    const before = boxOf('Usage')
    await stretch(corner('Usage'), 37, 81)
    expect(boxOf('Usage')).toEqual({ ...before, width: before.width + 37, height: 181 }); expect(said()).toBe(`Usage is now ${before.width + 37} pixels wide and 181 high.`)
    await stretch(edge('Usage', 'end'), -60, 500); expect(boxOf('Usage')).toEqual({ ...before, width: before.width - 23, height: 181 })
    await stretch(edge('Usage', 'bottom'), 500, -50); expect(boxOf('Usage')).toEqual({ ...before, width: before.width - 23, height: 131 })
    expect(overlap()).toBe(false)
    const now = boxes(); cleanup(); await show(); expect(boxes()).toEqual(now)
    // As small as a few words in one line, and never wider than the row.
    await stretch(corner('Usage'), -900, -900); expect(boxOf('Usage')).toMatchObject({ width: 150, height: 44 })
    await stretch(corner('Usage'), 2000, 0); expect(boxOf('Usage').left + boxOf('Usage').width).toBe(ROW)
  })

  it('keeps the height of its content while only the width changes, and again after "Fit to content"', async () => {
    await show()
    await openMenu('Usage'); expect(screen.getByRole('menuitem', { name: 'Fit to content' }).getAttribute('aria-disabled')).toBe('true'); await openMenu('Usage')
    await stretch(edge('Usage', 'end'), 40, 0)
    expect(cardOf('Usage').style.blockSize).toBe(''); expect((stored as DashboardLayout).cards.find(({ id }) => id === 'usage')!.place).not.toHaveProperty('height')
    await stretch(edge('Usage', 'bottom'), 0, 60); expect(cardOf('Usage').style.blockSize).toBe('160px')
    await menuPress('Usage', 'Fit to content')
    expect(cardOf('Usage').style.blockSize).toBe(''); expect(said()).toBe('Usage is as high as its content again.')
    await press('Undo'); expect(cardOf('Usage').style.blockSize).toBe('160px')
  })

  it('takes the corner with a finger, and leaves the edges and the surface to scrolling', async () => {
    await show()
    const before = boxes()
    await stretch(edge('Usage', 'end'), 60, 0, { pointerType: 'touch' }); await stretch(edge('Usage', 'bottom'), 0, 60, { pointerType: 'pen' })
    expect(boxes()).toEqual(before)
    await stretch(corner('Usage'), 60, 60, { pointerType: 'touch' }); expect(boxOf('Usage')).toMatchObject({ width: before.Usage!.width + 60, height: 160 })
  })

  it('changes the size with the arrow keys, and one Undo takes the whole series back', async () => {
    await show()
    const before = boxOf('Usage'), grip = corner('Usage'), key = (key: string, shiftKey = false) => act(async () => { fireEvent.keyDown(grip, { key, shiftKey }) })
    grip.focus()
    await key('ArrowRight'); await key('ArrowRight', true); await key('ArrowDown'); await key('ArrowDown', true); await key('ArrowLeft')
    expect(boxOf('Usage')).toEqual({ ...before, width: before.width + 64, height: 180 }); expect(said()).toBe(`Usage is now ${before.width + 64} pixels wide and 180 high.`)
    expect(document.getElementById(grip.getAttribute('aria-describedby')!)!.textContent).toBe('The arrow keys change the size, and with Shift in larger steps.')
    await press('Undo'); expect(boxOf('Usage')).toEqual(before); expect(cardOf('Usage').style.blockSize).toBe('')
  })

  it('lets a card change places with the next one by its menu once it stands freely', async () => {
    await show(); await drag('Usage', 300, -228)
    const before = boxes()
    await menuPress('Usage', 'Move down')
    expect(boxOf('Usage').top).toBeGreaterThan(before.Usage!.top!); expect(overlap()).toBe(false)
    await press('Undo'); expect(boxes()).toEqual(before)
  })

  it('puts the cards below each other in a narrow row, and keeps what is arranged there apart from the wide one', async () => {
    await show(); await drag('Usage', 300, -228); await stretch(corner('Notices'), -100, 50)
    const wide = boxes(), kept = (stored as DashboardLayout).cards.map(({ place }) => place)
    cleanup(); row.width = 420; await show()
    for (const { left, width } of Object.values(boxes())) expect([left, width]).toEqual([0, 420])
    expect(overlap()).toBe(false)
    await stretch(edge('Usage', 'end'), -120, 0); expect(boxOf('Usage').width).toBe(300)
    expect((stored as DashboardLayout).cards.map(({ place }) => place)).toEqual(kept)
    expect((stored as DashboardLayout).cards.every(({ narrowPlace }) => narrowPlace)).toBe(true)
    cleanup(); row.width = ROW; await show(); expect(boxes()).toEqual(wide)
  })
})
