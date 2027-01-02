// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { api, type OneDbRecord } from './api'
import { RecordForm } from './components/RecordForm'
import { ViewBar } from './components/ViewBar'
import { DEFAULT_VIEW, type RecordViewSpec } from '../../../packages/core/src/db/recordViews'

const record = (id: string, more: Partial<OneDbRecord> = {}): OneDbRecord => ({ id, title: 'Title ' + id, type: 'task', body: '', status: 'todo', priority: 'medium', tags: [], properties: {}, provenance: 'user_direct', attachments: [], createdAt: '2030-01-01T00:00:00Z', updatedAt: '2030-01-01T00:00:00Z', ...more })
const close = vi.fn(), open = vi.fn(), refresh = vi.fn(async () => {})
const form = (item: OneDbRecord, others: OneDbRecord[] = []) => render(<RecordForm record={item} flagDirectives={false} records={[item, ...others]} open={open} close={close} refresh={refresh}/>)

beforeEach(() => {
  vi.spyOn(api, 'calendarEvent').mockResolvedValue({ event: null, task: null })
  HTMLDialogElement.prototype.showModal = function () { this.open = true }
  HTMLDialogElement.prototype.close = function () { this.open = false }
})
afterEach(() => { cleanup(); vi.restoreAllMocks(); for (const mock of [close, open]) mock.mockClear() })

it('shows no key that Solum keeps for itself on a calendar event, and says where it came from', () => {
  const event = record('e', {
    type: 'event', title: 'Standup', provenance: 'web', startAt: '2030-01-07T09:00',
    properties: { calendar: 'Work', calendarEvent: 'uid 2030-01-07', link: 'https://cal.example/e', timeZone: 'Europe/Stockholm', answer: 'declined', location: 'Room 1', mine: 'yes' },
  })
  form(event)
  for (const key of ['calendar', 'calendarEvent', 'link', 'timeZone', 'answer']) expect(screen.queryByText(key), key).toBeNull()
  expect(screen.getByText('From the calendar Work')).toBeTruthy()
  // Where an event is has a field like its times.
  expect(screen.getByLabelText<HTMLInputElement>('Place').value).toBe('Room 1')
  expect(screen.getByLabelText<HTMLInputElement>('mine').value).toBe('yes')
  expect(within(screen.getByRole('group', { name: 'Properties' })).getAllByRole('button', { name: /^Remove / }).map(({ title }) => title)).toEqual(['Remove mine'])
})

it('takes the property away when the place of an event is emptied', async () => {
  const event = record('e', { type: 'event', startAt: '2030-01-07', properties: { location: 'Room 1', mine: 'yes' } })
  const update = vi.spyOn(api, 'update').mockResolvedValue({ record: event })
  form(event)
  fireEvent.change(screen.getByLabelText('Place'), { target: { value: '' } })
  fireEvent.click(screen.getByRole('button', { name: 'Save changes' }))
  await waitFor(() => expect(update).toHaveBeenCalledWith('e', { properties: { mine: 'yes' } }, { properties: event.properties }))
})

it('shows a property that the person has made, also when its name looks like one of Solum\'s, and suggests none of Solum\'s own', () => {
  const mine = record('m', { type: 'note', title: 'Mine', properties: { agent: 'camera', meetingTodo: 'mine too' } })
  const event = record('e', { type: 'event', provenance: 'web', properties: { calendar: 'Work', calendarEvent: 'uid 2030-01-07', link: 'https://cal.example/e' } })
  const { container } = form(mine, [event])
  expect(screen.getByLabelText<HTMLInputElement>('agent').value).toBe('camera')
  expect(screen.getByLabelText<HTMLInputElement>('meetingTodo').value).toBe('mine too')
  expect(screen.queryByText('From the calendar Work')).toBeNull()
  fireEvent.click(container.querySelector('details summary')!)
  const suggested = [...container.querySelectorAll<HTMLOptionElement>('#new-property-names option')].map((option) => option.value)
  expect(suggested).toEqual([])
})

it('shows where a meeting task, a job note and an agent\'s artifact came from, and opens a meeting that is still there', () => {
  const meeting = record('m', { type: 'event', title: 'Planning', provenance: 'user_direct', startAt: '2030-01-07T12:40:00', properties: { kind: 'meeting' } })
  const todo = record('t', { title: 'Ship it', provenance: 'meet', partOf: ['m'], properties: { meetingTodo: 'hash-1', meetingAt: '12:40', who: 'Mina' } })
  form(todo, [meeting])
  for (const key of ['meetingTodo', 'meetingAt', 'kind']) expect(screen.queryByText(key), key).toBeNull()
  expect(screen.getByLabelText<HTMLInputElement>('who').value).toBe('Mina')
  fireEvent.click(screen.getByRole('button', { name: 'From the meeting Planning, 12:40' }))
  expect(open).toHaveBeenCalledWith(meeting)

  cleanup()
  const job = record('j', { type: 'note', title: 'Report', provenance: 'tool_output', properties: { job: 'Monday report' } })
  form(job)
  expect(screen.getByText('From the job Monday report')).toBeTruthy()
  expect(screen.queryByText('job')).toBeNull()

  cleanup()
  const artifact = record('a', { type: 'artifact', title: 'Answer', provenance: 'agent_service', properties: { agent: 'Claude Code' } })
  form(artifact)
  expect(screen.getByText('From Claude Code')).toBeTruthy()
  expect(screen.queryByText('agent')).toBeNull()
})

it('offers none of Solum\'s own keys as a filter or a sort of a view, and no value that only they have', () => {
  const event = record('e', { type: 'event', provenance: 'web', properties: { calendar: 'Work', calendarEvent: 'uid 2030-01-07', location: 'Room 1' } })
  const plugin = record('p', { type: 'note', provenance: 'tool_output', properties: { plugin: 'weather', pluginKey: 'city:seoul' } })
  const view: RecordViewSpec = { ...DEFAULT_VIEW, mode: 'Table' }
  const change = vi.fn(), run = vi.fn(async () => true)
  const { container } = render(<ViewBar view={view} change={change} saved={[]} open={vi.fn()} busy={false} run={run as never} records={[event, plugin]} />)
  fireEvent.click(screen.getByRole('button', { name: /^Filters$/ }))
  const names = [...container.querySelectorAll<HTMLOptionElement>('#property-names option')].map((option) => option.value)
  expect(names).toEqual(['location'])
  const sort = screen.getByLabelText<HTMLSelectElement>('Sort by')
  expect([...sort.options].map((option) => option.value).filter((value) => value.startsWith('property:'))).toEqual(['property:location'])
  // A filter that names a property of the person's can still be added.
  fireEvent.change(screen.getByLabelText('Property'), { target: { value: 'location' } })
  fireEvent.change(screen.getByLabelText('Value'), { target: { value: 'Room 1' } })
  fireEvent.click(screen.getByRole('button', { name: 'Add filter' }))
  expect(change).toHaveBeenLastCalledWith({ properties: [{ name: 'location', value: 'Room 1' }] })
})
