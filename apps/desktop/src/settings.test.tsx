import { memoryBackendFixtures } from './memoryTestFixtures'
// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_SOLUM_SETTINGS, mergeSettings } from '../../../packages/core/src/settings/settings'
import { createDefaultSystemHarness } from '../../../packages/core/src/harness/systemHarness'
import type { SettingsSection, SolumSettings } from '../../../packages/core/src/types'
import { api, type Bootstrap } from './api'
import App from './App'
import { SettingsModal, settingsTabFromUrl, settingsTabs } from './components/SettingsModal'
import { createThemeController, initializeTheme } from './theme'
import { initializeI18n } from './i18n'

let stored: SolumSettings
function fixture(): Bootstrap {
  return {
    settings: structuredClone(stored), harness: createDefaultSystemHarness('2026-12-28T00:00:00.000Z'), workspaceDir: '/workspace/solum',
    models: [
      {id:'codex',name:'Codex',kind:'cli',command:'codex',available:true,note:'Detected'},
      {id:'claude',name:'Claude',kind:'cli',command:'claude',available:false,note:'Unavailable'},
      {id:'ollama',name:'Ollama',kind:'local',command:'ollama',available:true,note:'Detected'},
    ], records:[],dashboards:[],evaluatedDashboards:[],activeMemorySystem:'memory-forest',memoryBackends:memoryBackendFixtures(),memoryStatuses:[],memoryProposals:[],
    jobs:[],runs:[],overlaps:[],channels:[{id:'slack',name:'Slack',protocol:'api',configured:false,enabled:false,docsUrl:'',requiredConfig:[],statusNote:''}],agentServices:[],
    grokBotMcpConfig:{mcpServers:{solum:{type:'http',url:'http://localhost:47821/mcp'}}},
    exclusionRules:{excludeApps:[],excludeNotifications:{apps:[],keywords:[]}},audit:[],
    repriseStatus:{enabled:false,capturing:false,stage:'staged',platform:'linux',platformSupported:true,nativeBackendAvailable:false,requiredPermissions:[],note:'Staged',config:{enabled:false,captureScreen:true,captureAudio:false,intervalSeconds:10}},
  }
}
beforeEach(() => {
  stored=structuredClone(DEFAULT_SOLUM_SETTINGS)
  window.matchMedia=vi.fn(()=>Object.assign(new EventTarget(),{matches:false})) as unknown as typeof window.matchMedia
  HTMLDialogElement.prototype.showModal=function(){this.open=true}
  HTMLDialogElement.prototype.close=function(){this.open=false}
  localStorage.clear(); window.history.replaceState({},'', '/')
  act(()=>{ initializeTheme().syncFromSettings(stored.appearance); initializeI18n().syncFromSettings(stored.general) })
  vi.spyOn(api,'bootstrap').mockImplementation(async()=>fixture())
  vi.spyOn(api,'updateSettings').mockImplementation(async patch=>{stored=mergeSettings(stored,patch);return {settings:structuredClone(stored),applied:[]}})
  vi.spyOn(api,'resetSettings').mockImplementation(async section=>{
    stored=mergeSettings(stored,section ? {[section]:DEFAULT_SOLUM_SETTINGS[section]} : DEFAULT_SOLUM_SETTINGS)
    return {settings:structuredClone(stored)}
  })
})
afterEach(()=>{cleanup();vi.restoreAllMocks()})
const saved=()=>waitFor(()=>expect(document.querySelector('.settings-footer [role="status"]')?.textContent).toMatch(/Saved|저장됨/))
const modal=(tab:SettingsSection='general')=>render(<SettingsModal data={fixture()} initialTab={tab} close={vi.fn()} onSettings={vi.fn()}/>)
const select=(name:string,value:string)=>fireEvent.change(screen.getByRole('combobox',{name}),{target:{value}})
const tab=(name:string)=>fireEvent.click(screen.getByRole('tab',{name}))

describe('Settings window integration',()=>{
  it('opens and toggles with Cmd+, closes with Escape and exposes both launch buttons',async()=>{
    render(<App/>);await screen.findByRole('heading',{name:'Home'})
    expect(screen.getAllByRole('button',{name:/^Settings/})).toHaveLength(2)
    fireEvent.keyDown(window,{key:',',code:'Comma',metaKey:true})
    expect(screen.getByRole('dialog',{name:'Settings'})).toBeTruthy()
    fireEvent.keyDown(window,{key:',',metaKey:true})
    expect(screen.queryByRole('dialog')).toBeNull()
    fireEvent.click(screen.getAllByRole('button',{name:/^Settings/})[0])
    fireEvent.keyDown(window,{key:'Escape'})
    expect(screen.queryByRole('dialog')).toBeNull()
  })
  it('opens a deterministic URL tab and ignores invalid tabs',async()=>{
    expect(settingsTabFromUrl('?settings=bogus')).toBeUndefined()
    window.history.replaceState({},'','/?settings=models')
    render(<App/>);await screen.findByRole('dialog')
    expect(screen.getByRole('tab',{name:'Models'}).getAttribute('aria-selected')).toBe('true')
  })
  it('renders all nine tabs, changes panels, and supports vertical keyboard navigation',()=>{
    modal();expect(screen.getAllByRole('tab')).toHaveLength(9)
    for(const item of settingsTabs){tab(item.title);expect(screen.getByRole('tabpanel').getAttribute('aria-labelledby')).toBe(`settings-tab-${item.id}`)}
    fireEvent.keyDown(screen.getByRole('tab',{name:'Advanced'}),{key:'Home'})
    expect(document.activeElement).toBe(screen.getByRole('tab',{name:'General'}))
    fireEvent.keyDown(document.activeElement!,{key:'ArrowDown'})
    expect(screen.getByRole('tab',{name:'Appearance'}).getAttribute('aria-selected')).toBe('true')
  })
  it('applies theme, accent, density and reduced motion immediately and persists each',async()=>{
    modal('appearance')
    fireEvent.click(screen.getByRole('radio',{name:'Dark'}));expect(document.documentElement.dataset.theme).toBe('dark');await saved()
    fireEvent.click(screen.getByRole('button',{name:'Purple'}));await saved()
    select('Interface density','compact');expect(document.documentElement.dataset.density).toBe('compact');await saved()
    fireEvent.click(screen.getByRole('switch',{name:'Reduce motion'}));expect(document.documentElement.dataset.reducedMotion).toBe('true');await saved()
    expect(stored.appearance).toMatchObject({theme:'dark',accent:'purple',density:'compact',reducedMotion:true})
    expect(localStorage.getItem('solum.density')).toBe('compact')
  })
  it('switches English and Korean live across settings and navigation',async()=>{
    render(<App/>);await screen.findByRole('heading',{name:'Home'})
    fireEvent.keyDown(window,{key:',',metaKey:true});select('Language','ko')
    expect(document.documentElement.lang).toBe('ko');expect(document.documentElement.dir).toBe('ltr')
    await saved();expect(screen.getByRole('tab',{name:'일반'})).toBeTruthy()
    expect(within(screen.getByRole('navigation')).getByRole('button',{name:'홈'})).toBeTruthy()
    select('언어','en');await saved();expect(screen.getByRole('tab',{name:'General'})).toBeTruthy()
    expect(localStorage.getItem('solum.language')).toBe('en')
  })
  it('exposes CLI-first policy and only the GPT auth preference, priority and per-task overrides',async()=>{
    modal('models')
    expect(screen.getByRole('heading',{name:'System Harness'})).toBeTruthy()
    expect((screen.getByLabelText('Global System Harness') as HTMLTextAreaElement).value).toBe(fixture().harness!.globalContent)
    expect(screen.getAllByRole('tab')).toHaveLength(9)
    expect(screen.getByText('CLI-First Execution Policy')).toBeTruthy()
    expect(screen.getAllByText('Detected')).toHaveLength(2)
    expect(screen.getByText('Not installed')).toBeTruthy()
    expect(screen.queryByRole('combobox',{name:/Claude.*auth/})).toBeNull()
    select('OpenAI / GPT auth mode','chatgpt-oauth');await saved()
    expect(stored.models.openaiAuthMode).toBe('chatgpt-oauth')
    fireEvent.click(screen.getByRole('radio',{name:'Manual'}));await saved()
    select('Default provider','claude');await saved();select('Coding','codex');await saved()
    fireEvent.click(screen.getByRole('button',{name:'Move claude up'}));await saved()
    expect(stored.models).toMatchObject({routingMode:'manual',defaultProvider:'claude',taskOverrides:{coding:'codex'}})
    expect(stored.models.providerPriority[0]).toBe('claude')
  })
  it('adds and removes privacy exclusions without overwriting the other lists',async()=>{
    modal('privacy')
    const box=screen.getByRole('textbox',{name:'Excluded Apps: New entry'})
    fireEvent.change(box,{target:{value:'Private Diary'}});fireEvent.keyDown(box,{key:'Enter'});await saved()
    expect(stored.privacy.excludeApps).toContain('Private Diary')
    fireEvent.click(screen.getByRole('button',{name:'Remove Private Diary'}));await saved()
    expect(stored.privacy.excludeApps).not.toContain('Private Diary')
    const keywords=screen.getByRole('textbox',{name:'Excluded Notification Keywords: New entry'})
    fireEvent.change(keywords,{target:{value:'private code'}});fireEvent.keyDown(keywords,{key:'Enter'});await saved()
    expect(stored.privacy.excludeNotificationKeywords).toContain('private code')
    expect(stored.privacy.excludeNotificationApps).toEqual(DEFAULT_SOLUM_SETTINGS.privacy.excludeNotificationApps)
  })
  it('saves memory, connections, scheduler, usage, and advanced controls',async()=>{
    modal('memory');select('Active memory system','llm-wiki');await saved()
    tab('Connections');fireEvent.click(screen.getByRole('switch',{name:'Reprise capture enabled'}));await saved()
    fireEvent.click(screen.getByRole('switch',{name:'Slack'}));await saved()
    tab('Scheduler');fireEvent.click(screen.getByRole('switch',{name:'Run retrieval eval'}));await saved()
    tab('Usage');const threshold=screen.getByRole('spinbutton',{name:'Quota warning threshold (%)'});fireEvent.change(threshold,{target:{value:'90'}});fireEvent.blur(threshold);await saved()
    tab('Advanced');select('Log level','debug');await saved()
    expect(stored).toMatchObject({memory:{activeSystem:'llm-wiki'},connections:{repriseCaptureEnabled:true,enabledChannels:['slack']},scheduler:{runRetrievalEval:false},usage:{quotaWarningThresholdPct:90},advanced:{logLevel:'debug'}})
  })
  it('confirms section and full resets, and cancels without mutating settings',async()=>{
    stored.appearance.theme='dark';stored.general.language='en';modal('appearance')
    fireEvent.click(screen.getByRole('button',{name:'Reset current tab'}));expect(screen.getByRole('alertdialog')).toBeTruthy()
    fireEvent.click(screen.getByRole('button',{name:'Cancel'}));expect(api.resetSettings).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button',{name:'Reset current tab'}));fireEvent.click(screen.getByRole('button',{name:'Reset'}));await saved()
    expect(stored.appearance.theme).toBe('system');expect(stored.general.language).toBe('en')
    tab('Advanced');fireEvent.click(screen.getByRole('button',{name:'Reset all settings'}));fireEvent.click(screen.getByRole('button',{name:'Reset'}));await saved()
    expect(stored).toEqual(DEFAULT_SOLUM_SETTINGS)
  })
  it('rolls back optimistic appearance when saving fails and allows retry',async()=>{
    vi.mocked(api.updateSettings).mockRejectedValueOnce(Error('Offline'));modal('appearance')
    fireEvent.click(screen.getByRole('radio',{name:'Dark'}));await screen.findByRole('alert')
    expect(document.documentElement.dataset.theme).toBe('light')
    expect(screen.getByRole('radio',{name:'System'}).getAttribute('aria-checked')).toBe('true')
    fireEvent.click(screen.getByRole('radio',{name:'Dark'}));await saved();expect(document.documentElement.dataset.theme).toBe('dark')
  })
  it('rejects invalid numeric input locally',()=>{
    modal('advanced');const port=screen.getByRole('spinbutton',{name:'Daemon port'})
    fireEvent.change(port,{target:{value:'70000'}});fireEvent.blur(port)
    expect(api.updateSettings).not.toHaveBeenCalled();expect((port as HTMLInputElement).value).toBe('47821')
  })
})

describe('extended appearance controller',()=>{
  it('restores density/motion and syncs settings and storage across windows',()=>{
    const values=new Map([['solum.density','compact'],['solum.reducedMotion','true']]),root=document.createElement('html'),events=new EventTarget()
    const controller=createThemeController({root,storage:{getItem:key=>values.get(key)??null,setItem:(key,value)=>{values.set(key,value)}},media:Object.assign(new EventTarget(),{matches:false}) as MediaQueryList,events:events as Window})
    expect(controller.getSnapshot()).toMatchObject({density:'compact',reducedMotion:true})
    controller.syncFromSettings({...DEFAULT_SOLUM_SETTINGS.appearance,density:'spacious',reducedMotion:false,theme:'dark'})
    expect(root.dataset).toMatchObject({density:'spacious',reducedMotion:'false',theme:'dark'})
    values.set('solum.density','compact');events.dispatchEvent(new StorageEvent('storage',{key:'solum.density'}));expect(root.dataset.density).toBe('compact')
    controller.dispose()
  })
})
