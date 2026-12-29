import { describe, expect, it, vi } from 'vitest'
import { createLoginItemController, type LoginItemAdapter, type LoginItemStatus } from './loginItem'

function fake(initial: LoginItemStatus = 'disabled') {
  let status = initial
  const adapter: LoginItemAdapter = {
    readStatus: vi.fn(async () => status),
    setEnabled: vi.fn(async enabled => {status = enabled ? 'enabled' : 'disabled'}),
  }
  return {adapter, changeStatus(next: LoginItemStatus){status = next}}
}

describe('device-local login item controller (no native OS calls)',()=>{
  it('does not register or even read on construction; browser is unsupported',async()=>{
    const {adapter}=fake()
    const controller=createLoginItemController(adapter)
    expect(controller.getSnapshot()).toEqual({status:'unknown',busy:false})
    expect(adapter.readStatus).not.toHaveBeenCalled()
    expect(adapter.setEnabled).not.toHaveBeenCalled()
    const browser=createLoginItemController()
    expect(browser.getSnapshot()).toEqual({status:'unsupported',busy:false})
    expect(await browser.refresh()).toEqual({status:'unsupported',outcome:'unavailable'})
    expect(await browser.setEnabled(true)).toEqual({status:'unsupported',outcome:'unavailable'})
  })

  it('reflects existing OS state on refresh/relaunch without changing it, including external changes',async()=>{
    const {adapter,changeStatus}=fake('enabled')
    const first=createLoginItemController(adapter)
    expect(await first.refresh()).toEqual({status:'enabled',outcome:'observed'})
    changeStatus('disabled')
    expect(await first.refresh()).toEqual({status:'disabled',outcome:'observed'})
    changeStatus('enabled')
    const relaunched=createLoginItemController(adapter)
    expect(await relaunched.refresh()).toEqual({status:'enabled',outcome:'observed'})
    expect(adapter.setEnabled).not.toHaveBeenCalled()
  })

  it('only an explicit change requests the OS action and confirms actual state; repeats are no-ops',async()=>{
    const {adapter}=fake()
    const controller=createLoginItemController(adapter)
    expect(await controller.setEnabled(true)).toEqual({status:'enabled',outcome:'applied'})
    expect(await controller.setEnabled(true)).toEqual({status:'enabled',outcome:'unchanged'})
    expect(await controller.setEnabled(false)).toEqual({status:'disabled',outcome:'applied'})
    expect(adapter.setEnabled).toHaveBeenCalledTimes(2)
    expect(adapter.setEnabled).toHaveBeenNthCalledWith(1,true)
    expect(adapter.setEnabled).toHaveBeenNthCalledWith(2,false)
    expect(adapter.readStatus).toHaveBeenCalledTimes(5)
  })

  it('keeps the observed previous state when registration is refused, never an optimistic toggle',async()=>{
    const {adapter}=fake('disabled')
    vi.mocked(adapter.setEnabled).mockResolvedValue(undefined)
    const controller=createLoginItemController(adapter)
    expect(await controller.setEnabled(true)).toEqual({status:'disabled',outcome:'refused'})
    vi.mocked(adapter.setEnabled).mockRejectedValue(new Error('synthetic private details'))
    const result=await controller.setEnabled(true)
    expect(result).toEqual({status:'disabled',outcome:'refused'})
    expect(JSON.stringify(result)).not.toContain('private details')
    const enabled=fake('enabled')
    vi.mocked(enabled.adapter.setEnabled).mockRejectedValue(new Error('cannot unregister'))
    expect(await createLoginItemController(enabled.adapter).setEnabled(false)).toEqual({status:'enabled',outcome:'refused'})
  })

  it('models required system approval without retrying registration, and allows explicit revoke',async()=>{
    const {adapter,changeStatus}=fake('disabled')
    vi.mocked(adapter.setEnabled).mockImplementation(async enabled=>changeStatus(enabled?'requires-approval':'disabled'))
    const controller=createLoginItemController(adapter)
    expect(await controller.setEnabled(true)).toEqual({status:'requires-approval',outcome:'approval-required'})
    expect(await controller.setEnabled(true)).toEqual({status:'requires-approval',outcome:'approval-required'})
    expect(adapter.setEnabled).toHaveBeenCalledTimes(1)
    expect(await controller.setEnabled(false)).toEqual({status:'disabled',outcome:'applied'})
    expect(adapter.setEnabled).toHaveBeenLastCalledWith(false)
  })

  it('does not attempt a change when the native status is unavailable, malformed or read fails',async()=>{
    for (const status of ['unsupported',false,null,undefined,{enabled:true}]) {
      const {adapter}=fake()
      vi.mocked(adapter.readStatus).mockResolvedValue(status)
      const controller=createLoginItemController(adapter)
      expect(await controller.setEnabled(true)).toEqual(status==='unsupported'?{status,outcome:'unavailable'}:{status:'unknown',outcome:'unverified'})
      expect(adapter.setEnabled).not.toHaveBeenCalled()
    }
    const {adapter}=fake()
    vi.mocked(adapter.readStatus).mockRejectedValue(new Error('not supported'))
    expect(await createLoginItemController(adapter).setEnabled(false)).toEqual({status:'unknown',outcome:'unverified'})
    expect(adapter.setEnabled).not.toHaveBeenCalled()
  })

  it('marks a failed re-read unverified and handles an OS change despite an adapter error truthfully',async()=>{
    const {adapter}=fake('disabled')
    vi.mocked(adapter.readStatus).mockResolvedValueOnce('disabled').mockRejectedValueOnce(new Error('read failed'))
    const controller=createLoginItemController(adapter)
    expect(await controller.setEnabled(true)).toEqual({status:'unknown',outcome:'unverified'})
    vi.mocked(adapter.readStatus).mockResolvedValueOnce('disabled').mockResolvedValueOnce('enabled')
    vi.mocked(adapter.setEnabled).mockRejectedValueOnce(new Error('request error'))
    expect(await controller.setEnabled(true)).toEqual({status:'enabled',outcome:'observed'})
  })

  it('refuses overlapping read/write actions without queuing a later opt-in',async()=>{
    const {adapter}=fake('disabled')
    let release!:()=>void
    vi.mocked(adapter.setEnabled).mockImplementationOnce(()=>new Promise<void>(resolve=>{release=resolve}))
    const controller=createLoginItemController(adapter)
    const pending=controller.setEnabled(true)
    await Promise.resolve();await Promise.resolve()
    expect(controller.getSnapshot().busy).toBe(true)
    expect(await controller.setEnabled(false)).toEqual({status:'disabled',outcome:'busy'})
    expect(await controller.refresh()).toEqual({status:'disabled',outcome:'busy'})
    release()
    expect(await pending).toEqual({status:'disabled',outcome:'refused'})
    expect(controller.getSnapshot()).toEqual({status:'disabled',busy:false})
    expect(adapter.setEnabled).toHaveBeenCalledExactlyOnceWith(true)
  })
})
