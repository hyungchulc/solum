// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { apiOf, showWorkspace, type Api, type Conversation, type ForestStatus } from './api'
import { ConversationList } from './components/ConversationList'
import { ForestPanel } from './components/ForestPanel'
import { initializeI18n } from './i18n'
import { WorkspaceApi } from './workspace'

const agent:ForestStatus['agent'] = {dir:'/made up/forest',id:'solum',name:'Solum',main:true,conversations:'all',keeper:'nobody',real:'/made up/forest',record:'r',key:'k',began:0,after:0}
const api = {forest:vi.fn(),previewForest:vi.fn(),setUpForest:vi.fn(),checkForest:vi.fn(),bringToForest:vi.fn(),leaveForest:vi.fn(),previewKeeper:vi.fn(),keepForest:vi.fn(),conversations:vi.fn(),updateConversation:vi.fn()}
const refresh = vi.fn(async()=>{})
const click = (name:string|RegExp,within_:{getByRole:typeof screen.getByRole}=screen) => act(async()=>{ fireEvent.click(within_.getByRole('button',{name})) })
async function open(status:ForestStatus) {
  api.forest.mockResolvedValue(status)
  render(<WorkspaceApi value={api as unknown as Api}><ForestPanel refresh={refresh}/></WorkspaceApi>)
  expect(api.forest).not.toHaveBeenCalled()
  const details = screen.getByText('Agent Memory Forest').closest('details')!
  await act(async()=>{ details.open = true; fireEvent(details,new Event('toggle')) })
}

beforeEach(()=>act(()=>initializeI18n().setPreference('en')))
afterEach(()=>{ cleanup(); vi.resetAllMocks() })

it('says with every request to solumd that it may start the program',async()=>{
  const send = vi.fn(async(_:string,__:RequestInit)=>new Response('{}')), answers = {root:'/f',name:'Solum',main:true,conversations:'none',keeper:'nobody'} as const
  vi.stubGlobal('fetch',send)
  try {
    showWorkspace('key'); const api = apiOf('key')
    for (const ask of [()=>api.forest(),()=>api.previewForest(answers),()=>api.setUpForest(answers,'d'),()=>api.checkForest(true),()=>api.bringToForest(),()=>api.leaveForest(),()=>api.previewKeeper(),()=>api.keepForest('d')]) await ask()
  } finally { vi.unstubAllGlobals() }
  expect(send.mock.calls.map(([path,{method,headers}])=>[method,path,(headers as Record<string,string>)['X-Solum-Request']])).toEqual([['GET',''],['POST','/preview'],['POST','/setup'],['POST','/doctor'],['POST','/bring'],['DELETE',''],['POST','/keeper/preview'],['POST','/keeper']].map(([method,path])=>[method,'/api/forest'+path,'1']))
})

it('says how to install the program, and installs nothing',async()=>{
  await open({version:null})
  // Into a place of its own and with a link where Solum always looks: the Python of Homebrew refuses a plain `pip install`.
  screen.getByText(/^python3 -m venv --clear (\S+) && \1\/bin\/python -m pip install "agent-memory-forest==1\.0\.0b6" && mkdir -p ~\/\.local\/bin && ln -sf \1\/bin\/forest ~\/\.local\/bin\/forest$/)
  expect(screen.queryByRole('form')).toBeNull()
  const again = vi.spyOn(api,'forest').mockRejectedValueOnce(new Error('No answer'))
  fireEvent.click(screen.getByRole('button',{name:'Look again'})); expect((await screen.findByRole('alert')).textContent).toBe('No answer')
  again.mockResolvedValueOnce({version:'1.0.0b6'})
  fireEvent.click(screen.getByRole('button',{name:'Look again'})); await screen.findByRole('form'); expect(screen.queryByText(/pip install/)).toBeNull()
})

it('answers no question by itself, and sets up only what was shown',async()=>{
  await open({version:'1.0.0b6'})
  const look = () => screen.getByRole('button',{name:'Show what would be written'}) as HTMLButtonElement
  const pick = (question:string,answer:string) => fireEvent.click(within(screen.getByRole('group',{name:new RegExp('^'+question)})).getByRole('radio',{name:answer}))
  expect(screen.getAllByRole('radio').some(radio=>(radio as HTMLInputElement).checked)).toBe(false)
  fireEvent.change(screen.getByLabelText(/^Where does the forest live/),{target:{value:' /made up/forest '}})
  fireEvent.change(screen.getByLabelText('Time zone of a new forest'),{target:{value:'Asia/Seoul'}})
  pick('Is Solum your main agent','Yes'); pick('Which chats','All, from now on'); pick('Who keeps','Nobody yet')
  expect(look().disabled).toBe(true)
  pick('Do chats from before','No')
  api.previewForest.mockResolvedValue({preview:{isNew:true,agent:{id:'solum',name:'Solum'},changes:['a new forest in /made up/forest'],digest:'d1'}})
  await click('Show what would be written')
  const answers = {root:'/made up/forest',name:'Solum',main:true,conversations:'all',earlier:false,keeper:'nobody',timezone:'Asia/Seoul'}
  expect(api.previewForest).toHaveBeenCalledExactlyOnceWith(answers)
  screen.getByText('a new forest in /made up/forest')
  // Another answer needs another look.
  pick('Which chats','None'); expect(screen.queryByRole('button',{name:'Set it up'})).toBeNull()
  expect(screen.queryByText(/^Do chats from before/)).toBeNull()
  await click('Show what would be written')
  const {earlier:_,...none} = answers
  expect(api.previewForest).toHaveBeenLastCalledWith({...none,conversations:'none'})
  api.setUpForest.mockRejectedValueOnce(new Error('Stale preview'))
  await click('Set it up'); expect(screen.getByRole('alert').textContent).toBe('Stale preview'); expect(screen.queryByRole('button',{name:'Set it up'})).toBeNull()
  await click('Show what would be written')
  api.setUpForest.mockResolvedValue({version:'1.0.0b6',agent:{...agent,conversations:'none'},waiting:0})
  await click('Set it up')
  expect(api.setUpForest).toHaveBeenLastCalledWith({...none,conversations:'none'},'d1',undefined)
  screen.getByText(/No chats come in\.$/); expect(refresh).toHaveBeenCalledOnce()
})

it('shows what waits and why, checks with a proof, and stops after a second step',async()=>{
  await open({version:'1.0.0b6',agent,waiting:2,problem:{error:'Memory Forest: busy'}})
  screen.getByText('Chat messages with their answers that wait to be brought in: 2'); screen.getByText(/^The last time failed: Memory Forest: busy/)
  api.bringToForest.mockResolvedValue({brought:2}); api.forest.mockResolvedValue({version:'1.0.0b6',agent,waiting:0})
  await click('Bring them in now'); expect(screen.queryByText(/that wait/)).toBeNull()
  const checks = [{name:'turns',state:'todo',evidence:'no phrase yet'},{name:'later',state:'ok',evidence:'new in the forest'}]
  api.checkForest.mockResolvedValueOnce({report:{result:'todo',checks}}).mockResolvedValueOnce({report:{result:'todo',checks,phrase:'forest doctor phrase a b c'}})
  await click('Check everything')
  const shown = within(screen.getByRole('status'))
  shown.getByText('Chats come in'); shown.getByText('To do'); shown.getByText('later'); shown.getByText('no phrase yet')
  await click('Prove that chats come in'); expect(api.checkForest.mock.calls).toEqual([[false],[true]]); screen.getByText('forest doctor phrase a b c')
  await click('Bring in nothing more'); expect(api.leaveForest).not.toHaveBeenCalled()
  api.leaveForest.mockResolvedValue({version:'1.0.0b6'})
  await click('Stop'); screen.getByRole('form',{name:'Set up a Memory Forest'})
})

it('lets Solum keep the forest only as it was shown, and in place of another agent only by a second yes',async()=>{
  await open({version:'1.0.0b6',agent,waiting:0,keeper:{name:'Fern',self:false},unfinished:'/made up/forest',kept:'/made up/kept'})
  screen.getByText(/^Somebody else has changed pages while Solum put a pass into the forest.*in this folder: \/made up\/kept\./)
  screen.getByText('Fern keeps this forest: it writes the daily record and files it.'); screen.getByText(/^A pass was cut off while its pages were put into the forest.*: \/made up\/forest\./)
  api.previewKeeper.mockResolvedValue({preview:{from:{id:'fern',name:'Fern',when:'23:30'},changes:['fern.json: keeper other','solum.json: keeper this'],digest:'k1'}})
  await click('Let Solum keep it')
  const shown = within(screen.getByRole('group',{name:'Let Solum keep it'})), yes = shown.getByRole('button',{name:'Let Solum keep it'}) as HTMLButtonElement
  shown.getByText('fern.json: keeper other'); shown.getByText(/cannot switch off what Fern has scheduled for itself.*It said that it runs: 23:30/)
  expect(yes.disabled).toBe(true); expect(api.keepForest).not.toHaveBeenCalled()
  fireEvent.click(shown.getByRole('checkbox',{name:'Yes, Solum takes this over from Fern.'}))
  api.keepForest.mockResolvedValue({version:'1.0.0b6',agent:{...agent,keeper:'this'},waiting:0,keeper:{name:'Solum',self:true}})
  await act(async()=>{ fireEvent.click(yes) })
  expect(api.keepForest).toHaveBeenCalledExactlyOnceWith('k1','fern')
  screen.getByText(/^Solum keeps this forest\. Which passes run/); expect(screen.queryByRole('button',{name:'Let Solum keep it'})).toBeNull()
  // Nobody has kept it: there is one yes.
  cleanup(); api.forest.mockClear(); await open({version:'1.0.0b6',agent,waiting:0})
  api.previewKeeper.mockResolvedValue({preview:{changes:['solum.json: keeper this'],digest:'k2'}})
  await click('Let Solum keep it'); await click('Let Solum keep it',within(screen.getByRole('group',{name:'Let Solum keep it'})))
  expect(api.keepForest).toHaveBeenLastCalledWith('k2',undefined)
})

it('says that another agent keeps the forest from the setup answer, and takes it over only by a second yes',async()=>{
  const other = {...agent,keeper:'other' as const}
  await open({version:'1.0.0b6',agent:other,waiting:0,keeper:{self:false,other:true}})
  screen.getByText('Another agent keeps this forest: it writes the daily record and files it.')
  api.previewKeeper.mockResolvedValue({preview:{from:{id:'~other'},changes:['solum.json: keeper this'],digest:'k3'}})
  await click('Let Solum keep it')
  const shown = within(screen.getByRole('group',{name:'Let Solum keep it'})), yes = shown.getByRole('button',{name:'Let Solum keep it'}) as HTMLButtonElement
  shown.getByText(/^Another agent keeps this forest now, and only one agent may\./); expect(yes.disabled).toBe(true)
  fireEvent.click(shown.getByRole('checkbox',{name:'Yes, Solum takes this over from that agent.'}))
  api.keepForest.mockResolvedValue({version:'1.0.0b6',agent:{...other,keeper:'this'},waiting:0,keeper:{name:'Solum',self:true}})
  await act(async()=>{ fireEvent.click(yes) })
  expect(api.keepForest).toHaveBeenCalledExactlyOnceWith('k3','~other')
  screen.getByText(/^Solum keeps this forest\. Which passes run/)
})

it('names a daily record of yesterday from somebody else before Solum takes the forest over',async()=>{
  await open({version:'1.0.0b6',agent,waiting:0})
  api.previewKeeper.mockResolvedValue({preview:{from:{id:'~other'},recent:{day:'2026-12-31',by:'fern',when:'yesterday'},changes:['solum.json: keeper this'],digest:'k4'}})
  await click('Let Solum keep it')
  const shown = within(screen.getByRole('group',{name:'Let Solum keep it'})), yes = shown.getByRole('button',{name:'Let Solum keep it'}) as HTMLButtonElement
  shown.getByText('The record of yesterday is there, and it is not from Solum. Somebody else seems to keep this forest.')
  // The answer was "Nobody yet", so the record alone is why it asks.
  expect(shown.queryByText(/^Another agent keeps this forest now/)).toBeNull()
  expect(yes.disabled).toBe(true)
  fireEvent.click(shown.getByRole('checkbox',{name:'Yes, Solum takes this over from that agent.'}))
  api.keepForest.mockResolvedValue({version:'1.0.0b6',agent:{...agent,keeper:'this'},waiting:0,keeper:{name:'Solum',self:true}})
  await act(async()=>{ fireEvent.click(yes) })
  expect(api.keepForest).toHaveBeenCalledExactlyOnceWith('k4','~other')
})

it('lets the user mark chats only for a forest that takes the marked ones, and none that stays on this computer',async()=>{
  const chat = (id:string,extra:Partial<Conversation>={}):Conversation => ({id,title:id,pinned:false,onDevice:false,createdAt:'2026-12-01T00:00:00Z',updatedAt:'2026-12-01T00:00:00Z',...extra})
  api.conversations.mockResolvedValue({conversations:[chat('one'),chat('two',{forest:true}),chat('here',{onDevice:true})]})
  api.updateConversation.mockImplementation(async(id:string,patch:object)=>({conversation:chat(id,patch)}))
  const list = (forest:boolean) => <WorkspaceApi value={api as unknown as Api}><ConversationList workspace="/w" forest={forest} open={()=>{}}/></WorkspaceApi>
  const page = render(list(false)); await screen.findByText('one')
  expect(screen.queryByRole('button',{name:/into the forest/})).toBeNull()
  page.rerender(list(true))
  expect(screen.getAllByRole('button',{name:/into the forest/}).map(button=>button.getAttribute('aria-label'))).toEqual(['Bring one into the forest','Bring no more of two into the forest'])
  await click('Bring one into the forest'); expect(api.updateConversation).toHaveBeenLastCalledWith('one',{forest:true})
  await screen.findByRole('button',{name:'Bring no more of two into the forest'})
  await click('Bring no more of two into the forest'); expect(api.updateConversation).toHaveBeenLastCalledWith('two',{forest:false})
  // The one on Home is no older chat, but this is where it is marked too.
  cleanup(); api.conversations.mockResolvedValue({conversations:[chat('one'),chat('home')],shared:'home'})
  render(list(true)); await screen.findByText('one')
  expect(screen.queryByText('home')).toBeNull(); expect(screen.queryByRole('button',{name:'Delete home'})).toBeNull()
  await click('Bring The chat on Home into the forest'); expect(api.updateConversation).toHaveBeenLastCalledWith('home',{forest:true})
})
