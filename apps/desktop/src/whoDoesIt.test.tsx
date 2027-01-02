// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { api, type OneDbRecord } from './api'
import type { RecordTaskRoutingDecision } from '../../../packages/core/src/db/taskRoutingStore'
import { RecordForm } from './components/RecordForm'
const record = {id:'task-1',title:'Fixture task',type:'task',status:'todo',priority:'medium',body:'',tags:[],properties:{project:'fixture'},attachments:[],provenance:'user_direct',createdAt:'2026-12-30T00:00:00Z',updatedAt:'2026-12-30T00:00:00Z'} as OneDbRecord
const decision:RecordTaskRoutingDecision={recordId:record.id,spec:{target:'auto'},defaulted:true,resolution:{target:'local',reason:'cloud_quota_unknown',detail:'Cloud quota headroom is unknown. Using the local executor.'},inputs:{requiresLocal:false,localOnly:false,privateOnly:false,offline:false,localAvailable:true,cloudAvailable:true,quotaHeadroom:'unknown'}}
const refresh=vi.fn(async()=>{}),close=vi.fn()
beforeEach(()=>{
  HTMLDialogElement.prototype.showModal=function(){this.open=true};HTMLDialogElement.prototype.close=function(){this.open=false}
  vi.spyOn(api,'saveTaskRouting').mockImplementation(async(_,spec)=>({...decision,defaulted:!spec,spec:spec??{target:'auto'}}))
  vi.spyOn(api,'recordWork').mockResolvedValue({});vi.spyOn(api,'recordPlan').mockResolvedValue({target:'local',reason:'cloud_unavailable',onlyHere:false,models:[]})
})
afterEach(()=>{cleanup();vi.restoreAllMocks();vi.clearAllMocks()})
async function show(item:OneDbRecord=record){render(<RecordForm record={item} records={[item]} close={close} open={()=>{}} refresh={refresh} flagDirectives={false}/>);await act(async()=>{})}
const click=async(name:string)=>act(async()=>{fireEvent.click(screen.getByRole('button',{name}))})
const who=()=>screen.getByLabelText('Who does it') as HTMLSelectElement
const pick=(value:string)=>act(async()=>{fireEvent.change(who(),{target:{value}})})
const saves=()=>screen.queryByRole('button',{name:'Save changes'})

it('keeps who does a task at once, a person by name, and starts nothing',async()=>{
  const start=vi.spyOn(api,'startRecord')
  await show();expect(who().value).toBe('auto')
  await pick('delegate');expect(api.saveTaskRouting).not.toHaveBeenCalled()
  const name=screen.getByLabelText('Name');expect(document.activeElement).toBe(name)
  fireEvent.change(name,{target:{value:' Mina '}});await act(async()=>{fireEvent.blur(name)})
  expect(api.saveTaskRouting).toHaveBeenCalledExactlyOnceWith(record.id,{target:'delegate',assignee:'Mina'},null)
  expect(refresh).toHaveBeenCalled();expect(start).not.toHaveBeenCalled()
  // That is stored, so nothing is left to save.
  expect(saves()).toBeNull();await click('Close');expect(close).toHaveBeenCalledOnce()
})
it('has one for a task only, also while the rest of the form has changes',async()=>{
  await show({...record,type:'note'});expect(screen.queryByLabelText('Who does it')).toBeNull();cleanup()
  await show();fireEvent.change(screen.getByLabelText('Title'),{target:{value:'Uncommitted'}});await pick('local')
  expect(api.saveTaskRouting).toHaveBeenCalledExactlyOnceWith(record.id,{target:'local'},null);expect(saves()).toBeTruthy()
})
it('clears only the choice, and keeps the rest of the form editable',async()=>{
  await show({...record,properties:{project:'fixture',taskExecutionTarget:'{"target":"local"}'}});expect(who().value).toBe('local')
  await pick('auto');expect(api.saveTaskRouting).toHaveBeenCalledExactlyOnceWith(record.id,null,{target:'local'})
  const update=vi.spyOn(api,'update').mockResolvedValue({record})
  fireEvent.change(screen.getByLabelText('Title'),{target:{value:'Renamed'}})
  await click('Save changes');expect(update).toHaveBeenCalledWith(record.id,{title:'Renamed'},{title:'Fixture task'})
})

it('keeps the choice for a new task with the task, and needs a name to hand it to somebody',async()=>{
  const create=vi.spyOn(api,'create').mockResolvedValue({record})
  const fresh=()=>{cleanup();create.mockClear();render(<RecordForm records={[]} close={close} open={()=>{}} refresh={refresh} flagDirectives={false}/>);fireEvent.change(screen.getByLabelText('Title'),{target:{value:'Call the florist'}})}
  fresh();await pick('delegate')
  const name=screen.getByLabelText('Name') as HTMLInputElement
  await click('Create record');expect([name.validity.valueMissing,create.mock.calls.length]).toEqual([true,0])
  fireEvent.change(name,{target:{value:' Mina '}});await act(async()=>{fireEvent.blur(name)});await click('Create record')
  expect(create.mock.calls[0]![0].properties).toEqual({taskExecutionTarget:'{"target":"delegate","assignee":"Mina"}'})
  fresh();await pick('local');await click('Create record')
  expect(create.mock.calls[0]![0].properties).toEqual({taskExecutionTarget:'{"target":"local"}'})
  // What Solum chooses is what a task without a choice has. Something else than a task has none.
  fresh();await click('Create record');expect(create.mock.calls[0]![0]).not.toHaveProperty('properties')
  fresh();await pick('local');fireEvent.change(screen.getByLabelText('Type'),{target:{value:'note'}})
  expect(screen.queryByLabelText('Who does it')).toBeNull();await click('Create record');expect(create.mock.calls[0]![0]).not.toHaveProperty('properties')
  expect(api.saveTaskRouting).not.toHaveBeenCalled()
})

it('shows what became of a Task in its record, where a notice leads, with one button that does it again',async()=>{
  const taskRun=vi.spyOn(api,'taskRun').mockResolvedValue({run:{id:'run-1',recordId:record.id,state:'admitted',plan:null},dispatch:{workers:[],waiting:[]},start:'finished',interrupted:true,again:true,limits:{privateMode:false,projects:[]},workerSummary:{planned:1,succeeded:0,failed:0}} as unknown as Awaited<ReturnType<typeof api.taskRun>>)
  const start=vi.spyOn(api,'startRecord').mockResolvedValue({chat:{runId:'run-1',pending:false}})
  await show();expect(screen.queryByRole('region',{name:'What came of it'})).toBeNull();expect(screen.queryByRole('button',{name:'Do it again'})).toBeNull();cleanup()
  vi.mocked(api.recordWork).mockResolvedValue({chat:{runId:'run-1',pending:false}})
  vi.mocked(api.recordPlan).mockResolvedValue({target:'local',reason:'cloud_unavailable',onlyHere:false,models:[{id:'claude',name:'Claude Code',place:{at:'provider',name:'Claude'}}]})
  await show({...record,properties:{taskAdmissionId:'run-1'}})
  expect(await screen.findByText('Interrupted')).toBeTruthy();expect(taskRun).toHaveBeenCalledWith('run-1')
  expect(screen.queryByRole('button',{name:'Run again'})).toBeNull()
  // What a person does is nothing to start, also before there is a name.
  await pick('delegate');expect(screen.queryByRole('button',{name:'Do it again'})).toBeNull();await pick('auto')
  // That is no change of the record.
  await click('Do it again');expect(start).toHaveBeenCalledExactlyOnceWith(record.id,{})
  await click('Close');expect(close).toHaveBeenCalledOnce()
})
