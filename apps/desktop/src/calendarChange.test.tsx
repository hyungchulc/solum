// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { api, type CalendarChangeInfo, type CalendarEventFacts, type OneDbRecord } from './api'
import { CalendarChanges } from './components/CalendarChange'
import { RecordForm } from './components/RecordForm'
import { initializeI18n } from './i18n'

const record:OneDbRecord={id:'e',title:'Standup',type:'event',body:'',status:'todo',priority:'medium',tags:[],properties:{calendar:'Work',calendarEvent:'a 2030-01-07',location:'Room 1'},provenance:'web',startAt:'2030-01-07',attachments:[],createdAt:'2026-01-01T00:00:00Z',updatedAt:'2026-01-01T00:00:00Z'}
const facts:CalendarEventFacts={calendar:'Work',writes:true,open:true,repeats:true,guests:0}, change:CalendarChangeInfo={id:'c',title:'Standup',at:'2029-12-01T00:00:00Z',op:'edit',scope:'all',repeats:true,state:'done',undo:true,guests:false}
const close=vi.fn(), refresh=vi.fn(async()=>{})
const form=async(event:CalendarEventFacts|null)=>{ vi.spyOn(api,'calendarEvent').mockResolvedValue({event}); await act(async()=>{ render(<RecordForm record={record} flagDirectives={false} records={[record]} open={()=>{}} close={close} refresh={refresh}/>) }) }
const press=(name:string)=>act(async()=>{ fireEvent.click(screen.getByRole('button',{name})) })
const title=(value:string)=>fireEvent.change(screen.getByLabelText('Title'),{target:{value}})
beforeEach(()=>{
  act(()=>initializeI18n().setPreference('en'))
  HTMLDialogElement.prototype.showModal=function(){this.open=true}
  HTMLDialogElement.prototype.close=function(){this.open=false}
})
afterEach(()=>{cleanup();vi.restoreAllMocks();close.mockClear()})

it('asks each time what a change of an event that repeats is for, and says what came of it with the way back',async()=>{
  const save=vi.spyOn(api,'changeCalendarEvent').mockResolvedValue({record,change}), local=vi.spyOn(api,'update').mockResolvedValue({record}), undo=vi.spyOn(api,'undoCalendarChange').mockResolvedValue({undone:true,change:null})
  await form(facts)
  title('Sync');await press('Save changes')
  screen.getByRole('alertdialog',{name:/repeats in the calendar “Work”/})
  await press('Keep writing')
  expect([save.mock.calls,local.mock.calls,screen.queryByRole('alertdialog')]).toEqual([[],[],null])
  await press('Save changes');await press('Every repeat')
  expect(save).toHaveBeenCalledWith('e',{op:'edit',scope:'all',changes:{title:'Sync'},seen:{title:'Standup'}})
  expect([close.mock.calls.length,screen.getByRole('status').textContent]).toEqual([0,'The calendar has your change.'])
  await press('Undo')
  expect(undo).toHaveBeenCalledWith('c',undefined)
  await waitFor(()=>screen.getByText('The calendar has it as it was before.'))
  await act(async()=>{ fireEvent.click(screen.getAllByRole('button',{name:'Close'}).at(-1)!) })
  expect(close).toHaveBeenCalled()
})

it('changes only Solum when that is chosen, for what the calendar has no place for, and where it may not write',async()=>{
  const save=vi.spyOn(api,'changeCalendarEvent'), local=vi.spyOn(api,'update').mockResolvedValue({record})
  await form(facts)
  title('Mine');await press('Save changes');await press('Change it only in Solum')
  expect(local).toHaveBeenLastCalledWith('e',{title:'Mine'},{title:'Standup'})
  cleanup();await form(facts)
  fireEvent.change(screen.getByLabelText('Tags'),{target:{value:'x'}});await press('Save changes')
  cleanup();await form({...facts,writes:false})
  title('Mine');await press('Save changes')
  cleanup();await form({...facts,repeats:false})
  title('Mine');await press('Save changes')
  expect([local.mock.calls.length,save.mock.calls.length]).toEqual([4,0])
})

it('shows who may get a message before an event with guests is changed or deleted, and does nothing without knowing that',async()=>{
  const guests=vi.spyOn(api,'calendarEventGuests').mockRejectedValueOnce(new Error('Could not reach x.')).mockResolvedValue({guests:[{address:'ann@example.com',name:'Ann',organizer:true},{address:'bo@example.com'}],digest:'d'})
  const save=vi.spyOn(api,'changeCalendarEvent').mockResolvedValue({record:null,change:{...change,op:'delete',repeats:false,state:'failed',problem:'late',undo:false}})
  await form({...facts,repeats:false,guests:2})
  title('Moved');await press('Save changes')
  await waitFor(()=>screen.getByText('Could not reach x.'))
  expect((screen.getByRole('button',{name:'Change it and let them know'}) as HTMLButtonElement).disabled).toBe(true)
  await press('Keep writing');await press('Delete record')
  await waitFor(()=>expect(screen.getAllByRole('listitem').map(({textContent})=>textContent)).toEqual(['Ann (ann@example.com), who invites','bo@example.com']))
  await press('Delete it in the calendar too')
  expect([guests.mock.calls.length,save.mock.calls]).toEqual([2,[['e',{op:'delete',scope:'all',guests:'d'}]]])
  expect(screen.getByRole('status').textContent).toMatch(/^The calendar could not be reached in time, so nobody gets a message/)
})

it('lists what did not get to a calendar and takes one back only after its guests were shown',async()=>{
  const again=vi.fn(), undo=vi.spyOn(api,'undoCalendarChange').mockResolvedValue({undone:true,change:null})
  vi.spyOn(api,'calendarChangeGuests').mockResolvedValue({guests:[{address:'bo@example.com'}],digest:'d'})
  const {container}=render(<CalendarChanges changes={[{...change,guests:true},{...change,id:'d',state:'failed',problem:'cannot',undo:false,scope:'following'}]} refresh={again}/>)
  container.querySelectorAll('details').forEach(one=>{one.open=true;fireEvent(one,new Event('toggle'))})
  await waitFor(()=>screen.getByText(/without losing something, so it is as it was there.*What you changed stays in Solum/))
  expect(screen.getByText(/· Changed · This one and all that follow/)).toBeTruthy()
  await press('Undo')
  expect(undo).not.toHaveBeenCalled()
  await waitFor(()=>screen.getByText('bo@example.com'))
  await press('Take it back and let them know')
  expect([undo.mock.calls,again.mock.calls.length]).toEqual([[['c','d']],1])
})

it('shows when the calendar rings, and not as something to write in',async()=>{
  vi.spyOn(api,'calendarEvent').mockResolvedValue({event:null})
  const local=vi.spyOn(api,'update').mockResolvedValue({record}), ringing={...record,startAt:new Date('2030-01-07T09:00').toISOString(),properties:{...record.properties,alarms:'15, 1440'}}
  await act(async()=>{ render(<RecordForm record={ringing} flagDirectives={false} records={[ringing]} open={()=>{}} close={close} refresh={refresh}/>) })
  expect(screen.getByText(/^Rings in the calendar/).textContent?.replace(/\s/g,' ')).toBe('Rings in the calendar: Jan 7, 8:45 AM · Jan 6, 9:00 AM')
  expect(screen.queryByText('alarms')).toBeNull()
  fireEvent.change(screen.getByLabelText('location'),{target:{value:'Room 2'}});await press('Save changes')
  expect(local.mock.calls[0]![1]).toEqual({properties:{...ringing.properties,location:'Room 2'}})
})

it('sets an alarm for what is in Solum, and in a calendar or list only where changes go there',async()=>{
  const local=vi.spyOn(api,'update').mockResolvedValue({record}), save=vi.spyOn(api,'changeCalendarEvent').mockResolvedValue({record,change:null}), due=new Date('2030-01-07T09:00').toISOString()
  const show=async(one:OneDbRecord,answer:Awaited<ReturnType<typeof api.calendarEvent>>)=>{ cleanup();vi.spyOn(api,'calendarEvent').mockResolvedValue(answer); await act(async()=>{ render(<RecordForm record={one} flagDirectives={false} records={[one]} open={()=>{}} close={close} refresh={refresh}/>) }) }
  const field=()=>screen.queryByLabelText(/^Alarm/) as HTMLSelectElement|null, options=()=>[...field()!.options].map(({text})=>text.replace(/\s/g,' '))
  const task:OneDbRecord={...record,id:'t',type:'task',provenance:'user_direct',startAt:undefined,dueAt:due,properties:{}}
  await show(task,{event:null,task:null})
  expect(options()).toEqual(['As in the settings','At the time','10 minutes before','1 hour before','1 day before'])
  fireEvent.change(field()!,{target:{value:'60'}});await press('Save changes')
  expect(local).toHaveBeenLastCalledWith('t',{properties:{alarms:'60'}},{properties:{}})
  // What rings there already stays until another one is chosen. Everything else in the properties stays too.
  const listed={...task,properties:{calendarTask:'a',alarms:'15, 1440'}}
  await show(listed,{event:null,task:{list:'Errands',writes:false}})
  expect([field(),screen.getByText(/^Rings in the calendar/).textContent?.length!>0]).toEqual([null,true])
  await show(listed,{event:null,task:{list:'Errands',writes:true}})
  expect([field()!.value,options().at(-1),options()[0]]).toEqual(['15, 1440','As it is now: Jan 7, 8:45 AM · Jan 6, 9:00 AM','None'])
  fireEvent.change(field()!,{target:{value:''}});await press('Save changes')
  expect(local).toHaveBeenLastCalledWith('t',{properties:{calendarTask:'a'}},{properties:listed.properties})
  await show(listed,{event:null,task:{list:'My tasks',writes:true,google:true}})
  screen.getByText('Google Tasks has no alarms, so this one is only in Solum.')
  // A whole day rings in the morning. Google cannot do that on the day itself. One that repeats asks as for any other change.
  await show(record,{event:facts,task:null})
  expect(options()).toEqual(['None','On the day at 9:00 AM','The day before at 9:00 AM'])
  await show(record,{event:{...facts,google:true},task:null})
  expect(options()).toEqual(['None','The day before at 9:00 AM'])
  fireEvent.change(field()!,{target:{value:'900'}});await press('Save changes');await press('Only this one')
  expect(save).toHaveBeenLastCalledWith('e',{op:'edit',scope:'one',changes:{properties:{...record.properties,alarms:'900'}},seen:{properties:record.properties}})
  await show(record,{event:{...facts,open:false},task:null})
  expect(field()).toBeNull()
})
