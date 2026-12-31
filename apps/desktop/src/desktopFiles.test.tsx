// @vitest-environment jsdom
import {readdirSync,readFileSync} from 'node:fs'
import {join} from 'node:path'
import {render,cleanup} from '@testing-library/react'
import {afterEach,beforeEach,expect,it,vi} from 'vitest'
import {apiOf,showWorkspace,WorkspaceGone} from './api'
import {refreshManagedDaemon,resetManagedDaemon} from './daemonConnection'
import {saveFile,linkIntent,openLinksOutside,openSettingsPane,settingsPane} from './desktopFiles'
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
it('saves what solumd holds by its id alone, however large it is, and only for a click in this workspace',async()=>{
  await ready()
  const bound=apiOf('fixture'),held={id:'12345678-1234-4234-8234-123456789abc',bytes:150*1024*1024}
  expect(await saveFile(bound,'solum-notes-2030-01-01.zip',held,false)).toBeUndefined()
  expect(invoke.mock.calls).toEqual([['managed_daemon_status']])
  invoke.mockResolvedValueOnce('solum-notes-2030-01-01 2.zip')
  expect(await saveFile(bound,'solum-notes-2030-01-01.zip',held,true)).toBe('solum-notes-2030-01-01 2.zip')
  expect(invoke).toHaveBeenLastCalledWith('desktop_save_held',{workspace:'fixture',name:'solum-notes-2030-01-01.zip',download:held.id,language:expect.any(String)})
  invoke.mockResolvedValueOnce(null);expect(await saveFile(bound,'solum-notes-2030-01-01.zip',held,true)).toBeUndefined()
  // Every file that can be large is asked for in this way, and only by the packaged app.
  const answer=(download?:object)=>({status:200,contentType:'application/json',body:JSON.stringify({download})})
  invoke.mockResolvedValue(answer(held))
  expect([(await bound.exportSent('json',{})).download,(await bound.exportRated([])).download,(await bound.exportNotes('w',{records:true,memory:false})).download]).toEqual([held,held,held])
  const asked=invoke.mock.calls.filter(([name])=>name==='managed_daemon_request').map(([,{request}])=>request.path+' '+(request.body??''))
  expect(asked[0]).toContain('hold=1');expect(asked.slice(1).every(text=>text.includes('"hold":true'))).toBe(true)
  showWorkspace('other');await expect(saveFile(bound,'solum-notes-2030-01-01.zip',held,true)).rejects.toBeInstanceOf(WorkspaceGone)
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
it('retains normal browser download behavior',async()=>{
  const click=vi.spyOn(HTMLAnchorElement.prototype,'click').mockImplementation(()=>{})
  const api={saveDesktopFile:vi.fn(),saveHeldFile:vi.fn()}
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
it('opens only the pages of System Settings that Solum names, and through the app, because the web view follows no such address',async()=>{
  await ready();const failure=vi.fn();stop.push(openLinksOutside(failure))
  const {readDevicePermissions}=await import('./devicePermissions'),{SPEECH_SETTINGS}=await import('./speechPermission')
  vi.spyOn(navigator,'platform','get').mockReturnValue('MacIntel')
  const pages=(await readDevicePermissions()).map(({settingsUrl})=>settingsUrl)
  expect(pages.map(settingsPane)).toEqual(['screen','microphone','speech','accessibility']);expect(settingsPane(SPEECH_SETTINGS)).toBe('speech')
  for(const other of ['x-apple.systempreferences:com.apple.preference.security?Privacy_AllFiles','x-apple.systempreferences:com.apple.preference.security?toString','https://example.invalid/?Privacy_Microphone','',null])expect(settingsPane(other)).toBeUndefined()
  // Every page has its line in quick_write.rs.
  const native=readFileSync(join(process.cwd(),'src-tauri/src/quick_write.rs'),'utf8')
  for(const page of pages)expect(native).toContain(`"${settingsPane(page)}" => c"${page.split('?')[1]}"`)
  invoke.mockResolvedValueOnce(true);await openSettingsPane('speech');expect(invoke).toHaveBeenLastCalledWith('quick_write_settings',{pane:'speech'})
  invoke.mockResolvedValueOnce(false);await expect(openSettingsPane('speech')).rejects.toThrow()
  // The web view must not try to go there itself, and only a press of the user opens it.
  document.body.innerHTML=`<a href="${pages[2]}">Settings</a><a href="#here">Here</a>`
  const before=invoke.mock.calls.length,press=(link:Element)=>{const event=new MouseEvent('click',{bubbles:true,cancelable:true});link.dispatchEvent(event);return event.defaultPrevented}
  expect([...document.querySelectorAll('a')].map(press)).toEqual([true,false]);expect(invoke.mock.calls.length).toBe(before)
})
