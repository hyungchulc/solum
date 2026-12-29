// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { api, type AttachmentMeta, type Bootstrap, type Conversation, type ConversationTurn, type QueuedMessage } from './api'
import { DEFAULT_SOLUM_SETTINGS } from '../../../packages/core/src/settings/settings'
import { HomeView } from './components/HomeView'
import { Markdown, parseMarkdown } from './components/Markdown'
import { changeProse } from '../../../packages/core/src/markdown'

afterEach(()=>{ cleanup(); vi.restoreAllMocks(); try { window.localStorage.clear() } catch { /* No storage in this page. */ } })
const show = (text:string) => render(<Markdown text={text}/>).container.querySelector('.markdown')!

describe('Markdown',()=>{
  it('shows what models write',()=>{
    const view = show('# Plan\n\nUse **bold**, *soft*, `a*b*` and ~~old~~.\nNext line\n\n1. One\n   - inner\n2. Two\n\n- [x] done\n- [ ] open\n\n> quoted\n> text\n\n| A | B |\n|---|:-:|\n| 1 | a\\|b |\n\n---\n\n```ts\nconst a = "<b>"\n\n**raw**\n```')
    expect(view.querySelector('h3')?.textContent).toBe('Plan')
    expect(view.querySelector('strong')?.textContent).toBe('bold')
    expect(view.querySelector('em')?.textContent).toBe('soft')
    expect(view.querySelector('s')?.textContent).toBe('old')
    expect(view.querySelector('p code')?.textContent).toBe('a*b*')
    expect(view.querySelectorAll('ol > li')).toHaveLength(2)
    expect(view.querySelector('ol > li ul > li')?.textContent).toBe('inner')
    expect([...view.querySelectorAll<HTMLInputElement>('input')].map(box=>[box.checked,box.disabled])).toEqual([[true,true],[false,true]])
    expect(view.querySelector('blockquote')?.textContent).toBe('quoted\ntext')
    expect([...view.querySelectorAll('td')].map(cell=>cell.textContent)).toEqual(['1','a|b'])
    expect(view.querySelector('hr')).toBeTruthy()
    expect(view.querySelector('pre')?.textContent).toBe('const a = "<b>"\n\n**raw**')
  })
  it('never runs or loads what is in the text',()=>{
    const view = show('<img src=x onerror=alert(1)> <script>alert(1)</script>\n\n[bad](javascript:alert(1)) [data](data:text/html,x) [ok](https://example.com/a_(b)) https://example.com/x.\n\n![secret](https://example.com/pixel.png)')
    expect(view.querySelector('img,script,iframe')).toBeNull()
    expect(view.textContent).toContain('<script>alert(1)</script>')
    expect(view.textContent).toContain('[bad](javascript:alert(1))')
    const links = [...view.querySelectorAll('a')]
    expect(links.map(link=>link.getAttribute('href'))).toEqual(['https://example.com/a_(b)','https://example.com/x','https://example.com/pixel.png'])
    for (const link of links) expect([link.target,link.rel]).toEqual(['_blank','noreferrer'])
  })
  it('leaves ordinary text alone',()=>{
    for (const text of ['snake_case_name and 2 * 3 * 4','a ** b','#tag','3.5 is a number','한국어 문장입니다. *','C:\\\\Users','- ','```']) {
      expect(show(text).textContent!.length).toBeGreaterThanOrEqual(text==='```'||text==='- '?0:1)
      cleanup()
    }
    expect(show('snake_case_name and 2 * 3 * 4').innerHTML).toBe('<p>snake_case_name and 2 * 3 * 4</p>')
  })
  it('shows as code exactly what solumd leaves alone as code',()=>{
    const parts = ['```','~~~','`','``','\n','\n\n','- ','> ','  ','|','\n|---|\n','# ','**','*','[9]','x9','\\','1. ','[9](https://a.test)','~~','_']
    let seed = 11
    const next = () => (seed = (seed*1103515245+12345)%2**31)/2**31
    const code = (text:string) => { const {container} = render(<Markdown text={text}/>); const found = [...container.querySelectorAll('code')].map(item=>{ item.remove(); return item.textContent }), rest = container.textContent; cleanup(); return {found,rest} }
    for (let i = 0; i<400; i++) {
      const text = Array.from({length:2+Math.floor(next()*12)},()=>parts[Math.floor(next()*parts.length)]).join('')
      const before = code(text)
      expect(code(changeProse(text,part=>part.replaceAll('9','8'))),JSON.stringify(text)).toEqual({found:before.found,rest:before.rest!.replaceAll('9','8')})
    }
  })

  it('keeps numbers that go on and lists apart',()=>{
    expect(parseMarkdown('3. c\n4. d\n- x')).toMatchObject([{kind:'list',ordered:true,start:3,items:[{},{}]},{kind:'list',ordered:false}])
    expect(parseMarkdown('- a\n\n- b\n\ntext')).toMatchObject([{kind:'list',items:[{},{}]},{kind:'text',text:'text'}])
    expect(parseMarkdown('- a\n\n  more\n- b')).toMatchObject([{kind:'list',items:[{blocks:[{text:'a'},{text:'more'}]},{}]}])
  })
  it('stays quick with text that is made to be slow',()=>{
    for (const part of ['*a ','**a','`','[','[a](','> ','- ','_a','|','~~','\\','(((','* * ','https://']) {
      const start = performance.now()
      show(part.repeat(5000)); cleanup()
      expect(performance.now()-start,part).toBeLessThan(2500)
    }
  },40_000)
})

const chat = (id:string,extra:Partial<Conversation>={}):Conversation => ({id,title:'Chat '+id,pinned:false,onDevice:false,createdAt:'2026-12-01T00:00:00Z',updatedAt:'2026-12-01T00:00:00Z',...extra})
const turn = (message:string,extra:Partial<ConversationTurn>={}):ConversationTurn => ({message,reply:'**Re** '+message,modelUsed:'claude',onDevice:false,context:[],files:[],createdAt:'',...extra})
const data = {settings:{...DEFAULT_SOLUM_SETTINGS,privacy:{...DEFAULT_SOLUM_SETTINGS.privacy,homeWebSearch:false}},workspaceDir:'/w',models:[{id:'claude',name:'Claude',kind:'cli',available:true,note:''}],evaluatedDashboards:[],savedViews: [], records:[]} as unknown as Bootstrap
const policy=(local=false,web=false)=>({...data,settings:{...data.settings,privacy:{...data.settings.privacy,homeLocalOnly:local,homeWebSearch:web}}})
const privateNote=()=>screen.getByText(/^This Home chat stays on this computer/ )
const props = {data,refresh:vi.fn(async()=>{}),visible:true,picked:'',defaultModel:'claude'}
const click = (name:string) => act(async()=>{ fireEvent.click(screen.getByRole('button',{name})) })

describe('Chats',()=>{
  it('renders logical Home memory sources directly, with historical status and no file links',async()=>{
    const source={system:'memory-forest' as const,instance:'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee',path:'04-stm/fixture.md',title:'<Fixture source>',line:7}
    const memoryContext={revision:'1',sources:[source]}
    vi.spyOn(api,'conversations').mockResolvedValue({conversations:[chat('a')]})
    vi.spyOn(api,'conversation').mockResolvedValue({conversation:chat('a'),turns:[turn('Question',{memoryContext})]})
    const current={...data,memoryStatuses:[{kind:'memory-forest' as const,rootDir:'/synthetic',fileCount:1,pendingProposals:0,currentRevision:'1',instance:source.instance}]}
    const page=render(<HomeView {...props} data={current} selectModel={vi.fn()}/>)
    await click('Chats');fireEvent.click(await screen.findByRole('button',{name:/^Chat a/}))
    expect(await screen.findByText('<Fixture source>')).toBeTruthy()
    expect(screen.getByText(/04-stm\/fixture.md · Line 7/)).toBeTruthy()
    expect(screen.getByText(/Memory sources supplied/)).toBeTruthy()
    expect(screen.queryByText('Historical source (live revision not confirmed)')).toBeNull()
    expect(page.container.querySelector('a[href*="fixture.md"]')).toBeNull()
    page.rerender(<HomeView {...props} data={{...current,memoryStatuses:[{...current.memoryStatuses[0]!,currentRevision:'2'}]}} selectModel={vi.fn()}/>)
    expect(screen.getByText('Historical source (live revision not confirmed)')).toBeTruthy()
  })

  it('shows an imported chat as it was, without empty messages, and says what goes along',async()=>{
    vi.spyOn(api,'conversations').mockResolvedValue({conversations:[chat('a',{importedFrom:'chatgpt'})]})
    vi.spyOn(api,'conversation').mockResolvedValue({conversation:chat('a',{importedFrom:'chatgpt'}),turns:[
      turn('',{reply:'Welcome',modelUsed:'ChatGPT (gpt-5)',imported:true}),turn('Look',{reply:'',modelUsed:'ChatGPT',files:[{id:'',name:'heron.png'}],imported:true})]})
    const {container} = render(<HomeView {...props} selectModel={vi.fn()}/>)
    await click('Chats'); fireEvent.click(await screen.findByRole('button',{name:/^Chat a/}))
    expect(await screen.findByText('Welcome')).toBeTruthy(); expect(screen.getByText('ChatGPT (gpt-5)')).toBeTruthy(); expect(screen.getByText('heron.png')).toBeTruthy()
    expect([container.querySelectorAll('.message-user').length,container.querySelectorAll('.message-assistant').length]).toEqual([1,1])
    expect(screen.getByText(/^Imported from ChatGPT\./)).toBeTruthy()
  })
  it('opens an earlier chat with its model and switch, and goes on in it',async()=>{
    const list = vi.spyOn(api,'conversations').mockResolvedValue({conversations:[chat('a',{modelId:'claude',onDevice:true})]})
    vi.spyOn(api,'conversation').mockResolvedValue({conversation:chat('a',{modelId:'claude',onDevice:true}),turns:[turn('Private',{onDevice:true,files:[{id:'f',name:'a.txt'}]})]})
    const send = vi.spyOn(api,'chat').mockResolvedValue({reply:'Again',modelUsed:'claude',contextSnippets:[],conversation:chat('a')})
    const selectModel = vi.fn()
    render(<HomeView {...props} selectModel={selectModel}/>)
    await click('Chats')
    fireEvent.click(await screen.findByRole('button',{name:/^Chat a/}))
    expect(await screen.findByText('Re')).toBeTruthy()
    expect(screen.getByText('a.txt')).toBeTruthy()
    expect(selectModel).toHaveBeenLastCalledWith('claude')
    privateNote()
    expect(screen.getByText('Earlier messages of this chat go along with yours.')).toBeTruthy()
    fireEvent.change(screen.getByRole('textbox',{name:'Message Solum'}),{target:{value:'More'}})
    await click('Send message')
    expect(send).toHaveBeenCalledExactlyOnceWith('More','auto',[],true,'a')
    await click('New chat')
    expect(screen.queryByText('Again')).toBeNull()
    fireEvent.change(screen.getByRole('textbox',{name:'Message Solum'}),{target:{value:'Fresh'}})
    await click('Send message')
    expect(send).toHaveBeenLastCalledWith('Fresh',undefined,[],false,undefined)
    expect(list).toHaveBeenCalled()
  })

  it('automatically searches with supported models by default, disabled by settings or local-only',async()=>{
    const web = {searched:['heron flight'],pages:[{number:1,cited:true,title:'Birds',url:'https://birds.example/heron'}]}
    const send = vi.spyOn(api,'chat').mockResolvedValue({reply:'Far [1]',modelUsed:'claude',contextSnippets:[],conversation:chat('new'),web})
    const page = render(<HomeView {...props} data={policy(false,true)} selectModel={vi.fn()}/>)
    const write = async(text:string) => { fireEvent.change(screen.getByRole('textbox',{name:'Message Solum'}),{target:{value:text}}); await click('Send message') }
    for(const name of ['Only on this computer','Look it up on the web','Use my tools']) expect(screen.queryByRole('checkbox',{name})).toBeNull()
    screen.getByText(/^Claude searches the web with what you write in this chat/)
    await write('How far?')
    expect(send).toHaveBeenLastCalledWith('How far?',undefined,[],false,undefined,'claude')
    expect(screen.getByRole('link',{name:'Birds'}).getAttribute('href')).toBe('https://birds.example/heron')
    page.rerender(<HomeView {...props} data={policy(false,false)} selectModel={vi.fn()}/>)
    await write('No web');expect(send).toHaveBeenLastCalledWith('No web',undefined,[],false,'new')
    page.rerender(<HomeView {...props} data={policy(false,true)} picked="auto" selectModel={vi.fn()}/>)
    await write('Auto');expect(send).toHaveBeenLastCalledWith('Auto','auto',[],false,'new')
    page.rerender(<HomeView {...props} data={policy(true,true)} selectModel={vi.fn()}/>)
    privateNote();await write('Private');expect(send).toHaveBeenLastCalledWith('Private','auto',[],true,'new')
  })
  it('goes by the newest wish when a chat opens slowly',async()=>{
    vi.spyOn(api,'conversations').mockResolvedValue({conversations:[chat('a'),chat('b')]})
    const waiting:Record<string,()=>void> = {}
    vi.spyOn(api,'conversation').mockImplementation(id=>new Promise((resolve,reject)=>{
      waiting[id] = ()=>id==='gone'?reject(new Error('Gone')):resolve({conversation:chat(id,{modelId:'claude'}),turns:[turn('From '+id,{reply:'ok'})]})
    }))
    const send = vi.spyOn(api,'chat').mockResolvedValue({reply:'Answer',modelUsed:'claude',contextSnippets:[],conversation:chat('new')})
    const selectModel = vi.fn()
    const view=render(<HomeView {...props} data={policy(true)} selectModel={selectModel}/>)
    const box = () => screen.getByRole('textbox',{name:'Message Solum'}) as HTMLTextAreaElement
    const pick = async(id:string) => { const row = await screen.findByRole('button',{name:new RegExp('^Chat '+id)}); await act(async()=>{ fireEvent.click(row) }) }
    fireEvent.change(box(),{target:{value:'My draft'}})
    view.rerender(<HomeView {...props} data={policy(false)} selectModel={selectModel}/>)
    await click('Chats'); await pick('a')
    // Nothing goes out while it is not clear which chat it belongs to.
    expect((screen.getByRole('button',{name:'Send message'}) as HTMLButtonElement).disabled).toBe(true)
    fireEvent.keyDown(box(),{key:'Enter'}); expect(send).not.toHaveBeenCalled()
    await click('New chat'); selectModel.mockClear()
    await act(async()=>waiting.a!())
    expect(screen.queryByText('From a')).toBeNull()
    expect(selectModel).not.toHaveBeenCalled()
    expect(box().value).toBe('My draft');privateNote()
    // The first of two arrives last, with the list closed and opened in between.
    await pick('a'); await pick('b'); await click('Close'); await click('Chats')
    await act(async()=>waiting.b!()); await act(async()=>waiting.a!())
    expect(screen.getByText('From b')).toBeTruthy()
    expect(screen.queryByText('From a')).toBeNull()
    // The draft was meant for this computer, so it stays that way in a chat that was not.
    expect(box().value).toBe('My draft');privateNote()
    await click('Send message')
    expect(send).toHaveBeenCalledExactlyOnceWith('My draft','auto',[],true,'b')
  })

  it('keeps a file that was attached for this computer only while a chat opened',async()=>{
    vi.spyOn(api,'conversations').mockResolvedValue({conversations:[chat('a')]})
    let opened = ()=>{}, stored = ()=>{}
    vi.spyOn(api,'conversation').mockImplementation(()=>new Promise(resolve=>{ opened = ()=>resolve({conversation:chat('a'),turns:[turn('Hello',{reply:'ok'})]}) }))
    vi.spyOn(api,'upload').mockImplementation(()=>new Promise(resolve=>{ stored = ()=>resolve({attachment:{id:'f',name:'private.txt',mimeType:'text/plain',sizeBytes:1,relativePath:'x',kind:'file',uploadedAt:''}}) }))
    const send = vi.spyOn(api,'chat').mockResolvedValue({reply:'Answer',modelUsed:'claude',contextSnippets:[],conversation:chat('a')})
    const {container} = render(<HomeView {...props} data={policy(true)} selectModel={vi.fn()}/>)
    const attach = () => fireEvent.change(container.querySelector('input[type=file]')!,{target:{files:[new File(['x'],'private.txt')]}})
    const pick = async() => { const row = await screen.findByRole('button',{name:/^Chat a/}); await act(async()=>{ fireEvent.click(row) }) }
    await click('Chats')
    // Once the file is there before the chat, once it is still on its way.
    await pick(); expect((screen.getByRole('button',{name:'Send message'}) as HTMLButtonElement).disabled).toBe(true)
    attach(); await vi.waitFor(()=>expect(api.upload).toHaveBeenCalledTimes(1)); await act(async()=>stored()); await screen.findByText('private.txt')
    await act(async()=>opened())
    privateNote()
    await click('Remove private.txt'); await pick(); attach(); await vi.waitFor(()=>expect(api.upload).toHaveBeenCalledTimes(2))
    await act(async()=>opened())
    privateNote()
    await act(async()=>stored()); await screen.findByText('private.txt')
    fireEvent.change(screen.getByRole('textbox',{name:'Message Solum'}),{target:{value:'Read it'}}); await click('Send message')
    expect(send).toHaveBeenCalledExactlyOnceWith('Read it','auto',['f'],true,'a')
  })

  it('says so when a chat cannot be opened, and that Solum Local sees one message only',async()=>{
    vi.spyOn(api,'conversations').mockResolvedValue({conversations:[chat('a')]})
    const get = vi.spyOn(api,'conversation').mockRejectedValueOnce(new Error('Chat not found.')).mockResolvedValue({conversation:chat('a'),turns:[turn('Hello',{reply:'ok'})]})
    const {rerender} = render(<HomeView {...props} selectModel={vi.fn()}/>)
    await click('Chats'); fireEvent.click(await screen.findByRole('button',{name:/^Chat a/}))
    expect((await screen.findByRole('alert')).textContent).toBe('Chat not found.')
    fireEvent.click(screen.getByRole('button',{name:/^Chat a/}))
    await screen.findByText('Hello')
    expect(get).toHaveBeenCalledTimes(2); expect(screen.queryByRole('alert')).toBeNull()
    rerender(<HomeView {...props} defaultModel="solum-local" selectModel={vi.fn()}/>)
    expect(screen.getByText('Solum Local looks only at your message, not at the chat before it.')).toBeTruthy()
  })

  it('searches, pins, renames, and deletes only after a second step',async()=>{
    const list = vi.spyOn(api,'conversations').mockResolvedValue({conversations:[chat('a'),chat('b',{pinned:true})]})
    const update = vi.spyOn(api,'updateConversation').mockImplementation(async(id,patch)=>({conversation:chat(id,patch)}))
    const remove = vi.spyOn(api,'deleteConversation').mockResolvedValue({deleted:true})
    vi.spyOn(api,'conversation').mockResolvedValue({conversation:chat('a'),turns:[turn('Hello',{reply:'Hi'})]})
    render(<HomeView {...props} selectModel={vi.fn()}/>)
    await click('Chats')
    const panel = screen.getByRole('complementary',{name:'Chats'})
    fireEvent.click(await within(panel).findByRole('button',{name:/^Chat a/}))
    await screen.findByText('Hello')
    await click('Pin Chat a'); expect(update).toHaveBeenLastCalledWith('a',{pinned:true})
    await click('Unpin Chat b'); expect(update).toHaveBeenLastCalledWith('b',{pinned:false})
    await click('Rename Chat a')
    fireEvent.change(screen.getByRole('textbox',{name:'Name of the chat'}),{target:{value:' New name '}})
    await click('Save'); expect(update).toHaveBeenLastCalledWith('a',{title:'New name'})
    expect(screen.getByRole('heading',{name:'New name'})).toBeTruthy()
    fireEvent.change(within(panel).getByRole('searchbox'),{target:{value:'hel'}})
    await waitFor(()=>expect(list).toHaveBeenLastCalledWith('hel',expect.anything()))
    await click('Delete Chat a'); expect(remove).not.toHaveBeenCalled()
    await click('Cancel'); expect(remove).not.toHaveBeenCalled()
    await click('Delete Chat b'); await click('Delete')
    expect(screen.getByText('Hello')).toBeTruthy()
    await click('Delete Chat a'); await click('Delete')
    expect(remove.mock.calls).toEqual([['b'],['a']])
    // The open chat is gone, so a new one begins.
    expect(screen.queryByText('Hello')).toBeNull()
  })

  it('keeps an unsent draft after the app closes, one for each workspace, and clears it when sent',async()=>{
    window.history.replaceState({},'','/')
    const withKey=(workspaceKey:string)=>({...data,workspaceKey} as unknown as Bootstrap)
    const box=()=>screen.getByRole('textbox',{name:'Message Solum'}) as HTMLTextAreaElement
    const first=render(<HomeView {...props} data={withKey('ws-a')} selectModel={vi.fn()}/>)
    fireEvent.change(box(),{target:{value:'Unsent thought'}})
    first.unmount()
    render(<HomeView {...props} data={withKey('ws-a')} selectModel={vi.fn()}/>)
    expect(box().value).toBe('Unsent thought')
    // Another workspace does not see it.
    cleanup(); render(<HomeView {...props} data={withKey('ws-b')} selectModel={vi.fn()}/>)
    expect(box().value).toBe('')
    fireEvent.change(box(),{target:{value:'B draft'}})
    cleanup()
    // Even without a remount, switching workspace drops the old text before the other one's draft comes in.
    const {rerender}=render(<HomeView {...props} data={withKey('ws-a')} selectModel={vi.fn()}/>)
    expect(box().value).toBe('Unsent thought')
    rerender(<HomeView {...props} data={withKey('ws-b')} selectModel={vi.fn()}/>)
    await waitFor(()=>expect(box().value).toBe('B draft'))
    // Sending clears the saved draft.
    vi.spyOn(api,'chat').mockResolvedValue({reply:'ok',modelUsed:'claude',contextSnippets:[],conversation:chat('c')})
    cleanup(); render(<HomeView {...props} data={withKey('ws-a')} selectModel={vi.fn()}/>)
    expect(box().value).toBe('Unsent thought')
    await click('Send message')
    expect(window.localStorage.getItem('solum.chat-draft.ws-a')).toBeNull()
    cleanup(); render(<HomeView {...props} data={withKey('ws-a')} selectModel={vi.fn()}/>)
    expect(box().value).toBe('')
  })

  it('persists local-only draft intent even when Settings is off at the next launch',async()=>{
    const privateData={...policy(true),workspaceKey:'private-fixture'}
    const publicData={...policy(false,true),workspaceKey:'private-fixture'}
    const view=render(<HomeView {...props} data={privateData} selectModel={vi.fn()}/>)
    fireEvent.change(screen.getByRole('textbox',{name:'Message Solum'}),{target:{value:'Private draft fixture'}})
    view.unmount()
    const send=vi.spyOn(api,'chat').mockResolvedValue({reply:'Only here',modelUsed:'solum-local',contextSnippets:[],conversation:chat('new',{onDevice:true})})
    render(<HomeView {...props} data={publicData} selectModel={vi.fn()}/>)
    privateNote();await click('Send message')
    expect(send).toHaveBeenCalledExactlyOnceWith('Private draft fixture','auto',[],true,undefined)
  })

  it('keeps the draft saved while a message is on its way, so a stop before delivery does not lose it',async()=>{
    window.history.replaceState({},'','/')
    const withKey=(workspaceKey:string)=>({...data,workspaceKey} as unknown as Bootstrap)
    const box=()=>screen.getByRole('textbox',{name:'Message Solum'}) as HTMLTextAreaElement
    let finish!: (value: Awaited<ReturnType<typeof api.chat>>) => void
    vi.spyOn(api,'chat').mockImplementation(()=>new Promise(resolve=>{ finish=resolve }))
    const view=render(<HomeView {...props} data={withKey('ws-in-flight')} selectModel={vi.fn()}/>)
    fireEvent.change(box(),{target:{value:'Not delivered yet'}})
    await click('Send message')
    // The field is empty and the model is waiting, but the saved draft is still there.
    expect(box().value).toBe('')
    expect(window.localStorage.getItem('solum.chat-draft.ws-in-flight')).toBe('Not delivered yet')
    // A stop here leaves nothing delivered; opening again brings the text back.
    view.unmount()
    render(<HomeView {...props} data={withKey('ws-in-flight')} selectModel={vi.fn()}/>)
    expect(box().value).toBe('Not delivered yet')
    await act(async()=>finish({reply:'ok',modelUsed:'claude',contextSnippets:[],conversation:chat('c')}))
    cleanup()
  })

  describe('that wait for a connection',()=>{
    const waits = (id:number,extra:Partial<QueuedMessage>={}):QueuedMessage => ({id,message:'Hello '+id,chosen:'claude',web:false,files:[],state:'waiting',createdAt:'',...extra})
    const box = () => screen.getByRole('textbox',{name:'Message Solum'}) as HTMLTextAreaElement
    const write = async(text:string) => { fireEvent.change(box(),{target:{value:text}}); await click('Send message') }
    afterEach(()=>{ vi.useRealTimers() })

    it('are shown as waiting, and as answered when they are, without the user asking',async()=>{
      vi.useFakeTimers()
      vi.spyOn(api,'chat').mockResolvedValue({queued:waits(1),conversation:chat('a')})
      const look = vi.spyOn(api,'conversation').mockResolvedValue({conversation:chat('a'),turns:[],queue:[waits(1,{state:'sending',web:true})]})
      render(<HomeView {...props} selectModel={vi.fn()}/>)
      await write('Hello 1')
      expect([screen.getByText('Hello 1').className,box().value]).toEqual(['message-user',''])
      expect(screen.getAllByText('Hello 1')).toHaveLength(1)
      screen.getByText('Waits until Claude can be reached. Solum sends it then.')
      const wait = () => act(async()=>{ await vi.advanceTimersByTimeAsync(3000) })
      await wait(); screen.getByText(/^On its way to Claude…/); expect(screen.getAllByText(/Look it up on the web/)).toHaveLength(1)
      look.mockResolvedValue({conversation:chat('a',{updatedAt:'2026-12-02T00:00:00Z'}),turns:[turn('Hello 1',{reply:'There you are',routing:{task:'chat',reason:'Chosen by you. It waited until the service could be reached, as you chose in Settings.',skipped:[]}})],queue:[]})
      await wait(); screen.getByText('There you are'); screen.getByText(/It waited until the service could be reached/)
      expect(screen.queryByRole('button',{name:'Cancel'})).toBeNull()
      // Nothing waits, so nothing is asked for any more.
      const asked = look.mock.calls.length; await wait(); await wait(); expect(look).toHaveBeenCalledTimes(asked)
    })

    it('go back in front of what is in the field, with their files, and say when they may have arrived',async()=>{
      vi.spyOn(api,'conversations').mockResolvedValue({conversations:[chat('a',{unsent:true})]})
      const held = waits(2,{state:'held',reason:{key:'An earlier message of this chat was not sent, so Solum did not send this one either.'}})
      vi.spyOn(api,'conversation').mockResolvedValue({conversation:chat('a'),turns:[turn('Before')],queue:[waits(1),held,waits(3,{state:'held',reason:'Claude broke'})]})
      const file = {id:'f',name:'a.txt',kind:'file'} as AttachmentMeta
      const back = vi.spyOn(api,'takeBack').mockImplementation(async id=>({message:'Hello '+id,files:id===1?[file]:[],late:id===2,conversation:chat('a')}))
      render(<HomeView {...props} selectModel={vi.fn()}/>)
      await click('Chats'); expect((await screen.findByRole('button',{name:/^Chat a/})).textContent).toContain('Has a message that was not sent')
      await act(async()=>{ fireEvent.click(screen.getByRole('button',{name:/^Chat a/})) })
      screen.getByText('Not sent: Claude broke'); screen.getByText('Not sent: '+(held.reason as {key:string}).key)
      fireEvent.change(box(),{target:{value:'My draft'}})
      await click('Cancel')
      expect([back.mock.calls,box().value]).toEqual([[[1]],'Hello 1\n\nMy draft'])
      expect(screen.getByRole('button',{name:'Remove a.txt'})).toBeTruthy(); expect(screen.queryByRole('alert')).toBeNull()
      await act(async()=>{ fireEvent.click(screen.getAllByRole('button',{name:'Take back'})[0]!) })
      expect(box().value).toBe('Hello 2\n\nHello 1\n\nMy draft')
      expect(screen.getByRole('alert').textContent).toContain('may have arrived already')
      // Taken back in another window.
      back.mockRejectedValue(new Error('This message does not wait any more.'))
      await click('Take back'); expect(screen.getByRole('alert').textContent).toBe('This message does not wait any more.')
      expect(box().value).toBe('Hello 2\n\nHello 1\n\nMy draft')
    })

    it('are kept back when the chat is switched to this computer',async()=>{
      vi.spyOn(api,'chat').mockResolvedValue({queued:waits(1),conversation:chat('a')})
      const hold = vi.spyOn(api,'holdChat').mockResolvedValue({queue:[waits(1,{state:'held',reason:'Kept here'})]})
      const view=render(<HomeView {...props} selectModel={vi.fn()}/>)
      await write('Hello 1'); view.rerender(<HomeView {...props} data={policy(true)} selectModel={vi.fn()}/>)
      await screen.findByText('Not sent: Kept here')
      expect(hold.mock.calls).toEqual([['a']]); screen.getByText('Not sent: Kept here')
      view.rerender(<HomeView {...props} data={policy(false)} selectModel={vi.fn()}/>); view.rerender(<HomeView {...props} data={policy(true)} selectModel={vi.fn()}/>); expect(hold).toHaveBeenCalledTimes(1)
      await click('New chat'); expect(screen.queryByText('Hello 1')).toBeNull()
    })
  })
})
