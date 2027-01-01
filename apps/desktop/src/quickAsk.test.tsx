// @vitest-environment jsdom
import {act,cleanup,fireEvent,render,screen,waitFor} from '@testing-library/react'
import {afterEach,beforeEach,describe,expect,it,vi} from 'vitest'
import {QuickAskOverlay} from './components/QuickAskOverlay'
import {nativeQuickAsk,validatedQuickAskApps,validQuickAskShortcut,createQuickAskShortcutPreference,DEFAULT_QUICK_ASK_SHORTCUT} from './nativeQuickAsk'
import {nativeTimelineWindow} from './nativeTimelineWindow'
import {mockHome,homeConversationFixture,homeTurnFixture} from './homeTestFixture'
import {api} from './api'
import {initializeI18n} from './i18n'

vi.mock('@tauri-apps/api/event',()=>({listen:vi.fn(async()=>()=>{})}))
const choices=[{id:'auto',name:'Auto',kind:'builtin' as const,available:true,note:''},{id:'codex',name:'Codex',kind:'cli' as const,available:true,note:'',efforts:['high' as const]}]
const fixtureApps=[{id:'21:3:0',name:'Fixture Editor'},{id:'21:3:1',name:'Fixture Viewer'}]
beforeEach(()=>{
  act(()=>initializeI18n().setPreference('en'))
  vi.spyOn(api,'homeModelChoices').mockResolvedValue({workspaceKey:'key',defaultModel:'auto',models:choices})
  vi.spyOn(nativeQuickAsk,'apps').mockResolvedValue(fixtureApps)
  vi.spyOn(nativeQuickAsk,'launch').mockResolvedValue()
  vi.spyOn(nativeTimelineWindow,'expandHome').mockResolvedValue()
})
afterEach(()=>{cleanup();vi.restoreAllMocks()})
const mount=(close=vi.fn())=>render(<QuickAskOverlay workspaceKey="key" policyLocalOnly={false} modelDefault="auto" close={close}/>)
const askInput=()=>screen.getByRole('textbox',{name:'Message Solum'}) as HTMLTextAreaElement
describe('Quick Ask compact presentation',()=>{
  it('shows no pre-open history or app lookup, and uses the same canonical draft for explicit Ask',async()=>{
    const daemon=mockHome('key',{conversation:homeConversationFixture('continuous'),turns:[homeTurnFixture('Old question')]})
    mount()
    await waitFor(()=>expect(askInput().disabled).toBe(false))
    expect(screen.queryByText('Old question')).toBeNull()
    expect(nativeQuickAsk.apps).not.toHaveBeenCalled()
    expect(document.activeElement).toBe(askInput())
    expect(askInput().closest('form')!.compareDocumentPosition(screen.getByRole('log')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    fireEvent.change(askInput(),{target:{value:'Fixture question'}})
    expect(daemon.ask).not.toHaveBeenCalled()
    fireEvent.keyDown(askInput(),{key:'Enter',code:'Enter',isComposing:true})
    fireEvent.keyDown(askInput(),{key:'Enter',code:'Enter',shiftKey:true})
    expect(daemon.ask).not.toHaveBeenCalled()
    await waitFor(()=>expect((screen.getByRole('button',{name:'Ask'}) as HTMLButtonElement).disabled).toBe(false))
    fireEvent.keyDown(askInput(),{key:'Enter',code:'Enter'})
    await waitFor(()=>expect(daemon.ask).toHaveBeenCalledTimes(1))
    expect(daemon.ask.mock.lastCall?.[0].message).toBe('Fixture question')
    expect(daemon.ask.mock.lastCall?.[0].quick).toBe(true)
    expect(daemon.read().conversation?.id).toBe('continuous')
    expect(await screen.findByText('Fixture question')).toBeTruthy()
    expect(screen.queryByText('Old question')).toBeNull()
  })
  it('shows the chosen name and icon of the assistant',async()=>{
    mockHome('key')
    render(<QuickAskOverlay workspaceKey="key" identity={{assistantName:'Mochi',assistantIcon:'rabbit'}} policyLocalOnly={false} modelDefault="auto" close={vi.fn()}/>)
    const ask=screen.getByRole('button',{name:'Ask Mochi'})
    expect(ask.querySelector('[data-assistant-icon="rabbit"]')).toBeTruthy()
    expect(await screen.findByRole('textbox',{name:'Message Mochi'})).toBeTruthy()
  })
  it('searches only explicit Apps mode and launches the exactly selected result after syncing draft',async()=>{
    const daemon=mockHome('key')
    mount()
    await waitFor(()=>expect(askInput().disabled).toBe(false))
    fireEvent.change(askInput(),{target:{value:'Unsaved assistant draft'}})
    fireEvent.click(screen.getByRole('button',{name:'Apps'}))
    const input=screen.getByRole('combobox',{name:'Find an app'}) as HTMLInputElement
    expect(document.activeElement).toBe(input)
    fireEvent.change(input,{target:{value:'x'}})
    await act(async()=>{await new Promise(resolve=>setTimeout(resolve,150))})
    expect(nativeQuickAsk.apps).not.toHaveBeenCalled()
    fireEvent.change(input,{target:{value:'Fixture'}})
    await screen.findByRole('option',{name:'Fixture Editor'})
    expect(nativeQuickAsk.apps).toHaveBeenCalledExactlyOnceWith('Fixture')
    expect(nativeQuickAsk.launch).not.toHaveBeenCalled()
    fireEvent.keyDown(input,{key:'ArrowDown',code:'ArrowDown'})
    expect(screen.getByRole('option',{name:'Fixture Viewer'}).getAttribute('aria-selected')).toBe('true')
    fireEvent.keyDown(input,{key:'Enter',code:'Enter',isComposing:true})
    expect(nativeQuickAsk.launch).not.toHaveBeenCalled()
    fireEvent.keyDown(input,{key:'Enter',code:'Enter'})
    await waitFor(()=>expect(nativeQuickAsk.launch).toHaveBeenCalledExactlyOnceWith('21:3:1'))
    expect(daemon.read().draft.value).toBe('Unsaved assistant draft')
    expect(daemon.ask).not.toHaveBeenCalled()
  })
  it('never launches a stale result after a newer query or after returning to Ask',async()=>{
    mockHome('key')
    let resolveOld!:(value:typeof fixtureApps)=>void
    vi.mocked(nativeQuickAsk.apps).mockImplementation(query=>query==='old'?new Promise(resolve=>{resolveOld=resolve}):Promise.resolve([{id:'21:4:0',name:'New Fixture'}]))
    mount()
    await waitFor(()=>expect(askInput().disabled).toBe(false))
    fireEvent.click(screen.getByRole('button',{name:'Apps'}))
    const input=screen.getByRole('combobox',{name:'Find an app'})
    fireEvent.change(input,{target:{value:'old'}})
    await waitFor(()=>expect(nativeQuickAsk.apps).toHaveBeenCalledWith('old'))
    fireEvent.change(input,{target:{value:'new'}})
    await screen.findByRole('option',{name:'New Fixture'})
    await act(async()=>resolveOld(fixtureApps))
    expect(screen.queryByRole('option',{name:'Fixture Editor'})).toBeNull()
    fireEvent.click(screen.getByRole('button',{name:'Ask assistant'}))
    expect(screen.queryByRole('combobox',{name:'Find an app'})).toBeNull()
    expect(nativeQuickAsk.launch).not.toHaveBeenCalled()
  })
  it('flushes Escape and explicit Home expansion without sending or losing draft',async()=>{
    const daemon=mockHome('key'),close=vi.fn()
    mount(close)
    await waitFor(()=>expect(askInput().disabled).toBe(false))
    fireEvent.change(askInput(),{target:{value:'Retained'}})
    fireEvent.keyDown(askInput(),{key:'Escape',code:'Escape',isComposing:true})
    expect(close).not.toHaveBeenCalled()
    fireEvent.keyDown(askInput(),{key:'Escape',code:'Escape'})
    await waitFor(()=>expect(close).toHaveBeenCalledTimes(1))
    expect(daemon.read().draft.value).toBe('Retained')
    expect(daemon.ask).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button',{name:/^Home/}))
    await waitFor(()=>expect(nativeTimelineWindow.expandHome).toHaveBeenCalledExactlyOnceWith('key'))
    expect(daemon.ask).not.toHaveBeenCalled()
  })
})
describe('Quick Ask local validation and opt-in',()=>{
  it('refuses reserved/conflicting shortcuts and uses configurable device storage only',()=>{
    const memory=new Map<string,string>(),storage={getItem:(key:string)=>memory.get(key)??null,setItem:(key:string,value:string)=>{memory.set(key,value)}}
    const pref=createQuickAskShortcutPreference(storage,()=>true)
    expect(pref.get()).toBe(DEFAULT_QUICK_ASK_SHORTCUT)
    for(const bad of ['Command+Space','CommandOrControl+Space','Control+Space','Command+Tab','Command+K','Control+K','Shift+Space'])expect(validQuickAskShortcut(bad),bad).toBeNull()
    expect(pref.set('Alt+Space',['Alt+Space'])).toBe(false)
    expect(pref.set('Command+Shift+J')).toBe(true);expect(pref.get()).toBe('Command+Shift+J')
  })
  it('accepts only bounded native opaque app result IDs and names',()=>{
    expect(validatedQuickAskApps(fixtureApps)).toEqual(fixtureApps)
    expect(validatedQuickAskApps([...fixtureApps,fixtureApps[0]])).toEqual([])
    expect(validatedQuickAskApps([{id:'21:3:0',name:'Fixture',path:'/invented'}])).toEqual([])
    expect(validatedQuickAskApps(Array.from({length:13},(_,i)=>({id:'21:3:'+i,name:'Fixture'})))).toEqual([])
  })
})
