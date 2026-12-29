// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { refreshManagedDaemon, resetManagedDaemon } from './daemonConnection'
import { openLinksOutside, saveFile } from './desktopFiles'

const invoke=vi.hoisted(()=>vi.fn())
vi.mock('@tauri-apps/api/core',()=>({invoke}))
const stop:(()=>void)[]=[]
const clicked=vi.fn(), saved=vi.fn(async(name:string,_:string)=>({name:name.replace('.',' 2.')}))

beforeEach(()=>{
  URL.createObjectURL=vi.fn(()=>'blob:x'); URL.revokeObjectURL=vi.fn()
  vi.spyOn(HTMLAnchorElement.prototype,'click').mockImplementation(clicked)
})
afterEach(()=>{ for(const one of stop.splice(0)) one(); resetManagedDaemon(); vi.unstubAllGlobals(); vi.unstubAllEnvs(); vi.restoreAllMocks(); clicked.mockClear(); saved.mockClear(); invoke.mockReset(); document.body.innerHTML='' })

async function packaged() {
  vi.stubEnv('DEV',false); vi.stubGlobal('__TAURI_INTERNALS__',{})
  invoke.mockImplementation(async(command:string)=>command==='managed_daemon_status'?{state:'ready'}:{status:200,contentType:'application/json',body:'{}'})
  await refreshManagedDaemon()
}
const press=(html:string)=>{ document.body.innerHTML=html; const event=new MouseEvent('click',{bubbles:true,cancelable:true}); document.querySelector('[data-here]')!.dispatchEvent(event); return event }

it('saves through solumd in the packaged app, where a download does nothing, and says the name that the file has got',async()=>{
  await packaged()
  expect(await saveFile({saveDownload:saved},'notes.txt',new Blob(['메모']))).toBe('notes 2.txt')
  expect(saved).toHaveBeenCalledExactlyOnceWith('notes.txt',Buffer.from('메모').toString('base64')); expect(clicked).not.toHaveBeenCalled()
  saved.mockRejectedValueOnce(new Error('full')); await expect(saveFile({saveDownload:saved},'notes.txt',new Blob(['x']))).rejects.toThrow('full')
})

it('leaves it to the browser everywhere else',async()=>{
  expect(await saveFile({saveDownload:saved},'notes.txt',new Blob(['x']))).toBe('notes.txt')
  expect(clicked).toHaveBeenCalledOnce(); expect(saved).not.toHaveBeenCalled()
})

it('opens a link to a web page in the browser of the user, and touches no other click',async()=>{
  await packaged(); stop.push(openLinksOutside())
  expect(press('<a href="https://example.com/a?b=1" target="_blank"><b data-here>Docs</b></a>').defaultPrevented).toBe(true)
  await vi.waitFor(()=>expect(invoke).toHaveBeenLastCalledWith('managed_daemon_request',{request:{requestId:expect.any(String),method:'POST',path:'/api/desktop/link',body:'{"url":"https://example.com/a?b=1"}',confirmed:true}}))
  const calls=invoke.mock.calls.length
  for(const other of ['<a href="#here" data-here>Here</a>','<button data-here>Go</button>']) expect(press(other).defaultPrevented).toBe(false)
  stop.pop()!(); expect(press('<a href="https://example.com" target="_blank" data-here>Docs</a>').defaultPrevented).toBe(false)
  await new Promise(resolve=>setTimeout(resolve,20)); expect(invoke.mock.calls.length).toBe(calls)
})
