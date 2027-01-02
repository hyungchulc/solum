// @vitest-environment jsdom
import {act,cleanup,fireEvent,render,renderHook,screen} from '@testing-library/react'
import {afterEach,beforeEach,describe,expect,it,vi} from 'vitest'
import type {Bootstrap} from './api'
import {TimelineConversation} from './components/TimelineConversation'
import {HomeView} from './components/HomeView'
import {DEFAULT_SOLUM_SETTINGS} from '../../../packages/core/src/settings/settings'
import {activeFixture,mockHomeNext} from './homeNextFixture'
import {homeConversationFixture,homeSnapshot,homeTurnFixture,mockHome} from './homeTestFixture'
import {useCanonicalHome,type SharedHomeDraft} from './useCanonicalHome'
import {homeError,homeReason} from './homeError'

function deferred<T>(){
  let resolve!:(value:T)=>void,reject!:(error:Error)=>void
  const promise=new Promise<T>((yes,no)=>{resolve=yes;reject=no})
  return {promise,resolve,reject}
}
const models=[{id:'claude',name:'Claude',kind:'cli',available:true,note:''},{id:'codex',name:'Codex',kind:'cli',available:true,note:''}] as Bootstrap['models']
const guard={current:undefined as (()=>Promise<boolean>)|undefined}
const overlay=(quickAsk=true)=><TimelineConversation workspaceKey="key" onExpandHome={()=>{}} nativeOverlay={false} beforeClose={guard} modelChoices={models} modelDefault="claude" quickAsk={quickAsk}/>
const field=()=>screen.getByRole('textbox',{name:'Message Solum'}) as HTMLTextAreaElement
const tick=async(ms=0)=>{await act(async()=>{await vi.advanceTimersByTimeAsync(ms)})}
const change=(value:string)=>fireEvent.change(field(),{target:{value}})
const interrupted=activeFixture('First question',{phase:'interrupted',problem:{key:'It is not signed in.'}})
beforeEach(()=>{vi.useFakeTimers()})
afterEach(()=>{cleanup();vi.useRealTimers();vi.restoreAllMocks();vi.unstubAllGlobals();localStorage.clear()})

describe('editing the shared draft',()=>{
  it.each([['MacIntel',229],['Win32',13]] as const)('keeps marked Korean text local, then sends only on a fresh Enter on %s',async(platform,keyCode)=>{
    vi.spyOn(navigator,'platform','get').mockReturnValue(platform)
    const daemon=mockHome('key',{active:interrupted})
    render(overlay(false));await tick()
    const input=field(),status=screen.getByText(/It is not signed in/)
    input.focus()
    fireEvent.compositionStart(input)
    for(const part of ['ㅎ','하','한','한ㄱ','한그','한글']){
      change(part);await tick(320)
      expect(input.value).toBe(part)
    }
    fireEvent.keyDown(input,{key:'Enter',keyCode,isComposing:true})
    expect(fireEvent.keyDown(input,{key:'Enter',keyCode:13})).toBe(true)
    expect(daemon.save).not.toHaveBeenCalled()
    expect(daemon.ask).not.toHaveBeenCalled()
    expect(daemon.get.mock.calls.length).toBeGreaterThan(1)
    fireEvent.compositionEnd(input,{data:'글'})
    fireEvent.keyDown(input,{key:'Enter',keyCode:229})
    fireEvent.keyDown(input,{key:'Enter',repeat:true})
    await tick(400)
    expect(daemon.save).toHaveBeenCalledTimes(1)
    expect(daemon.read().draft.value).toBe('한글')
    expect(screen.getByText(/It is not signed in/)).toBe(status)
    expect(screen.queryByRole('alert')).toBeNull()
    expect(daemon.ask).not.toHaveBeenCalled()
    fireEvent.keyDown(input,{key:'Enter'});await tick()
    expect(daemon.ask).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({message:'한글',expectedRevision:1}))
  })

  it('does not bounce a keystroke back from a slow save or write an edit that was undone',async()=>{
    const daemon=mockHome('key',{active:interrupted})
    const block=deferred<void>(),save=daemon.save.getMockImplementation()!
    daemon.save.mockImplementationOnce(async(...args)=>{await block.promise;return save(...args)})
    render(overlay(false));await tick()
    change('안녕');await tick(400)
    expect(daemon.save).toHaveBeenCalledTimes(1)
    const input=field()
    input.focus()
    for(const value of ['안녕하','안녕하세','안녕하세요']){
      change(value);await tick(80)
      expect(input.value).toBe(value)
    }
    input.setSelectionRange(2,2)
    block.resolve();await tick()
    expect(input.value).toBe('안녕하세요')
    expect(input.selectionStart).toBe(2)
    expect(daemon.save).toHaveBeenCalledTimes(1)
    await tick(350)
    expect(daemon.save).toHaveBeenCalledTimes(2)
    const revision=daemon.read().draft.revision
    change('안녕하세요 ');await tick(60);change('안녕하세요');await tick(1600)
    expect(daemon.read().draft.revision).toBe(revision)
    expect(daemon.save).toHaveBeenCalledTimes(2)
    expect(daemon.ask).not.toHaveBeenCalled()
  })

  it('keeps another window’s words and privacy intact through a composition conflict',async()=>{
    const daemon=mockHome()
    render(overlay(false));await tick()
    const input=field()
    fireEvent.compositionStart(input)
    daemon.set({draft:{...daemon.read().draft,value:'Other window',revision:1,onDevice:true,privateMode:true}})
    await tick(1500)
    expect(input.value).toBe('')
    change('내 글');fireEvent.compositionEnd(input)
    await tick(400)
    expect(input.value).toBe('내 글')
    expect(daemon.read().draft.value).toBe('Other window')
    await act(async()=>{expect(await guard.current!()).toBe(false)})
    await act(async()=>{fireEvent.click(screen.getByRole('button',{name:'Keep this draft'}))})
    expect(daemon.read().draft).toMatchObject({value:'내 글',revision:2,onDevice:true,privateMode:true})
    expect(daemon.ask).not.toHaveBeenCalled()
  })

  it('refreshes peers with no text on the channel and sends one follow-up with the saved model and files',async()=>{
    const channels=new Set<Channel>(),sent:unknown[]=[]
    class Channel {
      constructor(readonly name:string){channels.add(this)}
      onmessage?:()=>void
      postMessage(data:unknown){sent.push(data);for(const other of channels)if(other!==this&&other.name===this.name)other.onmessage?.()}
      close(){channels.delete(this)}
    }
    vi.stubGlobal('BroadcastChannel',Channel)
    const conversation=homeConversationFixture(),turn=homeTurnFixture('Earlier')
    const daemon=mockHome('key',{conversation,turns:[turn]})
    const home=renderHook(()=>useCanonicalHome('key'))
    const timeline=render(overlay(false));await tick()
    act(()=>home.result.current.editDraft({value:'계속',modelId:'codex',effort:'high',attachmentIds:['notes'],privateMode:true}))
    await act(async()=>{await home.result.current.flush()})
    await tick()
    expect(field().value).toBe('계속')
    expect(sent).toEqual([null])
    const options=screen.queryByRole('button',{name:'Options',expanded:false})
    if(options)fireEvent.click(options)
    expect((screen.getByRole('combobox',{name:'Chat model'}) as HTMLSelectElement).value).toBe('codex')
    change('계속해 줘')
    await act(async()=>{expect(await guard.current!()).toBe(true)})
    timeline.unmount();render(overlay());await tick()
    expect(field().value).toBe('계속해 줘')
    expect(daemon.ask).not.toHaveBeenCalled()
    fireEvent.keyDown(field(),{key:'Enter'});await tick(1600)
    expect(daemon.ask).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({message:'계속해 줘',modelId:'codex',effort:'high',privateMode:true,attachmentIds:['notes']}))
    expect(home.result.current.snapshot?.conversation?.id).toBe(conversation.id)
    expect(home.result.current.snapshot?.turns.map(item=>item.message)).toEqual(['Earlier','계속해 줘'])
    expect(home.result.current.draft).toMatchObject({value:'',modelId:'codex',effort:'high'})
    cleanup();expect(channels.size).toBe(0)
  })

  it('continues a completed Home turn through Quick Ask, reopening Timeline in flight and expanding back to Home',async()=>{
    const daemon=mockHomeNext({turns:[homeTurnFixture('Which bird?',{reply:'A heron.'})]})
    const data={settings:DEFAULT_SOLUM_SETTINGS,workspaceKey:'key',models,homeModels:models,records:[],evaluatedDashboards:[],savedViews:[],memoryStatuses:[]} as unknown as Bootstrap
    const home=<HomeView data={data} visible refresh={async()=>{}} picked="" defaultModel="claude" selectModel={()=>{}}/>
    const page=render(home);await tick()
    fireEvent.change(screen.getByRole('combobox',{name:'Chat model'}),{target:{value:'codex'}})
    change('Where does it live?');fireEvent.blur(field());await tick(350)
    page.unmount()
    const quick=render(overlay());await tick()
    expect(field().value).toBe('Where does it live?')
    fireEvent.keyDown(field(),{key:'Enter'});await tick(200)
    expect(daemon.ask).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({message:'Where does it live?',modelId:'codex'}))
    await act(async()=>{expect(await guard.current!()).toBe(true)})
    quick.unmount()
    const expand=vi.fn()
    const timeline=render(<TimelineConversation workspaceKey="key" onExpandHome={expand} nativeOverlay={false} beforeClose={guard} modelChoices={models} modelDefault="claude"/>)
    await tick()
    expect(screen.getByRole('log').textContent).toContain('Where does it live?')
    change('다음 질문')
    fireEvent.click(screen.getByRole('button',{name:/^Home/}));await tick()
    expect(expand).toHaveBeenCalledTimes(1)
    timeline.unmount();render(home);await tick()
    await act(async()=>{daemon.finish('Near water.')});await tick(1600)
    expect(screen.getAllByText('A heron.')).toHaveLength(1)
    expect(screen.getAllByText('Where does it live?')).toHaveLength(1)
    expect(screen.getAllByText('Near water.')).toHaveLength(1)
    expect(field().value).toBe('다음 질문')
    expect((screen.getByRole('combobox',{name:'Chat model'}) as HTMLSelectElement).value).toBe('codex')
    expect(daemon.ask).toHaveBeenCalledTimes(1)
  })

  it('ignores a late save after switching workspaces, including private content and errors',async()=>{
    const daemon=mockHome()
    const pending=deferred<{draft:SharedHomeDraft}>()
    daemon.save.mockImplementationOnce(()=>pending.promise)
    const view=renderHook(({key})=>useCanonicalHome(key),{initialProps:{key:'key'}});await tick()
    act(()=>view.result.current.editDraft({value:'Old words',privateMode:true}));await tick(650)
    expect(view.result.current.saving).toBe(true)
    daemon.replace(homeSnapshot('new'))
    view.rerender({key:'new'});await tick()
    pending.reject(new Error('Old workspace failure'));await tick()
    expect(view.result.current.draft.value).toBe('')
    expect(view.result.current.draft.privateMode).toBeUndefined()
    expect(view.result.current.error).toBe('')
    expect(view.result.current.saving).toBe(false)
    expect(daemon.save).toHaveBeenCalledTimes(1)
  })

  it('does not clear and reannounce a failed save while retrying it',async()=>{
    const daemon=mockHome()
    daemon.save.mockRejectedValueOnce(new Error('Write failed'))
    const blocked=deferred<{draft:SharedHomeDraft}>()
    daemon.save.mockImplementationOnce(()=>blocked.promise)
    render(overlay());await tick()
    change('Word');await tick(400)
    const alert=screen.getByRole('alert')
    change('Words');await tick(400)
    expect(screen.getByRole('alert')).toBe(alert)
    blocked.reject(new Error('Write failed'));await tick()
    expect(screen.getByRole('alert')).toBe(alert)
    await act(async()=>{fireEvent(window,new Event('blur'))})
    expect(screen.queryByRole('alert')).toBeNull()
    expect(daemon.read().draft.value).toBe('Words')
  })

  it('keeps unchanged history between polls and accepts an updated rating for the same turn',async()=>{
    const turn=homeTurnFixture('Question',{id:1}),daemon=mockHome('key',{turns:[turn]})
    const view=renderHook(()=>useCanonicalHome('key'));await tick()
    const first=view.result.current.snapshot
    await tick(1500)
    expect(view.result.current.snapshot).toBe(first)
    daemon.set({draft:{...daemon.read().draft,revision:2,value:'Next'}});await tick(1500)
    expect(view.result.current.snapshot?.turns).toBe(first?.turns)
    daemon.set({turns:[{...turn,rated:{id:'test',rating:'up'}}]});await tick(1500)
    expect(view.result.current.snapshot?.turns[0].rated?.rating).toBe('up')
  })
})

it('shows one explanation on the interrupted turn and never replays the CLI diagnostic',async()=>{
  const daemon=mockHome()
  const failure=Object.assign(new Error('CLI: /private/fixture/login-stderr'),{status:502})
  daemon.ask.mockImplementationOnce(async request=>{
    daemon.set({active:{...interrupted,message:request.message}})
    throw failure
  })
  render(overlay());await tick()
  change('What happened?');fireEvent.keyDown(field(),{key:'Enter'});await tick()
  const problem=screen.getByText(/It is not signed in/)
  expect(problem.closest('[role=log]')).toBeTruthy()
  expect(screen.getByRole('button',{name:'Open Home'})).toBeTruthy()
  change('Write again');await tick(1800)
  expect(screen.getByText(/It is not signed in/)).toBe(problem)
  expect(screen.queryByRole('alert')).toBeNull()
  expect(document.body.textContent).not.toContain('login-stderr')
  expect(daemon.ask).toHaveBeenCalledTimes(1)
})

it('renders a safe failure with an older daemon or old queue and preserves a delivery warning',()=>{
  const detail='Not logged in\nC:\\private\\fixture\\stderr.log'
  const failure=Object.assign(new Error(detail),{status:502})
  expect(homeError(failure,'en')).toBe('It is not signed in.')
  expect(homeReason({key:'{reason} It may have arrived, so Solum does not send it again by itself.',params:{reason:detail}},'en')).toMatch(/^It is not signed in. It may have arrived/)
  expect(homeReason(detail,'ko')).not.toContain('private')
  expect(homeError(Object.assign(new Error('Changed'),{status:409}),'en')).toBe('Changed')
})
