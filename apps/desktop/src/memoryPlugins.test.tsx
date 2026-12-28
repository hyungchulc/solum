// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useState } from 'react'
import { DEFAULT_SOLUM_SETTINGS, mergeSettings } from '../../../packages/core/src/settings/settings'
import { api, type Bootstrap, type MemoryBackendSummary } from './api'
import { MemoryView } from './components/MemoryView'
import { SettingsModal } from './components/SettingsModal'
import { initializeI18n } from './i18n'
import { initializeTheme } from './theme'
import { memoryBackendFixtures } from './memoryTestFixtures'

const customBackend = (id='my-notes',name='My notes'): MemoryBackendSummary => {
  const base=memoryBackendFixtures()[0]
  return {...base,id,schema:{...base.schema,id,name,builtIn:false,description:'Personal knowledge',templateKind:'markdown-folder'},
    status:{...base.status,kind:id,rootDir:'/memory/'+id},health:{...base.health,rootDir:'/memory/'+id}}
}
function fixture(): Bootstrap {
  const backends=[...memoryBackendFixtures(),customBackend()]
  return {settings:structuredClone(DEFAULT_SOLUM_SETTINGS),workspaceDir:'/workspace/solum',models:[],records:[],dashboards:[],evaluatedDashboards:[],
    activeMemorySystem:'memory-forest',memoryBackends:backends,memoryStatuses:backends.map(b=>b.status),memoryProposals:[],jobs:[],runs:[],overlaps:[],channels:[],agentServices:[],
    grokBotMcpConfig:{mcpServers:{solum:{type:'http',url:'http://localhost/mcp'}}},exclusionRules:{excludeApps:[],excludeNotifications:{apps:[],keywords:[]}},audit:[],
    repriseStatus:{enabled:false,capturing:false,stage:'staged',platform:'linux',platformSupported:false,nativeBackendAvailable:false,requiredPermissions:[],note:'',config:{enabled:false,captureScreen:true,captureAudio:false,intervalSeconds:10}}}
}
let server: Bootstrap
function Harness() {
  const [data,setData]=useState(server)
  return <MemoryView data={data} refresh={async()=>{setData(structuredClone(server))}}/>
}
beforeEach(()=>{
  server=fixture()
  window.matchMedia=vi.fn(()=>Object.assign(new EventTarget(),{matches:false})) as unknown as typeof window.matchMedia
  HTMLDialogElement.prototype.showModal=function(){this.open=true}
  HTMLDialogElement.prototype.close=function(){this.open=false}
  act(()=>{initializeI18n().setPreference('en');initializeTheme().syncFromSettings(server.settings.appearance)})
  vi.spyOn(api,'switchMemory').mockImplementation(async kind=>{
    server.activeMemorySystem=kind
    return {active:kind,status:server.memoryBackends.find(b=>b.id===kind)!.status}
  })
  vi.spyOn(api,'registerMemoryBackend').mockImplementation(async input=>{
    const backend=customBackend(input.id,input.name)
    server.memoryBackends.push(backend)
    return {backend,backends:server.memoryBackends}
  })
  vi.spyOn(api,'removeMemoryBackend').mockImplementation(async id=>{
    server.memoryBackends=server.memoryBackends.filter(b=>b.id!==id)
    if(server.activeMemorySystem===id) server.activeMemorySystem='memory-forest'
    return {deleted:true,active:server.activeMemorySystem,backends:server.memoryBackends}
  })
  vi.spyOn(api,'migrate').mockImplementation(async(from,to)=>({from,to,migrated:4}))
  vi.spyOn(api,'updateSettings').mockImplementation(async patch=>{
    server.settings=mergeSettings(server.settings,patch)
    server.activeMemorySystem=server.settings.memory.activeSystem
    return {settings:server.settings,applied:['memory.activeSystem']}
  })
})
afterEach(()=>{cleanup();vi.restoreAllMocks()})
const article=(name:string)=>screen.getByRole('article',{name})

describe('memory plugins desktop',()=>{
  it('renders all backends, badges, health and counts with folder metadata closed',()=>{
    server.memoryBackends[1].health.status='degraded'
    server.memoryBackends[2].health.status='error'
    render(<Harness/>)
    expect(screen.getAllByText('Built-in')).toHaveLength(2)
    expect(screen.getByText('Custom')).toBeTruthy()
    expect(within(article('Memory Forest')).getByText('Healthy')).toBeTruthy()
    expect(within(article('LLM Wiki')).getByText('Degraded')).toBeTruthy()
    expect(within(article('My notes')).getByText('Error')).toBeTruthy()
    expect(within(article('My notes')).getByText('12 pages · 0 pending')).toBeTruthy()
    expect(screen.getByText('/memory/my-notes').closest('details')?.open).toBe(false)
    expect(within(article('Memory Forest')).queryByRole('button',{name:'Remove'})).toBeNull()
  })

  it('registers a custom backend from the form and refreshes cards and migration choices',async()=>{
    render(<Harness/>)
    for(const [label,value] of [['ID slug','research-notes'],['Display Name','Research'],['Description','Research notes'],['Folder path','/memory/research']]) {
      fireEvent.change(screen.getByLabelText(label),{target:{value}})
    }
    fireEvent.change(screen.getByLabelText('Template style'),{target:{value:'flat-notes'}})
    fireEvent.click(screen.getByLabelText('Create starter template files'))
    fireEvent.click(screen.getByRole('button',{name:'Register backend'}))
    await waitFor(()=>expect(api.registerMemoryBackend).toHaveBeenCalledWith({id:'research-notes',name:'Research',description:'Research notes',rootDir:'/memory/research',templateKind:'flat-notes',createStarter:true}))
    await waitFor(()=>expect(article('Research')).toBeTruthy())
    expect(within(screen.getByLabelText('To backend')).getByRole('option',{name:'Research'})).toBeTruthy()
    expect(screen.getByText('Registered Research.')).toBeTruthy()
  })

  it('activates a custom backend from its card',async()=>{
    render(<Harness/>)
    fireEvent.click(within(article('My notes')).getByRole('button',{name:'Activate'}))
    await waitFor(()=>expect(api.switchMemory).toHaveBeenCalledWith('my-notes'))
    await waitFor(()=>expect(within(article('My notes')).getByText('Active')).toBeTruthy())
    expect(screen.getByRole('radio',{name:'My notes'}).getAttribute('aria-checked')).toBe('true')
  })

  it('migrates between built-in and custom backends and prevents identical destinations',async()=>{
    render(<Harness/>)
    fireEvent.change(screen.getByLabelText('To backend'),{target:{value:'memory-forest'}})
    expect((screen.getByRole('button',{name:'Migrate'}) as HTMLButtonElement).disabled).toBe(true)
    fireEvent.change(screen.getByLabelText('To backend'),{target:{value:'my-notes'}})
    fireEvent.click(screen.getByRole('button',{name:'Migrate'}))
    await waitFor(()=>expect(api.migrate).toHaveBeenCalledWith('memory-forest','my-notes'))
    await waitFor(()=>expect(screen.getByText('Copied 4 pages to My notes.')).toBeTruthy())
    fireEvent.change(screen.getByLabelText('From backend'),{target:{value:'my-notes'}})
    fireEvent.change(screen.getByLabelText('To backend'),{target:{value:'llm-wiki'}})
    await waitFor(()=>expect((screen.getByRole('button',{name:'Migrate'}) as HTMLButtonElement).disabled).toBe(false))
    fireEvent.click(screen.getByRole('button',{name:'Migrate'}))
    await waitFor(()=>expect(api.migrate).toHaveBeenCalledWith('my-notes','llm-wiki'))
  })

  it('removes an active custom backend and refreshes selection',async()=>{
    server.activeMemorySystem='my-notes'
    render(<Harness/>)
    fireEvent.click(screen.getByRole('button',{name:'Remove My notes'}))
    await waitFor(()=>expect(api.removeMemoryBackend).toHaveBeenCalledWith('my-notes'))
    await waitFor(()=>expect(screen.queryByRole('article',{name:'My notes'})).toBeNull())
    expect(within(article('Memory Forest')).getByText('Active')).toBeTruthy()
    expect(screen.getByText('Removed My notes. Files remain in your folder.')).toBeTruthy()
  })

  it('populates Settings Memory dynamically and saves custom selection live',async()=>{
    const onSettings=vi.fn()
    render(<SettingsModal data={server} initialTab="memory" close={vi.fn()} onSettings={onSettings}/>)
    const selector=screen.getByLabelText('Active memory system')
    expect(within(selector).getAllByRole('option')).toHaveLength(3)
    fireEvent.change(selector,{target:{value:'my-notes'}})
    await waitFor(()=>expect(api.updateSettings).toHaveBeenCalledWith({memory:{activeSystem:'my-notes'}}))
    await waitFor(()=>expect(onSettings).toHaveBeenCalledWith(expect.objectContaining({memory:expect.objectContaining({activeSystem:'my-notes'})})))
  })

  it('localizes backend cards, forms, migration and Settings in Korean',()=>{
    act(()=>initializeI18n().setPreference('ko'))
    const view=render(<Harness/>)
    for(const text of ['사용자 정의 백엔드 등록','메모리 포레스트','메모리 검색','백엔드 간 메모리 복사','시작 템플릿 파일 만들기']) expect(screen.getAllByText(text).length).toBeGreaterThan(0)
    expect(screen.getByLabelText('표시 이름')).toBeTruthy()
    expect(screen.getAllByText('정상')).toHaveLength(3)
    view.unmount()
    render(<SettingsModal data={server} initialTab="memory" close={vi.fn()} onSettings={vi.fn()}/>)
    const selector=screen.getByLabelText('활성 메모리 시스템')
    expect(within(selector).getByRole('option',{name:'메모리 포레스트'})).toBeTruthy()
    expect(within(selector).getByRole('option',{name:'My notes'})).toBeTruthy()
  })

  it('shows registration failures and preserves user input for retry',async()=>{
    vi.mocked(api.registerMemoryBackend).mockRejectedValue(new Error('Folder unavailable'))
    render(<Harness/>)
    fireEvent.change(screen.getByLabelText('ID slug'),{target:{value:'new-notes'}})
    fireEvent.change(screen.getByLabelText('Display Name'),{target:{value:'New notes'}})
    fireEvent.change(screen.getByLabelText('Folder path'),{target:{value:'/missing'}})
    fireEvent.click(screen.getByRole('button',{name:'Register backend'}))
    await waitFor(()=>expect(screen.getByRole('alert').textContent).toContain('Folder unavailable'))
    expect((screen.getByLabelText('Display Name') as HTMLInputElement).value).toBe('New notes')
  })
})
