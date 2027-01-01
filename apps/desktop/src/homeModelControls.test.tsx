// @vitest-environment jsdom
import {act,cleanup,fireEvent,render,screen,waitFor,within} from '@testing-library/react'
import {afterEach,describe,expect,it,vi} from 'vitest'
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

type Entry=Bootstrap['models'][number]&{provider?:string;serviceTier?:'fast'}
const models:Entry[]=[
  {id:'solum-local',name:'Solum Local',kind:'builtin',available:true,note:''},
  {id:'auto',name:'Auto',kind:'builtin',available:true,note:''},
  {id:'codex',name:'Codex',kind:'cli',available:true,note:'',efforts:['low','high']},
  {id:'codex/fixture-one',provider:'codex',model:'fixture-one',name:'Fixture One',kind:'cli',available:true,note:'',efforts:['low','high']},
  {id:'codex/fixture-one/fast',provider:'codex',model:'fixture-one',serviceTier:'fast',name:'Fixture One Fast',kind:'cli',available:true,note:'',efforts:['low']},
  {id:'codex/fixture-two',provider:'codex',model:'fixture-two',name:'Fixture Two',kind:'cli',available:true,note:'',efforts:['medium']},
  {id:'claude',name:'Claude',kind:'cli',available:true,note:'',efforts:['high']},
  {id:'claude/fixture-opus',provider:'claude',model:'fixture-opus',name:'Fixture Opus',kind:'cli',available:true,note:'',efforts:['high','max']},
]
const select=(name:string)=>screen.getByRole('combobox',{name}) as HTMLSelectElement
afterEach(()=>{cleanup();vi.restoreAllMocks();act(()=>initializeI18n().setPreference('en'))})
function Controls({initial='',defaultModel='auto',disabled=false,choices=models}:{initial?:string;defaultModel?:string;disabled?:boolean;choices?:Entry[]}) {
  const [selection,setSelection]=useState<{modelId?:string;effort?:Effort}>({modelId:initial||undefined})
  return <><HomeModelControls models={choices} picked={selection.modelId??''} defaultModel={defaultModel} effort={selection.effort} disabled={disabled} change={setSelection}/><output data-testid="selection">{JSON.stringify(selection)}</output></>
}

describe('shared exact model selector',()=>{
  it('shows the effective provider directly and only verified model versions',()=>{
    render(<Controls defaultModel="codex"/>)
    expect(select('Chat model').value).toBe('')
    expect(select('Chat model').textContent).not.toContain('Workspace default')
    expect([...select('Chat model').options].map(item=>item.value)).toEqual(['','codex','claude','auto'])
    expect([...select('Model version').options].map(item=>item.value)).toEqual(['','codex/fixture-one','codex/fixture-two'])
    expect(screen.queryByRole('button',{name:'Fast mode'})).toBeNull()
    expect(screen.getByTestId('selection').textContent).toBe('{}')
    fireEvent.change(select('Model version'),{target:{value:'codex/fixture-one'}})
    expect(screen.getByTestId('selection').textContent).toBe('{"modelId":"codex/fixture-one"}')
    expect(screen.getByRole('button',{name:'Fast mode'})).toBeTruthy()
    fireEvent.change(select('Thinking'),{target:{value:'high'}})
    fireEvent.click(screen.getByRole('button',{name:'Fast mode'}))
    expect(screen.getByRole('group',{name:'Turn on Fast mode?'})).toBeTruthy()
    expect(screen.getByTestId('selection').textContent).toBe('{"modelId":"codex/fixture-one","effort":"high"}')
    fireEvent.click(screen.getByRole('button',{name:'Cancel'}))
    expect(screen.queryByRole('group',{name:'Turn on Fast mode?'})).toBeNull()
    fireEvent.click(screen.getByRole('button',{name:'Fast mode'}))
    fireEvent.click(screen.getByRole('button',{name:'Turn on Fast mode'}))
    expect(screen.getByTestId('selection').textContent).toBe('{"modelId":"codex/fixture-one/fast"}')
    expect(select('Model version').value).toBe('codex/fixture-one')
    expect(screen.getByRole('button',{name:'Fast mode'}).getAttribute('aria-pressed')).toBe('true')
    expect([...select('Thinking').options].map(item=>item.value)).toEqual(['','low'])
    fireEvent.click(screen.getByRole('button',{name:'Fast mode'}))
    expect(screen.getByTestId('selection').textContent).toBe('{"modelId":"codex/fixture-one"}')
    fireEvent.click(screen.getByRole('button',{name:'Fast mode'}))
    fireEvent.change(select('Model version'),{target:{value:'codex/fixture-two'}})
    expect(screen.queryByRole('group',{name:'Turn on Fast mode?'})).toBeNull()
    expect(screen.queryByRole('button',{name:'Fast mode'})).toBeNull()
    expect([...select('Thinking').options].map(item=>item.value)).toEqual(['','medium'])
    const oldVersion=select('Model version')
    fireEvent.change(select('Chat model'),{target:{value:'claude'}})
    expect(select('Model version')).not.toBe(oldVersion)
    expect([...select('Model version').options].map(item=>item.value)).toEqual(['','claude/fixture-opus'])
    expect([...select('Thinking').options].map(item=>item.value)).toEqual(['','high'])
    expect(screen.getByTestId('selection').textContent).toBe('{"modelId":"claude"}')
    fireEvent.change(select('Model version'),{target:{value:'claude/fixture-opus'}})
    expect([...select('Thinking').options].map(item=>item.value)).toEqual(['','high','max'])
    fireEvent.change(select('Chat model'),{target:{value:'codex'}})
    expect([...select('Model version').options].map(item=>item.value)).toEqual(['','codex/fixture-one','codex/fixture-two'])
    fireEvent.change(select('Chat model'),{target:{value:'auto'}})
    expect(screen.queryByRole('combobox',{name:'Model version'})).toBeNull()
  })

  it('says which model comes from the settings, and where Fast mode is',()=>{
    render(<Controls defaultModel="codex"/>)
    expect(select('Chat model').selectedOptions[0].textContent).toBe('Codex CLI · Default')
    expect(select('Model version').getAttribute('aria-description')).toContain('Fast mode appears here')
    fireEvent.change(select('Chat model'),{target:{value:'codex'}})
    expect(screen.getByTestId('selection').textContent).toBe('{"modelId":"codex"}')
    expect(select('Chat model').options[0].textContent).toBe('Use settings default')
    fireEvent.change(select('Model version'),{target:{value:'codex/fixture-one'}})
    expect(select('Chat model').selectedOptions[0].textContent).toBe('Codex CLI')
    expect(select('Model version').getAttribute('aria-description')).toBeNull()
    // The same model as in the settings, but chosen here: it stays when the settings change.
    fireEvent.change(select('Model version'),{target:{value:''}})
    expect(select('Chat model').selectedOptions[0].textContent).toBe('Codex CLI')
    fireEvent.change(select('Chat model'),{target:{value:''}})
    expect(select('Chat model').selectedOptions[0].textContent).toBe('Codex CLI · Default')
    fireEvent.change(select('Chat model'),{target:{value:'claude'}})
    expect(select('Model version').getAttribute('aria-description')).toBeNull()
  })
  it('uses the same labelled native groups and exact IDs across the model menus',()=>{
    const entry=(id:string,name:string,kind:Entry['kind']='cli',available=true):Entry=>({id,name,kind,available,note:''})
    const inventory=[...models,entry('opencode/ten','Model 10 (OpenCode)'),entry('auto_quota','Auto + Quota','builtin'),
      entry('cursor-agent','Grok Build'),entry('ollama/remote','Remote (Ollama)','api'),entry('apple-intelligence','Apple Intelligence','local'),
      {...entry('opencode/two','Model 2 (OpenCode)'),learns:true},entry('grok','Grok'),entry('quota','Quota','builtin'),
      entry('ollama/bge-small','Embedding model','local'),entry('agy','Gemini'),entry('openai-api@fixture/model','Model (OpenAI API, Work)','api'),
      entry('anthropic-api/disconnected','Gone (Anthropic API)','api',false),entry('a-disconnected-cli','Disconnected CLI','cli',false)].reverse()
    const change=vi.fn()
    render(<><Controls initial="codex" choices={inventory}/><ModelPicker models={inventory.filter(item=>!item.provider)}
      label="Auxiliary model" picked="" defaultModel="codex" disabled={false} onChange={change}/></>)
    const primary=select('Chat model'), auxiliary=select('Auxiliary model')
    for(const picker of [primary,auxiliary]){
      expect(picker.options[0].value).toBe('')
      const sections=within(picker).getAllByRole('group')
      expect(sections.map(group=>group.getAttribute('label'))).toEqual(['CLI','API','On this computer','Ollama','OpenCode','Routing mode'])
      expect(sections.map(group=>within(group).getAllByRole('option').map(option=>[option.getAttribute('value'),option.textContent]))).toEqual([
        [['codex','Codex CLI'],['claude','Claude CLI'],['agy','Antigravity CLI'],['grok','Grok CLI'],['cursor-agent','Grok Build']],
        [['openai-api@fixture/model','Model (OpenAI API, Work)']],
        [['apple-intelligence','Apple Intelligence']],
        [['ollama/remote','Remote']],
        [['opencode/two','Model 2 · May learn from what you send'],['opencode/ten','Model 10']],
        [['auto','Auto'],['quota','Quota'],['auto_quota','Auto + Quota']],
      ])
      picker.focus()
      expect(document.activeElement).toBe(picker)
      expect(fireEvent.keyDown(picker,{key:'ArrowDown'})).toBe(true)
    }
    fireEvent.change(primary,{target:{value:'opencode/ten'}})
    expect(screen.getByTestId('selection').textContent).toBe('{"modelId":"opencode/ten"}')
    expect(screen.queryByRole('combobox',{name:'Model version'})).toBeNull()
    fireEvent.change(auxiliary,{target:{value:'openai-api@fixture/model'}})
    expect(change).toHaveBeenCalledExactlyOnceWith('openai-api@fixture/model')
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
    expect(screen.queryByRole('combobox',{name:'Chat model'})).toBeNull()
    fireEvent.click(screen.getByRole('button',{name:'Options'}))
    const option=await screen.findByRole('option',{name:/^Free Fixture · May learn from what you send/}) as HTMLOptionElement
    expect(option.disabled).toBe(true)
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
  it('groups only actual AGY level peers and preserves the exact model slug across family and thinking changes',()=>{
    const agy=(model:string,name:string,available=true):Entry=>({id:'agy/'+model,provider:'agy',model,name,kind:'cli',available,note:'',efforts:[]})
    const choices:Entry[]=[...models,{id:'agy',name:'Antigravity',kind:'cli',available:true,note:'',efforts:['high']},
      agy('fixture-pro-none','Fixture Pro (None)'),agy('fixture-pro-high','Fixture Pro (High)'),
      agy('fixture-pro-max','Fixture Pro (Max)',false),
      agy('fixture-flash-low','Fixture Flash (Low)'),agy('fixture-flash-high','Fixture Flash (High)'),
      agy('fixture-single-xhigh','Fixture single'),agy('fixture-pro-fast','Fixture Fast'),agy('ordinary-model','Ordinary')]
    render(<Controls initial="agy" choices={choices}/>)
    expect([...select('Chat model').options].map(item=>item.value)).toEqual(['','codex','claude','agy','auto'])
    fireEvent.change(select('Thinking'),{target:{value:'high'}})
    expect(screen.getByTestId('selection').textContent).toBe('{"modelId":"agy","effort":"high"}')
    expect([...select('Model version').options].map(item=>[item.value,item.textContent])).toEqual([
      ['','Provider chooses model'],['agy/fixture-pro-none','Fixture Pro'],['agy/fixture-flash-low','Fixture Flash'],
      ['agy/fixture-single-xhigh','Fixture single'],['agy/fixture-pro-fast','Fixture Fast'],['agy/ordinary-model','Ordinary']])
    fireEvent.change(select('Model version'),{target:{value:'agy/fixture-pro-none'}})
    expect(screen.getByTestId('selection').textContent).toBe('{"modelId":"agy/fixture-pro-none"}')
    expect([...select('Thinking').options].map(item=>[item.value,item.disabled])).toEqual([
      ['agy/fixture-pro-none',false],['agy/fixture-pro-high',false],['agy/fixture-pro-max',true]])
    fireEvent.change(select('Thinking'),{target:{value:'agy/fixture-pro-max'}})
    expect(screen.getByTestId('selection').textContent).toBe('{"modelId":"agy/fixture-pro-none"}')
    fireEvent.change(select('Thinking'),{target:{value:'agy/fixture-pro-high'}})
    expect(select('Model version').value).toBe('agy/fixture-pro-none')
    expect(screen.getByTestId('selection').textContent).toBe('{"modelId":"agy/fixture-pro-high"}')
    fireEvent.change(select('Model version'),{target:{value:'agy/fixture-flash-low'}})
    expect(select('Thinking').value).toBe('agy/fixture-flash-high')
    expect(screen.getByTestId('selection').textContent).toBe('{"modelId":"agy/fixture-flash-high"}')
    fireEvent.change(select('Model version'),{target:{value:'agy/fixture-single-xhigh'}})
    expect(screen.queryByRole('combobox',{name:'Thinking'})).toBeNull()
    expect(screen.getByTestId('selection').textContent).toBe('{"modelId":"agy/fixture-single-xhigh"}')
    fireEvent.change(select('Model version'),{target:{value:'agy/fixture-pro-fast'}})
    expect(screen.queryByRole('button',{name:'Fast mode'})).toBeNull()
    expect(screen.getByTestId('selection').textContent).toBe('{"modelId":"agy/fixture-pro-fast"}')
    fireEvent.change(select('Chat model'),{target:{value:'codex'}})
    expect([...select('Model version').options].map(item=>item.value)).toEqual(['','codex/fixture-one','codex/fixture-two'])
  })

  it('never offers the internal workspace lookup as an AI model',()=>{
    render(<Controls defaultModel="solum-local"/>)
    expect(select('Chat model').selectedOptions[0].textContent).toBe('No model')
    expect([...select('Chat model').options].map(item=>item.value)).not.toContain('solum-local')
    expect(screen.queryByRole('combobox',{name:'Model version'})).toBeNull()
    fireEvent.change(select('Chat model'),{target:{value:'claude'}})
    expect(select('Chat model').value).toBe('claude')
  })
  it('reflects a shared selection made in Home into Timeline and submits exactly that variant once',async()=>{
    const daemon=mockHome('key',{conversation:homeConversationFixture('continuous')})
    const data={settings:DEFAULT_SOLUM_SETTINGS,workspaceKey:'key',workspaceDir:'/synthetic',models:models.filter(row=>!row.provider),homeModels:models,evaluatedDashboards:[],records:[],savedViews:[],memoryStatuses:[]} as unknown as Bootstrap
    const view=render(<><div data-testid="home"><HomeView data={data} refresh={async()=>{}} visible picked="" defaultModel="auto" selectModel={()=>{}}/></div>
      <div data-testid="timeline"><TimelineConversation workspaceKey="key" onExpandHome={()=>{}} nativeOverlay={false} beforeClose={{current:undefined}} modelChoices={models} modelDefault="auto"/></div></>)
    const home=within(view.getByTestId('home')),timeline=within(view.getByTestId('timeline'))
    fireEvent.click(timeline.getByRole('button',{name:'Options'}))
    const homeProvider=home.getByRole('combobox',{name:'Chat model'}) as HTMLSelectElement
    await waitFor(()=>expect(homeProvider.disabled).toBe(false))
    await waitFor(()=>expect((timeline.getByRole('combobox',{name:'Chat model'}) as HTMLSelectElement).disabled).toBe(false))
    fireEvent.change(homeProvider,{target:{value:'codex'}})
    fireEvent.change(home.getByRole('combobox',{name:'Model version'}),{target:{value:'codex/fixture-one'}})
    fireEvent.click(home.getByRole('button',{name:'Fast mode'}))
    fireEvent.click(home.getByRole('button',{name:'Turn on Fast mode'}))
    fireEvent.change(home.getByRole('combobox',{name:'Thinking'}),{target:{value:'low'}})
    await waitFor(()=>expect(daemon.read().draft).toMatchObject({modelId:'codex/fixture-one/fast',effort:'low'}))
    await waitFor(()=>expect(timeline.getByRole('button',{name:'Fast mode'}).getAttribute('aria-pressed')).toBe('true'),{timeout:3000})
    expect((timeline.getByRole('combobox',{name:'Model version'}) as HTMLSelectElement).value).toBe('codex/fixture-one')
    expect((timeline.getByRole('combobox',{name:'Thinking'}) as HTMLSelectElement).value).toBe('low')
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
    render(<HomeView data={data} refresh={async()=>{}} visible picked="" defaultModel="auto" selectModel={()=>{}}/>)
    await waitFor(()=>expect((screen.getByRole('combobox',{name:'Chat model'}) as HTMLSelectElement).disabled).toBe(false))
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
    const view=render(both(models)),surfaces=['home','timeline'].map(id=>within(view.getByTestId(id)))
    fireEvent.click(within(view.getByTestId('timeline')).getByRole('button',{name:'Options'}))
    for(const surface of surfaces){
      const provider=surface.getByRole('combobox',{name:'Chat model'}) as HTMLSelectElement
      await waitFor(()=>expect(provider.disabled).toBe(false))
      expect(provider.selectedOptions[0].textContent).toBe('Fixture One Fast · Default')
      expect((surface.getByRole('combobox',{name:'Model version'}) as HTMLSelectElement).value).toBe('codex/fixture-one')
      expect(surface.getByRole('button',{name:'Fast mode'}).getAttribute('aria-pressed')).toBe('true')
    }
    // A choice here is one of its own, and without it the default is back.
    fireEvent.click(surfaces[0].getByRole('button',{name:'Fast mode'}))
    await waitFor(()=>expect(daemon.read().draft.modelId).toBe('codex/fixture-one'))
    fireEvent.change(surfaces[0].getByRole('combobox',{name:'Chat model'}),{target:{value:''}})
    await waitFor(()=>expect(daemon.read().draft.modelId).toBeUndefined())
    expect(surfaces[0].getByRole('button',{name:'Fast mode'}).getAttribute('aria-pressed')).toBe('true')
    fireEvent.change(surfaces[0].getByRole('textbox',{name:'Message Solum'}),{target:{value:'Kept words'}})
    view.rerender(both(models.filter(row=>row.serviceTier!=='fast')))
    for(const surface of surfaces){
      expect(surface.getByText(/^The default model from Settings is not available now/)).toBeTruthy()
      expect((surface.getByRole('combobox',{name:'Chat model'}) as HTMLSelectElement).selectedOptions[0].textContent).toBe(DEFAULT+' · Default · Unavailable')
    }
    expect((surfaces[0].getByRole('button',{name:'Send message'}) as HTMLButtonElement).disabled).toBe(true)
    expect((surfaces[0].getByRole('textbox',{name:'Message Solum'}) as HTMLTextAreaElement).value).toBe('Kept words')
    expect(daemon.ask).not.toHaveBeenCalled()
  })
  it('names an exact default where only whole programs can be chosen, and says when it is gone',()=>{
    const picker=(every:Entry[])=><ModelPicker models={models.filter(row=>!row.provider)} every={every} label="Model" picked="" defaultModel="codex/fixture-one" disabled={false} onChange={()=>{}}/>
    const {rerender}=render(picker(models))
    expect([select('Model').options[0].textContent,select('Model').options[0].disabled]).toEqual(['Workspace default: Fixture One',false])
    expect([...select('Model').options].map(item=>item.value)).toEqual(['','solum-local','codex','claude','auto'])
    rerender(picker([]))
    expect([select('Model').options[0].textContent,select('Model').options[0].disabled]).toEqual(['Workspace default: codex/fixture-one · Unavailable',true])
  })
  it('shows a context line only when something is different from usual, and says what it is',async()=>{
    const file=(id:string,kind:'file'|'image',name:string)=>({id,name,mimeType:kind==='image'?'image/jpeg':'application/pdf',sizeBytes:1,relativePath:'uploads/'+id,kind,uploadedAt:'2026-12-01T00:00:00Z'})
    const data=(privacy:Partial<typeof DEFAULT_SOLUM_SETTINGS.privacy>={})=>({settings:{...DEFAULT_SOLUM_SETTINGS,privacy:{...DEFAULT_SOLUM_SETTINGS.privacy,homeWebSearch:true,...privacy}},workspaceKey:'key',workspaceDir:'/synthetic',models:models.filter(row=>!row.provider),homeModels:models,evaluatedDashboards:[],records:[],savedViews:[],memoryStatuses:[]} as unknown as Bootstrap)
    const shown=async(initial:Parameters<typeof mockHome>[1],props:{defaultModel?:string;privacy?:Partial<typeof DEFAULT_SOLUM_SETTINGS.privacy>}={})=>{
      mockHome('key',initial)
      const page=render(<HomeView data={data(props.privacy)} refresh={async()=>{}} visible picked="" defaultModel={props.defaultModel??'codex'} selectModel={()=>{}}/>)
      await waitFor(()=>expect((within(page.container).getByRole('combobox',{name:'Chat model'}) as HTMLSelectElement).disabled).toBe(false))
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
    const picture=file('pic','image','Screen.jpg')
    expect(await summary({draft:draft({attachmentIds:['pic'],attachments:[picture]})})).toBe('With a picture of your screen')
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
