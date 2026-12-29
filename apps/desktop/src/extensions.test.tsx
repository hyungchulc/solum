// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { Api, ExtensionPreview, ExtensionRequest, ExtensionsState, ShownDraft } from './api'
import { ExtensionsSection } from './components/Extensions'
import { initializeI18n } from './i18n'
import { WorkspaceApi } from './workspace'

const cli = (id:'claude'|'codex'|'antigravity',name:string,here=true) => ({id,name,file:`/home/me/.${id}`,here})
const item:ExtensionsState['items'][number] = {id:'i1',kind:'mcp',name:'docs',title:'Docs',source:{type:'registry',ref:'a/docs',version:'1.4.0'},url:'https://docs.example/mcp',settings:{},secrets:[{name:'Authorization',variable:'DOCS_AUTH',prefix:'Bearer '}],addedAt:'2026-12-01T00:00:00Z',leaving:false,places:[{target:'solum',state:'absent'},{target:'claude',state:'absent',file:'/home/me/.claude'},{target:'codex',state:'ok',file:'/home/me/.codex'}]}
const empty:ExtensionsState = {clis:[cli('claude','Claude Code'),cli('codex','Codex'),cli('antigravity','Antigravity',false)],items:[],found:[],choices:{sync:true,out:[]}}
const preview = (more:Partial<ExtensionPreview>={}):ExtensionPreview => ({action:'install',name:'docs',title:'Docs',url:'https://docs.example/mcp',settings:{},source:draft.source,secrets:item.secrets,hosts:['docs.example'],digest:'d1',changes:[
  {target:'solum',label:'Solum',change:'add',notes:[]},{target:'claude',label:'Claude Code',change:'none',notes:[],problem:{message:'No way.'}},{target:'codex',label:'Codex',change:'add',notes:[],file:'/home/me/.codex',line:7,added:['[mcp_servers.docs]']}],...more})
const draft:ShownDraft = {name:'docs',title:'Docs',source:{type:'registry',ref:'a/docs',version:'1.4.0'},url:'https://docs.example/mcp',settings:[{name:'Authorization',secret:true,required:true,variable:'DOCS_AUTH',prefix:'Bearer '},{name:'X-Region',secret:false,required:false,value:'eu'},{name:'X-Beta',secret:false,required:false}]}
const api = {extensions:vi.fn(),chooseClis:vi.fn(),searchServers:vi.fn(),resolveServer:vi.fn(),previewExtension:vi.fn(),applyExtension:vi.fn(),takeServer:vi.fn(),releaseExtension:vi.fn()}
const chatChanged = vi.fn()
const click = (name:string|RegExp) => act(async()=>{ fireEvent.click(screen.getByRole('button',{name})) })
const write = (label:string|RegExp,value:string) => fireEvent.change(screen.getByLabelText(label),{target:{value}})
const show = async (state=empty) => { api.extensions.mockResolvedValue({state}); render(<WorkspaceApi value={api as unknown as Api}><ExtensionsSection chatChanged={chatChanged}/></WorkspaceApi>); await screen.findByRole('radiogroup',{name:'Extensions'}) }

beforeEach(()=>{ act(()=>initializeI18n().setPreference('en')) })
afterEach(()=>{ cleanup(); vi.resetAllMocks() })

it('finds a server, shows exactly what would change, and writes it only after a yes',async()=>{
  await show()
  fireEvent.click(screen.getByRole('radio',{name:'Add'}))
  api.searchServers.mockResolvedValue({drafts:[draft,{...draft,title:'Old',source:{type:'registry',ref:'a/old'},deprecated:true}]})
  write('Search for a server, or paste one','docs'); await click('Search')
  expect(api.searchServers).toHaveBeenCalledWith('docs'); expect(api.resolveServer).not.toHaveBeenCalled()
  screen.getByText('The registry says that this server should not be used any more.')
  await click('Choose Docs')
  expect(document.activeElement).toBe(screen.getByRole('heading',{name:'Docs'})); await click('Cancel')
  expect(document.activeElement).toBe(screen.getByLabelText('Search for a server, or paste one')); await click('Choose Docs')
  // Only what is needed or has a value is on, and only CLIs that are here can be chosen.
  expect((screen.getByRole('checkbox',{name:'Use X-Beta'}) as HTMLInputElement).checked).toBe(false)
  expect(screen.getAllByRole('checkbox',{checked:true}).map(box=>box.closest('label')!.textContent)).toEqual(['AuthorizationRequired','Secret','X-Region','Solum’s chat','Claude Code','Codex'])
  api.previewExtension.mockResolvedValue({preview:preview()})
  await click('Show what would change')
  const wanted:ExtensionRequest = {action:'install',targets:['solum','claude','codex'],server:{name:'docs',title:'Docs',url:'https://docs.example/mcp',source:draft.source,settings:{'X-Region':'eu'},secrets:item.secrets}}
  expect(api.previewExtension).toHaveBeenLastCalledWith(wanted)
  const heading = await screen.findByRole('heading',{name:'Write Docs into these places?'})
  await waitFor(()=>expect(document.activeElement).toBe(heading))
  // Another one can have the same title.
  screen.getByText('a/docs')
  screen.getByText('No way.'); screen.getByText('+ [mcp_servers.docs]'); screen.getByText('/home/me/.codex, line 7'); screen.getByText(/Set these yourself .*: DOCS_AUTH$/)
  expect(api.applyExtension).not.toHaveBeenCalled()
  expect((screen.getByRole('button',{name:'Write it'}) as HTMLButtonElement).disabled).toBe(true)
  write('Authorization, for Solum’s own chat','tell-nobody')
  // Somebody changed the file: nothing goes on before it was looked at again.
  api.applyExtension.mockRejectedValueOnce(Object.assign(new Error('Stale preview'),{status:409}))
  await click('Write it'); expect(screen.queryByRole('button',{name:'Write it'})).toBeNull()
  api.previewExtension.mockResolvedValue({preview:preview({digest:'d2'})}); await click('Look again')
  api.applyExtension.mockResolvedValue({results:[{target:'solum',label:'Solum',ok:true},{target:'codex',label:'Codex',ok:false,problem:{message:'Disk full'},copy:'/ws/config-copies/b'}],state:{...empty,items:[item]}})
  await click('Write it')
  expect(api.applyExtension).toHaveBeenLastCalledWith(wanted,'d2',{Authorization:'tell-nobody'})
  expect(screen.getByRole('status').textContent).toBe('Done: Solum’s chatCodex: Disk fullHow the files were before/ws/config-copies/b')
  expect(document.activeElement).toBe(screen.getByRole('heading',{name:'Extensions'}))
  expect(chatChanged).toHaveBeenCalledOnce(); screen.getByRole('article',{name:'Docs'})
  expect(document.body.innerHTML).not.toContain('tell-nobody')
})

it('takes an address or a command as it is, and lets the user change all of it',async()=>{
  await show({...empty,choices:{sync:true,out:['codex']}})
  fireEvent.click(screen.getByRole('radio',{name:'Add'}))
  for (const [text,button] of [['https://a.example','Continue'],['@me/x','Continue'],['npm:x','Continue'],['npx -y x','Continue'],['file system','Search'],['notion','Search']]) { write('Search for a server, or paste one',text); screen.getByRole('button',{name:button}) }
  api.resolveServer.mockRejectedValueOnce(new Error('No such package')); write('Search for a server, or paste one','@me/x'); await click('Continue')
  expect(screen.getByRole('alert').textContent).toBe('No such package')
  api.resolveServer.mockResolvedValue({draft:{name:'x',title:'@me/x',source:{type:'npm',ref:'@me/x',version:'1.0.0'},command:'npx -y @me/x@1.0.0 <folder>',settings:[]}}); await click('Continue')
  screen.getByText('Fill in what stands between < > or { } first.')
  expect((screen.getByRole('checkbox',{name:'Codex'}) as HTMLInputElement).checked).toBe(false)
  write('Command that starts it','npx -y @me/x@1.0.0 /tmp'); await click('Add a variable')
  write('Name','X_KEY'); await click('Add a variable'); fireEvent.click(screen.getAllByRole('checkbox',{name:'Secret'})[1]); write('Value','1')
  fireEvent.change(screen.getAllByLabelText('Name')[1],{target:{value:'LEVEL'}})
  api.previewExtension.mockRejectedValueOnce(new Error('That name is taken')); await click('Show what would change')
  // It is still there to be changed.
  expect(screen.getByRole('alert').textContent).toBe('That name is taken')
  expect(api.previewExtension).toHaveBeenLastCalledWith({action:'install',targets:['solum','claude'],server:{name:'x',title:'x',command:'npx -y @me/x@1.0.0 /tmp',source:{type:'command'},settings:{LEVEL:'1'},secrets:[{name:'X_KEY',variable:'X_KEY'}]}})
})

it('says where a server is, what was changed elsewhere, and asks before it does something about it',async()=>{
  const places:typeof item.places = [{target:'solum',state:'absent'},{target:'claude',state:'changed',file:'/home/me/.claude',now:{cli:'claude',name:'docs',url:'https://other.example',settings:{A:'1'},secrets:['Authorization'],more:['disabled']}},{target:'codex',state:'ok',file:'/home/me/.codex'},{target:'antigravity',state:'unfit',problem:{message:'It cannot.'}}]
  await show({...empty,items:[{...item,places}]})
  const card = within(screen.getByRole('article',{name:'Docs'}))
  card.getByText('Claude Code: somebody else has changed the entry in /home/me/.claude.'); expect(card.getByText(/Now it says/).textContent).toBe('Now it says: https://other.example · A=1 · Authorization · disabled')
  card.getByText('Where it is: Codex'); card.getByText('It cannot.')
  api.releaseExtension.mockResolvedValue({state:{...empty,items:[item]}}); await click('Leave Docs in Claude Code as it is')
  expect(api.releaseExtension).toHaveBeenCalledWith('i1','claude')
  // Now it is only missing there.
  api.previewExtension.mockResolvedValue({preview:preview({action:'write',changes:[]})}); await click('Add to Claude Code')
  expect(api.previewExtension).toHaveBeenLastCalledWith({action:'write',id:'i1',targets:['claude']})
  await screen.findByText('There is nothing to do.'); await click('Close')
  expect(document.activeElement).toBe(screen.getByRole('heading',{name:'Extensions'}))
  api.previewExtension.mockResolvedValue({preview:preview({action:'remove',changes:[{target:'codex',label:'Codex',change:'remove',notes:[],file:'/home/me/.codex',line:7,removed:['[mcp_servers.docs]']}]})}); await click('Remove Docs')
  await screen.findByRole('heading',{name:'Take Docs out of these places?'}); screen.getByText('- [mcp_servers.docs]')
  api.applyExtension.mockResolvedValue({results:[{target:'codex',label:'Codex',ok:true,copy:'/ws/config-copies/a'}],state:empty}); await click('Take it out')
  expect(api.applyExtension).toHaveBeenLastCalledWith({action:'remove',id:'i1'},'d1',{}); expect(chatChanged).not.toHaveBeenCalled()
  screen.getByText('Nothing installed yet'); screen.getByText('/ws/config-copies/a')
})

it('offers what the CLIs have, keeps the choices, and looks again when the window comes back',async()=>{
  const found:ExtensionsState['found'] = [{cli:'codex',name:'my.server',url:'https://m.example',settings:{},secrets:[],more:[]},{cli:'codex',name:'odd',command:'x •••',settings:{},secrets:[],more:[],problem:{message:'A secret in it.'}}]
  await show({...empty,found})
  screen.getByText('A secret in it.'); expect(screen.queryByRole('button',{name:'Take odd into Solum'})).toBeNull()
  api.takeServer.mockResolvedValue({id:'i1',state:{...empty,items:[item]}}); await click('Take my.server into Solum')
  expect(api.takeServer).toHaveBeenCalledWith('codex','my.server','my-server')
  api.chooseClis.mockResolvedValueOnce({state:{...empty,choices:{sync:true,out:['codex']}}}); await act(async()=>{ fireEvent.click(screen.getByRole('switch',{name:'Keep Codex in sync'})) })
  expect(api.chooseClis).toHaveBeenLastCalledWith({out:['codex']})
  api.chooseClis.mockResolvedValueOnce({state:{...empty,choices:{sync:false,out:['codex']}}}); await act(async()=>{ fireEvent.click(screen.getByRole('switch',{name:'Keep CLIs in sync with Solum'})) })
  expect((screen.getByRole('switch',{name:'Keep Claude Code in sync'}) as HTMLButtonElement).disabled).toBe(true)
  api.extensions.mockResolvedValue({state:{...empty,items:[item]}}); await act(async()=>{ window.dispatchEvent(new Event('focus')) })
  screen.getByRole('article',{name:'Docs'})
})
