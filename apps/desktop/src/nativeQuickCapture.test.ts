import { describe,expect,it,vi } from 'vitest'
import { createNativeCaptureController,createNativeCapturePreference } from './nativeQuickCapture'

describe('native quick capture registration bridge',()=>{
  it('does not claim an old shortcut while a newer registration is pending',async()=>{
    let resolve!:(value:unknown)=>void
    const invoke=vi.fn().mockImplementationOnce(()=>new Promise(r=>resolve=r)).mockResolvedValueOnce({active:false,reason:'register_failed'})
    const adapter=createNativeCaptureController(invoke), report=vi.fn()
    const first=adapter.register('CommandOrControl+Shift+C',report)
    await Promise.resolve()
    const second=adapter.register('Control+Alt+N',report)
    resolve({active:true,reason:'active'})
    await Promise.all([first,second])
    expect(invoke.mock.calls).toEqual([['set_quick_capture_shortcut',{shortcut:'CommandOrControl+Shift+C'}],['set_quick_capture_shortcut',{shortcut:'Control+Alt+N'}]])
    expect(report.mock.calls).toEqual([['checking'],['checking'],['fallback']])
  })
  it('skips superseded queued registrations and reports unsupported native adapter as fallback',async()=>{
    const invoke=vi.fn().mockRejectedValue(new Error('Unavailable')), adapter=createNativeCaptureController(invoke), report=vi.fn()
    await Promise.all([adapter.register('Control+Alt+M',report),adapter.register('Control+Alt+N',report)])
    expect(invoke.mock.calls).toEqual([['set_quick_capture_shortcut',{shortcut:'Control+Alt+N'}]])
    expect(report.mock.calls.at(-1)).toEqual(['fallback'])
  })
  it('fresh preference is off, explicit choice is device-local and storage failure fails closed',()=>{
    const memory=new Map<string,string>()
    const storage={getItem:(k:string)=>memory.get(k)??null,setItem:(k:string,v:string)=>void memory.set(k,v)}
    const pref=createNativeCapturePreference(storage,()=>true)
    expect(pref.enabled()).toBe(false)
    expect(pref.setEnabled(true)).toBe(true)
    expect(createNativeCapturePreference(storage,()=>true).enabled()).toBe(true)
    expect(pref.setEnabled(false)).toBe(true)
    expect(pref.enabled()).toBe(false)
    expect(createNativeCapturePreference(storage,()=>false).setEnabled(true)).toBe(false)
    const failed=createNativeCapturePreference({getItem:()=> 'true',setItem:()=>{throw Error('storage')}},()=>true)
    expect(failed.setEnabled(false)).toBe(false)
    expect(failed.enabled()).toBe(false)
  })
  it('explicit opt-out releases the old binding and reports release refusal',async()=>{
    const invoke=vi.fn().mockResolvedValueOnce({active:true,reason:'active'}).mockResolvedValueOnce({active:false,reason:'unregister_failed'}).mockResolvedValueOnce({active:false,reason:'disabled'})
    const adapter=createNativeCaptureController(invoke),report=vi.fn()
    await adapter.register('Control+Alt+N',report)
    await adapter.register(null,report)
    expect(report.mock.calls.at(-1)).toEqual(['release_failed'])
    await adapter.register(null,report)
    expect(invoke.mock.calls.slice(-2)).toEqual([['set_quick_capture_shortcut',{shortcut:null}],['set_quick_capture_shortcut',{shortcut:null}]])
    expect(report.mock.calls.at(-1)).toEqual(['inactive'])
  })
  it('reports a retained OS reservation when replacing a shortcut fails',async()=>{
    const invoke=vi.fn().mockResolvedValueOnce({active:true,reason:'active'}).mockResolvedValueOnce({active:false,reason:'unregister_failed'}).mockResolvedValueOnce({active:false,reason:'disabled'})
    const adapter=createNativeCaptureController(invoke),report=vi.fn()
    await adapter.register('Control+Alt+N',report)
    await adapter.register('Control+Alt+M',report)
    expect(report.mock.calls.at(-1)).toEqual(['release_failed'])
    await adapter.register(null,report)
    expect(report.mock.calls.at(-1)).toEqual(['inactive'])
  })
  it('uses fixed commands without any note data',async()=>{
    const invoke=vi.fn().mockResolvedValue(undefined), adapter=createNativeCaptureController(invoke)
    await adapter.open();await adapter.hide()
    expect(invoke.mock.calls).toEqual([['open_quick_capture'],['hide_quick_capture']])
  })
})
