// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_SOLUM_SETTINGS, mergeSettings } from '../../../packages/core/src/settings/settings'
import type { Bootstrap, MemorySearchHit, RetrievalConfig, SettingsPatch, SolumSettings } from './api'
import { MemoryView } from './components/MemoryView'
import { SettingsModal } from './components/SettingsModal'
import { initializeI18n } from './i18n'
import { initializeTheme } from './theme'
import { memoryBackendFixtures } from './memoryTestFixtures'

let settings: SolumSettings
let requests: { path: string; method: string; body?: SettingsPatch }[]
let responseConfig: RetrievalConfig | undefined
let legacy: boolean
let failSave: boolean

function fixture(): Bootstrap {
  const backends = memoryBackendFixtures()
  return { settings:structuredClone(settings), workspaceDir:'/workspace/solum', models:[], records:[], dashboards:[], evaluatedDashboards:[],
    activeMemorySystem:'memory-forest', memoryBackends:backends, memoryStatuses:backends.map(b=>b.status), memoryProposals:[], jobs:[], runs:[], overlaps:[], channels:[], agentServices:[],
    grokBotMcpConfig:{mcpServers:{solum:{type:'http',url:'http://localhost/mcp'}}}, exclusionRules:{excludeApps:[],excludeNotifications:{apps:[],keywords:[]}}, audit:[],
    repriseStatus:{enabled:false,capturing:false,stage:'staged',platform:'linux',platformSupported:false,nativeBackendAvailable:false,requiredPermissions:[],note:'',config:{enabled:false,captureScreen:true,captureAudio:false,intervalSeconds:10}} }
}

function hit(config: RetrievalConfig): MemorySearchHit {
  return { path:'04-stm/orchard.md', title:'Orchard plan', layer:'stm', line:7, excerpt:'Orchard planning 메모리 notes.', score:0.81, system:'memory-forest',
    ...(!legacy && { scoreBreakdown: { mode:config.mode, keyword:0.9, vector:0.65, hierarchy:0.5,
      rerank:config.rerank ? 0.05 : 0, final:0.81, matchedTerms:['orchard','planning'], reranked:config.rerank } }) }
}

beforeEach(()=>{
  settings = structuredClone(DEFAULT_SOLUM_SETTINGS)
  settings.general.language = 'en'
  requests = []; responseConfig = undefined; legacy = false; failSave = false
  localStorage.clear()
  window.matchMedia = vi.fn(()=>Object.assign(new EventTarget(),{matches:false})) as unknown as typeof window.matchMedia
  HTMLDialogElement.prototype.showModal = function(){ this.open = true }
  HTMLDialogElement.prototype.close = function(){ this.open = false }
  act(()=>{ initializeI18n().syncFromSettings(settings.general); initializeTheme().syncFromSettings(settings.appearance) })
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => {
    const path = new URL(url,'http://localhost').pathname
    const body = init.body ? JSON.parse(String(init.body)) as SettingsPatch : undefined
    requests.push({path,method:init.method!,body})
    if (path === '/api/settings' && init.method === 'PATCH') {
      if (failSave) return new Response(JSON.stringify({error:'Offline'}),{status:503})
      settings = mergeSettings(settings,body!)
      return new Response(JSON.stringify({settings,applied:['memory.retrieval']}))
    }
    if (path === '/api/memory/search') {
      const config = responseConfig ?? settings.memory.retrieval
      return new Response(JSON.stringify({hits:[hit(config)],...(!legacy && {retrieval:config})}))
    }
    throw new Error('Unexpected request: '+path)
  }))
})
afterEach(()=>{cleanup();vi.restoreAllMocks();vi.unstubAllGlobals()})

const saved = () => waitFor(()=>expect(document.querySelector('.settings-footer [role="status"]')?.textContent).toMatch(/Saved|저장됨/))
const modal = () => render(<SettingsModal data={fixture()} initialTab="memory" close={vi.fn()} onSettings={vi.fn()}/> )
const editNumber = async (name:string,value:string) => {
  const input = screen.getByRole('spinbutton',{name})
  fireEvent.change(input,{target:{value}}); fireEvent.blur(input); await saved()
}
const searchMemory = () => fireEvent.change(screen.getByRole('searchbox'),{target:{value:'orchard planning'}})

describe('retrieval settings over the HTTP API',()=>{
  it('saves modes, weights, top-K and rerank with partial PATCHes and normalized hints',async()=>{
    modal()
    expect(screen.getByRole('combobox',{name:'Retrieval mode'})).toBeTruthy()
    expect(screen.getByText('Normalized: Keyword 45.0% · Vector 35.0% · Hierarchy 20.0%')).toBeTruthy()
    fireEvent.change(screen.getByRole('combobox',{name:'Retrieval mode'}),{target:{value:'keyword'}}); await saved()
    expect(requests.at(-1)).toMatchObject({path:'/api/settings',method:'PATCH',body:{memory:{retrieval:{mode:'keyword'}}}})
    expect(screen.getByRole('spinbutton',{name:'Vector weight'}).matches(':disabled')).toBe(true)
    for (const mode of ['vector','hierarchy','hybrid']) {
      fireEvent.change(screen.getByRole('combobox',{name:'Retrieval mode'}),{target:{value:mode}}); await saved()
      expect(settings.memory.retrieval.mode).toBe(mode)
    }
    expect(screen.getByRole('spinbutton',{name:'Vector weight'}).matches(':disabled')).toBe(false)
    await editNumber('Vector weight','0.70')
    expect(requests.at(-1)?.body).toEqual({memory:{retrieval:{weights:{vector:0.7}}}})
    expect(settings.memory.retrieval.weights).toEqual({keyword:0.45,vector:0.7,hierarchy:0.2})
    expect(screen.getByText('Normalized: Keyword 33.3% · Vector 51.9% · Hierarchy 14.8%')).toBeTruthy()
    await editNumber('Keyword weight','0.60'); await editNumber('Vector weight','0.25'); await editNumber('Hierarchy weight','0.15')
    expect(screen.getByText('Normalized: Keyword 60.0% · Vector 25.0% · Hierarchy 15.0%')).toBeTruthy()
    await editNumber('Top-K results','7')
    expect(requests.at(-1)?.body).toEqual({memory:{retrieval:{topK:7}}})
    fireEvent.click(screen.getByRole('switch',{name:'Rerank results'})); await saved()
    expect(requests.at(-1)?.body).toEqual({memory:{retrieval:{rerank:false}}})
    expect(settings.memory.retrieval).toEqual({mode:'hybrid',weights:{keyword:0.6,vector:0.25,hierarchy:0.15},topK:7,rerank:false})
    expect(settings.memory.defaultSearchLimit).toBe(20)
  })

  it('keeps invalid numeric edits local and displays equal normalized weights at zero',async()=>{
    modal()
    for (const [name,value] of [['Top-K results','0'],['Top-K results','101'],['Top-K results','1.5'],['Top-K results',''],['Vector weight','1.01'],['Hierarchy weight','-0.01']]) {
      await editNumber(name,value)
    }
    expect(requests).toEqual([])
    for (const name of ['Keyword weight','Vector weight','Hierarchy weight']) await editNumber(name,'0')
    expect(screen.getByText('Normalized: Keyword 33.3% · Vector 33.3% · Hierarchy 33.3%')).toBeTruthy()
    expect((screen.getByRole('spinbutton',{name:'Vector weight'}) as HTMLInputElement).value).toBe('0.00')
  })

  it('rolls back retrieval controls on a failed save',async()=>{
    failSave = true; modal()
    fireEvent.change(screen.getByRole('combobox',{name:'Retrieval mode'}),{target:{value:'vector'}})
    await screen.findByRole('alert')
    expect((screen.getByRole('combobox',{name:'Retrieval mode'}) as HTMLSelectElement).value).toBe('hybrid')
    expect(screen.getByRole('spinbutton',{name:'Vector weight'}).matches(':disabled')).toBe(false)
    failSave = false
    fireEvent.click(screen.getByRole('switch',{name:'Rerank results'})); await saved()
    expect(settings.memory.retrieval.rerank).toBe(false)
  })

  it('localizes and saves every retrieval control in Korean',async()=>{
    settings.general.language = 'ko'; act(()=>initializeI18n().syncFromSettings(settings.general)); modal()
    expect(screen.getByText('검색 파이프라인')).toBeTruthy()
    expect(screen.getByRole('option',{name:'하이브리드 (기본값)'})).toBeTruthy()
    expect(screen.getByRole('option',{name:'계층 탐색'})).toBeTruthy()
    expect(screen.getByText('검색 요소별 가중치')).toBeTruthy()
    expect(screen.getByText('정규화 비율: 키워드 45.0% · 벡터 35.0% · 계층 20.0%')).toBeTruthy()
    await editNumber('키워드 가중치','0.50'); await editNumber('벡터 가중치','0.30'); await editNumber('계층 가중치','0.20')
    await editNumber('최대 검색 결과 수','8')
    fireEvent.change(screen.getByRole('combobox',{name:'검색 방식'}),{target:{value:'hierarchy'}}); await saved()
    fireEvent.click(screen.getByRole('switch',{name:'검색 결과 재정렬'})); await saved()
    expect(settings.memory.retrieval).toMatchObject({mode:'hierarchy',topK:8,rerank:false})
    expect(requests.every(request=>request.method==='PATCH' && request.path==='/api/settings')).toBe(true)
  })
})

describe('memory retrieval presentation',()=>{
  it('keeps results calm and exposes scores, matched terms and source in a closed disclosure',async()=>{
    render(<MemoryView data={fixture()} refresh={vi.fn()}/> )
    expect(screen.getByLabelText('Retrieval pipeline').textContent).toBe('Hybrid · Rerank · Top 10')
    searchMemory(); await screen.findByText('Orchard plan')
    expect(screen.getByText('Orchard planning 메모리 notes.')).toBeTruthy()
    const summary = screen.getByText('Score details'), details = summary.closest('details')!
    expect(details.open).toBe(false)
    fireEvent.click(summary); expect(details.open).toBe(true)
    const scores = within(details)
    for (const label of ['Final score','Mode','Keyword (BM25)','Vector','Hierarchy','Rerank delta','Matched terms']) expect(scores.getByText(label)).toBeTruthy()
    for (const value of ['0.8100','0.9000','0.6500','0.5000','+0.0500','orchard, planning','04-stm/orchard.md · Line 7']) expect(scores.getByText(value)).toBeTruthy()
    fireEvent.click(summary); expect(details.open).toBe(false)
  })

  it('uses returned live configuration and reruns an existing query when configured settings change',async()=>{
    const data = fixture()
    responseConfig = {...settings.memory.retrieval,mode:'vector',topK:4,rerank:false}
    const view = render(<MemoryView data={data} refresh={vi.fn()}/> )
    searchMemory(); await screen.findByText('Orchard plan')
    expect(screen.getByLabelText('Retrieval pipeline').textContent).toBe('Vector · Top 4')
    expect(screen.queryByText('Rerank delta')).toBeNull()
    const count = requests.length
    responseConfig = undefined
    settings = mergeSettings(settings,{memory:{retrieval:{mode:'keyword',topK:2,rerank:true}}})
    view.rerender(<MemoryView data={fixture()} refresh={vi.fn()}/> )
    await waitFor(()=>expect(requests.length).toBe(count+1))
    expect(screen.getByLabelText('Retrieval pipeline').textContent).toBe('Keyword / BM25 · Rerank · Top 2')
    expect((screen.getByRole('searchbox') as HTMLInputElement).value).toBe('orchard planning')
  })

  it('supports older daemon responses without retrieval metadata or score details',async()=>{
    legacy = true
    render(<MemoryView data={fixture()} refresh={vi.fn()}/> )
    searchMemory(); await screen.findByText('Orchard plan')
    expect(screen.getByText('Source details')).toBeTruthy()
    expect(screen.queryByText('Score details')).toBeNull()
    expect(screen.getByLabelText('Retrieval pipeline').textContent).toBe('Hybrid · Rerank · Top 10')
  })

  it('localizes the pipeline pill and score disclosure in Korean',async()=>{
    settings.general.language='ko'; act(()=>initializeI18n().syncFromSettings(settings.general))
    render(<MemoryView data={fixture()} refresh={vi.fn()}/> )
    expect(screen.getByLabelText('검색 파이프라인').textContent).toBe('하이브리드 · 재정렬 · 최대 10개')
    searchMemory(); await screen.findByText('Orchard plan')
    const summary = screen.getByText('점수 상세'), details = summary.closest('details')!
    expect(details.open).toBe(false); fireEvent.click(summary); expect(details.open).toBe(true)
    for (const label of ['최종 점수','방식','키워드 (BM25)','벡터','계층','재정렬 가산점','일치 검색어','04-stm/orchard.md · 7행']) expect(within(details).getByText(label)).toBeTruthy()
  })
})
