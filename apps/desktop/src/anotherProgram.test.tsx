// @vitest-environment jsdom
import {cleanup,fireEvent,render,screen,waitFor} from '@testing-library/react'
import {afterEach,describe,expect,it,vi} from 'vitest'
import {DEFAULT_SOLUM_SETTINGS} from '../../../packages/core/src/settings/settings'
import {limitText} from '../../../packages/core/src/models/limits'
import type {SolumText} from '../../../packages/core/src/texts'
import type {Bootstrap} from './api'
import {HomeView} from './components/HomeView'
import {activeFixture,mockHomeNext} from './homeNextFixture'
import {initializeI18n} from './i18n'
import {anotherThan} from './limits'

type Model=Bootstrap['models'][number]
const model=(id:string,name:string,extra:Partial<Model>={})=>({id,name,kind:'cli',available:true,note:'',...extra}) as Model
const claude=model('claude','Claude'),codex=model('codex','Codex'),agy=model('agy','Antigravity CLI'),api=model('openai-api/one','One',{kind:'api',provider:'openai-api'} as Partial<Model>),here=model('ollama/small','Small',{kind:'local'})
const now=new Date('2026-12-30T12:00:00Z'),later=(hours:number)=>new Date(+now+hours*3_600_000).toISOString()
const week=(id:string,usedPct:number,hours:number,extra={})=>({model:id,window:'seven_day' as const,usedPct,resetsAt:later(hours),at:now.toISOString(),reached:false,over:false,room:false,...extra})
const bootstrap=(models:Model[],limits:Bootstrap['limits']=[],localOnly=false)=>({settings:{...DEFAULT_SOLUM_SETTINGS,privacy:{...DEFAULT_SOLUM_SETTINGS.privacy,homeLocalOnly:localOnly}},workspaceKey:'key',workspaceDir:'/synthetic',models,homeModels:models,limits,evaluatedDashboards:[],records:[],savedViews:[],memoryStatuses:[]}) as unknown as Bootstrap
const usedUp:SolumText={key:'{name}: {reason}',params:{name:'Claude',reason:limitText({window:'five_hour',resetsAt:later(3)})}}
afterEach(()=>{cleanup();vi.restoreAllMocks();localStorage.clear();initializeI18n().setPreference('en')})

describe('who can answer instead',()=>{
  const of=(models:Model[],limits:Bootstrap['limits']=[],asked='claude')=>anotherThan(asked,bootstrap(models,limits),now)?.id
  it('is the program with the most left a day, and never one that is at its limit too',()=>{
    expect(of([claude,codex,agy],[week('codex',80,100),week('agy',20,100)])).toBe('agy')
    expect(of([claude,codex,agy],[week('codex',80,100),week('agy',100,100)])).toBe('codex')
    // A refusal that did not say when it ends.
    expect(of([claude,codex,agy],[{model:'codex',reached:true,at:now.toISOString(),over:false,room:false}])).toBe('agy')
    expect(of([claude,codex],[week('codex',100,100,{reached:true})])).toBeUndefined()
  })
  it('is none that is not there, signed out, of the same program, or paid by the message',()=>{
    expect(of([claude,model('claude/opus','Claude Opus'),api])).toBeUndefined()
    expect(of([claude,codex],[],'claude/opus')).toBe('codex')
    expect(of([claude,model('codex','Codex',{available:false}),model('agy','Antigravity CLI',{signedIn:false}),model('opencode','OpenCode',{learns:true} as Partial<Model>)])).toBeUndefined()
  })
  it('is none that the user has switched off',()=>{
    const data=bootstrap([claude,codex,agy]),off={...data,settings:{...data.settings,models:{...data.settings.models,providersOff:['codex']}}} as Bootstrap
    expect(anotherThan('claude',off,now)?.id).toBe('agy')
  })
  it('is a model on this computer only when no program is left',()=>{
    expect(of([here,claude,codex])).toBe('codex')
    expect(of([here,claude])).toBe('ollama/small')
  })
})

describe('a message whose program is at its limit',()=>{
  const words='When does the library close?',button=(name:string|RegExp)=>screen.queryByRole('button',{name})
  const show=(data:Bootstrap,{value=words,problem=usedUp,ids=[] as string[]}={})=>{
    const daemon=mockHomeNext({active:activeFixture(words,{phase:'interrupted',problem}),draft:{value,onDevice:false,attachmentIds:ids,attachments:ids.map(id=>({id,name:id+'.txt',kind:'file' as const})),revision:3,effort:'high'}} as Parameters<typeof mockHomeNext>[0])
    const refresh=vi.fn(async()=>{})
    render(<HomeView data={data} refresh={refresh} visible picked="" defaultModel="claude" selectModel={()=>{}}/>)
    return {daemon,refresh}
  }
  it('says when it goes on, and asks another program with one press, which the chat goes on with',async()=>{
    const {daemon,refresh}=show(bootstrap([claude,codex]),{ids:['note']})
    expect((await screen.findByText(/limit is used up/)).textContent).toMatch(/^Interrupted · Claude: Its 5-hour limit is used up\. It resets on Dec 3[01], /)
    expect(button('Open model routing settings')).toBeNull()
    fireEvent.click(await screen.findByRole('button',{name:'Ask Codex instead'}))
    await waitFor(()=>expect(daemon.ask).toHaveBeenCalledOnce())
    expect(daemon.ask.mock.calls[0]![0]).toMatchObject({message:words,modelId:'codex',effort:undefined,attachmentIds:['note'],onDevice:false})
    await waitFor(()=>expect(screen.queryByText(/limit is used up/)).toBeNull())
    expect(daemon.read().draft.modelId).toBe('codex')
    // That one is at its limit, too. What is left is read again, so that neither is offered a second time.
    expect(refresh).not.toHaveBeenCalled()
    daemon.fail('It did not work.')
    await waitFor(()=>expect(refresh).toHaveBeenCalled())
  })
  it('asks no one by itself, and offers it in Korean and Japanese, too',async()=>{
    const {daemon}=show(bootstrap([claude,codex]))
    expect(await screen.findByRole('button',{name:'Ask Codex instead'})).toBeTruthy()
    for(const [locale,name] of [['ko','Codex에게 대신 묻기'],['ja','代わりにCodexに聞く']] as const){initializeI18n().setPreference(locale);expect(await screen.findByRole('button',{name})).toBeTruthy()}
    expect(daemon.ask).not.toHaveBeenCalled()
  })
  it.each([
    ['nobody else is there',bootstrap([claude]),{}],
    ['only models on this computer may answer',bootstrap([claude,codex],[],true),{}],
    ['the field holds other words',bootstrap([claude,codex]),{value:'Something else'}],
    ['it is another problem',bootstrap([claude,codex]),{problem:{key:'It is not signed in.'}}],
  ])('offers no other program when %s',async(_,data,more)=>{
    show(data,more as Parameters<typeof show>[1])
    expect(await screen.findByText(/^Interrupted/)).toBeTruthy()
    expect(button(/^Ask .* instead$/)).toBeNull()
  })
})
