// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_SOLUM_SETTINGS, mergeSettings, STAGED_SETTINGS } from '../../../packages/core/src/settings/settings'
import type { SolumSettings } from '../../../packages/core/src/types'
import { ComputerHere } from './computer'
import { computerAbilities } from '../../../packages/core/src/onboarding/computer'
import { api, apiOf, showWorkspace, type Bootstrap } from './api'
import App from './App'
import { mockHome, homeSnapshot } from './homeTestFixture'
import { ModelPicker } from './components/ModelPicker'
import { SettingsModal, settingsTabFromUrl, settingsTabs, type SettingsTab } from './components/SettingsModal'
import { createThemeController, initializeTheme } from './theme'
import { initializeI18n, LOCALES } from './i18n'

let stored: SolumSettings
let home: ReturnType<typeof mockHome>
function fixture(): Bootstrap {
  return {
    settings: structuredClone(stored), workspaceDir: '/workspace/solum', workspaceKey: 'key', databaseRights: 'private', nextRuns: {}, schedulerTimeZone: 'UTC',
    budget: {limitUsd:0,spentUsd:0,callsWithoutCost:0,since:'2026-12-01T00:00:00Z',resetsAt:'2027-01-01T00:00:00Z',warning:false,usedUp:false,models:[]},
    models: [
      {id:'solum-local',name:'Solum Local',kind:'builtin',available:true,note:'Local workspace'},
      {id:'codex',name:'Codex',kind:'cli',command:'codex',available:true,note:'Detected'},
      {id:'claude',name:'Claude',kind:'cli',command:'claude',available:false,note:'Command unavailable on PATH.'},
      {id:'ollama/small',name:'Small',kind:'local',command:'ollama',available:true,note:'On this computer'},
      {id:'auto',name:'Auto',kind:'builtin',available:true,note:'Picks for each message'},
    ], savedViews: [], captures: {total:0,listed:0}, records:[],dashboards:[],evaluatedDashboards:[],activeMemorySystem:'memory-forest',memoryStatuses:[{kind:'memory-forest',rootDir:'/f',fileCount:1,pendingProposals:0,currentRevision:'1'},{kind:'llm-wiki',rootDir:'/w',fileCount:1,pendingProposals:0,currentRevision:'1'},{kind:'custom:notes',rootDir:'/n',fileCount:1,pendingProposals:0,currentRevision:'1'}],memoryProposals:[],
    jobs:[],runs:[],overlaps:[],channels:[{id:'slack',name:'Slack',protocol:'api',available:false,configured:false,enabled:false,docsUrl:''}],agentServices:[],
    grokBotBridge: { command: 'ssh …' }, grokBotMcpConfig:{mcpServers:{solum:{type:'http',url:'http://localhost:47821/mcp'}}},
    exclusionRules:{excludeApps:[],excludeNotifications:{apps:[],keywords:[]}},audit:[],
    incognito: { chats: [], holds: { chats: 0, turns: 0, files: 0, unanswered: 0 }, mark: ':0' },
    capture: { supported: true, state: 'off', permission: 'allowed' },
  }
}
beforeEach(() => {
  stored=structuredClone(DEFAULT_SOLUM_SETTINGS); stored.general.onboardingCompleted = true
  window.matchMedia=vi.fn(()=>Object.assign(new EventTarget(),{matches:false})) as unknown as typeof window.matchMedia
  HTMLDialogElement.prototype.showModal=function(){this.open=true}
  HTMLDialogElement.prototype.close=function(){this.open=false}
  localStorage.clear(); window.history.replaceState({},'', '/')
  act(()=>{ initializeTheme().syncFromSettings(stored.appearance); initializeI18n().syncFromSettings(stored.general) })
  home=mockHome()
  vi.spyOn(api,'bootstrap').mockImplementation(async()=>fixture())
  vi.spyOn(api,'updateSettings').mockImplementation(async patch=>{stored=mergeSettings(stored,patch);return {settings:structuredClone(stored)}})
  vi.spyOn(api,'modelSuggestionsSummary').mockResolvedValue({count:0,byProvider:{},requiresConsent:0,baseline:false,checkedAt:'2026-12-30T03:00:00Z',enabled:true,mutedProviders:[]})
  vi.spyOn(api,'allowLearnOnce').mockImplementation(async()=>({allowed:true}))
  vi.spyOn(api,'resetSettings').mockImplementation(async (section,keys)=>{
    const values=section&&Object.fromEntries(Object.entries(DEFAULT_SOLUM_SETTINGS[section]).filter(([key])=>!keys||keys.includes(key)))
    stored=mergeSettings(stored,section ? {[section]:values} : DEFAULT_SOLUM_SETTINGS)
    return {settings:structuredClone(stored)}
  })
})
afterEach(()=>{cleanup();vi.restoreAllMocks()})
const saved=()=>waitFor(()=>expect(document.querySelector('.settings-footer [role="status"]')?.textContent).toMatch(/Saved|저장됨|保存しました/))
const modal=(tab:SettingsTab='general')=>render(<SettingsModal data={fixture()} initialTab={tab} close={vi.fn()} onSettings={vi.fn()}/>)
const select=(name:string,value:string)=>fireEvent.change(screen.getByRole('combobox',{name}),{target:{value}})
const tab=(name:string)=>fireEvent.click(screen.getByRole('tab',{name}))

describe('Settings window integration',()=>{
  it('shows the model of a Mac with its true state, looks again when asked, and nothing of it elsewhere',async()=>{
    const row=(available:boolean,note:string)=>{const data=fixture();data.models.push({id:'apple-intelligence',name:'Apple Intelligence',kind:'local',available,note});return data}
    let finish=()=>{}
    const look=vi.fn(()=>new Promise<void>(resolve=>{finish=resolve}))
    const show=(data:Bootstrap)=><SettingsModal data={data} initialTab="models" close={vi.fn()} onSettings={vi.fn()} onData={look}/>
    const view=render(show(row(false,'Apple Intelligence is off. Turn it on in the System Settings of this Mac, then check again.')))
    const group=()=>within(screen.getByRole('heading',{name:'The model of this Mac'}).closest('section')!)
    expect(group().getByText('Unavailable')).toBeTruthy();expect(group().getByText(/^Apple Intelligence is off/)).toBeTruthy()
    fireEvent.click(group().getByRole('button',{name:'Check again'}))
    expect((group().getByRole('button',{name:'Checking…'}) as HTMLButtonElement).disabled).toBe(true);expect(look).toHaveBeenCalledOnce()
    view.rerender(show(row(true,"Apple's own model on this Mac. What it gets stays on this Mac, and it costs nothing. It can take in less at once than other models.")))
    await act(async()=>finish())
    expect(group().getByText('Available')).toBeTruthy();expect(group().getByText(/stays on this Mac/)).toBeTruthy()
    expect(group().getByRole('button',{name:'Check again'})).toBeTruthy()
    expect(within(screen.getByRole('combobox',{name:'Default provider'})).getByRole('option',{name:'Apple Intelligence'})).toBeTruthy()
    view.rerender(show(fixture()))
    expect(screen.queryByRole('heading',{name:'The model of this Mac'})).toBeNull()
  })
  it('shows the current chat model separately when there is no workspace default',()=>{
    const onSettings=vi.fn()
    const data=fixture()
    data.homeModels=[...data.models,{id:'codex/fixture',provider:'codex',model:'fixture',name:'Codex fixture',kind:'cli',available:true,note:''}]
    render(<SettingsModal data={data} currentChatModel="codex/fixture" initialTab="models" close={vi.fn()} onSettings={onSettings}/>)
    const models=within(screen.getByRole('heading',{name:'Models and budget'}).closest('section')!)
    const row=models.getByText('Chat model').closest('.settings-row')!
    expect(row.textContent).toContain('Codex fixture')
    expect(models.getByRole<HTMLSelectElement>('combobox',{name:'Default provider'}).selectedOptions[0].textContent).toBe('Choose a model')
    expect(models.queryByText('No model')).toBeNull()
    expect(onSettings).not.toHaveBeenCalled()
    expect(api.updateSettings).not.toHaveBeenCalled()
  })

  it('names each place that adds records by itself with the way to its switch',async()=>{
    vi.spyOn(api,'calendars').mockResolvedValue({accounts:[{enabled:true,calendars:[{chosen:true},{chosen:false}],taskLists:[{chosen:true},{chosen:false}]},{enabled:false,calendars:[{chosen:true}],taskLists:[{chosen:true}]}]} as never)
    vi.spyOn(api,'devices').mockResolvedValue({door:{enabled:false},devices:[{may:['note']}]} as never)
    const openConnections=vi.fn(),permissions=[{name:'records.create' as const,allowed:true}]
    const appPlugins=[{enabled:true,permissions},{enabled:false,permissions},{enabled:true,permissions:[{name:'records.create',allowed:false}]}] as never
    render(<SettingsModal data={{...fixture(),appPlugins}} close={vi.fn()} onSettings={vi.fn()} openConnections={openConnections}/>)
    tab('Connections')
    const row=(name:string)=>screen.getByText(name,{selector:'label'}).closest<HTMLElement>('.settings-row')!,state=(name:string)=>row(name).querySelector('.status-pill')!.textContent
    await waitFor(()=>expect(state('Calendar')).toBe('On: 2'))
    expect(['Your phone or another device','App plugin','Agent over MCP','Proposed in Home','Capture of the screen'].map(state)).toEqual(['Off','On: 1','On','On','Off'])
    fireEvent.click(within(row('Calendar')).getByRole('button',{name:'Go there: Calendar'}));expect(openConnections).toHaveBeenCalledOnce()
    // Each switch is where its feature has it, and what it is set to shows here.
    fireEvent.click(screen.getByRole('button',{name:'Go there: Agent over MCP'}))
    const gate=await screen.findByRole('combobox',{name:'Execution Gate strictness'});await waitFor(()=>expect(document.activeElement).toBe(gate))
    fireEvent.change(gate,{target:{value:'strict'}});await waitFor(()=>expect(stored.privacy.gateStrictness).toBe('strict'))
    await waitFor(()=>expect((screen.getByRole('tab',{name:'Connections'}).closest('fieldset') as HTMLFieldSetElement|null)?.disabled??false).toBe(false))
    tab('Connections');await waitFor(()=>expect(state('Agent over MCP')).toBe('Off'))
    for(const [name,id] of [['Proposed in Home','settings-models-autoTaskProposals'],['Capture of the screen','capture-switch']]) {
      tab('Connections');fireEvent.click(await screen.findByRole('button',{name:'Go there: '+name}));await waitFor(()=>expect(document.activeElement?.id).toBe(id))
    }
  })

  it('does not say that a source is off when solumd did not tell',async()=>{
    vi.spyOn(api,'calendars').mockRejectedValue(new Error('gone'));vi.spyOn(api,'devices').mockRejectedValue(new Error('gone'))
    modal('connections')
    await waitFor(()=>expect(api.devices).toHaveBeenCalled())
    expect(screen.getAllByText('Unknown',{selector:'.status-pill'})).toHaveLength(2)
  })

  it('mounts the model suggestion review in Models and turns detection off explicitly',async()=>{
    const summary=vi.spyOn(api,'modelSuggestionsSummary').mockResolvedValue({ count:0, byProvider:{}, requiresConsent:0, baseline:false, checkedAt:'2026-12-30T03:00:00Z', enabled:true, mutedProviders:[] })
    vi.spyOn(api,'modelSuggestions').mockResolvedValue({suggestions:[],baseline:false,checkedAt:'2026-12-30T03:00:00Z',enabled:true,stored:true,mutedProviders:[]})
    vi.spyOn(api,'modelSuggestionState').mockResolvedValue({entries:[],mutedProviders:[],counts:{ignored:0,dismissed:0,snoozed:0,expiredSnoozes:0}})
    modal('models')
    const control=screen.getByRole('switch',{name:'Tell me about new models'})
    await screen.findByRole('heading',{name:'New models'})
    await waitFor(()=>expect(summary).toHaveBeenCalled())
    expect(api.modelSuggestions).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button',{name:'Check for new models'}))
    await waitFor(()=>expect(api.modelSuggestions).toHaveBeenCalledTimes(1))
    await screen.findByText('No new models right now.')
    fireEvent.click(control);await saved()
    expect(stored.models.newModelNotices).toBe(false)
    expect(screen.queryByRole('heading',{name:'New models'})).toBeNull()
    expect(api.updateSettings).toHaveBeenCalledWith({models:{newModelNotices:false}})
  })

  it('leads from the bell to the new model, puts it in the place of the default model by one press, and shows that place at once',async()=>{
    stored=mergeSettings(stored,{models:{defaultProvider:'codex'}})
    const facts={name:'GPT-6',version:null,contextLength:null,efforts:[],fast:null,learns:false,pricingNote:null,releasedAt:null}
    const card={id:'model-update:codex:codex/gpt-6:0123456789abcdef',provider:'codex',providerName:'Codex',providerKind:'cli' as const,modelId:'codex/gpt-6',fingerprint:'0123456789abcdef',discoveredAt:'2026-12-30T03:00:00Z',facts,
      options:{reasoning:false,fast:false},autoSwitched:false as const,requiresConsent:false,consent:null,actions:[],comparison:{defaultModel:'codex',comparison:null,unavailable:'default-not-in-catalog' as const}}
    vi.spyOn(api,'notices').mockResolvedValue({notices:[{id:'new-models:1',at:'2026-12-30T03:00:00Z',seen:false,kind:'new_models',models:[{provider:'codex',name:'GPT-6'}]}],unchecked:[]})
    vi.spyOn(api,'seeNotices').mockResolvedValue({notices:[],unchecked:[]})
    const list=vi.spyOn(api,'modelSuggestions').mockResolvedValue({suggestions:[card],baseline:false,checkedAt:'2026-12-30T03:00:00Z',enabled:true,stored:true,mutedProviders:[]})
    vi.spyOn(api,'modelSuggestionState').mockResolvedValue({entries:[],mutedProviders:[],counts:{ignored:0,dismissed:0,snoozed:0,expiredSnoozes:0}})
    const use=vi.spyOn(api,'useModelSuggestion').mockImplementation(async(_,{to})=>{stored=mergeSettings(stored,{models:{defaultProvider:to}});return {settings:structuredClone(stored)}})
    render(<App/>);await screen.findByRole('heading',{name:'Home'})
    fireEvent.click(await screen.findByRole('button',{name:'Notices, 1 new'}))
    fireEvent.click(screen.getByRole('button',{name:'Look at them'}))
    const settings=within(await screen.findByRole('dialog'))
    expect(settings.getByRole('tab',{name:'Models'}).getAttribute('aria-selected')).toBe('true')
    list.mockResolvedValue({suggestions:[],baseline:false,checkedAt:'2026-12-30T03:01:00Z',enabled:true,stored:true,mutedProviders:[]})
    fireEvent.click(await settings.findByRole('button',{name:'Use codex/gpt-6: Default model: Codex → GPT-6'}))
    await waitFor(()=>expect((settings.getByRole('combobox',{name:'Default provider'}) as HTMLSelectElement).value).toBe('codex/gpt-6'))
    expect(use).toHaveBeenCalledExactlyOnceWith({provider:'codex',modelId:'codex/gpt-6',fingerprint:'0123456789abcdef'},{from:'codex',to:'codex/gpt-6',places:['default']})
    expect(await settings.findByText('“GPT-6” is used now. Default model: Codex → GPT-6')).toBeTruthy()
    expect(api.updateSettings).not.toHaveBeenCalled()
  })

  it('tries a new model in Home by one press: it is picked for what is written there next, and no setting changes',async()=>{
    const facts={name:'GPT-7',version:null,contextLength:null,efforts:[],fast:null,learns:false,pricingNote:null,releasedAt:null}
    const card={id:'model-update:openai-api:openai-api/gpt-7:0123456789abcdef',provider:'openai-api',providerName:'OpenAI API',providerKind:'api' as const,modelId:'openai-api/gpt-7',fingerprint:'0123456789abcdef',discoveredAt:'2026-12-30T03:00:00Z',facts,
      options:{reasoning:false,fast:false},autoSwitched:false as const,requiresConsent:false,consent:null,actions:[],comparison:{defaultModel:'codex',comparison:null,unavailable:'default-not-in-catalog' as const}}
    vi.spyOn(api,'modelSuggestions').mockResolvedValue({suggestions:[card],baseline:false,checkedAt:'2026-12-30T03:00:00Z',enabled:true,stored:true,mutedProviders:[],unanswered:['xAI API']})
    vi.spyOn(api,'modelSuggestionState').mockResolvedValue({entries:[],mutedProviders:[],counts:{ignored:0,dismissed:0,snoozed:0,expiredSnoozes:0}})
    const tryIt=vi.spyOn(api,'tryModelSuggestion').mockResolvedValue({modelId:'openai-api/gpt-7'})
    render(<App/>);await screen.findByRole('heading',{name:'Home'})
    fireEvent.click(screen.getByRole('button',{name:/^Settings/}))
    const settings=within(await screen.findByRole('dialog'))
    fireEvent.click(settings.getByRole('tab',{name:'Models'}))
    fireEvent.click(await settings.findByRole('button',{name:/^(Check for|Review) new models/}))
    // It is another bill, and the card says so before the press.
    expect(await settings.findByText(/The company bills you for each use/)).toBeTruthy()
    expect(settings.getByText('Did not answer now: xAI API. What they listed last is shown.')).toBeTruthy()
    fireEvent.click(settings.getByRole('button',{name:'Try openai-api/gpt-7 in this chat'}))
    await waitFor(()=>expect(screen.queryByRole('dialog')).toBeNull())
    expect(tryIt).toHaveBeenCalledExactlyOnceWith({provider:'openai-api',modelId:'openai-api/gpt-7',fingerprint:'0123456789abcdef'})
    await waitFor(()=>expect(home.read().draft.modelId).toBe('openai-api/gpt-7'))
    expect(home.ask).not.toHaveBeenCalled();expect(api.updateSettings).not.toHaveBeenCalled()
  })

  it.each([['ko','새 모델 알림','새 모델'],['ja','新しいモデルの通知','新しいモデル']] as const)('localizes the mounted model review in %s',async (locale,label,heading)=>{
    act(()=>{initializeI18n().setPreference(locale)})
    modal('models')
    expect(screen.getByRole('switch',{name:label})).toBeTruthy()
    expect(screen.getByRole('heading',{name:heading})).toBeTruthy()
    await act(async()=>{await Promise.resolve()})
  })
  it('offers a device-local Quick Ask shortcut opt-in and manual open without changing workspace settings',()=>{
    const open=vi.fn(),toggle=vi.fn(),changeShortcut=vi.fn(async()=>true)
    render(<SettingsModal data={fixture()} initialTab="shortcuts" close={vi.fn()} onSettings={vi.fn()} quickAsk={{shortcut:'Alt+Space',enabled:false,status:'inactive',open,toggle,changeShortcut}}/>)
    const switcher=screen.getByRole('switch',{name:'Quick Ask in every app'})
    expect(switcher.getAttribute('aria-checked')).toBe('false')
    fireEvent.click(switcher);expect(toggle).toHaveBeenCalledExactlyOnceWith(true)
    fireEvent.click(screen.getByRole('button',{name:'Open'}));expect(open).toHaveBeenCalledTimes(1)
    fireEvent.click(screen.getByRole('button',{name:/^Quick Ask:/}))
    fireEvent.keyDown(window,{key:'j',code:'KeyJ',metaKey:true,shiftKey:true})
    expect(changeShortcut).toHaveBeenCalledTimes(1)
    expect(api.updateSettings).not.toHaveBeenCalled()
  })
  it('opens and toggles with Cmd+, closes with Escape and exposes one Settings button',async()=>{
    vi.spyOn(navigator,'platform','get').mockReturnValue('MacIntel')
    render(<App/>);await screen.findByRole('heading',{name:'Home'})
    expect(screen.getAllByRole('button',{name:/^Settings/})).toHaveLength(1)
    fireEvent.keyDown(window,{key:',',code:'Comma',metaKey:true})
    expect(screen.getByRole('dialog',{name:'Settings'})).toBeTruthy()
    fireEvent.keyDown(window,{key:',',metaKey:true})
    expect(screen.queryByRole('dialog')).toBeNull()
    fireEvent.click(screen.getByRole('button',{name:/^Settings/}))
    fireEvent.keyDown(window,{key:'Escape'})
    expect(screen.queryByRole('dialog')).toBeNull()
  })
  it('saves a personal assistant identity explicitly and uses the same local icon and name across Home and header',async()=>{
    render(<App/>);await screen.findByRole('heading',{name:'Home'})
    fireEvent.keyDown(window,{key:',',code:'Comma',ctrlKey:true})
    const dialog=within(screen.getByRole('dialog',{name:'Settings'}))
    const name=dialog.getByRole('textbox',{name:'Assistant name'})
    fireEvent.change(name,{target:{value:'x'.repeat(41)}})
    expect((dialog.getByRole('button',{name:'Save assistant identity'}) as HTMLButtonElement).disabled).toBe(true)
    fireEvent.change(name,{target:{value:'아리아'}})
    fireEvent.click(dialog.getByRole('button',{name:'Orbit icon'}))
    expect(stored.general.assistantName).toBe('')
    expect(stored.general.assistantIcon).toBe('solum')
    fireEvent.click(dialog.getByRole('button',{name:'Save assistant identity'}));await saved()
    expect(stored.general).toMatchObject({assistantName:'아리아',assistantIcon:'orbit'})
    fireEvent.keyDown(window,{key:'Escape'})
    const nav=within(screen.getByRole('navigation')).getByRole('button',{name:'아리아'})
    const heading=screen.getByRole('heading',{name:'아리아',level:1})
    expect(nav.querySelector('[data-assistant-icon="orbit"]')).not.toBeNull()
    expect(heading.querySelector('[data-assistant-icon="orbit"]')).not.toBeNull()
    expect(screen.getByRole('textbox',{name:'Message 아리아'})).toBeTruthy()
    fireEvent.keyDown(window,{key:',',code:'Comma',ctrlKey:true})
    const again=within(screen.getByRole('dialog',{name:'Settings'}))
    fireEvent.change(again.getByRole('textbox',{name:'Assistant name'}),{target:{value:''}})
    fireEvent.click(again.getByRole('button',{name:'Solum icon'}))
    fireEvent.click(again.getByRole('button',{name:'Save assistant identity'}));await saved()
    expect(stored.general).toMatchObject({assistantName:'',assistantIcon:'solum'})
    fireEvent.keyDown(window,{key:'Escape'})
    expect(screen.getByRole('heading',{name:'Home'})).toBeTruthy()
  })
  it('keeps one Settings button in the window chrome and reopens the Setup Wizard from Settings',async()=>{
    render(<App/>);await screen.findByRole('heading',{name:'Home'})
    const chrome=()=>{
      const sidebar=document.getElementById('workspace-sidebar')!
      const toolbar=document.querySelector('.unified-toolbar')!
      return {
        settings:[...sidebar.querySelectorAll('button'),...toolbar.querySelectorAll('button')].filter(button=>/^Settings/.test(button.getAttribute('aria-label')||button.textContent||'')),
        setup:screen.queryByRole('button',{name:'Setup'}),
        toolbarSettings:toolbar.querySelector('button[aria-label="Settings"]'),
      }
    }
    for (const theme of ['light','dark'] as const) {
      document.documentElement.dataset.theme=theme
      const found=chrome()
      expect(found.settings).toHaveLength(1)
      expect(found.settings[0].classList.contains('settings-entry')).toBe(true)
      expect(found.setup).toBeNull()
      expect(found.toolbarSettings).toBeNull()
    }
    fireEvent.click(screen.getByRole('button',{name:/^Settings/}))
    fireEvent.click(screen.getByRole('tab',{name:'Advanced'}))
    fireEvent.click(screen.getByRole('button',{name:'Run setup again'}))
    expect(screen.queryByRole('dialog',{name:'Settings'})).toBeNull()
    expect(screen.getByRole('dialog',{name:'Setup Wizard'})).toBeTruthy()
  })
  it('sends the sound of voice input nowhere and no message by itself until each is switched on, and says where it is recognized',async()=>{
    modal('voice')
    const send=screen.getByRole('switch',{name:'Send as soon as I let go'}),away=screen.getByRole('switch',{name:'Allow speech recognition that may send the sound away'})
    expect([send,away].map(item=>item.getAttribute('aria-checked'))).toEqual(['false','false'])
    // No engine is here.
    screen.getByText('This app cannot recognize speech here.')
    select('Spoken language','ja-JP');await saved();fireEvent.click(send);await waitFor(()=>expect(stored.general.voiceSendOnRelease).toBe(true))
    expect(stored.general).toMatchObject({voiceLanguage:'ja-JP',voiceSendOnRelease:true,voiceElsewhere:false})
    await waitFor(()=>expect((away as HTMLButtonElement).closest('fieldset')?.disabled??false).toBe(false))
    fireEvent.click(away);await waitFor(()=>expect(stored.general.voiceElsewhere).toBe(true))
  })
  it('reads no answer aloud until that is switched on, and offers only the voices of this computer',async()=>{
    const synth=Object.assign(new EventTarget(),{getVoices:()=>[{voiceURI:'far',name:'Far',lang:'en-US',localService:false},{voiceURI:'near',name:'Near',lang:'en_US',localService:true},{voiceURI:'odd',name:'Odd',lang:'not a language',localService:true}],cancel(){},speak(){}})
    vi.stubGlobal('speechSynthesis',synth)
    try{
      modal('voice')
      const read=screen.getByRole('switch',{name:'Read answers to spoken messages aloud'});expect(read.getAttribute('aria-checked')).toBe('false')
      const voice=screen.getByRole<HTMLSelectElement>('combobox',{name:'Voice'});expect([...voice.options].map(option=>option.text)).toEqual(['By the language of the answer','Near · American English','Odd · not a language'])
      select('Voice','near');await waitFor(()=>expect(stored.general.voiceAnswerVoice).toBe('near'))
      select('Speed of the voice','fast');await waitFor(()=>expect(stored.general.voiceAnswerSpeed).toBe('fast'))
      expect(stored.general.voiceAnswers).toBe(false);fireEvent.click(read);await waitFor(()=>expect(stored.general.voiceAnswers).toBe(true))
      screen.getByRole('button',{name:'Test the microphone'})
    }finally{vi.unstubAllGlobals()}
  })
  it('keeps the panels off the content of a narrow window, until they are asked for',async()=>{
    const queries=new Map<string,EventTarget & {matches:boolean}>()
    const set=(width:number)=>act(()=>{for(const [query,list] of queries){const matches=width<=Number(/max-width: (\d+)px/.exec(query)?.[1]??-1);if(matches!==list.matches){list.matches=matches;list.dispatchEvent(new Event('change'))}}})
    window.matchMedia=((query:string)=>{if(!queries.has(query)) queries.set(query,Object.assign(new EventTarget(),{matches:600<=Number(/max-width: (\d+)px/.exec(query)?.[1]??-1)}));return queries.get(query)}) as unknown as typeof window.matchMedia
    render(<App/>);await screen.findByRole('heading',{name:'Home'})
    const open=(id:string)=>!document.getElementById(id)!.hidden
    expect([open('workspace-sidebar'),open('workspace-inspector')]).toEqual([false,false])
    fireEvent.click(screen.getByRole('button',{name:'Toggle sidebar'}));expect(open('workspace-sidebar')).toBe(true)
    fireEvent.click(within(screen.getByRole('navigation')).getByRole('button',{name:'Memory'}));expect(open('workspace-sidebar')).toBe(false)
    expect(screen.queryByRole('button',{name:'Toggle inspector'})).toBeNull()
    set(1200);fireEvent.click(screen.getByRole('button',{name:'Toggle sidebar'}))
    fireEvent.click(within(screen.getByRole('navigation')).getByRole('button',{name:'Home'}))
    fireEvent.click(screen.getByRole('button',{name:'Toggle inspector'}));expect(open('workspace-inspector')).toBe(true)
    set(800);expect([open('workspace-sidebar'),open('workspace-inspector')]).toEqual([true,false])
    set(600);expect(open('workspace-sidebar')).toBe(false);expect(api.updateSettings).not.toHaveBeenCalled()
  })
  it('opens a deterministic URL tab and ignores invalid tabs',async()=>{
    expect(settingsTabFromUrl('?settings=bogus')).toBeUndefined()
    expect(['about','voice','shortcuts'].map(tab=>settingsTabFromUrl('?settings='+tab))).toEqual(['about','voice','shortcuts'])
    window.history.replaceState({},'','/?settings=models')
    render(<App/>);await screen.findByRole('dialog')
    expect(screen.getByRole('tab',{name:'Models'}).getAttribute('aria-selected')).toBe('true')
  })
  it('renders all twelve tabs, changes panels, and supports vertical keyboard navigation',()=>{
    modal();expect(screen.getAllByRole('tab')).toHaveLength(12)
    for(const item of settingsTabs){tab(item.title);expect(screen.getByRole('tabpanel').getAttribute('aria-labelledby')).toBe(`settings-tab-${item.id}`)}
    fireEvent.keyDown(screen.getByRole('tab',{name:'Advanced'}),{key:'Home'})
    expect(document.activeElement).toBe(screen.getByRole('tab',{name:'General'}))
    fireEvent.keyDown(document.activeElement!,{key:'ArrowDown'})
    expect(screen.getByRole('tab',{name:'Appearance'}).getAttribute('aria-selected')).toBe('true')
  })
  it('lets the user choose how One DB opens',async()=>{
    modal();const field=screen.getByRole('combobox',{name:'First view of One DB'}) as HTMLSelectElement
    expect([field.value,...[...field.options].map(({text})=>text)]).toEqual(['Table','Table','Board','Gallery','Calendar','The view used last'])
    select('First view of One DB','Board');await saved();expect(stored.general.defaultRecordView).toBe('Board')
  })
  it('sets when Solum tells what is due, and hides the times while it does not',async()=>{
    stored.general.dueTaskLeadMin=15
    modal()
    const names=['Things without a time','Remind me of a task','Remind me of an event'], values=()=>names.map(name=>(screen.queryByRole('combobox',{name}) as HTMLSelectElement|null)?.value)
    expect(values()).toEqual(['9','15','10'])
    const task=screen.getByRole('combobox',{name:'Remind me of a task'}) as HTMLSelectElement
    expect([...task.options].map(option=>option.textContent)).toEqual(['At its time','5 minutes before','10 minutes before','15 minutes before','30 minutes before','1 hour before'])
    fireEvent.change(screen.getByRole('combobox',{name:'Things without a time'}),{target:{value:'7'}});await saved();expect(stored.general.dueDayHour).toBe(7)
    fireEvent.change(screen.getByRole('combobox',{name:'Remind me of a task'}),{target:{value:'30'}});await saved();expect(stored.general.dueTaskLeadMin).toBe(30)
    fireEvent.change(screen.getByRole('combobox',{name:'Remind me of an event'}),{target:{value:'60'}});await saved();expect(stored.general.dueEventLeadMin).toBe(60)
    fireEvent.click(screen.getByRole('switch',{name:'Tell me when something is due'}));await saved();expect(stored.general.dueReminders).toBe(false)
    expect(values()).toEqual([undefined,undefined,undefined])
  })
  it('switches the number on the app icon, only in the app',async()=>{
    const {unmount}=modal(), name={name:'New notices on the app icon'}
    expect(screen.queryByRole('switch',name)).toBeNull();unmount()
    Object.assign(window,{__TAURI_INTERNALS__:{}})
    try{
      modal();const badge=screen.getByRole('switch',name);expect(badge.getAttribute('aria-checked')).toBe('true')
      fireEvent.click(badge);await saved();expect(stored.general.noticeBadge).toBe(false)
    }finally{Reflect.deleteProperty(window,'__TAURI_INTERNALS__')}
  })
  it('applies theme, accent, density and reduced motion immediately and persists each',async()=>{
    modal('appearance')
    fireEvent.click(screen.getByRole('radio',{name:'Dark'}));expect(document.documentElement.dataset.theme).toBe('dark');await saved()
    fireEvent.click(screen.getByRole('button',{name:'Purple'}));await saved()
    select('Interface density','compact');expect(document.documentElement.dataset.density).toBe('compact');await saved()
    select('Text size','large');expect(document.documentElement.dataset.textSize).toBe('large');await saved()
    fireEvent.click(screen.getByRole('radio',{name:'On'}));expect(document.documentElement.dataset.reducedMotion).toBe('on');await saved()
    fireEvent.click(screen.getByRole('switch',{name:'Increase contrast'}));expect(document.documentElement.dataset.contrast).toBe('more');await saved()
    expect(stored.appearance).toMatchObject({theme:'dark',accent:'purple',density:'compact',reducedMotion:'on',highContrast:true,textSize:'large'})
    expect(localStorage.getItem('solum.density')).toBe('compact')
    expect(localStorage.getItem('solum.highContrast')).toBe('true')
    expect(localStorage.getItem('solum.textSize')).toBe('large')
  })
  it('keeps every appearance choice keyboard reachable and persists selections from the Appearance panel', async () => {
    modal('appearance')
    const themes = within(screen.getByRole('radiogroup', {name:'Theme'}))
    const system = themes.getByRole('radio', {name:'System'})
    system.focus(); expect(document.activeElement).toBe(system)
    fireEvent.keyDown(system, {key:'ArrowRight'}); await saved()
    expect(stored.appearance.theme).toBe('light')
    expect(document.activeElement).toBe(themes.getByRole('radio', {name:'Light'}))
    fireEvent.keyDown(document.activeElement!, {key:'ArrowRight'}); await saved()
    expect(stored.appearance.theme).toBe('dark')
    fireEvent.keyDown(document.activeElement!, {key:'Home'}); await saved()
    expect(stored.appearance.theme).toBe('system')
    const accents = within(screen.getByRole('group',{name:'Accent color'}))
    for (const name of ['Blue','Purple','Pink','Orange','Green','Graphite']) {
      const choice = accents.getByRole('button',{name})
      expect(choice.tabIndex).toBe(0)
      choice.focus(); expect(document.activeElement).toBe(choice)
      fireEvent.click(choice); await saved()
      expect(stored.appearance.accent).toBe(name.toLowerCase())
      expect(choice.getAttribute('aria-pressed')).toBe('true')
    }
    expect(localStorage.getItem('solum.theme')).toBe('system')
    expect(localStorage.getItem('solum.accent')).toBe('graphite')
  })
  it('applies a custom color explicitly with keyboard or picker, rejects invalid hex, and returns to a preset',async()=>{
    modal('appearance')
    const hex=screen.getByRole('textbox',{name:'Custom accent hex'})
    const apply=screen.getByRole('button',{name:'Apply custom color'})
    hex.focus();expect(document.activeElement).toBe(hex)
    fireEvent.change(hex,{target:{value:'#zzzzzz'}})
    expect((apply as HTMLButtonElement).disabled).toBe(true)
    fireEvent.keyDown(hex,{key:'Enter'})
    expect(stored.appearance.accent).toBe('blue')
    fireEvent.change(hex,{target:{value:'#ddee11'}})
    fireEvent.keyDown(hex,{key:'Enter'});await saved()
    expect(stored.appearance.accent).toBe('#DDEE11')
    expect(localStorage.getItem('solum.accent')).toBe('#DDEE11')
    screen.getByText('Custom color active')
    const picker=screen.getByLabelText('Choose custom accent color')
    fireEvent.change(picker,{target:{value:'#123456'}})
    expect(stored.appearance.accent).toBe('#DDEE11')
    fireEvent.click(apply);await saved()
    expect(stored.appearance.accent).toBe('#123456')
    fireEvent.click(screen.getByRole('button',{name:'Purple'}));await saved()
    expect(stored.appearance.accent).toBe('purple')
    expect(screen.queryByText('Custom color active')).toBeNull()
    expect(document.documentElement.style.getPropertyValue('--accent')).toBe('')
  })
  it('switches English, Korean and Japanese live across settings and navigation',async()=>{
    render(<App/>);await screen.findByRole('heading',{name:'Home'})
    fireEvent.keyDown(window,{key:',',ctrlKey:true});select('Language','ko')
    expect(document.documentElement.lang).toBe('ko');expect(document.documentElement.dir).toBe('ltr')
    await saved();expect(screen.getByRole('tab',{name:'일반'})).toBeTruthy()
    expect(within(screen.getByRole('navigation')).getByRole('button',{name:'홈'})).toBeTruthy()
    select('언어','ja');await saved();expect(document.documentElement.lang).toBe('ja');expect(stored.general.language).toBe('ja');expect(screen.getByRole('tab',{name:'一般'})).toBeTruthy()
    select('言語','en');await saved();expect(screen.getByRole('tab',{name:'General'})).toBeTruthy()
    expect(localStorage.getItem('solum.language')).toBe('en')
  })
  it('offers each language by its own name, and draws the app in one of them once its texts are loaded',async()=>{
    const german=LOCALES.de
    LOCALES.de={...german,messages:undefined,load:async()=>({Home:'Start',General:'Allgemein',Language:'Sprache'})}
    try{
      render(<App/>);await screen.findByRole('heading',{name:'Home'})
      fireEvent.keyDown(window,{key:',',ctrlKey:true})
      const names=[...(screen.getByRole('combobox',{name:'Language'}) as HTMLSelectElement).options].map(option=>option.textContent)
      expect(names).toEqual(['System language','English','한국어','日本語','简体中文','繁體中文','Español','Português (Brasil)','Français','Deutsch','Svenska'])
      select('Language','de');await saved()
      expect(stored.general.language).toBe('de')
      expect(await screen.findByRole('tab',{name:'Allgemein'})).toBeTruthy()
      expect(within(screen.getByRole('navigation')).getByRole('button',{name:'Start'})).toBeTruthy()
      expect(document.documentElement.lang).toBe('de')
      expect(screen.getByRole('tab',{name:'Appearance'})).toBeTruthy()
      select('Sprache','en');await saved();expect(screen.getByRole('tab',{name:'General'})).toBeTruthy()
    }finally{LOCALES.de=german}
  })
  it('sets the routing, the default model, the order and the model for a task',async()=>{
    modal('models')
    expect(screen.getByText('CLI-First Execution Policy')).toBeTruthy()
    expect(screen.queryByRole('combobox',{name:/Claude.*auth/})).toBeNull()
    fireEvent.click(screen.getByRole('radio',{name:'Auto'}));await saved()
    const choices=[...(screen.getByRole('combobox',{name:'Default provider'}) as HTMLSelectElement).options].map(option=>option.value)
    expect(choices.sort()).toEqual(['__no_ai__','codex','ollama/small'])
    const legacy=(screen.getByRole('combobox',{name:'Default provider'}) as HTMLSelectElement).selectedOptions[0]
    expect(legacy.textContent).toBe('Choose a model');expect(legacy.disabled).toBe(true)
    expect(screen.queryByRole('option',{name:'Solum Local'})).toBeNull()
    select('Default provider','codex');await saved();select('Coding','ollama/small');await saved()
    fireEvent.click(screen.getByRole('button',{name:'Move Claude up'}));await saved()
    expect(stored.models).toMatchObject({routingMode:'auto',defaultProvider:'codex',taskOverrides:{coding:'ollama/small'}})
    expect(stored.models.providerPriority[0]).toBe('claude')
  })
  it('holds an exact version and Fast as the default, only where the program offers them, and never puts another one in place of one that is gone',async()=>{
    const row=(model:string,fast?:'fast')=>({id:['codex',model,fast].filter(Boolean).join('/'),provider:'codex',model,serviceTier:fast,name:model+' (Codex)',kind:'cli' as const,available:true,note:''})
    const exact=[row('fixture-one'),row('fixture-one','fast'),row('fixture-two')]
    const open=(named=exact)=>{const data=fixture();return render(<SettingsModal data={{...data,homeModels:[...data.models,...named]}} initialTab="models" close={vi.fn()} onSettings={vi.fn()}/>)}
    const box=(name:string)=>screen.getByRole('combobox',{name}) as HTMLSelectElement,fast=()=>screen.queryByRole('button',{name:'Fast mode'})
    const page=open()
    expect(box('Default provider').closest('[role="group"]')?.getAttribute('aria-label')).toBe('Default provider')
    expect(screen.queryByRole('combobox',{name:'Model version'})).toBeNull()
    select('Default provider','codex');await waitFor(()=>expect(stored.models.defaultProvider).toBe('codex'))
    expect([...box('Model version').options].map(option=>option.value)).toEqual(['','codex/fixture-one','codex/fixture-two'])
    // How long to think is one setting for every model, right below.
    expect(screen.queryByRole('combobox',{name:'Thinking'})).toBeNull();expect(box('Reasoning effort')).toBeTruthy()
    expect(fast()).toBeNull()
    select('Model version','codex/fixture-two');await waitFor(()=>expect(stored.models.defaultProvider).toBe('codex/fixture-two'))
    expect(fast()).toBeNull()
    select('Model version','codex/fixture-one');await waitFor(()=>expect(stored.models.defaultProvider).toBe('codex/fixture-one'))
    fireEvent.click(fast()!)
    expect(screen.getByRole('group',{name:'Turn on Fast mode?'}).textContent).toContain('may use your subscription limits faster')
    expect(stored.models.defaultProvider).toBe('codex/fixture-one')
    fireEvent.click(screen.getByRole('button',{name:'Turn on Fast mode'}));await waitFor(()=>expect(stored.models.defaultProvider).toBe('codex/fixture-one/fast'))
    expect(fast()!.getAttribute('aria-pressed')).toBe('true')
    // Roles take no exact version.
    expect([...box('Coding').options].some(option=>option.value.startsWith('codex/'))).toBe(false)
    expect(screen.queryByText(/The default model is not available now/)).toBeNull()
    page.unmount();vi.mocked(api.updateSettings).mockClear()
    // The provider has taken Fast away.
    open([row('fixture-one')])
    expect(screen.getByText(/The default model is not available now\. No other model answers in its place/)).toBeTruthy()
    expect(box('Default provider').selectedOptions[0].textContent).toBe('codex/fixture-one/fast · Unavailable')
    expect(stored.models.defaultProvider).toBe('codex/fixture-one/fast');expect(api.updateSettings).not.toHaveBeenCalled()
    select('Default provider','codex');await waitFor(()=>expect(stored.models.defaultProvider).toBe('codex'))
    expect(screen.queryByText(/The default model is not available now/)).toBeNull()
  })
  it('lets Auto ask a new program only after you add it, says what it does with a message, and takes it off again',async()=>{
    const learns='Free through OpenCode 2, without an account. It receives your message and matching notes. OpenCode says that they may be used to improve the model.'
    const pickle={id:'opencode/big-pickle',name:'Big Pickle (OpenCode)',kind:'cli' as const,command:'opencode',model:'big-pickle',available:true,learns:true,note:learns}
    const data=fixture();render(<SettingsModal data={{...data,models:[...data.models,pickle]}} initialTab="models" close={vi.fn()} onSettings={vi.fn()}/>)
    expect(stored.models.providerPriority).toEqual(['codex','claude','ollama'])
    // With the program, and before it can be added to Auto.
    expect(screen.getAllByText(learns)).toHaveLength(1)
    expect(screen.getAllByRole('button',{name:'Check sign-in'})).toHaveLength(1)
    // And wherever else it can be chosen.
    expect(within(screen.getByRole('combobox',{name:'Default provider'})).getByRole('option',{name:'Big Pickle · May learn from what you send'})).toBeTruthy()
    expect(within(screen.getByRole('combobox',{name:'Main model'})).getByRole('option',{name:'Big Pickle (OpenCode) · May learn from what you send'})).toBeTruthy()
    // Auto asks nothing new before the user adds it by name, and adding says what the model may learn.
    expect((screen.getByRole('combobox',{name:'Add a model to Provider priority'}) as HTMLSelectElement).querySelector('option[value="opencode/big-pickle"]')!.textContent).toBe('Big Pickle (OpenCode) · May learn from what you send')
    expect(stored.models.providerPriority).toEqual(['codex','claude','ollama'])
    select('Add a model to Provider priority','opencode/big-pickle')
    // A model whose terms say that what is sent to it may learn asks first, for that model alone.
    const question=await screen.findByRole('dialog',{name:'Big Pickle (OpenCode) may learn from what you send'})
    fireEvent.click(within(question).getByRole('button',{name:'Don’t ask again for this model'}))
    await waitFor(()=>expect(stored.models.providerPriority).toEqual(['codex','claude','ollama','opencode/big-pickle']))
    expect(stored.models.learnsConsent).toEqual({'opencode/big-pickle':'2026-12-29'})
    expect(screen.getByText('4. Big Pickle (OpenCode) · May learn from what you send')).toBeTruthy()
    fireEvent.click(screen.getByRole('button',{name:/^Remove Big Pickle \(OpenCode\)/}));await saved()
    expect(stored.models.providerPriority).toEqual(['codex','claude','ollama'])
  })
  it('says at every picker which model may learn from a message, also when it is the default',()=>{
    const pickle={id:'opencode/big-pickle',name:'Big Pickle (OpenCode)',kind:'cli' as const,command:'opencode',available:true,learns:true,note:''}
    render(<ModelPicker models={[pickle]} label="Model" picked="" defaultModel={pickle.id} disabled={false} onChange={vi.fn()}/>)
    expect(screen.getAllByRole('option').map(option=>option.textContent)).toEqual(['Workspace default: Big Pickle (OpenCode) · May learn from what you send','Big Pickle · May learn from what you send'])
  })
  it('sets a monthly limit of tokens for one model, and shows one of a model that is gone until it is taken away',async()=>{
    stored.models.tokenLimits={grok:500};modal('models')
    const limits=()=>screen.getAllByRole('spinbutton',{name:/^Soft limit for/}).map(input=>[input.getAttribute('aria-label'),(input as HTMLInputElement).value])
    expect(limits()).toEqual([['Soft limit for Codex, in tokens a month',''],['Soft limit for grok, in tokens a month','500']])
    expect((screen.getByRole('spinbutton',{name:'Soft limit for Codex, in tokens a month'}) as HTMLInputElement).placeholder).toBe('No limit')
    const set=(name:string,value:string)=>{const input=screen.getByRole('spinbutton',{name});fireEvent.change(input,{target:{value}});fireEvent.blur(input)}
    set('Soft limit for Codex, in tokens a month','200000');await saved();expect(stored.models.tokenLimits).toEqual({codex:200000,grok:500})
    set('Soft limit for grok, in tokens a month','0');await saved();expect(stored.models.tokenLimits).toEqual({codex:200000})
    expect(limits()).toEqual([['Soft limit for Codex, in tokens a month','200000']])
  })
  it('warns before a limit from 80% on, at another mark, or not at all',async()=>{
    modal('models')
    const mark=screen.getByRole('spinbutton',{name:'Warn at (%)'}) as HTMLInputElement, on=screen.getByRole('switch',{name:'Warn me before a limit'})
    expect([mark.value,on.getAttribute('aria-checked')]).toEqual(['80','true'])
    fireEvent.change(mark,{target:{value:'101'}});fireEvent.blur(mark);expect(api.updateSettings).not.toHaveBeenCalled()
    fireEvent.change(mark,{target:{value:'60'}});fireEvent.blur(mark);await saved()
    fireEvent.click(on);await saved();expect(stored.models).toMatchObject({limitWarnings:false,limitWarningPct:60})
  })
  it('checks on opening Models and lets the user recheck one command',async()=>{
    const opened=vi.spyOn(api,'onboardingSignIn').mockResolvedValue({connections:{clis:[],agents:[],inboxOpen:false,signInChecked:true,ollama:{installed:false,running:false,modelCount:0,note:''}}})
    const signIn=vi.spyOn(api,'signIn').mockResolvedValue({signedIn:false,note:'Run "codex" in a terminal and sign in there.'})
    modal('models')
    const installed = screen.getByRole('heading',{name:'Your AI programs'}).closest('section')!
    expect(within(installed).queryByText('Command unavailable on PATH.')).toBeNull()
    expect(signIn).not.toHaveBeenCalled()
    await waitFor(()=>expect(screen.getByRole('button',{name:'Check sign-in'}).hasAttribute('disabled')).toBe(false))
    expect(opened).toHaveBeenCalledOnce()
    fireEvent.click(screen.getByRole('button',{name:'Check sign-in'}))
    expect(await screen.findByText('Not signed in')).toBeTruthy()
    expect(screen.getByText(/in a terminal/)).toBeTruthy()
    expect(signIn).toHaveBeenCalledExactlyOnceWith('codex')
    // solumd starts a program only for a request with this header, which another website cannot send.
    signIn.mockRestore()
    const send=vi.fn(async()=>new Response('{"signedIn":true}')); vi.stubGlobal('fetch',send)
    try {showWorkspace('key');await apiOf('key').signIn('codex')} finally {vi.unstubAllGlobals()}
    expect(send).toHaveBeenCalledExactlyOnceWith('/api/models/codex/sign-in',expect.objectContaining({method:'GET',headers:{'X-Solum-Workspace':'key','X-Solum-Request':'1'}}))
  })
  it('shows no control for a setting that solumd refuses, because it could only be looked at',()=>{
    modal()
    const disabled:string[]=[]
    for(const item of settingsTabs){
      tab(item.title)
      for(const control of screen.getByRole('tabpanel').querySelectorAll<HTMLButtonElement>('[id^="settings-"]:disabled')) disabled.push(control.id.replace('settings-','').replace('-','.'))
    }
    expect((screen.getAllByRole('tab')).length).toBe(12)
    expect(disabled).toEqual([])
    for(const path of STAGED_SETTINGS)expect(document.getElementById('settings-'+path.replace('.','-')),path).toBeNull()
  })
  it('keeps a refused draft visible while retaining the saved value and stays usable',async()=>{
    modal('scheduler');const zone=screen.getByRole('textbox',{name:'Time zone'}) as HTMLInputElement
    fireEvent.change(zone,{target:{value:'Nowhere'}});fireEvent.blur(zone)
    expect((await screen.findByRole('alert')).textContent).toContain('time zone')
    await waitFor(()=>expect(zone.value).toBe('Nowhere'));expect(stored.scheduler.timeZone).toBe('');expect(api.updateSettings).not.toHaveBeenCalled()
    fireEvent.change(zone,{target:{value:'Asia/Seoul'}});fireEvent.blur(zone);await saved()
    expect(stored.scheduler.timeZone).toBe('Asia/Seoul')
  })
  describe('the model of a chat',()=>{
    const picker=()=>screen.getByRole('combobox',{name:'Chat model'}) as HTMLSelectElement
    const shown=()=>picker().selectedOptions[0].textContent
    const send=async()=>{
      fireEvent.change(screen.getByRole('textbox',{name:'Message Solum'}),{target:{value:'Hello'}})
      const calls=vi.mocked(api.askHome).mock.calls.length
      await act(async()=>{fireEvent.click(screen.getByRole('button',{name:'Send message'}))})
      await waitFor(()=>expect(vi.mocked(api.askHome).mock.calls.length).toBe(calls+1))
      return vi.mocked(api.askHome).mock.lastCall![0].modelId
    }
    const blocked=()=>{fireEvent.change(screen.getByRole('textbox',{name:'Message Solum'}),{target:{value:'Hello'}});expect((screen.getByRole('button',{name:'Send message'}) as HTMLButtonElement).disabled).toBe(true)}
    const open=async()=>{render(<App/>);await screen.findByRole('heading',{name:'Home'});await waitFor(()=>expect((screen.getByRole('combobox',{name:'Chat model'}) as HTMLSelectElement).disabled).toBe(false))}


    it('keeps the selected model, draft, focus and refresh icon through twenty returns',async()=>{
      const fresh={...fixture(),recordsRevision:'10000000-0000-4000-8000-000000000000',resumeRevision:'20000000-0000-4000-8000-000000000000'}
      vi.mocked(api.bootstrap).mockResolvedValue(fresh)
      await open()
      select('Chat model','codex')
      const field=screen.getByRole('textbox',{name:'Message Solum'}) as HTMLTextAreaElement
      fireEvent.change(field,{target:{value:'half a sentence'}})
      field.focus()
      const button=screen.getByRole('button',{name:'Refresh workspace'}) as HTMLButtonElement
      const initial=vi.mocked(api.bootstrap).mock.calls.length
      const now=Date.now(),clock=vi.spyOn(Date,'now')
      for(let n=1;n<=20;n++){
        clock.mockReturnValue(now+n*30_000)
        await act(async()=>{
          window.dispatchEvent(new Event('focus'))
          window.dispatchEvent(new Event('focus'))
        })
        expect(button.disabled).toBe(false)
        expect(field.value).toBe('half a sentence')
        expect(document.activeElement).toBe(field)
        expect(picker().value).toBe('codex')
      }
      expect(api.bootstrap).toHaveBeenCalledTimes(initial+10)
      expect(api.bootstrap).toHaveBeenLastCalledWith(fresh,true)
      await act(async()=>{fireEvent.click(button)})
      expect(api.bootstrap).toHaveBeenLastCalledWith(fresh,false)
    })
    it('ignores stale model storage and lets Settings choose the default when no explicit shared model was selected',async()=>{
      localStorage.setItem('solum.model','codex');await open()
      expect(shown()).toBe('No model');blocked()
    })
    it('shares the explicit next model in the canonical draft, not local storage or a new chat',async()=>{
      await open();select('Chat model','codex')
      expect(await send()).toBe('codex');expect(await send()).toBe('codex')
      expect(Object.values({...localStorage})).not.toContain('codex')
      expect(screen.queryByRole('button',{name:'New chat'})).toBeNull();expect(picker().value).toBe('codex')
      expect([...picker().options].map(item=>item.value)).not.toContain('')
      select('Chat model','codex');await waitFor(()=>expect(home.read().draft.modelId).toBe('codex'));cleanup();await open();expect(await send()).toBe('codex')
    })
    it('drops the choice and the chat when solumd serves another workspace',async()=>{
      await open();select('Chat model','codex');await send()
      home.replace(homeSnapshot('after a restore'))
      vi.mocked(api.bootstrap).mockImplementation(async()=>({...fixture(),workspaceKey:'after a restore'}))
      await act(async()=>{window.dispatchEvent(new Event('focus'))})
      expect(picker().value).toBe('__no_ai__');expect(screen.queryByText('Answer')).toBeNull();blocked()
    })
    it('shows a default that another window changed, and keeps an explicit choice',async()=>{
      await open();stored.models.defaultProvider='codex'
      blocked()
      await act(async()=>{window.dispatchEvent(new Event('focus'))})
      expect(shown()).toBe('Codex CLI · Default')
      select('Chat model','ollama/small');stored.models.routingMode='auto'
      await act(async()=>{window.dispatchEvent(new Event('focus'))})
      expect(shown()).toBe('Small');expect(await send()).toBe('ollama/small');select('Chat model','');expect(shown()).toBe('Auto · Default');expect(await send()).toBeUndefined()
    })
    it('never swaps a chosen model that is gone for another one',async()=>{
      await open();select('Chat model','ollama/small')
      vi.mocked(api.bootstrap).mockImplementation(async()=>({...fixture(),models:fixture().models.filter(model=>model.id!=='ollama/small')}))
      await act(async()=>{window.dispatchEvent(new Event('focus'))})
      expect(shown()).toBe('ollama/small · Unavailable');fireEvent.change(screen.getByRole('textbox',{name:'Message Solum'}),{target:{value:'Hello'}});expect((screen.getByRole('button',{name:'Send message'}) as HTMLButtonElement).disabled).toBe(true);expect(api.askHome).not.toHaveBeenCalled();select('Chat model','codex');expect(await send()).toBe('codex')
    })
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
  it('leaves Enter to the Korean or Japanese input while a word is being written',async()=>{
    modal('privacy')
    const box=screen.getByRole('textbox',{name:'Excluded Notification Keywords: New entry'}) as HTMLInputElement
    fireEvent.change(box,{target:{value:'비밀번'}})
    fireEvent.keyDown(box,{key:'Enter',isComposing:true});fireEvent.keyDown(box,{key:'Enter',keyCode:229})
    expect([box.value,vi.mocked(api.updateSettings).mock.calls.length]).toEqual(['비밀번',0])
    fireEvent.change(box,{target:{value:'비밀번호'}});fireEvent.keyDown(box,{key:'Enter'});await saved()
    expect(stored.privacy.excludeNotificationKeywords).toContain('비밀번호')
    expect(stored.privacy.excludeNotificationKeywords).not.toContain('비밀번')
  })
  it('has both switches for captured secrets on, says what they cannot do, and saves each alone',async()=>{
    modal('privacy')
    const scrub=screen.getByRole('switch',{name:'Remove keys and passwords from captured text'}),skip=screen.getByRole('switch',{name:'Skip capture while a password field is active'})
    expect([scrub,skip].map(item=>item.getAttribute('aria-checked'))).toEqual(['true','true'])
    expect(screen.getByText(/a password without a label stays, and so does one in a picture/)).toBeTruthy()
    expect(screen.getByText(/works where an app tells the system that it is a password field/)).toBeTruthy()
    fireEvent.click(scrub);await saved()
    expect(stored.privacy).toEqual({...DEFAULT_SOLUM_SETTINGS.privacy,scrubCaptures:false})
    expect(api.updateSettings).toHaveBeenLastCalledWith({privacy:{scrubCaptures:false}})
    fireEvent.click(skip);await saved()
    await waitFor(()=>expect(stored.privacy).toEqual({...DEFAULT_SOLUM_SETTINGS.privacy,scrubCaptures:false,skipSecureFields:false}))
  })
  it('keeps engine registration and switching in Memory settings without running a plugin or external Forest',async()=>{
    const add=vi.spyOn(api,'addMemoryPlugin'),forest=vi.spyOn(api,'forest')
    vi.spyOn(api,'lookAtMemoryPlugin').mockResolvedValue({id:'mine',name:'Mine',digest:'d',about:{search:'unknown',pages:'edit',links:true,copy:true,keeps:'unknown',outside:'unknown'}})
    modal('memory')
    expect(screen.getByRole('combobox',{name:'Active memory system'})).toBeTruthy()
    const disclosure=screen.getByText('Memory folders, plugins and migration').closest('details')!
    disclosure.open=true;fireEvent(disclosure,new Event('toggle'))
    expect(within(disclosure).getByRole('heading',{name:'LLM Wiki'})).toBeTruthy()
    expect(within(disclosure).getByRole('heading',{name:'Add another memory'})).toBeTruthy()
    expect(add).not.toHaveBeenCalled();expect(forest).not.toHaveBeenCalled()
    const folder=within(disclosure).getByRole('textbox',{name:'Plugin folder'})
    fireEvent.change(folder,{target:{value:'/synthetic/plugin'}})
    fireEvent.click(within(disclosure).getByRole('button',{name:/^Add$/}))
    expect(await within(disclosure).findByRole('group',{name:'Run this plugin?'})).toBeTruthy();expect(add).not.toHaveBeenCalled()
    fireEvent.click(within(disclosure).getByRole('button',{name:'Cancel'}));expect(add).not.toHaveBeenCalled()
  })
  it('saves memory, connections, scheduler, usage, and advanced controls',async()=>{
    stored.models.monthlyBudgetUsd=25
    vi.spyOn(api,'switchMemory').mockImplementation(async kind=>{
      stored.memory.activeSystem=kind
      return {active:kind,status:fixture().memoryStatuses[2]}
    })
    modal('memory');select('Active memory system','custom:notes');expect(stored.memory.activeSystem).toBe('memory-forest')
    fireEvent.click(screen.getByRole('checkbox',{name:/New notes and searches/}))
    await act(async()=>fireEvent.click(screen.getByRole('button',{name:'Switch memory system'})))
    select('Search method','keyword');await saved()
    tab('Connections');expect(screen.queryByText(/Reprise/)).toBeNull()
    expect(screen.getByRole('switch',{name:'Let agents read the Timeline'}).getAttribute('aria-checked')).toBe('true')
    fireEvent.click(screen.getByRole('switch',{name:'MCP server enabled'}));await saved()
    fireEvent.click(screen.getByRole('switch',{name:'Let agents read the Timeline'}));await saved()
    tab('Scheduler');fireEvent.click(screen.getByRole('switch',{name:'Unified scheduler enabled'}));await saved()
    tab('Models');const threshold=screen.getByRole('spinbutton',{name:'Tell me when this much of it is used (%)'});fireEvent.change(threshold,{target:{value:'90'}});fireEvent.blur(threshold);await saved()
    tab('Usage');expect(screen.queryByRole('spinbutton',{name:'Your budget starts again on day'})).toBeNull()
    tab('Privacy & Security');const interval=screen.getByRole('spinbutton',{name:'Capture interval (sec)'});fireEvent.change(interval,{target:{value:'20'}});fireEvent.blur(interval);await saved()
    tab('Advanced');fireEvent.click(screen.getByRole('switch',{name:'Delete old captures automatically'}));await saved()
    const days=screen.getByRole('spinbutton',{name:'Keep captures for (days)'});fireEvent.change(days,{target:{value:'90'}});fireEvent.blur(days);await saved()
    expect(stored).toMatchObject({memory:{activeSystem:'custom:notes',retrievalMode:'keyword'},connections:{captureIntervalSec:20,mcpServerEnabled:false,agentTimelineEnabled:false},scheduler:{enabled:false},models:{monthlyBudgetUsd:25},usage:{quotaWarningThresholdPct:90},advanced:{dataRetentionDays:90}})
  })
  it('puts the budget and its day beside each other, and shows them only with a monthly limit',async()=>{
    modal('models')
    expect(screen.queryByRole('spinbutton',{name:'Your budget starts again on day'})).toBeNull()
    expect(screen.queryByRole('spinbutton',{name:'Tell me when this much of it is used (%)'})).toBeNull()
    fireEvent.click(screen.getByRole('switch',{name:'Set a monthly limit'}));await saved()
    expect(stored.models.monthlyBudgetUsd).toBe(10)
    expect((screen.getByRole('spinbutton',{name:'Monthly limit (USD)'}) as HTMLInputElement).value).toBe('10')
    expect((screen.getByRole('spinbutton',{name:'Tell me when this much of it is used (%)'}) as HTMLInputElement).value).toBe('80')
    expect((screen.getByRole('spinbutton',{name:'Your budget starts again on day'}) as HTMLInputElement).value).toBe('1')
    fireEvent.change(screen.getByRole('spinbutton',{name:'Your budget starts again on day'}),{target:{value:'17'}});fireEvent.blur(screen.getByRole('spinbutton',{name:'Your budget starts again on day'}));await saved()
    expect(stored.usage.resetDayOfMonth).toBe(17)
    tab('Usage');expect(screen.queryByRole('spinbutton',{name:'Your budget starts again on day'})).toBeNull()
    tab('Models');fireEvent.click(screen.getByRole('switch',{name:'Set a monthly limit'}));await saved()
    expect(stored.models.monthlyBudgetUsd).toBe(0)
    expect(screen.queryByRole('spinbutton',{name:'Your budget starts again on day'})).toBeNull()
  })
  it('turns a signal off at zero and back on with a weight, keeping the values that were set',async()=>{
    stored.memory.keywordWeight=0
    modal('memory')
    const words=screen.getByRole('switch',{name:'Use words'}), meaning=screen.getByRole('switch',{name:'Use meaning'})
    expect([words.getAttribute('aria-checked'),meaning.getAttribute('aria-checked')]).toEqual(['false','true'])
    expect(screen.queryByRole('spinbutton',{name:'Weight of words'})).toBeNull()
    expect((screen.getByRole('spinbutton',{name:'Weight of meaning'}) as HTMLInputElement).value).toBe('40')
    fireEvent.click(words);await saved();expect(stored.memory.keywordWeight).toBe(60)
    fireEvent.change(screen.getByRole('spinbutton',{name:'Weight of words'}),{target:{value:'0'}});fireEvent.blur(screen.getByRole('spinbutton',{name:'Weight of words'}));await saved()
    expect(stored.memory.keywordWeight).toBe(0)
    expect(screen.queryByRole('spinbutton',{name:'Weight of words'})).toBeNull()
  })
  it('keeps the Reprise import under Advanced, out of the main views and Connections',()=>{
    modal('connections')
    expect(screen.queryByText(/Reprise/)).toBeNull()
    tab('Privacy & Security')
    expect(screen.queryByText(/Reprise/)).toBeNull()
    tab('Advanced')
    expect(screen.getByRole('heading',{name:'Import from Reprise'})).toBeTruthy()
    expect(screen.getByRole('heading',{name:'Reprise Import'})).toBeTruthy()
    expect(screen.queryByRole('switch',{name:/Record the screen|Reprise/i})).toBeNull()
  })
  it('keeps a Mac awake for a Task only after a yes, and offers it nowhere else',async()=>{
    const {unmount}=modal('general'),choice=screen.getByRole('switch',{name:'Keep this Mac awake while a Task works'})
    expect(choice.getAttribute('aria-checked')).toBe('false')
    fireEvent.click(choice);await saved();expect(stored.general.awakeForTasks).toBe(true);unmount()
    for(const system of ['linux','win32']){
      const {unmount}=render(<ComputerHere value={computerAbilities(system)}><SettingsModal data={fixture()} initialTab="general" close={vi.fn()} onSettings={vi.fn()}/></ComputerHere>)
      expect(screen.getByRole('combobox',{name:'Language'})).toBeTruthy()
      expect(screen.queryByRole('switch',{name:'Keep this Mac awake while a Task works'})).toBeNull();unmount()
    }
  })
  it('only tells about a missing connection until the user chooses otherwise',async()=>{
    modal('models');const choice=screen.getByRole('combobox',{name:'When there is no connection'}) as HTMLSelectElement
    expect([choice.value,[...choice.options].map(option=>option.text)]).toEqual(['tell',['Use a model on this computer','Wait until there is a connection','Only tell me']])
    fireEvent.change(choice,{target:{value:'local'}});await saved();expect(stored.models.whenOffline).toBe('local')
  })
  it('says what waiting for a connection does on Home, and when it does not',async()=>{
    modal('models');const choice=screen.getByRole('combobox',{name:'When there is no connection'}) as HTMLSelectElement
    expect(screen.getByText(/goes out once when there is a connection\. Solum does that only when it is certain that the message has not arrived\./)).toBeTruthy()
    fireEvent.change(choice,{target:{value:'wait'}});await saved();expect(stored.models.whenOffline).toBe('wait')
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
  it('resets of General only what the page shows, so a key is not lost with the language',async()=>{
    const changed={language:'en',voiceSendOnRelease:true,quickWrite:true,voiceShortcut:'CommandOrControl+Alt+V',quickWriteDictateShortcut:'CommandOrControl+Alt+D',updateCheck:false,dueReminders:false,onboardingCompleted:true} satisfies Partial<SolumSettings['general']>
    const own=Object.keys(changed) as (keyof typeof changed)[],kept=()=>own.filter(key=>stored.general[key]===changed[key])
    const reset=async(name:string)=>{tab(name);fireEvent.click(screen.getByRole('button',{name:'Reset current tab'}));screen.getByRole('alertdialog',{name:`Reset ${name}?`});fireEvent.click(screen.getByRole('button',{name:'Reset'}));await saved();return kept()}
    Object.assign(stored.general,changed);modal()
    expect(await reset('General')).toEqual(own.filter(key=>!['language','dueReminders'].includes(key)))
    Object.assign(stored.general,changed);expect(await reset('Voice & Dictation')).toEqual(own.filter(key=>!['voiceSendOnRelease','quickWrite','voiceShortcut','quickWriteDictateShortcut'].includes(key)))
    Object.assign(stored.general,changed);expect(await reset('Shortcuts')).toEqual(own.filter(key=>!['voiceShortcut','quickWriteDictateShortcut'].includes(key)))
    tab('About Solum');expect(screen.queryByRole('button',{name:'Reset current tab'})).toBeNull()
  })
  it('rolls back optimistic appearance when saving fails and allows retry',async()=>{
    vi.mocked(api.updateSettings).mockRejectedValueOnce(Error('Offline'));modal('appearance')
    fireEvent.click(screen.getByRole('radio',{name:'Dark'}));await screen.findByRole('alert')
    expect(document.documentElement.dataset.theme).toBe('light')
    expect(within(screen.getByRole('radiogroup',{name:'Theme'})).getByRole('radio',{name:'System'}).getAttribute('aria-checked')).toBe('true')
    fireEvent.click(screen.getByRole('radio',{name:'Dark'}));await saved();expect(document.documentElement.dataset.theme).toBe('dark')
  })
  it('saves what was typed when the window closes before the field is left, and only if it is valid',async()=>{
    stored.models.monthlyBudgetUsd=10
    render(<App/>);await screen.findByRole('heading',{name:'Home'})
    const type=(value:string)=>{
      fireEvent.click(screen.getByRole('button',{name:/^Settings/}));tab('Models')
      const day=screen.getByRole('spinbutton',{name:'Your budget starts again on day'})
      day.focus();fireEvent.change(day,{target:{value}})
    }
    type('15');fireEvent.keyDown(document.activeElement!,{key:'Escape'})
    await waitFor(()=>expect(screen.queryByRole('dialog')).toBeNull());expect(api.updateSettings).toHaveBeenCalledExactlyOnceWith({usage:{resetDayOfMonth:15}})
    await act(async()=>{})
    // Neither what is not valid nor what is saved already.
    for(const value of ['32','15']) {type(value);fireEvent.click(screen.getByRole('button',{name:'Close'}));expect(screen.queryByRole('dialog')).toBeNull()}
    expect(api.updateSettings).toHaveBeenCalledOnce()
  })
  it('keeps Settings and the exact draft open when a close save is refused, then retries once',async()=>{
    stored.models.monthlyBudgetUsd=10
    render(<App/>);await screen.findByRole('heading',{name:'Home'})
    fireEvent.click(screen.getByRole('button',{name:/^Settings/}));tab('Models')
    const day=screen.getByRole('spinbutton',{name:'Your budget starts again on day'})
    day.focus();fireEvent.change(day,{target:{value:'17'}})
    vi.mocked(api.updateSettings).mockRejectedValueOnce(Error('Fixture save refused'))
    fireEvent.keyDown(day,{key:'Escape'})
    await screen.findByText(/Fixture save refused/)
    expect(screen.getByRole('dialog',{name:'Settings'})).toBeTruthy()
    expect((screen.getByRole('spinbutton',{name:'Your budget starts again on day'}) as HTMLInputElement).value).toBe('17')
    expect(api.updateSettings).toHaveBeenCalledOnce()
    fireEvent.click(screen.getByRole('button',{name:'Close'}))
    await waitFor(()=>expect(screen.queryByRole('dialog')).toBeNull())
    expect(api.updateSettings).toHaveBeenCalledTimes(2)
    expect(stored.usage.resetDayOfMonth).toBe(17)
  })
  it('can explicitly discard a refused draft and close without another write, only after the pending save fails',async()=>{
    stored.models.monthlyBudgetUsd=10
    render(<App/>);await screen.findByRole('heading',{name:'Home'})
    fireEvent.click(screen.getByRole('button',{name:/^Settings/}));tab('Models')
    const day=screen.getByRole('spinbutton',{name:'Your budget starts again on day'})
    day.focus();fireEvent.change(day,{target:{value:'17'}})
    let reject!:(err:Error)=>void
    vi.mocked(api.updateSettings).mockImplementationOnce(()=>new Promise((_,fail)=>{reject=fail}))
    fireEvent.keyDown(day,{key:'Escape'})
    expect(screen.getByRole('dialog',{name:'Settings'})).toBeTruthy()
    expect(screen.queryByRole('button',{name:'Discard unsaved changes and close'})).toBeNull()
    expect(api.updateSettings).toHaveBeenCalledOnce()
    await act(async()=>reject(Error('Fixture offline')))
    await screen.findByText(/Fixture offline/)
    fireEvent.click(await screen.findByRole('button',{name:'Discard unsaved changes and close'}))
    expect(screen.queryByRole('dialog')).toBeNull();expect(api.updateSettings).toHaveBeenCalledOnce()
    expect(stored.usage.resetDayOfMonth).toBe(1)
  })
  it('joins an in-flight blur save when Escape closes and never sends a duplicate',async()=>{
    stored.models.monthlyBudgetUsd=10
    render(<App/>);await screen.findByRole('heading',{name:'Home'})
    fireEvent.click(screen.getByRole('button',{name:/^Settings/}));tab('Models')
    let finish!:()=>void
    vi.mocked(api.updateSettings).mockImplementationOnce(patch=>new Promise(resolve=>{finish=()=>{stored=mergeSettings(stored,patch);resolve({settings:structuredClone(stored)})}}))
    const day=screen.getByRole('spinbutton',{name:'Your budget starts again on day'})
    day.focus();fireEvent.change(day,{target:{value:'18'}});fireEvent.blur(day)
    fireEvent.keyDown(window,{key:'Escape'})
    expect(api.updateSettings).toHaveBeenCalledOnce();expect(screen.getByRole('dialog',{name:'Settings'})).toBeTruthy()
    await act(async()=>finish())
    await waitFor(()=>expect(screen.queryByRole('dialog')).toBeNull())
    expect(api.updateSettings).toHaveBeenCalledOnce()
  })
  it('never saves a draft on forced workspace teardown, nor applies a delayed old preference to another workspace',async()=>{
    showWorkspace('key')
    stored.models.monthlyBudgetUsd=10
    const view=modal('models'),day=screen.getByRole('spinbutton',{name:'Your budget starts again on day'})
    fireEvent.change(day,{target:{value:'19'}})
    showWorkspace('second');view.unmount()
    expect(api.updateSettings).not.toHaveBeenCalled()
    showWorkspace('key')
    let reject!:(err:Error)=>void
    vi.mocked(api.updateSettings).mockImplementationOnce(()=>new Promise((_,fail)=>{reject=fail}))
    const old=modal('appearance')
    fireEvent.click(screen.getByRole('radio',{name:'Dark'}))
    expect(document.documentElement.dataset.theme).toBe('dark')
    showWorkspace('second');old.unmount()
    act(()=>initializeTheme().syncFromSettings({...stored.appearance,theme:'dark'}))
    await act(async()=>reject(Error('Old workspace completion')))
    expect(document.documentElement.dataset.theme).toBe('dark')
    showWorkspace(undefined)
  })
  it('keeps the field while Enter ends a Korean or Japanese word',async()=>{
    modal('advanced');const folder=screen.getByRole('textbox',{name:'Folder for backups'})
    folder.focus();fireEvent.change(folder,{target:{value:'/Users/me/백업'}})
    fireEvent.keyDown(folder,{key:'Enter',keyCode:229});expect(document.activeElement).toBe(folder);expect(api.updateSettings).not.toHaveBeenCalled()
    fireEvent.keyDown(folder,{key:'Enter',keyCode:13});await saved();expect(stored.advanced.backupDir).toBe('/Users/me/백업')
  })
  it('rejects invalid numeric input locally',()=>{
    stored.models.monthlyBudgetUsd=10
    modal('models');const day=screen.getByRole('spinbutton',{name:'Your budget starts again on day'})
    fireEvent.change(day,{target:{value:'32'}});fireEvent.blur(day)
    expect(api.updateSettings).not.toHaveBeenCalled();expect((day as HTMLInputElement).value).toBe('1')
  })
})

describe('extended appearance controller',()=>{
  it('restores density/motion and syncs settings and storage across windows',()=>{
    const values=new Map([['solum.density','compact'],['solum.reducedMotion','true']]),root=document.createElement('html'),events=new EventTarget()
    const controller=createThemeController({root,storage:{getItem:key=>values.get(key)??null,setItem:(key,value)=>{values.set(key,value)}},media:Object.assign(new EventTarget(),{matches:false}) as MediaQueryList,events:events as Window})
    expect(controller.getSnapshot()).toMatchObject({density:'compact',reducedMotion:'on'})
    controller.syncFromSettings({...DEFAULT_SOLUM_SETTINGS.appearance,density:'spacious',reducedMotion:'off',theme:'dark'})
    expect(root.dataset).toMatchObject({density:'spacious',reducedMotion:'off',theme:'dark'})
    values.set('solum.density','compact');events.dispatchEvent(new StorageEvent('storage',{key:'solum.density'}));expect(root.dataset.density).toBe('compact')
    controller.dispose()
  })
})

it('offers what happens after a recording beside the switches for calls',()=>{
  modal('privacy')
  const automatic=screen.getByRole('combobox',{name:'Transcript and summary after a recording'}) as HTMLSelectElement
  expect(automatic.value).toBe('solum-local')
  expect([...automatic.options].map(option=>option.value)).toEqual(['solum-local','off'])
})
