// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest'
import { createNativeNoticeController } from './nativeNotices'

function fixture(native = true) {
  const data = new Map<string,string>()
  const storage = {g: vi.fn((key:string)=>data.get(key)??null), s:vi.fn((key:string,value:string)=>{data.set(key,value)})}
  const plugin = {isPermissionGranted:vi.fn(async()=>true),requestPermission:vi.fn(async()=> 'granted'),showGenericNotice:vi.fn(async(_locale:string)=>{})}
  const controller = createNativeNoticeController({isNative:()=>native, storage:{getItem:storage.g,setItem:storage.s}, load:async()=>plugin})
  return {data,storage,plugin,controller}
}
describe('native notices opt-in',()=>{
  it('never requests permission or sends in a browser, even with persisted consent',async()=>{
    const {controller,plugin,data}=fixture(false)
    data.set('solum.native-notices.enabled','true')
    expect(await controller.setEnabled(true)).toBe('unavailable')
    await controller.observe(true,'en')
    expect(plugin.isPermissionGranted).not.toHaveBeenCalled()
    expect(plugin.requestPermission).not.toHaveBeenCalled()
    expect(plugin.showGenericNotice).not.toHaveBeenCalled()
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
    expect(plugin.showGenericNotice).toHaveBeenCalledExactlyOnceWith('ko')
    await controller.observe(true,'ja')
    expect(plugin.showGenericNotice).toHaveBeenLastCalledWith('ja')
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
})
