// @vitest-environment jsdom

import {afterEach,describe,expect,it,vi} from 'vitest'
import {act,cleanup,fireEvent,render,screen,waitFor,within} from '@testing-library/react'
import {ChatAnswer,answerText} from './components/ChatAnswer'
import {homeTurnFixture} from './homeTestFixture'
import {TaskReceipt,TaskReceiptList} from './components/TaskReceipt'
import {TASK_PROPOSED,TASK_STARTED} from '../../../packages/core/src/models/taskMessages'
import {WorkspaceApi} from './workspace'
import type {Api,ToolStep} from './api'
import {initializeI18n} from './i18n'

type Inspection=Awaited<ReturnType<Api['taskRun']>>
type Worker=Inspection['dispatch']['workers'][number]
const proposal={runId:'run-fixture',recordId:'record-fixture',title:'Compare two bikes',workers:2,state:'admitted',start:'running'} as const
const claude={model:'claude/sonnet',place:{at:'provider',name:'Claude'}} as const,codex={model:'codex',place:{at:'provider',name:'Codex'}} as const
const part=(id:string,role:string,destination:object)=>({id,role,instruction:'Look up '+role,dependsOn:[],destination,fallback:[],inputs:[]})
const count=(workers:readonly Partial<Worker>[],planned:number)=>({planned,notStarted:0,queued:0,claimed:0,sending:0,succeeded:0,failed:0,held:0,cancelled:0,...Object.fromEntries([...new Set(workers.map(({state})=>state))].map(state=>[state,workers.filter(worker=>worker.state===state).length]))})
/** What solumd says of a run of a chat with two workers. */
const state=(start:Inspection['start'],workers:readonly Partial<Worker>[]=[],more:object={})=>({
  run:{id:proposal.runId,recordId:proposal.recordId,conversationId:'chat',state:'admitted',plan:{main:{destination:claude},answer:{},workers:[part('a','Weight',claude),part('b','Price',codex)]}},
  dispatch:{workers:workers.map((worker,index)=>({workerId:'ab'[index],late:false,...worker})),waiting:[]},start,limits:{privateMode:false,projects:[]},workerSummary:count(workers,2),...more,
}) as unknown as Inspection
const cancelled=(workers:readonly Partial<Worker>[])=>{const one=state('finished',workers);one.run.state='cancelled';return one}
const apiFixture=(now:Inspection)=>({taskRun:vi.fn(async()=>now),startTaskRun:vi.fn(async()=>({})),cancelTaskRun:vi.fn(async()=>({})),runTaskAgain:vi.fn(async()=>({}))})
const setup=(api:ReturnType<typeof apiFixture>,props:Partial<Parameters<typeof TaskReceipt>[0]>={})=>render(<WorkspaceApi value={api as unknown as Api}><TaskReceipt proposal={proposal} {...props}/></WorkspaceApi>)
const button=(name:string)=>screen.getByRole('button',{name}),buttons=()=>screen.queryAllByRole('button').map(one=>one.textContent)
const rows=()=>within(screen.getAllByRole('list')[0]!).getAllByRole('listitem').map(one=>one.textContent)
afterEach(()=>{cleanup();vi.useRealTimers();initializeI18n().setPreference('en')})

describe('the card of a Task',()=>{
  it.each([['stays in view with its parts when the chat was at its end',440,1120],['leaves somebody who reads further up where they are',100,100]])('%s',async(_,from,to)=>{
    // Without a layout: each of its lines is 40 high, and below 1000 of other messages.
    const log=document.body.appendChild(document.createElement('div')),tall=()=>40*(log.querySelectorAll('.task-receipt, .task-parts > li').length)
    log.setAttribute('role','log');log.scrollTop=from
    Object.defineProperties(log,{clientHeight:{value:600},scrollHeight:{get:()=>1000+tall()}})
    const height=vi.spyOn(HTMLElement.prototype,'offsetHeight','get').mockImplementation(tall),api=apiFixture(state('running',[{state:'sending'},{state:'sending'}]))
    render(<WorkspaceApi value={api as unknown as Api}><TaskReceipt proposal={proposal}/></WorkspaceApi>,{container:log})
    await waitFor(()=>expect(rows()).toHaveLength(2));expect(log.scrollTop).toBe(to)
    height.mockRestore();log.remove()
  })
  it('shows who does which part, how far they are and the time, and can be stopped',async()=>{
    vi.useFakeTimers();vi.setSystemTime('2027-01-02T10:00:24Z')
    const sentAt=Date.parse('2027-01-02T10:00:02Z'),api=apiFixture(state('running',[{state:'succeeded',sentAt,finishedAt:sentAt+11_000,result:'**7.9 kg**'},{state:'sending',sentAt}],{startedAt:'2027-01-02T10:00:00Z'}))
    const {container}=setup(api,{modelName:id=>id==='codex'?'GPT':'Sonnet'});await act(async()=>{})
    expect(screen.getByRole('region',{name:'Task'}).querySelector('header')!.textContent).toBe('Compare two bikesWorking · 1 of 2 done · 0:24')
    expect(rows()).toEqual(['Weight ClaudeDone · 0:117.9 kg','Price CodexWorking · 0:22'])
    // What a worker returned is text with its formatting, behind its row.
    expect(container.querySelector('.task-parts details strong:not(summary *)')!.textContent).toBe('7.9 kg')
    await act(async()=>{await vi.advanceTimersByTimeAsync(3000)})
    expect(rows()[1]).toBe('Price CodexWorking · 0:25')
    // Nothing of the machinery: no ids, amounts or words of the program.
    expect(container.textContent).not.toMatch(/claude\/sonnet|run-fixture|sha|token|\$|claimed|reserved|payload|worker/i)
    expect(buttons()).toEqual(['Cancel'])
    api.taskRun.mockResolvedValue(cancelled([{state:'succeeded'},{state:'cancelled'}]))
    await act(async()=>{fireEvent.click(button('Cancel'))})
    expect(api.cancelTaskRun).toHaveBeenCalledExactlyOnceWith(proposal.runId)
    expect(screen.getByRole('status').textContent).toBe('Cancelled');expect(rows()).toEqual(['Weight ClaudeDone','Price CodexCancelled']);expect(buttons()).toEqual([])
    const looks=api.taskRun.mock.calls.length;await act(async()=>{await vi.advanceTimersByTimeAsync(20_000)});expect(api.taskRun).toHaveBeenCalledTimes(looks)
  })
  it('says in words who got what, only behind Details',async()=>{
    const ended=state('finished',[{state:'succeeded'},{state:'succeeded'}],{limits:{privateMode:true,projects:['Garden'],programs:['claude']}})
    ended.run.plan!.workers[1]!.tried=[claude]
    setup(apiFixture(ended),{modelName:id=>id==='codex'?'GPT':'Sonnet'})
    const details=(await screen.findByText('Details')).closest('details')!
    expect(details.open).toBe(false)
    for(const words of ['Each one got your message and its own part of the work.','Weight Sonnet','Look up Price','Sonnet had it first and returned nothing.','Sonnet puts the results together into one answer.','This Task runs in private mode.','Set in the project Garden: only Claude may work on it.'])expect(details.textContent).toContain(words)
  })
  it('writes in the language of the message that ordered it',async()=>{
    setup(apiFixture(state('running',[{state:'sending',sentAt:Date.now()},{state:'queued'}],{startedAt:new Date().toISOString()})),{message:'자전거 두 대를 비교해 줘'})
    await screen.findByRole('button',{name:'취소'})
    expect(screen.getByRole('status').textContent).toBe('작업 중 · 2개 중 0개 완료');expect(rows().map(row=>row!.replace(/\d/g,'0'))).toEqual(['Weight Claude작업 중 · 0:00','Price Codex대기 중'])
    expect(screen.getByText('자세히')).toBeTruthy()
  })
  it('says that the results are being put together until they are there, and can be stopped there too',async()=>{
    vi.useFakeTimers();const both=[{state:'succeeded'},{state:'succeeded'}] as const,api=apiFixture(state('finished',both,{answer:{state:'sending'}}));setup(api,{onOpenRecord:vi.fn()})
    await act(async()=>{})
    expect(screen.getByRole('status').textContent).toBe('Putting the results together…');expect(buttons()).toEqual(['Cancel'])
    api.taskRun.mockResolvedValue(state('finished',both,{answer:{state:'model'}}))
    await act(async()=>{await vi.advanceTimersByTimeAsync(1600)})
    expect(screen.getByRole('status').textContent).toBe('Done');expect(buttons()).toEqual(['Open task in One DB'])
  })
  it('only leads to Home from elsewhere, and asks solumd nothing there',()=>{
    const api=apiFixture(state('running')),review=vi.fn()
    render(<WorkspaceApi value={api as unknown as Api}><TaskReceiptList steps={[{server:'Solum',tool:'plan_task',input:{},outcome:'answered',text:'',taskProposal:proposal}]} onReviewHome={review}/></WorkspaceApi>)
    expect(api.taskRun).not.toHaveBeenCalled();fireEvent.click(button('Look at it in Home'));expect(review).toHaveBeenCalledOnce()
  })
  it('is there once for the same Task',async()=>{
    const api=apiFixture(state('running')),step={server:'Solum',tool:'plan_task',input:{},outcome:'answered',text:'',taskProposal:proposal} as ToolStep
    render(<WorkspaceApi value={api as unknown as Api}><TaskReceiptList steps={[step,step]}/></WorkspaceApi>)
    await screen.findByRole('status');expect(screen.getAllByRole('region',{name:'Task'})).toHaveLength(1);expect(api.taskRun).toHaveBeenCalledOnce()
  })
  it('keeps what it knew when a look does not work, says so and looks again',async()=>{
    vi.useFakeTimers();const api=apiFixture(state('running',[{state:'sending'}]));setup(api);await act(async()=>{})
    api.taskRun.mockRejectedValueOnce(new Error('Fixture unavailable'))
    await act(async()=>{await vi.advanceTimersByTimeAsync(1500)})
    expect(screen.getByRole('alert').textContent).toBe('Fixture unavailable');expect(screen.getByRole('status').textContent).toContain('Working')
    await act(async()=>{await vi.advanceTimersByTimeAsync(1500)})
    expect(screen.queryByRole('alert')).toBeNull()
  })
  it('shows a long result short at first, and all of it on a press',async()=>{
    const ended=state('finished',[{state:'succeeded',result:'Line\n\n'.repeat(40)+'The end'}]);ended.run.ownTask=true;ended.run.conversationId=undefined;ended.run.plan!.workers.length=1
    const {container}=setup(apiFixture(ended))
    const more=await screen.findByRole('button',{name:'Show all of it'});expect(container.querySelector('.task-result-short')).toBeTruthy()
    // A task of One DB has one who does it, so this is said once, and the result stands below it.
    expect(screen.getByRole('region',{name:'Task'}).querySelector('header')!.textContent).toBe('Compare two bikesClaude · Done');expect(container.querySelector('.task-parts')).toBeNull()
    fireEvent.click(more);expect(container.querySelector('.task-result-short')).toBeNull();expect(button('Show less')).toBeTruthy()
  })
})

describe('a Task that waits',()=>{
  it('starts on one press, once, also while the answer to that press is on its way',async()=>{
    const api=apiFixture(state('not_started'));let done!:(value:object)=>void
    api.startTaskRun.mockImplementation(()=>new Promise(resolve=>{done=resolve}));setup(api)
    const press=await screen.findByRole('button',{name:'Start'});expect(screen.getByRole('status').textContent).toBe('Not started');expect(buttons()).toEqual(['Start','Cancel'])
    expect(screen.queryByText('Details')).toBeNull()
    fireEvent.click(press);fireEvent.click(press);expect(api.startTaskRun).toHaveBeenCalledExactlyOnceWith(proposal.runId)
    api.taskRun.mockResolvedValue(state('running',[{state:'sending'}]));await act(async()=>done({}))
    await waitFor(()=>expect(screen.getByRole('status').textContent).toContain('Working'));expect(screen.queryByRole('button',{name:'Start'})).toBeNull()
  })
  it('says which limit is used up, leads to its setting and offers no start until that is over',async()=>{
    vi.useFakeTimers();const open=vi.fn(),api=apiFixture(state('not_started',[],{startBlocker:{key:'{name}: {reason}',params:{name:'Claude',reason:{key:"This month's budget of ${limit} is used up.",params:{limit:3}}}}}))
    setup(api,{onOpenModelSettings:open});await act(async()=>{})
    expect(screen.getByText(/^Claude: This month's budget of \$3 is used up\./)).toBeTruthy();expect(buttons()).toEqual(['Open model routing settings','Cancel'])
    fireEvent.click(button('Open model routing settings'));expect(open).toHaveBeenCalledOnce()
    api.taskRun.mockResolvedValue(state('not_started'));await act(async()=>{await vi.advanceTimersByTimeAsync(5000)})
    expect(buttons()).toEqual(['Start','Cancel']);expect(api.startTaskRun).not.toHaveBeenCalled()
  })
})

describe('a run that did not go to its end',()=>{
  it('is cancelled when the user stopped it, and nothing else is asked or offered',async()=>{
    const {container}=setup(apiFixture(cancelled([{state:'cancelled'},{state:'cancelled'}])))
    await waitFor(()=>expect(screen.getByRole('status').textContent).toBe('Cancelled'))
    expect(buttons()).toEqual([]);expect(container.textContent).not.toMatch(/uncertain|retry|need review|acknowledge/i)
  })
  it.each([
    ['Interrupted',{interrupted:true},'held','interrupted','Interrupted',''],['Partly done',{},'failed','no_answer','Failed',''],
    ['Partly done',{},'failed','lease_expired','Failed','It took too long.'],['Partly done',{},'held','dependency_failed','Did not run','It needs another part that did not come.'],
  ] as const)('is %s, says what came of each part, and runs again on a press',async(said,more,how,reason,word,why)=>{
    // Solum found the one that was cut off an hour later, which is not how long it worked.
    const api=apiFixture(state('finished',[{state:'succeeded'},{state:how,reason,...('interrupted' in more&&{sentAt:0,finishedAt:3_600_000})}],{again:true,...more}));setup(api)
    const press=await screen.findByRole('button',{name:'Run again'});expect(screen.getByRole('status').textContent).toBe(said)
    expect(rows()).toEqual(['Weight ClaudeDone','Price Codex'+word+why])
    api.taskRun.mockResolvedValue(state('running',[{state:'succeeded'},{state:'sending'}]))
    await act(async()=>{fireEvent.click(press);fireEvent.click(press)});expect(api.runTaskAgain).toHaveBeenCalledExactlyOnceWith(proposal.runId)
    expect(screen.getByRole('status').textContent).toBe('Working · 1 of 2 done');expect(screen.queryByRole('button',{name:'Run again'})).toBeNull()
  })
  it('says why it could not run again, and keeps the button',async()=>{
    const api=apiFixture(state('finished',[{state:'failed',reason:'no_answer'},{state:'failed',reason:'no_answer'}],{again:true}))
    api.runTaskAgain.mockRejectedValue(new Error('Solum is in safe mode, so no task starts.'));setup(api)
    fireEvent.click(await screen.findByRole('button',{name:'Run again'}));expect(screen.getByRole('status').textContent).toBe('Failed')
    expect((await screen.findByRole('alert')).textContent).toBe('Solum is in safe mode, so no task starts.');expect(button('Run again')).toBeTruthy()
  })
  it('tells of each worker what a sleep of the computer did to it, and no more than is known',async()=>{
    const asleep={from:Date.parse('2026-12-29T03:10:00Z'),to:Date.parse('2026-12-29T04:25:00Z')}
    for(const [more,words] of [
      [{state:'failed',reason:'no_answer'},/^This computer was asleep from .* to .*, and no answer came after that\.$/],
      [{state:'held',reason:'unsent',askedAgain:true},/After that there was no connection, also not on a second try\. The worker has received nothing\.$/],
      [{state:'succeeded',askedAgain:true},/Nothing had been sent by then, so Solum asked a second time\./],
      [{state:'sending'},/That does not count as working time\.$/],
    ] as const){
      const {unmount}=setup(apiFixture(state('finished',[{asleep,...more}])));await screen.findByText(words);unmount()
    }
  })
})

it('shows what Solum said of a Task in the language of the message, what older versions said too, and changes no other text',()=>{
  for(const words of [TASK_STARTED,TASK_PROPOSED]){
    const turn=homeTurnFixture('작업을 나눠서 해 줘',{reply:words.en,tools:[{server:'Solum',tool:'plan_task',input:{},outcome:'answered',text:words.en,taskProposal:proposal}]})
    expect(answerText(turn,key=>key,'en')).toBe(words.ko);expect(turn.reply).toBe(words.en)
    expect(answerText({...turn,tools:[]},key=>key,'en')).toBe(words.en)
    expect(answerText({...turn,reply:words.en+' More.'},key=>key,'en')).toBe(words.en+' More.')
  }
  const turn=homeTurnFixture('Compare them',{reply:TASK_STARTED.en,tools:[{server:'Solum',tool:'plan_task',input:{},outcome:'answered',text:TASK_STARTED.en,taskProposal:proposal}]})
  render(<WorkspaceApi value={apiFixture(state('running')) as unknown as Api}><ChatAnswer answer={turn} modelName={id=>id}/></WorkspaceApi>)
  expect(screen.getByText(TASK_STARTED.en)).toBeTruthy();expect(screen.getByRole('region',{name:'Task'})).toBeTruthy()
})
