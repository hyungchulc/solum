// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { DEFAULT_SOLUM_SETTINGS } from '../../../packages/core/src/settings/settings'
import { showWorkspace } from './api'
import { resetManagedDaemon } from './daemonConnection'
import { DesktopRoot } from './DesktopRoot'
import overlay from '../src-tauri/tests/overlay-requests.json'

vi.mock('@tauri-apps/api/event',()=>({listen:async()=>()=>{}}))
vi.mock('./App',()=>({default:()=>null}))

const invoke=vi.fn()
type Request={method:string;path:string;body?:unknown;confirmed?:boolean;workspace?:string}
/** What the window of Timeline and Quick Ask asks for. The test beside `timeline_request` in managed_daemon.rs reads the same file and lets
 * all of it through, so a request that is new here has to be allowed there too. Without that, the packaged app refuses it. */
const known:Request[]=overlay.map(({body,...rest})=>({...rest,...(body!==undefined&&{body:JSON.parse(body)})}))
const TURN='12345678-1234-4234-8234-123456789abc'
/** The same request with other words, ids and times. */
const shape=({method,path,body,confirmed}:Request)=>JSON.stringify([method,path.replace(/[0-9a-f]{8}-[0-9a-f-]{27}/g,'ID').replace(/([?&]\w+)=[^&]*/g,'$1'),!!confirmed,body===undefined?null:Object.keys(body as object).sort()])
const allowed=new Set(known.map(shape))

let home:Record<string,any>,asked:Request[],refused:string[]
const json=(body:unknown)=>({status:200,contentType:'application/json',body:JSON.stringify(body)})
const models=[{id:'claude',name:'Claude',kind:'cli',available:true,note:'',efforts:['low','high']}]
const tools=[{id:'mail',name:'Mail',enabled:true,check:{ok:true},tools:[{name:'find',mode:'ask',readOnly:true}]}]
function answer({path,method,body}:Request):unknown {
  const sent=body as Record<string,any>
  if(path==='/api/timeline/context')return {workspaceKey:'fixture',shortcut:'CommandOrControl+Shift+Space',language:'en',homeLocalOnly:false,defaultModel:'claude',identity:{assistantName:'',assistantIcon:'solum'},appearance:DEFAULT_SOLUM_SETTINGS.appearance}
  if(path==='/api/home/conversation')return home
  if(path==='/api/home/models')return {workspaceKey:'fixture',defaultModel:'claude',models}
  if(path==='/api/mcp/servers')return {servers:tools,grants:{chat:'grant-of-the-chat',meeting:'other'}}
  if(path.startsWith('/api/timeline'))return {frames:[],older:false,newer:false}
  if(path==='/api/home/draft'){home={...home,draft:{...home.draft,...sent,modelId:sent.modelId??undefined,effort:sent.effort??undefined,privateMode:sent.privateMode||undefined,attachments:[],revision:sent.expectedRevision+1}};return {draft:home.draft}}
  if(path==='/api/home/private-mode'){home={...home,privateMode:sent.on?'conversation':undefined};return {privateMode:sent.on}}
  if(path==='/api/private-mode/try')return {text:sent.text,counts:{}}
  if(path==='/api/home/ask'&&method==='POST'){
    home={...home,conversation:{id:'c'},turns:[{createdAt:new Date().toISOString(),message:sent.message,reply:'Oat milk.',modelUsed:'claude',context:[],files:[],
      tools:[{server:'solum',tool:'save_note',outcome:'done',savedNote:{recordId:TURN,title:'Oat milk',receiptId:TURN}}]}],draft:{...home.draft,value:'',privateMode:undefined,revision:home.draft.revision+1}}
    return {}
  }
  return {}
}
beforeEach(()=>{
  HTMLDialogElement.prototype.showModal=function(){this.open=true};HTMLDialogElement.prototype.close=function(){this.open=false}
  window.matchMedia=vi.fn(()=>Object.assign(new EventTarget(),{matches:false})) as unknown as typeof window.matchMedia
  vi.stubEnv('DEV',false);vi.stubGlobal('__TAURI_INTERNALS__',{invoke});localStorage.clear();resetManagedDaemon()
  home={workspaceKey:'fixture',conversation:null,turns:[],queue:[],draft:{value:'',onDevice:false,attachmentIds:[],attachments:[],revision:0}};asked=[];refused=[]
  invoke.mockReset();invoke.mockImplementation(async(command:string,args?:{request:Request&{body?:string}})=>{
    if(command==='managed_daemon_status')return {state:'ready'}
    if(command!=='managed_daemon_request')return undefined
    const {body,...rest}=args!.request,request={...rest,...(body!==undefined&&{body:JSON.parse(body)})}
    // As in managed_daemon.rs.
    if(!allowed.has(shape(request))){refused.push(shape(request));throw 'This window may not ask for that.'}
    asked.push(request);return json(answer(request))
  })
})
afterEach(()=>{cleanup();resetManagedDaemon();showWorkspace(undefined);vi.unstubAllGlobals();vi.unstubAllEnvs();window.history.replaceState({},'','/')})
const closed=()=>invoke.mock.calls.some(([command])=>command==='close_timeline_overlay')
const field=()=>screen.findByLabelText('Message Solum').then(async found=>{await waitFor(()=>expect((found as HTMLTextAreaElement).disabled).toBe(false));return found as HTMLTextAreaElement})

it.each([['Quick Ask','/?timeline=window&quickAsk=1'],['Timeline','/?timeline=window']])('asks in %s of the packaged app, in private mode too, only for what that window may have',async(_name,url)=>{
  window.history.replaceState({},'',url);render(<DesktopRoot/>)
  const words=await field()
  await waitFor(()=>expect(asked.some(({path})=>path==='/api/mcp/servers')).toBe(true))
  fireEvent.click(await screen.findByRole('button',{name:'Private mode for this message'}))
  fireEvent.change(words,{target:{value:'What did I want to buy?'}})
  fireEvent.click(await screen.findByRole('button',{name:'Show what would be sent'}))
  await screen.findByText(/would go out as it is/)
  fireEvent.click(screen.getByRole('button',{name:'Keep it on for this conversation'}))
  fireEvent.click(await screen.findByRole('button',{name:'Switch it off for this conversation'}))
  fireEvent.click(await screen.findByRole('button',{name:'Private mode for this message'}))
  await waitFor(()=>expect(home.draft).toMatchObject({value:'What did I want to buy?',privateMode:true}))
  fireEvent.click(screen.getByRole('button',{name:'Ask'}))
  await screen.findByText('Saved as a note.')
  expect(asked.find(({path})=>path==='/api/home/ask')?.body).toMatchObject({message:'What did I want to buy?',privateMode:true,web:'claude',tools:'claude',toolsGrant:'grant-of-the-chat'})
  expect(closed()).toBe(false)
  // What became of a saved note is for the main window. This one shows its name, and stays open.
  expect([...new Set(refused)]).toEqual([shape({method:'GET',path:`/api/records/${TURN}/saved-note?receipt=${TURN}`})]);expect(screen.getByRole('group',{name:'Saved note'}).textContent).toBe('Oat milk')
})
