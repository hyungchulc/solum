// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_SOLUM_SETTINGS, mergeSettings, STAGED_SETTINGS } from '../../../packages/core/src/settings/settings'
import type { SettingsSection, SolumSettings } from '../../../packages/core/src/types'
import { api, type Bootstrap } from './api'
import App from './App'
import { SettingsModal, settingsTabFromUrl, settingsTabs } from './components/SettingsModal'
import { createThemeController, initializeTheme } from './theme'
import { initializeI18n } from './i18n'

let stored: SolumSettings
function fixture(): Bootstrap {
  return {
    settings: structuredClone(stored), workspaceDir: '/workspace/solum', databaseRights: 'private', nextRuns: {}, schedulerTimeZone: 'UTC',
    budget: {limitUsd:0,spentUsd:0,callsWithoutCost:0,since:'2026-12-01T00:00:00Z',resetsAt:'2027-01-01T00:00:00Z',warning:false,usedUp:false},
    models: [
      {id:'codex',name:'Codex',kind:'cli',command:'codex',available:true,note:'Detected'},
      {id:'claude',name:'Claude',kind:'cli',command:'claude',available:false,note:'Command unavailable on PATH.'},
      {id:'ollama/small',name:'Small',kind:'local',command:'ollama',available:true,note:'On this computer'},
      {id:'auto',name:'Auto',kind:'builtin',available:true,note:'Picks for each message'},
    ], records:[],dashboards:[],evaluatedDashboards:[],activeMemorySystem:'memory-forest',memoryStatuses:[{kind:'memory-forest',rootDir:'/f',fileCount:1,pendingProposals:0,currentRevision:'1'},{kind:'llm-wiki',rootDir:'/w',fileCount:1,pendingProposals:0,currentRevision:'1'},{kind:'custom:notes',rootDir:'/n',fileCount:1,pendingProposals:0,currentRevision:'1'}],memoryProposals:[],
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
  vi.spyOn(api,'updateSettings').mockImplementation(async patch=>{stored=mergeSettings(stored,patch);return {settings:structuredClone(stored)}})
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
  it('sets the routing, the default model, the order and the model for a task',async()=>{
    modal('models')
    expect(screen.getByText('CLI-First Execution Policy')).toBeTruthy()
    expect(screen.queryByRole('combobox',{name:/Claude.*auth/})).toBeNull()
    fireEvent.click(screen.getByRole('radio',{name:'Auto'}));await saved()
    const choices=[...(screen.getByRole('combobox',{name:'Default provider'}) as HTMLSelectElement).options].map(option=>option.value)
    expect(choices.sort()).toEqual(['codex','ollama/small','solum-local'])
    select('Default provider','codex');await saved();select('Coding','ollama/small');await saved()
    fireEvent.click(screen.getByRole('button',{name:'Move claude up'}));await saved()
    expect(stored.models).toMatchObject({routingMode:'auto',defaultProvider:'codex',taskOverrides:{coding:'ollama/small'}})
    expect(stored.models.providerPriority[0]).toBe('claude')
  })
  it('asks a command about its sign-in only when told to',async()=>{
    const signIn=vi.spyOn(api,'signIn').mockResolvedValue({signedIn:false,note:'Run "codex" in a terminal and sign in there.'})
    modal('models')
    expect(screen.getByText('Command unavailable on PATH.')).toBeTruthy()
    expect(signIn).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button',{name:'Check sign-in'}))
    expect(await screen.findByText('Not signed in')).toBeTruthy()
    expect(screen.getByText(/in a terminal/)).toBeTruthy()
    expect(signIn).toHaveBeenCalledExactlyOnceWith('codex')
  })
  it('disables exactly the settings that solumd refuses',()=>{
    modal()
    const disabled:string[]=[]
    for(const item of settingsTabs){
      tab(item.title)
      for(const control of screen.getByRole('tabpanel').querySelectorAll<HTMLButtonElement>('[id^="settings-"]:disabled')) disabled.push(control.id.replace('settings-','').replace('-','.'))
    }
    expect((screen.getAllByRole('tab')).length).toBe(9)
    expect(disabled.sort()).toEqual([...STAGED_SETTINGS].filter(path=>path!=='connections.enabledChannels').sort())
    tab('Connections');expect((screen.getByRole('switch',{name:'Slack'}) as HTMLButtonElement).disabled).toBe(true)
  })
  it('puts back a value that is refused and stays usable',async()=>{
    modal('scheduler');const zone=screen.getByRole('textbox',{name:'Time zone'}) as HTMLInputElement
    fireEvent.change(zone,{target:{value:'Nowhere'}});fireEvent.blur(zone)
    expect((await screen.findByRole('alert')).textContent).toContain('time zone')
    await waitFor(()=>expect(zone.value).toBe(''));expect(api.updateSettings).not.toHaveBeenCalled()
    fireEvent.change(zone,{target:{value:'Asia/Seoul'}});fireEvent.blur(zone);await saved()
    expect(stored.scheduler.timeZone).toBe('Asia/Seoul')
  })
  it('lets the new default model win over the one last picked in the chat',async()=>{
    localStorage.setItem('solum.model','ollama/small')
    window.history.replaceState({},'','/?settings=models')
    render(<App/>);await screen.findByRole('dialog')
    const picker=()=>(document.querySelector('.model-picker') as HTMLSelectElement).value
    expect(picker()).toBe('ollama/small')
    select('Default provider','codex');await saved()
    expect(picker()).toBe('codex')
    fireEvent.click(screen.getByRole('radio',{name:'Auto'}));await saved();expect(picker()).toBe('auto')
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
    modal('memory');select('Active memory system','custom:notes');await saved();select('Search method','keyword');await saved()
    tab('Connections');fireEvent.click(screen.getByRole('switch',{name:'Reprise capture enabled'}));await saved()
    fireEvent.click(screen.getByRole('switch',{name:'MCP server enabled'}));await saved()
    tab('Scheduler');fireEvent.click(screen.getByRole('switch',{name:'Unified scheduler enabled'}));await saved()
    tab('Usage');const threshold=screen.getByRole('spinbutton',{name:'Budget warning at (%)'});fireEvent.change(threshold,{target:{value:'90'}});fireEvent.blur(threshold);await saved()
    tab('Advanced');const days=screen.getByRole('spinbutton',{name:'Keep captures for (days)'});fireEvent.change(days,{target:{value:'90'}});fireEvent.blur(days);await saved()
    expect(stored).toMatchObject({memory:{activeSystem:'custom:notes',retrievalMode:'keyword'},connections:{repriseCaptureEnabled:true,mcpServerEnabled:false},scheduler:{enabled:false},usage:{quotaWarningThresholdPct:90},advanced:{dataRetentionDays:90}})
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
    modal('usage');const day=screen.getByRole('spinbutton',{name:'Reset day of month'})
    fireEvent.change(day,{target:{value:'32'}});fireEvent.blur(day)
    expect(api.updateSettings).not.toHaveBeenCalled();expect((day as HTMLInputElement).value).toBe('1')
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
