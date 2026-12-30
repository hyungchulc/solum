// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { api, apiOf, showWorkspace } from './api'
import { createSidebarPreset, type LayoutPresetId } from '../../../packages/core/src/settings/layoutPresets'
import { sidebarAnswer, sidebarPresetOf, sidebarSections, useSidebarPresets } from './sidebarPresets'
const entry=(preset:LayoutPresetId)=>({kind:'sidebar',presetId:preset,layout:createSidebarPreset(preset),usedDefault:preset==='default'})
const pages=(preset:LayoutPresetId)=>sidebarSections(createSidebarPreset(preset)).flatMap(section=>section.items.flatMap(item=>item.target.kind==='page'?[item.target.page]:[]))
afterEach(()=>{cleanup();showWorkspace(undefined);vi.unstubAllGlobals();vi.restoreAllMocks()})
describe('sidebar preset integration',()=>{
  it('honors current navigation without reviving retired Search or duplicating footer Usage',()=>{
    expect(pages('minimal')).toEqual(['home','connections','security'])
    expect(pages('default')).toEqual(['home','onedb','memory','meetings','scheduler','rules','connections','security'])
    expect(pages('focus')).toEqual(['home','onedb','memory','meetings','scheduler','connections','security'])
  })
  it('rejects malformed, mismatched or incomplete responses',()=>{
    expect(sidebarAnswer(entry('minimal'),'minimal')).toEqual(createSidebarPreset('minimal'))
    expect(sidebarAnswer(entry('focus'),'minimal')).toBeUndefined()
    expect(sidebarAnswer({...entry('minimal'),layout:entry('focus').layout},'minimal')).toBeUndefined()
    expect(sidebarAnswer({...entry('minimal'),layout:{version:1,sections:[]}})).toBeUndefined()
    expect(sidebarAnswer({...entry('minimal'),kind:'dashboard'})).toBeUndefined()
  })
  it('binds the real request to the workspace and the explicit settings-change header',async()=>{
    showWorkspace('synthetic')
    const fetchMock=vi.fn(async()=>new Response(JSON.stringify(entry('minimal')),{status:200}))
    vi.stubGlobal('fetch',fetchMock)
    const bound=apiOf('synthetic');const signal=new AbortController().signal
    await bound.sidebarLayout(signal);await bound.resetSidebarPreset('minimal',signal)
    expect(fetchMock).toHaveBeenNthCalledWith(1,'/api/layouts/sidebar',expect.objectContaining({method:'GET',signal,headers:{'X-Solum-Workspace':'synthetic'}}))
    expect(fetchMock).toHaveBeenNthCalledWith(2,'/api/layouts/sidebar/reset',expect.objectContaining({method:'POST',signal,headers:{'Content-Type':'application/json','X-Solum-Workspace':'synthetic','X-Solum-Request':'1'},body:JSON.stringify({presetId:'minimal'})}))
    showWorkspace('different');await expect(bound.resetSidebarPreset('minimal')).rejects.toThrow();expect(fetchMock).toHaveBeenCalledTimes(2)
  })
  it('ignores an abandoned workspace read and write, retains verified state on malformed response',async()=>{
    let oldRead:(value:unknown)=>void=()=>{}, oldWrite:(value:unknown)=>void=()=>{}
    vi.spyOn(api,'sidebarLayout').mockImplementationOnce(()=>new Promise(resolve=>{oldRead=resolve})).mockResolvedValue(entry('focus'))
    const write=vi.spyOn(api,'resetSidebarPreset').mockImplementationOnce(()=>new Promise(resolve=>{oldWrite=resolve})).mockResolvedValue({bad:true})
    const {result,rerender}=renderHook(({scope})=>useSidebarPresets(scope),{initialProps:{scope:'a'}})
    rerender({scope:'b'});await waitFor(()=>expect(result.current.status).toBe('ready'))
    expect(sidebarPresetOf(result.current.layout)).toBe('focus')
    await act(async()=>{oldRead(entry('minimal'))});expect(sidebarPresetOf(result.current.layout)).toBe('focus')
    let pending:Promise<boolean>|undefined;act(()=>{pending=result.current.apply('minimal')})
    expect(write).toHaveBeenCalledOnce();rerender({scope:'c'});await waitFor(()=>expect(result.current.status).toBe('ready'))
    await act(async()=>{oldWrite(entry('minimal'));await pending});expect(sidebarPresetOf(result.current.layout)).toBe('focus')
    await act(async()=>{expect(await result.current.apply('minimal')).toBe(false)})
    expect(result.current.status).toBe('unverified');expect(sidebarPresetOf(result.current.layout)).toBe('focus')
    await act(async()=>{await result.current.reload()});expect(result.current.status).toBe('ready')
  })
})
