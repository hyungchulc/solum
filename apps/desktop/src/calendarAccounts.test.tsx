// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { Api, CalendarAccountInfo, TaskListInfo } from './api'
import { CalendarAccounts } from './components/CalendarAccounts'
import { initializeI18n } from './i18n'
import { WorkspaceApi } from './workspace'

const one = {id:'w',name:'Work',chosen:false,events:0,unread:0,withheld:0}
const account:CalendarAccountInfo = {id:'k',kind:'caldav',name:'iCloud',host:'caldav.icloud.com',username:'ann',enabled:true,running:false,calendars:[one],taskLists:[]}
const api = {calendars:vi.fn(),addCalendar:vi.fn(),changeCalendar:vi.fn(),removeCalendar:vi.fn(),lookForCalendars:vi.fn(),syncCalendar:vi.fn()}
const show = () => render(<WorkspaceApi value={api as unknown as Api}><CalendarAccounts/></WorkspaceApi>)
const click = (name:string|RegExp) => act(async()=>{ fireEvent.click(screen.getByRole('button',{name})) })
const write = (label:string,value:string) => fireEvent.change(screen.getByLabelText(label),{target:{value}})

beforeEach(()=>{ act(()=>initializeI18n().setPreference('en')); api.calendars.mockResolvedValue({accounts:[account]}) })
afterEach(()=>{ cleanup();vi.clearAllMocks();vi.useRealTimers() })

it('connects an account, keeps what was written when that fails, and forgets the password afterwards',async()=>{
  api.calendars.mockResolvedValue({accounts:[]})
  show()
  await click('Add a calendar')
  fireEvent.click(screen.getByRole('radio',{name:'An account with calendars'}))
  screen.getByText(/caldav\.icloud\.com, for Fastmail/)
  write('Server or mail address',' caldav.icloud.com ');write('Name at the server','ann');write('Password for apps','p w')
  expect(screen.getByLabelText('Password for apps').getAttribute('type')).toBe('password')
  api.addCalendar.mockRejectedValueOnce(new Error('Could not reach x.'))
  await click('Connect')
  expect([screen.getByRole('alert').textContent,(screen.getByLabelText('Password for apps') as HTMLInputElement).value]).toEqual(['Could not reach x.','p w'])
  api.addCalendar.mockResolvedValueOnce({account})
  await click('Connect')
  expect(api.addCalendar).toHaveBeenLastCalledWith({kind:'caldav',address:'caldav.icloud.com',username:'ann',password:'p w'})
  const card = within(screen.getByRole('article',{name:'iCloud'}))
  // Nothing is read before the user has chosen.
  expect([(card.getByRole('checkbox',{name:/^Work/}) as HTMLInputElement).checked,(card.getByRole('button',{name:'Read now'}) as HTMLButtonElement).disabled]).toEqual([false,true])
  await click('Add a calendar')
  fireEvent.click(screen.getByRole('radio',{name:'An account with calendars'}))
  expect((screen.getByLabelText('Password for apps') as HTMLInputElement).value).toBe('')
})

it('shows a calendar while it is read until it is done, with what was left out and what went wrong',async()=>{
  vi.useFakeTimers({shouldAdvanceTime:true})
  show()
  const card = within(await screen.findByRole('article',{name:'iCloud'}))
  api.changeCalendar.mockResolvedValue({account:{...account,running:true,calendars:[{...one,chosen:true}]}})
  api.calendars.mockResolvedValue({accounts:[{...account,running:true,calendars:[{...one,chosen:true}]}]})
  await act(async()=>{ fireEvent.click(card.getByRole('checkbox',{name:/^Work/})) })
  expect(api.changeCalendar).toHaveBeenCalledWith('k',{calendar:'w',chosen:true})
  expect(card.getAllByText('Reading')).toHaveLength(2)
  api.calendars.mockResolvedValue({accounts:[{...account,nextAt:'2026-12-29T10:00:00Z',lastOk:'2026-12-28T10:00:00Z',problem:{at:'',error:'Could not reach x.'},calendars:[{...one,chosen:true,events:12,unread:2,withheld:1}]}]})
  await act(()=>vi.advanceTimersByTimeAsync(1600))
  await waitFor(()=>card.getByText('Did not answer'))
  expect(card.getByRole('status').textContent).toMatch(/^Could not reach x\.Solum tries again at /)
  card.getByText('Events: 12');card.getByText(/could not read in full: 2/);card.getByText(/whose notes they keep out: 1/);card.getByText(/^Last read/)
  // Once it is done, nobody asks any more.
  await act(()=>vi.advanceTimersByTimeAsync(1600))
  const {length} = api.calendars.mock.calls
  await act(()=>vi.advanceTimersByTimeAsync(10_000))
  expect(api.calendars.mock.calls.length).toBe(length)
})

it('asks what should happen to the events before it removes a calendar',async()=>{
  show()
  await screen.findByRole('article',{name:'iCloud'})
  await click('Remove iCloud')
  expect(api.removeCalendar).not.toHaveBeenCalled()
  await click('Cancel');await click('Remove iCloud')
  api.removeCalendar.mockResolvedValue({removed:true})
  await click('Move them to the trash')
  expect([api.removeCalendar.mock.calls,screen.queryByRole('article')]).toEqual([[['k','trash']],null])
})

it('reads a task list, writes to it and puts new tasks there only after a choice for each, and asks about one deleted task at a time',async()=>{
  const list:TaskListInfo = {id:'l',name:'Errands',chosen:false,writes:false,readonly:false,takesNew:false,tasks:0,unread:0,onlyRead:0,withheld:0,refused:0,missing:0,asks:[]}
  const answer = (...changes:Partial<TaskListInfo>[]) => ({account:{...account,taskLists:changes.map(change=>({...list,...change}))}})
  api.calendars.mockResolvedValue({accounts:[answer({},{id:'s',name:'Shared',chosen:true,readonly:true}).account]})
  show()
  const group = within(await screen.findByRole('group',{name:'Errands'})), shared = within(screen.getByRole('group',{name:'Shared'})), tick = (name:string|RegExp) => act(async()=>{ fireEvent.click(group.getByRole('checkbox',{name})) })
  expect([group.getAllByRole('checkbox').length,(shared.getByRole('checkbox',{name:/Write my changes/}) as HTMLInputElement).disabled]).toEqual([1,true])
  shared.getByText('The server only lets you read this list.')
  api.changeCalendar.mockResolvedValueOnce(answer({chosen:true,tasks:3}))
  await tick(/^Errands/)
  const writes = group.getByRole('checkbox',{name:'Write my changes to this list'}) as HTMLInputElement
  expect([writes.checked,group.queryByRole('checkbox',{name:/new tasks/})]).toEqual([false,null])
  api.changeCalendar.mockResolvedValueOnce(answer({chosen:true,writes:true,tasks:3}))
  await tick(/^Write my/)
  api.changeCalendar.mockResolvedValueOnce(answer({chosen:true,writes:true,takesNew:true,tasks:3,missing:12,refused:1,onlyRead:2,asks:[{id:'x',title:'Call Bo'},{id:'y',title:'Milk'}]}))
  await tick(/^Put new/)
  group.getByText(/^12 tasks are missing/);group.getByText(/did not accept: 1/);group.getByText(/only reads.*: 2/)
  api.changeCalendar.mockResolvedValue(answer({chosen:true,writes:true}))
  const about = within(group.getByRole('group',{name:'Milk'}))
  about.getByText('You deleted “Milk” here. It is still in this list.')
  await act(async()=>{ fireEvent.click(about.getByRole('button',{name:'Delete it there too'})) })
  expect(api.changeCalendar.mock.calls).toEqual([{chosen:true},{writes:true},{takesNew:true},{task:'y',there:'delete'}].map(change=>['k',{taskList:'l',...change}]))
})
