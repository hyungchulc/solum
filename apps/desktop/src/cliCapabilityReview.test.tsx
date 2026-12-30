// @vitest-environment jsdom
import {act, cleanup, fireEvent, render, screen} from '@testing-library/react'
import {afterEach, expect, it, vi} from 'vitest'
import {api, type CliCapabilityResult} from './api'
import {WorkspaceApi} from './workspace'
import {CliCapabilityReview} from './components/CliCapabilityReview'

afterEach(()=>{cleanup();vi.restoreAllMocks()})
const checked:CliCapabilityResult={agentId:'claude',status:'ok',version:'2.1.197',capabilities:{flags:['--permission-mode'],accepts:['auto']},invalidated:false,previousMode:'manual',currentMode:'manual'}
const click=async(name:string)=>act(async()=>{fireEvent.click(screen.getByRole('button',{name}))})
it('aborts a previous workspace probe and does not expose its late answer or history',async()=>{
  let resolve!:(value:{results:CliCapabilityResult[]})=>void
  const start=vi.fn((_id:string,_signal?:AbortSignal)=>new Promise<{results:CliCapabilityResult[]}>(done=>{resolve=done}))
  const history=vi.fn(async()=>({entries:[{id:1,cli:'claude' as const,cliVersion:'2.1.111',capabilityFingerprint:'fixture',probedAt:'2026-12-30T00:00:00Z'}],limit:50}))
  const first={...api,cliProbeHistory:history,probeCliCapability:start},second={...api,cliProbeHistory:vi.fn(async()=>({entries:[],limit:50})),probeCliCapability:vi.fn(async()=>({results:[{...checked,version:'2.1.999'}]}))}
  const view=render(<WorkspaceApi value={first}><CliCapabilityReview/></WorkspaceApi>);await click('What command-line programs may do');expect(screen.getByText(/2.1.111/)).toBeTruthy()
  await click('Check CLI capabilities');const signal=start.mock.calls[0][1]!
  await act(async()=>{view.rerender(<WorkspaceApi value={second}><CliCapabilityReview/></WorkspaceApi>)});expect(signal.aborted).toBe(true);expect(screen.queryByText(/2.1.111/)).toBeNull()
  await act(async()=>{resolve({results:[checked]})});expect(screen.queryByText('2.1.197')).toBeNull()
  await click('Check CLI capabilities');expect(screen.getByText('2.1.999')).toBeTruthy()
})
it('shows missing CLI as unverified and keeps the probe entirely explicit',async()=>{
  const probe=vi.spyOn(api,'probeCliCapability').mockResolvedValue({results:[{...checked,status:'missing',version:null,capabilities:{flags:[],accepts:[]}}]})
  vi.spyOn(api,'cliProbeHistory').mockResolvedValue({entries:[],limit:50})
  render(<CliCapabilityReview/>);await click('What command-line programs may do');expect(probe).not.toHaveBeenCalled();await click('Check CLI capabilities')
  expect(screen.getByText('Not installed')).toBeTruthy();expect(screen.queryByText('Probe completed')).toBeNull();expect(screen.queryByText('2.1.197')).toBeNull()
})
