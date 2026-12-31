// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { DEFAULT_SOLUM_SETTINGS } from '../../../packages/core/src/settings/settings'
import { showWorkspace } from './api'
import { resetManagedDaemon } from './daemonConnection'
import { DesktopRoot } from './DesktopRoot'
import known from '../src-tauri/tests/timeline-search-requests.json'

vi.mock('@tauri-apps/api/event',()=>({listen:async()=>()=>{}}))
vi.mock('./App',()=>({default:()=>null}))

type Request={method:string;path:string;body?:string;confirmed?:boolean;workspace?:string}
const invoke=vi.fn(),asked:Request[]=[]
const at=Date.parse('2026-12-01T09:00:00Z'),frame=(id:string,time:number)=>({id,at:time,app:'Safari',title:'Window '+id,text:'',bookmarked:false})
const answer=({path}:Request)=>path==='/api/timeline/context'?{workspaceKey:'fixture',shortcut:'CommandOrControl+Shift+Space',language:'en',homeLocalOnly:false,defaultModel:'claude',identity:{assistantName:'',assistantIcon:'solum'},appearance:DEFAULT_SOLUM_SETTINGS.appearance}
  :path==='/api/home/conversation'?{workspaceKey:'fixture',conversation:null,turns:[],queue:[],draft:{value:'',onDevice:false,attachmentIds:[],attachments:[],revision:0}}
  :path==='/api/home/models'?{workspaceKey:'fixture',defaultModel:'claude',models:[]}
  :path==='/api/mcp/servers'?{servers:[],grants:{}}
  :path.startsWith('/api/timeline/lines')?{lines:[]}
  :path.startsWith('/api/timeline')?{frames:[frame('found',at),frame('newest',at+60_000)],older:false,newer:false}
  :path==='/api/search'?{hits:[{recordId:'found',type:'capture',title:'Window found',at:new Date(at).toISOString(),app:'Safari',excerpt:'회의는 세 시',inText:true,score:1}]}:{}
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
afterEach(()=>{cleanup();resetManagedDaemon();showWorkspace(undefined);vi.unstubAllGlobals();vi.unstubAllEnvs();window.history.replaceState({},'','/')})

/** The test beside `moment_search` in managed_daemon.rs reads the same file and lets it through, and one in server.test.ts sends it to a real solumd. */
it('finds a moment in the window over the other apps, and asks for exactly what that window may have',async()=>{
  render(<DesktopRoot/>)
  await waitFor(()=>expect(document.querySelector('.timeline-title')?.textContent).toBe('Window newest'))
  fireEvent.click(screen.getByRole('button',{name:'Find a moment'}))
  const words=screen.getByRole('searchbox',{name:'Words that were on the screen or were said'})
  fireEvent.change(words,{target:{value:'회의에서'}});fireEvent.submit(words.closest('form')!)
  fireEvent.click(await screen.findByRole('button',{name:/회의는 세 시/}))
  await waitFor(()=>expect(document.querySelector('.timeline-title')?.textContent).toBe('Window found'))
  const searches=asked.filter(({path})=>path.startsWith('/api/search'))
  expect(searches.map(({method,path,body})=>({method,path,body:JSON.parse(body!)}))).toEqual(known.map(({body,...rest})=>({...rest,body:JSON.parse(body)})))
  expect(searches.map(({workspace,confirmed})=>[workspace,!!confirmed])).toEqual([['fixture',false]])
})
