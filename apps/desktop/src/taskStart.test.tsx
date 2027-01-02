// @vitest-environment jsdom
import {act,cleanup,fireEvent,render,screen,waitFor,within} from '@testing-library/react'
import {afterEach,beforeEach,expect,it,vi} from 'vitest'
import {api,type OneDbRecord,type RecordWork,type StartPlan} from './api'
import {RecordForm} from './components/RecordForm'

const record={id:'task-1',title:'Compare bikes',type:'task',status:'todo',priority:'medium',body:'Which is lighter?',tags:[],properties:{},attachments:[],provenance:'user_direct',createdAt:'2026-12-30T00:00:00Z',updatedAt:'2026-12-30T00:00:00Z'} as unknown as OneDbRecord
const claude={model:'claude',place:{at:'provider',name:'Claude'}},startedAt='2026-12-30T00:00:00Z'
/** What solumd answers. */
let work:RecordWork,plan:StartPlan,run:any
const local:StartPlan={target:'local',reason:'cloud_unavailable',onlyHere:false,models:[{id:'claude',name:'Claude Code',place:{at:'provider',name:'Claude'}},{id:'ollama/gemma',name:'gemma (Ollama)',place:{at:'here'}}]}
const refresh=vi.fn(async()=>{}),close=vi.fn()
beforeEach(()=>{
  Element.prototype.scrollIntoView=vi.fn();HTMLDialogElement.prototype.showModal=function(){this.open=true};HTMLDialogElement.prototype.close=function(){this.open=false}
  work={};plan=local
  const worker={id:'task',role:'Solum',instruction:'Do it',dependsOn:[],destination:claude,fallback:[],inputs:[]}
  run={run:{id:'run-a',recordId:record.id,state:'admitted',ownTask:true,plan:{main:{destination:claude},workers:[worker]}},dispatch:{workers:[{workerId:'task',state:'sending',late:false}],waiting:[]},start:'running',startedAt,limits:{privateMode:false,projects:[]},workerSummary:{planned:1,succeeded:0,failed:0}}
  vi.spyOn(api,'recordWork').mockImplementation(async()=>structuredClone(work))
  vi.spyOn(api,'recordPlan').mockImplementation(async()=>plan)
  vi.spyOn(api,'startRecord').mockImplementation(async()=>structuredClone(work={run:{runId:'run-a',state:'running',startedAt},last:'run'}))
  vi.spyOn(api,'startTaskRun').mockResolvedValue({});vi.spyOn(api,'cancelTaskRun').mockResolvedValue({})
  vi.spyOn(api,'taskRun').mockImplementation(async()=>structuredClone(run))
})
afterEach(()=>{cleanup();vi.useRealTimers();vi.restoreAllMocks();vi.clearAllMocks()})
const show=async(item=record)=>{render(<RecordForm record={item} records={[item]} close={close} open={()=>{}} refresh={refresh} flagDirectives={false}/>);await act(async()=>{})}
const click=async(name:string)=>act(async()=>{fireEvent.click(screen.getByRole('button',{name}))})
const text=()=>screen.getByRole('region',{name:'Do this'}).textContent!,press=(name:string)=>screen.queryByRole('button',{name}) as HTMLButtonElement|null
/** The form below it has a Cancel of its own. */
const stop=()=>within(screen.getByRole('region',{name:'Task'})).queryByRole('button',{name:'Cancel'})

it('starts at one press with whom the user has picked, and shows it at work',async()=>{
  await show();expect(api.startRecord).not.toHaveBeenCalled()
  expect(screen.getAllByRole('option',{name:/ · /}).map(one=>one.textContent)).toEqual(expect.arrayContaining(['Claude Code · Claude','gemma (Ollama) · This computer']))
  expect(text()).toContain('Files, links and other notes do not go along.')
  await act(async()=>{fireEvent.change(screen.getByLabelText('Who does it'),{target:{value:'ollama/gemma'}})})
  expect(text()).toContain('they stay on this computer')
  await act(async()=>{fireEvent.click(press('Do this')!);fireEvent.click(press('Do this')!)})
  expect(api.startRecord).toHaveBeenCalledExactlyOnceWith(record.id,{model:'ollama/gemma'})
  // While it works there is nothing to press but Cancel.
  expect(screen.getByRole('region',{name:'Task'}).textContent).toContain('Working');expect(press('Do this')).toBeNull();expect(press('Do this again')).toBeNull()
  await act(async()=>{fireEvent.click(stop()!)});expect(api.cancelTaskRun).toHaveBeenCalledExactlyOnceWith('run-a')
})
/** Its worker is done, and this is what the record has by now. */
const ends=async(stored:Partial<OneDbRecord>)=>{
  const read=vi.spyOn(api,'recordsOf').mockResolvedValue({records:[{...record,body:record.body+'\n\n## Result · 2 Jan\n\nThe red one',...stored}]})
  work={run:{runId:'run-a',state:'done',startedAt},last:'run'}
  run={...run,start:'finished',startedAt:undefined,workerSummary:{planned:1,succeeded:1,failed:0},dispatch:{workers:[{workerId:'task',state:'succeeded',result:'The red one',late:false}],waiting:[]}}
  await act(async()=>{await vi.advanceTimersByTimeAsync(2100)})
  expect(read).toHaveBeenCalledExactlyOnceWith([record.id])
}
/** The same form as before, and not a new one that begins at its top. */
const form=()=>screen.getByLabelText('Title')
it('shows the result in the notes when it ends, and leaves what is not done by it to the user',async()=>{
  vi.useFakeTimers();await show();await click('Do this');expect(api.startRecord).toHaveBeenCalledExactlyOnceWith(record.id,{model:'claude'})
  const before=form();await ends({});expect(form()).toBe(before)
  expect(vi.mocked(Element.prototype.scrollIntoView).mock.contexts).toEqual([screen.getByRole('heading',{name:'Result · 2 Jan'}).closest('.card')])
  expect(screen.getByRole('heading',{name:'Result · 2 Jan'})).toBeTruthy();expect(screen.getAllByText('The red one')).toHaveLength(1);expect(text()).not.toContain('The red one')
  expect(press('Do this again')).toBeTruthy()
  const update=vi.spyOn(api,'update').mockResolvedValue({record});await click('Mark as done')
  expect(update).toHaveBeenCalledExactlyOnceWith(record.id,{status:'done'},{status:'todo'})
})
it('shows the task as done when nothing is left of it',async()=>{
  vi.useFakeTimers();await show();await click('Do this');await ends({status:'done'})
  expect((screen.getByLabelText('Status') as HTMLSelectElement).value).toBe('done');expect(press('Mark as done')).toBeNull()
})
it('keeps what the user has written meanwhile, and shows the result beside it',async()=>{
  vi.useFakeTimers();await show();await click('Do this')
  fireEvent.change(screen.getByLabelText('Title'),{target:{value:'Compare three bikes'}})
  await ends({status:'done'})
  expect((screen.getByLabelText('Title') as HTMLInputElement).value).toBe('Compare three bikes');expect(text()).toContain('The red one')
})
it('says what solumd refuses, and can be pressed again',async()=>{
  vi.mocked(api.startRecord).mockRejectedValueOnce(new Error('Claude: Its weekly limit is used up.'))
  await show();await click('Do this');expect(screen.getByText('Claude: Its weekly limit is used up.')).toBeTruthy();expect(press('Do this')!.disabled).toBe(false)
})
it('gives it to the agent that is picked, once, and shows its answer',async()=>{
  plan={target:'cloud',reason:'explicit_cloud',agents:[{id:'p',name:'Pickle',kind:'pickle'},{id:'m',name:'Muse',kind:'muse'}]}
  await show();expect(text()).toContain('neither sees nor limits')
  fireEvent.change(screen.getByLabelText('Who does it'),{target:{value:'m'}})
  const task={number:1,id:'inbox-1',text:'Exact words',recordId:record.id,createdAt:'2026-12-30T00:00:00Z',state:'done',claims:1,notes:[],noteCount:0,answer:{at:'2026-12-30T01:00:00Z',text:'The green one',status:'done'},late:[]} as const
  vi.spyOn(api,'inboxTask').mockResolvedValue({task:task as any})
  let answer!:(value:RecordWork)=>void
  vi.mocked(api.startRecord).mockImplementation(()=>new Promise(resolve=>{answer=resolve}))
  await act(async()=>{fireEvent.click(press('Do this')!);fireEvent.click(press('Do this')!)})
  expect(api.startRecord).toHaveBeenCalledExactlyOnceWith(record.id,{agent:'m'})
  await act(async()=>answer({last:'agent',agent:{name:'Muse',task:task as any,changed:true}}))
  await waitFor(()=>expect(text()).toContain('The green one'));expect(text()).toContain('You have changed this task since then.');expect(press('Mark as done')).toBeTruthy()
})
it('starts nothing for a person, without a model, or while the form has other changes',async()=>{
  plan={target:'delegate',reason:'explicit_delegate',assignee:'Mina'};await show()
  expect(text()).toContain('Mina does this. That is a note for you: Solum sends nobody a message');expect(press('Do this')).toBeNull();cleanup()
  plan={target:'local',reason:'explicit_local',onlyHere:true,models:[]};await show();expect(text()).toContain('it may not leave this computer');expect(press('Do this')).toBeNull();cleanup()
  plan=local;await show();fireEvent.change(screen.getByLabelText('Title'),{target:{value:'Other'}});expect(press('Do this')!.disabled).toBe(true);expect(text()).toContain('Save the other changes before you start it.')
})
it('shows the Task of the chat that works on it, and starts no second one beside it',async()=>{
  work={chat:{runId:'run-c',pending:true}}
  await show({...record,properties:{taskAdmissionId:'different'}})
  expect(api.taskRun).toHaveBeenCalledExactlyOnceWith('run-c');expect(press('Do this')).toBeNull();expect(stop()).toBeTruthy()
})
it('offers the start of a plan that waits only without other changes, and again after a look that did not work',async()=>{
  vi.mocked(api.recordWork).mockRejectedValueOnce(new Error('Record unavailable'))
  work={chat:{runId:'run-c',pending:true}};run={...run,start:'not_started',startedAt:undefined,dispatch:{workers:[],waiting:[]}}
  await show();expect(screen.getByText('Record unavailable')).toBeTruthy();expect(press('Start')).toBeNull()
  await click('Retry');expect(press('Start')!.disabled).toBe(false)
  fireEvent.change(screen.getByLabelText('Title'),{target:{value:'Other'}});expect(press('Start')!.disabled).toBe(true)
  expect(api.startRecord).not.toHaveBeenCalled()
})
