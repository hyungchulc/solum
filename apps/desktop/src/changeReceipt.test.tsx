// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { HOME_CHANGE_TEXTS } from '../../../packages/core/src/models/homeChanges'
import { api, type ChangeState, type OneDbRecord, type ToolStep } from './api'
import { ChatAnswer } from './components/ChatAnswer'
import { initializeI18n } from './i18n'

const step = { server: 'Solum', tool: 'change_record', input: {}, outcome: 'answered' as const, text: '' }
const answer = (change?: Partial<NonNullable<ToolStep['change']>>, reply = 'Everything is done and deleted!', message?: string) => ({ message, reply, modelUsed: 'claude', context: [], tools: [{ ...step, ...(change && { change: { recordId: 't1', receiptId: 'r1', title: 'Report', made: 'edit' as const, type: 'task' as const, ...change } }) }] })
const current: ChangeState = { state: 'current', made: 'edit', title: 'Report', type: 'task', before: { status: 'todo' }, after: { status: 'done' } }
const undo = () => screen.queryByRole('button', { name: 'Undo: Report' })
const show = (value: ReturnType<typeof answer>, open?: () => void) => render(<ChatAnswer answer={value} modelName={id => id} visible onOpenRecord={open}/>)
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.useRealTimers(); act(() => initializeI18n().setPreference('en')) })

it('says what the receipt says and not what a model wrote, opens the record and takes the change back', async () => {
  vi.spyOn(api, 'recordChange').mockResolvedValue(current)
  const back = vi.spyOn(api, 'undoRecordChange').mockResolvedValue({ ...current, state: 'undone' }), open = vi.fn()
  show(answer({}), open)
  expect(screen.getByText('Changed in One DB.')).toBeTruthy(); expect(screen.queryByText(/deleted/)).toBeNull()
  expect(await screen.findByText('Task · To Do → Done')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'Report' })); expect(open).toHaveBeenCalledExactlyOnceWith('t1')
  await act(async () => { fireEvent.click(undo()!) })
  expect(back).toHaveBeenCalledExactlyOnceWith('t1', 'r1')
  expect(screen.getByText('Undone. It is as it was before.')).toBeTruthy(); expect(undo()).toBeNull()
})

it('shows what differs when another window has changed it first, and offers nothing any more', async () => {
  const look = vi.spyOn(api, 'recordChange').mockResolvedValue(current)
  vi.spyOn(api, 'undoRecordChange').mockRejectedValue(Object.assign(new Error('Not undone.'), { status: 409 }))
  show(answer({})); await waitFor(() => expect(undo()).toBeTruthy())
  look.mockResolvedValue({ ...current, state: 'changed', differs: [{ field: 'title', left: 'Report', now: 'Reports' }] })
  await act(async () => { fireEvent.click(undo()!) })
  expect(screen.getByRole('alert').textContent).toBe('Not undone.'); expect(screen.getByText(/cannot be undone here\. Title: Report → Reports/)).toBeTruthy(); expect(undo()).toBeNull()
})

it.each([['trash', 'It is in the trash.'], ['missing', 'It is not in Solum any more.'], ['unverified', 'Its history no longer has this change, so it cannot be undone.']] as const)('offers no Undo when it is %s', async (state, words) => {
  vi.spyOn(api, 'recordChange').mockResolvedValue({ state })
  show(answer({ made: 'create' })); expect(screen.getByText('Added to One DB.')).toBeTruthy()
  expect(await screen.findByText(words, { exact: false })).toBeTruthy(); expect(undo()).toBeNull()
})

it('claims nothing about the record when solumd cannot be asked, and says in Korean and Japanese why nothing was changed', async () => {
  vi.spyOn(api, 'recordChange').mockRejectedValue(new Error('No connection.'))
  await act(async () => { show(answer({})) }); expect(undo()).toBeNull(); cleanup()
  act(() => initializeI18n().setPreference('ko')); show(answer(undefined, HOME_CHANGE_TEXTS.already)); expect(screen.getByText(/이미 그렇게 되어 있어서/)).toBeTruthy(); cleanup()
  act(() => initializeI18n().setPreference('ja')); show(answer(undefined, HOME_CHANGE_TEXTS.several)); expect(screen.getByText(/複数あります/)).toBeTruthy()
})

it('says in one line what it is and when, with the weekday, and with the year only where it is another one', async () => {
  vi.useFakeTimers({ now: new Date(2027, 0, 2, 12), toFake: ['Date'] })
  const look = vi.spyOn(api, 'recordChange'), at = (text: string) => new Date(text).toISOString(), made = { state: 'current', made: 'create', title: 'Report' } as const
  const line = async (state: ChangeState, more: Partial<NonNullable<ToolStep['change']>> = { made: 'create' }) => {
    cleanup(); look.mockResolvedValue(state); show(answer(more)); await waitFor(() => expect(undo()).toBeTruthy())
    return screen.getByRole('group', { name: 'Change of a record' }).querySelector('p.muted')!.textContent!.replace(/\s/g, ' ')
  }
  expect(await line({ ...made, type: 'event', after: { title: 'Report', startAt: at('2027-01-07T14:00'), endAt: at('2027-01-07T15:30') } })).toBe('Event · Thu, Jan 7, 2:00 – 3:30 PM')
  expect(await line({ ...made, type: 'event', after: { title: 'Report', startAt: '2028-02-03', endAt: '2028-02-05' } })).toBe('Event · Thu, Feb 3 – Sat, Feb 5, 2028')
  expect(await line({ ...made, type: 'task', after: { title: 'Rent', dueAt: '2027-02-01', repeat: { rule: 'FREQ=MONTHLY;BYMONTHDAY=1', at: '2027-02-01', series: 't1' } } })).toBe('Task · Mon, Feb 1 · Every month: Day 1')
  expect(await line({ ...made, type: 'task', after: { title: 'Report' } })).toBe('Task')
  expect(await line({ ...current, before: { status: 'todo', dueAt: '2027-01-04', priority: 'low' }, after: { status: 'done', dueAt: at('2027-01-06T09:30'), priority: 'high' } }, {})).toBe('Task · To Do → Done · Mon, Jan 4 → Wed, Jan 6, 9:30 AM')
  expect(screen.getByText('Priority: Low → High')).toBeTruthy()
  expect(await line({ ...current, type: 'event', before: { startAt: at('2027-01-05T10:00'), endAt: at('2027-01-05T11:00') }, after: { startAt: at('2027-01-12T10:00'), endAt: at('2027-01-12T11:00') } }, {})).toBe('Event · Tue, Jan 5, 10:00 – 11:00 AM → Tue, Jan 12, 10:00 – 11:00 AM')
  // Only the end was moved.
  expect(await line({ ...current, type: 'event', before: { endAt: at('2027-01-05T11:00') }, after: { endAt: at('2027-01-05T12:00') } }, {})).toBe('Event')
  expect(screen.getByText(/^Event end: Tue, Jan 5, 11:00/)).toBeTruthy()
})

it('speaks the language of the message, and not that of the app', async () => {
  vi.useFakeTimers({ now: new Date(2027, 0, 2, 12), toFake: ['Date'] })
  vi.spyOn(api, 'recordChange').mockResolvedValue({ state: 'current', made: 'create', title: '우유 사기', type: 'task', after: { title: '우유 사기', dueAt: new Date('2027-01-03T15:00').toISOString() } })
  const card = () => screen.getByRole('group').textContent!.replace(/\s/g, ' ')
  show(answer({ made: 'create', title: '우유 사기' }, 'x', '내일 오후 3시에 우유 사기 추가해줘'))
  expect(await screen.findByRole('button', { name: '되돌리기: 우유 사기' })).toBeTruthy()
  expect(screen.getByText('One DB에 추가했습니다.')).toBeTruthy(); expect(card()).toBe('우유 사기작업 · 1월 3일 (일) 오후 3:00되돌리기'); expect(screen.getByRole('group').lang).toBe('ko')
  expect(screen.getByRole('button', { name: 'Copy answer' })).toBeTruthy()
  cleanup(); act(() => initializeI18n().setPreference('ko'))
  show(answer({ made: 'create', title: '우유 사기' }, 'x', 'Add milk'))
  expect(await screen.findByText('Added to One DB.')).toBeTruthy(); expect(await screen.findByText(/^Task · Sun, Jan 3, 3:00/)).toBeTruthy()
  cleanup(); show(answer(undefined, HOME_CHANGE_TEXTS.already, 'Mark it as done')); expect(screen.getByText('Nothing was changed. It is so already.')).toBeTruthy()
})

it('says which words about the time are in the notes, and not again what the notes are', async () => {
  const look = vi.spyOn(api, 'recordChange').mockResolvedValue({ state: 'current', made: 'create', title: 'Report', type: 'task', after: { title: 'Report', dueAt: '2027-01-03', body: 'in the evening' } })
  show(answer({ made: 'create', kept: 'in the evening' })); expect(await screen.findByText('Kept in its notes: “in the evening”')).toBeTruthy(); cleanup()
  look.mockResolvedValue({ ...current, before: { dueAt: '2027-01-03', body: '' }, after: { dueAt: '2027-01-04', body: 'after lunch' } })
  show(answer({ kept: 'after lunch' })); expect(await screen.findByText('Kept in its notes: “after lunch”')).toBeTruthy(); expect(screen.queryByText(/^Notes:/)).toBeNull()
})

it('shows the records that may be the same as the new one, reads them fresh by id and opens one (#903)', async () => {
  vi.spyOn(api, 'recordChange').mockResolvedValue({ state: 'current', made: 'create', title: 'Report', after: { title: 'Report' } })
  const look = vi.spyOn(api, 'recordsOf').mockResolvedValue({ records: [{ id: 't0', title: 'Old report' } as OneDbRecord, { id: 't1', title: 'Done report' } as OneDbRecord] })
  const open = vi.fn()
  show(answer({ made: 'create', similar: { candidates: [{ recordId: 't0', reasons: ['same-title'] }], staysFinished: [{ recordId: 't1', reasons: ['same-title'] }] } }), open)
  expect(await screen.findByText('Old report')).toBeTruthy(); expect(screen.getByText('Done report')).toBeTruthy()
  expect(screen.getByText(/^Maybe the same as a record already here:/)).toBeTruthy()
  expect(look).toHaveBeenCalledExactlyOnceWith(['t0', 't1'])
  fireEvent.click(screen.getByRole('button', { name: 'Open: Old report' })); expect(open).toHaveBeenCalledExactlyOnceWith('t0')
  fireEvent.click(screen.getByRole('button', { name: 'Open: Done report' })); expect(open).toHaveBeenLastCalledWith('t1')
})

it('shows nothing of a similar record that is gone, and asks for no record when there is none (#903)', async () => {
  vi.spyOn(api, 'recordChange').mockResolvedValue({ state: 'current', made: 'create', title: 'Report', after: { title: 'Report' } })
  const look = vi.spyOn(api, 'recordsOf').mockResolvedValue({ records: [] })
  show(answer({ made: 'create', similar: { candidates: [{ recordId: 'gone', reasons: ['same-title'] }], staysFinished: [] } }))
  await waitFor(() => expect(look).toHaveBeenCalledExactlyOnceWith(['gone']))
  expect(screen.queryByText(/^Maybe the same as a record already here:/)).toBeNull()
  cleanup(); vi.restoreAllMocks()
  vi.spyOn(api, 'recordChange').mockResolvedValue({ state: 'current', made: 'create', title: 'Report', after: { title: 'Report' } })
  const none = vi.spyOn(api, 'recordsOf')
  show(answer({ made: 'create' }))
  expect(await screen.findByText('Report')).toBeTruthy(); expect(none).not.toHaveBeenCalled()
})
