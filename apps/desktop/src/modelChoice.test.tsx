// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_SOLUM_SETTINGS, mergeSettings } from '../../../packages/core/src/settings/settings'
import type { SolumText } from '../../../packages/core/src/texts'
import type { SettingsPatch, SolumSettings } from '../../../packages/core/src/types'
import { api, apiOf, type Bootstrap, type UsageReport } from './api'
import App from './App'
import { Workers } from './components/ModelChoice'
import { chooseIn, choicesIn, chosenIn, hasMenu, menuButton } from './menuTestFixture'
import { mockHome, homeConversationFixture } from './homeTestFixture'
import { SettingsModal } from './components/SettingsModal'
import { ModelPicker } from './components/ModelPicker'
import { GROK_COMPATIBILITY_NOTES } from '../../../packages/core/src/texts'
import { UsageView } from './components/UsageView'
import { initializeI18n } from './i18n'
import { whyText } from './i18n/said'
import { insteadText } from './limits'
import { layRows, pointer } from './rowPointer'
import { WorkspaceApi } from './workspace'

let stored: SolumSettings
const levels = ['low','medium','high'] as const
const fixture = () => ({
  settings: structuredClone(stored), workspaceDir: '/w', workspaceKey: 'key', databaseRights: 'private', nextRuns: {}, schedulerTimeZone: 'UTC',
  budget: {limitUsd:0,spentUsd:0,callsWithoutCost:0,since:'2026-12-01T00:00:00Z',resetsAt:'2027-01-01T00:00:00Z',warning:false,usedUp:false,models:[]},
  models: [
    {id:'solum-local',name:'Solum Local',kind:'builtin',available:true,note:''},
    {id:'codex',name:'Codex',kind:'cli',command:'codex',available:true,note:'',efforts:levels,takesModel:true}, {id:'claude',name:'Claude',kind:'cli',command:'claude',available:true,note:'',efforts:[...levels,'max'],takesModel:true},
    {id:'ollama/small',name:'Small',kind:'local',command:'ollama',available:true,note:''}, {id:'quota',name:'Quota',kind:'builtin',available:true,note:'',takes:'codex'}, {id:'auto',name:'Solum chooses',kind:'builtin',available:true,note:''},
  ], savedViews: [], captures: {total:0,listed:0}, records:[],dashboards:[],evaluatedDashboards:[],activeMemorySystem:'memory-forest',memoryStatuses:[],memoryProposals:[],
  jobs:[],runs:[],overlaps:[],channels:[],agentServices:[], grokBotBridge:{command:'ssh'}, grokBotMcpConfig:{mcpServers:{}},
  exclusionRules:{excludeApps:[],excludeNotifications:{apps:[],keywords:[]}},audit:[], capture: { supported: false, state: 'off', permission: 'unknown' },
}) as unknown as Bootstrap
beforeEach(() => {
  stored=structuredClone(DEFAULT_SOLUM_SETTINGS)
  window.matchMedia=vi.fn(()=>Object.assign(new EventTarget(),{matches:false})) as unknown as typeof window.matchMedia
  HTMLDialogElement.prototype.showModal=function(){this.open=true}
  HTMLDialogElement.prototype.close=function(){this.open=false}
  localStorage.clear(); act(()=>initializeI18n().syncFromSettings(stored.general))
  vi.spyOn(api,'bootstrap').mockImplementation(async()=>fixture())
  vi.spyOn(api,'updateSettings').mockImplementation(async patch=>{stored=mergeSettings(stored,patch);return {settings:structuredClone(stored)}})
  // The Settings modal now shows the models of Ollama, which asks its own endpoint as soon as it is shown.
  vi.spyOn(api,'localModels').mockResolvedValue({local:{state:'missing',address:'127.0.0.1:11434',elsewhere:false,commandFound:false,version:null,models:[],loadedKnown:false,listedBytes:null,freeBytes:null},downloads:[]})
  vi.spyOn(api,'modelDownloads').mockResolvedValue([])
  // So do the accounts of the programs, here for somebody who has only one.
  vi.spyOn(api,'aiAccounts').mockResolvedValue({programs:[],oneLogin:[]})
  vi.spyOn(api,'modelKeys').mockResolvedValue([])
  vi.spyOn(api,'onboarding').mockResolvedValue({connections:{clis:[],ollama:{installed:false,running:false,modelCount:0,note:''},agents:[],inboxOpen:false,signInChecked:false}})
  vi.spyOn(api,'onboardingSignIn').mockResolvedValue({connections:{clis:[],ollama:{installed:false,running:false,modelCount:0,note:''},agents:[],inboxOpen:false,signInChecked:true}})
  vi.spyOn(api,'programs').mockResolvedValue([])
  // Settings → Models also reads the non-consuming metadata summary; keep this isolated fixture network-free.
  vi.spyOn(api,'modelSuggestionsSummary').mockResolvedValue({count:0,byProvider:{},requiresConsent:0,baseline:false,checkedAt:'2026-12-30T03:00:00Z',enabled:true,mutedProviders:[]})
})
afterEach(()=>{cleanup();vi.restoreAllMocks();act(()=>initializeI18n().syncFromSettings(DEFAULT_SOLUM_SETTINGS.general))})
const saved=()=>waitFor(()=>expect(document.querySelector('.settings-footer [role="status"]')?.textContent).toMatch(/Saved/))
const modal=()=>render(<SettingsModal data={fixture()} initialTab="models" close={vi.fn()} onSettings={vi.fn()}/>)
const box=(name:string)=>screen.getByRole('combobox',{name}) as HTMLSelectElement
const select=async(name:string,value:string)=>{fireEvent.change(box(name),{target:{value}});await saved()}
const press=(name:string)=>fireEvent.click(screen.getByRole('button',{name}))

describe('who answers, in the settings',()=>{
  const chat=()=>within(screen.getByRole('group',{name:'In the chat'}))
  it('takes the same three menus as the message field, and Quota as the first of them',async()=>{
    modal();expect(chosenIn('Provider',chat())).toBe('Choose an AI');expect(choicesIn('Provider',chat())).toEqual(['Quota','Codex','Claude','Ollama'])
    chooseIn('Provider','Claude',chat());await saved();expect(stored.models).toMatchObject({routingMode:'manual',defaultProvider:'claude',reasoningEffort:'auto'})
    chooseIn('Thinking','Maximum',chat());await saved();expect(stored.models).toMatchObject({defaultProvider:'claude',reasoningEffort:'max'})
    chooseIn('Provider','Quota',chat());await saved();expect(stored.models.routingMode).toBe('quota')
    expect([chosenIn('Provider',chat()),hasMenu('Model',chat())]).toEqual(['Quota · Codex',false])
  })
  it('gives each kind of work a model, a level that this model has, a range and an order of its own',async()=>{
    modal()
    expect(box('Coding').selectedOptions[0]!.textContent).toBe('Solum chooses')
    await select('Other work','claude');await select('Summarizing','codex')
    expect(stored.models.taskOverrides).toMatchObject({chat:'claude',summary:'codex',coding:''})
    const more=(name:string)=>{const details=screen.getByText(name).closest('details')!;details.open=true;fireEvent(details,new Event('toggle'))}
    more('More for Other work')
    expect([...box('Thinking for Other work').options].map(option=>option.value)).toEqual(['','low','medium','high','max'])
    await select('Thinking for Other work','max');await select('Weakest for Other work','standard')
    expect([...box('Strongest for Other work').options].map(option=>option.disabled)).toEqual([true,false,false])
    press('Use an order of its own');await saved()
    const list=()=>within(screen.getByRole('list',{name:'Order for Other work'}))
    fireEvent.click(list().getByRole('button',{name:'Move Claude up'}));await saved()
    fireEvent.click(list().getByRole('button',{name:'Remove Codex from Order for Other work'}));await saved()
    expect(stored.models.roles.chat).toEqual({effort:'max',min:'standard',max:'top',order:['claude','ollama']})
    expect(stored.models.providerPriority[0]).toBe('codex')
    expect(screen.getByText('More for Other work: Maximum, Standard model to Top model, own order')).toBeTruthy()
    press('Follow the general order');await saved();expect(stored.models.roles.chat.order).toEqual([])
  })
  const LIST='Programs that Solum may choose'
  it('has every connected program in one order, and switches one off for the choice by Solum alone',async()=>{
    const grok={id:'grok',name:'Grok CLI',kind:'cli',command:'grok',available:true,note:'',efforts:levels,room:{state:'room',left:62}}
    const data={...fixture(),models:[...fixture().models,grok,{id:'agy',name:'Antigravity CLI',kind:'cli',command:'agy',available:false,note:''}]} as unknown as Bootstrap
    render(<SettingsModal data={data} initialTab="models" close={vi.fn()} onSettings={vi.fn()}/>)
    const rows=()=>within(screen.getByRole('list',{name:LIST})).getAllByRole('listitem').map(item=>item.dataset.id)
    // None that was never put in the order is left out, and none that is not connected is shown.
    // What runs on this computer is asked last, so it stands there too.
    expect(rows()).toEqual(['codex','claude','grok','ollama'])
    expect(['Move Ollama up','Move Grok CLI down'].map(name=>(screen.getByRole('button',{name}) as HTMLButtonElement).disabled)).toEqual([true,true])
    expect(screen.getByRole('list',{name:LIST}).textContent).toContain('62% left')
    const may=()=>screen.getByRole('switch',{name:'Solum may choose Grok CLI'})
    expect(may().getAttribute('aria-checked')).toBe('true')
    fireEvent.click(may());await saved()
    expect(stored.models).toMatchObject({providersOff:['grok'],providerPriority:['codex','claude','ollama','grok']})
    expect([may().getAttribute('aria-checked'),rows()]).toEqual(['false',['codex','claude','grok','ollama']])
    fireEvent.click(screen.getByRole('button',{name:'Move Grok CLI up'}));await saved()
    expect([stored.models.providersOff,rows()]).toEqual([['grok'],['codex','grok','claude','ollama']])
  })
  it('sorts by dragging, and adds what is no program of its own',async()=>{
    modal();const items=()=>within(screen.getByRole('list',{name:LIST})).getAllByRole('listitem')
    layRows(()=>screen.getByRole('list',{name:LIST}))
    // Escape ends the drag and leaves the settings open, and a drag that ends outside changes nothing.
    pointer('down',items()[1],100,120);pointer('move',window,100,10)
    expect([items()[1].dataset.dragged,items()[0].dataset.dragging,items()[1].draggable]).toEqual(['true','true',false])
    const closing=vi.fn();window.addEventListener('keydown',closing);fireEvent.keyDown(document.body,{key:'Escape'});window.removeEventListener('keydown',closing)
    expect([closing.mock.calls.length,items()[1].dataset.dragged,items()[0].dataset.dragging]).toEqual([0,undefined,undefined]);pointer('up',window,100,10)
    pointer('down',items()[1],100,120);pointer('move',window,900,10);pointer('up',window,900,10)
    pointer('down',within(items()[1]).getByRole('button',{name:'Move Claude down'}),100,120);pointer('move',window,100,10);pointer('up',window,100,10)
    expect(api.updateSettings).not.toHaveBeenCalled()
    pointer('down',items()[1],100,120);pointer('move',window,100,10);pointer('up',window,100,10);await saved()
    expect(api.updateSettings).toHaveBeenCalledOnce();expect(stored.models.providerPriority.slice(0,2)).toEqual(['claude','codex'])
    await select('Add a model to '+LIST,'ollama/small');expect(stored.models.providerPriority.at(-1)).toBe('ollama/small')
  })
  it('never ends a drag in the list of another role or workspace, also when the same models are in it',()=>{
    const [here,elsewhere]=[apiOf('here'),apiOf('elsewhere')],saves=[vi.fn(async()=>true),vi.fn(async()=>true)],models=fixture().models
    const settings=mergeSettings(stored,{models:{roles:{chat:{order:['codex','claude']},coding:{order:['codex','claude']}}}} as SettingsPatch).models
    const shown=(of:typeof here,save:typeof saves[0])=><WorkspaceApi value={of}><Workers key={of===here?'here':'elsewhere'} models={models} settings={settings} save={save!} busy={false} options={[]}/></WorkspaceApi>
    const view=render(shown(here,saves[0]))
    for(const name of ['More for Coding: own order','More for Other work: own order']){const details=screen.getByText(name).closest('details')!;details.open=true;fireEvent(details,new Event('toggle'))}
    const list=(role:string)=>screen.getByRole('list',{name:`Order for ${role}`}),items=(role:string)=>within(list(role)).getAllByRole('listitem')
    layRows(()=>list('Other work'))
    pointer('down',items('Other work')[1],100,120);pointer('move',window,100,10)
    expect([items('Other work')[1]!.dataset.dragged,items('Coding')[1]!.dataset.dragged]).toEqual(['true',undefined])
    // The same list read again is still the same list.
    view.rerender(shown(here,saves[0]));expect(items('Other work')[1]!.dataset.dragged).toBe('true')
    view.rerender(shown(elsewhere,saves[1]));pointer('up',window,100,10)
    expect(saves.map(save=>save.mock.calls.length)).toEqual([0,0])
  })
  it('keeps the focus of the keyboard when the button that was pressed is gone or has nothing left to do',async()=>{
    modal();const button=(name:string)=>screen.getByRole('button',{name}),press=async(name:string)=>{button(name).focus();fireEvent.click(button(name));await saved()}
    await press('Move Claude up');expect(stored.models.providerPriority[0]).toBe('claude')
    // It is the first one now, so it can only go down.
    await waitFor(()=>expect(document.activeElement).toBe(button('Move Claude down')))
    // Below it is only what runs on this computer, which stays the last.
    await press('Move Claude down');await waitFor(()=>expect(document.activeElement).toBe(button('Move Claude up')))
    await select('Add a model to '+LIST,'ollama/small')
    await press(`Remove Small from ${LIST}`);await waitFor(()=>expect(document.activeElement).toBe(screen.getByRole('switch',{name:'Solum may choose Ollama'})))
    menuButton('Provider',within(screen.getByRole('group',{name:'In the chat'}))).focus()
    chooseIn('Provider','Claude',within(screen.getByRole('group',{name:'In the chat'})));await saved()
    await waitFor(()=>expect(document.activeElement).toBe(menuButton('Provider',within(screen.getByRole('group',{name:'In the chat'})))))
  })
  it('takes the names of a program, reserves and limits for a day, and puts back what is refused',async()=>{
    const data=fixture();for(const model of data.models)if(model.id==='claude')model.room={state:'room',left:62}
    render(<SettingsModal data={data} initialTab="models" close={vi.fn()} onSettings={vi.fn()}/>)
    const set=(role:string,name:string,value:string)=>{const input=screen.getByRole(role,{name}) as HTMLInputElement;fireEvent.change(input,{target:{value}});fireEvent.blur(input);return input}
    set('textbox','Light model of Codex','mini');await saved()
    // A reserve needs a limit that is known.
    expect(screen.queryByRole('spinbutton',{name:'Reserve of Codex (%)'})).toBeNull()
    set('spinbutton','Reserve of Claude (%)','25');await saved();set('spinbutton','Daily limit for Codex, in tokens','1000');await saved();set('spinbutton','All models together, in tokens a day','5000');await saved()
    expect(stored.models).toMatchObject({tierModels:{codex:{light:'mini'}},reserves:{claude:25},dailyTokenLimits:{codex:1000},tokenCapDay:5000})
    const calls=vi.mocked(api.updateSettings).mock.calls.length,input=set('textbox','Top model of Codex','--config x')
    expect((await screen.findByRole('alert')).textContent).toContain('is not a name of a model');expect(input.value).toBe('--config x'); expect(stored.models.tierModels.codex?.top).toBeUndefined()
    expect(vi.mocked(api.updateSettings).mock.calls).toHaveLength(calls)
  })
})

describe('the level of thinking in the canonical chat',()=>{
  it('changes next model and thinking by the same shared draft CAS without opening another conversation',async()=>{
    stored.general.onboardingCompleted=true
    const conversation=homeConversationFixture('continuous'),daemon=mockHome('key',{conversation})
    daemon.ask.mockImplementation(async req=>daemon.accept(req,{conversation,reply:'Answer',modelUsed:req.modelId??'claude',contextSnippets:[],routing:{task:'chat',mode:'manual',reason:'Chosen by you.',why:[{key:'Chosen by you.'},{key:'Thinking: {level}.',params:{level:{key:'High'}}}],skipped:[]}}))
    const send=async(text:string)=>{
      fireEvent.change(screen.getByRole('textbox',{name:'Message Solum'}),{target:{value:text}})
      await waitFor(()=>expect((screen.getByRole('button',{name:'Send message'}) as HTMLButtonElement).disabled).toBe(false))
      await act(async()=>{press('Send message')})
      await waitFor(()=>expect(daemon.ask.mock.lastCall?.[0].message).toBe(text))
      return daemon.ask.mock.lastCall![0]
    }
    render(<App/>);await waitFor(()=>expect(menuButton('Provider').disabled).toBe(false))
    chooseIn('Provider','Claude')
    expect(choicesIn('Thinking')).toEqual(['Default','Low','Medium','High','Maximum'])
    chooseIn('Thinking','Maximum')
    expect(await send('First')).toMatchObject({modelId:'claude',effort:'max'})
    expect(daemon.read().conversation?.id).toBe('continuous')
    await waitFor(()=>expect(document.querySelector('.routing-rationale')?.textContent).toContain('Thinking: High.'))
    chooseIn('Provider','Codex');expect(chosenIn('Thinking')).toBe('Default')
    expect(await send('Second')).toMatchObject({modelId:'codex',effort:undefined})
    expect(daemon.read().conversation?.id).toBe('continuous')
    expect(daemon.read().turns.map(turn=>turn.message)).toEqual(['First','Second'])
    chooseIn('Provider','Quota');expect(choicesIn('Thinking')).toHaveLength(5)
    chooseIn('Thinking','Low')
    await waitFor(()=>expect(daemon.read().draft.effort).toBe('low'))
    expect(daemon.read().draft.modelId).toBe('quota')
  })
})

describe('why a model was asked',()=>{
  it('names the program once when a limit was for one of its models alone',()=>{
    const routing=(answered:string)=>insteadText('en',{task:'chat',reason:'',skipped:[{model:'claude',reason:'',limit:{window:'seven_day_opus'}}]},answered,id=>id)
    expect(routing('claude')).toBe('claude: weekly Opus limit reached · reset time not known · another model of claude answered')
    expect(routing('codex')).toMatch(/codex answered instead$/)
  })
  it('says above the details that a model on this computer stands in, and why',()=>{
    const key='Solum could not reach the service, so a model on this computer answered without the web and without your tools, as you chose in Settings.' as const
    const routing={task:'chat' as const,reason:key,why:[{key}],skipped:[{model:'claude',reason:'Unreached'}]}
    expect(insteadText('en',routing,'ollama/small',id=>id)).toBe(key)
    expect(insteadText('ko',routing,'ollama/small',id=>id)).toMatch(/이 컴퓨터의 모델이/)
  })
  it('says above the details that no other program had anything left',()=>{
    const routing=(why:SolumText)=>insteadText('en',{task:'chat',mode:'quota',reason:'',why:[why],skipped:[{model:'claude',reason:'',limit:{window:'seven_day'}}]},'codex',id=>id)
    expect(routing({key:'Every program is at its limit. This one was asked all the same, because its limit ends first.'})).toBe('Every program is at its limit. This one was asked all the same, because its limit ends first.')
    expect(routing({key:'No other can be asked before it, so it uses the {reserve}% that you keep.',params:{reserve:10}})).toBe('No other can be asked before it, so it uses the 10% that you keep.')
  })
  it('is said in the language of the app, also with a time and for what an earlier version has stored',()=>{
    const why: SolumText[]=[{key:'{left}% of its {window} limit is left by its last report, and that resets on {resetsAt}.',params:{left:62,window:{key:'weekly'},resetsAt:'2030-01-10T12:00:00.000Z'}},{key:'Thinking: {level}.',params:{level:{key:'Low'}}}]
    expect(whyText({why,reason:'x'},'ko')).toMatch(/^마지막으로 알려 준 값으로 주간 한도가 62% 남았고, .*에 초기화됩니다\. 생각 수준: 낮음\.$/)
    expect(whyText({reason:'Your choice for coding.'},'ja')).toContain('コーディング')
    expect(whyText({why:[{key:'Of a later version' as never}],reason:'As it was.'},'ko')).toBe('As it was.')
  })
  it('is in Usage, with the order of Quota now',async()=>{
    const report={days:30,totals:[],daily:[],budget:{...fixture().budget,caps:[{period:'day',limitTokens:50,usedTokens:50,incomplete:false,usedUp:true,resetsAt:''}]},limits:[],
      calls:[{id:'1',at:'2026-12-29T00:00:00Z',model:'claude',task:'chat',mode:'quota',reason:'It is its turn.',why:[{key:'It is its turn.'}],status:'ok',inputTokens:1,cachedInputTokens:0,outputTokens:1,usageSource:'measured',durationMs:1}],
      quota:[{model:'claude',reserve:10,why:{key:'Your subscriptions take turns.'}},{model:'grok',reserve:10,why:{key:'Your subscriptions take turns.'}},{model:'codex',reserve:25,why:{key:'Only the {reserve}% that you keep is left.',params:{reserve:25}}}]} as unknown as UsageReport
    vi.spyOn(api,'usage').mockResolvedValue(report)
    vi.spyOn(api, 'modelKeys').mockResolvedValue([])
    const data = fixture()
    for (const model of data.models) if (['codex', 'claude'].includes(model.id)) model.signedIn = true
    const view=render(<UsageView data={data} refresh={vi.fn()} openModelSettings={vi.fn()}/>)
    expect(await screen.findByText('Number 1 for Quota now.')).toBeTruthy()
    // One that is not installed has no place.
    expect(screen.getByText('Number 2 for Quota now.').closest('p')!.textContent).toBe('Number 2 for Quota now. Only the 25% that you keep is left. Reserve: 25%.')
    expect(document.querySelector('.routing-feed p')!.textContent).toBe('Quota: It is its turn.')
    expect(screen.getByText(/All models together: 50 of 50 tokens today\. Limit reached/)).toBeTruthy()
    // One that is switched off has none either, also while the chat uses another program than Quota would.
    view.unmount();stored=mergeSettings(stored,{models:{routingMode:'manual',defaultProvider:'codex'}})
    vi.mocked(api.usage).mockResolvedValue({...report,quota:report.quota!.map(place=>place.model==='claude'?{...place,off:true}:place)})
    render(<UsageView data={data} refresh={vi.fn()} openModelSettings={vi.fn()}/>)
    expect((await screen.findByText('Number 1 for Quota now.')).closest('p')!.textContent).toContain('Reserve: 25%.')
    expect(screen.queryByText('Number 2 for Quota now.')).toBeNull()
  })
})

it('keeps unchecked Grok out of the model choices but offers a safe explicit compatibility check and refresh',async()=>{
  const grok={id:'grok',name:'Grok CLI',kind:'cli' as const,command:'grok',installed:true,available:false,compatibility:'unchecked' as const,note:GROK_COMPATIBILITY_NOTES.unchecked}
  const data={...fixture(),models:[...fixture().models,grok]}
  const refresh=vi.fn(async()=>{}),probe=vi.spyOn(api,'signIn').mockResolvedValue({signedIn:null,compatibility:'compatible',
    compatibilityNote:GROK_COMPATIBILITY_NOTES.compatible,note:'This Grok CLI version does not advertise a read-only account status command. Solum did not start sign-in.'})
  const screenView=render(<><ModelPicker models={data.models} label="Fixture picker" picked="" defaultModel="grok" disabled={false} onChange={vi.fn()}/><SettingsModal data={data} initialTab="models" close={vi.fn()} onSettings={vi.fn()} onData={refresh}/></>)
  expect([...box('Fixture picker').options].some(option=>option.value==='grok')).toBe(false)
  expect(box('Fixture picker').options[0].disabled).toBe(true)
  expect(probe).not.toHaveBeenCalled()
  expect(screen.getByText(GROK_COMPATIBILITY_NOTES.unchecked)).toBeTruthy()
  const check=screen.getByRole<HTMLButtonElement>('button',{name:'Check compatibility and sign-in'})
  await waitFor(()=>expect(check.disabled).toBe(false))
  fireEvent.click(check)
  await waitFor(()=>expect(refresh).toHaveBeenCalledTimes(1));expect(probe).toHaveBeenCalledExactlyOnceWith('grok')
  expect(screen.getByText(GROK_COMPATIBILITY_NOTES.compatible)).toBeTruthy()
  const ready={...data,models:[...fixture().models,{...grok,available:false,compatibility:'compatible' as const,note:GROK_COMPATIBILITY_NOTES.compatible}]}
  screenView.rerender(<><ModelPicker models={ready.models} label="Fixture picker" picked="grok" defaultModel="codex" disabled={false} onChange={vi.fn()}/><SettingsModal data={ready} initialTab="models" close={vi.fn()} onSettings={vi.fn()} onData={refresh}/></>)
  expect(box('Fixture picker').selectedOptions[0].textContent).toBe('Grok CLI · Unavailable')
});
