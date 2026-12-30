// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest'
import { createNativeNoticeController } from './nativeNotices'

function fixture(native = true) {
  const data = new Map<string,string>()
  const storage = {g: vi.fn((key:string)=>data.get(key)??null), s: vi.fn((key:string,value:string)=>{data.set(key,value)})}
  const listeners: { action?: (event:{actionId?:unknown;notification?:{id?:unknown}})=>void; unregister: ReturnType<typeof vi.fn> }[] = []
  const plugin = {
    isPermissionGranted:vi.fn(async()=>true),
    requestPermission:vi.fn(async()=> 'granted'),
    showGenericNotice:vi.fn(async(_locale:string,_id:number)=>{}),
    onAction:vi.fn(async(cb:(event:{actionId?:unknown;notification?:{id?:unknown}})=>void)=>{
      const entry = { action: cb, unregister: vi.fn(async()=>{}) }
      listeners.push(entry)
      return { unregister: entry.unregister }
    }),
  }
  const controller = createNativeNoticeController({isNative:()=>native, storage:{getItem:storage.g,setItem:storage.s}, load:async()=>plugin})
  const tap = (actionId='tap', at=listeners.length-1, id?:unknown) => listeners[at]?.action?.({actionId,...(id!==undefined&&{notification:{id}})})
  return {data,storage,plugin,controller,listeners,tap}
}
describe('native notices opt-in',()=>{
  it('never requests permission or sends in a browser, even with persisted consent',async()=>{
    const {controller,plugin,data}=fixture(false)
    data.set('solum.native-notices.enabled','true')
    expect(await controller.setEnabled(true)).toBe('unavailable')
    await controller.observe(true,'en')
    const tapped=vi.fn();controller.onTap(tapped)
    expect(plugin.isPermissionGranted).not.toHaveBeenCalled()
    expect(plugin.requestPermission).not.toHaveBeenCalled()
    expect(plugin.showGenericNotice).not.toHaveBeenCalled()
    expect(plugin.onAction).not.toHaveBeenCalled()
    expect(tapped).not.toHaveBeenCalled()
  })
  it('defaults off; only an explicit opt-in can request permission; no backlog on first observation',async()=>{
    const {controller,plugin}=fixture()
    expect(controller.enabled()).toBe(false)
    await controller.observe(true,'en')
    expect(plugin.isPermissionGranted).not.toHaveBeenCalled()
    plugin.isPermissionGranted.mockResolvedValueOnce(false)
    expect(await controller.setEnabled(true)).toBe('enabled')
    expect(plugin.requestPermission).toHaveBeenCalledOnce()
    await controller.observe(true,'en')
    expect(plugin.showGenericNotice).not.toHaveBeenCalled()
    await controller.observe(true,'ko')
    expect(plugin.showGenericNotice).toHaveBeenCalledExactlyOnceWith('ko',expect.any(Number))
    await controller.observe(true,'ja')
    expect(plugin.showGenericNotice).toHaveBeenLastCalledWith('ja',expect.any(Number))
    await controller.setEnabled(false)
    await controller.observe(true,'ko')
    expect(plugin.showGenericNotice).toHaveBeenCalledTimes(2)
  })
  it('keeps consent off if permission denied or storage cannot save',async()=>{
    const {controller,plugin,storage}=fixture()
    plugin.isPermissionGranted.mockResolvedValue(false)
    plugin.requestPermission.mockResolvedValue('denied')
    expect(await controller.setEnabled(true)).toBe('denied')
    expect(controller.enabled()).toBe(false)
    plugin.isPermissionGranted.mockResolvedValue(true)
    storage.s.mockImplementation(()=>{throw Error('write failed')})
    expect(await controller.setEnabled(true)).toBe('unavailable')
    expect(controller.enabled()).toBe(false)
  })
  it('discards notification when permission revoked or consent changes during check',async()=>{
    const {controller,plugin}=fixture()
    await controller.setEnabled(true);await controller.observe(false,'en')
    plugin.isPermissionGranted.mockResolvedValueOnce(false)
    await controller.observe(true,'en')
    expect(plugin.showGenericNotice).not.toHaveBeenCalled()
    expect(plugin.requestPermission).not.toHaveBeenCalled()
    let settle!: (value:boolean)=>void
    plugin.isPermissionGranted.mockImplementationOnce(()=>new Promise(resolve=>{settle=resolve}))
    const pending=controller.observe(true,'en');await Promise.resolve()
    await controller.setEnabled(false);settle(true);await pending
    expect(plugin.showGenericNotice).not.toHaveBeenCalled()
  })
  it('does not send after the workspace view is replaced while checking permission',async()=>{
    const {controller,plugin}=fixture()
    await controller.setEnabled(true);await controller.observe(false,'en')
    let current=true, settle!: (value:boolean)=>void
    plugin.isPermissionGranted.mockImplementationOnce(()=>new Promise(resolve=>{settle=resolve}))
    const pending=controller.observe(true,'en',()=>current);await Promise.resolve();current=false;settle(true);await pending
    expect(plugin.showGenericNotice).not.toHaveBeenCalled()
  })
  it('registers its click listener before the first notification, and only an opted-in tap reaches the app',async()=>{
    const {controller,plugin,listeners,tap}=fixture()
    const tapped=vi.fn()
    const stop=controller.onTap(tapped)
    await Promise.resolve()
    // Nothing was opted in, so no listener was registered and nothing can be clicked.
    expect(plugin.onAction).not.toHaveBeenCalled()
    await controller.setEnabled(true)
    expect(plugin.onAction).toHaveBeenCalledOnce()
    // Before showing a notification the listener exists again; a click on the notification itself is `tap`.
    plugin.onAction.mockClear()
    await controller.observe(false,'en')
    await controller.observe(true,'en')
    expect(plugin.onAction).not.toHaveBeenCalled()
    expect(plugin.showGenericNotice).toHaveBeenCalledOnce()
    tap('tap')
    expect(tapped).toHaveBeenCalledOnce()
    tap('other')
    expect(tapped).toHaveBeenCalledOnce()
    // Turning consent off removes the listener; a late tap does nothing.
    const first=listeners[0]!
    await controller.setEnabled(false)
    expect(first.unregister).toHaveBeenCalledOnce()
    tap('tap',0)
    expect(tapped).toHaveBeenCalledOnce()
    // Subscribing again after opting in registers a fresh listener.
    await controller.setEnabled(true)
    expect(plugin.onAction).toHaveBeenCalledTimes(1)
    tap('tap')
    expect(tapped).toHaveBeenCalledTimes(2)
    stop()
    tap('tap')
    expect(tapped).toHaveBeenCalledTimes(2)
  })
  it('tells by the number that comes back which notices a clicked notification was for, and gives the system nothing else',async()=>{
    const {controller,plugin,tap}=fixture(),tapped=vi.fn()
    controller.onTap(tapped)
    await controller.setEnabled(true);await controller.observe(false,'en')
    await controller.observe(true,'en',()=>true,['task:one'])
    await controller.observe(true,'en',()=>true,['run:two','run:three'])
    const [first,second]=plugin.showGenericNotice.mock.calls.map(([,id])=>id)
    expect(plugin.showGenericNotice.mock.calls).toEqual([['en',expect.any(Number)],['en',first!+1]])
    // It has to fit where the plugin keeps it.
    expect(Number.isInteger(first)&&first!>=0&&first!<2**31-1_000_000).toBe(true)
    tap('tap',0,second);tap('tap',0,first)
    expect(tapped.mock.calls).toEqual([[['run:two','run:three']],[['task:one']]])
    // Of a window before this one, or without a number: nobody knows.
    tapped.mockClear();tap('tap',0,first!-1);tap('tap',0,'x');tap('tap')
    expect(tapped.mock.calls).toEqual([[[]],[[]],[[]]])
  })
  it('registers the click listener before showing a notice on a fresh start with saved consent',async()=>{
    const {controller,plugin,data,tap}=fixture()
    data.set('solum.native-notices.enabled','true')
    const tapped=vi.fn()
    controller.onTap(tapped)
    await controller.observe(false,'en')
    await controller.observe(true,'en')
    expect(plugin.onAction).toHaveBeenCalledOnce()
    expect(plugin.showGenericNotice).toHaveBeenCalledOnce()
    expect(plugin.onAction.mock.invocationCallOrder[0]).toBeLessThan(plugin.showGenericNotice.mock.invocationCallOrder[0])
    tap('tap')
    expect(tapped).toHaveBeenCalledOnce()
  })
  it('keeps showing notices when the click listener cannot be registered',async()=>{
    const {controller,plugin}=fixture()
    plugin.onAction.mockRejectedValueOnce(new Error('No action listener'))
    await controller.setEnabled(true)
    expect(controller.enabled()).toBe(true)
    await controller.observe(false,'en')
    await controller.observe(true,'en')
    expect(plugin.showGenericNotice).toHaveBeenCalledOnce()
  })
  it('removes a registration that resolves after consent changed, and keeps exactly one fresh listener',async()=>{
    const {controller,plugin,listeners,tap}=fixture()
    const tapped=vi.fn()
    controller.onTap(tapped)
    // The first registration hangs, then consent is switched off and on again before it answers.
    let resolveOld!: (value:{unregister:ReturnType<typeof vi.fn>})=>void
    let oldAction: ((event:{actionId?:unknown})=>void)|undefined
    plugin.onAction.mockImplementationOnce(cb=>{ oldAction=cb; return new Promise<{unregister:ReturnType<typeof vi.fn>}>(resolve=>{ resolveOld=resolve }) })
    const oldTap = (actionId='tap') => oldAction?.({actionId})
    const enabling=controller.setEnabled(true)
    await vi.waitFor(()=>expect(oldAction).toBeTypeOf('function'))
    expect(plugin.onAction).toHaveBeenCalledTimes(1)
    await controller.setEnabled(false)
    expect(await controller.setEnabled(true)).toBe('enabled')
    expect(plugin.onAction).toHaveBeenCalledTimes(2)
    // A tap on the fresh listener works exactly once.
    tap('tap',0)
    expect(tapped).toHaveBeenCalledOnce()
    // The old registration now answers: it belongs to a past consent generation and is removed on arrival.
    const oldUnregister=vi.fn(async()=>{})
    resolveOld({unregister:oldUnregister})
    await enabling
    expect(oldUnregister).toHaveBeenCalledOnce()
    // Neither the old callback nor a stale entry can open the notices again.
    oldTap()
    expect(tapped).toHaveBeenCalledOnce()
    tap('tap',0)
    expect(tapped).toHaveBeenCalledTimes(2)
    // A fresh disable removes only the fresh listener.
    const fresh=listeners[0]!
    await controller.setEnabled(false)
    expect(fresh.unregister).toHaveBeenCalledOnce()
    tap('tap',0); oldTap()
    expect(tapped).toHaveBeenCalledTimes(2)
  })
  it('does not let a failing unregister leave a second live tap or block a new enable',async()=>{
    const {controller,plugin,listeners,tap}=fixture()
    const tapped=vi.fn()
    controller.onTap(tapped)
    await controller.setEnabled(true)
    const first=listeners[0]!
    first.unregister.mockRejectedValueOnce(new Error('Already gone'))
    expect(await controller.setEnabled(false)).toBe('disabled')
    expect(first.unregister).toHaveBeenCalledOnce()
    // The old callback would still be delivered if the OS kept the listener; it must be inert after consent ended.
    tap('tap',0)
    expect(tapped).not.toHaveBeenCalled()
    expect(await controller.setEnabled(true)).toBe('enabled')
    expect(plugin.onAction).toHaveBeenCalledTimes(2)
    tap('tap',1); tap('tap',0)
    expect(tapped).toHaveBeenCalledOnce()
    await controller.setEnabled(false)
    tap('tap',1); tap('tap',0)
    expect(tapped).toHaveBeenCalledOnce()
  })
})
