// @vitest-environment jsdom
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { cleanup, createEvent, fireEvent, render } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { apiOf, showWorkspace } from './api'
import { useUploads } from './components/uploads'
import { managedDaemonSnapshot, ONE_REQUEST, refreshManagedDaemon, resetManagedDaemon } from './daemonConnection'
import { refuseStrayDrops } from './desktopFiles'

/** What works in a browser and in tests, and not in the packaged app, because the native side says something else. Each test reads both sides. */
const invoke=vi.hoisted(()=>vi.fn())
vi.mock('@tauri-apps/api/core',()=>({invoke}))
const native=join(__dirname,'../src-tauri'),read=(...path:string[])=>readFileSync(join(native,...path),'utf8')
const rust=Object.fromEntries(readdirSync(join(native,'src')).filter(file=>file.endsWith('.rs')).map(file=>[file,read('src',file)]))
const sources=(dir:string):[string,string][]=>readdirSync(dir,{withFileTypes:true}).flatMap(entry=>entry.isDirectory()?entry.name==='locales'?[]:sources(join(dir,entry.name))
  :/\.tsx?$/.test(entry.name)&&!/\.test\.|Fixture/.test(entry.name)?[[entry.name,readFileSync(join(dir,entry.name),'utf8')]]:[])
const page=sources(__dirname),all=page.map(([,text])=>text).join('\n')
const words=(text:string,form:RegExp)=>new Set([...text.matchAll(form)].map(([,word])=>word!))
const capabilities=readdirSync(join(native,'capabilities')).map(file=>JSON.parse(read('capabilities',file)) as {windows:string[];permissions:string[]})
const may=(window:string)=>capabilities.filter(({windows})=>windows.includes(window)).flatMap(({permissions})=>permissions)

let stop:()=>void=()=>{}
beforeEach(()=>{invoke.mockReset();invoke.mockResolvedValue(undefined);resetManagedDaemon()})
afterEach(()=>{stop();stop=()=>{};cleanup();vi.useRealTimers();showWorkspace(undefined);resetManagedDaemon();vi.unstubAllEnvs();vi.unstubAllGlobals()})
async function connected(){vi.stubEnv('DEV',false);vi.stubGlobal('__TAURI_INTERNALS__',{});invoke.mockResolvedValueOnce({state:'ready'});await refreshManagedDaemon();showWorkspace('fixture')}

it('calls no native command that the app does not register, and registers none twice',()=>{
  const handler=rust['lib.rs']!.split('generate_handler![')[1]!.split('])')[0]!.replace(/#\[cfg\(.*?\)\]\n/g,'')
  const registered=[...handler.matchAll(/(?:\w+::)*(\w+)\s*(?:,|$)/g)].map(([,name])=>name!)
  expect(registered.length).toBeGreaterThan(50);expect(new Set(registered).size).toBe(registered.length)
  // Every word of that form next to a call, also where the name is handed on.
  const called=[...words(all,/(?:invoke|call|core\(\)\)\.invoke|native\w*)(?:<[^>()]*>)?\(\s*'([a-z]+(?:_[a-z]+)+)'/g),...words(all,/'((?:managed_daemon|set|open|close|ready|finish|quick_write|apple)_[a-z_]+)'/g)]
  expect(called.length).toBeGreaterThan(40)
  expect(called.filter(name=>!registered.includes(name))).toEqual([])
})

it('listens to no event of the native side that nothing there sends, and lets each window listen that does',()=>{
  const sent=words(Object.values(rust).join('\n'),/"(solum:[a-z-]+)"/g),listened=[...words(all,/listen(?:<[^>]*>)?\(\s*'(solum:[a-z-]+)'/g),...words(all,/\['(solum:[a-z-]+)',\(\)=>/g)]
  expect(listened.length).toBeGreaterThan(4)
  for(const event of words(rust['native_shortcuts.rs']!+rust['tray.rs']!+rust['quick_write.rs']!,/new Event\('(solum:[a-z-]+)'\)/g))expect(all,event).toContain(event)
  expect(listened.filter(event=>!sent.has(event))).toEqual([])
  for(const window of ['captions-overlay','native-timeline'])expect(may(window)).toEqual(expect.arrayContaining(['core:event:allow-listen','core:event:allow-unlisten']))
  expect(may('main')).toContain('core:default')
  // What NoticeCenter does with the window after a click on a notification.
  for(const right of ['show','unminimize','set-focus'])expect(may('main')).toContain('core:window:allow-'+right)
})

it('lets files that are dropped reach the page, and nothing that is dropped beside it open in the place of Solum',()=>{
  const [main]=JSON.parse(read('tauri.conf.json')).app.windows
  // Without this the window takes every drop for itself, and the page hears of none.
  expect(main).toMatchObject({label:'main',dragDropEnabled:false});expect(read('src/native_timeline.rs')).toContain('.disable_drag_drop_handler()')
  expect(page.filter(([,text])=>/dropProps/.test(text)).map(([name])=>name)).toEqual(expect.arrayContaining(['HomeView.tsx','OneDbView.tsx','TimelineConversation.tsx','MeetingsView.tsx']))
  stop=refuseStrayDrops()
  function Page(){const uploads=useUploads();return <><div data-testid="takes" {...uploads.dropProps()}/><div data-testid="beside"/><textarea data-testid="field"/><input type="file" data-testid="chooser"/></>}
  const {getByTestId}=render(<Page/>)
  const drag=(kind:'dragOver'|'drop',at:string,types:string[])=>{
    const target=getByTestId(at),event=createEvent[kind](target,{dataTransfer:{types,items:[],files:[],dropEffect:'copy'}})
    fireEvent(target,event);return [event.defaultPrevented,(event as DragEvent).dataTransfer!.dropEffect]
  }
  for(const kind of ['dragOver','drop'] as const){
    expect(drag(kind,'takes',['Files'])).toEqual([true,'copy'])
    for(const at of ['beside','field'])expect(drag(kind,at,['Files'])).toEqual([true,'none'])
    expect(drag(kind,'beside',['text/uri-list'])).toEqual([true,'none'])
    // A file chooser and a field take these by themselves.
    expect(drag(kind,'chooser',['Files'])[0]).toBe(false)
    expect(drag(kind,'field',['text/uri-list','text/plain'])[0]).toBe(false)
    expect(drag(kind,'beside',['text/plain'])[0]).toBe(false)
  }
})

it('lets Quick write ask for all that its window asks for, and the window for nothing else',async()=>{
  const list=rust['quick_write.rs']!.split('fn may_ask')[1]!.split('\n}\n')[0]!
  const may=[...list.matchAll(/"(GET|POST)",\s*((?:"[^"]+"[\s|]*)+)/g)].flatMap(([,method,paths])=>[...paths!.matchAll(/"([^"]+)"/g)].map(([,path])=>method+' '+path))
  const names=[...words(page.find(([name])=>name==='QuickWriteWindow.tsx')![1],/(?:now\(\)|\bapi)\.(\w+)\(/g)]
  await connected();invoke.mockResolvedValue({status:200,contentType:'application/json',body:'{}'})
  for(const name of names)await (apiOf('fixture') as unknown as Record<string,()=>Promise<unknown>>)[name]!()
  const asked=invoke.mock.calls.filter(([command])=>command==='managed_daemon_request').map(([,{request}])=>request.method+' '+request.path.split('?')[0])
  expect(asked).toHaveLength(names.length);expect([...asked].sort()).toEqual(may.sort())
})

it('knows the words of the native side for a request that failed alone',()=>{
  for(const said of Object.values(ONE_REQUEST).flat())expect(rust['managed_daemon.rs']!+rust['managed_transport.rs']!,said).toContain('"'+said+'"')
})
it.each([[ONE_REQUEST.tooLarge,413,'Request body is too large.'],[ONE_REQUEST.late,504,'Solum did not answer in time. It may have done this all the same, so look before you try again.'],
  [ONE_REQUEST.silent[0],504,'That action did not finish.'],[ONE_REQUEST.silent[1],504,'That action did not finish.'],[ONE_REQUEST.notThisWindow,403,'Desktop action could not be completed.']])
('keeps the window when one request ends with “%s”',async(said,status,message)=>{
  await connected();invoke.mockRejectedValueOnce(said)
  await expect(apiOf('fixture').updateSettings({})).rejects.toMatchObject({status,message})
  expect(managedDaemonSnapshot().state).toBe('ready');expect(invoke).toHaveBeenCalledTimes(2)
})
it('says of a read that came too late only that it did not finish, and still closes on what it does not know',async()=>{
  await connected();invoke.mockRejectedValueOnce(ONE_REQUEST.late)
  await expect(apiOf('fixture').homeModelChoices()).rejects.toMatchObject({message:'That action did not finish.'});expect(managedDaemonSnapshot().state).toBe('ready')
  invoke.mockRejectedValueOnce('The local daemon could not prove its identity.')
  await expect(apiOf('fixture').homeModelChoices()).rejects.toThrow('Packaged workspace connection unavailable');expect(managedDaemonSnapshot().state).toBe('unavailable')
})
it('waits for its turn when more is asked at once than the native side takes, and asks once',async()=>{
  await connected();vi.useFakeTimers()
  const reply={status:200,contentType:'application/json',body:'{"settings":{}}'}
  invoke.mockRejectedValueOnce(ONE_REQUEST.busy[0]).mockRejectedValueOnce(ONE_REQUEST.busy[0]).mockResolvedValueOnce(reply)
  const done=apiOf('fixture').updateSettings({});await vi.advanceTimersByTimeAsync(200)
  await expect(done).resolves.toEqual({settings:{}});expect(invoke).toHaveBeenCalledTimes(4);expect(managedDaemonSnapshot().state).toBe('ready')
  // Another workspace came while it waited: it never goes out.
  invoke.mockRejectedValueOnce(ONE_REQUEST.busy[0])
  const gone=expect(apiOf('fixture').updateSettings({})).rejects.toMatchObject({status:409});await vi.advanceTimersByTimeAsync(0)
  showWorkspace('other');await vi.advanceTimersByTimeAsync(200);await gone
  expect(invoke).toHaveBeenCalledTimes(5);expect(managedDaemonSnapshot().state).toBe('ready')
})
it('gives up after a minute, and stops at once when nobody wants it any more',async()=>{
  await connected();vi.useFakeTimers();invoke.mockImplementation(async command=>{if(command==='managed_daemon_request')throw ONE_REQUEST.busy[0]})
  const late=expect(apiOf('fixture').homeModelChoices()).rejects.toMatchObject({status:504});await vi.advanceTimersByTimeAsync(63_000);await late
  expect(managedDaemonSnapshot().state).toBe('ready')
  const control=new AbortController(),left=expect(apiOf('fixture').homeModelChoices(control.signal)).rejects.toMatchObject({name:'AbortError'})
  await vi.advanceTimersByTimeAsync(100);control.abort();await left
  const asked=invoke.mock.calls.length;await vi.advanceTimersByTimeAsync(5000);expect(invoke).toHaveBeenCalledTimes(asked)
})
