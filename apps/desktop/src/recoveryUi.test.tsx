// @vitest-environment jsdom
import {act,cleanup,fireEvent,render,screen,waitFor,within} from '@testing-library/react'
import {afterEach,beforeEach,expect,it,vi} from 'vitest'
import App from './App'
import {api,showWorkspace,watchWorkspace,type Bootstrap,type WaitingRecovery} from './api'
import {RecoveryNotice} from './components/RecoveryScreen'
import {initializeI18n,translate} from './i18n'
import {initializeTheme} from './theme'
import * as quick from './nativeQuickCapture'
import * as ask from './nativeQuickAsk'
import * as tray from './nativeTray'
import {mockHome} from './homeTestFixture'
import {emptyLiveActivity} from './components/LiveActivity'
import {DEFAULT_SOLUM_SETTINGS} from '../../../packages/core/src/settings/settings'

const waiting:WaitingRecovery={recoveryOnly:true,workspaceDir:'/synthetic/workspace',workspaceKey:'recovery-a',backupFolder:'/synthetic/backups',databaseRecovery:{at:'2030-01-01T00:00:00.000Z',outcome:'awaiting-choice',reason:'encrypted',damagedDir:'damaged-20300101-000000',candidate:'solum-backup-20300101-000000'}}
const backup=(name:string,workspaceId='synthetic-id')=>({name,bytes:1024,createdAt:'2030-01-01T00:00:00.000Z',workspaceId,digest:'fake',encrypted:true})
const list=(state=waiting)=>({recoveryOnly:true,workspace:state.workspaceDir,folder:state.backupFolder,restore:null,backups:[backup('fixture-encrypted.zip'),{name:'fixture-damaged',problem:'fixture'}]})
const json=(value:unknown)=>new Response(JSON.stringify(value),{status:200,headers:{'Content-Type':'application/json'}})
beforeEach(()=>{
  window.matchMedia=vi.fn(()=>Object.assign(new EventTarget(),{matches:false,media:''})) as unknown as typeof window.matchMedia
  HTMLDialogElement.prototype.showModal=function(){this.open=true}
  HTMLDialogElement.prototype.close=function(){this.open=false}
  localStorage.clear();window.history.replaceState({},'','/')
  act(()=>{initializeTheme().setMode('light');initializeI18n().setPreference('en')})
})
afterEach(()=>{cleanup();showWorkspace(undefined);vi.unstubAllGlobals();vi.restoreAllMocks()})
for(const locale of ['en','ko'] as const)it('never mounts normal workspace or launches mutation during recovery bootstrap: '+locale,async()=>{
  initializeI18n().setPreference(locale)
  const capture=vi.spyOn(quick.nativeQuickCapture,'register').mockResolvedValue(undefined)
  const timeline=vi.spyOn(quick.nativeTimeline,'register').mockResolvedValue(undefined)
  const quickAsk=vi.spyOn(ask.nativeQuickAsk,'register').mockResolvedValue(undefined)
  vi.spyOn(quick,'isNativeQuickCapture').mockReturnValue(true)
  vi.spyOn(ask,'isNativeQuickAsk').mockReturnValue(true)
  vi.spyOn(tray,'publishTrayLabels').mockResolvedValue(undefined)
  const fetch=vi.fn(async(path:RequestInfo|URL)=>{
    if(String(path)==='/api/bootstrap')return json(waiting)
    if(String(path)==='/api/backups')return json(list())
    throw new Error('Unexpected route '+path)
  })
  vi.stubGlobal('fetch',fetch)
  render(<App/>)
  const heading=await screen.findByRole('heading',{name:translate(locale,'Your workspace needs recovery')})
  await waitFor(()=>expect(document.activeElement).toBe(heading))
  expect(screen.getByText(translate(locale,'An encrypted backup requires its passphrase.'))).toBeTruthy()
  expect(await screen.findByText('fixture-encrypted.zip')).toBeTruthy()
  expect(screen.getByText(translate(locale,'Backup ownership is not verified.'))).toBeTruthy()
  expect(screen.getByText('damaged-20300101-000000')).toBeTruthy()
  expect(screen.queryByRole('navigation')).toBeNull()
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(screen.getAllByRole('button').map(b=>b.textContent)).toEqual([translate(locale,'Check recovery status')])
  fireEvent.keyDown(document,{key:'k',metaKey:true})
  expect(screen.queryByRole('dialog')).toBeNull()
  for(const spy of [capture,timeline,quickAsk])expect(spy.mock.calls.some(([key])=>key===null)).toBe(true)
  expect(fetch.mock.calls.map(([path])=>String(path)).sort()).toEqual(['/api/backups','/api/bootstrap'])
  const request=fetch.mock.calls.find(([path])=>String(path)==='/api/backups') as unknown as [string,RequestInit]
  expect(request[1]).toMatchObject({method:'GET',headers:{'X-Solum-Workspace':'recovery-a'}})
})
it('never displays a late backup response from the preceding recovery or a normal workspace',async()=>{
  let state=waiting
  let release!:(value:Response)=>void
  let pending=false
  const fetch=vi.fn(async(path:RequestInfo|URL)=>{
    if(String(path)==='/api/bootstrap')return json(state)
    if(String(path)==='/api/backups'){
      if(!pending){pending=true;return new Promise<Response>(resolve=>release=resolve)}
      return json({...list(state),workspace:state.workspaceDir,workspaceId:'mine',backups:[backup('new-current','mine'),backup('new-foreign','other')]})
    }
    throw new Error('Unexpected path '+path)
  })
  vi.stubGlobal('fetch',fetch)
  render(<App/>)
  await screen.findByRole('heading',{name:'Your workspace needs recovery'})
  await waitFor(()=>expect(release).toBeDefined())
  state={...waiting,workspaceKey:'recovery-b',workspaceDir:'/synthetic/other',databaseRecovery:{...waiting.databaseRecovery!,at:'2030-02-01T00:00:00.000Z',reason:'journal-invalid'}}
  fireEvent.click(screen.getByRole('button',{name:'Check recovery status'}))
  await screen.findByText('/synthetic/other')
  await screen.findByText('new-current')
  expect(screen.getByText('Backup identity matches the workspace.')).toBeTruthy()
  expect(screen.getByText('Backup belongs to a different workspace.')).toBeTruthy()
  await act(async()=>release(json(list(waiting))))
  expect(screen.queryByText('fixture-encrypted.zip')).toBeNull()
  expect(screen.getByText('new-current')).toBeTruthy()
  expect(screen.queryByRole('navigation')).toBeNull()
  expect(fetch.mock.calls.every(([path])=>['/api/bootstrap','/api/backups'].includes(String(path)))).toBe(true)
})
it('fails closed on incomplete recovery identity, not a malformed normal workspace',async()=>{
  const fetch=vi.fn(async()=>json({recoveryOnly:true,databaseRecovery:{outcome:'unknown'}}))
  vi.stubGlobal('fetch',fetch)
  render(<App/>)
  await screen.findByRole('heading',{name:'Your workspace needs recovery'})
  expect(screen.getByText('The recovery workspace identity is unavailable. No backup request was sent.')).toBeTruthy()
  expect(fetch).toHaveBeenCalledTimes(1)
  expect(screen.queryByRole('navigation')).toBeNull()
})
it('shows factual completed notice, review action opens no changes, and later recovery is not dismissed by an earlier click',()=>{
  const review=vi.fn(),data={workspaceKey:'normal',settings:DEFAULT_SOLUM_SETTINGS,databaseRecovery:{at:'2030-01-01T00:00:00.000Z',outcome:'restored',backup:{name:'fixture-backup',folder:'/synthetic'},damagedDir:'damaged-20300101-000000'}} as unknown as Bootstrap
  const page=render(<RecoveryNotice data={data} onReview={review}/>)
  expect(screen.getByText('Solum recovered the database from a backup.')).toBeTruthy()
  expect(screen.getByText('fixture-backup')).toBeTruthy()
  expect(screen.getByText('Changes made after this backup may be missing. Review records and settings.')).toBeTruthy()
  fireEvent.click(screen.getByRole('button',{name:'Review privacy settings'}));expect(review).toHaveBeenCalledOnce()
  fireEvent.click(screen.getByRole('button',{name:'Got it'}));expect(screen.queryByRole('status',{name:'Database recovery notice'})).toBeNull()
  page.rerender(<RecoveryNotice data={{...data,databaseRecovery:{at:'2030-02-01T00:00:00.000Z',outcome:'empty'}}} onReview={review}/>)
  expect(screen.getByText('Solum recovered with an empty workspace.')).toBeTruthy()
})

it('closes a previously open workspace when recovery begins, then shows recovery notice only after a verified full bootstrap',async()=>{
  const normal={
    settings:{...DEFAULT_SOLUM_SETTINGS,general:{...DEFAULT_SOLUM_SETTINGS.general,onboardingCompleted:true}},
    workspaceKey:'normal',recordsRevision:'10000000-0000-4000-8000-000000000000',workspaceDir:waiting.workspaceDir,databaseRights:'private',
    budget:{limitUsd:0,spentUsd:0,callsWithoutCost:0,since:'2030-01-01',resetsAt:'2030-02-01',warning:false,usedUp:false,models:[]},
    models:[{id:'solum-local',name:'Solum Local',kind:'builtin',available:true,note:''}],
    records:[],captures:{total:0,listed:0},savedViews:[],dashboards:[],evaluatedDashboards:[],
    activeMemorySystem:'llm-wiki',memoryStatuses:[],memoryProposals:[],jobs:[],runs:[],nextRuns:{},schedulerTimeZone:'UTC',overlaps:[],
    channels:[],agentServices:[],grokBotBridge:{command:''},grokBotMcpConfig:{mcpServers:{}},exclusionRules:{excludeApps:[],excludeNotifications:{apps:[],keywords:[]}},
    repriseStatus:{enabled:false,capturing:false,stage:'staged',platform:'linux',platformSupported:false,nativeBackendAvailable:false,requiredPermissions:[],note:'',config:{enabled:false,captureScreen:false,captureAudio:false,intervalSeconds:10}},audit:[]
  } as unknown as Bootstrap
  mockHome('normal')
  vi.spyOn(api,'activity').mockResolvedValue(emptyLiveActivity())
  vi.spyOn(api,'mcpServers').mockResolvedValue({servers:[],grants:{chat:'c',meeting:'m'}})
  let state:Bootstrap|WaitingRecovery=normal
  const fetch=vi.fn(async(path:RequestInfo|URL)=>{
    if(String(path)==='/api/bootstrap'||String(path).startsWith('/api/bootstrap?recordsRevision='))return json(state)
    if(String(path)==='/api/backups')return json(list())
    throw new Error('Fixture disables all other operations.')
  })
  vi.stubGlobal('fetch',fetch)
  const seen: Array<string|undefined>=[],stop=watchWorkspace(value=>seen.push(value))
  try{
    render(<App/>)
    await screen.findByRole('navigation',{name:'Workspace navigation'})
    state=waiting
    fireEvent(window,new Event('focus'))
    await screen.findByRole('heading',{name:'Your workspace needs recovery'})
    expect(screen.queryByRole('navigation',{name:'Workspace navigation'})).toBeNull()
    expect(seen).toEqual(expect.arrayContaining(['normal',undefined,'recovery-a']))
    expect(fetch.mock.calls.map(([path])=>String(path))).toContain('/api/bootstrap?recordsRevision='+normal.recordsRevision)
    state={...normal,workspaceKey:'restored',recordsRevision:undefined,databaseRecovery:{at:'2030-01-02T00:00:00.000Z',outcome:'restored',backup:{name:'synthetic-recovered',folder:'/synthetic'}}}
    mockHome('restored')
    fireEvent.click(screen.getByRole('button',{name:'Check recovery status'}))
    await screen.findByRole('navigation',{name:'Workspace navigation'})
    expect(screen.queryByRole('heading',{name:'Your workspace needs recovery'})).toBeNull()
    expect(screen.getByText('synthetic-recovered')).toBeTruthy()
    expect(seen.at(-1)).toBe('restored')
    expect(fetch.mock.calls.map(([path])=>String(path)).filter(path=>path.startsWith('/api/bootstrap')).at(-1)).toBe('/api/bootstrap')
  }finally{stop()}
})
