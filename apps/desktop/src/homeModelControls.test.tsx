// @vitest-environment jsdom
import {act,cleanup,fireEvent,render,screen,waitFor,within} from '@testing-library/react'
import {afterEach,beforeEach,describe,expect,it,vi} from 'vitest'
import {useState} from 'react'
import {HomeModelControls} from './components/HomeModelControls'
import {HomeView} from './components/HomeView'
import {ModelPicker} from './components/ModelPicker'
import {TimelineConversation} from './components/TimelineConversation'
import type {Bootstrap,Effort} from './api'
import {DEFAULT_SOLUM_SETTINGS} from '../../../packages/core/src/settings/settings'
import {initializeI18n} from './i18n'
import {mockHome,homeConversationFixture,homeTurnFixture} from './homeTestFixture'
import {ChatAnswer} from './components/ChatAnswer'
import {api} from './api'
import {triedModel} from './triedModel'
import {keepPick} from './modelPicks'
import {chooseIn,choicesIn,chosenIn,hasMenu,menuButton,openMenu,rowsIn} from './menuTestFixture'

type Entry=Bootstrap['models'][number]
const models:Entry[]=[
  {id:'codex',name:'Codex',kind:'cli',available:true,note:'',efforts:['low','high'],room:{state:'room',left:62}},
  {id:'codex/fixture-one',provider:'codex',model:'fixture-one',name:'Fixture One (Codex)',kind:'cli',available:true,note:'',efforts:['low','high']},
  {id:'codex/fixture-one/fast',provider:'codex',model:'fixture-one',serviceTier:'fast',name:'Fixture One (Codex) · Fast',kind:'cli',available:true,note:'',efforts:['low','high']},
  {id:'codex/fixture-two',provider:'codex',model:'fixture-two',name:'Fixture Two (Codex)',kind:'cli',available:true,note:'',efforts:['medium']},
  {id:'claude',name:'Claude',kind:'cli',available:true,note:'',efforts:['high']},
  {id:'claude/fixture-opus',provider:'claude',model:'fixture-opus',name:'Claude Fixture Opus (latest)',kind:'cli',available:true,note:'',efforts:['high','max']},
  {id:'solum-local',name:'Solum Local',kind:'builtin',available:true,note:''},
  {id:'quota',name:'Quota',kind:'builtin',available:true,note:'',takes:'claude'},
  {id:'auto',name:'Solum chooses',kind:'builtin',available:true,note:''},
]
const select=(name:string)=>screen.getByRole('combobox',{name}) as HTMLSelectElement
const selection=()=>JSON.parse(screen.getByTestId('selection').textContent!)
const inHome=(view:{getByTestId:(id:string)=>HTMLElement},id='home')=>within(view.getByTestId(id))
beforeEach(()=>window.localStorage.clear())
afterEach(()=>{cleanup();vi.restoreAllMocks();act(()=>initializeI18n().setPreference('en'))})
function Controls({initial='',defaultModel='quota',choices=models,...rest}:{initial?:string;defaultModel?:string;choices?:Entry[]}&Partial<Parameters<typeof HomeModelControls>[0]>) {
  const [selection,setSelection]=useState<{modelId?:string;effort?:Effort}>({modelId:initial||undefined})
  return <><HomeModelControls models={choices} picked={selection.modelId??''} defaultModel={defaultModel} effort={selection.effort} disabled={false} change={setSelection} {...rest}/><output data-testid="selection">{JSON.stringify(selection)}</output></>
}

describe('provider, model and thinking beside each other',()=>{
  it('offers the connected programs, only the models of the chosen one, and only the levels of that model',()=>{
    render(<Controls defaultModel="codex"/>)
    expect(['Provider','Model','Thinking'].map(name=>chosenIn(name))).toEqual(['Codex','Default model','Default'])
    expect(choicesIn('Provider')).toEqual(['Quota','Codex','Claude'])
    expect(choicesIn('Model')).toEqual(['Default model','Fixture One','Fixture Two'])
    expect(choicesIn('Thinking')).toEqual(['Default','Low','High'])
    expect(selection()).toEqual({})
    chooseIn('Model','Fixture One');chooseIn('Thinking','High')
    expect(selection()).toEqual({modelId:'codex/fixture-one',effort:'high'})
    expect(choicesIn('Model')).toEqual(['Default model','Fixture One','Fixture Two','Fast mode'])
    chooseIn('Model','Fast mode')
    expect(selection()).toEqual({modelId:'codex/fixture-one/fast',effort:'high'})
    expect(chosenIn('Model')).toBe('Fixture One, Fast mode')
    const menu=openMenu('Model')
    expect(menu.getByRole('menuitemcheckbox',{name:/^Fast mode/}).getAttribute('aria-checked')).toBe('true')
    expect(menu.getByRole('menuitemradio',{name:'Fixture One'}).getAttribute('aria-checked')).toBe('true')
    fireEvent.click(menu.getByRole('menuitemcheckbox',{name:/^Fast mode/}))
    expect(selection()).toEqual({modelId:'codex/fixture-one',effort:'high'})
    // A level that the other model does not have goes.
    chooseIn('Model','Fixture Two')
    expect(selection()).toEqual({modelId:'codex/fixture-two'})
    expect(choicesIn('Thinking')).toEqual(['Default','Medium'])
    chooseIn('Provider','Claude')
    expect(selection()).toEqual({modelId:'claude'})
    expect(choicesIn('Model')).toEqual(['Default model','Fixture Opus'])
  })

  it('has the last model and level again when somebody comes back to a provider',()=>{
    render(<Controls defaultModel="codex"/>)
    chooseIn('Model','Fixture One');chooseIn('Thinking','High');chooseIn('Model','Fast mode')
    chooseIn('Provider','Claude');chooseIn('Model','Fixture Opus');chooseIn('Thinking','Maximum')
    chooseIn('Provider','Codex')
    expect(selection()).toEqual({modelId:'codex/fixture-one/fast',effort:'high'})
    chooseIn('Provider','Quota');chooseIn('Thinking','Medium');chooseIn('Provider','Claude')
    expect(selection()).toEqual({modelId:'claude/fixture-opus',effort:'max'})
    chooseIn('Provider','Quota')
    expect(selection()).toEqual({modelId:'quota',effort:'medium'})
  })

  it('takes the default of a provider when the last model of it is gone',()=>{
    keepPick({modelId:'codex/fixture-gone',effort:'high'});keepPick({modelId:'claude/fixture-opus',effort:'low'})
    render(<Controls/>)
    chooseIn('Provider','Codex')
    expect(selection()).toEqual({modelId:'codex'})
    chooseIn('Provider','Claude')
    expect(selection()).toEqual({modelId:'claude/fixture-opus'})
  })

  it('follows the settings again when somebody picks what they stand for',()=>{
    render(<Controls defaultModel="codex/fixture-one" defaultEffort="low"/>)
    expect(['Provider','Model','Thinking'].map(name=>chosenIn(name))).toEqual(['Codex','Fixture One','Low'])
    chooseIn('Model','Fixture Two')
    expect(selection()).toEqual({modelId:'codex/fixture-two'})
    chooseIn('Model','Fixture One')
    expect(selection()).toEqual({})
  })

  it('says with Quota which program that is now, and has no menu where there is nothing to choose',()=>{
    const {rerender}=render(<Controls/>)
    expect(chosenIn('Provider')).toBe('Quota · Claude')
    expect([hasMenu('Model'),hasMenu('Thinking')]).toEqual([false,true])
    expect(openMenu('Provider').getByRole('menuitemradio',{name:/^Quota/}).textContent).toContain('Uses the program with the most left until its reset.')
    fireEvent.keyDown(document.activeElement!,{key:'Escape'})
    rerender(<Controls choices={models.map(item=>({...item,efforts:[],...(item.id==='quota'&&{takes:'codex'})}))}/>)
    expect(chosenIn('Provider')).toBe('Quota · Codex')
    expect([hasMenu('Model'),hasMenu('Thinking')]).toEqual([false,false])
  })

  it('says what is left where that is known, lists nothing that is not connected, and leads to where it is',()=>{
    const connect=vi.fn(), until=new Date(2026,11,3,15,0).toISOString()
    vi.useFakeTimers({now:new Date(2026,11,3,9,0),toFake:['Date']})
    try{
      const row=(id:string,name:string,room?:Entry['room'],available=true):Entry=>({id,name,kind:'cli',available,note:'',efforts:[],room})
      render(<Controls connect={connect} choices={[row('codex','Codex',{state:'room',left:62}),row('claude','Claude',{state:'used',resetsAt:until}),row('grok','Grok CLI',{state:'unknown'}),
        row('agy','Antigravity CLI',undefined,false),{...row('openai-api/gpt','GPT (OpenAI API)'),kind:'api'},{...row('ollama/small','small (Ollama)'),kind:'local'},models.at(-2)!]}/>)
      expect(rowsIn(openMenu('Provider')).map(item=>[item.querySelector('.menu-row-name')!.firstChild!.textContent,item.querySelector('.menu-row-hint')?.textContent])).toEqual([
        ['Quota',undefined],['Codex','62% left'],['Claude','Limit reached until 3:00 PM'],['Grok CLI',undefined],['OpenAI API','Billed by use'],['Ollama','On this computer'],['Connect another…',undefined]])
      fireEvent.click(screen.getByRole('menuitem',{name:'Connect another…'}))
      expect(connect).toHaveBeenCalledOnce();expect(selection()).toEqual({})
    }finally{vi.useRealTimers()}
  })

  it('keeps what is chosen in sight when it is gone, and never puts another one in its place',()=>{
    render(<Controls initial="codex/fixture-gone"/>)
    expect([chosenIn('Provider'),chosenIn('Model')]).toEqual(['Codex','fixture-gone'])
    expect(selection()).toEqual({modelId:'codex/fixture-gone'})
    cleanup()
    render(<Controls initial="claude" choices={models.map(item=>item.id.startsWith('claude')?{...item,available:false,signedIn:false}:item)}/>)
    const row=openMenu('Provider').getByRole('menuitemradio',{name:/^Claude/})
    expect([row.getAttribute('aria-checked'),row.getAttribute('aria-disabled'),row.querySelector('.menu-row-hint')!.textContent]).toEqual(['true','true','Not signed in'])
  })

  it('shows one model of Antigravity once, and its levels as the thinking',()=>{
    const agy=(model:string,name:string,available=true):Entry=>({id:'agy/'+model,provider:'agy',model,name,kind:'cli',available,note:'',efforts:[]})
    const choices:Entry[]=[...models,{id:'agy',name:'Antigravity CLI',kind:'cli',available:true,note:'',efforts:['high']},
      agy('fixture-pro-none','Fixture Pro (None)'),agy('fixture-pro-high','Fixture Pro (High)'),agy('fixture-pro-max','Fixture Pro (Max)',false),
      agy('fixture-flash-low','Fixture Flash (Low)'),agy('fixture-flash-high','Fixture Flash (High)'),
      agy('fixture-single-xhigh','Fixture single'),agy('fixture-pro-fast','Fixture Fast'),agy('ordinary-model','Ordinary')]
    render(<Controls initial="agy" choices={choices}/>)
    expect(choicesIn('Model')).toEqual(['Default model','Fixture Pro','Fixture Flash','Fixture single','Fixture Fast','Ordinary'])
    chooseIn('Thinking','High')
    expect(selection()).toEqual({modelId:'agy',effort:'high'})
    chooseIn('Model','Fixture Pro')
    expect(selection()).toEqual({modelId:'agy/fixture-pro-none'})
    const levels=rowsIn(openMenu('Thinking'))
    expect(levels.map(item=>[item.textContent,item.getAttribute('aria-disabled')])).toEqual([['None',null],['High',null],['Maximum','true']])
    fireEvent.click(levels[2]!)
    expect(selection()).toEqual({modelId:'agy/fixture-pro-none'})
    fireEvent.click(levels[1]!)
    expect([selection(),chosenIn('Model'),chosenIn('Thinking')]).toEqual([{modelId:'agy/fixture-pro-high'},'Fixture Pro','High'])
    // The same level of the other model, where it has one.
    chooseIn('Model','Fixture Flash')
    expect([selection(),chosenIn('Thinking')]).toEqual([{modelId:'agy/fixture-flash-high'},'High'])
    chooseIn('Model','Fixture single')
    expect([selection(),hasMenu('Thinking')]).toEqual([{modelId:'agy/fixture-single-xhigh'},false])
  })

  it('offers no model of its own, and asks for an AI while nothing is chosen',()=>{
    render(<Controls defaultModel="solum-local"/>)
    expect(chosenIn('Provider')).toBe('Choose an AI')
    expect([hasMenu('Model'),hasMenu('Thinking')]).toEqual([false,false])
    expect(choicesIn('Provider')).toEqual(['Quota','Codex','Claude'])
    chooseIn('Provider','Claude')
    expect(selection()).toEqual({modelId:'claude'})
  })

  it('remembers nothing in incognito',()=>{
    render(<Controls forgets/>)
    chooseIn('Provider','Codex');chooseIn('Model','Fixture One');chooseIn('Provider','Claude');chooseIn('Provider','Codex')
    expect(selection()).toEqual({modelId:'codex'})
    expect(window.localStorage.length).toBe(0)
  })

  it('has the same models in the menus for other work, without the exact ones',()=>{
    const entry=(id:string,name:string,kind:Entry['kind']='cli',available=true):Entry=>({id,name,kind,available,note:''}), change=vi.fn()
    const inventory=[...models.filter(item=>!item.provider),entry('agy','Antigravity CLI'),entry('openai-api@1a2b3c4d/model','Model (OpenAI API, Work)','api'),entry('anthropic-api/gone','Gone (Anthropic API)','api',false),
      {...entry('opencode/two','Model 2 (OpenCode)'),learns:true},entry('opencode/ten','Model 10 (OpenCode)'),entry('ollama/remote','Remote (Ollama)','api'),entry('ollama/bge-small','Embedding model','local')]
    render(<ModelPicker models={inventory} label="Auxiliary model" picked="" defaultModel="quota" disabled={false} onChange={change}/>)
    const picker=select('Auxiliary model')
    expect([...picker.options].map(option=>[option.value,option.textContent])).toEqual([
      ['','Solum chooses'],['solum-local','No model'],['codex','Codex'],['claude','Claude'],['agy','Antigravity CLI'],['openai-api@1a2b3c4d/model','Model (OpenAI API, Work)'],
      ['opencode/two','Model 2 · May learn from what you send'],['opencode/ten','Model 10'],['ollama/remote','Remote (Ollama)']])
    expect(within(picker).getAllByRole('group').map(group=>group.getAttribute('label'))).toEqual(['OpenCode'])
    fireEvent.change(picker,{target:{value:'openai-api@1a2b3c4d/model'}})
    expect(change).toHaveBeenCalledExactlyOnceWith('openai-api@1a2b3c4d/model')
  })
  it('does not claim that the provider has used Fast mode',()=>{
    const {rerender,container}=render(<ChatAnswer answer={homeTurnFixture('Q',{modelUsed:'codex/fixture-one/fast',context:['x']})} modelName={id=>id}/>)
    expect(container.querySelector('.chat-answer-details')?.textContent).toContain('Solum is not told whether the provider used it')
    rerender(<ChatAnswer answer={homeTurnFixture('Q',{modelUsed:'codex/fixture-one',context:['x']})} modelName={id=>id}/>)
    expect(container.querySelector('.chat-answer-details')?.textContent).not.toContain('Fast mode')
  })
  it('sends nothing from the overlay to a model that may learn before the user has agreed, and keeps the draft',async()=>{
    const daemon=mockHome('key')
    const free={id:'opencode/free-fixture',name:'Free Fixture (OpenCode)',kind:'cli' as const,available:true,note:'',learns:true}
    const read=vi.spyOn(api,'homeModelChoices').mockResolvedValue({workspaceKey:'key',defaultModel:'codex',models:[...models,free]})
    const open=()=>render(<TimelineConversation workspaceKey="key" onExpandHome={()=>{}} nativeOverlay={false} beforeClose={{current:undefined}}/>)
    const page=open()
    expect(hasMenu('Provider')).toBe(false)
    fireEvent.click(screen.getByRole('button',{name:'Options'}))
    await waitFor(()=>expect(menuButton('Provider').disabled).toBe(false))
    expect(choicesIn('Provider')).toEqual(['Quota','Codex','Claude'])
    page.unmount()
    // Chosen in Home before, and the terms have changed since.
    daemon.set({draft:{...daemon.read().draft,value:'Kept words',modelId:free.id}})
    const again=open()
    expect(await screen.findByText(/Free Fixture \(OpenCode\) may learn from what you send\. Choose it in Home first/)).toBeTruthy()
    expect((screen.getByRole('button',{name:'Ask'}) as HTMLButtonElement).disabled).toBe(true)
    fireEvent.submit(screen.getByRole('textbox',{name:'Message Solum'}).closest('form')!)
    expect(daemon.ask).not.toHaveBeenCalled()
    expect(daemon.read().draft.value).toBe('Kept words')
    again.unmount()
    // The daemon leaves the mark out once there is a yes.
    read.mockResolvedValue({workspaceKey:'key',defaultModel:'codex',models:[...models,{...free,learns:undefined}]})
    open()
    await waitFor(()=>expect((screen.getByRole('button',{name:'Ask'}) as HTMLButtonElement).disabled).toBe(false))
  })
  it('says what to do when the chosen model is gone, and keeps the words',async()=>{
    const daemon=mockHome('key')
    daemon.set({draft:{...daemon.read().draft,value:'Kept words',modelId:'claude'}})
    vi.spyOn(api,'homeModelChoices').mockResolvedValue({workspaceKey:'key',defaultModel:'codex',models:models.map(item=>item.id==='claude'?{...item,available:false}:item)})
    render(<TimelineConversation workspaceKey="key" onExpandHome={()=>{}} nativeOverlay={false} beforeClose={{current:undefined}}/>)
    expect(await screen.findByText('This model is not available now. Choose another one here. What you wrote stays.')).toBeTruthy()
    expect((screen.getByRole('textbox',{name:'Message Solum'}) as HTMLTextAreaElement).value).toBe('Kept words')
  })
  it('reflects a shared selection made in Home into Timeline and submits exactly that variant once',async()=>{
    const daemon=mockHome('key',{conversation:homeConversationFixture('continuous')})
    const data={settings:DEFAULT_SOLUM_SETTINGS,workspaceKey:'key',workspaceDir:'/synthetic',models:models.filter(row=>!row.provider),homeModels:models,evaluatedDashboards:[],records:[],savedViews:[],memoryStatuses:[]} as unknown as Bootstrap
    const view=render(<><div data-testid="home"><HomeView data={data} refresh={async()=>{}} visible picked="" defaultModel="quota" selectModel={()=>{}}/></div>
      <div data-testid="timeline"><TimelineConversation workspaceKey="key" onExpandHome={()=>{}} nativeOverlay={false} beforeClose={{current:undefined}} modelChoices={models} modelDefault="quota"/></div></>)
    const home=inHome(view),timeline=inHome(view,'timeline')
    fireEvent.click(timeline.getByRole('button',{name:'Options'}))
    for(const place of [home,timeline])await waitFor(()=>expect(menuButton('Provider',place).disabled).toBe(false))
    chooseIn('Provider','Codex',home);chooseIn('Model','Fixture One',home);chooseIn('Model','Fast mode',home);chooseIn('Thinking','Low',home)
    await waitFor(()=>expect(daemon.read().draft).toMatchObject({modelId:'codex/fixture-one/fast',effort:'low'}))
    await waitFor(()=>expect(['Provider','Model','Thinking'].map(name=>chosenIn(name,timeline))).toEqual(['Codex','Fixture One, Fast mode','Low']),{timeout:3000})
    expect(daemon.ask).not.toHaveBeenCalled()
    fireEvent.change(timeline.getByRole('textbox',{name:'Message Solum'}),{target:{value:'Synthetic question'}})
    fireEvent.click(timeline.getByRole('button',{name:'Ask'}))
    await waitFor(()=>expect(daemon.ask).toHaveBeenCalledTimes(1))
    expect(daemon.ask.mock.lastCall?.[0]).toMatchObject({message:'Synthetic question',modelId:'codex/fixture-one/fast',effort:'low'})
    expect(daemon.read().conversation?.id).toBe('continuous')
  })
  it('takes no model from elsewhere into a chat that stays here, and says so',async()=>{
    const daemon=mockHome('key',{draft:{value:'Private words',onDevice:true,attachmentIds:[],attachments:[],revision:1}})
    const data={settings:DEFAULT_SOLUM_SETTINGS,workspaceKey:'key',workspaceDir:'/synthetic',models,homeModels:models,evaluatedDashboards:[],records:[],savedViews:[],memoryStatuses:[]} as unknown as Bootstrap
    render(<HomeView data={data} refresh={async()=>{}} visible picked="" defaultModel="quota" selectModel={()=>{}}/>)
    await waitFor(()=>expect(menuButton('Provider').disabled).toBe(false))
    expect([chosenIn('Provider'),choicesIn('Provider')]).toEqual(['Only on this computer',['Only on this computer']])
    act(()=>triedModel.set('openai-api/gpt-7'))
    expect(await screen.findByText('This Home chat stays on this computer, so it cannot use openai-api/gpt-7.')).toBeTruthy()
    expect(daemon.read().draft).toMatchObject({value:'Private words',onDevice:true});expect(daemon.read().draft.modelId).toBeUndefined()
    // It is taken once.
    expect(triedModel.get()).toBeUndefined()
  })

  it('uses an exact default with Fast in Home and Timeline while nothing is chosen there, and says when it is gone',async()=>{
    const daemon=mockHome('key'),DEFAULT='codex/fixture-one/fast'
    const data={settings:DEFAULT_SOLUM_SETTINGS,workspaceKey:'key',workspaceDir:'/synthetic',models:models.filter(row=>!row.provider),homeModels:models,evaluatedDashboards:[],records:[],savedViews:[],memoryStatuses:[]} as unknown as Bootstrap
    const both=(rows:Entry[])=><><div data-testid="home"><HomeView data={{...data,homeModels:rows}} refresh={async()=>{}} visible picked="" defaultModel={DEFAULT} selectModel={()=>{}}/></div>
      <div data-testid="timeline"><TimelineConversation workspaceKey="key" onExpandHome={()=>{}} nativeOverlay={false} beforeClose={{current:undefined}} modelChoices={rows} modelDefault={DEFAULT}/></div></>
    const view=render(both(models)),surfaces=['home','timeline'].map(id=>inHome(view,id)),shown=(surface:typeof surfaces[number])=>['Provider','Model'].map(name=>chosenIn(name,surface))
    fireEvent.click(surfaces[1]!.getByRole('button',{name:'Options'}))
    for(const surface of surfaces){
      await waitFor(()=>expect(menuButton('Provider',surface).disabled).toBe(false))
      expect(shown(surface)).toEqual(['Codex','Fixture One, Fast mode'])
    }
    // A choice here is one of its own, and the default is back with what it stands for.
    chooseIn('Model','Fast mode',surfaces[0])
    await waitFor(()=>expect(daemon.read().draft.modelId).toBe('codex/fixture-one'))
    chooseIn('Model','Fast mode',surfaces[0])
    await waitFor(()=>expect(daemon.read().draft.modelId).toBeUndefined())
    expect(shown(surfaces[0]!)).toEqual(['Codex','Fixture One, Fast mode'])
    fireEvent.change(surfaces[0]!.getByRole('textbox',{name:'Message Solum'}),{target:{value:'Kept words'}})
    view.rerender(both(models.filter(row=>row.serviceTier!=='fast')))
    for(const surface of surfaces){
      expect(surface.getByText(/^The default model from Settings is not available now/)).toBeTruthy()
      expect(shown(surface)).toEqual(['Codex','fixture-one/fast'])
    }
    expect((surfaces[0]!.getByRole('button',{name:'Send message'}) as HTMLButtonElement).disabled).toBe(true)
    expect((surfaces[0]!.getByRole('textbox',{name:'Message Solum'}) as HTMLTextAreaElement).value).toBe('Kept words')
    expect(daemon.ask).not.toHaveBeenCalled()
  })
  it('names an exact default where only whole programs can be chosen, and says when it is gone',()=>{
    const picker=(every:Entry[])=><ModelPicker models={models.filter(row=>!row.provider)} every={every} label="Model" picked="" defaultModel="codex/fixture-one" disabled={false} onChange={()=>{}}/>
    const {rerender}=render(picker(models))
    expect([select('Model').options[0].textContent,select('Model').options[0].disabled]).toEqual(['Workspace default: Fixture One (Codex)',false])
    expect([...select('Model').options].map(item=>item.value)).toEqual(['','auto','solum-local','codex','claude'])
    rerender(picker([]))
    expect([select('Model').options[0].textContent,select('Model').options[0].disabled]).toEqual(['Workspace default: Codex · fixture-one · Unavailable',true])
  })
  it('shows a context line only when something is different from usual, and says what it is',async()=>{
    const file=(id:string,kind:'file'|'image',name:string)=>({id,name,mimeType:kind==='image'?'image/jpeg':'application/pdf',sizeBytes:1,relativePath:'uploads/'+id,kind,uploadedAt:'2026-12-01T00:00:00Z'})
    const data=(privacy:Partial<typeof DEFAULT_SOLUM_SETTINGS.privacy>={})=>({settings:{...DEFAULT_SOLUM_SETTINGS,privacy:{...DEFAULT_SOLUM_SETTINGS.privacy,homeWebSearch:true,...privacy}},workspaceKey:'key',workspaceDir:'/synthetic',models:models.filter(row=>!row.provider),homeModels:models,evaluatedDashboards:[],records:[],savedViews:[],memoryStatuses:[]} as unknown as Bootstrap)
    const shown=async(initial:Parameters<typeof mockHome>[1],props:{defaultModel?:string;privacy?:Partial<typeof DEFAULT_SOLUM_SETTINGS.privacy>}={})=>{
      mockHome('key',initial)
      const page=render(<HomeView data={data(props.privacy)} refresh={async()=>{}} visible picked="" defaultModel={props.defaultModel??'codex'} selectModel={()=>{}}/>)
      await waitFor(()=>expect(menuButton('Provider',within(page.container)).disabled).toBe(false))
      const details=page.container.querySelector<HTMLDetailsElement>('.home-context-details')
      const note=page.container.querySelector('.home-context-note')
      if(details)expect(details.querySelector('p')?.textContent).toBeTruthy()
      return {page,details,summary:details?.querySelector('summary')?.textContent??note?.textContent}
    }
    const summary=async(initial:Parameters<typeof mockHome>[1],props:{defaultModel?:string;privacy?:Partial<typeof DEFAULT_SOLUM_SETTINGS.privacy>}={})=>{const view=await shown(initial,props);view.page.unmount();return view.summary}
    const draft=(extra:Partial<NonNullable<Parameters<typeof mockHome>[1]>['draft']>={})=>({value:'Hello',onDevice:false,attachmentIds:[],attachments:[],revision:1,...extra})
    // A usual message on a model elsewhere: no line at all.
    expect(await summary({conversation:homeConversationFixture(),turns:[homeTurnFixture('Earlier')],draft:draft()})).toBeUndefined()
    expect(await summary({draft:draft()},{privacy:{homeLocalOnly:true}})).toBeUndefined()
    expect(await summary({draft:draft()},{defaultModel:'solum-local'})).toBeUndefined()
    // Without earlier messages: one was kept on this computer.
    const kept=await shown({conversation:homeConversationFixture(),turns:[homeTurnFixture('Kept here',{onDevice:true,modelUsed:'solum-local'})],draft:draft()})
    expect(kept.summary).toBe('Without earlier messages')
    expect(kept.details!.textContent).toContain('except the ones that you kept on this computer')
    kept.page.unmount()
    // With a picture of your screen.
    const picture=file('pic','image','Screen.jpg'),words={...file('words','file','Screen.txt'),mimeType:'text/plain'}
    expect(await summary({draft:draft({attachmentIds:['pic','words'],attachments:[picture,words]})})).toBe('With a picture of your screen · 1 file goes to Codex')
    // One that was attached by hand is a file like any other.
    expect(await summary({draft:draft({attachmentIds:['pic'],attachments:[picture]})})).toBe('1 file goes to Codex')
    // Files that go along, with the model by name.
    const docs=[file('a','file','a.pdf'),file('b','file','b.pdf')]
    expect(await summary({draft:draft({attachmentIds:['a','b'],attachments:docs})},{defaultModel:'claude'})).toBe('2 files go to Claude')
    const one=await shown({draft:draft({attachmentIds:['a'],attachments:[docs[0]!]})},{defaultModel:'claude',privacy:{homeWebSearch:false}})
    expect(one.summary).toBe('1 file goes to Claude')
    expect(one.details).toBeNull()
    one.page.unmount()
    // Web and tools stay inside the details of a line that is there for another reason.
    const withWeb=await shown({draft:draft({attachmentIds:['a'],attachments:[docs[0]!]})})
    expect(withWeb.summary).toBe('1 file goes to Codex')
    expect(withWeb.details!.open).toBe(false)
    const net=withWeb.page.container.querySelector<HTMLDetailsElement>('.home-context-details')!
    fireEvent.click(net.querySelector('summary')!)
    expect(net.open).toBe(true)
    expect(net.textContent).toContain('may search the web')
    withWeb.page.unmount()
    // Workspace privacy remains an always visible notice of its own.
    const here=await shown({draft:draft({onDevice:true})},{privacy:{homeLocalOnly:true}})
    expect(here.summary).toBeUndefined()
    expect(within(here.page.container).getByText('This Home chat stays on this computer.').closest('details')).toBeNull()
    here.page.unmount()
  })
})
