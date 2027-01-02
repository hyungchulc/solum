// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { assembleLiveActivity, emptyLiveActivity } from '../../../packages/core/src/activity/liveActivity'
import { LiveActivity, RunningIndicator } from './components/LiveActivity'
import { initializeI18n } from './i18n'
import {WorkspaceApi} from './workspace'
import type {Api} from './api'

beforeEach(()=>{HTMLDialogElement.prototype.showModal=function(){this.open=true};HTMLDialogElement.prototype.close=function(){this.open=false}})
afterEach(() => { cleanup(); initializeI18n().setPreference('en') })

const models = [{ id: 'claude', name: 'Claude' }]

describe('Live activity', () => {
  it('never lists static project records as running', () => {
    render(<LiveActivity models={models} activity={{ ...emptyLiveActivity(), projects: [{ id: 'p1', title: 'Website refresh' }, { id: 'p2', title: 'Quarterly planning' }] }}/>)
    expect(screen.getByRole('heading', { name: 'No agents are currently running.' })).toBeTruthy()
    expect(screen.queryByText('Projects in progress')).toBeNull()
    expect(screen.queryByText('Website refresh')).toBeNull()
    expect(screen.queryByText('Quarterly planning')).toBeNull()
    expect(screen.queryByText('Website refresh copy')).toBeNull()
  })

  it('shows the model, the task and the status, grouped by project', () => {
    const activity = assembleLiveActivity([
      { id: '1', kind: 'task', taskRunId:'r', projectMatch:'link',projectId:'p1',agent: 'Solum', model: 'claude', task: 'Draft copy for Website refresh', status: 'running', startedAt: '2026-12-29T00:00:00Z' },
      { id: '3', kind: 'task', taskRunId:'s', agent: 'Solum', workers: 3, task: 'Compare three bikes', status: 'running', startedAt: '2026-12-29T00:00:00Z' },
      { id: '2', kind: 'inbox', agent: 'Pickle', task: 'Book a table', status: 'waiting', startedAt: '2026-12-29T00:00:01Z' },
    ], [], [{ id: 'p1', title: 'Website refresh' }])
    render(<LiveActivity models={models} activity={activity}/>)
    expect(screen.getByText('Draft copy for Website refresh')).toBeTruthy()
    expect(screen.getByText('Claude · Running')).toBeTruthy()
    expect(screen.getByText('3 workers · Running')).toBeTruthy()
    expect(screen.getByText('Pickle · Waiting')).toBeTruthy()
    expect(screen.getByRole('heading', { name: 'Website refresh' })).toBeTruthy()
    expect(screen.getByText('Project in progress')).toBeTruthy()
    expect(screen.getByRole('heading', { name: 'Not in a project' })).toBeTruthy()
  })

  it('says of a job for which Solum chooses the program that it does', () => {
    render(<LiveActivity models={models} activity={assembleLiveActivity([{ id: '1', kind: 'job', agent: 'Solum', model: 'auto', task: 'Synthetic summary', status: 'running', startedAt: '2026-12-29T00:00:00Z' }], [], [])}/>)
    expect(screen.getByText('Solum chooses · Running')).toBeTruthy()
  })

  it('says of an incognito chat only that it is one', () => {
    render(<LiveActivity models={models} activity={assembleLiveActivity([{ id: '1', kind: 'chat', agent: 'claude', model: 'claude', task: '', incognito: true, status: 'running', startedAt: '2026-12-29T00:00:00Z' }], [], [{ id: 'p1', title: 'Website refresh' }])}/>)
    expect(screen.getByText('Incognito').parentElement!.textContent).toBe('IncognitoClaude · Running')
  })

  it('puts a compact running count in the shell and opens the activity', () => {
    const open = vi.fn()
    const activity = assembleLiveActivity([
      { id: '1', kind: 'chat', agent: 'claude', model: 'claude', task: 'Hello', status: 'running', startedAt: '2026-12-29T00:00:00Z' },
    ], [], [])
    const { rerender } = render(<RunningIndicator activity={emptyLiveActivity()} open={open}/>)
    expect(screen.queryByRole('button', { name: 'Open live activity' })).toBeNull()
    rerender(<RunningIndicator activity={activity} open={open}/>)
    expect(screen.queryByRole('button', { name: 'Open live activity' })).toBeNull()
    rerender(<RunningIndicator activity={assembleLiveActivity([{id:'task',kind:'task',agent:'Solum',task:'Delegated',status:'running',startedAt:'2026-12-29T00:00:00Z'}],[],[])} open={open}/>)
    fireEvent.click(screen.getByRole('button', { name: 'Open live activity' }))
    expect(open).toHaveBeenCalledOnce()
    expect(screen.getByText('1 running')).toBeTruthy()
  })

  it('names running and waiting apart when both are under way', () => {
    const activity = assembleLiveActivity([
      { id: '1', kind: 'task', agent: 'Solum', model: 'claude', task: 'Delegated', status: 'running', startedAt: '2026-12-29T00:00:00Z' },
      { id: '2', kind: 'inbox', agent: 'Pickle', task: 'Book a table', status: 'waiting', startedAt: '2026-12-29T00:00:01Z' },
    ], [], [])
    render(<RunningIndicator activity={activity} open={() => {}}/>)
    expect(screen.getByText('1 running, 1 waiting')).toBeTruthy()
    expect(screen.queryByText('2 running')).toBeNull()
  })
})

it("shows a Task that waits and a silent agent without calling them running",()=>{
  const time="2026-12-29T00:00:00Z";
  const activity=assembleLiveActivity([
    {id:"queued",kind:"task",agent:"Solum",workers:2,task:"Inert task",status:"waiting",taskRunId:"r",startedAt:time},
    {id:"silent",kind:"inbox",agent:"Pickle",task:"Book a table",status:"silent",startedAt:time}
  ],[],[]);
  render(<><LiveActivity models={models} activity={activity}/><RunningIndicator activity={activity} open={vi.fn()}/></>);
  expect(activity.running).toBe(0);expect(activity.waiting).toBe(1);
  expect(screen.getByText("2 workers · Waiting")).toBeTruthy();
  expect(screen.getAllByText(/No word from the agent/).length).toBeGreaterThan(0);
  expect(screen.getByText("1 waiting")).toBeTruthy();
});


it('opens the receipt of a Task that Solum has interrupted from its row, without a separate page to review it',async()=>{
  const destination={model:'codex',place:{at:'provider',name:'Codex'}},state={run:{id:'run-orphan',recordId:'record',state:'admitted',plan:{main:{destination},workers:[{id:'a',role:'Writer',instruction:'x',destination}]}},start:'finished',interrupted:true,again:true,limits:{privateMode:false,projects:[]},workerSummary:{planned:1,succeeded:0,failed:0},dispatch:{workers:[],waiting:[]}}
  const api={taskRun:vi.fn().mockResolvedValue(state)}
  const activity=assembleLiveActivity([],[{id:'task',kind:'task',agent:'Solum',model:'codex',task:'Fixture Task',status:'interrupted',taskRunId:'run-orphan',taskRecordId:'record',startedAt:'2026-12-29T00:00:00Z',finishedAt:'2026-12-29T00:01:00Z'}],[])
  render(<WorkspaceApi value={api as unknown as Api}><LiveActivity activity={activity} models={models}/></WorkspaceApi>)
  expect(api.taskRun).not.toHaveBeenCalled();expect(screen.queryByText(/review/i)).toBeNull()
  const row=screen.getByRole('button',{name:'Open activity: Fixture Task'});expect(row.textContent).toContain('Interrupted')
  row.focus();fireEvent.click(row)
  expect(await screen.findByRole('button',{name:'Run again'})).toBeTruthy()
  fireEvent.click(screen.getByRole('button',{name:'Close'}));expect(document.activeElement).toBe(row)
})

it('keeps chat out of Just finished and opens exact foreground receipt for a delegated inbox job',async()=>{
  const time='2026-12-29T00:00:00Z'
  const item={id:'agent-job',kind:'inbox' as const,inboxTaskId:'inbox-fixture',agent:'Fixture agent',task:'Synthetic delegate',status:'running' as const,startedAt:time}
  const activity=assembleLiveActivity([item,{...item,id:'chat',kind:'chat',task:'Main chat'}],[{...item,id:'old-chat',kind:'chat',status:'done',task:'Main chat answer',finishedAt:time}],[])
  const task={id:'inbox-fixture',text:'Synthetic instruction',state:'claimed',createdAt:time,claims:1,notes:[{at:time,text:'Synthetic log'}],noteCount:1,answer:{at:time,text:'Synthetic result',status:'done'},late:[]}
  const api={inboxTask:vi.fn().mockResolvedValue({task}),cancelInboxTask:vi.fn().mockImplementation(async()=>{task.state='cancelled';return {cancelled:true}})}
  render(<WorkspaceApi value={api as unknown as Api}><LiveActivity activity={activity} models={models}/></WorkspaceApi>)
  expect(screen.queryByText('Main chat')).toBeNull();expect(screen.queryByText('Just finished')).toBeNull()
  expect(api.inboxTask).not.toHaveBeenCalled()
  const row=screen.getByRole('button',{name:'Open activity: Synthetic delegate'});row.focus();fireEvent.click(row)
  expect(await screen.findByRole('dialog',{name:'Activity details'})).toBeTruthy()
  expect(await screen.findByText('Synthetic instruction')).toBeTruthy()
  expect(screen.getByText('Synthetic log')).toBeTruthy();expect(screen.getByText('Synthetic result')).toBeTruthy()
  expect(api.inboxTask).toHaveBeenCalledWith('inbox-fixture',expect.any(AbortSignal))
  fireEvent.click(screen.getByRole('button',{name:'Stop'}))
  await waitFor(()=>expect(api.cancelInboxTask).toHaveBeenCalledExactlyOnceWith('inbox-fixture'))
  await screen.findByText('Status: Cancelled');expect(screen.queryByRole('button',{name:'Stop'})).toBeNull()
  fireEvent.click(screen.getByRole('button',{name:'Close'}));expect(document.activeElement).toBe(row)
})

it('says that this Mac is kept awake only while it is',()=>{
  const show=(awake?:true)=><WorkspaceApi value={{} as unknown as Api}><LiveActivity activity={{...emptyLiveActivity(),...(awake&&{awake})}} models={models}/></WorkspaceApi>
  const {rerender}=render(show()),said='Solum keeps this Mac awake while a Task works. With the lid closed, it sleeps as always.'
  expect(screen.queryByText(said)).toBeNull()
  rerender(show(true));expect(screen.getByText(said).getAttribute('role')).toBe('status')
  rerender(show());expect(screen.queryByText(said)).toBeNull()
})

it('goes back to work from before a restart, page by page, and opens exactly the row that was chosen',async()=>{
  const work=(n:number,extra={})=>({id:'job-'+n,kind:'job' as const,agent:'Solum',task:'Old job '+n,jobId:'j',jobRunId:'r'+n,status:'done' as const,startedAt:'2026-12-20T00:00:00Z',finishedAt:'2026-12-20T00:0'+n+':00.000Z',...extra})
  const finishedActivity=vi.fn(async(before?:string)=>before?{items:[work(1)]}:{items:[work(3,{partial:true}),work(2)],next:'2026-12-20T00:02:00.000Z'})
  const jobRun=vi.fn(async(_job:string,run:string)=>({detail:{id:run,jobName:'Old job',steps:[],run:{jobId:'j',summary:'What '+run+' did'}}}))
  render(<WorkspaceApi value={{finishedActivity,jobRun} as unknown as Api}><LiveActivity activity={emptyLiveActivity()} models={models}/></WorkspaceApi>)
  expect(finishedActivity).not.toHaveBeenCalled()
  const earlier=screen.getByText('Earlier').closest('details')!
  earlier.open=true
  expect((await screen.findByRole('button',{name:'Open activity: Old job 3'})).textContent).toContain('Partly done')
  fireEvent.click(screen.getByRole('button',{name:'Show more'}))
  const oldest=await screen.findByRole('button',{name:'Open activity: Old job 1'})
  expect(finishedActivity.mock.calls).toEqual([[undefined],['2026-12-20T00:02:00.000Z']])
  expect(screen.getByRole('button',{name:'Open activity: Old job 3'})).toBeTruthy();expect(screen.queryByRole('button',{name:'Show more'})).toBeNull()
  oldest.focus();fireEvent.click(oldest)
  expect(await screen.findByText('What r1 did')).toBeTruthy();expect(jobRun.mock.calls[0]!.slice(0,2)).toEqual(['j','r1'])
  fireEvent.click(screen.getByRole('button',{name:'Close'}));expect(document.activeElement).toBe(oldest)
})

it('leads from the details of a Task to its record',async()=>{
  const destination={model:'claude',place:{at:'provider',name:'Claude'}},run={id:'r',recordId:'rec',state:'admitted',plan:{main:{destination},workers:[{id:'a',role:'Writer',instruction:'x',destination},{id:'b',role:'Checker',instruction:'y',destination}]}}
  const taskRun=vi.fn(async()=>({run,start:'finished',dispatch:{workers:[],waiting:[]},limits:{privateMode:false,projects:[]},workerSummary:{planned:2,succeeded:1,failed:1}}))
  const openRecord=vi.fn()
  const activity=assembleLiveActivity([],[{id:'w',kind:'task',agent:'Solum',workers:2,task:'Fixture Task',taskRunId:'r',taskRecordId:'rec',status:'done',startedAt:'2026-12-29T00:00:00Z',finishedAt:'2026-12-29T00:01:00Z'}],[])
  render(<WorkspaceApi value={{taskRun} as unknown as Api}><LiveActivity activity={activity} models={models} onOpenRecord={openRecord}/></WorkspaceApi>)
  fireEvent.click(screen.getByRole('button',{name:'Open activity: Fixture Task'}))
  // One worker of two has failed, so it is not simply finished.
  expect(await screen.findByText('Partly done')).toBeTruthy()
  fireEvent.click(await screen.findByRole('button',{name:'Open task in One DB'}))
  expect(openRecord).toHaveBeenCalledExactlyOnceWith('rec');expect(screen.queryByRole('dialog')).toBeNull()
})

it('says of each thing that waits what it waits for, also of the steps of a run',async()=>{
  const time='2026-12-29T00:00:00Z', base={kind:'job' as const,agent:'Solum',status:'waiting' as const,startedAt:time}
  const night={...base,id:'night',status:'running' as const,task:'Nightly',jobId:'nightly_maintenance',jobRunId:'run'}
  const activity=assembleLiveActivity([night,
    {...base,id:'a',task:'Backup',waits:{why:'job',job:{id:'nightly_maintenance',type:'nightly_maintenance',name:'Nightly Memory Maintenance'}}},{...base,id:'b',task:'Sync',waits:{why:'no_room'}},
    {...base,id:'c',kind:'inbox',agent:'Pickle',task:'Book a table',waits:{why:'agent',name:'Pickle'}},{...base,id:'d',kind:'inbox',task:'Write',waits:{why:'after',names:['Research']}},{...base,id:'e',kind:'task',task:'Check',waits:{why:'room',most:2}}],[],[])
  const steps=[{stepId:'old_captures',kind:'old_captures',state:'running',metrics:{},hasLog:false},{stepId:'old_trash',kind:'old_trash',state:'waiting',metrics:{},hasLog:false,waits:{why:'after',names:['Remove old captures']}}]
  const api={jobRun:vi.fn().mockResolvedValue({detail:{id:'run',startedAt:time,steps}})}
  render(<WorkspaceApi value={api as unknown as Api}><LiveActivity activity={activity} models={models}/></WorkspaceApi>)
  for(const words of ['Waits until this job is over: Nightly Memory Maintenance.','Waits until there is room on the disk.','Waits until Pickle comes for it.','Waits until this is done: Research.','Waits for a free place. So many may be at work at one time: 2.'])expect(screen.getByText(words)).toBeTruthy()
  fireEvent.click(screen.getByRole('button',{name:'Open activity: Nightly'}))
  expect(await screen.findByText('Waits until this is done: Remove old captures.')).toBeTruthy()
  initializeI18n().setPreference('ko')
  const said=(await screen.findAllByText(/^이것이 끝나기를 기다립니다: /)).map(({textContent})=>textContent!)
  expect(said).toHaveLength(2);expect(said.some(text=>text.includes('Remove'))).toBe(false)
})
