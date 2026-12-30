// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { Api, AppPluginInfo, AppPluginPreview, PluginView } from './api'
import { AppPluginsSection, PluginWindow } from './components/AppPlugins'
import { initializeI18n } from './i18n'
import { WorkspaceApi } from './workspace'

const contributes = {commands:[{id:'next',title:'Next entry'}],panels:[{id:'list',title:'Books'}],jobs:[{id:'daily',title:'Morning entry',every:'day' as const,at:'08:00'}]}
const plugin:AppPluginInfo = {id:'reading-list',name:'Reading list',version:'1.0.0',description:'Keeps a list.',contributes,dir:'/plugins/reading',enabled:true,unread:false,gaps:['network'],permissions:[{name:'records.search',allowed:true},{name:'records.create',allowed:false}],jobs:[{id:'daily',title:'Morning entry',schedule:'0 8 * * *',on:true}]}
const preview = {apiVersion:1,id:'reading-list',name:'Reading list',version:'1.0.0',description:'Keeps a list.',entry:'index.mjs',contributes,permissions:['records.search','jobs.run'],dir:'/plugins/reading',digest:'d1',look:'l1',gaps:['network'],files:[{path:'index.mjs',size:2048}]} as AppPluginPreview
const api = {appPlugins:vi.fn(),previewAppPlugin:vi.fn(),addAppPlugin:vi.fn(),switchAppPlugin:vi.fn(),allowAppPlugin:vi.fn(),removeAppPlugin:vi.fn(),openPluginPanel:vi.fn()}
const refresh = vi.fn(async()=>{})
const click = (name:string|RegExp) => act(async()=>{ fireEvent.click(screen.getByRole('button',{name})) })
const flip = (name:string) => act(async()=>{ fireEvent.click(screen.getByRole('switch',{name})) })
const show = async (plugins:AppPluginInfo[]=[plugin],safeMode=false) => {
  api.appPlugins.mockResolvedValue({plugins,safeMode})
  await act(async()=>{ render(<WorkspaceApi value={api as unknown as Api}><AppPluginsSection refresh={refresh}/></WorkspaceApi>) })
}
beforeEach(()=>{
  for (const mock of [...Object.values(api),refresh]) mock.mockReset()
  HTMLDialogElement.prototype.showModal = function () { this.open = true }; HTMLDialogElement.prototype.close = function () { this.open = false }
  act(()=>initializeI18n().setPreference('en'))
})
afterEach(cleanup)

it('says what a plugin is and may do before it is added, and adds exactly that',async()=>{
  await show([])
  api.previewAppPlugin.mockRejectedValueOnce(new Error('No such folder'))
  const field = () => screen.getByLabelText('Plugin folder') as HTMLInputElement
  fireEvent.change(field(),{target:{value:' /plugins/reading '}}); await click('Look at it')
  screen.getByText('No such folder'); expect(field().value).toBe(' /plugins/reading ')
  api.previewAppPlugin.mockResolvedValueOnce({preview}); await click('Look at it')
  expect(api.previewAppPlugin).toHaveBeenLastCalledWith('/plugins/reading')
  const card = within(screen.getByRole('article',{name:'Add Reading list?'}))
  card.getByText('In the command palette: Next entry'); card.getByText('Panels: Books'); card.getByText('By itself: Morning entry (Every day at 8:00 AM)'); card.getByText('Run by itself'); card.getByText('Find records'); card.getByText(/Nothing keeps it from the network/); card.getByText('2.0 KB'); card.getByText('d1')
  expect(card.queryByText('Make records')).toBeNull(); expect(document.activeElement?.textContent).toBe('Add Reading list?')
  expect(api.addAppPlugin).not.toHaveBeenCalled()
  api.addAppPlugin.mockRejectedValueOnce(new Error('It has changed')); await click('Add and switch on')
  card.getByText('It has changed'); expect(refresh).not.toHaveBeenCalled()
  api.addAppPlugin.mockResolvedValueOnce({plugin}); await click('Add and switch on')
  expect(api.addAppPlugin).toHaveBeenLastCalledWith(preview); expect(refresh).toHaveBeenCalledOnce()
  screen.getByRole('article',{name:'Reading list'}); expect(field().value).toBe('')
})

it('says before the yes, and before it is switched on again, what this Node.js does not keep it from, and only that',async()=>{
  await show([{...plugin,enabled:false}])
  const network = /Nothing keeps it from the network/, card = () => within(screen.getByRole('article',{name:'Reading list'}))
  card().getByText(network)
  api.switchAppPlugin.mockResolvedValueOnce({plugin}); await flip('Use the plugin Reading list'); expect(card().queryByText(network)).toBeNull()
  cleanup(); await show([{...plugin,enabled:false,gaps:[]}])
  expect(screen.queryByText(network)).toBeNull(); card().getByText(/also keeps it from the network/)
  api.previewAppPlugin.mockResolvedValueOnce({preview:{...preview,name:'Other',gaps:[]}})
  fireEvent.change(screen.getByLabelText('Plugin folder'),{target:{value:'/plugins/reading'}}); await click('Look at it')
  const yes = within(screen.getByRole('article',{name:'Add Other?'}))
  yes.getByText(/also keeps it from the network/); yes.getByText(/That does not hold a program that is made to get out/); expect(yes.queryByText(network)).toBeNull()
})

it('switches a plugin and its permissions, and removes it after a question',async()=>{
  await show()
  const card = within(screen.getByRole('article',{name:'Reading list'}))
  api.allowAppPlugin.mockResolvedValueOnce({plugin:{...plugin,permissions:[{name:'records.search',allowed:false},plugin.permissions[1]!]}})
  await flip('Reading list: Find records'); expect(api.allowAppPlugin).toHaveBeenCalledExactlyOnceWith('reading-list','records.search',false)
  expect(card.getByRole('switch',{name:'Reading list: Find records'}).getAttribute('aria-checked')).toBe('false')
  api.switchAppPlugin.mockResolvedValueOnce({plugin:{...plugin,enabled:false}}); await flip('Use the plugin Reading list')
  card.getByText('Off'); expect(card.queryByRole('button',{name:'Open Books'})).toBeNull()
  await click('Remove Reading list'); expect(api.removeAppPlugin).not.toHaveBeenCalled(); card.getByText(/the records that it has made stay/)
  api.removeAppPlugin.mockResolvedValueOnce({removed:true}); await click('Remove'); expect(screen.queryByRole('article',{name:'Reading list'})).toBeNull()
})

it('asks for another look when the files have changed, and says why, in the language of the app',async()=>{
  act(()=>initializeI18n().setPreference('ko'))
  await show([{...plugin,enabled:false,unread:true,note:{at:'2026-12-01T00:00:00Z',error:'x',text:{key:'The files of this plugin have changed, so it is off. Look at it again before you switch it on.'}}}])
  screen.getByText('플러그인 파일이 바뀌어서 껐습니다. 켜기 전에 다시 살펴보세요.')
  expect(screen.queryByRole('switch',{name:/플러그인 사용/})).toBeNull()
  api.previewAppPlugin.mockResolvedValueOnce({preview}); await click('다시 살펴보기'); expect(api.previewAppPlugin).toHaveBeenCalledWith('/plugins/reading')
  screen.getByRole('article',{name:'Reading list을(를) 추가할까요?'})
})

it('says of each job when it runs, and why it failed, in the language of the app while that is known',async()=>{
  const failed = {...plugin.jobs[0]!,lastRunAt:'2026-12-01T00:00:00Z',lastStatus:'error' as const,lastSummary:'Reading list ended by itself (3). No tea'}
  await show([{...plugin,jobs:[failed,{...plugin.jobs[0]!,id:'other',title:'Evening entry',on:false}]}])
  const list = within(screen.getByRole('list',{name:'Run by itself'}))
  list.getByText(/Every day at 8:00 AM · Last run: /); list.getByText(/Every day at 8:00 AM · Off · No runs yet/)
  expect(list.getByRole('alert').textContent).toBe('Last run failed. Reading list ended by itself (3). No tea')
  cleanup(); act(()=>initializeI18n().setPreference('ko'))
  await show([{...plugin,jobs:[failed],note:{at:'2026-12-01T00:00:00Z',error:failed.lastSummary,text:{key:'{name} ended by itself ({code}). {reason}',params:{name:'Reading list',code:'3',reason:'No tea'}}}}])
  expect(screen.getByRole('alert').textContent!.trim()).toBe('최근 실행에 실패했습니다.'); expect(screen.queryByText(/ended by itself/)).toBeNull()
})

it('offers no panel in safe mode',async()=>{
  await show([plugin],true)
  screen.getByText('Solum is in safe mode, so no plugin runs.'); expect(screen.queryByRole('button',{name:'Open Books'})).toBeNull()
})

const window_ = async (view:PluginView) => {
  api.openPluginPanel.mockResolvedValueOnce({view})
  await act(async()=>{ render(<WorkspaceApi value={api as unknown as Api}><PluginWindow plugin={plugin} show={{panel:'list'}} refresh={refresh} close={()=>{}}/></WorkspaceApi>) })
}

it('draws every block itself, as text, and sends what is in a form',async()=>{
  await window_({blocks:[
    {type:'text',text:'<img src=x onerror=alert(1)>'},{type:'text',text:'Head',style:'heading'},{type:'list',items:[{title:'One',detail:'First'}]},{type:'table',columns:['A','B'],rows:[['a',1]]},
    {type:'form',id:'add',submit:'Send',fields:[{name:'t',label:'Title',type:'text',value:'Dune',required:true},{name:'n',label:'Pages',type:'number'},{name:'m',label:'More',type:'number',value:3},{name:'d',label:'Day',type:'date'},{name:'c',label:'Sure',type:'checkbox'},{name:'o',label:'Kind',type:'choice',options:[{value:'x',label:'X'}]},{name:'l',label:'Long',type:'multiline'}]},
    {type:'button',id:'clear',label:'Clear'}]})
  screen.getByText('<img src=x onerror=alert(1)>'); expect(document.querySelector('img')).toBeNull()
  screen.getByRole('heading',{name:'Head'}); screen.getByText('First'); screen.getByRole('columnheader',{name:'B'}); screen.getByText('From the plugin Reading list. Write no passwords here.')
  fireEvent.change(screen.getByLabelText('Title'),{target:{value:'Emma'}}); fireEvent.click(screen.getByLabelText('Sure')); fireEvent.change(screen.getByLabelText('Kind'),{target:{value:'x'}})
  // It fails, and what was written is still there.
  api.openPluginPanel.mockRejectedValueOnce(new Error('Reading list: No tea')); await click('Send')
  expect(api.openPluginPanel).toHaveBeenLastCalledWith('reading-list','list',{id:'add',values:{t:'Emma',m:3,d:'',c:true,o:'x',l:''}})
  screen.getByText('Reading list: No tea'); expect((screen.getByLabelText('Title') as HTMLInputElement).value).toBe('Emma'); expect(refresh).not.toHaveBeenCalled()
  api.openPluginPanel.mockResolvedValueOnce({view:{blocks:[{type:'text',text:'Gone'},{type:'button',id:'clear',label:'Clear again'}]}}); await click('Clear')
  expect(document.activeElement).toBe(screen.getByRole('button',{name:'Clear again'}))
  expect(api.openPluginPanel).toHaveBeenLastCalledWith('reading-list','list',{id:'clear',values:{}}); screen.getByText('Gone'); expect(screen.queryByLabelText('Title')).toBeNull(); expect(refresh).toHaveBeenCalledOnce()
})
