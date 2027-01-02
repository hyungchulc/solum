// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { HOME_CHANGE_TEXTS } from '../../../packages/core/src/models/homeChanges'
import { api, type ChangeState, type OneDbRecord, type ToolStep } from './api'
import { ChatAnswer } from './components/ChatAnswer'
import { initializeI18n } from './i18n'

const step = { server: 'Solum', tool: 'change_record', input: {}, outcome: 'answered' as const, text: '' }
const answer = (change?: Partial<NonNullable<ToolStep['change']>>, reply = 'Everything is done and deleted!') => ({ reply, modelUsed: 'claude', context: [], tools: [{ ...step, ...(change && { change: { recordId: 't1', receiptId: 'r1', title: 'Report', made: 'edit' as const, type: 'task' as const, ...change } }) }] })
const current: ChangeState = { state: 'current', made: 'edit', title: 'Report', before: { status: 'todo' }, after: { status: 'done' } }
const undo = () => screen.queryByRole('button', { name: 'Undo: Report' })
const show = (value: ReturnType<typeof answer>, open?: () => void) => render(<ChatAnswer answer={value} modelName={id => id} visible onOpenRecord={open}/>)
afterEach(() => { cleanup(); vi.restoreAllMocks(); act(() => initializeI18n().setPreference('en')) })

it('says what the receipt says and not what a model wrote, opens the record and takes the change back', async () => {
  vi.spyOn(api, 'recordChange').mockResolvedValue(current)
  const back = vi.spyOn(api, 'undoRecordChange').mockResolvedValue({ ...current, state: 'undone' }), open = vi.fn()
  show(answer({}), open)
  expect(screen.getByText('Changed in One DB.')).toBeTruthy(); expect(screen.queryByText(/deleted/)).toBeNull()
  expect(await screen.findByText('Status: To Do → Done')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'Report' })); expect(open).toHaveBeenCalledExactlyOnceWith('t1')
  await act(async () => { fireEvent.click(undo()!) })
  expect(back).toHaveBeenCalledExactlyOnceWith('t1', 'r1')
  expect(screen.getByText('Undone. “Report” is as it was before.')).toBeTruthy(); expect(undo()).toBeNull()
})

it('shows what differs when another window has changed it first, and offers nothing any more', async () => {
  const look = vi.spyOn(api, 'recordChange').mockResolvedValue(current)
  vi.spyOn(api, 'undoRecordChange').mockRejectedValue(Object.assign(new Error('Not undone.'), { status: 409 }))
  show(answer({})); await waitFor(() => expect(undo()).toBeTruthy())
  look.mockResolvedValue({ ...current, state: 'changed', differs: [{ field: 'title', left: 'Report', now: 'Reports' }] })
  await act(async () => { fireEvent.click(undo()!) })
  expect(screen.getByRole('alert').textContent).toBe('Not undone.'); expect(screen.getByText(/cannot be undone here\. Title: Report → Reports/)).toBeTruthy(); expect(undo()).toBeNull()
})

it.each([['trash', 'The record “Report” is in the trash.'], ['missing', 'The record “Report” is not in Solum any more.'], ['unverified', 'Another record is in the place of “Report” now']] as const)('offers no Undo when it is %s', async (state, words) => {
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

it('shows the year and the time that were understood', async () => {
  vi.spyOn(api, 'recordChange').mockResolvedValue({ state: 'current', made: 'create', title: 'Report', after: { title: 'Report', startAt: new Date('2027-01-07T14:00').toISOString(), endAt: null } })
  show(answer({ made: 'create', type: 'event' })); expect(await screen.findByText(/Event date: Jan 7, 2027, 2:00/)).toBeTruthy()
  cleanup()
  vi.spyOn(api, 'recordChange').mockResolvedValue({ state: 'current', made: 'create', title: 'Rent', after: { title: 'Rent', dueAt: '2027-02-01', repeat: { rule: 'FREQ=MONTHLY;BYMONTHDAY=1', at: '2027-02-01', series: 't1' } } })
  show(answer({ made: 'create' })); expect(await screen.findByText('Repeats: Every month: Day 1')).toBeTruthy()
})

it('shows the records that may be the same as the new one, reads them fresh by id and opens one (#903)', async () => {
  vi.spyOn(api, 'recordChange').mockResolvedValue({ state: 'current', made: 'create', title: 'Report', after: { title: 'Report' } })
  const look = vi.spyOn(api, 'recordsOf').mockResolvedValue({ records: [{ id: 't0', title: 'Old report' } as OneDbRecord, { id: 't1', title: 'Done report' } as OneDbRecord] })
  const open = vi.fn()
  show(answer({ made: 'create', similar: { candidates: [{ recordId: 't0', reasons: ['same-title'] }], staysFinished: [{ recordId: 't1', reasons: ['same-title'] }] } }), open)
  expect(await screen.findByText('Old report')).toBeTruthy(); expect(screen.getByText('Done report')).toBeTruthy()
  expect(screen.getByText('Maybe the same as a record already here:')).toBeTruthy()
  expect(look).toHaveBeenCalledExactlyOnceWith(['t0', 't1'])
  fireEvent.click(screen.getByRole('button', { name: 'Open: Old report' })); expect(open).toHaveBeenCalledExactlyOnceWith('t0')
  fireEvent.click(screen.getByRole('button', { name: 'Open: Done report' })); expect(open).toHaveBeenLastCalledWith('t1')
})

it('shows nothing of a similar record that is gone, and asks for no record when there is none (#903)', async () => {
  vi.spyOn(api, 'recordChange').mockResolvedValue({ state: 'current', made: 'create', title: 'Report', after: { title: 'Report' } })
  const look = vi.spyOn(api, 'recordsOf').mockResolvedValue({ records: [] })
  show(answer({ made: 'create', similar: { candidates: [{ recordId: 'gone', reasons: ['same-title'] }], staysFinished: [] } }))
  await waitFor(() => expect(look).toHaveBeenCalledExactlyOnceWith(['gone']))
  expect(screen.queryByText('Maybe the same as a record already here:')).toBeNull()
  cleanup(); vi.restoreAllMocks()
  vi.spyOn(api, 'recordChange').mockResolvedValue({ state: 'current', made: 'create', title: 'Report', after: { title: 'Report' } })
  const none = vi.spyOn(api, 'recordsOf')
  show(answer({ made: 'create' }))
  expect(await screen.findByText('Report')).toBeTruthy(); expect(none).not.toHaveBeenCalled()
})
