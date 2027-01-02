// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { DEFAULT_SOLUM_SETTINGS } from '../../../packages/core/src/settings/settings'
import { api, showWorkspace } from './api'
import { mockHome } from './homeTestFixture'
import { TimelineConversation } from './components/TimelineConversation'
import { resetManagedDaemon } from './daemonConnection'
import { DesktopRoot } from './DesktopRoot'
import known from '../src-tauri/tests/timeline-search-requests.json'

vi.mock('@tauri-apps/api/event',()=>({listen:async()=>()=>{}}))
vi.mock('./App',()=>({default:()=>null}))

type Request={method:string;path:string;body?:string;confirmed?:boolean;workspace?:string}
const invoke=vi.fn(),asked:Request[]=[]
const at=Date.parse('2026-12-01T09:00:00Z'),frame=(id:string,time:number)=>({id,at:time,app:'Safari',title:'Window '+id,text:'',bookmarked:false})
const answer=({path}:Request)=>path==='/api/timeline/context'?{workspaceKey:'fixture',shortcut:'CommandOrControl+Shift+Space',language:'en',homeLocalOnly:false,defaultModel:'claude',identity:{assistantName:'',assistantIcon:'solum'},appearance:DEFAULT_SOLUM_SETTINGS.appearance,voice:{language:'',elsewhere:false,privateMode:false,speaksHere:false,incognito:false}}
  :path.startsWith('/api/home/conversation')?{workspaceKey:'fixture',conversation:null,turns:[],queue:[],draft:{value:'',onDevice:false,attachmentIds:[],attachments:[],revision:0}}
  :path==='/api/home/models'?{workspaceKey:'fixture',defaultModel:'claude',models:[]}
  :path==='/api/mcp/servers'?{servers:[],grants:{}}
  :path.startsWith('/api/timeline/lines')?{lines:[]}
  :path.startsWith('/api/timeline')?{frames:[frame('found',at),frame('newest',at+60_000)],older:false,newer:false}
  :path==='/api/search/words'?{hits:[{recordId:'found',type:'capture',title:'Window found',at:new Date(at).toISOString(),app:'Safari',excerpt:'회의는 세 시',inText:true,score:1}]}:{}
beforeEach(()=>{
  HTMLDialogElement.prototype.showModal=function(){this.open=true};HTMLDialogElement.prototype.close=function(){this.open=false}
  window.matchMedia=vi.fn(()=>Object.assign(new EventTarget(),{matches:false})) as unknown as typeof window.matchMedia
  vi.stubEnv('DEV',false);vi.stubGlobal('__TAURI_INTERNALS__',{invoke});localStorage.clear();resetManagedDaemon();asked.length=0
  invoke.mockReset();invoke.mockImplementation(async(command:string,args?:{request:Request})=>{
    if(command==='managed_daemon_status')return {state:'ready'}
    if(command!=='managed_daemon_request')return undefined
    asked.push(args!.request);return {status:200,contentType:'application/json',body:JSON.stringify(answer(args!.request))}
  })
  window.history.replaceState({},'','/?timeline=window')
})
afterEach(()=>{cleanup();vi.restoreAllMocks();resetManagedDaemon();showWorkspace(undefined);vi.unstubAllGlobals();vi.unstubAllEnvs();window.history.replaceState({},'','/')})

/** The test beside `moment_search` in managed_daemon.rs reads the same file and lets it through, and one in server.test.ts sends it to a real solumd. */
it('finds a moment in the window over the other apps, and asks for exactly what that window may have',async()=>{
  render(<DesktopRoot/>)
  await waitFor(()=>expect(document.querySelector('.timeline-title')?.textContent).toBe('Window newest'))
  fireEvent.keyDown(screen.getByRole('slider'),{key:'f',ctrlKey:true})
  expect(screen.getByRole('button',{name:'Find a moment'}).getAttribute('aria-pressed')).toBe('true')
  const words=screen.getByRole('textbox',{name:'Message Solum'})
  await waitFor(()=>expect(document.activeElement).toBe(words))
  expect(words.closest('.timeline-dock')).toBeNull()
  fireEvent.change(words,{target:{value:'회의에서'}})
  const hit=await screen.findByRole('option',{name:/회의는 세 시/})
  expect(words.compareDocumentPosition(hit)&Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  fireEvent.keyDown(words,{key:'ArrowDown'})
  expect(hit.getAttribute('aria-selected')).toBe('true')
  fireEvent.keyDown(words,{key:'Enter',keyCode:229})
  expect(document.querySelector('.timeline-title')?.textContent).toBe('Window newest')
  fireEvent.keyDown(words,{key:'Enter'})
  await waitFor(()=>expect(document.querySelector('.timeline-title')?.textContent).toBe('Window found'))
  expect(screen.queryByRole('textbox',{name:'Message Solum'})).toBeNull()
  fireEvent.keyDown(screen.getByRole('slider'),{key:'Escape'})
  await waitFor(()=>expect(document.querySelector('.timeline-title')?.textContent).toBe('Window newest'))
  expect(asked.some(item=>item.path==='/api/home/ask')).toBe(false)
  const searches=asked.filter(({path})=>path.startsWith('/api/search'))
  expect(searches.map(({method,path,body})=>({method,path,body:JSON.parse(body!)}))).toEqual(known.map(({body,...rest})=>({...rest,body:JSON.parse(body)})))
  expect(searches.map(({workspace,confirmed})=>[workspace,!!confirmed])).toEqual([['fixture',false]])
})

it('puts matching captures first in the main window, then opens a selected record without asking',async()=>{
  const home=mockHome('fixture'),openRecord=vi.fn(),go=vi.fn()
  const match={at:new Date(at).toISOString(),excerpt:'Example',inText:true,score:1}
  const find=vi.spyOn(api,'searchWords').mockResolvedValue({hits:[
    {...match,type:'note',recordId:'note',title:'Saved record'},
    {...match,type:'capture',recordId:'capture',title:'Captured moment'}
  ]})
  render(<TimelineConversation nativeOverlay={false} workspaceKey="fixture" beforeClose={{current:undefined}}
    go={go} openRecord={openRecord} onExpandHome={vi.fn()} modelDefault="auto" modelChoices={[]}/>)
  const input=screen.getByRole('textbox',{name:'Message Solum'})
  await waitFor(()=>expect(document.activeElement).toBe(input))
  fireEvent.change(input,{target:{value:'Example'}})
  const results=await screen.findByRole('listbox')
  expect(results.firstElementChild?.textContent).toContain('Captured moment')
  expect(find).toHaveBeenCalledExactlyOnceWith('Example',{},expect.any(AbortSignal))
  fireEvent.keyDown(input,{key:'ArrowDown'})
  fireEvent.keyDown(input,{key:'ArrowDown'})
  fireEvent.keyDown(input,{key:'Enter'})
  await waitFor(()=>expect(openRecord).toHaveBeenCalledExactlyOnceWith('note'))
  expect(home.read().draft.value).toBe('Example')
  expect(go).not.toHaveBeenCalled()
  expect(home.ask).not.toHaveBeenCalled()
})
