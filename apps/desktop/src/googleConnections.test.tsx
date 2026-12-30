// @vitest-environment jsdom
import {act,cleanup,fireEvent,render,screen} from '@testing-library/react'
import {afterEach,beforeEach,expect,it,vi} from 'vitest'
import {api,type GoogleSetup} from './api'
import {GoogleConnections} from './components/GoogleConnections'
const setup:GoogleSetup={configured:true,hasClientSecret:false,services:[{serviceId:'gmail',name:'Gmail',state:'connected',available:['read'],enabledRead:true,readScopes:[]}],accountState:'connected'}
beforeEach(()=>{vi.spyOn(api,'googleStatus').mockResolvedValue({connected:false,accountLabel:null,services:[],picker:{configured:false,pickedCount:0}});vi.spyOn(api,'googleSetup').mockResolvedValue(setup)})
afterEach(()=>{cleanup();vi.restoreAllMocks()})
const click=async(name:string)=>act(async()=>{fireEvent.click(screen.getByRole('button',{name}))})
it('saves an initial client only on explicit request and clears the secret from the UI',async()=>{
  vi.mocked(api.googleSetup).mockResolvedValueOnce({configured:false,hasClientSecret:false,services:[]})
  const save=vi.spyOn(api,'saveInitialGoogleClient').mockResolvedValue(setup)
  render(<GoogleConnections workspaceKey="fixture"/>);await click('Google Workspace')
  fireEvent.change(screen.getByLabelText('Google OAuth client ID'),{target:{value:'fixture.apps.googleusercontent.com'}})
  fireEvent.change(screen.getByLabelText('Google OAuth client secret (optional)'),{target:{value:'synthetic-secret'}})
  expect(save).not.toHaveBeenCalled();await click('Save Google OAuth client')
  expect(save).toHaveBeenCalledExactlyOnceWith('fixture.apps.googleusercontent.com','synthetic-secret');expect(screen.queryByLabelText('Google OAuth client secret (optional)')).toBeNull()
})
it('does not open an untrusted consent URL or disconnect without the separate confirmation',async()=>{
  const connect=vi.spyOn(api,'connectGoogleRead').mockResolvedValue({address:'https://evil.example/o/oauth2/v2/auth',scopes:[],until:'2099-01-01T00:00:00Z'})
  const link=vi.spyOn(api,'openDesktopLink').mockResolvedValue(true),disconnect=vi.spyOn(api,'disconnectGoogle').mockResolvedValue({revoked:false})
  render(<GoogleConnections workspaceKey="fixture"/>);await click('Google Workspace');await click('Request read access')
  expect(connect).toHaveBeenCalledWith('gmail');expect(link).not.toHaveBeenCalled();expect(screen.queryByRole('button',{name:'Open Google consent screen'})).toBeNull()
  await click('Disconnect Google Workspace');expect(disconnect).not.toHaveBeenCalled();await click('Cancel');expect(disconnect).not.toHaveBeenCalled()
  await click('Disconnect Google Workspace');await click('Disconnect');expect(disconnect).toHaveBeenCalledTimes(1);expect(screen.getByText('The local connection was removed; Google did not confirm revocation.')).toBeTruthy()
})
