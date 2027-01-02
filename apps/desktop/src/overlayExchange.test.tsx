// @vitest-environment jsdom
import {act,cleanup,fireEvent,render,renderHook,screen,waitFor,within} from '@testing-library/react'
import {afterEach,expect,it,vi} from 'vitest'
import {useOverlayExchange} from './useOverlayExchange'
import {answersOverlayAsk,OVERLAY_PLACE_MS} from './overlayPlace'
import {homeConversationFixture,homeSnapshot,homeTurnFixture,mockHome,type HomeSnapshot} from './homeTestFixture'
import {mockHomeNext,nextFixture} from './homeNextFixture'
import {TimelineConversation} from './components/TimelineConversation'
import {HomeView} from './components/HomeView'
import {DEFAULT_SOLUM_SETTINGS} from '../../../packages/core/src/settings/settings'
import type {Bootstrap} from './api'

afterEach(()=>{cleanup();vi.restoreAllMocks();localStorage.clear()})
const conversation=homeConversationFixture('same')
const previous=homeTurnFixture('Earlier question',{reply:'Earlier answer'})
const first=homeTurnFixture('First new',{reply:'First new answer'})
const latest=homeTurnFixture('Latest new',{reply:'Latest new answer'})
const snapshot=(turns:HomeSnapshot['turns'],extra:Partial<HomeSnapshot>={})=>homeSnapshot('key',{conversation,turns,...extra})

it('starts at the first observed history boundary, shows only new appended turns, and resets on replacement or workspace change',()=>{
  const hook=renderHook(({key,state}:{key:string;state:HomeSnapshot|undefined})=>useOverlayExchange(key,state),{initialProps:{key:"key",state:undefined as HomeSnapshot|undefined}})
  const update=(state:HomeSnapshot,key='key')=>hook.rerender({key,state})
  update(snapshot([previous]));expect(hook.result.current).toBeUndefined()
  update(snapshot([previous,first]));expect(hook.result.current).toEqual(first)
  update(snapshot([previous,first]));expect(hook.result.current).toEqual(first)
  update(snapshot([previous,first,latest]));expect(hook.result.current).toEqual(latest)
  update(snapshot([previous]));expect(hook.result.current).toBeUndefined()
  update(snapshot([previous,latest]));expect(hook.result.current).toEqual(latest)
  update(snapshot([previous,first],{conversation:homeConversationFixture('replaced')}));expect(hook.result.current).toBeUndefined()
  update(snapshot([previous,first],{workspaceKey:'other'}),'other');expect(hook.result.current).toBeUndefined()
  update(snapshot([previous,first,latest],{workspaceKey:'other'}),'other');expect(hook.result.current).toEqual(latest)
  // A stale preceding workspace never renders through the new one.
  update(snapshot([previous,first,latest]),'other');expect(hook.result.current).toBeUndefined()
})

it('allows a first conversation completed between polls without treating newly opened existing history as new',()=>{
  const {result,rerender,unmount}=renderHook(({state})=>useOverlayExchange('key',state),{initialProps:{state:homeSnapshot('key')}})
  expect(result.current).toBeUndefined()
  rerender({state:snapshot([first])});expect(result.current).toEqual(first)
  unmount()
  const reopened=renderHook(()=>useOverlayExchange('key',snapshot([first])))
  expect(reopened.result.current).toBeUndefined()
})

it('tells the Timeline while an answer is on its way, so its edge can glow until it is answered', async () => {
  const daemon=mockHome('key',snapshot([previous],{active:{id:'active-fixture',message:'Active question',phase:'running',modelId:'claude',startedAt:'2030-01-01',onDevice:false}}))
  const models=[{id:'quota',name:'Quota',kind:'builtin',available:true,note:''},{id:'claude',name:'Claude',kind:'cli',available:true,note:''}] as Bootstrap['models']
  const onAsking=vi.fn()
  render(<TimelineConversation workspaceKey="key" onExpandHome={()=>{}} nativeOverlay={false} beforeClose={{current:undefined}} modelChoices={models} modelDefault="claude" onAsking={onAsking}/>)
  await waitFor(()=>expect(onAsking).toHaveBeenLastCalledWith(true))
  daemon.set({active:undefined,turns:[previous,homeTurnFixture('Active question',{reply:'Active answer'})]})
  await waitFor(()=>expect(onAsking).toHaveBeenLastCalledWith(false),{timeout:3000})
})

it('keeps active approval visible, appends the exact new answer only, and Home still displays all turns in one shared session',async()=>{
  const daemon=mockHome('key',snapshot([previous],{active:{id:'active-fixture',message:'Active question',phase:'waiting',modelId:'claude',startedAt:'2030-01-01',onDevice:false,waiting:{id:'call-fixture',server:{id:'fixture',name:'Fixture'},tool:'read',readOnly:true,input:{value:'invented'}}}}))
  const models=[{id:'quota',name:'Quota',kind:'builtin',available:true,note:''},{id:'claude',name:'Claude',kind:'cli',available:true,note:''}] as Bootstrap['models']
  const data={settings:DEFAULT_SOLUM_SETTINGS,workspaceKey:'key',workspaceDir:'/synthetic',models,homeModels:models,evaluatedDashboards:[],records:[],savedViews:[],memoryStatuses:[]} as unknown as Bootstrap
  const expand=vi.fn(),beforeClose={current:undefined}
  const page=render(<><div data-testid="home"><HomeView data={data} refresh={async()=>{}} visible picked="" defaultModel="claude" selectModel={()=>{}}/></div>
    <div data-testid="overlay"><TimelineConversation workspaceKey="key" onExpandHome={expand} nativeOverlay={false} beforeClose={beforeClose} modelChoices={models} modelDefault="claude"/></div></>)
  const home=within(page.getByTestId('home')),overlay=within(page.getByTestId('overlay')),log=within(overlay.getByRole('log'))
  expect(await home.findByText('Earlier answer')).toBeTruthy()
  expect(await log.findByText('Active question')).toBeTruthy()
  expect(log.getByRole('group',{name:'Allow this call?'})).toBeTruthy()
  expect(log.queryByText('Earlier question')).toBeNull()
  expect(log.queryByText('Earlier answer')).toBeNull()
  expect(daemon.ask).not.toHaveBeenCalled()
  const finished=homeTurnFixture('Active question',{reply:'Active answer',files:[{id:'fixture',name:'fixture.txt'}]})
  daemon.set({active:undefined,turns:[previous,finished]})
  expect(await log.findByText('Active answer',undefined,{timeout:3000})).toBeTruthy()
  expect(log.getAllByText('Active question')).toHaveLength(1)
  expect(log.getByText('fixture.txt')).toBeTruthy()
  expect(log.queryByRole('group',{name:'Allow this call?'})).toBeNull()
  const input=overlay.getByRole('textbox',{name:'Message Solum'})
  fireEvent.change(input,{target:{value:'Next question'}})
  fireEvent.click(overlay.getByRole('button',{name:'Ask'}))
  await waitFor(()=>expect(daemon.ask).toHaveBeenCalledTimes(1))
  expect(await log.findByText('Answer')).toBeTruthy()
  expect(log.queryByText('Active answer')).toBeNull()
  expect(log.queryByText('Earlier answer')).toBeNull()
  expect(log.getAllByText('Next question')).toHaveLength(1)
  expect(await home.findByText('Answer',undefined,{timeout:3000})).toBeTruthy()
  expect(home.getByText('Earlier answer')).toBeTruthy()
  expect(home.getByText('Active answer')).toBeTruthy()
  expect(daemon.read().conversation?.id).toBe('same')
  expect(daemon.read().turns.map(turn=>turn.message)).toEqual(['Earlier question','Active question','Next question'])
  fireEvent.keyDown(input,{key:'Enter',metaKey:true})
  await waitFor(()=>expect(expand).toHaveBeenCalledTimes(1))
  expect(daemon.ask).toHaveBeenCalledTimes(1)
})

it('Quick Ask reuses compact current exchange and keeps Enter explicit, IME-safe and distinct from Home expansion',async()=>{
  const daemon=mockHome('key',snapshot([previous]))
  const models=[{id:'claude',name:'Claude',kind:'cli',available:true,note:''}] as Bootstrap['models']
  const expand=vi.fn(),page=render(<TimelineConversation workspaceKey="key" onExpandHome={expand} nativeOverlay={false} beforeClose={{current:undefined}} modelChoices={models} modelDefault="claude" quickAsk/>)
  const overlay=within(page.container),input=overlay.getByRole('textbox',{name:'Message Solum'})
  await waitFor(()=>expect((input as HTMLTextAreaElement).disabled).toBe(false))
  expect(overlay.queryByRole('button',{name:/^Home/})).toBeNull()
  expect(overlay.getByRole('log').textContent).not.toContain('Earlier answer')
  fireEvent.change(input,{target:{value:'Quick fixture'}})
  for(const extra of [{shiftKey:true},{isComposing:true},{keyCode:229},{repeat:true},{altKey:true},{ctrlKey:true}])fireEvent.keyDown(input,{key:'Enter',...extra})
  expect(daemon.ask).not.toHaveBeenCalled()
  fireEvent.keyDown(input,{key:'Enter'})
  await waitFor(()=>expect(daemon.ask).toHaveBeenCalledTimes(1))
  expect(await overlay.findByText('Answer')).toBeTruthy()
  fireEvent.keyDown(input,{key:'Enter',metaKey:true})
  await waitFor(()=>expect(expand).toHaveBeenCalledTimes(1))
  expect(daemon.ask).toHaveBeenCalledTimes(1)
})

it('the Timeline opens again with the answer to the question that was sent from it, and with nothing older or newer',async()=>{
  const daemon=mockHome('key',snapshot([previous]))
  const models=[{id:'quota',name:'Quota',kind:'builtin',available:true,note:''}] as Bootstrap['models']
  const open=()=>render(<TimelineConversation workspaceKey="key" onExpandHome={()=>{}} nativeOverlay={false} beforeClose={{current:undefined}} modelChoices={models} modelDefault="quota"/>)
  const field=()=>screen.getByRole('textbox',{name:'Message Solum'}) as HTMLTextAreaElement
  // The window goes away before the answer comes.
  daemon.ask.mockImplementation(()=>new Promise(()=>{}))
  let page=open()
  await waitFor(()=>expect(field().disabled).toBe(false))
  fireEvent.change(field(),{target:{value:'Asked here'}})
  await waitFor(()=>expect((screen.getByRole('button',{name:'Ask'}) as HTMLButtonElement).disabled).toBe(false))
  fireEvent.click(screen.getByRole('button',{name:'Ask'}))
  await waitFor(()=>expect(daemon.ask).toHaveBeenCalledTimes(1))
  page.unmount()
  const answered=homeTurnFixture('Asked here',{reply:'Answer to come back to',createdAt:new Date().toISOString()})
  daemon.set({turns:[previous,answered],draft:{...daemon.read().draft,value:''}})
  page=open()
  expect(await screen.findByText('Answer to come back to')).toBeTruthy()
  expect(screen.queryByText('Earlier answer')).toBeNull()
  expect(daemon.ask).toHaveBeenCalledTimes(1)
  page.unmount()
  // A later turn of Home is not what this window asked for.
  daemon.set({turns:[previous,answered,homeTurnFixture('Asked in Home',{createdAt:new Date().toISOString()})]})
  page=open()
  await waitFor(()=>expect(field().disabled).toBe(false))
  expect(screen.queryByText('Asked in Home')).toBeNull();expect(screen.queryByText('Answer to come back to')).toBeNull()
  page.unmount()
  // Nor is an old answer, or one of another workspace.
  daemon.set({turns:[previous,answered]})
  const later=vi.spyOn(Date,'now').mockReturnValue(Date.now()+OVERLAY_PLACE_MS+1000)
  expect(answersOverlayAsk('key','same',2,answered.createdAt)).toBe(false)
  later.mockRestore()
  expect(answersOverlayAsk('key','same',2,answered.createdAt)).toBe(true)
  expect(answersOverlayAsk('other','same',2,answered.createdAt)).toBe(false)
  expect(answersOverlayAsk('key','replaced',2,answered.createdAt)).toBe(false)
  expect(JSON.stringify({...localStorage})).not.toContain('Asked here')
})

it('Quick Ask opens with nothing but its field, whatever was asked before or is being answered',async()=>{
  const running=(id:string,message:string,extra:object={})=>({id,message,phase:'running' as const,modelId:'claude',startedAt:new Date().toISOString(),onDevice:false,...extra})
  const daemon=mockHome('key',snapshot([previous],{active:running('home','Asked in Home'),beside:[running('older','Asked before')],next:[nextFixture('Waits in Home')]}))
  const models=[{id:'claude',name:'Claude',kind:'cli',available:true,note:''}] as Bootstrap['models']
  const open=()=>render(<TimelineConversation workspaceKey="key" onExpandHome={()=>{}} nativeOverlay={false} beforeClose={{current:undefined}} modelChoices={models} modelDefault="claude" quickAsk/>)
  const field=()=>screen.getByRole('textbox',{name:'Message Solum'}) as HTMLTextAreaElement,panel=()=>document.querySelector('[data-timeline-conversation]')!
  let page=open()
  await waitFor(()=>expect(field().disabled).toBe(false))
  expect(panel().hasAttribute('data-has-exchange')).toBe(false)
  for(const words of ['Asked in Home','Asked before','Waits in Home','Earlier answer'])expect(screen.queryByText(words)).toBeNull()
  // The answer to what Home has asked goes to Home.
  const home=homeTurnFixture('Asked in Home',{reply:'For Home'})
  daemon.set({turns:[previous,home],active:undefined,beside:[],next:[]})
  await new Promise(resolve=>setTimeout(resolve,50))
  expect(screen.queryByText('For Home')).toBeNull()
  // What is asked here is answered here, without the question, and a question that goes into a running one counts as asked here.
  daemon.ask.mockImplementation(()=>new Promise(()=>{}))
  fireEvent.change(field(),{target:{value:'Also a hotel'}})
  await waitFor(()=>expect((screen.getByRole('button',{name:'Ask'}) as HTMLButtonElement).disabled).toBe(false))
  fireEvent.click(screen.getByRole('button',{name:'Ask'}))
  await waitFor(()=>expect(daemon.ask).toHaveBeenCalledTimes(1))
  daemon.set({active:running('trip','Plan a trip',{additions:[{id:'more',message:'Also a hotel'}],partial:'Day one'})})
  expect(await screen.findByText('Day one',undefined,{timeout:3000})).toBeTruthy()
  expect(document.querySelector('.message-user')).toBeNull()
  const answered=homeTurnFixture('Plan a trip\n\nAlso a hotel',{reply:'The whole trip'})
  daemon.set({turns:[previous,home,answered],active:undefined,draft:{...daemon.read().draft,value:''}})
  expect(await screen.findByText('The whole trip',undefined,{timeout:3000})).toBeTruthy()
  page.unmount()
  page=open()
  await waitFor(()=>expect(field().disabled).toBe(false))
  expect(screen.queryByText('The whole trip')).toBeNull();expect(panel().hasAttribute('data-has-exchange')).toBe(false)
})

it('Quick Ask keeps a message that waits there when its words are changed, and shows its answer',async()=>{
  const daemon=mockHomeNext()
  render(<TimelineConversation workspaceKey="key" onExpandHome={()=>{}} nativeOverlay={false} beforeClose={{current:undefined}} modelChoices={[{id:'claude',name:'Claude',kind:'cli',available:true,note:''}] as Bootstrap['models']} modelDefault="claude" quickAsk/>)
  const field=()=>screen.getByRole('textbox',{name:'Message Solum'}) as HTMLTextAreaElement
  for(const words of ['First','Secnd']){
    await waitFor(()=>expect(field().disabled).toBe(false));fireEvent.change(field(),{target:{value:words}})
    await waitFor(()=>expect((screen.getByRole('button',{name:'Ask'}) as HTMLButtonElement).disabled).toBe(false));fireEvent.keyDown(field(),{key:'Enter'})
    await waitFor(()=>expect(daemon.ask.mock.lastCall?.[0].message).toBe(words))
  }
  const item=within(await screen.findByRole('group',{name:'Secnd'},{timeout:3000}))
  fireEvent.click(item.getByRole('button',{name:'Edit'}));fireEvent.change(item.getByRole('textbox',{name:'Edit'}),{target:{value:'Something else'}});fireEvent.click(item.getByRole('button',{name:'Save'}))
  expect(await screen.findByRole('group',{name:'Something else'},{timeout:3000})).toBeTruthy()
  await act(async()=>daemon.finish('Answer one'));await act(async()=>daemon.finish('Answer two'))
  expect(await screen.findByText('Answer two',undefined,{timeout:3000})).toBeTruthy()
})
