// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { api, apiOf, showWorkspace, WorkspaceGone } from './api'
import { managedRequest, packagedDaemonUnavailable, refreshManagedDaemon, retryManagedDaemon, resetManagedDaemon } from './daemonConnection'
import { DesktopRoot } from './DesktopRoot'
import { initializeI18n } from './i18n'
import { DEFAULT_SOLUM_SETTINGS } from '../../../packages/core/src/settings/settings'

const invoke=vi.hoisted(()=>vi.fn())
vi.mock('@tauri-apps/api/core',()=>({invoke}))
vi.mock('./App',()=>({default:()=> <h1>Development workspace</h1>}))
vi.mock('./components/NativeQuickCaptureWindow',()=>({NativeQuickCaptureWindow:()=> <h1>Development capture</h1>}))

beforeEach(()=>{
  window.history.replaceState({},'','/');localStorage.clear();invoke.mockReset();resetManagedDaemon()
  initializeI18n().syncFromSettings({...DEFAULT_SOLUM_SETTINGS.general,language:'en'})
})
afterEach(()=>{cleanup();resetManagedDaemon();showWorkspace(undefined);vi.unstubAllGlobals();vi.unstubAllEnvs()})
const ready={state:'ready'}, fixture='fixture-workspace'
const json=(body:unknown,status=200)=>({status,contentType:'application/json',body:JSON.stringify(body)})
const packaged=()=>{vi.stubEnv('DEV',false);vi.stubGlobal('__TAURI_INTERNALS__',{});const fetch=vi.fn();vi.stubGlobal('fetch',fetch);return fetch}
async function authorize() {invoke.mockResolvedValueOnce(ready);await refreshManagedDaemon();showWorkspace(fixture)}
const deferred=()=>{let resolve!:(value:unknown)=>void;const promise=new Promise<unknown>(done=>{resolve=done});return{promise,resolve}}

describe('packaged native connection',()=>{
  it.each(['/', '/?quickCapture=window'])('does not mount either workspace window without verified status (%s)',async(url)=>{
    const fetch=packaged();invoke.mockResolvedValue({state:'unavailable',reason:'not-bundled'});window.history.replaceState({},'',url)
    expect(packagedDaemonUnavailable()).toBe(true)
    render(<DesktopRoot/>)
    expect(await screen.findByRole('heading',{name:'Packaged workspace connection unavailable'})).toBeTruthy()
    expect(screen.getByRole('alert').textContent).toContain('native connection is verified')
    expect(screen.queryByText('Development workspace')).toBeNull();expect(screen.queryByText('Development capture')).toBeNull()
    await waitFor(()=>expect(invoke).toHaveBeenCalledWith('managed_daemon_status'))
    expect(fetch).not.toHaveBeenCalled()
  })
  it.each([
    ['health-handshake-unavailable','The local service HTTP connection could not be initialized.'],
    ['health-proof-setup-unavailable','The local service identity challenge could not be prepared.'],
    ['health-proven-stream-unavailable','The verified local service closed its connection before readiness was confirmed.'],
    ['health-proven-request-failed','The verified local service could not complete the readiness request.'],
    ['health-proven-stream-timeout','The verified local service connection did not become ready in time.'],
    ['health-admission-rejected','The local service passed readiness but the app could not take ownership of it.']
  ])('shows only the coarse readiness stage (%s) without mounting a workspace',async(reason,message)=>{
    const fetch=packaged();invoke.mockResolvedValue({state:'unavailable',reason})
    render(<DesktopRoot/>)
    await screen.findByText(message)
    expect(screen.queryByText('Development workspace')).toBeNull()
    expect(fetch).not.toHaveBeenCalled()
  })
  it('waits for ready and closes again when the native child exits',async()=>{
    const fetch=packaged();let next:unknown={state:'starting'};invoke.mockImplementation(async()=>next)
    render(<DesktopRoot/>);expect(await screen.findByRole('heading',{name:'Starting Solum…'})).toBeTruthy()
    next=ready;expect(await screen.findByRole('heading',{name:'Development workspace'},{timeout:3000})).toBeTruthy()
    next={state:'unavailable',reason:'exited'};expect(await screen.findByRole('heading',{name:'Packaged workspace connection unavailable'},{timeout:3000})).toBeTruthy()
    expect(screen.queryByText('Development workspace')).toBeNull();expect(fetch).not.toHaveBeenCalled()
  })
  it('shows the kind and the place of the error that ended the service, and nothing that is not of that form',async()=>{
    const fetch=packaged(),error={kind:'TypeError',place:'core/dist/db/oneDb.js:1:2',version:'0.1.0',at:'2026-01-02T03:04:05.000Z'}
    let last:unknown={...error,message:'Ada Example'}
    invoke.mockImplementation(async(command:string)=>command==='managed_daemon_last_error'?last:{state:'unavailable',reason:'child-exited'})
    const view=render(<DesktopRoot/>)
    expect((await screen.findByText(/^The last error, /)).textContent).toMatch(/: TypeError · core\/dist\/db\/oneDb\.js:1:2 · 0\.1\.0$/)
    view.unmount()
    for(last of [null,'Ada',{...error,kind:'of Ada'},{...error,place:'/Users/ada/a.js:1:2'},{...error,at:'today'},{...error,version:'Ada'}]){
      const {unmount}=render(<DesktopRoot/>)
      await screen.findByText('The local service exited during startup.')
      const asked=invoke.mock.calls.length
      await waitFor(()=>expect(invoke.mock.calls.length).toBeGreaterThan(asked),{timeout:3000})
      expect(screen.queryByText(/The last error/)).toBeNull();unmount()
    }
    expect(fetch).not.toHaveBeenCalled()
  })
  it('retries the owned packaged service once, never via fetch or just refreshing status',async()=>{
    const fetch=packaged(),launch=deferred()
    let status:unknown={state:'unavailable',reason:'launch-timeout'}
    invoke.mockImplementation(async(command:string)=>command==='managed_daemon_retry'?launch.promise:status)
    render(<DesktopRoot/>)
    await screen.findByText('The local service did not finish starting in time.')
    fireEvent.click(screen.getByRole('button',{name:'Retry'}))
    await screen.findByRole('heading',{name:'Starting Solum…'})
    const same=retryManagedDaemon()
    await waitFor(()=>expect(invoke.mock.calls.filter(([name])=>name==='managed_daemon_retry')).toHaveLength(1))
    expect(screen.queryByRole('button',{name:'Retry'})).toBeNull()
    status=ready;launch.resolve(ready);await same
    await screen.findByRole('heading',{name:'Development workspace'})
    await retryManagedDaemon()
    expect(invoke.mock.calls.filter(([name])=>name==='managed_daemon_retry')).toHaveLength(1)
    expect(fetch).not.toHaveBeenCalled()
  })
  it('does not offer retry from the quick-capture window',async()=>{
    packaged();window.history.replaceState({},'','/?quickCapture=window')
    invoke.mockResolvedValue({state:'unavailable',reason:'launch-timeout'})
    render(<DesktopRoot/>)
    await screen.findByText('The local service did not finish starting in time.')
    expect(screen.queryByRole('button',{name:'Retry'})).toBeNull()
    expect(invoke.mock.calls.some(([name])=>name==='managed_daemon_retry')).toBe(false)
  })
  it('never trusts malformed/missing status or falls back to fetch',async()=>{
    const fetch=packaged()
    for(const invalid of ['ready',{state:'ready',reason:'https://fixture.invalid'},{state:'ready',endpoint:'https://fixture.invalid'},undefined]){invoke.mockResolvedValueOnce(invalid);await refreshManagedDaemon();expect(packagedDaemonUnavailable()).toBe(true)}
    invoke.mockRejectedValueOnce('synthetic native failure');await refreshManagedDaemon()
    showWorkspace(fixture);const bound=apiOf(fixture)
    await expect(api.bootstrap()).rejects.toThrow('Packaged workspace connection unavailable')
    await expect(bound.updateSettings({general:{language:'ko'}})).rejects.toThrow('Packaged workspace connection unavailable')
    await expect(bound.audio('inert-attachment')).rejects.toThrow('Packaged workspace connection unavailable')
    expect(fetch).not.toHaveBeenCalled()
  })
  it('passes only method, relative path, JSON, workspace and confirmation over native IPC',async()=>{
    const fetch=packaged();await authorize()
    invoke.mockResolvedValueOnce(json({workspaceKey:fixture,records:[],captures:{total:0,listed:0}}));await api.bootstrap()
    invoke.mockResolvedValueOnce(json({settings:{}}));await apiOf(fixture).updateSettings({general:{language:'ko'}})
    invoke.mockResolvedValueOnce(json({report:{}}));await apiOf(fixture).doctor()
    invoke.mockResolvedValueOnce(json({bytes:4}));await apiOf(fixture).addRecording('fixture-lease',0,'AQIDBA==')
    const calls=invoke.mock.calls.filter(([command])=>command==='managed_daemon_request').map(([,arg])=>arg.request)
    expect(calls).toEqual([
      {requestId:expect.stringMatching(/^[0-9a-f-]{36}$/),method:'GET',path:'/api/bootstrap'},
      {requestId:expect.stringMatching(/^[0-9a-f-]{36}$/),method:'PATCH',path:'/api/settings',body:JSON.stringify({general:{language:'ko'}}),workspace:fixture},
      {requestId:expect.stringMatching(/^[0-9a-f-]{36}$/),method:'GET',path:'/api/doctor',workspace:fixture,confirmed:true},
      {requestId:expect.stringMatching(/^[0-9a-f-]{36}$/),method:'POST',path:'/api/recording/audio',workspace:fixture,body:JSON.stringify({lease:'fixture-lease',offset:0,contentBase64:'AQIDBA=='})},
    ])
    expect(new Set(calls.map(c=>c.requestId)).size).toBe(4)
    expect(fetch).not.toHaveBeenCalled()
  })

  it('resumes the exact revision, preserves unchanged references and rejects unrelated patches',async()=>{
    packaged();await authorize()
    const recordsRevision='10000000-0000-4000-8000-000000000000',resumeRevision='20000000-0000-4000-8000-000000000000'
    const previous={workspaceKey:fixture,recordsRevision,resumeRevision,records:[{id:'note'}],captures:{total:4,listed:1},settings:{},models:[],speaksHere:true} as unknown as import('./api').Bootstrap
    const delta={workspaceKey:fixture,recordsRevision,resumeFrom:resumeRevision,resumeRevision,changed:{},removed:[]}
    invoke.mockResolvedValueOnce(json(delta))
    expect(await api.bootstrap(previous,true)).toBe(previous)
    expect(invoke.mock.calls.at(-1)?.[1].request.path).toBe('/api/bootstrap?recordsRevision='+recordsRevision+'&resumeRevision='+resumeRevision)
    const change={...delta,resumeRevision:'30000000-0000-4000-8000-000000000000',changed:{models:[{id:'fresh'}]},removed:['speaksHere']}
    invoke.mockResolvedValueOnce(json(change))
    const next=await api.bootstrap(previous,true)
    expect(next.models).toEqual(change.changed.models)
    expect(next.records).toBe(previous.records)
    expect(next.settings).toBe(previous.settings)
    expect(next).not.toHaveProperty('speaksHere')
    for(const invalid of [{workspaceKey:'other'},{recordsRevision:'wrong'},{resumeFrom:'unrelated'},{changed:{records:[]}},{removed:['captures']}]){
      invoke.mockResolvedValueOnce(json({...change,...invalid}))
      invoke.mockResolvedValueOnce(json({workspaceKey:'other',records:[],captures:{total:0,listed:0}}))
      expect(await api.bootstrap(previous,true)).toMatchObject({workspaceKey:'other',records:[]})
      expect(invoke.mock.calls.at(-1)?.[1].request.path).toBe('/api/bootstrap')
    }
  })

  it('reuses exact accepted records only, keeps fresh status and falls back to full for mismatched workspace',async()=>{
    const fetch=packaged();await authorize()
    const previous={workspaceKey:fixture,recordsRevision:'10000000-0000-4000-8000-000000000000',records:[{id:'note'}],captures:{total:4,listed:1}} as unknown as import('./api').Bootstrap
    invoke.mockResolvedValueOnce(json({workspaceKey:fixture,recordsRevision:previous.recordsRevision,recordsUnchanged:true,models:[{id:'fresh'}]}))
    const next=await api.bootstrap(previous)
    expect(next.records).toBe(previous.records);expect(next.captures).toBe(previous.captures);expect(next.models).toEqual([{id:'fresh'}])
    expect(invoke.mock.calls.at(-1)?.[1].request).toMatchObject({method:'GET',path:'/api/bootstrap?recordsRevision='+previous.recordsRevision})
    invoke.mockResolvedValueOnce(json({workspaceKey:'other',recordsRevision:previous.recordsRevision,recordsUnchanged:true}))
    invoke.mockResolvedValueOnce(json({workspaceKey:'other',records:[],captures:{total:0,listed:0}}))
    expect(await api.bootstrap(previous)).toMatchObject({workspaceKey:'other',records:[],captures:{total:0,listed:0}})
    expect(invoke.mock.calls.at(-1)?.[1].request.path).toBe('/api/bootstrap')
    expect(fetch).not.toHaveBeenCalled()
  })
  it('rejects malformed conditional and full record replies without hydrating unrelated data',async()=>{
    const fetch=packaged();await authorize()
    const previous={workspaceKey:fixture,recordsRevision:'10000000-0000-4000-8000-000000000000',records:[{id:'synthetic-old'}],captures:{total:4,listed:1}} as unknown as import('./api').Bootstrap
    invoke.mockResolvedValueOnce(json({workspaceKey:fixture,recordsRevision:previous.recordsRevision,recordsUnchanged:true,records:[{id:'ignored'}]}))
    invoke.mockResolvedValueOnce(json({workspaceKey:fixture,records:[{id:'new'}],captures:{total:0,listed:0}}))
    expect((await api.bootstrap(previous)).records.map(r=>r.id)).toEqual(['new'])
    expect(invoke.mock.calls.at(-1)?.[1].request.path).toBe('/api/bootstrap')
    invoke.mockResolvedValueOnce(json({workspaceKey:fixture,recordsUnchanged:true,recordsRevision:'mismatch'}))
    invoke.mockResolvedValueOnce(json({workspaceKey:fixture,recordsUnchanged:true,recordsRevision:'mismatch'}))
    await expect(api.bootstrap(previous)).rejects.toThrow('Unexpected conditional workspace response')
    invoke.mockResolvedValueOnce(json({workspaceKey:fixture,recordsRevision:previous.recordsRevision}))
    await expect(api.bootstrap(previous)).rejects.toThrow('Unexpected workspace record response')
    invoke.mockResolvedValueOnce(json({workspaceKey:fixture,records:[],captures:{total:0,listed:0}}))
    await api.bootstrap({...previous,captures:{listed:5,total:4}})
    expect(invoke.mock.calls.at(-1)?.[1].request.path).toBe('/api/bootstrap')
    expect(fetch).not.toHaveBeenCalled()
  })
  it('rejects traversal, absolute URLs and non-API paths without IPC',async()=>{
    packaged();await authorize();const count=invoke.mock.calls.length
    for(const path of ['https://fixture.invalid/api/bootstrap','//fixture.invalid/api/bootstrap','/api/a/../b','/api/%2e%2e/b','/api/a%2fb','/health','/api/a#b'])await expect(managedRequest({method:'GET',path})).rejects.toThrow('Packaged workspace connection unavailable')
    expect(invoke.mock.calls.length).toBe(count)
  })
  it('preserves daemon structured errors and rejects answers from the previous workspace',async()=>{
    packaged();await authorize();invoke.mockResolvedValueOnce(json({error:'Stale record',text:{key:'fixture'},record:{id:'old'}},409))
    await expect(apiOf(fixture).updateSettings({})).rejects.toMatchObject({status:409,message:'Stale record',text:{key:'fixture'},record:{id:'old'}})
    const held=deferred(), count=invoke.mock.calls.length;invoke.mockReturnValueOnce(held.promise)
    const request=apiOf(fixture).updateSettings({});await waitFor(()=>expect(invoke.mock.calls.length).toBe(count+1))
    showWorkspace('another-workspace');held.resolve(json({settings:{}}))
    await expect(request).rejects.toMatchObject({status:409,done:true});await expect(apiOf(fixture).updateSettings({})).rejects.toBeInstanceOf(WorkspaceGone)
  })
  it('rechecks workspace after asynchronous IPC preparation before sending',async()=>{
    packaged();await authorize();const count=invoke.mock.calls.length
    const stale=apiOf(fixture).updateSettings({general:{language:'ko'}});showWorkspace('another-workspace')
    await expect(stale).rejects.toMatchObject({done:false,status:409});expect(invoke.mock.calls.length).toBe(count)
  })
  it('aborts only its request through native cancellation and ignores a late answer',async()=>{
    const fetch=packaged();await authorize();const pending=deferred(), controller=new AbortController()
    invoke.mockImplementation((command)=>command==='managed_daemon_request'?pending.promise:Promise.resolve(undefined))
    const before=invoke.mock.calls.length, request=apiOf(fixture).doctor(controller.signal)
    await waitFor(()=>expect(invoke.mock.calls.length).toBe(before+1))
    const id=invoke.mock.calls.at(-1)![1].request.requestId;controller.abort()
    await expect(request).rejects.toMatchObject({name:'AbortError'})
    expect(invoke).toHaveBeenLastCalledWith('managed_daemon_cancel',{requestId:id})
    pending.resolve(json({report:{}}));await Promise.resolve();expect(fetch).not.toHaveBeenCalled()
    const count=invoke.mock.calls.length;await expect(apiOf(fixture).doctor(controller.signal)).rejects.toMatchObject({name:'AbortError'});expect(invoke.mock.calls.length).toBe(count)
  })
  it('invalidates inflight requests when native status becomes unavailable',async()=>{
    packaged();await authorize();const held=deferred();invoke.mockReturnValueOnce(held.promise)
    const request=apiOf(fixture).doctor();await waitFor(()=>expect(invoke.mock.calls.at(-1)?.[0]).toBe('managed_daemon_request'))
    const id=invoke.mock.calls.at(-1)![1].request.requestId;invoke.mockResolvedValueOnce({state:'unavailable',reason:'exited'});invoke.mockResolvedValueOnce(undefined)
    await refreshManagedDaemon();await expect(request).rejects.toThrow('Packaged workspace connection unavailable')
    expect(invoke).toHaveBeenLastCalledWith('managed_daemon_cancel',{requestId:id});held.resolve(json({report:{}}))
  })
  it('does not revive a bound handler when a new native session shows the same workspace key',async()=>{
    packaged();await authorize();const old=apiOf(fixture)
    resetManagedDaemon();showWorkspace(undefined);await authorize();const count=invoke.mock.calls.length
    await expect(old.updateSettings({})).rejects.toMatchObject({done:false,status:409});expect(invoke.mock.calls.length).toBe(count)
    invoke.mockResolvedValueOnce(json({settings:{}}));await expect(apiOf(fixture).updateSettings({})).resolves.toEqual({settings:{}})
  })
  it('native audio never exposes a direct endpoint or accepts a different URL',async()=>{
    const fetch=packaged();await authorize();const url=`solum-media://localhost/attachments/inert-attachment/audio?workspace=${fixture}`
    invoke.mockResolvedValueOnce({url});expect(await apiOf(fixture).audio('inert-attachment')).toBe(url)
    expect(invoke).toHaveBeenLastCalledWith('managed_daemon_media_ready',{attachment:'inert-attachment',workspace:fixture})
    invoke.mockResolvedValueOnce({url:'http://127.0.0.1:47821/api/attachments/inert-attachment/audio'});await expect(apiOf(fixture).audio('inert-attachment')).rejects.toThrow('Packaged workspace connection unavailable')
    expect(fetch).not.toHaveBeenCalled();expect(packagedDaemonUnavailable()).toBe(true)
  })
  it.each([true,false])('keeps development/native or browser workflow same-origin (native=%s)',async(native)=>{
    vi.stubEnv('DEV',native);if(native)vi.stubGlobal('__TAURI_INTERNALS__',{})
    const fetch=vi.fn().mockResolvedValue(new Response(JSON.stringify({workspaceKey:fixture,records:[],captures:{total:0,listed:0}})));vi.stubGlobal('fetch',fetch)
    expect(packagedDaemonUnavailable()).toBe(false);render(<DesktopRoot/>);expect(screen.getByRole('heading',{name:'Development workspace'})).toBeTruthy()
    await api.bootstrap();expect(fetch.mock.calls[0]?.[0]).toBe('/api/bootstrap')
    // The shell may publish localized tray labels asynchronously in native
    // development. This is presentation, never a daemon transport request.
    if(native)expect(invoke.mock.calls.filter(([command])=>command!=='set_tray_labels')).toEqual([])
    else expect(invoke).not.toHaveBeenCalled()
  })
})


it('passes the exact confirmed speech retry and pinned recording language over managed IPC, never fetch',async()=>{
  const fetch=packaged();await authorize();
  const bound=apiOf(fixture);
  const speech={completion:null,speech:{here:true,canAsk:false}};
  invoke.mockResolvedValueOnce(json(speech));await bound.retryAutoSummary('fixture-record','ko-KR');
  invoke.mockResolvedValueOnce(json({record:null}));await bound.endRecording({lease:'fixture-lease',completed:true,language:'ja-JP'});
  const calls=invoke.mock.calls.filter(([command])=>command==='managed_daemon_request').map(([,arg])=>arg.request);
  expect(calls).toEqual([
    {requestId:expect.any(String),method:'POST',path:'/api/records/fixture-record/auto-summary/retry',body:JSON.stringify({language:'ko-KR'}),workspace:fixture,confirmed:true},
    {requestId:expect.any(String),method:'POST',path:'/api/recording/end',body:JSON.stringify({lease:'fixture-lease',completed:true,language:'ja-JP'}),workspace:fixture,confirmed:true}
  ]);
  showWorkspace('another-workspace');
  await expect(bound.retryAutoSummary('fixture-record','ko-KR')).rejects.toBeInstanceOf(WorkspaceGone);
  expect(invoke.mock.calls.filter(([command])=>command==='managed_daemon_request')).toHaveLength(2);
  expect(fetch).not.toHaveBeenCalled();
})

it('passes exact selected Google account and current workspace through the managed transport only',async()=>{
  const fetch=packaged();await authorize()
  const bound=apiOf(fixture),a='acct_11111111111111111111111111111111',b='acct_22222222222222222222222222222222',grantId='22222222-2222-4222-8222-222222222222',grantScope='https://www.googleapis.com/auth/gmail.readonly'
  for(const run of [
    ()=>bound.googleAccounts(),()=>bound.createGoogleAccount('fixture-client','fixture-secret'),
    ()=>bound.connectGoogleAccountRead(a,'gmail'),()=>bound.disableGoogleAccountRead(b,'gmail'),()=>bound.disconnectGoogleAccount(b),
    ()=>bound.googleAccountGrants(b),()=>bound.grantGoogleAccountRead(b,{agentId:'fixture-agent',serviceId:'gmail',scopes:[grantScope],ttlMs:3600000}),()=>bound.changeGoogleAccountGrant(b,grantId,'revoke')
  ]){invoke.mockResolvedValueOnce(json({}));await run()}
  const calls=invoke.mock.calls.filter(([command])=>command==='managed_daemon_request').map(([,arg])=>arg.request)
  const base='/api/connectors/google/accounts'
  expect(calls).toEqual([
    {requestId:expect.any(String),method:'GET',path:base,workspace:fixture,confirmed:true},
    {requestId:expect.any(String),method:'POST',path:base,workspace:fixture,confirmed:true,body:JSON.stringify({clientId:'fixture-client',clientSecret:'fixture-secret'})},
    {requestId:expect.any(String),method:'POST',path:base+'/'+a+'/connect',workspace:fixture,confirmed:true,body:JSON.stringify({serviceId:'gmail',capabilities:['read']})},
    {requestId:expect.any(String),method:'POST',path:base+'/'+b+'/services/gmail/capabilities',workspace:fixture,confirmed:true,body:JSON.stringify({capability:'read',enabled:false})},
    {requestId:expect.any(String),method:'POST',path:base+'/'+b+'/disconnect',workspace:fixture,confirmed:true,body:JSON.stringify({})},
    {requestId:expect.any(String),method:'GET',path:base+'/'+b+'/grants',workspace:fixture,confirmed:true},
    {requestId:expect.any(String),method:'POST',path:base+'/'+b+'/grants',workspace:fixture,confirmed:true,body:JSON.stringify({connectorId:'google',capabilities:['read'],agentId:'fixture-agent',serviceId:'gmail',scopes:[grantScope],ttlMs:3600000})},
    {requestId:expect.any(String),method:'POST',path:base+'/'+b+'/grants/'+grantId,workspace:fixture,confirmed:true,body:JSON.stringify({action:'revoke'})},
  ])
  expect(()=>bound.connectGoogleAccountRead('bad/account','gmail')).toThrow('Invalid Google account selection.')
  showWorkspace('another-workspace');await expect(bound.disconnectGoogleAccount(a)).rejects.toBeInstanceOf(WorkspaceGone)
  expect(invoke.mock.calls.filter(([command])=>command==='managed_daemon_request')).toHaveLength(8)
  expect(fetch).not.toHaveBeenCalled()
})
