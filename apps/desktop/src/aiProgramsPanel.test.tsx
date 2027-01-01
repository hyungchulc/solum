// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { api, type Bootstrap, type OnboardingConnections } from './api'
import { AiProgramsPanel } from './components/AiProgramsPanel'

type Cli = OnboardingConnections['clis'][number]
const cli = (id: string, name: string, options: Partial<Cli> = {}): Cli => ({
  id, name, command:id, installed:false, runnable:false, signedIn:null, note:'', ...options,
})
const installer = { product:'Codex', maker:'OpenAI', page:'https://example.org/codex', signIn:true, from:'example.org' }
const models: Bootstrap['models'] = [
  {id:'auto',name:'Auto',kind:'builtin',available:true,note:''},
  {id:'solum-local',name:'Solum Local',kind:'builtin',available:true,note:''},
  {id:'ollama/example',name:'Example (Ollama)',kind:'local',available:true,note:''},
]
const inventory = (clis: Cli[]) => ({ connections: {
  clis, agents:[], inboxOpen:false, signInChecked:false, ollama:{installed:false,running:false,modelCount:0,note:''},
} })
afterEach(() => {cleanup();vi.restoreAllMocks()})

it('offers the installer the device supports, then a separate sign-in and a check for only that program', async () => {
  const missing = cli('codex','Codex',{install:installer})
  const installed = {...missing,installed:true,runnable:true,signedIn:false}
  const read = vi.spyOn(api,'onboardingSignIn').mockResolvedValue(inventory([missing]))
  vi.spyOn(api,'installState').mockResolvedValue({install:null})
  const install = vi.spyOn(api,'installAi').mockImplementation(async () => {
    read.mockResolvedValue(inventory([installed]))
    return {install:{id:'codex',run:'first',step:'installed',installed:true}}
  })
  const login = vi.spyOn(api,'signInAi').mockImplementation(async () => {
    read.mockResolvedValue(inventory([{...installed,signedIn:true}]))
    return {install:{id:'codex',run:'second',step:'done',installed:true}}
  })
  const check = vi.spyOn(api,'signIn').mockResolvedValue({signedIn:false,note:'Run codex login.'})
  const passive = vi.spyOn(api,'onboarding')
  const versions = vi.spyOn(api,'programs').mockResolvedValue([])
  const refresh = vi.fn(async () => {})
  const data = {workspaceKey:'inventory-install',models}
  const first = render(<AiProgramsPanel data={data} refresh={refresh} showLocalInventory/>)
  expect(await screen.findByRole('button',{name:'Install Codex'})).toBeTruthy()
  expect(screen.getByText('Not installed')).toBeTruthy()
  expect(screen.getByText('Example (Ollama)')).toBeTruthy()
  expect(screen.queryByText('Auto')).toBeNull()
  expect(screen.queryByText('Solum Local')).toBeNull()
  first.unmount()
  render(<AiProgramsPanel data={{...data,models:[...models]}} refresh={refresh} showLocalInventory/>)
  fireEvent.click(await screen.findByRole('button',{name:'Install Codex'}))
  expect(await screen.findByRole('button',{name:'Sign in to Codex'})).toBeTruthy()
  expect(login).not.toHaveBeenCalled()
  expect(install).toHaveBeenCalledExactlyOnceWith('codex')
  expect(read).toHaveBeenCalledTimes(2)
  fireEvent.click(screen.getByRole('button',{name:'Check sign-in'}))
  await screen.findByText('Not signed in')
  expect(check).toHaveBeenCalledExactlyOnceWith('codex')
  fireEvent.click(screen.getByRole('button',{name:'Sign in to Codex'}))
  await screen.findByText('Signed in')
  expect(screen.queryByRole('button',{name:'Sign in to Codex'})).toBeNull()
  expect(login).toHaveBeenCalledExactlyOnceWith('codex',undefined)
  expect(passive).not.toHaveBeenCalled()
  expect(versions).not.toHaveBeenCalled()
  fireEvent.click(screen.getByText('Which program answers'))
  await waitFor(() => expect(versions).toHaveBeenCalledOnce())
})

it('uses the maker’s page on an unsupported device and keeps other sign-ins separate and retryable', async () => {
  const other = cli('grok','Grok CLI',{install:{product:'Grok CLI',maker:'xAI',page:'https://example.org/grok'}})
  const unknown = cli('cursor-agent','cursor-agent',{installed:true})
  const installed = cli('codex','Codex',{installed:true,runnable:true,signedIn:true,install:installer})
  vi.spyOn(api,'onboardingSignIn').mockResolvedValue(inventory([other,unknown,installed]))
  vi.spyOn(api,'onboarding').mockResolvedValue(inventory([other,unknown,installed]))
  vi.spyOn(api,'installState').mockResolvedValue({install:null})
  const check = vi.spyOn(api,'signIn').mockRejectedValueOnce(Error('Status timed out')).mockResolvedValue({signedIn:null,note:'Status unknown.'})
  const install = vi.spyOn(api,'installAi'), login = vi.spyOn(api,'signInAi')
  render(<AiProgramsPanel data={{workspaceKey:'inventory-page',models:[]}}/>)
  const row = within(await screen.findByRole('listitem',{name:'Grok CLI'}))
  expect(row.getByRole('link',{name:'Get Grok CLI'}).getAttribute('href')).toBe(other.install!.page)
  expect(row.queryByRole('button')).toBeNull()
  const unresolved = within(screen.getByRole('listitem',{name:'cursor-agent'}))
  fireEvent.click(unresolved.getByRole('button',{name:'Check compatibility and sign-in'}))
  expect((await unresolved.findByRole('alert')).textContent).toBe('Status timed out')
  fireEvent.click(unresolved.getByRole('button',{name:'Check compatibility and sign-in'}))
  await unresolved.findByText('Status unknown.')
  expect(within(screen.getByRole('listitem',{name:'Codex'})).getByText('Signed in')).toBeTruthy()
  expect(check.mock.calls).toEqual([['cursor-agent'],['cursor-agent']])
  expect(screen.queryByText('Cursor CLI')).toBeNull()
  expect(install).not.toHaveBeenCalled()
  expect(login).not.toHaveBeenCalled()
})

it('updates the identified program and its supported sign-in action after a compatibility check', async () => {
  const unknown = cli('cursor-agent','cursor-agent',{installed:true})
  const build = {...unknown,name:'Grok Build',runnable:true,install:{product:'Grok Build',maker:'xAI',page:'https://example.org/build',signIn:true}}
  vi.spyOn(api,'onboardingSignIn').mockResolvedValue(inventory([unknown]))
  const read = vi.spyOn(api,'onboarding').mockResolvedValue(inventory([build]))
  vi.spyOn(api,'installState').mockResolvedValue({install:null})
  vi.spyOn(api,'signIn').mockResolvedValue({signedIn:false,note:'',compatibility:'compatible'})
  const login = vi.spyOn(api,'signInAi')
  render(<AiProgramsPanel data={{workspaceKey:'inventory-identity',models:[]}}/>)
  fireEvent.click(await screen.findByRole('button',{name:'Check compatibility and sign-in'}))
  const row = within(await screen.findByRole('listitem',{name:'Grok Build'}))
  expect(row.getByRole('button',{name:'Sign in to Grok Build'})).toBeTruthy()
  expect(row.getByText('Not signed in')).toBeTruthy()
  expect(read).toHaveBeenCalledTimes(1)
  expect(login).not.toHaveBeenCalled()
})

it('keeps install completion separate from a sign-in newly available on the installed program', async () => {
  const missing = cli('grok','Grok CLI',{install:{product:'Grok CLI',maker:'xAI',page:'https://example.org/grok',from:'example.org'}})
  const installed = {...missing,installed:true,runnable:true,signedIn:false,install:{...missing.install!,signIn:true}}
  const read = vi.spyOn(api,'onboardingSignIn').mockResolvedValue(inventory([missing]))
  vi.spyOn(api,'installState').mockResolvedValue({install:null})
  vi.spyOn(api,'installAi').mockImplementation(async () => {
    read.mockResolvedValue(inventory([installed]))
    return {install:{id:'grok',run:'grok-install',step:'done',installed:true}}
  })
  const login = vi.spyOn(api,'signInAi')
  render(<AiProgramsPanel data={{workspaceKey:'inventory-install-only',models:[]}}/>)
  fireEvent.click(await screen.findByRole('button',{name:'Install Grok CLI'}))
  await screen.findByRole('button',{name:'Sign in to Grok CLI'})
  expect(screen.getByText('Grok CLI is installed.')).toBeTruthy()
  expect(screen.queryByText('Signed in')).toBeNull()
  expect(login).not.toHaveBeenCalled()
})

it('keeps separate actions and sign-in status for commands bearing the same product name', async () => {
  const programs = ['grok', 'cursor-agent'].map(id => cli(id,'Grok Build',{
    installed:true,runnable:true,signedIn:id==='grok',install:{product:'Grok Build',maker:'xAI',page:'https://example.org/build',signIn:true},
  }))
  vi.spyOn(api,'onboardingSignIn').mockResolvedValue(inventory(programs))
  vi.spyOn(api,'installState').mockResolvedValue({install:null})
  const login = vi.spyOn(api,'signInAi').mockResolvedValue({install:{id:'cursor-agent',run:'login',step:'sign_in',installed:true}})
  vi.spyOn(api,'stopInstall').mockResolvedValue({install:null})
  render(<AiProgramsPanel data={{workspaceKey:'inventory-commands',models:[]}}/>)
  const first = within(await screen.findByRole('listitem',{name:'Grok Build (grok)'}))
  const second = within(screen.getByRole('listitem',{name:'Grok Build (cursor-agent)'}))
  expect(first.getByText('Signed in')).toBeTruthy()
  expect(second.getByText('Not signed in')).toBeTruthy()
  fireEvent.click(second.getByRole('button',{name:'Sign in to Grok Build'}))
  await waitFor(() => expect(login).toHaveBeenCalledExactlyOnceWith('cursor-agent',undefined))
})

it('checks installed programs once when opened, keeps signed-in rows quiet and does not launch a login', async () => {
  const row = cli('codex','Codex',{installed:true,runnable:true,install:installer})
  let release!: (value: ReturnType<typeof inventory>) => void
  const read = vi.spyOn(api,'onboardingSignIn').mockImplementation(() => new Promise(resolve => {release=resolve}))
  vi.spyOn(api,'installState').mockResolvedValue({install:null})
  const login = vi.spyOn(api,'signInAi'), install = vi.spyOn(api,'installAi')
  const refresh = vi.fn(async () => {})
  const data = {workspaceKey:'inventory-checked',models:[{id:'codex',name:'Codex',kind:'cli' as const,command:'codex',available:true,note:''}]}
  const view = render(<AiProgramsPanel data={data} refresh={refresh}/>)
  expect(screen.queryByRole('button',{name:'Sign in to Codex'})).toBeNull()
  release(inventory([{...row,signedIn:true}]))
  await screen.findByText('Signed in')
  view.rerender(<AiProgramsPanel data={{...data,models:[...data.models]}} refresh={refresh}/>)
  expect(refresh).toHaveBeenCalledOnce()
  expect(read).toHaveBeenCalledOnce()
  expect(screen.queryByRole('button',{name:'Sign in to Codex'})).toBeNull()
  expect(login).not.toHaveBeenCalled()
  expect(install).not.toHaveBeenCalled()
})

it('does not turn an inconclusive probe into a logout and drops a stale manual check after a fresh scan', async () => {
  const row=cli('codex','Codex',{installed:true,runnable:true,install:installer})
  vi.spyOn(api,'onboardingSignIn').mockResolvedValueOnce(inventory([row])).mockResolvedValue(inventory([{...row,signedIn:true}]))
  vi.spyOn(api,'installState').mockResolvedValue({install:null})
  let release!: () => void
  vi.spyOn(api,'signIn').mockImplementation(() => new Promise(resolve => {release=()=>resolve({signedIn:false,note:'stale'})}))
  render(<AiProgramsPanel data={{workspaceKey:'inventory-retry',models:[]}}/>)
  await screen.findByText('Unknown')
  expect(screen.queryByRole('button',{name:'Sign in to Codex'})).toBeNull()
  fireEvent.click(screen.getByRole('button',{name:'Check sign-in'}))
  fireEvent.click(screen.getByRole('button',{name:'Check again'}))
  release()
  await screen.findByText('Signed in')
  expect(screen.queryByText('Not signed in')).toBeNull()
})
