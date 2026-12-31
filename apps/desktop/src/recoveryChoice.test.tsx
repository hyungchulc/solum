// @vitest-environment jsdom
import {act,cleanup,fireEvent,render,screen,waitFor,within} from '@testing-library/react'
import {afterEach,beforeEach,expect,it,vi} from 'vitest'
import {RecoveryScreen} from './components/RecoveryScreen'
import {showWorkspace,type BackupSummary,type RecoveryBackups,type WaitingRecovery} from './api'
import {refreshManagedDaemon,resetManagedDaemon} from './daemonConnection'
import {initializeI18n,translate} from './i18n'
const invoke=vi.hoisted(()=>vi.fn())
vi.mock('@tauri-apps/api/core',()=>({invoke}))
const journal='sha256:'+'a'.repeat(64),pin='synthetic-pinned-id'
const waiting:WaitingRecovery={recoveryOnly:true,readOnly:true,recoveryJournal:journal,workspaceDir:'/synthetic/workspace',workspaceKey:'recovery-key',backupFolder:'/synthetic/backups',databaseRecovery:{at:'2030-01-01T00:00:00.000Z',outcome:'awaiting-choice',reason:'encrypted',damagedDir:'damaged-20300101-000000'}}
const backup=(name:string,digest:string,encrypted=false,workspaceId=pin):BackupSummary=>({name,digest,workspaceId,bytes:1024,createdAt:'2030-01-01T00:00:00.000Z',scheduled:false,format:1,...(encrypted&&{encrypted:true})} as BackupSummary)
const own=backup('solum-backup-20300101-000000','b'.repeat(64),true)
const plain=backup('solum-backup-20300102-000000','c'.repeat(64))
const foreign=backup('solum-backup-20300103-000000','d'.repeat(64),false,'foreign')
const list=(extra:Partial<RecoveryBackups>={}):RecoveryBackups=>({recoveryOnly:true,workspaceKey:waiting.workspaceKey,workspace:waiting.workspaceDir,folder:waiting.backupFolder!,workspaceId:pin,recoveryJournal:journal,restore:null,backups:[own,plain,foreign,{name:'damaged',problem:'fixture'}],...extra})
const prepared=(selected=own,seenJournal=journal)=>({id:'fixture-restore',done:false,backup:selected,aside:'fixture-aside',recoveryConfirmation:{id:'fixture-restore',backup:selected.name,digest:selected.digest,journal:seenJournal,workspaceId:pin,at:'2030-01-01T00:00:00.000Z'}})
const answer=(value:unknown,status=200)=>({status,contentType:'application/json',body:JSON.stringify(value)})
type Call={method:string;path:string;workspace?:string;confirmed?:boolean;body?:string}
const mutations=()=>invoke.mock.calls.filter(([command,args])=>command==='managed_daemon_request'&&args?.request?.method==='POST').map(([,args])=>args.request as Call)
const response=(request:Call,backups:RecoveryBackups)=>request.path==='/api/backups'&&request.method==='GET'?answer(backups):undefined
async function ready(serve:(request:Call)=>unknown|Promise<unknown>){
  vi.stubEnv('DEV',false);vi.stubGlobal('__TAURI_INTERNALS__',{})
  invoke.mockImplementation(async(command:string,args:{request:Call})=>{
    if(command==='managed_daemon_status')return {state:'ready'}
    if(command==='managed_daemon_request')return serve(args.request)
    throw Error('Unexpected native method '+command)
  })
  await refreshManagedDaemon();showWorkspace(waiting.workspaceKey)
}
const renderRecovery=(state=waiting)=>render(<RecoveryScreen waiting={state} refresh={vi.fn(async()=>{})} refreshing={false} problem=""/>)
beforeEach(()=>{resetManagedDaemon();invoke.mockReset();localStorage.clear();act(()=>initializeI18n().setPreference('en'))})
afterEach(()=>{cleanup();showWorkspace(undefined);resetManagedDaemon();vi.unstubAllGlobals();vi.unstubAllEnvs();vi.restoreAllMocks()})
it('requires exact managed pin/journal, only offers matching listed backup, and prepares the selected encrypted backup once',async()=>{
  await ready(request=>response(request,list())??answer({restore:prepared(),restartRequired:true}))
  renderRecovery()
  const select=await screen.findByRole('button',{name:'Restore '+own.name})
  expect(screen.getByRole('button',{name:'Restore '+plain.name})).toBeTruthy()
  expect(screen.queryByRole('button',{name:'Restore '+foreign.name})).toBeNull()
  expect(screen.queryByRole('button',{name:'Restore damaged'})).toBeNull()
  fireEvent.click(select);expect(mutations()).toHaveLength(0)
  const group=screen.getByRole('group',{name:'Restore this backup?'})
  expect(group.querySelector('h2')).toBe(document.activeElement)
  const field=within(group).getByLabelText('Passphrase of this backup')
  const send=within(group).getByRole('button',{name:'Restore at the next start'}) as HTMLButtonElement
  expect(send.disabled).toBe(true)
  fireEvent.change(field,{target:{value:'synthetic fixture only'}})
  fireEvent.keyDown(field,{key:'Escape'})
  expect(screen.queryByRole('group',{name:'Restore this backup?'})).toBeNull()
  expect(mutations()).toHaveLength(0)
  fireEvent.click(select)
  const newField=screen.getByLabelText('Passphrase of this backup') as HTMLInputElement
  expect(newField.value).toBe('')
  fireEvent.change(newField,{target:{value:'  synthetic passphrase  '}})
  const final=screen.getByRole('button',{name:'Restore at the next start'})
  fireEvent.click(final);fireEvent.click(final)
  await screen.findByText('Quit Solum and open it again to finish the confirmed recovery. No automatic restart or additional recovery choice will run here.')
  expect(mutations()).toHaveLength(1)
  expect(mutations()[0]).toMatchObject({workspace:waiting.workspaceKey,path:'/api/backups/restore',confirmed:true})
  expect(JSON.parse(mutations()[0].body!)).toEqual({workspace:waiting.workspaceDir,folder:waiting.backupFolder,name:own.name,digest:own.digest,recoveryJournal:journal,passphrase:'  synthetic passphrase  ',confirm:true})
  expect(screen.queryByLabelText('Passphrase of this backup')).toBeNull()
  expect(screen.queryByRole('button',{name:'Continue with an empty workspace…'})).toBeNull()
  expect(screen.getByRole('status',{name:'Recovery restart required'}).textContent).toContain(own.name)
})
it.each([{workspaceId:undefined},{recoveryJournal:undefined},{recoveryJournal:'sha256:'+'f'.repeat(64)},{workspaceKey:'different'},{restartRequired:true as const}])('keeps recovery read-only without exact positive evidence %j',async extra=>{
  await ready(request=>response(request,list(extra))??(()=>{throw new Error('Mutation not allowed')})())
  renderRecovery()
  await screen.findByText(own.name)
  expect(screen.queryByRole('button',{name:'Restore '+own.name})).toBeNull()
  expect(screen.queryByRole('button',{name:'Continue with an empty workspace…'})).toBeNull()
  expect(mutations()).toHaveLength(0)
})
it('never exposes recovery mutations in a browser even with forged positive fields',async()=>{
  vi.stubGlobal('fetch',vi.fn(async()=>new Response(JSON.stringify(list()),{status:200})))
  showWorkspace(waiting.workspaceKey);renderRecovery()
  await screen.findByText(own.name)
  expect(screen.queryByRole('button',{name:'Restore '+own.name})).toBeNull();expect(screen.queryByRole('button',{name:'Continue with an empty workspace…'})).toBeNull()
  expect(invoke).not.toHaveBeenCalled()
})
it('empty workspace has separate explicit confirmation in Korean, sends exact journal only, and never restarts',async()=>{
  act(()=>initializeI18n().setPreference('ko'))
  const ko=(key:Parameters<typeof translate>[1])=>translate('ko',key)
  await ready(request=>response(request,list())??answer({recovery:{...waiting.databaseRecovery,outcome:'empty',chosen:'empty'},restartRequired:true}))
  renderRecovery()
  fireEvent.click(await screen.findByRole('button',{name:ko('Continue with an empty workspace…')}))
  expect(mutations()).toHaveLength(0)
  const group=screen.getByRole('group',{name:ko('Continue with an empty workspace?')})
  fireEvent.click(within(group).getByRole('button',{name:ko('Choose empty workspace at next start')}))
  await screen.findByText(ko('Quit Solum and open it again to finish the confirmed recovery. No automatic restart or additional recovery choice will run here.'))
  expect(mutations()).toHaveLength(1)
  expect(mutations()[0]).toMatchObject({workspace:waiting.workspaceKey,path:'/api/recovery/continue-empty',confirmed:true})
  expect(JSON.parse(mutations()[0].body!)).toEqual({recoveryJournal:journal,confirm:true})
})
it('offers only the journal-bound empty-workspace choice when recovery is waiting with no backup and no pinned workspace identity (#500)',async()=>{
  const state:WaitingRecovery={...waiting,backupFolder:undefined,databaseRecovery:{...waiting.databaseRecovery!,reason:'no-backup'}}
  await ready(request=>response(request,list({folder:null,backups:[],workspaceId:undefined}))??answer({recovery:{...state.databaseRecovery,outcome:'empty',chosen:'empty'},restartRequired:true}))
  renderRecovery(state)
  expect(await screen.findByText('No backup is available to restore: no backup folder is set, or it has no backups.')).toBeTruthy()
  expect(screen.getByText('No backups were listed. The backup folder may be unavailable.')).toBeTruthy()
  expect(screen.queryByRole('button',{name:/^Restore /})).toBeNull()
  const open=await screen.findByRole('button',{name:'Continue with an empty workspace…'})
  fireEvent.click(open)
  expect(mutations()).toHaveLength(0)
  const group=screen.getByRole('group',{name:'Continue with an empty workspace?'})
  fireEvent.click(within(group).getByRole('button',{name:'Choose empty workspace at next start'}))
  await screen.findByText('Quit Solum and open it again to finish the confirmed recovery. No automatic restart or additional recovery choice will run here.')
  expect(mutations()).toHaveLength(1)
  expect(mutations()[0]).toMatchObject({workspace:state.workspaceKey,path:'/api/recovery/continue-empty',confirmed:true})
  expect(JSON.parse(mutations()[0].body!)).toEqual({recoveryJournal:journal,confirm:true})
})
it('never dispatches a stale selection after the current workspace changes',async()=>{
  await ready(request=>response(request,list())??(()=>{throw new Error('No mutation')})())
  renderRecovery()
  fireEvent.click(await screen.findByRole('button',{name:'Restore '+plain.name}))
  showWorkspace('new-scope')
  fireEvent.click(screen.getByRole('button',{name:'Restore at the next start'}))
  expect(mutations()).toHaveLength(0)
  expect(screen.queryByRole('group',{name:'Restore this backup?'})).toBeNull()
})
it('does not expose an older accepted response in a new generation or recovery',async()=>{
  let release!:(value:unknown)=>void
  const newer={...waiting,workspaceKey:'new-recovery',recoveryJournal:'sha256:'+'e'.repeat(64),databaseRecovery:{...waiting.databaseRecovery!,at:'2030-02-01T00:00:00.000Z'}}
  await ready(request=>{
    if(request.method==='GET')return response(request,request.workspace===newer.workspaceKey?list({workspaceKey:newer.workspaceKey,recoveryJournal:newer.recoveryJournal}):list())
    return new Promise(resolve=>release=resolve)
  })
  const page=renderRecovery()
  fireEvent.click(await screen.findByRole('button',{name:'Restore '+plain.name}))
  fireEvent.click(screen.getByRole('button',{name:'Restore at the next start'}))
  await waitFor(()=>expect(release).toBeDefined())
  showWorkspace(newer.workspaceKey);page.rerender(<RecoveryScreen waiting={newer} refresh={vi.fn(async()=>{})} refreshing={false} problem=""/>)
  await act(async()=>release(answer({restore:prepared(plain),restartRequired:true})))
  expect(screen.queryByRole('status',{name:'Recovery restart required'})).toBeNull()
  expect(screen.queryByText('Backup prepared for recovery')).toBeNull()
  expect(mutations()).toHaveLength(1)
})
it('rejects a mismatched receipt and blocks any further choice until explicit status review',async()=>{
  await ready(request=>response(request,list())??answer({restore:prepared(foreign),restartRequired:true}))
  renderRecovery()
  fireEvent.click(await screen.findByRole('button',{name:'Restore '+plain.name}))
  fireEvent.click(screen.getByRole('button',{name:'Restore at the next start'}))
  await screen.findByText('The recovery outcome could not be verified. Check recovery status before choosing again.')
  expect(screen.queryByRole('status',{name:'Recovery restart required'})).toBeNull()
  expect(screen.queryByRole('button',{name:'Restore '+plain.name})).toBeNull()
  expect(mutations()).toHaveLength(1)
  fireEvent.click(screen.getByRole('button',{name:'Check recovery status'}))
  await screen.findByRole('button',{name:'Restore '+plain.name})
  expect(mutations()).toHaveLength(1)
})
it('shows a verified pending restart after remount; no new choice or duplicate submission',async()=>{
  const state={...waiting,restartRequired:true as const,recoveryJournal:undefined}
  await ready(request=>response(request,list({restartRequired:true,recoveryJournal:undefined,restore:prepared() as unknown as RecoveryBackups['restore']}))??(()=>{throw new Error('No mutation')})())
  renderRecovery(state)
  await screen.findByText('Quit Solum and open it again to finish the confirmed recovery. No automatic restart or additional recovery choice will run here.')
  expect(screen.getByRole('status',{name:'Recovery restart required'}).textContent).toContain(own.name)
  expect(screen.queryByRole('button',{name:'Restore '+own.name})).toBeNull()
  expect(mutations()).toHaveLength(0)
})

it('re-reads a ready receipt on a matching workspace/journal status transition from another window',async()=>{
  let otherPrepared=false
  await ready(request=>response(request,otherPrepared?list({restartRequired:true,restore:prepared(plain) as unknown as RecoveryBackups['restore']}):list())??(()=>{throw new Error('No mutation')})())
  const page=renderRecovery()
  await screen.findByRole('button',{name:'Restore '+plain.name})
  otherPrepared=true
  page.rerender(<RecoveryScreen waiting={{...waiting,restartRequired:true}} refresh={vi.fn(async()=>{})} refreshing={false} problem=""/>)
  await screen.findByText('Quit Solum and open it again to finish the confirmed recovery. No automatic restart or additional recovery choice will run here.')
  expect(screen.getByRole('status',{name:'Recovery restart required'}).textContent).toContain(plain.name)
  expect(screen.queryByRole('button',{name:'Restore '+plain.name})).toBeNull()
  expect(mutations()).toHaveLength(0)
})
