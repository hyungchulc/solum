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
