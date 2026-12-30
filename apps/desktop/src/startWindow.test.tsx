// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { showWorkspace } from './api'
import { managedDaemonSnapshot, refreshManagedDaemon, resetManagedDaemon } from './daemonConnection'
import { DesktopRoot } from './DesktopRoot'
import { formatMoment, initializeI18n, type SupportedLocale } from './i18n'
import { DEFAULT_SOLUM_SETTINGS } from '../../../packages/core/src/settings/settings'

const invoke=vi.hoisted(()=>vi.fn())
vi.mock('@tauri-apps/api/core',()=>({invoke}))
vi.mock('./App',()=>({default:()=> <h1>Development workspace</h1>}))
vi.mock('./components/NativeQuickCaptureWindow',()=>({NativeQuickCaptureWindow:()=> <h1>Development capture</h1>}))

const restore={id:'ready-0f8fad5b-d9cb-469f-a165-70867728950e',createdAt:'2026-12-01T09:30:00.000Z'}
const checking={state:'starting',progress:{step:'restore',done:12000,total:86000,percent:14,seconds:3},restore}
const held=(canEnd:boolean)=>({state:'unavailable',reason:'already-running',progress:{step:'lock',seconds:9},earlier:{since:'2026-12-30T05:05:00.000Z',canEnd}})
let status:unknown
const language=(locale:SupportedLocale)=>initializeI18n().syncFromSettings({...DEFAULT_SOLUM_SETTINGS.general,language:locale})
const calls=()=>invoke.mock.calls.filter(([command])=>command.startsWith('managed_daemon_')&&!['managed_daemon_status','managed_daemon_last_error'].includes(command))

beforeEach(()=>{
  window.history.replaceState({},'','/');localStorage.clear();resetManagedDaemon();language('en')
  vi.stubEnv('DEV',false);vi.stubGlobal('__TAURI_INTERNALS__',{});vi.stubGlobal('fetch',vi.fn())
  invoke.mockReset();invoke.mockImplementation(async()=>status)
})
afterEach(()=>{cleanup();resetManagedDaemon();showWorkspace(undefined);vi.unstubAllGlobals();vi.unstubAllEnvs()})

describe('the window of a start',()=>{
  it('says how far a restore is, and can call it off meanwhile',async()=>{
    status=checking
    render(<DesktopRoot/>)
    expect(await screen.findByText('Restoring your backup…')).toBeTruthy()
    expect(document.body.textContent).toContain('14%')
    expect(document.body.textContent).toContain('12,000 of 86,000 files')
    expect((screen.getByRole('progressbar') as HTMLProgressElement).value).toBe(14)
    expect(screen.queryByRole('button',{name:'Retry'})).toBeNull()
    invoke.mockImplementation(async(command:string)=>{if(!['managed_daemon_status','managed_daemon_last_error'].includes(command))status={state:'starting'};return status})
    fireEvent.click(screen.getByRole('button',{name:'Cancel the restore'}))
    await waitFor(()=>expect(calls()).toEqual([['managed_daemon_cancel_restore',{id:restore.id}]]))
    await waitFor(()=>expect(screen.queryByText('Restoring your backup…')).toBeNull())
    status={state:'ready'}
    expect(await screen.findByRole('heading',{name:'Development workspace'},{timeout:3000})).toBeTruthy()
  })
  it('names a step that takes long without a share, and the one where the start stopped',async()=>{
    status={state:'starting',progress:{step:'database',seconds:130}}
    render(<DesktopRoot/>)
    expect(await screen.findByText('Checking the database…')).toBeTruthy()
    expect(screen.getByText('This step has taken 2 minutes so far.')).toBeTruthy()
    status={state:'unavailable',reason:'launch-timeout',progress:{step:'database',seconds:500}}
    expect(await screen.findByText('It stopped at this step: Checking the database…',{},{timeout:3000})).toBeTruthy()
    expect(screen.getByText('The local service did not finish starting in time.')).toBeTruthy()
    expect(screen.queryByRole('button',{name:'Cancel the restore'})).toBeNull()
  })
  it('offers to cancel a restore that waits when solumd does not come up',async()=>{
    status={state:'unavailable',reason:'child-exited',restore}
    render(<DesktopRoot/>)
    expect(await screen.findByText(/has not replaced anything yet/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button',{name:'Cancel the restore'}))
    await waitFor(()=>expect(calls()).toEqual([['managed_daemon_cancel_restore',{id:restore.id}]]))
  })
  it.each([
    ['en','End it and start Solum','Another Solum service still uses this workspace.'],
    ['ko','끝내고 Solum 시작','다른 Solum 서비스가 아직 이 작업 공간을 사용하고 있습니다.'],
    ['ja','終了して Solum を起動','別の Solum サービスがまだこのワークスペースを使用しています。'],
  ] as const)('tells still running from ended during the start, and ends only what it has shown (%s)',async(locale,button,text)=>{
    language(locale)
    status=held(true)
    render(<DesktopRoot/>)
    expect(await screen.findByText(text)).toBeTruthy()
    expect(document.body.textContent).toContain(formatMoment(locale,'2026-12-30T05:05:00.000Z'))
    fireEvent.click(screen.getByRole('button',{name:button}))
    await waitFor(()=>expect(calls()).toEqual([['managed_daemon_end_earlier',{since:'2026-12-30T05:05:00.000Z'}]]))
  })
  it('does not offer to end a service that is not proved to be of this app',async()=>{
    for(const next of [held(false),{state:'unavailable',reason:'already-running'}]){
      status=next
      render(<DesktopRoot/>)
      expect(await screen.findByText(/cannot tell for certain/)).toBeTruthy()
      expect(screen.queryByRole('button',{name:'End it and start Solum'})).toBeNull()
      expect(screen.getByRole('button',{name:'Retry'})).toBeTruthy()
      cleanup()
    }
  })
  it('gives the quick-capture window nothing to press',async()=>{
    window.history.replaceState({},'','/?quickCapture=window')
    status=held(true)
    render(<DesktopRoot/>)
    await screen.findByText('Another Solum service still uses this workspace.')
    expect(screen.queryByRole('button')).toBeNull()
  })
  it.each([
    {...checking,progress:{...checking.progress,step:'/Users/somebody'}},
    {...checking,progress:{...checking.progress,message:'text'}},
    {...checking,progress:{...checking.progress,percent:'14'}},
    {...checking,restore:{...restore,id:'../../elsewhere'}},
    {...held(true),earlier:{since:'yesterday',canEnd:true}},
    {...held(true),earlier:{since:'2026-12-30T05:05:00.000Z',canEnd:true,pid:4242}},
    {...held(true),reason:'child-exited'},
    {...checking,state:'ready'},
  ])('trusts no other form of it (%#)',async(value)=>{
    status=value
    await refreshManagedDaemon()
    expect(managedDaemonSnapshot()).toEqual({state:'unavailable'})
  })
})
