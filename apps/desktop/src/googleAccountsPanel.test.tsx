// @vitest-environment jsdom
import {act,cleanup,fireEvent,render,screen,waitFor} from '@testing-library/react'
import {afterEach,beforeEach,expect,it,vi} from 'vitest'
import {api,apiOf,showWorkspace,type GoogleAccountDto,type GoogleAccountGrantDto,type InboxState} from './api'
import {GoogleAccountsPanel,googleAccountRows} from './components/GoogleAccountsPanel'
import {initializeI18n} from './i18n'
import {openedConnection} from './openedConnection'
const a='acct_11111111111111111111111111111111',b='acct_22222222222222222222222222222222',c='acct_33333333333333333333333333333333'
const scope='https://www.googleapis.com/auth/gmail.readonly'
const account=(id:string,address:string,verified=true):GoogleAccountDto=>({accountId:id,identityVerified:verified,account:{account:address,state:verified?'connected':'configured'},client:{configured:true,hasClientSecret:false},services:[{serviceId:'gmail',name:'Gmail',state:verified?'connected':'configured',available:['read'],scopes:verified?[scope]:[],enabled:{read:verified,write:false,send:false},capabilityScopes:{read:[{scope}]}}]})
const first=account(a,'alice@example.test'),second=account(b,'alex@example.test',false)
const click=async(name:string)=>act(async()=>{fireEvent.click(screen.getByRole('button',{name}))})
const select=(name:string,value:string)=>fireEvent.change(screen.getByLabelText(name),{target:{value}})
beforeEach(()=>{initializeI18n().setPreference('en');vi.spyOn(api,'googleAccounts').mockResolvedValue({accounts:[first,second]})})
afterEach(()=>{cleanup();showWorkspace(undefined);vi.restoreAllMocks();vi.unstubAllGlobals()})

it('selects an explicit account and service; only a separate click opens the validated Google consent address',async()=>{
  const connect=vi.spyOn(api,'connectGoogleAccountRead').mockResolvedValue({account:second,signIn:{address:'https://accounts.google.com/o/oauth2/v2/auth?state=synthetic',scopes:['openid','email',scope],until:'2099-01-01T00:00:00Z'}})
  const link=vi.spyOn(api,'openDesktopLink').mockResolvedValue(true)
  render(<GoogleAccountsPanel workspaceKey="fixture" managed/>)
  expect(api.googleAccounts).not.toHaveBeenCalled();await click('Google Workspace')
  expect(screen.queryByRole('button',{name:'Request read access'})).toBeNull()
  select('Google account',b);select('Google service','gmail')
  expect(screen.queryByText('alex@example.test')).toBeNull();expect(connect).not.toHaveBeenCalled()
  await click('Request read access')
  expect(connect).toHaveBeenCalledExactlyOnceWith(b,'gmail',expect.any(AbortSignal));expect(link).not.toHaveBeenCalled()
  expect(screen.getByText('openid')).toBeTruthy()
  expect(screen.getByLabelText('Google account')).toHaveProperty('disabled',true)
  await click('Open Google consent screen')
  expect(link).toHaveBeenCalledExactlyOnceWith('https://accounts.google.com/o/oauth2/v2/auth?state=synthetic','en')
  expect(screen.getByRole('button',{name:'Open Google consent screen'})).toHaveProperty('disabled',true)
  await click('Close consent instructions');expect(screen.queryByText('Waiting for Google consent')).toBeNull()
})

it('rejects a response for the wrong account, invalid consent origin, or missing reviewed scope',async()=>{
  const connect=vi.spyOn(api,'connectGoogleAccountRead')
    .mockResolvedValueOnce({account:first,signIn:{address:'https://accounts.google.com/o/oauth2/v2/auth',scopes:[scope],until:'2099-01-01T00:00:00Z'}})
    .mockResolvedValueOnce({account:second,signIn:{address:'https://evil.example/o/oauth2/v2/auth',scopes:[scope],until:'2099-01-01T00:00:00Z'}})
    .mockResolvedValueOnce({account:second,signIn:{address:'https://accounts.google.com/o/oauth2/v2/auth',scopes:['email'],until:'2099-01-01T00:00:00Z'}})
  const link=vi.spyOn(api,'openDesktopLink').mockResolvedValue(true)
  render(<GoogleAccountsPanel workspaceKey="fixture" managed/>);await click('Google Workspace');select('Google account',b);select('Google service','gmail')
  for(let i=0;i<3;i++){await click('Request read access');expect(screen.queryByRole('button',{name:'Open Google consent screen'})).toBeNull()}
  expect(connect).toHaveBeenCalledTimes(3);expect(link).not.toHaveBeenCalled()
})

it('adds a new local account explicitly and clears the secret, then requires confirmation to disconnect only the selected instance',async()=>{
  const created=account(c,'other@example.test',false)
  const create=vi.spyOn(api,'createGoogleAccount').mockImplementation(async()=>{vi.mocked(api.googleAccounts).mockResolvedValue({accounts:[first,second,created]});return {account:created}})
  const disconnect=vi.spyOn(api,'disconnectGoogleAccount').mockResolvedValue({account:created,revoked:false})
  render(<GoogleAccountsPanel workspaceKey="fixture" managed/>);await click('Google Workspace');await click('Add account')
  select('Google OAuth client ID','fixture.apps.googleusercontent.com');select('Google OAuth client secret (optional)','synthetic-secret')
  expect(create).not.toHaveBeenCalled();await click('Save Google OAuth client')
  expect(create).toHaveBeenCalledExactlyOnceWith('fixture.apps.googleusercontent.com','synthetic-secret',expect.any(AbortSignal));expect(screen.getByLabelText('Google account')).toHaveProperty('value',c)
  expect(screen.queryByLabelText('Google OAuth client secret (optional)')).toBeNull()
  await click('Disconnect this account');expect(disconnect).not.toHaveBeenCalled();await click('Cancel');expect(disconnect).not.toHaveBeenCalled()
  await click('Disconnect this account');await click('Disconnect')
  expect(disconnect).toHaveBeenCalledExactlyOnceWith(c,expect.any(AbortSignal))
  expect(screen.getByText('Local access was removed; Google did not confirm revocation.')).toBeTruthy()
  select('Google account',a);expect(screen.getByText('alice@example.test')).toBeTruthy()
})

it('cannot display late account data from a prior workspace, and refuses duplicate IDs',async()=>{
  let late!:(value:{accounts:GoogleAccountDto[]})=>void
  vi.mocked(api.googleAccounts).mockImplementationOnce(()=>new Promise(resolve=>late=resolve)).mockResolvedValueOnce({accounts:[second]})
  const {rerender}=render(<GoogleAccountsPanel workspaceKey="old" managed/>)
  await click('Google Workspace');rerender(<GoogleAccountsPanel workspaceKey="new" managed/>)
  await act(async()=>{late({accounts:[first]})})
  expect(screen.queryByDisplayValue(a)).toBeNull();expect(screen.getByLabelText('Google account').querySelector(`option[value="${a}"]`)).toBeNull()
  expect(screen.getByLabelText('Google account').querySelector(`option[value="${b}"]`)).toBeTruthy()
  expect(()=>googleAccountRows({accounts:[first,first]})).toThrow(/Invalid/)
  expect(()=>googleAccountRows({accounts:[{...first,services:[...first.services,...first.services]}]})).toThrow(/Duplicate/)
})

it('never falls back to unmanaged HTTP for owner account management',async()=>{
  vi.mocked(api.googleAccounts).mockRestore();showWorkspace('fixture');const fetch=vi.fn();vi.stubGlobal('fetch',fetch)
  const bound=apiOf('fixture')
  await expect(bound.googleAccounts()).rejects.toThrow('Packaged workspace connection unavailable')
  await expect(bound.createGoogleAccount('id','secret')).rejects.toThrow('Packaged workspace connection unavailable')
  expect(fetch).not.toHaveBeenCalled()
})

const agent='11111111-1111-4111-8111-111111111111',grantId='22222222-2222-4222-8222-222222222222'
const grantRow=(accountId:string,status:'active'|'disabled'|'revoked'='active'):GoogleAccountGrantDto=>({
 id:grantId,accountId,agentId:agent,agentName:'Fixture agent',connectorId:'google',connectorName:'Google Workspace',serviceId:'gmail',serviceName:'Gmail',account:'alice@example.test',
 capabilities:['read'],scopes:[scope],scopesInWords:['Read email'],status,enabled:status==='active',active:status==='active',revoked:status==='revoked',expired:false,createdAt:'2026-12-30T00:00:00Z',updatedAt:'2026-12-30T00:00:00Z',expiresAt:'2099-01-01T00:00:00Z'
})
const roster=()=>({agents:[{id:agent,name:'Fixture agent',token:'active'},{id:'33333333-3333-4333-8333-333333333333',name:'Revoked fixture',token:'revoked'}]}) as unknown as InboxState
it('grants the chosen inbox agent read access on the exact account and service, with explicit confirmation for every grant change',async()=>{
  vi.spyOn(api,'inbox').mockResolvedValue(roster())
  vi.spyOn(api,'googleAccountGrants').mockResolvedValue({grants:[]})
  const grant=vi.spyOn(api,'grantGoogleAccountRead').mockResolvedValue({grant:grantRow(a),grants:[grantRow(a)]})
  const update=vi.spyOn(api,'changeGoogleAccountGrant').mockResolvedValueOnce({changed:true,grants:[grantRow(a,'disabled')]}).mockResolvedValueOnce({changed:true,grants:[grantRow(a)]}).mockResolvedValueOnce({changed:true,grants:[grantRow(a,'revoked')]})
  render(<GoogleAccountsPanel workspaceKey="fixture" managed/>);await click('Google Workspace');select('Google account',a);select('Google service','gmail');await click('Agent permissions')
  expect(api.googleAccountGrants).toHaveBeenCalledWith(a,expect.any(AbortSignal))
  expect(screen.queryByText(/Revoked fixture/)).toBeNull();select('Agent',agent);select('Permission duration','3600000')
  await click('Grant read access');expect(grant).not.toHaveBeenCalled();await click('Confirm read access')
  expect(grant).toHaveBeenCalledExactlyOnceWith(a,{agentId:agent,serviceId:'gmail',scopes:[scope],ttlMs:3600000},expect.any(AbortSignal))
  await click('Disable');expect(update).not.toHaveBeenCalled();await click('Confirm permission change: Disable')
  expect(update).toHaveBeenNthCalledWith(1,a,grantId,'disable',expect.any(AbortSignal))
  await click('Enable');await click('Confirm permission change: Enable')
  await click('Revoke');await click('Confirm permission change: Revoke')
  expect(update).toHaveBeenNthCalledWith(2,a,grantId,'enable',expect.any(AbortSignal));expect(update).toHaveBeenNthCalledWith(3,a,grantId,'revoke',expect.any(AbortSignal))
  expect(screen.getByText('Revoked',{exact:true})).toBeTruthy();expect(screen.queryByRole('button',{name:'Enable'})).toBeNull()
})
it('does not display or mutate a grant from a different account',async()=>{
  vi.spyOn(api,'inbox').mockResolvedValue(roster());vi.spyOn(api,'googleAccountGrants').mockResolvedValue({grants:[grantRow(b)]})
  const grant=vi.spyOn(api,'grantGoogleAccountRead'),update=vi.spyOn(api,'changeGoogleAccountGrant')
  render(<GoogleAccountsPanel workspaceKey="fixture" managed/>);await click('Google Workspace');select('Google account',a);select('Google service','gmail');await click('Agent permissions')
  expect(screen.getByText('Agent permissions could not be loaded.')).toBeTruthy();expect(screen.queryByRole('button',{name:'Revoke'})).toBeNull()
  expect(api.inbox).not.toHaveBeenCalled();expect(screen.getByLabelText('Agent')).toHaveProperty('disabled',true);expect(screen.getByRole('button',{name:'Grant read access'})).toHaveProperty('disabled',true)
  expect(grant).not.toHaveBeenCalled();expect(update).not.toHaveBeenCalled()
})

it('opens with the account that a notice is about',async()=>{
  openedConnection.set({source:'google',account:b})
  render(<GoogleAccountsPanel workspaceKey="fixture" managed/>)
  await waitFor(()=>expect(screen.getByLabelText('Google account')).toHaveProperty('value',b))
  expect(openedConnection.get()).toBeUndefined()
})

it('lets Home look in one service of one account, off until then and with what may go to a model beside it',async()=>{
  const having=(home:boolean)=>({...first,services:first.services.map(service=>({...service,home}))})
  vi.mocked(api.googleAccounts).mockResolvedValue({accounts:[having(false),second]})
  const change=vi.spyOn(api,'letHomeLookInGoogle').mockImplementation(async()=>{vi.mocked(api.googleAccounts).mockResolvedValue({accounts:[having(true),second]});return {account:having(true)}})
  render(<GoogleAccountsPanel workspaceKey="fixture" managed/>);await click('Google Workspace')
  select('Google account',a);expect(screen.queryByRole('switch')).toBeNull();select('Google service','gmail')
  const home=()=>screen.getByRole('switch',{name:'Let Home look here'})
  expect(home().getAttribute('aria-checked')).toBe('false')
  screen.getByText(/may then get mails of this account.*Google gets the words/)
  await act(async()=>{fireEvent.click(home())})
  expect(change).toHaveBeenCalledExactlyOnceWith(a,'gmail',true,expect.any(AbortSignal));expect(home().getAttribute('aria-checked')).toBe('true')
})

it('chooses files for the account that is shown, once its Google Drive can be read, and only on the page of Google',async()=>{
  const file='https://www.googleapis.com/auth/drive.file'
  const drive=(row:GoogleAccountDto,scopes:string[]):GoogleAccountDto=>({...row,services:row.services.map(service=>({...service,serviceId:'drive',name:'Google Drive',scopes,capabilityScopes:{...service.capabilityScopes,read:[{scope:file}]}}))}) as GoogleAccountDto
  vi.mocked(api.googleAccounts).mockResolvedValue({accounts:[drive(first,[file]),drive(second,[])]})
  const files=vi.spyOn(api,'googleDriveFiles').mockResolvedValue({files:[],count:0,max:200}),link=vi.spyOn(api,'openDesktopLink').mockResolvedValue(true)
  const address=(origin:string,scope:string)=>`${origin}/o/oauth2/v2/auth?trigger_onepick=true&scope=${encodeURIComponent(scope)}`,until='2099-01-01T00:00:00Z'
  const good={accountId:a,address:address('https://accounts.google.com',file),until}
  const pick=vi.spyOn(api,'pickInGoogleDrive').mockResolvedValueOnce({...good,accountId:b}).mockResolvedValueOnce({...good,address:address('https://evil.example',file)}).mockResolvedValueOnce({...good,address:address('https://accounts.google.com',file+' openid')}).mockResolvedValue(good)
  render(<GoogleAccountsPanel workspaceKey="fixture" managed/>);await click('Google Workspace')
  select('Google account',b);select('Google service','drive');expect(screen.queryByRole('button',{name:'Choose files in Google Drive'})).toBeNull()
  select('Google account',a);await act(async()=>select('Google service','drive'))
  expect(files).toHaveBeenCalledExactlyOnceWith(a,expect.any(AbortSignal))
  for(let n=0;n<3;n++){await click('Choose files in Google Drive');screen.getByText('The page of Google could not be opened. Try again.')}
  expect(link).not.toHaveBeenCalled()
  await click('Choose files in Google Drive')
  expect(pick).toHaveBeenLastCalledWith(a,expect.any(AbortSignal));expect(link).toHaveBeenCalledExactlyOnceWith(good.address,'en')
  screen.getByText('Choose the files in the browser. They appear here afterwards.')
})
