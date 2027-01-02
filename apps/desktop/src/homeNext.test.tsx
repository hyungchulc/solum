// @vitest-environment jsdom
import {act,cleanup,fireEvent,render,screen,waitFor,within} from '@testing-library/react'
import {afterEach,describe,expect,it,vi} from 'vitest'
import {HomeView} from './components/HomeView'
import {TimelineConversation} from './components/TimelineConversation'
import {DEFAULT_SOLUM_SETTINGS} from '../../../packages/core/src/settings/settings'
import {api,type Bootstrap} from './api'
import {initializeI18n} from './i18n'
import {homeTurnFixture,mockHome} from './homeTestFixture'
import {activeFixture,mockHomeNext,nextFixture} from './homeNextFixture'

const models=[{id:'claude',name:'Claude',kind:'cli',available:true,note:''},{id:'codex',name:'Codex',kind:'cli',available:true,note:''}] as Bootstrap['models']
const data={settings:DEFAULT_SOLUM_SETTINGS,workspaceKey:'key',workspaceDir:'/synthetic',models,homeModels:models,evaluatedDashboards:[],records:[],savedViews:[],memoryStatuses:[]} as unknown as Bootstrap
type Place='Home'|'Timeline'|'Quick Ask'
const places=['Home','Timeline','Quick Ask'] as const
const guard={current:undefined as (()=>Promise<boolean>)|undefined}
const view=(place:Place,visible=true,list=models)=>place==='Home'?<HomeView data={{...data,homeModels:list}} refresh={async()=>{}} visible={visible} picked="" defaultModel="claude" selectModel={()=>{}}/>
  :<TimelineConversation workspaceKey="key" onExpandHome={()=>{}} nativeOverlay={false} beforeClose={guard} modelChoices={list} modelDefault="claude" quickAsk={place==='Quick Ask'}/>
const soon={timeout:3000}
const field=(at:ReturnType<typeof within>=screen as never)=>at.getByRole('textbox',{name:'Message Solum'}) as HTMLTextAreaElement
const button=(name:string|RegExp,at:ReturnType<typeof within>=screen as never)=>at.getByRole('button',{name}) as HTMLButtonElement
const sendOf=(place:Place,at:ReturnType<typeof within>=screen as never)=>button(place==='Home'?'Send message':'Ask',at)
const ready=async(at?:ReturnType<typeof within>)=>waitFor(()=>expect(field(at).disabled).toBe(false),soon)
async function ask(place:Place,text:string,at?:ReturnType<typeof within>) {
  await ready(at);field(at).focus();fireEvent.change(field(at),{target:{value:text}})
  await waitFor(()=>expect(sendOf(place,at).disabled).toBe(false),soon)
  if(place==='Timeline')fireEvent.click(sendOf(place,at));else fireEvent.keyDown(field(at),{key:'Enter'})
}
const log=()=>screen.getByRole('log')
afterEach(()=>{cleanup();vi.restoreAllMocks();localStorage.clear();initializeI18n().setPreference('en')})

it('says of an answer that was stopped, and has its place in the conversation, just that it was stopped',async()=>{
  mockHomeNext({turns:[homeTurnFixture('Tell me about herons',{reply:'Herons are **gr',unfinished:'stopped'})]});render(view('Home'))
  expect(await screen.findByText('Stopped',undefined,soon)).toBeTruthy()
  expect(screen.queryByText('This answer is not complete.')).toBeNull()
  // Half a sign of the markdown is not left over.
  expect(log().textContent).toContain('Herons are gr');expect(log().textContent).not.toContain('**')
})

it.each(['Home','Timeline'] as const)('says the same in %s right after the stop, and that an answer is not complete only when nobody stopped it',async place=>{
  const active=(end?:'stopped')=>activeFixture('Tell me about herons',{phase:'interrupted',partial:'Herons are gr',...(end&&{end})})
  mockHomeNext({active:active('stopped')});const {unmount}=render(view(place))
  expect(await screen.findByText('Stopped',undefined,soon)).toBeTruthy()
  expect(screen.queryByText(/not complete|Interrupted/)).toBeNull()
  unmount();vi.restoreAllMocks()
  mockHomeNext({active:active()});render(view(place))
  expect(await screen.findByText(/^Interrupted/,undefined,soon)).toBeTruthy()
})

it('allows a local card request in Home when no model is available and leaves ordinary chat blocked',async()=>{
  const daemon=mockHomeNext();render(view('Home',true,[]));await ready()
  fireEvent.change(field(),{target:{value:'Explain what a usage card does'}})
  expect(sendOf('Home').disabled).toBe(true)
  await ask('Home','이번 주 모델별 사용량 카드 만들어 줘')
  await waitFor(()=>expect(daemon.ask.mock.calls.map(([{message}])=>message)).toEqual(['이번 주 모델별 사용량 카드 만들어 줘']))
})

it.each(['Timeline','Quick Ask'] as const)('allows a local card request in %s (TimelineConversation) when no model is available and leaves ordinary chat blocked',async place=>{
  const daemon=mockHomeNext();render(view(place,true,[]));await ready()
  fireEvent.change(field(),{target:{value:'Explain what a usage card does'}})
  expect(sendOf(place).disabled).toBe(true)
  await ask(place,'이번 주 모델별 사용량 카드 만들어 줘')
  await waitFor(()=>expect(daemon.ask.mock.calls.map(([{message}])=>message)).toEqual(['이번 주 모델별 사용량 카드 만들어 줘']))
})

describe('Home after months',()=>{
  const turns=Array.from({length:230},(_,i)=>homeTurnFixture('Question '+(i+1),{id:i+1,reply:'Answer '+(i+1),onDevice:i===0}))
  it('draws only the end of the conversation, brings earlier messages when asked, keeps the place, and goes back to the end with a question of the user',async()=>{
    const daemon=mockHomeNext({turns});render(view('Home'))
    await screen.findByText('Answer 230',undefined,soon)
    expect(log().querySelectorAll('article')).toHaveLength(50);expect(screen.queryByText('Answer 180')).toBeNull()
    // One that stays here is further up, so the sentence about what goes along still says so.
    expect(screen.getByText(/except the ones that you kept on this computer/)).toBeTruthy()
    let height=5000;Object.defineProperties(log(),{scrollHeight:{get:()=>height},clientHeight:{get:()=>300}})
    log().scrollTop=20;fireEvent.scroll(log())
    fireEvent.click(button('Earlier messages'));height=9000
    await screen.findByText('Answer 131',undefined,soon)
    expect(log().querySelectorAll('article')).toHaveLength(100);expect(screen.queryByText('Answer 130')).toBeNull();expect(log().scrollTop).toBe(4020)
    // The next looks bring nothing more by themselves.
    await act(async()=>{await new Promise(done=>setTimeout(done,1700))});expect(log().querySelectorAll('article')).toHaveLength(100)
    await ask('Home','A new one');await waitFor(()=>expect(daemon.ask).toHaveBeenCalled())
    await waitFor(()=>expect(log().querySelectorAll('article').length).toBeLessThanOrEqual(51),soon)
  },15_000)
})

describe.each(places)('%s during an answer',place=>{
  // Quick Ask shows nothing of what was asked elsewhere, so there is nothing of it to change there.
  const elsewhere=it.skipIf(place==='Quick Ask')
  it('takes the next message at once, shows it as waiting, and both are answered in their order without another press',async()=>{
    const daemon=mockHomeNext();render(view(place))
    await ask(place,'First question')
    await screen.findByText('Thinking…',undefined,soon);await ready()
    expect(screen.queryAllByText('First question',{selector:'.message-user'})).toHaveLength(place==='Quick Ask'?0:1)
    expect(field().value).toBe('')
    await ask(place,'Second question')
    const waiting=within(await screen.findByRole('group',{name:'Second question'},soon))
    expect(waiting.getByText('Waiting')).toBeTruthy()
    expect(daemon.ask.mock.calls.map(([{message}])=>message)).toEqual(['First question','Second question'])
    await waitFor(()=>expect(field().value).toBe(''));expect(document.activeElement).toBe(field())
    await act(async()=>daemon.finish('First answer'))
    expect(await screen.findByText('First answer',undefined,soon)).toBeTruthy()
    await waitFor(()=>expect(screen.queryByRole('group',{name:'Second question'})).toBeNull(),soon)
    // The first answer has only just come, so it stays beside the second question.
    expect(screen.getByText('First answer')).toBeTruthy();expect(screen.queryAllByText('Second question')).toHaveLength(place==='Quick Ask'?0:1)
    await act(async()=>daemon.finish('Second answer'))
    expect(await screen.findByText('Second answer',undefined,soon)).toBeTruthy()
    expect(daemon.read().turns.map(turn=>turn.message)).toEqual(['First question','Second question'])
    expect(daemon.ask).toHaveBeenCalledTimes(2);expect(daemon.sendAgain).not.toHaveBeenCalled()
  })
  elsewhere('says from which device a message came, while it waits, while it is answered and afterwards',async()=>{
    mockHomeNext({active:{...activeFixture('Running'),files:[{id:'file-1',name:'plan.pdf'}],device:'My phone',additions:[{id:'a',message:'Added',device:'My tablet'}]},next:[{...nextFixture('Later'),device:'My phone'},nextFixture('From here')]});render(view(place))
    expect((await screen.findByText('Running',{selector:'.message-user'},soon)).textContent).toBe('Runningplan.pdfAsked on My phone');screen.getByRole('button',{name:'plan.pdf'})
    expect(screen.getByText('Added',{selector:'.message-user'}).textContent).toBe('AddedAsked on My tablet')
    expect([/^Later/,/^From here/].map(name=>within(screen.getByRole('group',{name})).queryByText('Asked on My phone')!==null)).toEqual([true,false])
    cleanup();mockHomeNext({turns:[{...homeTurnFixture('Old question',{reply:'Old answer'}),device:'My phone'}]});render(view(place))
    if(place==='Home')expect((await screen.findByText('Old question',{selector:'.message-user'},soon)).textContent).toBe('Old questionAsked on My phone')
  })
  elsewhere('says which message Cancel stops, once more than one is there',async()=>{
    const daemon=mockHomeNext({active:activeFixture('A question that is a good deal longer than one line of a button')});render(view(place))
    const plain=place==='Home'?'Cancel':'Stop'
    await screen.findByRole('button',{name:plain},soon)
    daemon.setNext([nextFixture('Another')])
    fireEvent.click(await screen.findByRole('button',{name:new RegExp('^'+plain+': A question that is a good deal longer .{0,3}…$')},soon))
    await waitFor(()=>expect(daemon.cancel).toHaveBeenCalledExactlyOnceWith('turn-A question that is a good deal longer than one line of a button'))
    expect(daemon.takeBack).not.toHaveBeenCalled()
  })
  elsewhere('sends the words as they were changed, and never the ones from before',async()=>{
    const daemon=mockHomeNext({active:activeFixture('Running'),next:[nextFixture('Old words')]});render(view(place))
    const item=await screen.findByRole('group',{name:'Old words'},soon)
    fireEvent.click(button('Edit',within(item)))
    const edit=within(item).getByRole('textbox',{name:'Edit'}) as HTMLTextAreaElement
    expect(edit.value).toBe('Old words')
    fireEvent.change(edit,{target:{value:'New words'}})
    // This Enter ends a syllable.
    fireEvent.keyDown(edit,{key:'Enter',isComposing:true});fireEvent.keyDown(edit,{key:'Enter',keyCode:229});expect(daemon.change).not.toHaveBeenCalled()
    fireEvent.keyDown(edit,{key:'Enter'})
    await waitFor(()=>expect(daemon.change).toHaveBeenCalledExactlyOnceWith('next-Old words','New words',1))
    expect(await screen.findByRole('group',{name:'New words'},soon)).toBeTruthy();expect(screen.queryByText('Old words')).toBeNull()
    await waitFor(()=>expect(document.activeElement).toBe(button('Edit')));expect(screen.queryByRole('textbox',{name:'Edit'})).toBeNull()
    // Escape leaves only the change, and not the window.
    const outside=vi.fn();document.addEventListener('keydown',outside)
    fireEvent.click(button('Edit'));fireEvent.change(screen.getByRole('textbox',{name:'Edit'}),{target:{value:'Never'}});fireEvent.keyDown(screen.getByRole('textbox',{name:'Edit'}),{key:'Escape'})
    document.removeEventListener('keydown',outside)
    expect(outside).not.toHaveBeenCalled();expect(screen.getByRole('group',{name:'New words'})).toBeTruthy();expect(daemon.change).toHaveBeenCalledTimes(1)
  })
  elsewhere('puts what is taken back into the empty field, with its files and its privacy',async()=>{
    const daemon=mockHomeNext({active:activeFixture('Running'),next:[nextFixture('Private words',{onDevice:true,files:[{id:'file-1',name:'plan.txt'}]})]});render(view(place))
    const item=within(await screen.findByRole('group',{name:/Private words/},soon))
    expect(item.getByText('Waiting · Only on this computer')).toBeTruthy()
    fireEvent.click(item.getByRole('button',{name:'Take back'}))
    await waitFor(()=>expect(field().value).toBe('Private words'))
    await waitFor(()=>expect(daemon.read().draft).toMatchObject({value:'Private words',onDevice:true,attachmentIds:['file-1']}))
    expect(document.activeElement).toBe(field());expect(screen.queryByRole('group',{name:/Private words/})).toBeNull()
    expect(daemon.ask).not.toHaveBeenCalled()
  })
  elsewhere('keeps what is taken back beside the field while that has other words, and puts it there when asked',async()=>{
    const daemon=mockHomeNext({active:activeFixture('Running'),next:[nextFixture('Taken words')]});render(view(place))
    await ready();fireEvent.change(field(),{target:{value:'Other words'}})
    fireEvent.click(within(await screen.findByRole('group',{name:'Taken words'},soon)).getByRole('button',{name:'Take back'}))
    expect(await screen.findByText('Not sent, kept here: Taken words')).toBeTruthy();expect(field().value).toBe('Other words')
    fireEvent.click(button('Put it into the field'))
    expect(field().value).toBe('Other words\n\nTaken words');expect(screen.queryByText('Not sent, kept here: Taken words')).toBeNull()
    await waitFor(()=>expect(daemon.read().draft.value).toBe('Other words\n\nTaken words'))
  })
  elsewhere('keeps what was being changed when the message goes out meanwhile, and says so',async()=>{
    const daemon=mockHomeNext({active:activeFixture('Running'),next:[nextFixture('Quick one')]});render(view(place))
    fireEvent.click(within(await screen.findByRole('group',{name:'Quick one'},soon)).getByRole('button',{name:'Edit'}))
    fireEvent.change(screen.getByRole('textbox',{name:'Edit'}),{target:{value:'Quick one, but better'}})
    await act(async()=>daemon.finish('Done'))
    expect(await screen.findByText('Not sent, kept here: Quick one, but better',undefined,soon)).toBeTruthy()
    expect(screen.getByRole('alert').textContent).toBe('This message no longer waits, so your change was not saved.')
  })
  elsewhere('says that a message has gone out when that was faster than the button',async()=>{
    const daemon=mockHomeNext({active:activeFixture('Running'),next:[nextFixture('Late')]});render(view(place))
    const item=within(await screen.findByRole('group',{name:'Late'},soon))
    daemon.setNext([])
    fireEvent.click(item.getByRole('button',{name:'Take back'}))
    expect((await screen.findByRole('alert')).textContent).toBe('This message has gone out already.');expect(field().value).toBe('')
  })
  elsewhere('shows why a message is held, and lets it go only with a press',async()=>{
    const daemon=mockHomeNext({next:[nextFixture('Held words',{state:'held',reason:'The model is gone.',modelId:'codex'})]});render(view(place))
    const item=within(await screen.findByRole('group',{name:'Held words'},soon))
    expect(item.getByText('Not sent: The model is gone. · Codex')).toBeTruthy();expect(item.getByRole('button',{name:'Edit'})).toBeTruthy();expect(item.getByRole('button',{name:'Take back'})).toBeTruthy()
    fireEvent.click(item.getByRole('button',{name:'Send again'}))
    await waitFor(()=>expect(daemon.sendAgain).toHaveBeenCalledExactlyOnceWith('next-Held words'));expect(await item.findByText('Waiting · Codex',undefined,soon)).toBeTruthy()
  })
  elsewhere('says that a message waits for a connection, tries it now with a press, and gives it back',async()=>{
    const daemon=mockHomeNext({next:[nextFixture('No network',{state:'offline',modelId:'claude'}),nextFixture('Behind it',{state:'offline'})]});render(view(place))
    const item=await screen.findByRole('group',{name:'No network'},soon)
    expect(within(item).getByText('Waits for a connection · Claude')).toBeTruthy()
    fireEvent.click(within(item).getByRole('button',{name:'Try now'}))
    await waitFor(()=>expect(daemon.sendAgain).toHaveBeenCalledWith('next-No network'),soon)
    await waitFor(()=>expect(within(screen.getByRole('group',{name:'Behind it'})).getByRole<HTMLButtonElement>('button',{name:'Take back'}).disabled).toBe(false),soon)
    fireEvent.click(within(screen.getByRole('group',{name:'Behind it'})).getByRole('button',{name:'Take back'}))
    await waitFor(()=>expect(field().value).toBe('Behind it'),soon)
    expect(daemon.takeBack).toHaveBeenCalledWith('next-Behind it');expect(daemon.ask).not.toHaveBeenCalled()
  })
  elsewhere('shows what goes into the running answer without a way to change it, and then under the message',async()=>{
    const daemon=mockHomeNext({active:activeFixture('List my tasks'),next:[nextFixture('Only this week',{state:'joining'})]});render(view(place))
    const item=within(await screen.findByRole('group',{name:'Only this week'},soon))
    expect(item.getByText('Goes into the answer that is being made')).toBeTruthy();expect(item.queryAllByRole('button')).toHaveLength(0)
    daemon.set({next:undefined,active:activeFixture('List my tasks',{additions:[{id:'a',message:'Only this week'}]})})
    await waitFor(()=>expect(screen.queryByRole('group',{name:'Only this week'})).toBeNull(),soon)
    expect([...log().querySelectorAll('.message-user')].map(row=>row.textContent)).toEqual(['List my tasks','Only this week'])
  })
  elsewhere('with a solumd that takes no second message, keeps the words in the field and says the reason until the answer is there',async()=>{
    const daemon=mockHome('key',{active:activeFixture('Running')})
    const live=vi.spyOn(api,'homeLive').mockRejectedValue(Object.assign(new Error('Not found'),{status:404}))
    daemon.ask.mockRejectedValue(Object.assign(new Error('The shared conversation already has an active turn.'),{status:409}))
    render(view(place));await screen.findByText('Thinking…',undefined,soon)
    await ask(place,'Too early')
    expect(await screen.findByText('The shared conversation already has an active turn.')).toBeTruthy();await ready()
    expect(field().value).toBe('Too early');expect(daemon.ask).toHaveBeenCalledTimes(1);expect(document.activeElement).toBe(field())
    daemon.set({active:undefined,turns:[homeTurnFixture('Running',{reply:'Answered'})]})
    await screen.findByText('Answered',undefined,soon)
    await waitFor(()=>expect(screen.queryByText('The shared conversation already has an active turn.')).toBeNull())
    // Asked once for the turn, and then not again.
    expect(live).toHaveBeenCalledTimes(1);expect(field().value).toBe('Too early')
  })
  it('answers every try to send what cannot be sent',async()=>{
    mockHomeNext({conversation:null,queue:[{id:1,message:'Old one',chosen:'claude',web:false,files:[],state:'held',createdAt:''}]})
    render(view(place));await ready();fireEvent.change(field(),{target:{value:'Hello'}})
    const composer=within(field().closest(place==='Home'?'.compose-area':'form') as HTMLElement),text='A previous message is kept. New requests wait until it is resolved.'
    expect(composer.getByText(text).getAttribute('role')).toBeNull();expect(sendOf(place).title).toBe(text)
    if(place!=='Timeline'){fireEvent.keyDown(field(),{key:'Enter',isComposing:true});expect(composer.queryByRole('alert')).toBeNull()}
    const again=()=>place==='Timeline'?fireEvent.submit(field().closest('form')!):fireEvent.keyDown(field(),{key:'Enter'})
    again();const first=composer.getByRole('alert');expect(first.textContent).toBe(text)
    again();expect(composer.getByRole('alert')).not.toBe(first)
    expect(api.askHome).not.toHaveBeenCalled()
  })
  it('says that there is no model, and that another window has changed the draft',async()=>{
    const daemon=mockHomeNext(),page=render(view(place,true,models.map(item=>({...item,available:false}))));await ready()
    const again=()=>place==='Timeline'?fireEvent.submit(field().closest('form')!):fireEvent.keyDown(field(),{key:'Enter'})
    fireEvent.change(field(),{target:{value:'Hello'}})
    again();expect(screen.getByRole('alert').textContent).toBe('No model is available for this message. Choose another one.')
    page.rerender(view(place));await waitFor(()=>expect(screen.queryByRole('alert')).toBeNull())
    await waitFor(()=>expect(daemon.read().draft.value).toBe('Hello'))
    daemon.save.mockImplementationOnce(async()=>{daemon.set({draft:{...daemon.read().draft,value:'Theirs',revision:9}});throw Object.assign(new Error('Changed'),{status:409})})
    fireEvent.change(field(),{target:{value:'Mine'}})
    await screen.findByText('The draft changed in another window. Choose which version to keep.')
    again();expect(await screen.findByText('Choose which version of the draft to keep first.')).toBeTruthy();expect(daemon.ask).not.toHaveBeenCalled()
  })
})

describe.each(places)('the answer while it is written in %s',place=>{
  const elsewhere=it.skipIf(place==='Quick Ask')
  it('shows what goes on, then the text as it will look, and at the end the answer once',async()=>{
    const daemon=mockHomeNext();render(view(place))
    await ask(place,'Tell me');await screen.findByText('Thinking…',undefined,soon)
    for(const [doing,text] of [[{kind:'web'},'Searching the web…'],[{kind:'reading',count:3},'Reading sources (3)…'],[{kind:'tool',name:'Calendar'},'Using Calendar…'],[{kind:'thinking'},'Thinking…']] as const){
      await act(async()=>daemon.write(undefined,doing));expect(await screen.findByText(text)).toBeTruthy()
    }
    await act(async()=>daemon.write('It is **very clo'))
    const bold=await screen.findByText('very clo');expect(bold.tagName).toBe('STRONG')
    const partial=bold.closest('article')!
    // A screen reader is left alone until the answer is there.
    expect(partial.getAttribute('aria-live')).toBe('off');expect(partial.getAttribute('aria-busy')).toBe('true');expect(screen.getByText('Answering…')).toBeTruthy()
    await act(async()=>daemon.write('It is **very close** now'));await screen.findByText('very close');expect(log().textContent).not.toContain('**')
    await act(async()=>daemon.finish('It is **very close** now.'))
    await waitFor(()=>expect(log().querySelector('[aria-live=off]')).toBeNull(),soon)
    expect(screen.getAllByText('very close')).toHaveLength(1);expect(screen.getByRole('button',{name:'Copy answer'})).toBeTruthy()
  })
  it('takes the text away when the answer is thrown away',async()=>{
    const daemon=mockHomeNext();render(view(place));await ask(place,'Tell me')
    await screen.findByText('Thinking…',undefined,soon)
    await act(async()=>daemon.write('Not allowed text'));await screen.findByText('Not allowed text')
    await act(async()=>daemon.write(undefined));await waitFor(()=>expect(screen.queryByText('Not allowed text')).toBeNull())
    expect(screen.getByText('Thinking…')).toBeTruthy()
    await act(async()=>daemon.write('Half'));await screen.findByText('Half')
    await act(async()=>daemon.fail('It used a tool that is not allowed here.'))
    await waitFor(()=>expect(screen.queryByText('Half')).toBeNull(),soon);expect(screen.getByText('Interrupted')).toBeTruthy();expect(await screen.findByText('It used a tool that is not allowed here.')).toBeTruthy()
  })
  it('keeps the text of an answer that was stopped, marked as such, and exactly once',async()=>{
    const daemon=mockHomeNext();render(view(place));await ask(place,'Tell me')
    await screen.findByText('Thinking…',undefined,soon)
    await act(async()=>daemon.write('Up to he'));await screen.findByText('Up to he')
    await act(async()=>daemon.fail('Stopped.','Up to here'))
    expect(await screen.findByText('Up to here',undefined,soon)).toBeTruthy()
    expect(screen.getByRole('log').textContent).toContain('Interrupted · This answer is not complete.');expect(log().querySelectorAll('.markdown')).toHaveLength(1)
    expect(screen.queryByRole('button',{name:/^(Cancel|Stop)/})).toBeNull()
  })
  elsewhere('goes by the usual look where solumd has no other way',async()=>{
    const daemon=mockHomeNext({active:activeFixture('Tell me',{partial:'Some text'})});daemon.live.mockRejectedValue(Object.assign(new Error('Not found'),{status:404}))
    render(view(place));expect(await screen.findByText('Some text',undefined,soon)).toBeTruthy()
    daemon.set({active:activeFixture('Tell me',{partial:'Some text and more'})});expect(await screen.findByText('Some text and more',undefined,soon)).toBeTruthy()
    expect(daemon.live).toHaveBeenCalledTimes(1)
  })
  elsewhere('asks nothing while nobody sees the window, and goes on when it is there again',async()=>{
    const seen=vi.spyOn(document,'visibilityState','get').mockReturnValue('hidden')
    const daemon=mockHomeNext({active:activeFixture('Tell me')});render(view(place));await screen.findByText('Tell me',undefined,soon)
    expect(daemon.live).not.toHaveBeenCalled()
    seen.mockReturnValue('visible');fireEvent(document,new Event('visibilitychange'))
    await waitFor(()=>expect(daemon.live).toHaveBeenCalled())
    await act(async()=>daemon.write('Now visible'));await screen.findByText('Now visible')
    await waitFor(()=>expect(daemon.live.mock.lastCall![1]).toBeGreaterThan(1))
    const signal=daemon.live.mock.lastCall![2]!,calls=daemon.live.mock.calls.length
    seen.mockReturnValue('hidden');fireEvent(document,new Event('visibilitychange'))
    expect(signal.aborted).toBe(true);await act(async()=>daemon.write('Unseen'));expect(daemon.live).toHaveBeenCalledTimes(calls)
  })
  it('follows the text only while the user is at the end of it',async()=>{
    const daemon=mockHomeNext({turns:[homeTurnFixture('Before',{reply:'Earlier'})]});render(view(place));await ask(place,'Tell me')
    await screen.findByText('Thinking…',undefined,soon)
    const view_=log();let height=1000
    Object.defineProperties(view_,{scrollHeight:{get:()=>height},clientHeight:{get:()=>400}})
    height=1200;await act(async()=>daemon.write('One'));await screen.findByText('One');expect(view_.scrollTop).toBe(1200)
    view_.scrollTop=100;fireEvent.scroll(view_)
    height=1500;await act(async()=>daemon.write('One two'));await screen.findByText('One two');expect(view_.scrollTop).toBe(100)
    view_.scrollTop=1100;fireEvent.scroll(view_)
    height=1600;await act(async()=>daemon.write('One two three'));await screen.findByText('One two three');expect(view_.scrollTop).toBe(1600)
    // A message that goes out by itself is no question of now, so it moves nobody.
    await ask(place,'And then');await screen.findByRole('group',{name:'And then'},soon)
    view_.scrollTop=50;fireEvent.scroll(view_)
    await act(async()=>daemon.finish('One two three.'));await screen.findByText('One two three.',undefined,soon);await waitFor(()=>expect(screen.queryByRole('group',{name:'And then'})).toBeNull(),soon)
    await act(async()=>daemon.write('Second'));await screen.findByText('Second',undefined,soon);expect(view_.scrollTop).toBe(50)
  })
})

it('two windows show the same message, and send and change nothing twice',async()=>{
  const daemon=mockHomeNext()
  const page=render(<><div data-testid="home">{view('Home')}</div><div data-testid="quick">{view('Quick Ask')}</div></>)
  const home=within(page.getByTestId('home')),quick=within(page.getByTestId('quick'))
  await ask('Home','One',home);await home.findByText('One',{selector:'.message-user'},soon)
  await waitFor(()=>expect(field(quick).value).toBe(''));await ask('Quick Ask','Two',quick);await home.findByRole('group',{name:'Two'},soon)
  await waitFor(()=>expect(field(home).value).toBe(''));await ask('Home','Three',home);await home.findByRole('group',{name:'Three'},soon)
  const order=(at:typeof home)=>[...at.getByRole('log').querySelectorAll('.message-user')].map(row=>row.textContent)
  await waitFor(()=>expect([order(home),order(quick)]).toEqual([['One','Two','Three'],['Two']]),soon)
  await act(async()=>daemon.write('Shared te'))
  expect(await home.findByText('Shared te')).toBeTruthy();expect(quick.queryByText('Shared te')).toBeNull()
  // Both change the same message. The second one is told and can still decide.
  fireEvent.click(button('Edit',within(home.getByRole('group',{name:'Two'}))));fireEvent.click(button('Edit',within(quick.getByRole('group',{name:'Two'}))))
  fireEvent.change(home.getByRole('textbox',{name:'Edit'}),{target:{value:'Two from Home'}});fireEvent.change(quick.getByRole('textbox',{name:'Edit'}),{target:{value:'Two from Quick Ask'}})
  fireEvent.click(home.getByRole('button',{name:'Save'}));await waitFor(()=>expect(daemon.read().next![0].message).toBe('Two from Home'))
  fireEvent.click(quick.getByRole('button',{name:'Save'}))
  expect(await quick.findByText('This message was changed in another window. Save again to keep your version.')).toBeTruthy();expect(daemon.read().next![0].message).toBe('Two from Home')
  await waitFor(()=>expect(quick.getByRole('group',{name:'Two from Home'})).toBeTruthy())
  fireEvent.click(quick.getByRole('button',{name:'Save'}));await home.findByRole('group',{name:'Two from Quick Ask'},soon)
  for(const answer of ['1','2','3'])await act(async()=>daemon.finish('Answer '+answer))
  await home.findByText('Answer 3',undefined,soon)
  // The one that was asked there, with the words it had in the end.
  expect(quick.queryByText('Answer 3')).toBeNull();expect(home.getByText('Answer 2')).toBeTruthy()
  expect(daemon.read().turns.map(turn=>turn.message)).toEqual(['One','Two from Quick Ask','Three']);expect(daemon.ask).toHaveBeenCalledTimes(3)
})

it('puts what was taken back into the draft before the window goes away, because only that outlives it',async()=>{
  const daemon=mockHomeNext({active:activeFixture('Running'),next:[nextFixture('Taken words')]});render(view('Timeline'))
  await ready();fireEvent.change(field(),{target:{value:'Other words'}})
  fireEvent.click(within(await screen.findByRole('group',{name:'Taken words'},soon)).getByRole('button',{name:'Take back'}));await screen.findByText('Not sent, kept here: Taken words')
  await act(async()=>{expect(await guard.current!()).toBe(true)})
  expect(daemon.read().draft.value).toBe('Other words\n\nTaken words')
})

it('waits with Send for a file that is still uploading, and says so',async()=>{
  const daemon=mockHomeNext();let done!:(value:Awaited<ReturnType<typeof api.upload>>)=>void
  vi.spyOn(api,'upload').mockImplementation(()=>new Promise(resolve=>{done=resolve}))
  const page=render(view('Home'));await ready();fireEvent.change(field(),{target:{value:'With a file'}})
  fireEvent.change(page.container.querySelector('input[type=file]')!,{target:{files:[new File(['x'],'plan.txt')]}})
  const text='A file is still being uploaded. You can send when it is there.'
  await screen.findByText(text);expect(button('Send message').title).toBe(text)
  fireEvent.keyDown(field(),{key:'Enter'});expect(screen.getByRole('alert').textContent).toBe(text);expect(daemon.ask).not.toHaveBeenCalled()
  await waitFor(()=>expect(done).toBeTruthy());await act(async()=>done({attachment:{id:'file-1',name:'plan.txt',kind:'file'}} as never))
  await waitFor(()=>expect(screen.queryByText(text)).toBeNull());fireEvent.keyDown(field(),{key:'Enter'})
  await waitFor(()=>expect(daemon.ask).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({message:'With a file',attachmentIds:['file-1']})))
})

it('lets the next message be written while a call that was allowed is still carried out',async()=>{
  const call={id:'call',server:{id:'s',name:'Fixture'},tool:'read',readOnly:true,input:{}}
  const daemon=mockHomeNext({active:activeFixture('Running',{phase:'waiting',waiting:call})})
  vi.spyOn(api,'decideHomeCall').mockImplementation(()=>{daemon.set({active:activeFixture('Running')});return new Promise(()=>{})})
  render(view('Timeline'));fireEvent.click(await screen.findByRole('button',{name:'Allow once'},soon))
  await waitFor(()=>expect(screen.queryByRole('button',{name:'Allow once'})).toBeNull(),soon)
  expect(button('Stop').disabled).toBe(false);await ask('Timeline','Next one');expect(await screen.findByRole('group',{name:'Next one'},soon)).toBeTruthy()
})
