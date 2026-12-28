import { describe,expect,it,vi } from 'vitest'
import { createNativeCaptureController } from './nativeQuickCapture'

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
  it('uses fixed commands without any note data',async()=>{
    const invoke=vi.fn().mockResolvedValue(undefined), adapter=createNativeCaptureController(invoke)
    await adapter.open();await adapter.hide()
    expect(invoke.mock.calls).toEqual([['open_quick_capture'],['hide_quick_capture']])
  })
})
