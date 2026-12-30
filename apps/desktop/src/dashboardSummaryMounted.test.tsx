// @vitest-environment jsdom
import {act,cleanup,fireEvent,render,screen,waitFor,within} from '@testing-library/react'
import {afterEach,beforeEach,expect,it,vi} from 'vitest'
import {HomeView} from './components/HomeView'
import {apiOf,showWorkspace,type Bootstrap} from './api'
import {WorkspaceApi} from './workspace'
import {mockHome} from './homeTestFixture'
import {initializeI18n} from './i18n'
import {DEFAULT_SOLUM_SETTINGS} from '../../../packages/core/src/settings/settings'

const fixture = (key:string)=>({workspaceKey:key,workspaceDir:'/synthetic',settings:DEFAULT_SOLUM_SETTINGS,models:[{id:'auto',name:'Auto',kind:'builtin',available:true,note:''}],evaluatedDashboards:[],records:[],savedViews:[],memoryStatuses:[]} as unknown as Bootstrap)
const payload = {generatedAt:'2026-12-30T04:00:00Z',forestProposals:{available:true,pending:3,approved:2,rejected:1},modelSuggestions:{available:false},connections:{available:true,connectedServices:7,activeGrants:8,google:{available:true,connected:true,readGrantedCount:8,totalBuiltServices:10,attentionCount:1,pickerConfigured:true,pickedCount:3}},cliPermissions:{available:false},layouts:{available:false},taskRouting:{available:false},teamRbac:{available:false}}
const props = {refresh:async()=>{},picked:'',defaultModel:'auto',selectModel:()=>{}}
let inspector:HTMLElement
beforeEach(()=>{act(()=>initializeI18n().setPreference('en'));inspector=document.createElement('aside');document.body.append(inspector);showWorkspace('workspace-a');mockHome('workspace-a')})
afterEach(()=>{cleanup();inspector.remove();showWorkspace(undefined);vi.restoreAllMocks();vi.unstubAllGlobals();act(()=>initializeI18n().setPreference('en'))})
function view(visible=true,open=true,key='workspace-a'){
 return <WorkspaceApi value={apiOf(key)}><HomeView {...props} data={fixture(key)} visible={visible} inspector={inspector} inspectorOpen={open}/></WorkspaceApi>
}
function sendFixture(){
 const send=vi.fn(async (url:string,_init:RequestInit)=>new Response(JSON.stringify(url==='/api/dashboard/summary'?payload:{servers:[],grants:{}})))
 vi.stubGlobal('fetch',send);return send
}
const calls=(send:ReturnType<typeof sendFixture>)=>send.mock.calls.filter(([url])=>url==='/api/dashboard/summary')

it('opens the actual Home dashboard summary on demand, scopes the request and shows safe counts',async()=>{
 const send=sendFixture();render(view());expect(calls(send)).toHaveLength(0)
 fireEvent.click(within(inspector).getByText('Workspace summary'))
 const region=await screen.findByRole('region',{name:'Dashboard summary'})
 await within(region).findByText('Memory Forest proposals')
 expect(within(region).getByText('3')).toBeTruthy()
 expect(within(region).queryByText('7')).toBeNull() // unverified connector evidence is not exposed here
 expect(calls(send)).toHaveLength(1)
 expect(calls(send)[0][1].headers).toEqual({'X-Solum-Workspace':'workspace-a'})
 fireEvent.click(within(region).getByRole('button',{name:'Refresh'}))
 await waitFor(()=>expect(calls(send)).toHaveLength(2))
})

it('does not load a hidden dashboard; closing the inspector makes the one summary available through the narrow Home disclosure',async()=>{
 const send=sendFixture(),page=render(view(false,true));expect(inspector.textContent).not.toContain('Workspace summary');expect(calls(send)).toHaveLength(0)
 page.rerender(view(true,false));expect(calls(send)).toHaveLength(0)
 expect(inspector.textContent).not.toContain('Workspace summary')
 fireEvent.click(screen.getByText('Live Dashboard'))
 fireEvent.click(await screen.findByText('Workspace summary'))
 await screen.findByText('Memory Forest proposals');expect(calls(send)).toHaveLength(1)
 page.rerender(view(false,false));await waitFor(()=>expect(screen.queryByRole('region',{name:'Dashboard summary'})).toBeNull())
})

it('aborts the bound read while leaving Home and never keeps a previous-workspace summary',async()=>{
 let signal:AbortSignal|undefined,settle!:(value:Response)=>void
 const send=vi.fn((url:string,init:RequestInit)=>{
  if(url==='/api/dashboard/summary'){signal=init.signal as AbortSignal;return new Promise<Response>(resolve=>{settle=resolve})}
  return Promise.resolve(new Response(JSON.stringify({servers:[],grants:{}})))
 });vi.stubGlobal('fetch',send)
 const page=render(view());fireEvent.click(within(inspector).getByText('Workspace summary'))
 await waitFor(()=>expect(signal).toBeDefined());expect(signal?.aborted).toBe(false)
 page.rerender(view(false));await waitFor(()=>expect(signal?.aborted).toBe(true))
 await act(async()=>settle(new Response(JSON.stringify(payload))))
 expect(screen.queryByRole('region',{name:'Dashboard summary'})).toBeNull()
 showWorkspace('workspace-b');mockHome('workspace-b')
 page.rerender(view(true,true,'workspace-b'))
 expect(screen.queryByRole('region',{name:'Dashboard summary'})).toBeNull()
 expect(calls(send)).toHaveLength(1)
});

it.each([['ko','작업 공간 요약','대시보드 요약','메모리 포레스트 제안'],['ja','ワークスペースの概要','ダッシュボード概要','Memory Forest の提案']] as const)('mounts localized summary in %s without English fallback',async(locale,button,heading,label)=>{
 act(()=>initializeI18n().setPreference(locale))
 sendFixture();render(view());fireEvent.click(within(inspector).getByText(button))
 const region=await screen.findByRole('region',{name:heading});await within(region).findByText(label)
 expect(within(region).queryByText('Memory Forest proposals')).toBeNull()
});

it('keeps the chosen dashboard when switching between inspector and narrow Home',()=>{
 sendFixture()
 const data={...fixture('workspace-a'),evaluatedDashboards:['a','b'].map((id,index)=>({dashboard:{id,title:index===0?'First board':'Second board',description:'Synthetic dashboard',widgets:[],createdAt:'2026-12-30T00:00:00Z',updatedAt:'2026-12-30T00:00:00Z'},widgets:[],evaluatedAt:'2026-12-30T00:00:00Z'})) as Bootstrap['evaluatedDashboards']}
 const page=(open:boolean)=><WorkspaceApi value={apiOf('workspace-a')}><HomeView {...props} data={data} visible inspector={inspector} inspectorOpen={open}/></WorkspaceApi>
 const shown=render(page(true));const select=within(inspector).getByRole('combobox',{name:'Live dashboard'}) as HTMLSelectElement
 select.focus();fireEvent.change(select,{target:{value:'b'}})
 expect(document.activeElement).toBe(select)
 expect((within(inspector).getByRole('combobox',{name:'Live dashboard'}) as HTMLSelectElement).value).toBe('b')
 shown.rerender(page(false));fireEvent.click(screen.getByText('Live Dashboard'))
 expect((screen.getByRole('combobox',{name:'Live dashboard'}) as HTMLSelectElement).value).toBe('b')
 shown.rerender(page(true));expect((within(inspector).getByRole('combobox',{name:'Live dashboard'}) as HTMLSelectElement).value).toBe('b')
});
