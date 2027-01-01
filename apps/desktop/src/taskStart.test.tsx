// @vitest-environment jsdom
import {act,cleanup,fireEvent,render,screen,waitFor} from '@testing-library/react'
import {afterEach,beforeEach,expect,it,vi} from 'vitest'
import {api,type OneDbRecord,type RecordWork,type StartPlan} from './api'
import {RecordForm} from './components/RecordForm'

const record={id:'task-1',title:'Compare bikes',type:'task',status:'todo',priority:'medium',body:'Which is lighter?',tags:[],properties:{},attachments:[],provenance:'user_direct',createdAt:'2026-12-30T00:00:00Z',updatedAt:'2026-12-30T00:00:00Z'} as unknown as OneDbRecord
const claude={model:'claude',place:{at:'provider',name:'Claude'}}, gemma={model:'ollama/gemma',place:{at:'here'}}
/** What solumd answers. */
let work:RecordWork,plan:StartPlan,runs:Record<string,any>
const run=(id:string,destination:object,cost:number)=>{
  const worker={id:'task',role:'Solum',instruction:'Do it',dependsOn:[],deadlineMs:1,destination,fallback:[],inputs:[],budget:{maxTokens:8000,maxCostMicros:cost}}
  return {run:{id,recordId:record.id,state:'admitted',uncertain:false,ownTask:true,plan:{main:{destination},workers:[worker],budget:worker.budget}},dispatch:{workers:[],waiting:[]},start:'not_started',payloads:[{runId:id,workerId:'task',destination,digest:(id==='run-a'?'a':'b').repeat(64),system:'System',prompt:'Prompt of '+id}]}
}
const local=(id:string,model:string):StartPlan=>({target:'local',reason:'cloud_unavailable',onlyHere:false,models:[{id:'claude',name:'Claude Code',place:{at:'provider',name:'Claude'},why:{key:'Your subscriptions take turns.'}},{id:'ollama/gemma',name:'gemma (Ollama)',place:{at:'here'}}],proposal:{runId:id,model}})
const refresh=vi.fn(async()=>{}),close=vi.fn()
beforeEach(()=>{
  HTMLDialogElement.prototype.showModal=function(){this.open=true};HTMLDialogElement.prototype.close=function(){this.open=false}
  work={};runs={'run-a':run('run-a',claude,25000),'run-b':run('run-b',gemma,0)}
  vi.spyOn(api,'recordWork').mockImplementation(async()=>structuredClone(work))
  vi.spyOn(api,'planRecordStart').mockImplementation(async(_id,model)=>{if(plan.target==='local'&&plan.models?.length)plan=model==='ollama/gemma'?local('run-b',model):local('run-a','claude');work={...work,...(plan.proposal&&{proposal:plan.proposal})};return plan})
  vi.spyOn(api,'dropRecordPlan').mockImplementation(async()=>{delete work.proposal;return structuredClone(work)})
  vi.spyOn(api,'giveRecordToAgent');vi.spyOn(api,'startTaskRun').mockResolvedValue({})
  vi.spyOn(api,'taskRun').mockImplementation(async id=>structuredClone(runs[id]))
})
afterEach(()=>{cleanup();vi.useRealTimers();vi.restoreAllMocks();vi.clearAllMocks()})
const show=async(item=record)=>{render(<RecordForm record={item} records={[item]} close={close} open={()=>{}} refresh={refresh} flagDirectives={false}/>);await act(async()=>{})}
const click=async(name:string)=>act(async()=>{fireEvent.click(screen.getByRole('button',{name}))})
const text=()=>screen.getByRole('region',{name:'Start this task'}).textContent!

it('shows who, what goes there, what it may do and the budget, and starts only that at the yes',async()=>{
  plan=local('run-a','claude');await show();expect(api.planRecordStart).not.toHaveBeenCalled()
  await click('Prepare task')
  for(const part of ['No eligible cloud agent is available.','Claude Code · Claude','they leave this computer','It has no tools','Your subscriptions take turns.','Prompt of run-a','8000 tokens, USD 0.025000'])expect(text()).toContain(part)
  expect(screen.queryByRole('button',{name:'Cancel task'})).toBeNull();expect(api.startTaskRun).not.toHaveBeenCalled()
  // Another model is another plan, and the yes of before does not count for it.
  fireEvent.click(screen.getByRole('checkbox'))
  await act(async()=>{fireEvent.change(screen.getByLabelText('Who does it'),{target:{value:'ollama/gemma'}})})
  expect(api.planRecordStart).toHaveBeenLastCalledWith(record.id,'ollama/gemma')
  for(const part of ['they stay on this computer','This computer (ollama/gemma)','Prompt of run-b'])expect(text()).toContain(part)
  expect((screen.getByRole('button',{name:'Approve and start task'}) as HTMLButtonElement).disabled).toBe(true)
  fireEvent.click(screen.getByRole('checkbox'));await click('Approve and start task')
  expect(api.startTaskRun).toHaveBeenCalledExactlyOnceWith('run-b',['b'.repeat(64)],true)
})
it('brings back state and result, and leaves it to the user to call the task done',async()=>{
  vi.useFakeTimers();plan=local('run-a','claude');await show();await click('Prepare task')
  work={run:{runId:'run-a',state:'running',startedAt:'2026-12-30T00:00:00Z'},last:'run'};runs['run-a']={...runs['run-a'],start:'running',payloads:[]}
  await act(async()=>{await vi.advanceTimersByTimeAsync(2100)})
  expect(screen.queryByText(/have changed since the plan/)).toBeNull()
  expect((screen.getByRole('button',{name:'Prepare another run'}) as HTMLButtonElement).disabled).toBe(true)
  work={run:{runId:'run-a',state:'done',startedAt:'2026-12-30T00:00:00Z'},last:'run'}
  runs['run-a']={...runs['run-a'],start:'finished',dispatch:{workers:[{workerId:'task',state:'succeeded',result:'The red one',reserved:{tokens:1,costMicros:1},overBudget:false,uncertain:false,late:false}],waiting:[]}}
  await act(async()=>{await vi.advanceTimersByTimeAsync(2100)})
  expect(text()).toContain('The red one')
  const update=vi.spyOn(api,'update').mockResolvedValue({record});await click('Mark as done')
  expect(update).toHaveBeenCalledExactlyOnceWith(record.id,{status:'done'},{status:'todo'})
})
it('says that a plan is no longer good when something has changed, and offers it no more',async()=>{
  vi.useFakeTimers();plan=local('run-a','claude');await show();await click('Prepare task')
  work={};await act(async()=>{await vi.advanceTimersByTimeAsync(2100)})
  expect(screen.getByText(/have changed since the plan/)).toBeTruthy();expect(screen.queryByRole('button',{name:'Confirm'})).toBeNull();expect(screen.getByRole('button',{name:'Prepare task'})).toBeTruthy()
  await click('Prepare task');await click('Not now');expect(api.dropRecordPlan).toHaveBeenCalledExactlyOnceWith(record.id);expect(api.startTaskRun).not.toHaveBeenCalled()
})
it('gives the exact text to the agent that is picked, once, and shows its answer',async()=>{
  plan={target:'cloud',reason:'explicit_cloud',text:'Exact words',agents:[{id:'p',name:'Pickle',kind:'pickle',digest:'d-p'},{id:'m',name:'Muse',kind:'muse',digest:'d-m'}]}
  await show();await click('Prepare task');expect(text()).toContain('Exact words');expect(text()).toContain('neither sees nor limits')
  fireEvent.change(screen.getByLabelText('Who does it'),{target:{value:'m'}})
  const task={number:1,id:'inbox-1',text:'Exact words',recordId:record.id,createdAt:'2026-12-30T00:00:00Z',state:'done',claims:1,notes:[],noteCount:0,answer:{at:'2026-12-30T01:00:00Z',text:'The green one',status:'done'},late:[]} as const
  vi.spyOn(api,'inboxTask').mockResolvedValue({task:task as any})
  let answer!:(value:RecordWork)=>void
  vi.mocked(api.giveRecordToAgent).mockImplementation(()=>new Promise(resolve=>{answer=resolve}))
  const press=screen.getByRole('button',{name:'Give it to Muse'});await act(async()=>{fireEvent.click(press);fireEvent.click(press)})
  expect(api.giveRecordToAgent).toHaveBeenCalledExactlyOnceWith(record.id,'m','d-m')
  await act(async()=>answer({last:'agent',agent:{name:'Muse',task:task as any,changed:true}}))
  await waitFor(()=>expect(text()).toContain('The green one'));expect(text()).toContain('You have changed this task since then.');expect(screen.getByRole('button',{name:'Mark as done'})).toBeTruthy()
})
it('starts nothing for a person, without a model, or while the form has other changes',async()=>{
  plan={target:'delegate',reason:'explicit_delegate',assignee:'Mina'};await show();await click('Prepare task')
  expect(text()).toContain('Mina does this. That is a note for you: Solum sends nobody a message');expect(screen.queryByRole('button',{name:/Give it|Approve/})).toBeNull();await click('Not now');expect(api.dropRecordPlan).not.toHaveBeenCalled()
  plan={target:'local',reason:'explicit_local',onlyHere:true,models:[]};await click('Prepare task');expect(text()).toContain('it may not leave this computer');await click('Not now')
  fireEvent.change(screen.getByLabelText('Title'),{target:{value:'Other'}});expect((screen.getByRole('button',{name:'Prepare task'}) as HTMLButtonElement).disabled).toBe(true)
})

it('uses the pending chat admission and refuses a new plan even if the local record points elsewhere',async()=>{
  work={chat:{runId:'run-a',pending:true}}
  await show({...record,properties:{taskAdmissionId:'different'}})
  expect(api.taskRun).toHaveBeenCalledExactlyOnceWith('run-a')
  expect(screen.queryByRole('button',{name:/^Start|^Prepare/})).toBeNull()
  expect(screen.getByRole('button',{name:'Cancel task'})).toBeTruthy()
  await click('Confirm')
  expect(text()).toContain('Prompt of run-a')
  fireEvent.click(screen.getByRole('checkbox'));await click('Approve and start task')
  expect(api.startTaskRun).toHaveBeenCalledExactlyOnceWith('run-a',['a'.repeat(64)],true)
  expect(api.planRecordStart).not.toHaveBeenCalled()
})
it('offers no fresh start on an unavailable read or confirmation for unsaved changes',async()=>{
  vi.mocked(api.recordWork).mockRejectedValueOnce(new Error('Record unavailable'))
  work={chat:{runId:'run-a',pending:true}}
  await show();expect(screen.queryByRole('button',{name:/^Start|^Prepare|^Confirm/})).toBeNull()
  await click('Retry');await click('Confirm');fireEvent.click(screen.getByRole('checkbox'))
  fireEvent.change(screen.getByLabelText('Title'),{target:{value:'Other'}})
  expect(screen.queryByRole('button',{name:/Confirm|Approve and start/})).toBeNull()
  expect(api.planRecordStart).not.toHaveBeenCalled();expect(api.startTaskRun).not.toHaveBeenCalled()
})
