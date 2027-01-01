// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { api, type OneDbRecord } from './api'
import type { RecordTaskRoutingDecision } from '../../../packages/core/src/db/taskRoutingStore'
import { RecordForm } from './components/RecordForm'
const record = {id:'task-1',title:'Fixture task',type:'task',status:'todo',priority:'medium',body:'',tags:[],properties:{project:'fixture'},attachments:[],provenance:'user_direct',createdAt:'2026-12-30T00:00:00Z',updatedAt:'2026-12-30T00:00:00Z'} as OneDbRecord
const route:RecordTaskRoutingDecision={recordId:record.id,spec:{target:'auto'},defaulted:true,resolution:{target:'local',reason:'cloud_quota_unknown',detail:'Cloud quota headroom is unknown. Using the local executor.'},inputs:{requiresLocal:false,localOnly:false,privateOnly:false,offline:false,localAvailable:true,cloudAvailable:true,quotaHeadroom:'unknown'}}
const refresh=vi.fn(async()=>{}),close=vi.fn()
beforeEach(()=>{HTMLDialogElement.prototype.showModal=function(){this.open=true};HTMLDialogElement.prototype.close=function(){this.open=false};vi.spyOn(api,'taskRouting').mockResolvedValue(route);vi.spyOn(api,'saveTaskRouting').mockResolvedValue({...route,defaulted:false,spec:{target:'delegate',assignee:'Mina'},resolution:{target:'delegate',reason:'explicit_delegate',detail:'Assigned to the named assignee.',assignee:'Mina'}})})
afterEach(()=>{cleanup();vi.restoreAllMocks();vi.clearAllMocks()})
function show(item:OneDbRecord=record){return render(<RecordForm record={item} records={[item]} close={close} open={()=>{}} refresh={refresh} flagDirectives={false}/>)}
const click=async(name:string)=>act(async()=>{fireEvent.click(screen.getByRole('button',{name}))})
it('connects the real record editor to the routing read and explicitly saves a named delegate without dispatch',async()=>{
  show(); expect(api.taskRouting).not.toHaveBeenCalled(); await click('Task execution target')
  expect(api.taskRouting).toHaveBeenCalledWith(record.id,expect.any(AbortSignal));expect(screen.getByText('Cloud quota headroom is unknown.')).toBeTruthy()
  fireEvent.change(screen.getByLabelText('Execution target'),{target:{value:'delegate'}})
  expect((screen.getByRole('button',{name:'Save execution target'}) as HTMLButtonElement).disabled).toBe(true)
  fireEvent.change(screen.getByLabelText('Assignee'),{target:{value:' Mina '}})
  await click('Save execution target');expect(api.saveTaskRouting).toHaveBeenCalledExactlyOnceWith(record.id,{target:'delegate',assignee:'Mina'},null)
  expect(screen.getByText('Assigned to the named assignee.')).toBeTruthy();expect(refresh).toHaveBeenCalled();expect(close).not.toHaveBeenCalled()
})
it('does not offer routing for a non-task or write a target while ordinary record edits are unsaved',async()=>{
  show({...record,type:'note'});expect(screen.queryByRole('button',{name:'Task execution target'})).toBeNull();cleanup()
  show();await click('Task execution target');fireEvent.change(screen.getByLabelText('Title'),{target:{value:'Uncommitted'}})
  expect((screen.getByLabelText('Execution target') as HTMLSelectElement).disabled).toBe(true);expect(api.saveTaskRouting).not.toHaveBeenCalled()
})

it('clears only the observed target and keeps the rest of the record form editable',async()=>{
  const stored={...route,defaulted:false,spec:{target:'local' as const},resolution:{target:'local' as const,reason:'explicit_local' as const,detail:'Local execution was chosen.'}}
  vi.mocked(api.taskRouting).mockResolvedValue(stored);vi.mocked(api.saveTaskRouting).mockResolvedValue(route)
  show({...record,properties:{project:'fixture',taskExecutionTarget:'{"target":"local"}'}})
  await click('Task execution target');await click('Use default')
  expect(api.saveTaskRouting).toHaveBeenCalledExactlyOnceWith(record.id,null,{target:'local'})
  expect((screen.getByRole('button',{name:'Use default'}) as HTMLButtonElement).disabled).toBe(true)
  const update=vi.spyOn(api,'update').mockResolvedValue({record})
  fireEvent.change(screen.getByLabelText('Title'),{target:{value:'Renamed'}})
  await click('Save changes');expect(update).toHaveBeenCalledWith(record.id,{title:'Renamed'},{title:'Fixture task'})
})

it('keeps the target of a new task with the task, and needs a name to hand it to somebody',async()=>{
  const create=vi.spyOn(api,'create').mockResolvedValue({record})
  const fresh=()=>{cleanup();create.mockClear();render(<RecordForm records={[]} close={close} open={()=>{}} refresh={refresh} flagDirectives={false}/>);fireEvent.change(screen.getByLabelText('Title'),{target:{value:'Call the florist'}})}
  const pick=(value:string)=>fireEvent.change(screen.getByLabelText('Execution target'),{target:{value}})
  fresh();pick('delegate')
  const name=screen.getByLabelText('Assignee') as HTMLInputElement, details=name.closest('details')!
  expect(details.open).toBe(false);await click('Create record')
  expect([name.validity.valueMissing,details.open,create.mock.calls.length]).toEqual([true,true,0])
  fireEvent.change(name,{target:{value:' Mina '}});await click('Create record')
  expect(create.mock.calls[0]![0].properties).toEqual({taskExecutionTarget:'{"target":"delegate","assignee":"Mina"}'})
  fresh();pick('local');await click('Create record')
  expect(create.mock.calls[0]![0].properties).toEqual({taskExecutionTarget:'{"target":"local"}'})
  // Auto is what a task without a target has. Something else than a task has none.
  fresh();await click('Create record');expect(create.mock.calls[0]![0]).not.toHaveProperty('properties')
  fresh();pick('local');fireEvent.change(screen.getByLabelText('Type'),{target:{value:'note'}})
  expect(screen.queryByLabelText('Execution target')).toBeNull();await click('Create record');expect(create.mock.calls[0]![0]).not.toHaveProperty('properties')
  expect(api.saveTaskRouting).not.toHaveBeenCalled()
})

it('reads what became of a Task only when the user opens it in its record, where a notice leads, and offers the review there',async()=>{
  const taskRun=vi.spyOn(api,'taskRun').mockResolvedValue({run:{id:'run-1',recordId:record.id,state:'admitted',uncertain:false,plan:null},dispatch:{workers:[],waiting:[]},start:'uncertain',payloads:[],
    reconciliation:{runId:'run-1',recordId:record.id,admissionState:'admitted',startedAt:'2026-12-30T00:00:00Z',finishedAt:'2026-12-30T01:00:00Z',eligible:true,reason:'ready',cutOff:true,digest:'d'.repeat(64),reservedCostMicros:3000,reservedTokens:[{model:'claude',tokens:100}],workers:[]}} as unknown as Awaited<ReturnType<typeof api.taskRun>>)
  show();expect(screen.queryByText('Workers, results and review')).toBeNull();cleanup()
  vi.spyOn(api,'recordWork').mockResolvedValue({chat:{runId:'run-1',pending:false}})
  show({...record,properties:{taskAdmissionId:'run-1'}});expect(taskRun).not.toHaveBeenCalled()
  fireEvent.click(await screen.findByText('Workers, results and review'))
  expect(await screen.findByText(/^Solum stopped while this Task was running/)).toBeTruthy();expect(taskRun).toHaveBeenCalledWith('run-1')
  // The review is no change of the record.
  await act(async()=>{fireEvent.click(screen.getByRole('button',{name:'Review uncertain task'}))});await act(async()=>{fireEvent.click(screen.getByRole('checkbox'))})
  await click('Close');expect(close).toHaveBeenCalledOnce()
})
