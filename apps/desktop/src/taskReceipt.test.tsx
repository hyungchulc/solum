// @vitest-environment jsdom

import {afterEach,describe,expect,it,vi} from 'vitest'
import {act,cleanup,fireEvent,render,screen,waitFor} from '@testing-library/react'
import {TaskReceipt,TaskReceiptList} from './components/TaskReceipt'
import {WorkspaceApi} from './workspace'
import type {Api,ToolStep} from './api'

type Inspection=Awaited<ReturnType<Api['taskRun']>>
const proposal={runId:'run-fixture',recordId:'record-fixture',title:'Fixture analysis',workers:1,state:'admitted',start:'not_started'} as const
const worker={id:'worker-1',role:'Review',instruction:'Synthetic only',dependsOn:[],deadlineMs:10000,destination:{model:'claude',place:{at:'provider',name:'Claude'}},fallback:[],inputs:[],budget:{maxTokens:1000,maxCostMicros:12345}} as const
const fixture=()=>({run:{id:proposal.runId,recordId:proposal.recordId,state:'admitted',uncertain:false,plan:{workers:[worker],budget:{maxTokens:1000,maxCostMicros:12345}}},dispatch:{workers:[],waiting:[]},start:'not_started',payloads:[{runId:proposal.runId,workerId:worker.id,destination:worker.destination,digest:'a'.repeat(64),system:'Synthetic system text',prompt:'Synthetic request exact text'}]}) as unknown as Inspection
const apiFixture=()=>({taskRun:vi.fn().mockResolvedValue(fixture()),startTaskRun:vi.fn().mockResolvedValue({}),cancelTaskRun:vi.fn().mockResolvedValue({})})
afterEach(()=>{cleanup();vi.useRealTimers()})
const setup=(api=apiFixture(),props:Partial<Parameters<typeof TaskReceipt>[0]>={})=>render(<WorkspaceApi value={api as unknown as Api}><TaskReceipt proposal={proposal} {...props}/></WorkspaceApi>)
const button=(name:string)=>screen.getByRole('button',{name})

describe('durable Task receipt',()=>{
  it('requires exact visible payloads, recipient, digest and explicit soft budget acceptance before start',async()=>{
    const api=apiFixture(),open=vi.fn();setup(api,{onOpenRecord:open})
    await screen.findByText('Waiting for your approval')
    expect(api.startTaskRun).not.toHaveBeenCalled()
    fireEvent.click(button('Open task in One DB'));expect(open).toHaveBeenCalledWith(proposal.recordId)
    fireEvent.click(button('Review exact task payloads'))
    expect(screen.getByText('Synthetic system text')).toBeTruthy();expect(screen.getByText('Synthetic request exact text')).toBeTruthy()
    expect(screen.getByText(/SHA-256: a{64}/)).toBeTruthy();expect(screen.getAllByText(/Claude \(claude\)/).length).toBeGreaterThan(0)
    expect(screen.getAllByText('Planned total: 1000 tokens, USD 0.012345').length).toBe(2)
    expect((button('Approve and start task') as HTMLButtonElement).disabled).toBe(true)
    fireEvent.click(screen.getByRole('checkbox'));fireEvent.click(button('Approve and start task'))
    await waitFor(()=>expect(api.startTaskRun).toHaveBeenCalledExactlyOnceWith(proposal.runId,['a'.repeat(64)],true))
  })
  it('shows an inert receipt in Timeline and only expands the same Home conversation',async()=>{
    const api=apiFixture(),review=vi.fn();setup(api,{onReviewHome:review})
    expect(screen.getByText(/Status not checked in Timeline/)).toBeTruthy();expect(api.taskRun).not.toHaveBeenCalled()
    expect(screen.queryByRole('button',{name:'Approve and start task'})).toBeNull()
    fireEvent.click(button('Review task in Home'));expect(review).toHaveBeenCalledOnce();expect(api.startTaskRun).not.toHaveBeenCalled()
  })
  it('refuses missing, changed or duplicate exact preview data and never starts from a failed read',async()=>{
    const api=apiFixture(),bad=fixture();bad.payloads[0]!.runId='other'
    api.taskRun.mockResolvedValueOnce(bad)
    setup(api);await screen.findByText('Task cannot start now')
    expect(screen.queryByRole('button',{name:'Review exact task payloads'})).toBeNull();expect(api.startTaskRun).not.toHaveBeenCalled()
  })
  it('removes a previously accepted review if polling returns a different exact payload',async()=>{
    vi.useFakeTimers();const api=apiFixture();setup(api)
    await act(async()=>{await Promise.resolve()})
    fireEvent.click(button('Review exact task payloads'));fireEvent.click(screen.getByRole('checkbox'))
    const changed=fixture();changed.payloads[0]!.digest='b'.repeat(64);changed.payloads[0]!.prompt='Changed synthetic request'
    api.taskRun.mockResolvedValue(changed)
    await act(async()=>{await vi.advanceTimersByTimeAsync(2100)})
    expect(screen.queryByRole('button',{name:'Approve and start task'})).toBeNull();expect(api.startTaskRun).not.toHaveBeenCalled()
    fireEvent.click(button('Review exact task payloads'));expect(screen.getByText('Changed synthetic request')).toBeTruthy()
    expect((button('Approve and start task') as HTMLButtonElement).disabled).toBe(true)
  })
  it('does not expose approval when the authenticated task read is unavailable',async()=>{
    const api=apiFixture();api.taskRun.mockRejectedValue(new Error('Fixture unavailable'));setup(api)
    await screen.findByText('Fixture unavailable');expect(screen.getByText('Task status not verified')).toBeTruthy()
    expect(screen.queryByRole('button',{name:'Review exact task payloads'})).toBeNull();expect(api.startTaskRun).not.toHaveBeenCalled()
  })
  it('shows real running receipts, actual usage and explicit cancellation with no automatic retry',async()=>{
    const api=apiFixture(),running=fixture();running.start='running';running.payloads=[]
    running.dispatch.workers=[{workerId:worker.id,state:'sending',reserved:{tokens:1000,costMicros:12345},usage:{tokens:17},overBudget:false,uncertain:false,late:false}]
    const cancelled={...running,run:{...running.run,state:'cancelled' as const},start:'finished'}
    api.taskRun.mockResolvedValueOnce(running).mockResolvedValue(cancelled)
    setup(api);await screen.findByText('Tokens: 17');expect(screen.getAllByText('Running').length).toBeGreaterThan(0)
    fireEvent.click(button('Cancel task'));await waitFor(()=>expect(api.cancelTaskRun).toHaveBeenCalledExactlyOnceWith(proposal.runId))
    await screen.findByText('Cancelled');expect(screen.queryByRole('button',{name:'Review exact task payloads'})).toBeNull();expect(api.startTaskRun).not.toHaveBeenCalled()
  })
  it('deduplicates duplicate persisted tool receipts without inventing work',async()=>{
    const api=apiFixture(),step={server:'Task',tool:'propose_task',input:{},outcome:'answered',text:'Inert',taskProposal:proposal} as ToolStep
    render(<WorkspaceApi value={api as unknown as Api}><TaskReceiptList steps={[step,step]}/></WorkspaceApi>)
    expect(screen.getAllByRole('region',{name:'Task proposal'})).toHaveLength(1)
    await screen.findByText('Waiting for your approval');expect(api.taskRun).toHaveBeenCalledOnce()
  })
})
