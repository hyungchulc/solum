// @vitest-environment jsdom
import { StrictMode } from 'react'
import { act,cleanup,renderHook,waitFor } from '@testing-library/react'
import {afterEach,beforeEach,expect,it,vi} from 'vitest'
import {api,showWorkspace} from './api'
import {QUOTA_FOREGROUND_COOLDOWN_MS,useSubscriptionQuotas} from './useSubscriptionQuotas'
import type {QuotaStatus} from '../../../packages/core/src/models/quotaStatus'
const row=(model:string,usedPct=20):QuotaStatus=>({model,at:new Date().toISOString(),signedIn:true,supported:true,readings:[{model,at:new Date().toISOString(),window:'seven_day',usedPct,over:false,reached:false,room:false}]})
beforeEach(()=>{showWorkspace('a');vi.spyOn(api,'subscriptionQuotas').mockResolvedValue([row('codex')])})
afterEach(()=>{cleanup();vi.restoreAllMocks()})
it('starts only after onboarding, deduplicates focus/visibility, and allows explicit refresh',async()=>{
  const {result,rerender}=renderHook(({completed})=>useSubscriptionQuotas('a',completed,['codex']),{initialProps:{completed:false}})
  expect(api.subscriptionQuotas).not.toHaveBeenCalled()
  rerender({completed:true})
  await waitFor(()=>expect(result.current.results?.[0]?.signedIn).toBe(true))
  expect(api.subscriptionQuotas).toHaveBeenCalledTimes(1)
  expect(vi.mocked(api.subscriptionQuotas).mock.calls[0]?.[1]).toBe(true)
  act(()=>{window.dispatchEvent(new Event('focus'));document.dispatchEvent(new Event('visibilitychange'))})
  expect(api.subscriptionQuotas).toHaveBeenCalledTimes(1)
  act(()=>result.current.refresh())
  await waitFor(()=>expect(result.current.busy).toBe(false))
  expect(api.subscriptionQuotas).toHaveBeenCalledTimes(2)
  expect(vi.mocked(api.subscriptionQuotas).mock.calls[1]?.[1]).toBe(false)
  const now=Date.now()
  vi.spyOn(Date,'now').mockReturnValue(now+QUOTA_FOREGROUND_COOLDOWN_MS+1)
  act(()=>{window.dispatchEvent(new Event('focus'));window.dispatchEvent(new Event('focus'))})
  await waitFor(()=>expect(result.current.busy).toBe(false))
  expect(api.subscriptionQuotas).toHaveBeenCalledTimes(3)
})
it('fresh workspace and remount obtain fresh status, abort stale and do not retain account-bound values',async()=>{
  let finish!:(rows:QuotaStatus[])=>void
  vi.mocked(api.subscriptionQuotas).mockImplementationOnce(()=>new Promise(resolve=>{finish=resolve}))
  const {result,rerender,unmount}=renderHook(({workspace})=>useSubscriptionQuotas(workspace,true,['codex']),{initialProps:{workspace:'a'}})
  await waitFor(()=>expect(result.current.busy).toBe(true))
  const oldSignal=vi.mocked(api.subscriptionQuotas).mock.calls[0]![0]!
  showWorkspace('b');rerender({workspace:'b'})
  expect(oldSignal.aborted).toBe(true)
  await waitFor(()=>expect(result.current.results?.[0]?.readings[0]?.usedPct).toBe(20))
  await act(async()=>finish([row('codex',99)]))
  expect(result.current.results?.[0]?.readings[0]?.usedPct).toBe(20)
  unmount()
  vi.mocked(api.subscriptionQuotas).mockResolvedValueOnce([{...row('codex'),signedIn:false,readings:[]}])
  const second=renderHook(()=>useSubscriptionQuotas('b',true,['codex']))
  await waitFor(()=>expect(second.result.current.results?.[0]?.signedIn).toBe(false))
  expect(second.result.current.results?.[0]?.readings).toEqual([])
  expect(api.subscriptionQuotas).toHaveBeenCalledTimes(3)
})
it('failed or absent supported data never resurrects past account quotas',async()=>{
  const {result}=renderHook(()=>useSubscriptionQuotas('a',true,['codex','agy']))
  await waitFor(()=>expect(result.current.results?.find(x=>x.model==='codex')?.readings).toHaveLength(1))
  expect(result.current.results?.find(x=>x.model==='agy')).toMatchObject({signedIn:null,readings:[]})
  vi.mocked(api.subscriptionQuotas).mockRejectedValueOnce(new Error('unreachable'))
  act(()=>result.current.refresh())
  await waitFor(()=>expect(result.current.error).toContain('unreachable'))
  expect(result.current.results?.every(x=>x.signedIn===null&&!x.readings.length)).toBe(true)
})

it('StrictMode does not start a discarded mount and automatic refresh does not revive a known signed-out unsupported account',async()=>{
  const {result}=renderHook(()=>useSubscriptionQuotas('a',true,['codex']),{wrapper:StrictMode})
  await waitFor(()=>expect(result.current.busy).toBe(false))
  expect(api.subscriptionQuotas).toHaveBeenCalledTimes(1)
  vi.mocked(api.subscriptionQuotas).mockResolvedValueOnce([row('codex'),{...row('claude'),supported:false,signedIn:false,readings:[]}])
  act(()=>result.current.refresh())
  await waitFor(()=>expect(result.current.results?.find(x=>x.model==='claude')?.signedIn).toBe(false))
  vi.spyOn(Date,'now').mockReturnValue(Date.now()+QUOTA_FOREGROUND_COOLDOWN_MS+1)
  act(()=>window.dispatchEvent(new Event('focus')))
  await waitFor(()=>expect(result.current.busy).toBe(false))
  expect(api.subscriptionQuotas).toHaveBeenCalledTimes(3)
  expect(result.current.results?.find(x=>x.model==='claude')).toMatchObject({supported:false,signedIn:false,readings:[]})
})

it('asks by itself also where only Claude Code, Grok or Cursor is there, for which no row waits',async()=>{
  vi.mocked(api.subscriptionQuotas).mockResolvedValue([row('claude',33)])
  const {result}=renderHook(()=>useSubscriptionQuotas('a',true,[]))
  await waitFor(()=>expect(result.current.results?.[0]?.readings[0]?.usedPct).toBe(33))
  expect(vi.mocked(api.subscriptionQuotas).mock.calls.map(([,automatic])=>automatic)).toEqual([true])
})

it('keeps a last reading throughout an automatic check and offline failure, with its original time',async()=>{
  const saved=row('codex',31)
  vi.mocked(api.subscriptionQuotas).mockResolvedValueOnce([saved])
  const {result}=renderHook(()=>useSubscriptionQuotas('a',true,['codex']))
  await waitFor(()=>expect(result.current.results).toEqual([saved]))
  let reject!:(err:Error)=>void
  vi.mocked(api.subscriptionQuotas).mockImplementationOnce(()=>new Promise((_,no)=>{reject=no}))
  const clock=vi.spyOn(Date,'now').mockReturnValue(Date.now()+QUOTA_FOREGROUND_COOLDOWN_MS+1)
  act(()=>window.dispatchEvent(new Event('focus')))
  expect(result.current.results).toEqual([saved])
  await act(async()=>reject(new Error('offline')))
  expect(result.current.results).toEqual([{...saved,failed:true}])
  expect(result.current.error).toBe('')
  for(const status of [
    {...saved,readings:[],failed:true},
    {...saved,readings:[],signedIn:false},
    {...saved,readings:[],failed:true},
  ]){
    vi.mocked(api.subscriptionQuotas).mockResolvedValueOnce([status])
    clock.mockReturnValue(Date.now()+QUOTA_FOREGROUND_COOLDOWN_MS+1)
    await act(async()=>{window.dispatchEvent(new Event('focus'))})
    if(status.signedIn===false)expect(result.current.results?.[0]?.readings).toEqual([])
  }
  expect(result.current.results?.[0]?.readings).toEqual([])
})

it('drops the prior reading when the daemon observes an account change, even on a failed probe',async()=>{
  const saved=row('codex',31)
  vi.mocked(api.subscriptionQuotas).mockResolvedValueOnce([saved])
  const {result}=renderHook(()=>useSubscriptionQuotas('a',true,['codex']))
  await waitFor(()=>expect(result.current.results).toEqual([saved]))
  const next={...saved,readings:[],failed:true,since:new Date(Date.now()+1).toISOString()}
  vi.mocked(api.subscriptionQuotas).mockResolvedValueOnce([next])
  vi.spyOn(Date,'now').mockReturnValue(Date.now()+QUOTA_FOREGROUND_COOLDOWN_MS+1)
  await act(async()=>{window.dispatchEvent(new Event('focus'))})
  expect(result.current.results).toEqual([next])
})

it('lets an explicit check supersede a passive read and ignores its late response',async()=>{
  const saved=row('codex',40),fresh=row('codex',42)
  vi.mocked(api.subscriptionQuotas).mockResolvedValueOnce([saved])
  const {result}=renderHook(()=>useSubscriptionQuotas('a',true,['codex']))
  await waitFor(()=>expect(result.current.results).toEqual([saved]))
  let finish!:(rows:QuotaStatus[])=>void
  vi.mocked(api.subscriptionQuotas).mockImplementationOnce(()=>new Promise(resolve=>{finish=resolve})).mockResolvedValueOnce([fresh])
  vi.spyOn(Date,'now').mockReturnValue(Date.now()+QUOTA_FOREGROUND_COOLDOWN_MS+1)
  act(()=>window.dispatchEvent(new Event('focus')))
  const signal=vi.mocked(api.subscriptionQuotas).mock.calls.at(-1)![0]!
  await act(async()=>result.current.refresh())
  expect(signal.aborted).toBe(true)
  expect(result.current.results).toEqual([fresh])
  await act(async()=>finish([row('codex',11)]))
  expect(result.current.results).toEqual([fresh])
})
