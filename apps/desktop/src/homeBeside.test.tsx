// @vitest-environment jsdom
import {act,cleanup,fireEvent,render,screen,waitFor,within} from '@testing-library/react'
import axe from 'axe-core'
import {afterEach,describe,expect,it,vi} from 'vitest'
import {HomeView} from './components/HomeView'
import {TimelineConversation} from './components/TimelineConversation'
import {DEFAULT_SOLUM_SETTINGS} from '../../../packages/core/src/settings/settings'
import {api,type Bootstrap,type HomeActive} from './api'
import {initializeI18n} from './i18n'
import {homeTurnFixture} from './homeTestFixture'
import {activeFixture,mockHomeNext,nextFixture} from './homeNextFixture'

const models=[{id:'claude',name:'Claude',kind:'cli',available:true,note:''},{id:'codex',name:'Codex',kind:'cli',available:true,note:''}] as Bootstrap['models']
const data={settings:DEFAULT_SOLUM_SETTINGS,workspaceKey:'key',workspaceDir:'/synthetic',models,homeModels:models,evaluatedDashboards:[],records:[],savedViews:[],memoryStatuses:[]} as unknown as Bootstrap
type Place='Home'|'Timeline'|'Quick Ask'
const places=['Home','Timeline','Quick Ask'] as const
const guard={current:undefined as (()=>Promise<boolean>)|undefined}
const view=(place:Place)=>place==='Home'?<HomeView data={data} refresh={async()=>{}} visible picked="" defaultModel="claude" selectModel={()=>{}}/>
  :<TimelineConversation workspaceKey="key" onExpandHome={()=>{}} nativeOverlay={false} beforeClose={guard} modelChoices={models} modelDefault="claude" quickAsk={place==='Quick Ask'}/>
const soon={timeout:3000}
const field=()=>screen.getByRole<HTMLTextAreaElement>('textbox',{name:'Message Solum'})
async function ask(text:string) {
  await waitFor(()=>expect(field().disabled).toBe(false),soon)
  field().focus();fireEvent.change(field(),{target:{value:text}})
  await waitFor(()=>expect(screen.getByRole<HTMLButtonElement>('button',{name:/^(Send message|Ask)$/}).disabled).toBe(false),soon)
  fireEvent.submit(field().closest('form')!)
}
const log=()=>screen.getByRole('log')
const asked=(text:string)=>within(log()).queryAllByText(text,{selector:'.message-user'})
const strip=()=>screen.queryByRole('list',{name:'Also in progress'})
const line=async(name:string|RegExp)=>within((await screen.findByRole('button',{name},soon)).closest('li')!)
const beside=(message:string,extra:Partial<HomeActive>={})=>activeFixture(message,extra)
const call={id:'call-1',server:{id:'s1',name:'Calendar'},tool:'add_event',description:'',input:{day:'Friday'},readOnly:false} as unknown as NonNullable<HomeActive['waiting']>
afterEach(()=>{cleanup();vi.restoreAllMocks();localStorage.clear();initializeI18n().setPreference('en')})

describe.each(places)('something long that was asked in %s',place=>{
  // Quick Ask shows the answer alone.
  const question=place==='Quick Ask'?0:1,running=()=>screen.findByRole('button',{name:place==='Home'?'Cancel':'Stop'},soon)
  it('goes on above the field while the next question is answered, and its answer comes into the conversation by itself',async()=>{
    const daemon=mockHomeNext({},{together:true});render(view(place))
    await ask('Look for three venues')
    await running();expect(asked('Look for three venues')).toHaveLength(question);expect(strip()).toBeNull()
    await ask('What is 17 times 23?')
    const long=await line(/^Look for three venues/)
    expect(asked('What is 17 times 23?')).toHaveLength(question);expect(asked('Look for three venues')).toHaveLength(0)
    daemon.set({beside:[{...daemon.read().beside![0]!,doing:{kind:'web'}}]})
    await waitFor(()=>expect(long.getByRole('button',{name:/^Look for three venues/}).textContent).toMatch(/^Look for three venuesSearching the web…/),soon)
    await act(async()=>daemon.finish('391'))
    expect(await screen.findByText('391',undefined,soon)).toBeTruthy();expect(strip()).toBeTruthy()
    await act(async()=>daemon.finishBeside('Look for three venues','Here are three.'))
    expect(await screen.findByText('Here are three.',undefined,soon)).toBeTruthy();expect(strip()).toBeNull()
    // It comes below the other one, and nobody has just asked it. So it says what it is about everywhere.
    expect(screen.getByText('391')).toBeTruthy();expect(asked('Look for three venues')).toHaveLength(1)
    expect(daemon.read().turns.map(turn=>turn.message)).toEqual(['What is 17 times 23?','Look for three venues'])
    expect(screen.queryByRole('alert')).toBeNull();expect(daemon.ask).toHaveBeenCalledTimes(2)
  })
  it('has its answer in view also while the next question is still answered',async()=>{
    const daemon=mockHomeNext({},{together:true});render(view(place))
    await ask('Look for three venues');await running()
    await ask('Plan my week');await line(/^Look for three venues/)
    await act(async()=>daemon.finishBeside('Look for three venues','Here are three.'))
    expect(await screen.findByText('Here are three.',undefined,soon)).toBeTruthy()
    expect(asked('Plan my week')).toHaveLength(question)
    expect(within(log()).getByText('Here are three.').compareDocumentPosition(await running())&Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })
})

describe.each(['Home','Timeline'] as const)('something long in %s',place=>{
  it('is stopped alone, by its own button, and the focus is where the next message goes',async()=>{
    const daemon=mockHomeNext({active:activeFixture('Short one'),beside:[beside('First long one'),beside('Second long one')]});render(view(place))
    const stop=(await line(/^Second long one/)).getByRole('button',{name:'Stop: Second long one'})
    expect(within(strip()!).getAllByRole('listitem')).toHaveLength(2)
    // The button of the newest question says which one it stops, too.
    expect(screen.getByRole('button',{name:(place==='Home'?'Cancel':'Stop')+': Short one'})).toBeTruthy()
    fireEvent.click(stop)
    await waitFor(()=>expect(daemon.cancel).toHaveBeenCalledExactlyOnceWith('turn-Second long one'));expect(document.activeElement).toBe(field())
    daemon.set({beside:[beside('First long one'),beside('Second long one',{phase:'cancelling'})]})
    await waitFor(()=>expect(within(strip()!).getByRole<HTMLButtonElement>('button',{name:'Stop: Second long one'}).disabled).toBe(true),soon);expect(within(strip()!).getByText('Stopping…')).toBeTruthy()
  })
  it('opens with a press: what was asked, what was added and what there is of the answer',async()=>{
    mockHomeNext({beside:[beside('Look for venues\nin the centre',{files:[{id:'file-1',name:'venues.pdf'}],additions:[{id:'a',message:'Also a hotel',device:'My phone'}],partial:'Up to now **two',startedAt:new Date(Date.now()-125_000).toISOString()})]});render(view(place))
    const at=await line(/^Look for venues in the centre Also a hotel/),button=at.getByRole('button',{name:/^Look for venues/})
    expect([button.getAttribute('aria-expanded'),at.getByText('Answering… · 2 minutes')]).toEqual(['false',expect.anything()]);expect(at.queryByText('two')).toBeNull()
    fireEvent.click(button)
    expect(button.getAttribute('aria-expanded')).toBe('true');expect(at.getByText('two').tagName).toBe('STRONG');expect(at.getByText('Asked on My phone')).toBeTruthy();at.getByRole('button',{name:'venues.pdf'})
    expect(document.getElementById(button.getAttribute('aria-controls')!)).toBeTruthy()
    fireEvent.click(button);expect(at.queryByText('two')).toBeNull()
  })
  it('asks there for what its tool needs without a press, and gets the decision alone',async()=>{
    const decide=vi.spyOn(api,'decideHomeCall').mockResolvedValue({} as never)
    const daemon=mockHomeNext({active:activeFixture('Short one'),beside:[beside('Put it into my calendar',{phase:'waiting',waiting:call}),beside('Another long one')]});render(view(place))
    const at=await line(/^Put it into my calendar/)
    expect(at.getByText('Waiting for your approval').getAttribute('role')).toBe('status')
    expect(at.getByText('Claude wants to use add_event of Calendar. It gets exactly this:')).toBeTruthy()
    // It can be put aside, and the next question of it is in view again.
    fireEvent.click(at.getByRole('button',{name:/^Put it into my calendar/}));expect(at.queryByRole('group',{name:'Allow this call?'})).toBeNull()
    daemon.set({beside:[beside('Put it into my calendar',{phase:'waiting',waiting:{...call,id:'call-2'}}),beside('Another long one')]})
    fireEvent.click(await at.findByRole('button',{name:'Allow once'},soon))
    await waitFor(()=>expect(decide).toHaveBeenCalledExactlyOnceWith('call-2',true))
  })
  it('says why it has no answer until it is put away, and can be asked again with its files',async()=>{
    const problem={key:'The weekly limit of Claude is reached.'} as unknown as NonNullable<HomeActive['problem']>
    const daemon=mockHomeNext({active:activeFixture('Short one'),beside:[beside('Look for venues',{phase:'interrupted',problem,files:[{id:'file-1',name:'venues.pdf'}],additions:[{id:'a',message:'Also a hotel'}]})]});render(view(place))
    const at=await line(/^Look for venues/)
    expect(at.getByRole('status').textContent).toMatch(/^Interrupted · ./)
    fireEvent.click(at.getByRole('button',{name:'Ask again'}))
    await waitFor(()=>expect(daemon.read().draft).toMatchObject({value:'Look for venues\n\nAlso a hotel',attachmentIds:['file-1']}),soon)
    expect(document.activeElement).toBe(field());expect(daemon.ask).not.toHaveBeenCalled()
    fireEvent.click(at.getByRole('button',{name:'Dismiss'}))
    await waitFor(()=>expect(daemon.cancel).toHaveBeenCalledExactlyOnceWith('turn-Look for venues'))
  })
  it('says what a message waits for that cannot go out yet',async()=>{
    mockHomeNext({active:activeFixture('Running'),next:[nextFixture('One',{waitsFor:'room'}),nextFixture('Two',{waitsFor:'here',modelId:'claude'}),nextFixture('Three',{waitsFor:'answer'})]});render(view(place))
    const of=async(name:string)=>(await screen.findByRole('group',{name},soon)).querySelector('.queued-line > span')!.textContent
    expect([await of('One'),await of('Two'),await of('Three')]).toEqual(['Goes out as soon as one of the answers is done','Goes out as soon as the model on this computer is free · Claude','Goes out after the answer that it belongs to'])
  })
  it('has no problem that a screen reader would meet',async()=>{
    mockHomeNext({active:activeFixture('Short one'),beside:[beside('Long one'),beside('Another',{phase:'waiting',waiting:call}),beside('Third',{phase:'interrupted'})]});const {container}=render(view(place))
    await line(/^Another/)
    expect((await axe.run(container,{rules:{'color-contrast':{enabled:false},region:{enabled:false}}})).violations.map(({id,nodes})=>[id,nodes.map(({html})=>html)])).toEqual([])
  })
})

it('does not push an answer away that is read while it is written, when another one comes in above it',async()=>{
  const daemon=mockHomeNext({turns:[homeTurnFixture('Old one',{id:1})],active:activeFixture('Write a long text',{partial:'It begins'}),beside:[beside('Look for venues')]});render(view('Home'))
  const question=await screen.findByText('Write a long text',{selector:'.message-user'},soon)
  // The browser lays nothing out here. The answer that comes in is 300 high.
  const above=()=>daemon.read().turns.length===1?500:800,box=(top:number)=>({top}) as DOMRect
  Object.defineProperties(log(),{scrollHeight:{get:()=>above()+2000},clientHeight:{get:()=>400}})
  log().getBoundingClientRect=()=>box(0);question.getBoundingClientRect=()=>box(above()-log().scrollTop)
  log().scrollTop=700;fireEvent.scroll(log())
  await act(async()=>daemon.finishBeside('Look for venues','Here are three.'))
  await screen.findByText('Here are three.',undefined,soon)
  expect(log().scrollTop).toBe(1000)
  // Nobody is moved who reads what stands above it.
  log().scrollTop=100;fireEvent.scroll(log())
  await act(async()=>daemon.write('It begins and goes on'));await screen.findByText('It begins and goes on',undefined,soon)
  expect(log().scrollTop).toBe(100)
})

it('says in the conversation why there is no answer',async()=>{
  mockHomeNext({turns:[{...homeTurnFixture('Look for venues',{reply:'',unfinished:'interrupted'}),problem:{key:'{name}: {reason}',params:{name:'Claude',reason:'It is overloaded.'}} as never}]});render(view('Home'))
  expect((await screen.findByText(/^This answer is not complete\. ./,undefined,soon)).textContent).toContain('Claude')
})

it('says under an answer what was stopped for it, and not as a tool',async()=>{
  const tools=[{server:'Solum',tool:'stop_work',input:{title:'Look for venues'},outcome:'answered',text:'It was stopped.'}] as never
  mockHomeNext({turns:[homeTurnFixture('Forget the venues',{reply:'Done.',tools})]});render(view('Home'))
  expect(await screen.findByText('Stopped: Look for venues',undefined,soon)).toBeTruthy();expect(screen.queryByText(/stop_work/)).toBeNull()
})
