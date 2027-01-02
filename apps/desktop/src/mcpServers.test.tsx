// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { api as globalApi, type Api, type Bootstrap, type Conversation, type McpServerInfo, type ToolCall, type ToolStep } from './api'
import { mockHome, homeTurnFixture, type HomeAsk, type HomeReply } from './homeTestFixture'
import { ToolsUsed } from './components/ChatTools'
import { HomeView } from './components/HomeView'
import { McpServersSection } from './components/McpServers'
import { initializeI18n } from './i18n'
import { WorkspaceApi } from './workspace'

const tool = (name:string,extra:Partial<McpServerInfo['tools'][number]>={}) => ({name,digest:'d-'+name,mode:'off' as const,readOnly:false,inputSchema:{},...extra})
const mail:McpServerInfo = {id:'mail',name:'Mail',command:['npx','-y','a b'],secrets:['KEY'],enabled:true,offs:0,check:{ok:true,latencyMs:12,protocolVersion:'2025-06-18',server:{name:'Mail server',version:'1.2.0'},capabilities:['tools'],toolsTruncated:false,checkedAt:'2026-12-01T00:00:00Z'},tools:[tool('find',{readOnly:true}),tool('send',{changed:true})]}
const api = {mcpServers:vi.fn(),addMcpServer:vi.fn(),refreshMcpServer:vi.fn(),renameMcpServer:vi.fn(),switchMcpServer:vi.fn(),allowMcpTool:vi.fn(),removeMcpServer:vi.fn(),signInMcpServer:vi.fn(),cancelMcpSignIn:vi.fn(),signOutMcpServer:vi.fn(),askHome:vi.fn(),decideHomeCall:vi.fn(),dropHomeCall:vi.fn(),cancelHome:vi.fn()}
const click = (name:string|RegExp) => act(async()=>{ fireEvent.click(screen.getByRole('button',{name})) })

const grants = {chat:'g1',meeting:'m1'}
let daemon:ReturnType<typeof mockHome>
beforeEach(()=>{ daemon=mockHome();act(()=>initializeI18n().setPreference('en')); api.mcpServers.mockResolvedValue({servers:[mail],grants}); api.dropHomeCall.mockResolvedValue({dropped:true}) })
afterEach(()=>{ cleanup(); vi.clearAllMocks();vi.restoreAllMocks() })

it('adds a server, says what that means, and forgets the secret',async()=>{
  api.mcpServers.mockResolvedValue({servers:[],grants})
  render(<WorkspaceApi value={api as unknown as Api}><McpServersSection/></WorkspaceApi>)
  await waitFor(()=>expect(api.mcpServers).toHaveBeenCalled())
  await click('Add an MCP server')
  const write = (label:string|RegExp,value:string) => fireEvent.change(screen.getByLabelText(label),{target:{value}})
  screen.getByText(/Nothing about your workspace is sent/)
  for (const [address,open] of [['http://localhost:1/mcp',false],['http://100.64.0.1/mcp',true],['https://a.example/mcp',false]] as const) {
    write('Address of the server',address); expect(!!screen.queryByText(/no encryption of its own/)).toBe(open)
  }
  write('Name','Notes'); write('Address of the server','https://a.example/mcp'); write('Access token (optional)','t0')
  api.addMcpServer.mockRejectedValue(Object.assign(new Error('Could not reach the server.'),{status:502}))
  await click('Look at its tools')
  expect(api.addMcpServer).toHaveBeenLastCalledWith({name:'Notes',url:'https://a.example/mcp',secrets:{Authorization:'Bearer t0'}})
  expect(screen.getByRole('alert').textContent).toBe('Could not reach the server.')
  // Only as it was tried, and only when the user says so.
  await click('Save it all the same')
  expect(api.addMcpServer).toHaveBeenLastCalledWith({name:'Notes',url:'https://a.example/mcp',secrets:{Authorization:'Bearer t0'},keep:true})
  write('Name','Notes 2'); expect(screen.queryByRole('button',{name:'Save it all the same'})).toBeNull(); write('Name','Notes')
  api.addMcpServer.mockRejectedValueOnce(Object.assign(new Error('This server is in the list already.'),{status:400}))
  await click('Look at its tools'); expect(screen.queryByRole('button',{name:'Save it all the same'})).toBeNull()
  fireEvent.click(screen.getByRole('radio',{name:'A program on this computer'}))
  screen.getByText(/starts this program with all your rights/)
  write('Command that starts it','npx x'); write(/^Secrets for it/,'KEY = a=b\n\nWRONG')
  api.addMcpServer.mockResolvedValueOnce({server:mail})
  await click('Start it and look')
  expect(api.addMcpServer).toHaveBeenLastCalledWith({name:'Notes',command:'npx x',secrets:{KEY:'a=b',WRONG:''}})
  expect(screen.queryByLabelText('Name')).toBeNull(); await click('Add an MCP server')
  expect([(screen.getByLabelText('Name') as HTMLInputElement).value,(screen.getByLabelText(/^Secrets for it/) as HTMLTextAreaElement).value]).toEqual(['',''])
  screen.getByRole('article',{name:'Mail'}); screen.getByText('npx -y "a b"')
})

it('shows how the last look went apart from what is allowed, and changes the name',async()=>{
  render(<WorkspaceApi value={api as unknown as Api}><McpServersSection/></WorkspaceApi>)
  const card = within(await screen.findByRole('article',{name:'Mail'}))
  card.getByText('Answered'); card.getByText('Server: Mail server 1.2.0 · Protocol: 2025-06-18 · Latency: 12 ms')
  api.refreshMcpServer.mockResolvedValueOnce({server:{...mail,tools:[tool('find',{mode:'ask' as never})],check:{ok:false,latencyMs:3,toolsWithheld:2,error:'Could not reach the server.',checkedAt:'2026-12-02T00:00:00Z'}}})
  await click('Look again')
  card.getByText(/one of your secrets into their name or input: 2$/)
  card.getByText('Did not answer'); expect(card.getByRole('status').textContent).toBe('Could not reach the server.These are the tools from before, with what you allowed.')
  expect((card.getByRole('combobox',{name:'Use of find'}) as HTMLSelectElement).value).toBe('ask')
  await click('Rename Mail'); fireEvent.change(card.getByLabelText('Name'),{target:{value:' Post '}})
  api.renameMcpServer.mockResolvedValueOnce({server:{...mail,name:'Post'}})
  await click('Save'); expect(api.renameMcpServer).toHaveBeenCalledExactlyOnceWith('mail','Post')
  screen.getByRole('article',{name:'Post'}); expect(screen.queryByLabelText('Name')).toBeNull()
})

it('counts the resources and prompts, and says how many tools are left out',async()=>{
  api.mcpServers.mockResolvedValueOnce({servers:[{...mail,check:{...mail.check,protocolVersion:'2026-07-28',toolsUnusable:2,offers:{resources:{count:200,more:true},prompts:{count:3}}}}]})
  render(<WorkspaceApi value={api as unknown as Api}><McpServersSection/></WorkspaceApi>)
  const card = within(await screen.findByRole('article',{name:'Mail'}))
  card.getByText('Server: Mail server 1.2.0 · Protocol: 2026-07-28 · Latency: 12 ms · Resources: 200+ · Prompts: 3')
  card.getByText(/breaks the rules of MCP: 2$/)
})

it('allows a tool as it was shown, and offers no use without a question for one that may change something',async()=>{
  render(<WorkspaceApi value={api as unknown as Api}><McpServersSection/></WorkspaceApi>)
  const card = within(await screen.findByRole('article',{name:'Mail'}))
  const choices = (name:string) => [...(card.getByRole('combobox',{name}) as HTMLSelectElement).options].map(({value})=>value)
  expect([choices('Use of find'),choices('Use of send')]).toEqual([['off','ask','free'],['off','ask']])
  card.getByText(/says something else about this tool now/)
  api.allowMcpTool.mockResolvedValueOnce({server:{...mail,tools:[mail.tools[0]!,tool('send',{mode:'ask' as never})]}})
  await act(async()=>{ fireEvent.change(card.getByRole('combobox',{name:'Use of send'}),{target:{value:'ask'}}) })
  expect(api.allowMcpTool.mock.calls[0]).toEqual(['mail',mail.tools[1],'ask'])
  expect(card.queryByText(/says something else/)).toBeNull()
  api.removeMcpServer.mockResolvedValueOnce({removed:true})
  await click('Remove Mail'); expect(api.removeMcpServer).not.toHaveBeenCalled(); await click('Remove')
  expect(screen.queryByRole('article',{name:'Mail'})).toBeNull()
})

it('shows where a sign-in leads before the user goes there, and what became of it',async()=>{
  vi.useFakeTimers({shouldAdvanceTime:true})
  try {
    const team:McpServerInfo = {...mail,id:'team',name:'Team',command:undefined,url:'https://mcp.example/x',secrets:[],tools:[],check:{ok:false,latencyMs:3,error:'This server wants you to sign in.',checkedAt:'2026-12-02T00:00:00Z'},account:{state:'needed'}}
    const until = '2026-12-02T00:10:00Z', address = 'https://login.example/authorize?state=s', signIn = {address,host:'login.example',issuer:'https://id.example',scopes:['read','write'],until}
    const now = (server:McpServerInfo) => api.mcpServers.mockResolvedValue({servers:[server],grants}), wait = () => act(async()=>{ await vi.advanceTimersByTimeAsync(2100) })
    now(team); render(<WorkspaceApi value={api as unknown as Api}><McpServersSection/></WorkspaceApi>)
    const card = within(await screen.findByRole('article',{name:'Team'}))
    card.getByText('Sign-in needed'); expect(card.getAllByText('This server wants you to sign in.')).toHaveLength(1)
    // Why it cannot, and the way out of that.
    api.signInMcpServer.mockRejectedValueOnce(new Error('Not known there')); await click('Sign in')
    expect([card.getByRole('alert').textContent,api.signInMcpServer.mock.calls]).toEqual(['Not known there',[['team',{}]]])
    fireEvent.change(card.getByLabelText('Client ID'),{target:{value:' mine '}}); fireEvent.change(card.getByLabelText('Client secret (optional)'),{target:{value:'made-up'}})
    const waiting = {...team,signingIn:{host:'login.example',until}}
    api.signInMcpServer.mockResolvedValueOnce({signIn,server:waiting}); now(waiting); await click('Sign in')
    expect(api.signInMcpServer).toHaveBeenLastCalledWith('team',{clientId:'mine',clientSecret:'made-up'})
    card.getByText(/^You sign in at login\.example\./); card.getByText('It belongs to the service https://id.example.'); card.getByText('Solum asks there for these rights: read, write')
    const link = card.getByRole('link',{name:'Go to login.example'})
    expect(['href','target','rel'].map(name=>link.getAttribute(name))).toEqual([address,'_blank','noreferrer'])
    // Another window has started one since.
    now({...waiting,signingIn:{host:'login.example',until:'2026-12-02T00:11:00Z'}}); await wait()
    expect(card.queryByRole('link')).toBeNull(); card.getByText(/^A sign-in that was started before still waits/)
    now({...team,signInProblem:{error:'x',errorText:{key:'The sign-in was declined at {host}.',params:{host:'id.example'}}}}); await wait()
    expect(card.getByRole('alert').textContent).toBe('The sign-in was declined at id.example.')
    const calls = api.mcpServers.mock.calls.length; await wait(); expect(api.mcpServers.mock.calls).toHaveLength(calls)
    expect((card.getByLabelText('Client secret (optional)') as HTMLInputElement).value).toBe('')

    api.signInMcpServer.mockResolvedValueOnce({signIn,server:waiting}); await click('Sign in')
    api.cancelMcpSignIn.mockResolvedValueOnce({server:team}); await click('Cancel'); expect(card.queryByRole('link')).toBeNull()
    api.signInMcpServer.mockResolvedValueOnce({signIn,server:waiting}); await click('Sign in')
    const account = {state:'in' as const,issuer:'https://id.example',since:'2026-12-02T00:01:00Z',scopes:['read']}, inside = {...team,check:mail.check,account}
    now(inside); await wait()
    card.getByText(/^Signed in at id\.example since /); card.getByText('Rights: read'); card.getByText('Answered'); expect(card.queryByRole('button',{name:/^Sign in/})).toBeNull()
    api.signOutMcpServer.mockResolvedValueOnce({server:{...team,account:{state:'out',issuer:'https://id.example'}},revoked:false}); await click('Sign out')
    card.getByText(/^Signed out\. The service has not confirmed/); card.getByRole('button',{name:'Sign in again'})
  } finally { vi.useRealTimers() }
})

it('offers a sign-in for more rights, and none while the server is off',async()=>{
  const team:McpServerInfo = {...mail,id:'team',name:'Team',account:{state:'in',issuer:'https://id.example',more:['write'],clientId:'mine'}}
  api.mcpServers.mockResolvedValue({servers:[team],grants})
  render(<WorkspaceApi value={api as unknown as Api}><McpServersSection/></WorkspaceApi>)
  const card = within(await screen.findByRole('article',{name:'Team'}))
  card.getByText('The server wants more rights: write'); expect((card.getByLabelText('Client ID') as HTMLInputElement).value).toBe('mine')
  api.switchMcpServer.mockResolvedValueOnce({server:{...team,enabled:false}}); await act(async()=>{ fireEvent.click(card.getByRole('switch')) })
  expect((card.getByRole('button',{name:'Sign in again'}) as HTMLButtonElement).disabled).toBe(true); card.getByText('Switch this server on before you sign in.')
  expect((card.getByRole('button',{name:'Sign out'}) as HTMLButtonElement).disabled).toBe(false)
})

const data = {settings:{models:{autoTaskProposals:false},privacy:{homeWebSearch:false,homeLocalOnly:false}},workspaceDir:'/w',workspaceKey:'key',models:[{id:'claude',name:'Claude',kind:'cli',available:true,note:''},{id:'auto',name:'Auto',kind:'builtin',available:true,note:''}],evaluatedDashboards:[],savedViews:[],records:[]} as unknown as Bootstrap
const home = (extra:object={}) => <WorkspaceApi value={{...api,homeConversation:globalApi.homeConversation,saveHomeDraft:globalApi.saveHomeDraft} as unknown as Api}><HomeView data={data} refresh={async()=>{}} visible picked="" defaultModel="claude" selectModel={()=>{}} {...extra}/></WorkspaceApi>
const toolNote = () => screen.getByText(/^Claude chooses tools from what you write/)
const write = async(text:string) => { await waitFor(()=>expect((screen.getByRole('combobox',{name:'Chat model'}) as HTMLSelectElement).disabled).toBe(false));fireEvent.change(screen.getByRole('textbox',{name:'Message Solum'}),{target:{value:text}}); await click('Send message') }
const conversation = {id:'c',title:'C',pinned:false,onDevice:false,createdAt:'',updatedAt:''} as Conversation
const call = (id:string,extra:Partial<ToolCall>={}):ToolCall => ({id,server:{id:'mail',name:'Mail'},tool:'send',readOnly:false,input:{to:'Kim'},...extra})
const waiting=(wait:ToolCall)=>(req:HomeAsk)=>{
  daemon.set({conversation,draft:{value:'',onDevice:false,modelId:daemon.read().draft.modelId,attachments:[],attachmentIds:[],revision:daemon.read().draft.revision+1},active:{id:'active',message:req.message,phase:'waiting',waiting:wait,onDevice:!!req.onDevice,startedAt:''}})
  return {waiting:wait,tools:[]}
}
const settleTool=(result:HomeReply)=>{
  const old=daemon.read()
  if('waiting' in result&&result.waiting) daemon.set({active:{...old.active!,waiting:result.waiting}})
  else if('reply' in result) daemon.set({active:undefined,turns:[...old.turns,homeTurnFixture(old.active!.message,{reply:result.reply,modelUsed:result.modelUsed,tools:result.tools})]})
  return result
}

it('shows each call before it is made, and what the tools did',async()=>{
  api.mcpServers.mockResolvedValue({servers:[{...mail,tools:[tool('send',{mode:'ask' as never})]}],grants})
  const page = render(home())
  await screen.findByText(/^Claude chooses tools from what you write/); screen.getByText('Mail: send')
  expect(screen.queryByRole('checkbox',{name:'Use my tools'})).toBeNull()
  const step:ToolStep = {server:'Mail',tool:'send',input:{to:'Kim'},outcome:'failed',text:'Lost'}
  api.askHome.mockImplementationOnce(async req=>waiting(call('1'))(req));api.decideHomeCall.mockImplementationOnce(async()=>settleTool({waiting:call('2',{readOnly:true,input:{q:1}}),tools:[]}))
    .mockImplementationOnce(async()=>settleTool({reply:'Perhaps sent',modelUsed:'claude',contextSnippets:[],conversation,tools:[step]}))
  await write('Tell Kim')
  expect(api.askHome).toHaveBeenLastCalledWith(expect.objectContaining({message:'Tell Kim',onDevice:false,tools:'claude',toolsGrant:'g1',expectedRevision:expect.any(Number)}))
  const question = () => screen.getByRole('group',{name:'Allow this call?'})
  expect([question().querySelector('pre')!.textContent,question().textContent!.includes('It may change something.')]).toEqual(['{\n  "to": "Kim"\n}',true])
  expect(api.decideHomeCall).not.toHaveBeenCalled()
  await click('Allow once'); expect(api.decideHomeCall).toHaveBeenLastCalledWith('1',true)
  expect(question().querySelector('pre')!.textContent).toBe('{\n  "q": 1\n}')
  await click('Do not allow'); expect(api.decideHomeCall).toHaveBeenLastCalledWith('2',false)
  await screen.findByText('Perhaps sent'); expect(screen.queryByRole('group',{name:'Allow this call?'})).toBeNull()
  screen.getByText('Tools used (1)'); screen.getByText(/It may have changed something all the same/)
  // Another model begins without them, and a call that nobody decides about is let go.
  fireEvent.change(screen.getByRole('combobox',{name:'Chat model'}),{target:{value:'auto'}});expect(screen.queryByText(/chooses tools from what you write/)).toBeNull()
  fireEvent.change(screen.getByRole('combobox',{name:'Chat model'}),{target:{value:''}});toolNote();
  api.askHome.mockImplementationOnce(async req=>waiting(call('3'))(req));await write('Again');await screen.findByRole('group',{name:'Allow this call?'})
  page.unmount();expect(api.dropHomeCall).not.toHaveBeenCalled();expect(api.cancelHome).not.toHaveBeenCalled()
  render(home());await screen.findByRole('group',{name:'Allow this call?'})
  expect(api.decideHomeCall).toHaveBeenCalledTimes(2)
})

it('ends the yes to tools when they are other ones by now',async()=>{
  const now = (chat:string) => api.mcpServers.mockResolvedValue({servers:[{...mail,tools:[tool('send',{mode:'ask' as never})]}],grants:{...grants,chat}})
  now('g1'); render(home()); await screen.findByText(/^Claude chooses tools from what you write/)
  now('g2'); api.askHome.mockRejectedValueOnce(new Error('Your tools have changed'))
  await write('Tell Kim'); await waitFor(()=>expect(api.mcpServers).toHaveBeenCalledTimes(2))
  api.askHome.mockRejectedValueOnce(new Error('No')); await click('Send message'); expect(api.askHome).toHaveBeenLastCalledWith(expect.objectContaining({message:'Tell Kim',tools:'claude',toolsGrant:'g2'}))
})

it('allows a tool for good from the question and refreshes the current grant for automatic tools',async()=>{
  const now = (chat:string,mode:string) => api.mcpServers.mockResolvedValue({servers:[{...mail,tools:[tool('send',{mode:mode as never})]}],grants:{...grants,chat}})
  now('g1','ask'); render(home()); await screen.findByText(/^Claude chooses tools from what you write/)
  api.askHome.mockImplementationOnce(async req=>waiting(call('1'))(req));api.decideHomeCall.mockImplementationOnce(async()=>settleTool({reply:'Sent',modelUsed:'claude',contextSnippets:[],conversation,tools:[]}))
  await write('Tell Kim'); now('g2','free')
  await click('Always allow this tool…'); await click('Allow it always')
  expect(api.decideHomeCall).toHaveBeenCalledExactlyOnceWith('1',true,{warned:true,covers:'any'})
  await screen.findByText('Sent'); await waitFor(()=>expect(api.mcpServers).toHaveBeenCalledTimes(2))
  expect(screen.queryByRole('checkbox',{name:'Use my tools'})).toBeNull()
  api.askHome.mockRejectedValueOnce(new Error('No')); await write('Another message'); expect(api.askHome).toHaveBeenLastCalledWith(expect.objectContaining({message:'Another message',tools:'claude',toolsGrant:'g2'}))
})

it('says in plain lines what a tool got, and nothing when it got nothing',()=>{
  render(<ToolsUsed steps={[{server:'Mail',tool:'find',input:{query:'library',limit:3,tags:['book']},outcome:'answered',text:'Two letters'},{server:'Mail',tool:'list',input:{},outcome:'answered',text:'Five letters'}]}/>)
  expect([...document.querySelectorAll('pre')].map(pre=>pre.textContent)).toEqual(['query: library\nlimit: 3\ntags: ["book"]','Two letters','Five letters'])
})

it('says which answer of a tool was kept from the models',()=>{
  const step={server:'Mail',tool:'find',input:{},outcome:'answered' as const,text:'a bluebird'}
  render(<ToolsUsed steps={[step,{...step,withheld:true}]}/>)
  expect(screen.getAllByText('a bluebird')).toHaveLength(2)
  expect(screen.getAllByText('This has words that you have excluded, so no model got it.')).toHaveLength(1)
})
