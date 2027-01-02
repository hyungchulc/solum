// @vitest-environment jsdom

import {afterEach,describe,expect,it,vi} from 'vitest'
import {act,cleanup,fireEvent,render,screen,waitFor} from '@testing-library/react'
import {ChatAnswer,answerText} from './components/ChatAnswer'
import {homeTurnFixture} from './homeTestFixture'
import {TaskReceipt,TaskReceiptList} from './components/TaskReceipt'
import {WorkspaceApi} from './workspace'
import type {Api,ToolStep} from './api'
import {initializeI18n} from './i18n'

type Inspection=Awaited<ReturnType<Api['taskRun']>>
const proposal={runId:'run-fixture',recordId:'record-fixture',title:'Fixture analysis',workers:1,state:'admitted',start:'not_started'} as const
const worker={id:'worker-1',role:'Review',thinking:'high',instruction:'Synthetic only',dependsOn:[],deadlineMs:10000,destination:{model:'claude',place:{at:'provider',name:'Claude'}},fallback:[],inputs:[],budget:{maxTokens:1000,maxCostMicros:12345}} as const
const fixture=()=>({run:{id:proposal.runId,recordId:proposal.recordId,state:'admitted',plan:{workers:[worker],budget:{maxTokens:1000,maxCostMicros:12345}}},dispatch:{workers:[],waiting:[]},start:'not_started',payloads:[{runId:proposal.runId,workerId:worker.id,destination:worker.destination,digest:'a'.repeat(64),system:'Synthetic system text',prompt:'Synthetic request exact text'}]}) as unknown as Inspection
const apiFixture=()=>({taskRun:vi.fn().mockResolvedValue(fixture()),startTaskRun:vi.fn().mockResolvedValue({}),cancelTaskRun:vi.fn().mockResolvedValue({})})
afterEach(()=>{cleanup();vi.useRealTimers();initializeI18n().setPreference('en')})
const setup=(api=apiFixture(),props:Partial<Parameters<typeof TaskReceipt>[0]>={})=>render(<WorkspaceApi value={api as unknown as Api}><TaskReceipt proposal={proposal} {...props}/></WorkspaceApi>)
const button=(name:string)=>screen.getByRole('button',{name})

describe('durable Task receipt',()=>{
  it('shows a saved English receipt for a Korean request in Korean without changing history or inventing an effort',async()=>{
    const reply='Created a Task proposal. No workers have started. Review and approve the exact worker payloads and recipients before running it.'
    const step:ToolStep={server:'Solum',tool:'plan_task',input:{},outcome:'answered',text:reply,taskProposal:proposal}
    const turn=homeTurnFixture('작업을 나눠서 해 줘',{reply,tools:[step]})
    const api=apiFixture(),state=fixture()
    state.run.plan!.workers[0]={...worker,inputs:[],fallback:[],dependsOn:[],thinking:undefined}
    api.taskRun.mockResolvedValue(state)
    const {container}=render(<WorkspaceApi value={api as unknown as Api}><ChatAnswer answer={turn} modelName={id=>id}/></WorkspaceApi>)
    await screen.findByRole('button',{name:'Confirm'})
    expect(container.textContent).toContain('아직 어떤 작업자도 시작하지')
    expect(container.textContent).not.toContain(reply)
    expect(container.textContent).toContain('Claude (claude)')
    expect(container.textContent).toContain('Thinking levels: not stated')
    expect(turn.reply).toBe(reply);expect(step.text).toBe(reply)
    expect(answerText({...turn,tools:[]},key=>key,'en')).toBe(reply)
    expect(answerText({...turn,reply:reply+' More.'},key=>key,'en')).toBe(reply+' More.')
    const text='Full access approved this Task. You can follow its progress below.'
    const authorized={...step,text,taskProposal:{...proposal,start:'running' as const,authorization:{source:'home_full_access' as const,scopeDigest:'x',requestDigest:'y',payloadDigests:['z'],acceptsSoftBudget:true as const}}}
    expect(answerText({...turn,reply:text,tools:[authorized]},key=>key,'en')).toContain('전체 접근 권한')
    expect(answerText({...turn,reply:text,tools:[{...step,text}]},key=>key,'en')).toBe(text)
    expect(api.startTaskRun).not.toHaveBeenCalled()
  })
  it('requires exact visible payloads, recipient, digest and explicit soft budget acceptance before start',async()=>{
    const api=apiFixture(),open=vi.fn();setup(api,{onOpenRecord:open})
    await screen.findByText('Waiting for your approval')
    expect(api.startTaskRun).not.toHaveBeenCalled()
    expect(screen.queryByRole('button',{name:'Open task in One DB'})).toBeNull()
    expect(screen.getByText('Thinking: High')).toBeTruthy()
    expect(screen.getByText('Planned total: 1000 tokens, USD 0.012345')).toBeTruthy()
    fireEvent.click(button('Confirm'));expect(open).not.toHaveBeenCalled();expect(api.startTaskRun).not.toHaveBeenCalled()
    expect(screen.getByText('Synthetic system text')).toBeTruthy();expect(screen.getByText('Synthetic request exact text')).toBeTruthy()
    expect(screen.getByText(/SHA-256: a{64}/)).toBeTruthy();expect(screen.getAllByText(/Claude \(claude\)/).length).toBeGreaterThan(0)
    expect(screen.getAllByText('Planned total: 1000 tokens, USD 0.012345').length).toBe(2)
    expect((button('Approve and start task') as HTMLButtonElement).disabled).toBe(true)
    fireEvent.click(screen.getByRole('checkbox'));fireEvent.click(button('Approve and start task'))
    await waitFor(()=>expect(api.startTaskRun).toHaveBeenCalledExactlyOnceWith(proposal.runId,['a'.repeat(64)],true))
  })
  it('shows the last step with the workers, and approves it with them or nothing at all',async()=>{
    const api=apiFixture(),state=fixture() as any
    const last={runId:proposal.runId,destination:worker.destination,digest:'c'.repeat(64),system:'Put it together',prompt:'[what this worker returns]',budget:{maxTokens:24000,maxCostMicros:75000},deadlineMs:300000}
    state.run.plan.main={destination:worker.destination,budget:last.budget,thinking:'default'};state.run.plan.answer={deadlineMs:300000}
    api.taskRun.mockResolvedValue(state);setup(api)
    // A plan with that step whose texts cannot be shown is not one to approve.
    await screen.findByText('Task cannot start now')
    cleanup();state.answer={payload:last};setup(api)
    fireEvent.click(await screen.findByRole('button',{name:'Review exact task payloads'}))
    expect(screen.getByText('Thinking: Provider default')).toBeTruthy()
    const shown=screen.getByRole('group',{name:'Review exact task payloads'})
    for(const text of ['Put it together','[what this worker returns]','Planned total: 24000 tokens, USD 0.075000','SHA-256: '+'c'.repeat(64)])expect(shown.textContent).toContain(text)
    expect(shown.textContent).toContain('their results go to this model once')
    fireEvent.click(screen.getByRole('checkbox'));fireEvent.click(button('Approve and start task'))
    await waitFor(()=>expect(api.startTaskRun).toHaveBeenCalledExactlyOnceWith(proposal.runId,['a'.repeat(64),'c'.repeat(64)],true))
  })
  it('says that the results are being put together until they are there',async()=>{
    vi.useFakeTimers();const api=apiFixture(),state=fixture() as any
    state.start='finished';state.payloads=[];state.answer={state:'sending'};api.taskRun.mockResolvedValue(state);setup(api)
    await act(async()=>{await Promise.resolve()})
    expect(screen.getByText('Putting the results together…')).toBeTruthy()
    api.taskRun.mockResolvedValue({...state,answer:{state:'model',tokens:13}})
    await act(async()=>{await vi.advanceTimersByTimeAsync(2100)})
    expect(screen.queryByText('Putting the results together…')).toBeNull()
  })
  it('shows an inert receipt in Timeline and only expands the same Home conversation',async()=>{
    const api=apiFixture(),review=vi.fn();setup(api,{onReviewHome:review})
    expect(screen.getByText(/Status not checked in Timeline/)).toBeTruthy();expect(api.taskRun).not.toHaveBeenCalled()
    expect(screen.queryByRole('button',{name:'Confirm'})).toBeNull()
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
    expect(screen.queryByRole('checkbox')).toBeNull();expect(api.startTaskRun).not.toHaveBeenCalled()
    fireEvent.click(button('Review exact task payloads'));expect(screen.getByText('Changed synthetic request')).toBeTruthy()
    expect((button('Approve and start task') as HTMLButtonElement).disabled).toBe(true)
  })
  it('has nothing to ask any more within two seconds after a paired phone has answered, also after a look that did not work',async()=>{
    vi.useFakeTimers();const api=apiFixture(),running=fixture();setup(api)
    await act(async()=>{await Promise.resolve()})
    expect(button('Review exact task payloads')).toBeTruthy()
    api.taskRun.mockRejectedValueOnce(new Error('Fixture unavailable'))
    await act(async()=>{await vi.advanceTimersByTimeAsync(1500)})
    expect(screen.getByText('Fixture unavailable')).toBeTruthy()
    await act(async()=>{await vi.advanceTimersByTimeAsync(1500)})
    expect(screen.queryByText('Fixture unavailable')).toBeNull();expect(button('Review exact task payloads')).toBeTruthy()
    running.start='running';running.payloads=[];api.taskRun.mockResolvedValue(running)
    await act(async()=>{await vi.advanceTimersByTimeAsync(1999)})
    expect(screen.queryByRole('button',{name:'Review exact task payloads'})).toBeNull();expect(screen.getAllByText('Running').length).toBeGreaterThan(0)
  })
  it('does not expose approval when the authenticated task read is unavailable',async()=>{
    const api=apiFixture();api.taskRun.mockRejectedValue(new Error('Fixture unavailable'));setup(api)
    await screen.findByText('Fixture unavailable');expect(screen.getByText('Task status not verified')).toBeTruthy()
    expect(screen.queryByRole('button',{name:'Review exact task payloads'})).toBeNull();expect(api.startTaskRun).not.toHaveBeenCalled()
  })
  it('shows real running receipts, actual usage and explicit cancellation with no automatic retry',async()=>{
    const api=apiFixture(),running=fixture();running.start='running';running.payloads=[]
    running.dispatch.workers=[{workerId:worker.id,state:'sending',reserved:{tokens:1000,costMicros:12345},usage:{tokens:17},overBudget:false,late:false}]
    const cancelled={...running,run:{...running.run,state:'cancelled' as const},start:'finished' as const}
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
  it('reads a Task that finished as finished, also when its admission was held after its record changed',async()=>{
    const api=apiFixture(),state=fixture() as any
    state.start='finished';state.payloads=[];state.run.state='held'
    state.workerSummary={planned:1,notStarted:0,queued:0,claimed:0,sending:0,succeeded:1,failed:0,held:0,cancelled:0}
    api.taskRun.mockResolvedValue(state);setup(api)
    await screen.findByText('Task execution finished')
    expect(screen.queryByText('Task held')).toBeNull()
    cleanup()
    const partly={...state,workerSummary:{...state.workerSummary,planned:2,succeeded:1}}
    api.taskRun.mockResolvedValue(partly);setup(api)
    await screen.findByText('Partly done')
    expect(screen.queryByText('Task held')).toBeNull()
  })
})


describe('a run that did not go to its end',()=>{
  const ended=(more:object,state:Inspection['dispatch']['workers'][number]['state'],reason?:string)=>{
    const one=fixture() as any
    Object.assign(one,{start:'finished',payloads:[],workerSummary:{planned:1,notStarted:0,queued:0,claimed:0,sending:0,succeeded:0,failed:0,held:0,cancelled:0,[state]:1}},more)
    one.dispatch.workers=[{workerId:worker.id,state,...(reason&&{reason}),reserved:{tokens:1000,costMicros:12345},overBudget:false,late:false}]
    return one as Inspection
  }
  it('is cancelled when the user stopped it, and nothing else is asked or offered',async()=>{
    const api=apiFixture(),state=ended({},'cancelled');state.run.state='cancelled';api.taskRun.mockResolvedValue(state);const {container}=setup(api)
    await waitFor(()=>expect(screen.getByRole('status').textContent).toBe('Cancelled'))
    expect(screen.queryAllByRole('button')).toEqual([]);expect(container.textContent).not.toMatch(/uncertain|retry|need review|acknowledge/i)
  })
  it.each([['interrupted','held','interrupted','Interrupted'],['failed','failed','no_answer','Failed']] as const)('offers to run it again when it was %s, once for each press',async(_name,state,reason,said)=>{
    const api=apiFixture(),running=fixture();running.start='running';running.payloads=[]
    api.taskRun.mockResolvedValue(ended({again:true,...(reason==='interrupted'&&{interrupted:true})},state,reason))
    let done!:(value:object)=>void;const runTaskAgain=vi.fn(()=>new Promise<object>(resolve=>{done=resolve}));setup({...api,runTaskAgain} as typeof api)
    const press=await screen.findByRole('button',{name:'Run again'});expect(screen.getByRole('status').textContent).toBe(said)
    expect(screen.queryByRole('button',{name:'Cancel task'})).toBeNull()
    fireEvent.click(press);fireEvent.click(press);expect(runTaskAgain).toHaveBeenCalledExactlyOnceWith(proposal.runId)
    api.taskRun.mockResolvedValue(running);await act(async()=>done({}))
    await waitFor(()=>expect(screen.getByRole('status').textContent).toBe('Running'));expect(screen.queryByRole('button',{name:'Run again'})).toBeNull()
  })
  it('says why it could not run again, and keeps the button',async()=>{
    const api=apiFixture();api.taskRun.mockResolvedValue(ended({again:true},'failed','no_answer'))
    setup({...api,runTaskAgain:vi.fn().mockRejectedValue(new Error('Solum is in safe mode, so no task starts.'))} as typeof api)
    fireEvent.click(await screen.findByRole('button',{name:'Run again'}))
    expect((await screen.findByRole('alert')).textContent).toBe('Solum is in safe mode, so no task starts.');expect(button('Run again')).toBeTruthy()
  })
})
it('tells of each worker what a sleep of the computer did to it, and no more than is known',async()=>{
  const asleep={from:Date.parse('2026-12-29T03:10:00Z'),to:Date.parse('2026-12-29T04:25:00Z')},base={workerId:worker.id,reserved:{tokens:1000,costMicros:12345},overBudget:false,late:false,asleep}
  for(const [more,words] of [
    [{state:'failed',reason:'no_answer'},/^This computer was asleep from .* to .*, and no answer came after that\.$/],
    [{state:'held',reason:'unsent',askedAgain:true},/After that there was no connection, also not on a second try\. The worker has received nothing\.$/],
    [{state:'succeeded',askedAgain:true},/Nothing had been sent by then, so Solum asked a second time\./],
    [{state:'sending'},/That does not count as working time\.$/],
  ] as const){
    const api=apiFixture(),state=fixture();state.start='finished';state.payloads=[];state.dispatch.workers=[{...base,...more} as Inspection['dispatch']['workers'][number]]
    api.taskRun.mockResolvedValue(state);const {unmount}=setup(api);await screen.findByText(words);unmount()
  }
})
it('shows a precise blocked budget, allows inert payload inspection and never starts or increases budget',async()=>{
  const api=apiFixture(),blocked=fixture();blocked.startBlocker='budget_configuration_invalid'
  api.taskRun.mockResolvedValue(blocked);const open=vi.fn();setup(api,{onOpenModelSettings:open})
  expect(await screen.findByText('Task budget settings could not be verified.')).toBeTruthy()
  expect(screen.queryByRole('button',{name:'Confirm'})).toBeNull()
  expect(screen.queryByRole('button',{name:'Review exact task payloads'})).toBeNull()
  fireEvent.click(screen.getByText('Review exact task payloads'));expect(screen.getByText('Synthetic request exact text')).toBeTruthy()
  fireEvent.click(button('Open model routing settings'));expect(open).toHaveBeenCalledTimes(1);expect(api.startTaskRun).not.toHaveBeenCalled()
})

it('clears consent when the worker thinking setting changes even if the prompt is identical',async()=>{
  vi.useFakeTimers();const api=apiFixture();setup(api)
  await act(async()=>{await Promise.resolve()})
  fireEvent.click(button('Confirm'));fireEvent.click(screen.getByRole('checkbox'))
  const next=structuredClone(fixture());next.run.plan!.workers[0]!.thinking='unsupported'
  api.taskRun.mockResolvedValue(next)
  await act(async()=>{await vi.advanceTimersByTimeAsync(1800)})
  expect(screen.getByText('Thinking: Not supported')).toBeTruthy()
  expect(screen.queryByRole('checkbox')).toBeNull();expect(api.startTaskRun).not.toHaveBeenCalled()
})
it('never asks again for a full-access run even if a stale read says it has not started',async()=>{
  const api=apiFixture();setup(api,{proposal:{...proposal,start:'running',authorization:{source:'home_full_access',scopeDigest:'a'.repeat(64),requestDigest:'b'.repeat(64),payloadDigests:['a'.repeat(64)],acceptsSoftBudget:true}}})
  await screen.findByText('Thinking: High')
  expect(screen.queryByRole('button',{name:'Confirm'})).toBeNull();expect(api.startTaskRun).not.toHaveBeenCalled()
})

it.each([['ko','확인','승인하고 작업 시작','생각 수준: 높음'],['ja','確認','承認してタスク開始','思考の深さ:高']] as const)('shows the masked request and distinct review and commit controls in %s',async(locale,review,commit,thinking)=>{
  initializeI18n().setPreference(locale)
  const api=apiFixture(),state=fixture()
  state.payloads[0]!.prompt=JSON.stringify({inputs:[{kind:'direct_request',text:'original private text'}]})
  state.payloads[0]!.sent={system:'Rules',prompt:JSON.stringify({inputs:[{kind:'direct_request',text:'[EMAIL_1] 요청'}]}),hidden:{email:1}}
  api.taskRun.mockResolvedValue(state);setup(api)
  const buttonReview=await screen.findByRole('button',{name:review})
  expect(screen.getByText(/\[EMAIL_1\] 요청/)).toBeTruthy();expect(screen.getByText(thinking)).toBeTruthy()
  fireEvent.click(buttonReview)
  expect(screen.queryByText(/original private text/)).toBeNull()
  expect((button(commit) as HTMLButtonElement).disabled).toBe(true)
  expect(api.startTaskRun).not.toHaveBeenCalled()
})

it('keeps cancellation available while the original start call is still waiting for results',async()=>{
  vi.useFakeTimers();const api=apiFixture(),running=fixture()
  let resolve!:(value:unknown)=>void
  api.startTaskRun.mockImplementation(()=>new Promise(done=>{resolve=done}))
  setup(api);await act(async()=>{await Promise.resolve()})
  fireEvent.click(button('Confirm'));fireEvent.click(screen.getByRole('checkbox'));fireEvent.click(button('Approve and start task'))
  running.start='running';running.payloads=[];api.taskRun.mockResolvedValue(running)
  await act(async()=>{await vi.advanceTimersByTimeAsync(1600)})
  await act(async()=>{fireEvent.click(button('Cancel task'));resolve({})})
  expect(api.cancelTaskRun).toHaveBeenCalledExactlyOnceWith(proposal.runId)
  expect(api.startTaskRun).toHaveBeenCalledOnce()
})
it('does not offer a private approval when the covered text is missing',async()=>{
  const api=apiFixture(),state=fixture()
  state.limits={privateMode:true,projects:[]}
  api.taskRun.mockResolvedValue(state);setup(api,{detailed:true})
  await screen.findByText('Task cannot start now')
  expect(screen.queryByRole('button',{name:'Confirm'})).toBeNull()
  expect(screen.queryByText('Synthetic request exact text')).toBeNull()
})
