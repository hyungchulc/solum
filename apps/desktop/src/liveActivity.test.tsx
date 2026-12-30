// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { assembleLiveActivity, emptyLiveActivity } from '../../../packages/core/src/activity/liveActivity'
import { LiveActivity, RunningIndicator } from './components/LiveActivity'
import { initializeI18n } from './i18n'
import {WorkspaceApi} from './workspace'
import type {Api,TaskReconciliationPreview} from './api'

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
      { id: '1', kind: 'task_worker', taskRunId:'r', projectMatch:'link',projectId:'p1',actuallyStarted:true,agent: 'claude', model: 'claude', task: 'Draft copy for Website refresh', status: 'running', startedAt: '2026-12-29T00:00:00Z' },
      { id: '2', kind: 'inbox', agent: 'Pickle', task: 'Book a table', status: 'waiting', startedAt: '2026-12-29T00:00:01Z' },
    ], [], [{ id: 'p1', title: 'Website refresh' }])
    render(<LiveActivity models={models} activity={activity}/>)
    expect(screen.getByText('Draft copy for Website refresh')).toBeTruthy()
    expect(screen.getByText('Claude · Running')).toBeTruthy()
    expect(screen.getByText('Pickle · Waiting')).toBeTruthy()
    expect(screen.getByRole('heading', { name: 'Website refresh' })).toBeTruthy()
    expect(screen.getByText('Project in progress')).toBeTruthy()
    expect(screen.getByRole('heading', { name: 'Not in a project' })).toBeTruthy()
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
    rerender(<RunningIndicator activity={assembleLiveActivity([{id:'worker',kind:'task_worker',agent:'claude',task:'Delegated',status:'running',actuallyStarted:true,startedAt:'2026-12-29T00:00:00Z'}],[],[])} open={open}/>)
    fireEvent.click(screen.getByRole('button', { name: 'Open live activity' }))
    expect(open).toHaveBeenCalledOnce()
    expect(screen.getByText('1 running')).toBeTruthy()
  })

  it('names running and waiting apart when both are under way', () => {
    const activity = assembleLiveActivity([
      { id: '1', kind: 'task_worker', agent: 'claude', model: 'claude', task: 'Delegated', actuallyStarted:true,status: 'running', startedAt: '2026-12-29T00:00:00Z' },
      { id: '2', kind: 'inbox', agent: 'Pickle', task: 'Book a table', status: 'waiting', startedAt: '2026-12-29T00:00:01Z' },
    ], [], [])
    render(<RunningIndicator activity={activity} open={() => {}}/>)
    expect(screen.getByText('1 running, 1 waiting')).toBeTruthy()
    expect(screen.queryByText('2 running')).toBeNull()
  })
})

it("shows Task approval, reserved dispatch and uncertain outcome without calling them running agents",()=>{
  const time="2026-12-29T00:00:00Z";
  const activity=assembleLiveActivity([
    {id:"proposal",kind:"task",agent:"Solum",task:"Inert task",status:"waiting",taskRunId:"r",taskPhase:"awaiting_approval",startedAt:time},
    {id:"worker",kind:"task_worker",agent:"claude",model:"claude",task:"Reserved task",taskRunId:"r2",taskPhase:"reserved",status:"waiting",startedAt:time},
    {id:"orphan",kind:"task_worker",agent:"codex",model:"codex",task:"Unknown task",taskRunId:"r3",taskPhase:"uncertain",status:"uncertain",startedAt:time}
  ],[],[]);
  render(<><LiveActivity models={models} activity={activity}/><RunningIndicator activity={activity} open={vi.fn()}/></>);
  expect(activity.running).toBe(0);expect(activity.waiting).toBe(2);expect(activity.attention).toBe(1);
  expect(screen.getAllByText(/Waiting for your approval/).length).toBeGreaterThan(0);
  expect(screen.getAllByText(/Reserved \(not sent\)/).length).toBeGreaterThan(0);
  expect(screen.getAllByText(/Outcome uncertain/).length).toBeGreaterThan(0);
  expect(screen.getByText("2 waiting · 1 need review")).toBeTruthy();
});


it('opens exact uncertain Task details from live row and finds deleted blockers without pretending an active worker',async()=>{
  const preview:TaskReconciliationPreview={runId:'run-orphan',recordId:'record-deleted',admissionState:'cancelled',startedAt:'2026-12-29T00:00:00Z',eligible:true,reason:'ready',digest:'c'.repeat(64),reservedCostMicros:12345,reservedTokens:[{model:'codex',tokens:100}],workers:[{workerId:'worker-1',state:'held',possiblySent:true,uncertain:true}]}
  const receipt=()=>({run:{id:preview.runId,recordId:preview.recordId,state:'cancelled',uncertain:true},start:'uncertain',payloads:[],dispatch:{workers:[],waiting:[]},reconciliation:structuredClone(preview)})
  const api={taskRun:vi.fn().mockImplementation(async()=>receipt()),taskReconciliationBlockers:vi.fn().mockImplementation(async()=>({blockers:preview.eligible?[structuredClone(preview)]:[],otherWorkspace:1,truncated:false})),reconcileTaskRun:vi.fn().mockImplementation(async()=>{preview.eligible=false;preview.reason='acknowledged';preview.acknowledgedAt='2026-12-29T00:01:00Z';return {reconciliation:preview}}),startTaskRun:vi.fn()}
  const activity=assembleLiveActivity([{id:'worker',kind:'task_worker',agent:'codex',model:'codex',task:'Fixture uncertain Task',status:'uncertain',taskRunId:preview.runId,taskPhase:'uncertain',startedAt:'2026-12-29T00:00:00Z'}],[],[])
  render(<WorkspaceApi value={api as unknown as Api}><LiveActivity activity={activity} models={models}/></WorkspaceApi>)
  expect(api.taskRun).not.toHaveBeenCalled();expect(api.taskReconciliationBlockers).not.toHaveBeenCalled();expect(activity.running).toBe(0)
  const row=screen.getByRole('button',{name:'Review uncertain task: Fixture uncertain Task'});row.focus();fireEvent.click(row)
  await screen.findByRole('button',{name:'Review uncertain task'});expect(api.taskRun).toHaveBeenCalledWith(preview.runId,expect.any(AbortSignal))
  fireEvent.click(screen.getByRole('button',{name:'Close task review'}));expect(document.activeElement).toBe(row)
  fireEvent.click(screen.getByRole('button',{name:'Review Task execution blockers'}));await screen.findByText('1 unresolved starts belong to another workspace generation and cannot be acknowledged here.')
  fireEvent.click(screen.getByRole('button',{name:'Review Task run-orphan'}));fireEvent.click(await screen.findByRole('button',{name:'Review uncertain task'}))
  await waitFor(()=>expect((screen.getByRole('checkbox') as HTMLInputElement).disabled).toBe(false));fireEvent.click(screen.getByRole('checkbox'));fireEvent.click(screen.getByRole('button',{name:'Acknowledge uncertainty'}))
  await screen.findByText('Uncertainty acknowledged — no retry');expect(api.reconcileTaskRun).toHaveBeenCalledExactlyOnceWith(preview.runId,'c'.repeat(64),true);expect(api.startTaskRun).not.toHaveBeenCalled()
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
