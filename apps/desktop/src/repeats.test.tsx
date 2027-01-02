// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { api, type OneDbRecord, type TaskRepeat } from './api'
import { RecordForm } from './components/RecordForm'
import { DueText } from './components/Repeats'

const record=(id:string,more:Partial<OneDbRecord>={}):OneDbRecord=>({id,title:'Rent',type:'task',body:'old',status:'todo',priority:'medium',tags:[],properties:{},provenance:'user_direct',attachments:[],createdAt:'2026-01-01T00:00:00Z',updatedAt:'2026-01-01T00:00:00Z',...more})
const repeat=(more:Partial<TaskRepeat>={}):TaskRepeat=>({rule:'FREQ=MONTHLY;BYMONTHDAY=5',at:'2030-01-05',series:'a',...more})
const close=vi.fn(), open=vi.fn(), refresh=vi.fn(async()=>{})
const form=(item?:OneDbRecord,others:OneDbRecord[]=[])=>render(<RecordForm record={item} flagDirectives={false} records={[...(item?[item]:[]),...others]} open={open} close={close} refresh={refresh}/>)
const pick=(label:string,value:string)=>fireEvent.change(screen.getByLabelText(label),{target:{value}})
const press=(name:string)=>fireEvent.click(screen.getByRole('button',{name}))
const says=()=>screen.getByText(/^Next/).textContent
beforeEach(()=>{
  vi.useFakeTimers({toFake:['Date']});vi.setSystemTime(new Date('2030-01-01T12:00:00'))
  HTMLDialogElement.prototype.showModal=function(){this.open=true}
  HTMLDialogElement.prototype.close=function(){this.open=false}
})
afterEach(()=>{cleanup();vi.useRealTimers();vi.restoreAllMocks();for(const mock of [close,open]) mock.mockClear()})

it('shows the next three dates before a new task that repeats is saved',async()=>{
  const create=vi.spyOn(api,'create').mockResolvedValue({record:record('a')})
  form()
  pick('Title','Bins')
  // It counts from a date, so without one there is nothing to choose.
  expect(screen.queryByLabelText('Repeats')).toBeNull()
  pick('Due date','2030-01-04');pick('Repeats','week');pick('Every how many weeks','2')
  expect(says()).toBe('Next: Jan 18 · Feb 1 · Feb 15')
  // The day of the week goes along with the date.
  pick('Due date','2030-01-05')
  expect([screen.getByLabelText<HTMLInputElement>('Sat').checked,screen.getByLabelText<HTMLInputElement>('Fri').checked]).toEqual([true,false])
  fireEvent.click(screen.getByLabelText('Sat'))
  expect(screen.getByText('Choose at least one day of the week.')).toBeTruthy()
  press('Create record');expect(create).not.toHaveBeenCalled()
  fireEvent.click(screen.getByLabelText('Fri'));pick('Ends','count');pick('How many times, with this one','3')
  expect(says()).toBe('Next: Jan 18 · Feb 1')
  press('Create record')
  await waitFor(()=>expect(create).toHaveBeenCalledOnce())
  expect(create.mock.calls[0]![0]).toMatchObject({type:'task',dueAt:'2030-01-05',repeat:{rule:'FREQ=WEEKLY;INTERVAL=2;BYDAY=FR;COUNT=3'}})
})

it('keeps the chosen days while a date is typed, which gives another date with each key',()=>{
  form()
  const days=()=>['Mon','Tue','Wed','Thu','Fri','Sat','Sun'].filter(day=>screen.getByLabelText<HTMLInputElement>(day).checked)
  pick('Due date','2030-01-07');pick('Repeats','week')
  for(const day of ['Wed','Fri']) fireEvent.click(screen.getByLabelText(day))
  // The 21st, a Monday: "2", which is a Wednesday, and then "1".
  pick('Due date','2030-01-02');pick('Due date','2030-01-21')
  expect(days()).toEqual(['Mon','Wed','Fri'])
  // Taken away first, and then written.
  pick('Due date','');pick('Due date','2030-01-15')
  expect(days()).toEqual(['Tue','Wed','Fri'])
  cleanup();form()
  pick('Due date','2030-01-31');pick('Repeats','month');pick('Which day','last')
  pick('Due date','2030-02-28')
  pick('Due date','2030-03-02');pick('Due date','2030-03-31')
  expect(screen.getByLabelText<HTMLSelectElement>('Which day').value).toBe('last')
})

it('offers the day, the last day and the weekday of a month, and to count from when it was done',()=>{
  form()
  pick('Due date','2030-01-31');pick('Repeats','month')
  expect(within(screen.getByLabelText('Which day')).getAllByRole('option').map(({textContent})=>textContent)).toEqual(['Day 31','The last day','The last Thursday'])
  expect(says()).toBe('Next: Feb 28 · Mar 31 · Apr 30')
  pick('Which day','weekday');expect(says()).toBe('Next: Feb 28 · Mar 28 · Apr 25')
  pick('Counts from','done');expect(says()).toBe('Next, if each is done on its day: Feb 28 · Mar 28 · Apr 28')
  pick('Ends','day');pick('Last day','2030-02-01');expect(screen.getByText('This is the last time.')).toBeTruthy()
})

it('asks whom a change is for, and does not ask for a status or for another rule',async()=>{
  const update=vi.spyOn(api,'update').mockResolvedValue({record:record('a')}), task=record('a',{dueAt:'2030-01-05',repeat:repeat()})
  form(task)
  pick('Title','Rent and key');pick('Due date','2030-01-07');press('Save changes')
  await screen.findByRole('alertdialog');expect(update).not.toHaveBeenCalled()
  press('Keep writing');expect(screen.queryByRole('alertdialog')).toBeNull()
  press('Save changes');await screen.findByRole('alertdialog');press('Only this one')
  await waitFor(()=>expect(update).toHaveBeenLastCalledWith('a',{title:'Rent and key',dueAt:'2030-01-07'},{title:'Rent',dueAt:'2030-01-05',repeat:repeat()},'one'))
  cleanup();form(task);pick('Priority','high');press('Save changes');await screen.findByRole('alertdialog');press('This one and all that follow')
  await waitFor(()=>expect(update).toHaveBeenLastCalledWith('a',{priority:'high'},{priority:'medium',repeat:repeat()},'series'))
  cleanup();form(task);pick('Status','done');press('Save changes')
  await waitFor(()=>expect(update).toHaveBeenLastCalledWith('a',{status:'done'},{status:'todo'}))
  cleanup();form(task);pick('Every how many months','2');expect(says()).toContain('counts from this one on')
  pick('Title','Rent twice');press('Save changes')
  await waitFor(()=>expect(update).toHaveBeenLastCalledWith('a',{title:'Rent twice',repeat:{rule:'FREQ=MONTHLY;INTERVAL=2;BYMONTHDAY=5'}},{title:'Rent',repeat:repeat()}))
  // Without a date there is nothing to count from.
  cleanup();form(task);pick('Due date','');press('Save changes')
  await waitFor(()=>expect(update).toHaveBeenLastCalledWith('a',{dueAt:null,repeat:null},{dueAt:'2030-01-05',repeat:repeat()}))
})

it('skips, stops, and lists the earlier times with when each was done',async()=>{
  const skip=vi.spyOn(api,'skipTask').mockResolvedValue({record:record('a'),next:null}), update=vi.spyOn(api,'update').mockResolvedValue({record:record('a')})
  const task=record('c',{dueAt:'2030-03-05',repeat:repeat({at:'2030-03-05'})}), done=record('a',{status:'done',dueAt:'2030-01-05',repeat:repeat({closed:'2030-01-06T12:00:00.000Z',next:'b'})})
  const skipped=record('b',{status:'archived',dueAt:'2030-02-05',repeat:repeat({at:'2030-02-05',closed:'2030-02-05T12:00:00.000Z',skipped:true})})
  form(task,[done,skipped,record('x',{repeat:repeat({series:'x',closed:'2030-01-01T00:00:00Z'})})])
  fireEvent.click(screen.getByText('Earlier times: 2'))
  expect(screen.getAllByRole('button',{name:/^(Done|Skipped) /}).map(({textContent})=>textContent)).toEqual(['Skipped Feb 5 · Due date: Feb 5','Done Jan 6 · Due date: Jan 5'])
  press('Done Jan 6 · Due date: Jan 5');expect(open).toHaveBeenCalledWith(done)
  press('Skip this time');await waitFor(()=>expect(close).toHaveBeenCalledOnce());expect(skip).toHaveBeenCalledExactlyOnceWith('c')
  press('Stop repeating');await waitFor(()=>expect(update).toHaveBeenCalledExactlyOnceWith('c',{repeat:null},{repeat:task.repeat}))
  pick('Title','Other');expect(screen.getByRole<HTMLButtonElement>('button',{name:'Skip this time'}).disabled).toBe(true)
  cleanup();form(done);expect(screen.getByText('This is one time of a task that repeats: Every month: Day 5')).toBeTruthy();expect(screen.queryByLabelText('Repeats')).toBeNull()
})

it('changes no rule of a list outside, and none that it cannot say in words',async()=>{
  const update=vi.spyOn(api,'update').mockResolvedValue({record:record('a')})
  form(record('a',{dueAt:'2030-01-05',repeat:repeat({elsewhere:true})}))
  expect([screen.getByText(/^The list that this task came from repeats it: Every month: Day 5\./).tagName,screen.queryByLabelText('Repeats'),screen.queryByRole('button',{name:'Skip this time'})]).toEqual(['P',null,null])
  pick('Title','Mine');press('Save changes')
  await waitFor(()=>expect(update).toHaveBeenLastCalledWith('a',{title:'Mine'},{title:'Rent'}))
  cleanup();form(record('a',{dueAt:'2030-01-05',repeat:repeat({rule:'FREQ=DAILY;BYHOUR=9'})}))
  expect(screen.getByText('This task repeats by a rule that Solum cannot change: FREQ=DAILY;BYHOUR=9')).toBeTruthy()
  expect(screen.getByRole('button',{name:'Stop repeating'})).toBeTruthy()
})

it('says since when in a list, once more than one was missed',()=>{
  const text=(more:Partial<OneDbRecord>)=>{cleanup();render(<p>{<DueText record={record('a',{dueAt:'2030-01-05',repeat:repeat(),...more})}/>}</p>);return document.querySelector('p')!.textContent}
  expect(text({})).toBe('Jan 5');expect(screen.getByRole('img',{name:'Every month: Day 5'})).toBeTruthy()
  vi.setSystemTime(new Date('2030-04-02T12:00:00'))
  expect([text({}),text({status:'done'}),text({repeat:undefined})]).toEqual(['since Jan 5','Jan 5','Jan 5'])
  expect(screen.queryByRole('img')).toBeNull()
})
