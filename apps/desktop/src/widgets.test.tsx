// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createDefaultDashboardLayout, orderedDashboardCards, placeDashboardCards, readDashboardLayout, restoreDashboardLayout, withWidgetCards } from '../../../packages/core/src/settings/dashboardLayout'
import { DEFAULT_SOLUM_SETTINGS } from '../../../packages/core/src/settings/settings'
import { HOME_WIDGET_TEXTS } from '../../../packages/core/src/models/homeWidgets'
import { api, type Bootstrap, type ToolStep, type WidgetSpec, type WidgetValues } from './api'
import { ChatAnswer } from './components/ChatAnswer'
import { FirstScreen } from './components/FirstScreen'
import { WidgetView } from './components/WidgetView'
import { initializeI18n } from './i18n'
import { layBoard } from './rowPointer'
import { bills, mockWidgets, type Task } from './widgetTestFixture'
import { widgetsForChat } from './widgets'

const data = { settings: DEFAULT_SOLUM_SETTINGS, records: [], jobs: [], nextRuns: {}, models: [], dashboards: [], evaluatedDashboards: [], memoryStatuses: [], activeMemorySystem: 'memory-forest', budget: { limitUsd: 0, spentUsd: 0, callsWithoutCost: 0, warning: false, usedUp: false, models: [] } } as unknown as Bootstrap
const activity = { running: 0, waiting: 0, items: [], groups: [], projects: [], recent: [] }
const tasks = (): Task[] => [{ id: 't1', title: 'Rent', at: '2030-05-20' }, { id: 't2', title: 'Phone' }]
const saved = (widget: WidgetSpec = bills(), id = 'w-1') => ({ id, widget, wish: 'my bills', createdAt: '2030-01-01T00:00:00.000Z', updatedAt: '2030-01-01T00:00:00.000Z' })
const usage: WidgetSpec = { version: 1, title: 'My usage', size: 'medium', parts: [{ kind: 'usage', groupBy: 'model', period: 'this_week' }] }
let stored: unknown
beforeEach(() => {
  stored = undefined
  const answer = () => ({ layout: stored ? restoreDashboardLayout(stored).layout : createDefaultDashboardLayout() })
  vi.spyOn(api, 'dashboardLayout').mockImplementation(async () => answer())
  vi.spyOn(api, 'saveDashboardLayout').mockImplementation(async layout => { stored = readDashboardLayout(JSON.parse(JSON.stringify(layout))); return answer() })
  vi.spyOn(api, 'resetDashboardLayout').mockImplementation(async () => { stored = undefined; return answer() })
  vi.spyOn(api, 'notices').mockResolvedValue({ notices: [], unchecked: [] }); vi.spyOn(api, 'brief').mockResolvedValue(null)
  act(() => initializeI18n().setPreference('en'))
})
afterEach(() => { cleanup(); vi.useRealTimers(); vi.restoreAllMocks(); act(() => widgetsForChat.set(undefined)) })

const askInChat = vi.fn(), open = vi.fn(), writeNote = vi.fn(), refresh = vi.fn(async () => undefined)
const show = async (more: Partial<Bootstrap> = {}) => { render(<FirstScreen data={{ ...data, ...more }} activity={activity} refresh={refresh} open={open} go={() => {}} openModelSettings={() => {}} chooseMemory={() => {}} writeNote={writeNote} askInChat={askInChat}/>); await act(async () => {}) }
const cards = () => [...document.querySelectorAll('.first-card')].map(card => card.getAttribute('aria-label'))
const press = async (name: string | RegExp, within_: ReturnType<typeof within> = screen) => { await act(async () => { fireEvent.click(within_.getByRole('button', { name })) }) }
const menuPress = async (card: string, item: string) => { await act(async () => { fireEvent.click(within(document.querySelector<HTMLElement>(`[data-card-id][aria-label="${card}"]`)!).getByRole('button', { name: `Card options for ${card}` })) }) ; await act(async () => { fireEvent.click(screen.getByRole('menuitem', { name: item })) }) }
const later = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 230)) })

describe('a widget draws', () => {
  const values = (...parts: WidgetValues['parts']): WidgetValues => ({ version: 1, title: 'Mine', size: 'medium', at: '2030-05-15T00:00:00Z', timeZone: 'UTC', parts })
  it('every part, with a table for the chart and a name for each', async () => {
    render(<WidgetView values={values(
      { kind: 'kpi', title: 'Late', tone: 'destructive', value: 1234 }, { kind: 'record_list', title: 'Next', total: 9, records: [{ id: 'a', title: 'First', at: '2030-05-20', check: true }] }, { kind: 'progress', done: 1, total: 4 },
      { kind: 'chart', title: 'Done', style: 'bar', total: 3, days: [{ day: '2030-05-14', count: 1 }, { day: '2030-05-15', count: 2 }] }, { kind: 'clock', zone: 'Asia/Tokyo' }, { kind: 'text', text: 'Slow is\nsmooth <b>' },
    )} models={[]}/>)
    expect(screen.getByRole('region', { name: 'Late' }).textContent).toBe('Late1,234')
    expect(screen.getByRole('region', { name: 'Next' }).textContent).toBe('NextFirstMay 208 more')
    // Only a list with check boxes has any.
    expect(screen.queryByRole('checkbox')).toBeNull()
    expect(screen.getByRole('progressbar').getAttribute('value')).toBe('1'); expect(screen.getByText('1 of 4 done')).toBeTruthy()
    const table = await screen.findByRole('table', { hidden: true }, { timeout: 5000 })
    expect(within(table).getAllByRole('row', { hidden: true }).map(row => row.textContent)).toEqual(['DateCount', 'May 14, 20301', 'May 15, 20302'])
    expect(screen.getByText(/Asia\/Tokyo$/)).toBeTruthy()
    expect(document.querySelector('[data-part=text]')!.textContent).toBe('Slow is\nsmooth <b>')
  })

  it('calls the models by their names, marks only what is estimated, and says once how many requests reported nothing', async () => {
    const counted = { calls: 1, failures: 0, tokens: 0, unknownCalls: 0, estimatedCalls: 0 }
    const models = [{ id: 'model-0', name: 'Model 0', kind: 'cli', available: true, note: '' }, { id: 'model-2', name: 'Example (API)', kind: 'api', available: true, note: '' }] as Bootstrap['models']
    const rows = Array.from({length: 6}, (_, i) => ({ ...counted, label: 'model-' + i, tokens: i === 2 ? 17 : 0, unknownCalls: i === 0 ? 1 : 0, estimatedCalls: i === 2 ? 1 : 0 }))
    render(<WidgetView values={values({ kind: 'usage', period: 'this_week', groupBy: 'model', rows, total: { ...counted, calls: 6, unknownCalls: 1, estimatedCalls: 1, tokens: 17 } })} models={models}/>)
    const scroll = screen.getByRole('region', { name: 'Usage by model' })
    expect(scroll.tabIndex).toBe(0)
    const table = within(within(scroll).getByRole('table', { name: 'Usage by model' }))
    expect(table.getAllByRole('row').slice(1, 4).map(row => row.textContent)).toEqual(['Model 01–Not reported', 'model-11 0', 'Example (API)1Estimated 17'])
    expect(screen.getByText('Counted by Solum from its own requests. Use outside Solum is not in it. 1 request reported no tokens.')).toBeTruthy()
    expect(document.body.textContent).not.toMatch(/Incomplete|Unknown/)
    expect(table.queryByText('model-5')).toBeNull()
    await press('Show more')
    expect(table.getByText('model-5')).toBeTruthy()
  })

  it('writes the days of its usage as dates', () => {
    const day = { calls: 1, failures: 0, tokens: 5, unknownCalls: 0, estimatedCalls: 0 }
    render(<WidgetView values={values({ kind: 'usage', period: 'this_week', groupBy: 'day', rows: [{ ...day, label: '2030-05-14' }], total: day })} models={[]}/>)
    expect(screen.getByRole('rowheader').textContent).toBe('May 14')
    expect(screen.queryByText(/reported no/)).toBeNull()
  })

  it('a countdown in days, and in hours on the last day', () => {
    vi.useFakeTimers({ now: new Date(2030, 4, 15, 12) })
    const said = (to?: string) => { cleanup(); render(<WidgetView values={values({ kind: 'countdown', ...(to && { to }) })} models={[]}/>); return document.querySelector('.metric-value')?.textContent ?? document.querySelector('.muted')!.textContent }
    expect([said('2030-05-20'), said('2030-05-15'), said('2030-05-10'), said('2030-05-15T18:30'), said('2030-05-17T09:00'), said()]).toEqual(['in 5 days', 'Today', '5 days ago', 'in 6 h 30 min', 'in 2 days', 'Nothing comes up.'])
  })

  it('a part of a later version as a line, and nothing that can be pressed without someone to do it', () => {
    render(<WidgetView values={values({ kind: 'map' } as never, { kind: 'check_list', total: 1, records: [{ id: 'a', title: 'First', check: true }] }, { kind: 'buttons', buttons: [{ do: 'check_off', record: { id: 'a', title: 'First', check: true } }, { do: 'write_note' }, { do: 'ask_home', question: 'What next?' }] })} models={[]}/>)
    expect(screen.getByText('A newer version of Solum shows this part.')).toBeTruthy()
    for (const control of [...screen.getAllByRole('button'), screen.getByRole('checkbox')]) expect((control as HTMLButtonElement).disabled).toBe(true)
  })
})

describe('on the first screen', () => {
  it('puts an example in the draft, and previews changes to the period and grouping before saving', async () => {
    const made = mockWidgets([saved(usage)])
    const question = 'Show this week’s usage by model on my dashboard'
    await show(); await press('Add a card'); await press(question)
    expect(askInChat).toHaveBeenLastCalledWith({ question })
    expect(made.add).not.toHaveBeenCalled()
    await menuPress('My usage', 'Edit')
    const form = within(screen.getByRole('form', { name: 'Change “My usage”' }))
    fireEvent.change(form.getByRole('combobox', { name: 'Period' }), { target: { value: 'last_30_days' } })
    fireEvent.change(form.getByRole('combobox', { name: 'Group by' }), { target: { value: 'day' } })
    expect(form.getByRole<HTMLButtonElement>('button', { name: 'Save' }).disabled).toBe(true)
    await later()
    expect(within(form.getByRole('group', { name: 'Preview' })).getByText('No requests yet.')).toBeTruthy()
    await press('Save', form)
    expect(made.made[0]?.widget.parts).toEqual([{ kind: 'usage', period: 'last_30_days', groupBy: 'day' }])
  })

  it('stands behind the other parts, checks a task off, and takes that back', async () => {
    const made = mockWidgets([saved()], tasks())
    const look = vi.spyOn(api, 'recordChange').mockResolvedValue({ state: 'current', made: 'edit', title: 'Rent', before: { status: 'todo' }, after: { status: 'done' } } as never)
    await show()
    expect(cards().at(-1)).toBe('Bills')
    const card = () => within(screen.getByRole('region', { name: 'Bills' }))
    await act(async () => { fireEvent.click(card().getByRole('checkbox', { name: 'Mark as done: Rent' })) })
    expect(made.check).toHaveBeenCalledWith('t1'); expect(refresh).toHaveBeenCalled()
    expect(card().queryByRole('checkbox', { name: 'Mark as done: Rent' })).toBeNull(); expect(card().getByRole('checkbox', { name: 'Mark as done: Phone' })).toBeTruthy()
    expect(look).toHaveBeenCalledWith('t1', 'receipt-t1')
    vi.spyOn(api, 'undoRecordChange').mockImplementation(async () => { made.tasks[0]!.done = false; return { state: 'undone', title: 'Rent' } as never })
    await press('Undo: Rent', card())
    expect(card().getByRole('checkbox', { name: 'Mark as done: Rent' })).toBeTruthy()
    fireEvent.click(within(card().getByRole('list')).getByRole('button', { name: /^Rent/ })); expect(open).toHaveBeenLastCalledWith('t1')
  })

  it('writes a note and puts its question into the chat', async () => {
    mockWidgets([saved({ version: 1, title: 'Buttons', size: 'small', parts: [{ kind: 'buttons', buttons: [{ do: 'write_note', label: 'New idea' }, { do: 'ask_home', question: 'What is next?' }] }] })])
    await show(); await press('New idea'); await press('What is next?')
    expect(writeNote).toHaveBeenCalledOnce(); expect(askInChat).toHaveBeenLastCalledWith({ question: 'What is next?' })
  })

  it('is moved, hidden and shown like the others, and a hidden one is not looked up', async () => {
    const made = mockWidgets([saved()], tasks())
    await show(); await menuPress('Bills', 'Move up')
    expect(cards().slice(-2)).toEqual(['Bills', 'Usage'])
    await menuPress('Bills', 'Hide')
    expect(cards()).not.toContain('Bills'); expect(made.widgets).toHaveBeenLastCalledWith(['w-1'])
    cleanup(); made.widgets.mockClear(); await show()
    expect(made.widgets.mock.calls).toEqual([[['w-1']]])
    await press('Reset the dashboard')
    expect(cards().at(-1)).toBe('Bills'); expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Reset the dashboard' }).disabled).toBe(true)
  })

  it('is removed, and comes back at its place', async () => {
    const made = mockWidgets([saved()], tasks())
    await show(); await menuPress('Bills', 'Move up'); const order = cards()
    await menuPress('Bills', 'Remove')
    expect(cards()).not.toContain('Bills'); expect(made.made).toEqual([])
    expect(screen.getByText('“Bills” is removed.')).toBeTruthy(); expect(document.activeElement!.textContent).toBe('Undo')
    await press('Undo')
    expect(cards()).toEqual(order); expect(made.made[0]).toMatchObject({ id: 'w-1', wish: 'my bills' })
  })

  it('is changed by hand, shows what is more before it counts, and goes back', async () => {
    layBoard({ width: 1088, height: () => 100 })
    const made = mockWidgets([saved(bills({ limit: 1 }))], tasks())
    await show(); await menuPress('Bills', 'Edit')
    const form = () => within(screen.getByRole('form', { name: 'Change “Bills”' })), save = () => form().getByRole<HTMLButtonElement>('button', { name: 'Save' })
    await later(); expect(save().disabled).toBe(true); expect(form().queryByText(/more than before/)).toBeNull()
    fireEvent.change(form().getByLabelText('Name'), { target: { value: 'All bills' } }); fireEvent.click(form().getByRole('radio', { name: 'Large' })); fireEvent.change(form().getByLabelText('Lines at most'), { target: { value: '2' } })
    // Not before it was on the screen.
    expect(save().disabled).toBe(true); await later()
    expect(form().getByText('This shows or does more than before: more lines.')).toBeTruthy(); expect(within(form().getByRole('group', { name: 'Preview' })).getByText('Phone')).toBeTruthy()
    await act(async () => { fireEvent.click(save()) })
    expect(made.made[0]!.widget).toMatchObject({ title: 'All bills', size: 'large', parts: [{ query: { limit: 2 } }] })
    expect(document.querySelector<HTMLElement>('[aria-label="All bills"]')!.style.inlineSize).toBe('1088px')
    await press('Undo'); expect(made.made[0]!.widget).toEqual(bills({ limit: 1 })); expect(screen.getByText('That is taken back.')).toBeTruthy()
    await menuPress('Bills', 'Edit'); await press('Change it in the chat')
    expect(askInChat).toHaveBeenLastCalledWith({ change: { id: 'w-1', title: 'Bills' } })
  })

  it('gives the form room in a card that was made small, and that card keeps its size', async () => {
    layBoard({ width: 1086, height: () => 100 })
    mockWidgets([saved()], tasks())
    const all = withWidgetCards(createDefaultDashboardLayout(), ['w-1']), small = { x: 0.8, width: 0.2, height: 60 }
    stored = placeDashboardCards(all, orderedDashboardCards(all).map(({ id, widgetId }) => ({ id, ...(widgetId ? small : { x: 0, width: 0.5 }) })))
    const card = () => document.querySelector<HTMLElement>('[aria-label="Bills"]')!, size = () => [card().style.inlineSize, card().style.blockSize]
    await show(); expect(size()).toEqual(['206px', '60px'])
    await menuPress('Bills', 'Edit')
    expect(size()).toEqual(['340px', '']); expect(screen.queryByRole('button', { name: 'Resize Bills' })).toBeNull()
    // Nor does a change of another card keep the size that it has now.
    await act(async () => { fireEvent.keyDown(screen.getByRole('button', { name: 'Resize Usage' }), { key: 'ArrowRight' }) })
    expect((stored as ReturnType<typeof createDefaultDashboardLayout>).cards.find(({ widgetId }) => widgetId)!.place).toMatchObject(small)
    await press('Cancel'); expect(size()).toEqual(['206px', '60px'])
  })

  it('starts from a ready one, with a date or a tag where it needs one', async () => {
    const made = mockWidgets([], tasks())
    await show(); await press('Add a card'); await press('Due this week'); await later()
    await press('Add to the first screen')
    expect(made.made[0]!.widget).toMatchObject({ title: 'Due this week', parts: [{ kind: 'check_list', query: { when: { by: 'due', in: 'this_week' } } }] }); expect(cards()).toContain('Due this week')
    await press('Undo'); expect(made.made).toEqual([])
    await press('Countdown to a date'); await later()
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Add to the first screen' }).disabled).toBe(true)
    fireEvent.change(screen.getByLabelText('Date'), { target: { value: '2030-12-24' } }); await later(); await press('Add to the first screen')
    expect(made.made[0]!.widget.parts).toEqual([{ kind: 'countdown', to: '2030-12-24' }])
    await press('Latest notes with a tag'); fireEvent.change(screen.getByLabelText('Tag'), { target: { value: '#ideas' } }); await later(); await press('Add to the first screen')
    expect(made.made[1]!.widget).toMatchObject({ title: '#ideas', parts: [{ query: { tags: ['ideas'] } }] })
    await press('Ask in the chat'); expect(askInChat).toHaveBeenLastCalledWith({ question: 'Make me a widget that shows ' })
  })

  it('leaves the chat out in incognito, and says when it cannot be read', async () => {
    const made = mockWidgets([saved()], tasks())
    await show({ incognito: { session: { id: 's' } } } as never); await press('Add a card')
    expect(screen.queryByRole('button', { name: 'Ask in the chat' })).toBeNull()
    stored = readDashboardLayout({ ...createDefaultDashboardLayout(), cards: [...createDefaultDashboardLayout().cards, { id: 'w', kind: 'widget', widgetId: 'w-1' }] })
    cleanup(); made.widgets.mockRejectedValue(new Error('gone')); await show()
    expect(within(screen.getByRole('region', { name: 'Widget' })).getByText('This widget could not be read. Solum tries it again.')).toBeTruthy()
  })
})

describe('in the chat', () => {
  const step = (more: Partial<NonNullable<ToolStep['widgetProposal']>> = {}): ToolStep => ({ server: 'Solum', tool: 'plan_widget', input: {}, outcome: 'answered', text: '', widgetProposal: { id: 'p-1', widget: bills(), wish: 'my bills', ...more } })
  const answer = async (tools: ToolStep[], props: Partial<Parameters<typeof ChatAnswer>[0]> = {}, reply: string = HOME_WIDGET_TEXTS.proposed) => { render(<ChatAnswer answer={{ reply, modelUsed: 'claude', context: [], tools }} modelName={id => id} visible {...props}/>); await act(async () => {}) }
  const card = () => within(screen.getByRole('region', { name: 'Proposed widget' }))

  it('credits a built-in card to Dashboard and keeps a model-authored card attributed', async () => {
    mockWidgets()
    const tools = [step({ widget: usage })]
    await answer(tools, { answer: { reply: HOME_WIDGET_TEXTS.proposed, modelUsed: 'solum-local', context: [], tools } })
    expect(screen.getByText('Dashboard')).toBeTruthy()
    expect(screen.queryByText('solum-local')).toBeNull()
    cleanup()
    await answer(tools)
    expect(screen.getByText('claude')).toBeTruthy()
  })

  it('offers to show a hidden renamed widget, without a second copy or an Undo that deletes the original', async () => {
    const made = mockWidgets([saved({ ...usage, title: 'Mine' })])
    await show(); await answer([step({ widget: usage })])
    expect(card().getByText('On the first screen')).toBeTruthy()
    await menuPress('Mine', 'Hide')
    expect(cards()).not.toContain('Mine')
    await press('Show Mine on the first screen', card())
    await waitFor(() => expect(cards()).toContain('Mine'))
    expect(card().getByText('On the first screen')).toBeTruthy()
    expect(card().queryByRole('button', { name: 'Undo' })).toBeNull()
    expect(made.add).not.toHaveBeenCalled()
    await press('Change', card())
    expect(widgetsForChat.get()).toMatchObject({ change: { id: 'w-1', title: 'Mine' } })
  })

  it('shows the real data and saves nothing before the yes, with Undo after it', async () => {
    const made = mockWidgets([], tasks())
    await answer([step()])
    expect(screen.getByText(HOME_WIDGET_TEXTS.proposed)).toBeTruthy()
    expect(card().getByText('Rent')).toBeTruthy(); expect(card().getByRole<HTMLInputElement>('checkbox', { name: 'Mark as done: Rent' }).disabled).toBe(true)
    expect(card().getByText('Waiting for your approval')).toBeTruthy()
    await press('Not now'); expect(card().getByText('Not added')).toBeTruthy(); expect(card().queryByText('Rent')).toBeNull(); expect(made.add).not.toHaveBeenCalled()
    await press('Show'); await press('Add to the first screen')
    expect(made.add).toHaveBeenCalledWith({ id: 'p-1', widget: bills(), wish: 'my bills', chat: true }); expect(card().getByText('On the first screen')).toBeTruthy()
    cleanup(); await answer([step()]); expect(card().getByText('On the first screen')).toBeTruthy()
    await press('Undo'); expect(made.made).toEqual([]); expect(card().getByRole('button', { name: 'Add to the first screen' })).toBeTruthy()
  })

  it('shows a change before it counts, says what is more, and takes it back', async () => {
    const made = mockWidgets([saved()], tasks()), next = bills({ limit: 8 })
    await answer([step({ widget: next, wish: 'my bills\nmore', of: { id: 'w-1', before: bills(), wish: 'my bills' } })])
    expect(card().getByText('This shows or does more than before: more lines.')).toBeTruthy(); expect(made.made[0]!.widget).toEqual(bills())
    await press('Change it on the first screen'); expect(made.made[0]).toMatchObject({ id: 'w-1', widget: next, wish: 'my bills\nmore' })
    await press('Undo'); expect(made.made[0]).toMatchObject({ widget: bills(), wish: 'my bills' })
  })

  it('goes on in the chat with what is there', async () => {
    mockWidgets([], tasks()); await answer([step()]); await press('Change')
    expect(widgetsForChat.get()).toMatchObject({ change: { id: 'p-1', title: 'Bills' } })
  })

  it('leaves one alone that was changed on the first screen since', async () => {
    mockWidgets([saved(bills({ limit: 2 }), 'p-1')], tasks()); await answer([step()])
    expect(card().getByText('On the first screen, and changed there since')).toBeTruthy(); expect(card().queryByRole('button', { name: 'Add to the first screen' })).toBeNull()
  })

  it('leads to Home from another window, and says in the language of the user why there is none', async () => {
    const made = mockWidgets(), home = vi.fn(); await answer([step()], { onReviewHome: home }); await press('Look at it in Home')
    expect(home).toHaveBeenCalledOnce(); expect(made.widgets).not.toHaveBeenCalled()
    cleanup(); act(() => initializeI18n().setPreference('ko'))
    await answer([{ server: 'Solum', tool: 'plan_widget', input: {}, outcome: 'unused', text: HOME_WIDGET_TEXTS.noData }], {}, HOME_WIDGET_TEXTS.noData)
    await waitFor(() => expect(screen.getByText(/^Solum에는 이에 대한 데이터가 없어서/)).toBeTruthy())
  })
})
