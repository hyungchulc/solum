// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { ProgramView } from '../../../packages/core/src/models/programs'
import { apiOf, showWorkspace, type Api, type DoctorReport } from './api'
import { DoctorPanel } from './components/DoctorPanel'
import { ModelPrograms } from './components/ModelPrograms'
import { initializeI18n } from './i18n'
import { WorkspaceApi } from './workspace'

const brew = '/opt/homebrew/bin/codex', own = '/Users/me/.local/bin/codex'
const codex = (more:Partial<ProgramView>={}):ProgramView => ({command:'codex',meant:'codex',choice:true,found:[
  {path:brew,shown:brew,version:'0.150.0',is:'codex',used:true},{path:own,shown:'~/.local/bin/codex',version:'0.163.0',is:'codex',used:false}],...more})
const agent = (is:ProgramView['found'][number]['is'],version:string|null):ProgramView => ({command:'cursor-agent',meant:'cursor',choice:false,found:[{path:'/x/cursor-agent',shown:'/x/cursor-agent',version,is,used:true}]})
const api = {programs:vi.fn(),chooseProgram:vi.fn(),doctor:vi.fn()}, changed = vi.fn()
const show = (unnamed=false) => act(async()=>{ render(<WorkspaceApi value={api as unknown as Api}><ModelPrograms changed={changed} unnamed={unnamed}/></WorkspaceApi>) })
const choice = () => screen.getByRole<HTMLSelectElement>('combobox',{name:'Which Codex Solum uses'})

beforeEach(()=>act(()=>initializeI18n().setPreference('en')))
afterEach(()=>{ cleanup();vi.clearAllMocks() })

it('shows version and place of both programs, and uses the one that is chosen',async()=>{
  api.programs.mockResolvedValue([codex()])
  await show()
  screen.getByText(`Codex 0.150.0 · ${brew}`)
  screen.getByText('Another one is at ~/.local/bin/codex: Codex 0.163.0')
  expect(choice().value).toBe('')
  expect(changed).not.toHaveBeenCalled()
  api.chooseProgram.mockResolvedValue([codex({chosen:own,found:codex().found.map(one=>({...one,used:!one.used}))})])
  await act(async()=>{ fireEvent.change(choice(),{target:{value:own}}) })
  expect(api.chooseProgram).toHaveBeenLastCalledWith('codex',own)
  expect(changed).toHaveBeenCalledOnce()
  screen.getByText('Codex 0.163.0 · ~/.local/bin/codex')
  await act(async()=>{ fireEvent.change(choice(),{target:{value:''}}) })
  expect(api.chooseProgram).toHaveBeenLastCalledWith('codex',null)
})

it('says that the chosen one is gone, and leaves the next choice to the user',async()=>{
  api.programs.mockResolvedValue([codex({chosen:own,gone:'~/.local/bin/codex',found:[{...codex().found[0]!,used:false}]})])
  await show()
  expect(screen.getByRole('status').textContent).toBe('The one that you chose is gone: ~/.local/bin/codex. Solum takes no other one by itself, so nothing answers here until you choose.')
  expect(choice().value).toBe('gone')
  api.chooseProgram.mockRejectedValue(new Error('Not now.'))
  await act(async()=>{ fireEvent.change(choice(),{target:{value:brew}}) })
  expect(screen.getByRole('alert').textContent).toBe('Not now.')
  expect(choice().value).toBe('gone')
})

it.each([['cursor','2026.10.21-3f7a9c1','Cursor CLI','Cursor CLI 2026.10.21-3f7a9c1'],['grok','2.0.7','Grok Build','Grok Build 2.0.7'],['unknown',null,'cursor-agent','Unknown program version not known']] as const)('calls a cursor-agent that is %s by its own name, and offers no choice',async(is,version,name,line)=>{
  api.programs.mockResolvedValue([agent(is,version)])
  await show(true)
  screen.getByText(name,{selector:'label'})
  screen.getByText(`${line} · /x/cursor-agent`)
  expect(screen.queryByRole('combobox')).toBeNull()
  // The list of models gets its name from this look.
  expect(changed).toHaveBeenCalledOnce()
})

it('shows them in the setup check too',async()=>{
  const report:DoctorReport = {version:1,checks:[{id:'cli.codex',status:'pass',message:'CLI reported a signed-in account.'},{id:'cli.cursor-agent',status:'warn',message:'CLI is unavailable or not supported. Install a supported CLI if you intend to use it.'}]}
  api.doctor.mockResolvedValue({report,programs:[codex(),agent('grok','2.0.7')]})
  render(<WorkspaceApi value={api as unknown as Api}><DoctorPanel/></WorkspaceApi>)
  await act(async()=>{ fireEvent.click(screen.getByRole('button',{name:'Check setup'})) })
  screen.getByText(`Codex 0.150.0 · ${brew}`)
  screen.getByText('Another one is at ~/.local/bin/codex: Codex 0.163.0')
  screen.getByText('CLI: Grok Build')
})

it('sends the header for requests that start programs',async()=>{
  const send = vi.fn(async()=>new Response(JSON.stringify({programs:[]})));vi.stubGlobal('fetch',send)
  try { showWorkspace('key');await apiOf('key').programs();await apiOf('key').chooseProgram('codex',null) } finally { vi.unstubAllGlobals() }
  expect(send).toHaveBeenNthCalledWith(1,'/api/programs',expect.objectContaining({method:'GET',headers:expect.objectContaining({'X-Solum-Request':'1'})}))
  expect(send).toHaveBeenNthCalledWith(2,'/api/programs/codex',expect.objectContaining({method:'PUT',body:'{"path":null}',headers:expect.objectContaining({'X-Solum-Request':'1'})}))
})
