// @vitest-environment jsdom
import {readdirSync,readFileSync} from 'node:fs'
import {join} from 'node:path'
import {render,cleanup} from '@testing-library/react'
import {afterEach,beforeEach,expect,it,vi} from 'vitest'
import {apiOf,showWorkspace,WorkspaceGone} from './api'
import {refreshManagedDaemon,resetManagedDaemon} from './daemonConnection'
import {saveFile,linkIntent,openLinksOutside,refuseStrayDrops} from './desktopFiles'
const invoke=vi.hoisted(()=>vi.fn())
vi.mock('@tauri-apps/api/core',()=>({invoke}))
const stop:(()=>void)[]=[]
beforeEach(()=>{resetManagedDaemon();invoke.mockReset();URL.createObjectURL=vi.fn(()=> 'blob:x');URL.revokeObjectURL=vi.fn()})
afterEach(()=>{for(const close of stop.splice(0))close();showWorkspace(undefined);resetManagedDaemon();vi.unstubAllGlobals();vi.unstubAllEnvs();vi.restoreAllMocks();document.body.innerHTML=''})
async function ready(){
  vi.stubEnv('DEV',false);vi.stubGlobal('__TAURI_INTERNALS__',{})
  invoke.mockResolvedValueOnce({state:'ready'});await refreshManagedDaemon();showWorkspace('fixture')
}
it('blocks synthetic link clicks and modified/non-primary clicks, but primary trusted intent is eligible for native review',async()=>{
  await ready()
  stop.push(openLinksOutside(vi.fn()))
  document.body.innerHTML='<a href="https://example.invalid/" target="_blank"><span>Example</span></a>'
  const event=new MouseEvent('click',{bubbles:true,cancelable:true})
  document.querySelector('span')!.dispatchEvent(event)
  expect(event.defaultPrevented).toBe(true)
  expect(invoke.mock.calls).toEqual([['managed_daemon_status']])
  const base={isTrusted:true,button:0,altKey:false,ctrlKey:false,metaKey:false,shiftKey:false}
  expect(linkIntent(base)).toBe(true)
  for(const other of [{isTrusted:false},{button:1},{altKey:true},{ctrlKey:true},{metaKey:true},{shiftKey:true}])expect(linkIntent({...base,...other})).toBe(false)
})
it('keeps save bound to the exact workspace and sends only the dedicated native command, never a daemon mutation',async()=>{
  await ready()
  const bound=apiOf('fixture')
  invoke.mockResolvedValueOnce('solum-sent 2.csv')
  expect(await saveFile(bound,'solum-sent.csv',new Blob(['메모']),true)).toBe('solum-sent 2.csv')
  expect(invoke).toHaveBeenLastCalledWith('desktop_save_file',{workspace:'fixture',name:'solum-sent.csv',contentBase64:Buffer.from('메모').toString('base64'),language:expect.any(String)})
  expect(await saveFile(bound,'solum-sent.csv',new Blob(['synthetic']),false)).toBeUndefined()
  invoke.mockResolvedValueOnce(null)
  expect(await saveFile(bound,'solum-sent.csv',new Blob(['cancelled']),true)).toBeUndefined()
  const prior=invoke.mock.calls.length
  showWorkspace('other')
  await expect(saveFile(bound,'solum-sent.csv',new Blob(['old']),true)).rejects.toBeInstanceOf(WorkspaceGone)
  expect(invoke.mock.calls.length).toBe(prior)
})
it('does not reuse older Blob encoding across a workspace switch and bounds content before native IPC',async()=>{
  await ready()
  const bound=apiOf('fixture')
  let resolve!:(value:string)=>void
  const pending=bound.saveDesktopFile('solum-sent.csv',()=>new Promise<string>(done=>{resolve=done}),'en')
  await vi.waitFor(()=>expect(resolve).toBeDefined())
  showWorkspace('other');resolve('YQ==')
  await expect(pending).rejects.toBeInstanceOf(WorkspaceGone)
  expect(invoke.mock.calls).toEqual([['managed_daemon_status']])
  showWorkspace('fixture')
  await expect(saveFile(bound,'solum-sent.csv',new Blob([new Uint8Array(16*1024*1024+1)]),true)).rejects.toThrow()
  expect(invoke.mock.calls).toEqual([['managed_daemon_status']])
})
it('lets nothing that is dropped beside the places for it take the place of Solum, and leaves these places and words for a field alone',()=>{
  stop.push(refuseStrayDrops())
  document.body.innerHTML='<div id="page"><textarea></textarea><div id="files"></div></div>'
  document.querySelector('#files')!.addEventListener('drop',event=>event.preventDefault())
  const drop=(place:string,types:string[],type='drop')=>{
    const transfer={types,dropEffect:'copy'},event=Object.assign(new Event(type,{bubbles:true,cancelable:true}),{dataTransfer:transfer})
    document.querySelector(place)!.dispatchEvent(event)
    return [event.defaultPrevented,transfer.dropEffect]
  }
  for(const type of ['dragover','drop']){
    expect(drop('#page',['Files'],type)).toEqual([true,'none'])
    expect(drop('#page',['text/uri-list'],type)).toEqual([true,'none'])
    expect(drop('textarea',['Files'],type)).toEqual([true,'none'])
    expect(drop('textarea',['text/plain'],type)).toEqual([false,'copy'])
  }
  expect(drop('#files',['Files'])).toEqual([true,'copy'])
})
it('retains normal browser download behavior',async()=>{
  const click=vi.spyOn(HTMLAnchorElement.prototype,'click').mockImplementation(()=>{})
  const api={saveDesktopFile:vi.fn()}
  expect(await saveFile(api,'solum-sent.csv',new Blob(['fixture']),false)).toBe('solum-sent.csv')
  expect(click).toHaveBeenCalledOnce();expect(api.saveDesktopFile).not.toHaveBeenCalled()
})

it('names every file that a button saves in a way that the native side takes',()=>{
  const native=readFileSync(join(__dirname,'../src-tauri/src/desktop_actions.rs'),'utf8').split('pub fn valid_name')[1]!.split('pub fn decode')[0]!
  const taken=[...native.matchAll(/\("(solum-[a-z-]+)","(\.[a-z]+)"\)/g)].map(([,start,end])=>start+'…'+end)
  const dir=join(__dirname,'components'),names=readdirSync(dir).filter(file=>file.endsWith('.tsx')).flatMap(file=>{
    const text=readFileSync(join(dir,file),'utf8')
    return text.includes("from '../desktopFiles'")?[...text.matchAll(/`(solum-[a-z.-]+)\$\{.*?\}(\.[a-z]+)?`/g)].map(([,start,end])=>start+'…'+(end??'')):[]
  })
  expect(names.length).toBeGreaterThan(3)
  // The list may know one more, such as of a screen that is on its way (#655), but not one less.
  expect(names.filter(name=>![...taken,'solum-sent.…'].includes(name))).toEqual([])
  expect(native).toContain('"solum-sent.json"|"solum-sent.csv"')
})
it('looks at links in the main window, in Quick Ask and in the timeline, but not in the window for a quick note',async()=>{
  const {DesktopRoot}=await import('./DesktopRoot')
  vi.stubEnv('DEV',false);vi.stubGlobal('__TAURI_INTERNALS__',{});invoke.mockResolvedValue({state:'starting'})
  for(const [search,looks] of [['',true],['?timeline=window&quickAsk=1',true],['?timeline=window&quickAsk=0',true],['?quickCapture=window',false]] as const){
    history.replaceState(null,'','/'+search)
    render(<DesktopRoot/>)
    document.body.insertAdjacentHTML('beforeend','<a id="link" href="https://example.invalid/" target="_blank">Example</a>')
    const event=new MouseEvent('click',{bubbles:true,cancelable:true})
    document.querySelector('#link')!.dispatchEvent(event)
    expect([search,event.defaultPrevented]).toEqual([search,looks])
    cleanup();document.body.innerHTML=''
  }
  history.replaceState(null,'','/')
})
