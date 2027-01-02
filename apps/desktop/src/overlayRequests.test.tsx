// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { DEFAULT_SOLUM_SETTINGS } from '../../../packages/core/src/settings/settings'
import { apiOf, showWorkspace } from './api'
import { resetManagedDaemon } from './daemonConnection'
import { timelineGeneration } from './timelinePresentation'
import { DesktopRoot } from './DesktopRoot'
import words from '../src-tauri/tests/timeline-search-requests.json'
import overlay from '../src-tauri/tests/overlay-requests.json'

const listeners = vi.hoisted(() => new Map<string, (event: {payload:number}) => void>())
vi.mock('@tauri-apps/api/event', () => ({
  listen: async (name:string, handler:(event:{payload:number})=>void) => {
    listeners.set(name, handler)
    return () => { if (listeners.get(name) === handler) listeners.delete(name) }
  },
}))
vi.mock('./App',()=>({default:()=>null}))

const invoke=vi.fn()
type Request={method:string;path:string;body?:unknown;confirmed?:boolean;workspace?:string}
/** What the window of Timeline and Quick Ask asks for. The test beside `timeline_request` in managed_daemon.rs reads the same file and lets
 * all of it through, so a request that is new here has to be allowed there too. Without that, the packaged app refuses it. */
const known:Request[]=[...overlay,...words].map(({body,...rest})=>({...rest,...(body!==undefined&&{body:JSON.parse(body)})}))
const TURN='12345678-1234-4234-8234-123456789abc'
const RECEIPT={id:TURN,name:'Receipt.pdf',mimeType:'application/pdf',kind:'file',sizeBytes:4,relativePath:'uploads/'+TURN,uploadedAt:'2027-01-02T01:30:00.000Z'}
/** The same request with other words, ids and times. */
const shape=({method,path,body,confirmed}:Request)=>JSON.stringify([method,path.replace(/[0-9a-f]{8}-[0-9a-f-]{27}/g,'ID').replace(/([?&]\w+)=[^&]*/g,'$1'),!!confirmed,body===undefined?null:Object.keys(body as object).sort()])
const allowed=new Set(known.map(shape))

let home:Record<string,any>,asked:Request[],refused:string[]
const json=(body:unknown)=>({status:200,contentType:'application/json',body:JSON.stringify(body)})
const models=[{id:'claude',name:'Claude',kind:'cli',available:true,note:'',efforts:['low','high']}]
const tools=[{id:'mail',name:'Mail',enabled:true,check:{ok:true},tools:[{name:'find',mode:'ask',readOnly:true}]}]
function answer({path,method,body}:Request):unknown {
  const sent=body as Record<string,any>
  if(path==='/api/timeline/context')return {workspaceKey:'fixture',shortcut:'CommandOrControl+Shift+Space',language:'en',homeLocalOnly:false,defaultModel:'claude',identity:{assistantName:'',assistantIcon:'solum'},appearance:DEFAULT_SOLUM_SETTINGS.appearance,voice:{language:'',elsewhere:false,privateMode:false,speaksHere:false,incognito:false,sendOnRelease:false}}
  if(path==='/api/capture/freeze')return {freeze:{state:'frozen',id:TURN,at:'2027-01-02T01:30:00.000Z',app:'Browser',title:'A page',picture:'/9j/AAAA'}}
  if(path==='/api/home/moment')return {attachment:{id:'text',name:'A page.txt',kind:'file'},picture:{id:'part',name:'A page.jpg',kind:'image'},whole:{id:'whole',name:'A page (whole).jpg',kind:'image'}}
  if(path.startsWith('/api/home/live'))return {turn:TURN,at:Number(new URLSearchParams(path.split('?')[1]).get('after'))+1,partial:'It is the lens',ended:!home.active}
  if(path==='/api/home/cancel'){home={...home,active:{...home.active,phase:'interrupted',end:'stopped'}};return {}}
  if(path==='/api/home/ask'&&sent.message==='What is marked here?'){
    home={...home,conversation:{id:'c'},active:{id:TURN,message:sent.message,onDevice:false,phase:'running',startedAt:new Date().toISOString(),modelId:'claude'},draft:{...home.draft,value:'',attachmentIds:[],revision:home.draft.revision+1}}
    return {}
  }
  if(path==='/api/speech/language')return {}
  if(path==='/api/speech')return {lines:[],gaps:0}
  if(path.split('?')[0]==='/api/home/conversation')return home
  if(path==='/api/search/words')return {hits:[]}
  if(path==='/api/home/models')return {workspaceKey:'fixture',defaultModel:'claude',models}
  if(path==='/api/mcp/servers')return {servers:tools,grants:{chat:'grant-of-the-chat',meeting:'other'}}
  if(path.startsWith('/api/timeline'))return {frames:[],older:false,newer:false}
  if(path==='/api/home/draft'){home={...home,draft:{...home.draft,...sent,modelId:sent.modelId??undefined,effort:sent.effort??undefined,privateMode:sent.privateMode||undefined,attachments:sent.attachmentIds?.includes(RECEIPT.id)?[RECEIPT]:[],revision:sent.expectedRevision+1}};return {draft:home.draft}}
  if(path==='/api/upload')return {attachment:{...RECEIPT,name:sent.name}}
  if(path.startsWith('/api/upload/pieces'))return {id:TURN}
  if(path.endsWith('/reading'))return {kind:'sound',why:'empty'}
  if(path.endsWith('/text'))return {kind:'sound',text:'Milk 2.40'}
  if(path.endsWith('/image'))return {dataUrl:'data:image/jpeg;base64,/9j/'}
  if(path==='/api/home/private-mode'){home={...home,privateMode:sent.on?'conversation':undefined};return {privateMode:sent.on}}
  if(path.startsWith('/api/capture'))return {capture:{supported:false,state:'off',permission:'unknown'}}
  if(path==='/api/private-mode/try')return {text:sent.text,counts:{}}
  if(path.includes('/saved-note'))return {state:method==='POST'?'trash':'new',title:'Oat milk'}
  if(path.includes('/changes/'))return {state:method==='POST'?'undone':'current',title:'Call Ana',made:'edit',before:{status:'todo'},after:{status:'done'}}
  if(path.startsWith('/api/harness/versions'))return {versions:[{id:7,scope:'all',text:'Answer in one line.',savedAt:new Date().toISOString()}]}
  if(path.startsWith('/api/home/calls/')){home={...home,active:undefined};return {}}
  if(path==='/api/home/ask'&&sent.message==='Tell Ana'){
    home={...home,conversation:{id:'c'},active:{id:TURN,message:sent.message,onDevice:false,phase:'waiting',startedAt:new Date().toISOString(),modelId:'claude',
      waiting:{id:TURN,server:{id:'mail',name:'Mail'},tool:'send',readOnly:false,input:{to:'ana@example.invalid'},to:['ana@example.invalid']}},draft:{...home.draft,value:'',revision:home.draft.revision+1}}
    return {}
  }
  if(path==='/api/home/ask'&&sent.message==='I have called Ana'){
    home={...home,conversation:{id:'c'},turns:[{id:41,createdAt:new Date().toISOString(),message:sent.message,reply:'Done.',modelUsed:'claude',context:[],files:[],rules:[7,12],
      tools:[{server:'Solum',tool:'finish_task',outcome:'done',change:{recordId:TURN,receiptId:TURN,title:'Call Ana',made:'edit',type:'task'}}]}],draft:{...home.draft,value:'',revision:home.draft.revision+1}}
    return {}
  }
  if(path==='/api/home/ask'&&method==='POST'){
    home={...home,conversation:{id:'c'},turns:[{id:41,createdAt:new Date().toISOString(),message:sent.message,reply:'Oat milk.',modelUsed:'claude',context:[],files:[],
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
afterEach(()=>{cleanup();vi.restoreAllMocks();listeners.clear();resetManagedDaemon();showWorkspace(undefined);vi.unstubAllGlobals();vi.unstubAllEnvs();window.history.replaceState({},'','/')})
const closed=()=>invoke.mock.calls.some(([command])=>command==='close_timeline_overlay')
const field=()=>screen.findByLabelText('Message Solum').then(async found=>{await waitFor(()=>expect((found as HTMLTextAreaElement).disabled).toBe(false));return found as HTMLTextAreaElement})

it.each([['Quick Ask','/?timeline=window&quickAsk=1'],['Timeline','/?timeline=window']])('asks in %s of the packaged app, in private mode too, only for what that window may have',async(_name,url)=>{
  window.history.replaceState({},'',url);render(<DesktopRoot/>)
  // The conversation lies over the picture when it is wanted; Quick Ask opens with it.
  if(_name==='Timeline')fireEvent.click(await screen.findByRole('button',{name:'Find a moment'}))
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
  // As on Home, a note that the answer has saved can be taken back right here.
  fireEvent.click(await within(screen.getByRole('group',{name:'Saved note'})).findByRole('button',{name:'Undo: Oat milk'}))
  await screen.findByText('It is in the trash.')
  // Only the end of the conversation, and from its first turn that is here on once there is one.
  await waitFor(()=>expect(asked.some(({path})=>path==='/api/home/conversation?last=50&from=41')).toBe(true),{timeout:4000})
  expect(asked.find(({path})=>path.startsWith('/api/home/conversation'))?.path).toBe('/api/home/conversation?last=50')
  expect(asked.filter(({path})=>path.endsWith('/saved-note/undo'))).toEqual([expect.objectContaining({method:'POST',workspace:'fixture',body:{receipt:TURN}})])
  expect(refused).toEqual([]);expect(closed()).toBe(false)
})
const ask=async(words:string)=>{
  window.history.replaceState({},'','/?timeline=window&quickAsk=1');render(<DesktopRoot/>)
  fireEvent.change(await field(),{target:{value:words}})
  await waitFor(()=>expect(home.draft.value).toBe(words))
  fireEvent.click(screen.getByRole('button',{name:'Ask'}))
}
it('takes back a change of a record in Quick Ask, and shows the rules of the answer',async()=>{
  await ask('I have called Ana')
  fireEvent.click(await screen.findByRole('button',{name:'Undo: Call Ana'}))
  await screen.findByText('Undone. It is as it was before.')
  const rules=screen.getByText('Your rules in this answer (2)').closest('details')!
  rules.open=true;fireEvent(rules,new Event('toggle'))
  await screen.findByText('Answer in one line.')
  expect(refused).toEqual([]);expect(closed()).toBe(false)
})
it('attaches a file in Quick Ask, shows what was read in it and reads it again',async()=>{
  window.history.replaceState({},'','/?timeline=window&quickAsk=1');const {container}=render(<DesktopRoot/>);await field()
  fireEvent.change(container.querySelector('input[type=file]')!,{target:{files:[new File(['%PDF'],'Receipt.pdf',{type:'application/pdf'})]}})
  const chip=await screen.findByRole('button',{name:'Receipt.pdf'})
  fireEvent.click(await screen.findByText('Nobody speaks in it.',{exact:false}).then(()=>chip))
  await screen.findByText('Milk 2.40')
  fireEvent.change(screen.getByLabelText('Spoken language'),{target:{value:'ko-KR'}})
  await waitFor(()=>expect(asked.some(({method,path})=>method==='POST'&&path.endsWith('/reading'))).toBe(true))
  const look=apiOf('fixture');await look.attachedPicture(TURN,new AbortController().signal);await look.readFileAgain(TURN)
  fireEvent.click(screen.getByRole('button',{name:'Remove Receipt.pdf'}))
  await waitFor(()=>expect(asked.at(-1)).toMatchObject({path:'/api/home/draft',body:{attachmentIds:[]}}))
  expect(asked.filter(({path})=>/upload|attachments/.test(path)).map(({method,path,body})=>[method,path.replace('/api/attachments/'+TURN,'')].concat(body?[JSON.stringify(body)]:[]))).toEqual(expect.arrayContaining([
    ['POST','/api/upload','{"name":"Receipt.pdf","mimeType":"application/pdf","kind":"file","contentBase64":"JVBERg=="}'],['GET','/reading'],['GET','/text'],['POST','/reading','{"language":"ko-KR"}'],['GET','/image'],['POST','/reading','{}'],['DELETE','/reading']]))
  expect(refused).toEqual([]);expect(closed()).toBe(false)
})
it('sends a file that is larger than a request in pieces from Quick Ask, and keeps nothing of one that does not come whole',async()=>{
  window.history.replaceState({},'','/?timeline=window&quickAsk=1');const {container}=render(<DesktopRoot/>);await field()
  const film=Object.defineProperty(new File(['frames'],'Trip.mov',{type:'video/quicktime'}),'size',{value:80_000_000}),pick=()=>fireEvent.change(container.querySelector('input[type=file]')!,{target:{files:[film]}})
  const sent=()=>asked.filter(({path})=>path.startsWith('/api/upload')).map(({method,path,body})=>[method,path.replace(TURN,'ID'),(body as {offset?:number}|undefined)?.offset].filter(part=>part!==undefined))
  pick();await screen.findByRole('button',{name:'Trip.mov'})
  expect(sent()).toEqual([['POST','/api/upload/pieces'],...Array.from({length:10},(_,index)=>['POST','/api/upload/pieces/ID',index*8_388_608]),['POST','/api/upload']])
  expect(asked.find(({path})=>path==='/api/upload')?.body).toEqual({name:'Trip.mov',mimeType:'video/quicktime',kind:'file',pieces:TURN})
  asked=[];const normal=invoke.getMockImplementation()!
  invoke.mockImplementation(async(command,args)=>{const reply=await normal(command,args);return (args?.request?.body??'').includes('"offset":16777216')?{status:507,contentType:'application/json',body:JSON.stringify({error:'Not enough space.'})}:reply})
  pick();await screen.findByText(/Not enough space/)
  await waitFor(()=>expect(sent().at(-1)).toEqual(['DELETE','/api/upload/pieces/ID']));expect(sent()).toHaveLength(5)
  expect(refused).toEqual([])
})
it.each([['Always to ana@example.invalid','recipients'],['Always, to anybody','any']])('takes “%s” for a tool in Quick Ask',async(button,covers)=>{
  await ask('Tell Ana')
  fireEvent.click(await screen.findByRole('button',{name:'Always allow this tool…'}))
  fireEvent.click(await screen.findByRole('button',{name:button}))
  await waitFor(()=>expect(asked.find(({path})=>path==='/api/home/calls/'+TURN)?.body).toEqual({approved:true,always:true,warned:true,covers}))
  expect(refused).toEqual([]);expect(closed()).toBe(false)
})

it('draws the rail of the Timeline from a light overview and with the icons of the apps, which that window may ask for', async () => {
  vi.spyOn(navigator, 'platform', 'get').mockReturnValue('MacIntel')
  const capture = {id:'newest', at:Date.parse('2027-01-02T01:30:00Z'), app:'Invented', bundleId:'example.invented'}
  const overview = {captures:[{...capture, id:'older', at:capture.at-280_000, app:'Other', bundleId:'example.other'}, capture], older:false, newer:false}
  const normal = invoke.getMockImplementation()!
  invoke.mockImplementation(async (command, args) => {
    const path = args?.request?.path?.split('?')[0]
    const reply = path === '/api/timeline' ? {frames:[{...capture, title:'A page', text:'', bookmarked:false}], older:true, newer:false} : path === '/api/timeline/overview' ? overview : undefined
    const usual = await normal(command, args)
    return reply ? json(reply) : usual
  })
  window.history.replaceState({}, '', '/?timeline=window')
  render(<DesktopRoot/>)
  const rail = await screen.findByRole('slider', {name:'Captured moments'})
  await waitFor(() => expect([...rail.querySelectorAll('[data-app-mark]')].map(mark => mark.getAttribute('data-app-mark'))).toEqual(['Other', 'Invented']))
  await waitFor(() => expect(invoke.mock.calls.filter(([command]) => command === 'app_icon').map(([, args]) => args).sort((a, b) => a.bundleId < b.bundleId ? -1 : 1)).toEqual([{bundleId:'example.invented'}, {bundleId:'example.other'}]))
  expect(asked.filter(({path}) => path.startsWith('/api/timeline/overview'))).toHaveLength(1)
  expect(refused).toEqual([]); expect(closed()).toBe(false)
})

const lifecycle = (event: 'open' | 'park' | 'failed', detail: unknown) =>
  act(() => { window.dispatchEvent(new CustomEvent('solum:timeline-' + event, {detail})) })

it('parks the reader without requests or old pixels and binds a fresh opening to its workspace', async () => {
  window.history.replaceState({}, '', '/?timeline=window&generation=1')
  const normal = invoke.getMockImplementation()!
  const image = (letter: string) => 'data:image/png;base64,' + btoa(letter)
  let resolve!: (reply: ReturnType<typeof json>) => void
  let visible = 'A'
  invoke.mockImplementation(async (command, args) => {
    if (command === 'managed_daemon_request') {
      const {path} = args.request
      expect(args.opening).toBe(timelineGeneration())
      if (path === '/api/timeline/context') return json({...answer(args.request) as object, workspaceKey: visible})
      if (path.split('?')[0] === '/api/timeline') return json({frames: [
        {id:'same', at:0, title:'Picture ' + visible, picture:'p', app:'Example', text:'OCR', bookmarked:false},
      ], older:false, newer:false})
      if (path === '/api/timeline/picture/p') {
        if (visible === 'B') return new Promise(done => { resolve = done })
        return json({dataUrl:image(visible)})
      }
    }
    return normal(command, args)
  })
  const {container} = render(<DesktopRoot/>)
  const shown = () => container.querySelector('figure img')?.getAttribute('src')
  await waitFor(() => expect(shown()).toBe(image('A')))
  await waitFor(() => expect(invoke).toHaveBeenCalledWith('ready_timeline_overlay', expect.objectContaining({opening:1}), undefined))
  lifecycle('park', {opening:1})
  expect(shown()).toBeUndefined()
  expect(screen.queryByText('Picture A')).toBeNull()
  expect(timelineGeneration()).toBeUndefined()
  vi.useFakeTimers()
  const count = invoke.mock.calls.length
  try {
    await act(async () => vi.advanceTimersByTimeAsync(12_000))
    expect(invoke).toHaveBeenCalledTimes(count)
  } finally { vi.useRealTimers() }
  visible = 'B'
  lifecycle('open', 'timeline=window&generation=2&top=35')
  await waitFor(() => expect(resolve).toBeTypeOf('function'))
  expect(screen.queryByText(/OCR|Picture A/)).toBeNull()
  expect(container.querySelector('figure')?.textContent ?? '').not.toMatch(/Loading|Previous capture/)
  expect(shown()).toBeUndefined()
  expect(invoke).not.toHaveBeenCalledWith('ready_timeline_overlay', expect.objectContaining({opening:2}), undefined)
  expect(container.querySelector<HTMLElement>('main')?.style.getPropertyValue('--timeline-top')).toBe('35px')
  lifecycle('park', {opening:2})
  visible = 'C'
  lifecycle('open', 'timeline=window&generation=3')
  await waitFor(() => expect(shown()).toBe(image('C')))
  lifecycle('park', {opening:2})
  lifecycle('open', 'timeline=window&generation=2')
  await act(async () => resolve(json({dataUrl:image('B')})))
  expect(shown()).toBe(image('C'))
  expect(timelineGeneration()).toBe(3)
  lifecycle('park', {opening:3})
  lifecycle('open', 'timeline=window&generation=4&quickAsk=1')
  await screen.findByLabelText('Message Solum')
  expect(shown()).toBeUndefined()
  expect(screen.queryByText('Picture C')).toBeNull()
})

it.each([true, false])('recovers an unsynced draft only by choice in the same workspace (same %s)', async same => {
  window.history.replaceState({}, '', '/?timeline=window&quickAsk=1&generation=1')
  const normal = invoke.getMockImplementation()!
  let saved = false
  invoke.mockImplementation(async (command, args) => {
    if (command === 'managed_daemon_request') {
      const request = args.request
      if (request.path === '/api/home/draft') {
        saved = true
        return { ...json({error:'Conflict'}), status:409 }
      }
      if (request.path === '/api/timeline/context') return json({...answer(request) as object, workspaceKey: home.workspaceKey})
    }
    return normal(command, args)
  })
  render(<DesktopRoot/>)
  const words = await field()
  const before = 'solum:timeline-before-close'
  await waitFor(() => expect(listeners.has(before)).toBe(true))
  fireEvent.change(words, {target:{value:'Local words'}})
  await waitFor(() => expect(saved).toBe(true))
  await screen.findByRole('button', {name:'Use shared draft'})
  act(() => listeners.get(before)!({payload:2}))
  await waitFor(() => expect(invoke).toHaveBeenCalledWith('finish_timeline_close', expect.objectContaining({ticket:2,flushed:false}), undefined))
  lifecycle('park', {opening:1, keepDraft:true})
  expect(screen.queryByDisplayValue('Local words')).toBeNull()
  home = {...home, workspaceKey: same ? 'fixture' : 'other', draft:{...home.draft, value:'Shared words',revision:2}}
  saved = false
  lifecycle('open', 'timeline=window&quickAsk=1&generation=4')
  const fresh = await field()
  if (same) {
    await waitFor(() => expect(fresh.value).toBe('Local words'))
    fireEvent.click(screen.getByRole('button', {name:'Use shared draft'}))
  }
  await waitFor(() => expect(fresh.value).toBe('Shared words'))
  expect(screen.queryByDisplayValue('Local words')).toBeNull()
  expect(saved).toBe(false)
  act(() => listeners.get(before)!({payload:2}))
  expect(invoke.mock.calls.filter(([command]) => command === 'finish_timeline_close')).toHaveLength(1)
})

it.each([true, false])('offers retry for an overlay timeout in the main window (quick ask %s)', async quickAsk => {
  window.history.replaceState({}, '', '/')
  render(<DesktopRoot/>)
  lifecycle('failed', {quickAsk, timeout:true})
  const notice = await screen.findByRole('alert')
  expect(notice.textContent).toContain('3 seconds')
  fireEvent.click(screen.getByRole('button', {name:'Retry'}))
  await waitFor(() => expect(invoke.mock.calls.some(([name]) => name === (quickAsk ? 'open_quick_ask_overlay' : 'open_timeline_overlay'))).toBe(true))
  expect(screen.queryByRole('alert')).toBeNull()
})

/** What the window of the packaged app needs for a picture of 1000 by 500, which no test has. */
function makePictures() {
  Object.assign(document.defaultView!, {PointerEvent: class extends MouseEvent {pointerId = 1}})
  vi.stubGlobal('Path2D', class {})
  vi.spyOn(HTMLImageElement.prototype, 'naturalWidth', 'get').mockReturnValue(1000)
  vi.spyOn(HTMLImageElement.prototype, 'naturalHeight', 'get').mockReturnValue(500)
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue({left:0, top:0, width:1000, height:500} as DOMRect)
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(new Proxy({}, {get: () => vi.fn(), set: () => true}) as never)
  vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue('data:image/jpeg;base64,/9j/')
}
it('draws, asks, stops and closes in Draw and ask of the packaged app only with what that window may have (#954)', async () => {
  makePictures()
  window.history.replaceState({}, '', '/?timeline=window&quickAsk=0&freeze=1&at=640,400&generation=1')
  render(<DesktopRoot/>)
  const surface = await screen.findByRole('application', {name:'Picture of the screen to draw on'})
  expect(asked.filter(({path}) => path !== '/api/timeline/context').map(({path, body}) => [path, body])[0]).toEqual(['/api/capture/freeze', {ask:false, at:{x:640, y:400}}])
  await waitFor(() => expect(asked.some(({path}) => path === '/api/home/models')).toBe(true))
  for (const [type, x, y] of [['pointerDown', 200, 100], ['pointerMove', 600, 300], ['pointerUp', 600, 300]] as const) fireEvent[type](surface, {clientX:x, clientY:y, button:0, pointerId:1})
  const words = screen.getByRole('textbox', {name:'Ask about the marked part'})
  fireEvent.change(words, {target:{value:'What is marked here?'}})
  await waitFor(() => expect(screen.getByRole<HTMLButtonElement>('button', {name:'Ask'}).disabled).toBe(false))
  fireEvent.keyDown(words, {key:'Enter'})
  await screen.findByText('It is the lens')
  expect(asked.find(({path}) => path === '/api/home/ask')?.body).toMatchObject({attachmentIds:['text', 'part', 'whole'], quick:true})
  fireEvent.click(screen.getByRole('button', {name:'Stop'}))
  await screen.findByText('Cancelled')
  const speech = apiOf('fixture')
  await speech.checkSpoken('ko-KR')
  await speech.recognizeSpoken('ko-KR', 'UklGRg==', new AbortController().signal)
  expect(closed()).toBe(false)
  fireEvent.click(screen.getByRole('button', {name:'Close'}))
  await waitFor(() => expect(closed()).toBe(true))
  expect(asked.at(-1)).toMatchObject({method:'DELETE', path:'/api/capture/freeze/' + TURN})
  expect(new Set(asked.map(({path}) => path.split(/[?]/)[0]))).toEqual(new Set(['/api/timeline/context', '/api/capture/freeze', '/api/home/conversation', '/api/home/models', '/api/mcp/servers', '/api/home/moment', '/api/home/draft',
    '/api/home/ask', '/api/home/live', '/api/home/cancel', '/api/speech/language', '/api/speech', '/api/capture/freeze/' + TURN]))
  expect(refused).toEqual([])
})

it('offers retry for a picture to draw on that did not come in the main window', async () => {
  window.history.replaceState({}, '', '/')
  render(<DesktopRoot/>)
  lifecycle('failed', {quickAsk:false, freeze:true, timeout:true})
  const notice = await screen.findByRole('alert')
  expect(notice.textContent).toContain('Draw and ask did not answer within 3 seconds.')
  fireEvent.click(screen.getByRole('button', {name:'Retry'}))
  await waitFor(() => expect(invoke.mock.calls.some(([name]) => name === 'open_freeze_overlay')).toBe(true))
  expect(screen.queryByRole('alert')).toBeNull()
})

it.each(['after', 'before'])('asks for nothing in a window that was made ahead, until the first press, which came %s it was ready', async when => {
  window.history.replaceState({}, '', '/?timeline=window&ahead=1&generation=1')
  const query = 'timeline=window&quickAsk=1&generation=2'
  if (when === 'before') window.solumOpening = query
  const {container} = render(<DesktopRoot/>)
  if (when === 'after') {
    await act(() => new Promise(resolve => setTimeout(resolve, 200)))
    expect([container.innerHTML, invoke.mock.calls, timelineGeneration()]).toEqual(['', [], undefined])
    window.solumOpening = query
    lifecycle('open', query)
  }
  await field()
  expect([timelineGeneration(), window.solumOpening]).toEqual([2, undefined])
  await waitFor(() => expect(invoke).toHaveBeenCalledWith('ready_timeline_overlay', expect.objectContaining({opening:2}), undefined))
  expect(invoke.mock.calls.filter(([command]) => command === 'ready_timeline_overlay')).toHaveLength(1)
})
