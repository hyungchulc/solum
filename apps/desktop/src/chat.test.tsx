// @vitest-environment jsdom
import { act, cleanup, createEvent, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { api, type Bootstrap, type OneDbRecord, type Rated, type SavedEvalCase } from './api'
import { NO_AI_TEXTS } from '../../../packages/core/src/models/noAi'
import { DEFAULT_SOLUM_SETTINGS } from '../../../packages/core/src/settings/settings'
import { HomeView } from './components/HomeView'
import { Markdown, parseMarkdown } from './components/Markdown'
import { changeProse } from '../../../packages/core/src/markdown'
import { homeConversationFixture, homeTurnFixture, homeSnapshot, mockHome, type HomeSnapshot } from './homeTestFixture'
import { ContextMenuLayer, installContextMenu } from './contextMenu'
import { chooseIn, chosenIn, menuButton } from './menuTestFixture'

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
  it('hides HTML comments in previews without changing code, HTML safety or checklist source lines',()=>{
    const source = '# Index\n\n<!-- solum:pages -->\n- [ ] first\n<!-- private\n# hidden heading\n[hidden](https://example.test/private)\n-->\n- [x] second\n<!-- /solum:pages -->\n\nBefore <!-- hidden `code` -->after\n\n`<!-- inline literal -->`\n\n```html\n<!-- fenced literal -->\n```\n\n> ```html\n> <!-- quoted literal -->\n> ```\n\n\\<!-- escaped opener --> <img src=x onerror=alert(1)>'
    const ticks=vi.fn(),view=render(<Markdown text={source} note={{records:[],tick:ticks}}/>).container.querySelector('.markdown')!
    expect(view.textContent).not.toMatch(/solum:pages|private|hidden heading|hidden `code`/)
    expect(view.textContent).toContain('Before after')
    expect(view.textContent).toContain('<!-- escaped opener -->')
    expect(view.textContent).toContain('<img src=x onerror=alert(1)>')
    expect(view.querySelector('a,img,script')).toBeNull()
    expect([...view.querySelectorAll('code')].map(node=>node.textContent)).toEqual(['<!-- inline literal -->','<!-- fenced literal -->','<!-- quoted literal -->'])
    const boxes=within(view as HTMLElement).getAllByRole('checkbox')
    fireEvent.click(boxes[0]!);fireEvent.click(boxes[1]!)
    expect(ticks.mock.calls).toEqual([[source.split('\n').indexOf('- [ ] first'),true],[source.split('\n').indexOf('- [x] second'),false]])
  })
  it('does not let a fence printed inside a comment hide subsequent real Markdown',()=>{
    const view=show('<!--\n```html\n-->\n\nVisible\n\n<!-- another -->\n\n```html\n<!-- real code -->\n```')
    expect(view.textContent).toContain('Visible')
    expect(view.textContent).not.toContain('another')
    expect(view.querySelector('code')?.textContent).toBe('<!-- real code -->')
    cleanup()
    expect(show('text <!-- unfinished').textContent).toBe('text <!-- unfinished')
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

const chat=homeConversationFixture,turn=homeTurnFixture
const data = {settings:{...DEFAULT_SOLUM_SETTINGS,privacy:{...DEFAULT_SOLUM_SETTINGS.privacy,homeWebSearch:false}},workspaceDir:'/w',workspaceKey:'key',models:[{id:'claude',name:'Claude',kind:'cli',available:true,note:''},{id:'quota',name:'Quota',kind:'builtin',available:true,note:'',takes:'claude'},{id:'auto',name:'Solum chooses',kind:'builtin',available:true,note:''}],evaluatedDashboards:[],savedViews: [], records:[]} as unknown as Bootstrap
const policy=(local=false,web=false)=>({...data,settings:{...data.settings,privacy:{...data.settings.privacy,homeLocalOnly:local,homeWebSearch:web}}})
const props={data,refresh:vi.fn(async()=>{}),visible:true,picked:'',defaultModel:'claude'}
const box=()=>screen.getByRole('textbox',{name:'Message Solum'}) as HTMLTextAreaElement
const sendButton=()=>screen.getByRole('button',{name:'Send message'}) as HTMLButtonElement
const click=(name:string)=>act(async()=>{fireEvent.click(screen.getByRole('button',{name}))})
const ready=()=>waitFor(()=>expect(menuButton('Provider').disabled).toBe(false))
const write=async(text:string)=>{await ready();fireEvent.change(box(),{target:{value:text}});await waitFor(()=>expect(sendButton().disabled).toBe(false));await click('Send message')}
const privateNote=()=>screen.getByText(/^This Home chat stays on this computer/)

describe('Canonical Home conversation',()=>{
  it('keeps Home memory sources in compact details, says what became of them, and has no file links',async()=>{
    const page_=vi.spyOn(api,'memoryPage').mockResolvedValue({content:'# Fixture'+'\n'.repeat(7)+'moved up fixture line'} as Awaited<ReturnType<typeof api.memoryPage>>),opened=vi.fn()
    const source={system:'memory-forest' as const,instance:'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee',path:'04-stm/fixture.md',title:'<Fixture source>',line:7}
    mockHome('key',{conversation:chat('a'),turns:[turn('Question',{context:['[M1] <Fixture source> (memory)\nmoved up fixture line'],memoryContext:{revision:'1',sources:[source]}})]})
    const page=render(<HomeView {...props} selectModel={vi.fn()} openSource={{open:opened}}/>)
    expect(await screen.findByText(/Answer details · Sources \(1\)/)).toBeTruthy()
    const details=page.container.querySelector<HTMLDetailsElement>('.chat-answer-details')!;expect(details.open).toBe(false);fireEvent.click(details.querySelector('summary')!)
    expect(screen.getByText('[M1] <Fixture source>')).toBeTruthy()
    // The line has moved since, and the way to it goes there.
    expect(await screen.findByText(/04-stm\/fixture.md · Line 8/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button',{name:'Open the page'}));expect(opened).toHaveBeenCalledWith({kind:'memory',instance:source.instance,path:source.path,line:8})
    expect(screen.getByText('From your memory (1)')).toBeTruthy()
    expect(screen.queryByText('Solum could not check whether it has changed since.')).toBeNull()
    expect(page.container.querySelector('a[href*="fixture.md"]')).toBeNull()
    const again=async()=>{act(()=>{details.open=false;fireEvent(details,new Event('toggle'))});act(()=>{details.open=true;fireEvent(details,new Event('toggle'))})}
    page_.mockResolvedValue({content:'# Fixture\n\nSomething else'} as Awaited<ReturnType<typeof api.memoryPage>>);await again()
    expect(await screen.findByText('What this line said is no longer on the page.')).toBeTruthy()
    page_.mockRejectedValue(Object.assign(new Error('Another memory'),{status:409}));await again()
    expect(await screen.findByText('Solum could not check whether it has changed since.')).toBeTruthy()
    page_.mockRejectedValue(Object.assign(new Error('Not found'),{status:404}));await again()
    expect(await screen.findByText('Deleted since this answer.')).toBeTruthy();expect(screen.queryByRole('button',{name:'Open the page'})).toBeNull()
  })

  it('shows actual read-tool record receipts in the same history, not a separate local search interface',async()=>{
    const at='2026-12-01T00:00:00Z'
    const record:OneDbRecord={id:'fixture-record',type:'note',title:'Fixture ledger',body:'Invented text',status:'inbox',priority:'medium',tags:[],properties:{},attachments:[],provenance:'user_direct',createdAt:at,updatedAt:at}
    mockHome('key',{conversation:chat('a'),turns:[turn('Find the ledger',{reply:'Fixture answer [R1]',recordContext:{sources:[{recordId:record.id,type:record.type,title:record.title,at,updatedAt:at,cited:true}]}})]})
    const look=vi.spyOn(api,'recordsOf').mockResolvedValue({records:[record]}),opened=vi.fn(), page=render(<HomeView {...props} selectModel={vi.fn()} openSource={{open:opened}}/>)
    const citation=await screen.findByRole('button',{name:'[R1]'}),details=page.container.querySelector<HTMLDetailsElement>('.chat-answer-details')!
    expect(details.open).toBe(false);fireEvent.click(citation);expect(details.open).toBe(true);expect(document.activeElement?.getAttribute('data-chat-citation')).toBe('[R1]')
    expect(screen.getByText('[R1] Fixture ledger')).toBeTruthy();fireEvent.click(screen.getByRole('button',{name:'Open the record'}));expect(opened).toHaveBeenCalledWith({kind:'record',id:record.id})
    await waitFor(()=>expect(look).toHaveBeenCalledWith([record.id]))
    expect(screen.getByText('From your records (1)')).toBeTruthy();expect(screen.getByText(/Cited by the model/)).toBeTruthy()
    expect(screen.queryByText('Solum could not check whether it has changed since.')).toBeNull()
    expect(screen.queryByRole('searchbox',{name:'Search records and memory'})).toBeNull()
    const again=()=>{act(()=>{details.open=false;fireEvent(details,new Event('toggle'))});act(()=>{details.open=true;fireEvent(details,new Event('toggle'))})}
    // What it says now can still be read, and it is said that this is not what the answer had.
    look.mockResolvedValue({records:[{...record,updatedAt:'2026-12-02T00:00:00Z'}]});again()
    expect(await screen.findByText('Changed since this answer.')).toBeTruthy();expect(screen.getByRole('button',{name:'Open the record'})).toBeTruthy()
    look.mockResolvedValue({records:[]});again()
    expect(await screen.findByText('Deleted since this answer.')).toBeTruthy();expect(screen.queryByRole('button',{name:'Open the record'})).toBeNull()
  })

  it('shows the results of a Task as an answer of their own, without an empty message before them',async()=>{
    mockHome('key',{conversation:chat('a'),turns:[turn('Compare both',{reply:'Proposed'}),turn('',{reply:'Both results together'})]})
    const {container}=render(<HomeView {...props} selectModel={vi.fn()}/>)
    await screen.findByText('Both results together')
    expect([...container.querySelectorAll('.message-user')].map(message=>message.textContent)).toEqual(['Compare both'])
  })

  it('opens the one existing history automatically, retains each turn and has no new-chat chooser',async()=>{
    const daemon=mockHome('key',{conversation:chat('a'),turns:[turn('Earlier',{reply:'Earlier answer',files:[{id:'f',name:'a.txt'}]})]})
    const list=vi.spyOn(api,'conversations'),old=vi.spyOn(api,'conversation'),remove=vi.spyOn(api,'deleteConversation')
    const view=render(<HomeView {...props} selectModel={vi.fn()}/>)
    expect(await screen.findByText('Earlier answer')).toBeTruthy();expect(screen.getByText('a.txt')).toBeTruthy()
    for(const name of ['Chats','New chat','Search chats']) expect(screen.queryByRole('button',{name})).toBeNull()
    await write('More');await waitFor(()=>expect(daemon.ask).toHaveBeenCalledTimes(1))
    expect(daemon.ask).toHaveBeenLastCalledWith(expect.objectContaining({message:'More',attachmentIds:[],expectedRevision:expect.any(Number)}))
    await screen.findByText('Answer');expect(screen.getByText('Earlier answer')).toBeTruthy()
    view.unmount();render(<HomeView {...props} selectModel={vi.fn()}/>)
    await screen.findByText('Earlier answer');expect(screen.getAllByText('More')).toHaveLength(1)
    expect(daemon.read().conversation?.id).toBe('a');expect(daemon.ask).toHaveBeenCalledTimes(1)
    expect(list).not.toHaveBeenCalled();expect(old).not.toHaveBeenCalled();expect(remove).not.toHaveBeenCalled()
  })

  it('puts the last question back with its files and privacy, and sends it only when the user does',async()=>{
    const file={id:'f',name:'a.txt',mimeType:'text/plain',sizeBytes:1,relativePath:'x',kind:'file' as const,uploadedAt:''}
    const daemon=mockHome('key',{conversation:chat('a'),turns:[turn('First'),turn('Second',{onDevice:true,files:[{id:'f',name:'a.txt'}]})]})
    daemon.attachments.set('f',file)
    render(<HomeView {...props} selectModel={vi.fn()}/>);await ready()
    const again=screen.getAllByRole('button',{name:'Ask again'})
    expect(again).toHaveLength(1)
    fireEvent.click(again[0]!)
    await waitFor(()=>expect(daemon.read().draft).toMatchObject({value:'Second',attachmentIds:['f'],onDevice:true}))
    expect(document.activeElement).toBe(box())
    expect(daemon.ask).not.toHaveBeenCalled()
    // Words that are being written are never replaced.
    expect(screen.queryByRole('button',{name:'Ask again'})).toBeNull()
  })
  it('follows the end of the chat, but stays where the user reads until they ask something',async()=>{
    const daemon=mockHome('key',{conversation:chat('a'),turns:[turn('First')]})
    render(<HomeView {...props} selectModel={vi.fn()}/>);await ready()
    const log=screen.getByRole('log')
    let height=1000
    Object.defineProperties(log,{scrollHeight:{get:()=>height},clientHeight:{get:()=>400}})
    const come=async(at:string,extra:Partial<HomeSnapshot>={})=>{daemon.set({conversation:chat('a',{updatedAt:at}),turns:[...daemon.read().turns,turn('More '+at)],...extra});await screen.findByText('More '+at,{selector:'.message-user'},{timeout:3000})}
    log.scrollTop=600;fireEvent.scroll(log)
    height=1500;await come('2026-12-02')
    expect(log.scrollTop).toBe(1500)
    log.scrollTop=100;fireEvent.scroll(log)
    height=2000;await come('2026-12-03')
    expect(log.scrollTop).toBe(100)
    daemon.set({active:{id:'mine',message:'Asked now',onDevice:false,phase:'running',startedAt:'2026-12-04'}})
    await screen.findByText('Asked now',undefined,{timeout:3000})
    expect(log.scrollTop).toBe(2000)
  })
  it('automatically searches with supported models by default, disabled by settings or local-only',async()=>{
    const web={searched:['heron flight'],pages:[{number:1,cited:true,title:'Birds',url:'https://birds.example/heron'}]}
    const daemon=mockHome()
    daemon.ask.mockImplementationOnce(async req=>daemon.accept(req,{reply:'Far [1]',web}))
    const page=render(<HomeView {...props} data={policy(false,true)} selectModel={vi.fn()}/>)
    for(const name of ['Only on this computer','Look it up on the web','Use my tools']) expect(screen.queryByRole('checkbox',{name})).toBeNull()
    await write('How far?');expect(daemon.ask).toHaveBeenLastCalledWith(expect.objectContaining({message:'How far?',onDevice:false,web:'claude'}))
    expect((await screen.findByRole('link',{name:'Birds'})).getAttribute('href')).toBe('https://birds.example/heron')
    page.rerender(<HomeView {...props} data={policy(false,false)} selectModel={vi.fn()}/>)
    await write('No web');expect(daemon.ask.mock.lastCall![0].web).toBeUndefined()
    page.rerender(<HomeView {...props} data={policy(false,true)} selectModel={vi.fn()}/>)
    chooseIn('Provider','Quota')
    await write('By quota');expect(daemon.ask.mock.lastCall![0]).toMatchObject({message:'By quota',modelId:'quota'});expect(daemon.ask.mock.lastCall![0].web).toBeUndefined()
    page.rerender(<HomeView {...props} data={policy(true,true)} selectModel={vi.fn()}/>)
    privateNote();await write('Private');expect(daemon.ask.mock.lastCall![0]).toMatchObject({message:'Private',onDevice:true})
    expect(daemon.ask.mock.lastCall![0].web).toBeUndefined();expect(daemon.ask.mock.lastCall![0].tools).toBeUndefined()
  })

  it('does not send while the canonical session is loading or let a late old workspace replace the new one',async()=>{
    const daemon=mockHome('other',{conversation:chat('b'),turns:[turn('Current workspace',{reply:'Current answer'})]})
    let old!: (value:HomeSnapshot)=>void
    daemon.get.mockImplementationOnce(()=>new Promise(resolve=>{old=resolve}))
    const view=render(<HomeView {...props} selectModel={vi.fn()}/>)
    expect(sendButton().disabled).toBe(true)
    fireEvent.click(sendButton());expect(daemon.ask).not.toHaveBeenCalled()
    view.rerender(<HomeView {...props} data={{...data,workspaceKey:'other'}} selectModel={vi.fn()}/>)
    await screen.findByText('Current workspace')
    await act(async()=>old(homeSnapshot('key',{conversation:chat('a'),turns:[turn('Old workspace',{reply:'Old answer'})]})))
    expect(screen.queryByText('Old workspace')).toBeNull();expect(screen.getByText('Current workspace')).toBeTruthy()
  })

  it('keeps the exact private draft and attachment through a local-only setting change, and sends only locally',async()=>{
    const daemon=mockHome()
    const attachment={id:'f',name:'private.txt',mimeType:'text/plain',sizeBytes:1,relativePath:'x',kind:'file' as const,uploadedAt:''}
    daemon.attachments.set(attachment.id,attachment)
    let stored!:()=>void
    vi.spyOn(api,'upload').mockImplementation(()=>new Promise(resolve=>{stored=()=>resolve({attachment})}))
    const {container,rerender}=render(<HomeView {...props} data={policy(true)} selectModel={vi.fn()}/>)
    await ready();fireEvent.change(box(),{target:{value:'Read it'}})
    fireEvent.change(container.querySelector('input[type=file]')!,{target:{files:[new File(['x'],'private.txt')]}})
    await waitFor(()=>expect(api.upload).toHaveBeenCalledOnce())
    rerender(<HomeView {...props} data={policy(false,true)} selectModel={vi.fn()}/>)
    await act(async()=>stored());await screen.findByText('private.txt');privateNote()
    await click('Send message')
    await waitFor(()=>expect(daemon.ask).toHaveBeenCalledTimes(1))
    expect(daemon.ask.mock.lastCall![0]).toMatchObject({message:'Read it',attachmentIds:['f'],onDevice:true})
    expect(daemon.ask.mock.lastCall![0].web).toBeUndefined();expect(daemon.ask.mock.lastCall![0].tools).toBeUndefined()
  })

  it('keeps an attachment-only draft local even when upload finishes after local-only is switched off',async()=>{
    const daemon=mockHome(), attachment={id:'private-file',name:'only-private.txt',mimeType:'text/plain',sizeBytes:1,relativePath:'fixture',kind:'file' as const,uploadedAt:''}
    daemon.attachments.set(attachment.id,attachment)
    let finish!:()=>void
    vi.spyOn(api,'upload').mockImplementation(()=>new Promise(resolve=>{finish=()=>resolve({attachment})}))
    const view=render(<HomeView {...props} data={policy(true)} selectModel={vi.fn()}/>);await ready()
    fireEvent.change(view.container.querySelector('input[type=file]')!,{target:{files:[new File(['x'],'only-private.txt')]}})
    await waitFor(()=>expect(api.upload).toHaveBeenCalledOnce())
    view.rerender(<HomeView {...props} data={policy(false,true)} selectModel={vi.fn()}/>)
    await act(async()=>finish());await screen.findByText('only-private.txt')
    await write('Read private attachment')
    await waitFor(()=>expect(daemon.ask).toHaveBeenCalledOnce())
    expect(daemon.ask.mock.lastCall![0]).toMatchObject({onDevice:true,attachmentIds:['private-file']})
    expect(daemon.ask.mock.lastCall![0].web).toBeUndefined();expect(daemon.ask.mock.lastCall![0].tools).toBeUndefined()
  })

  it('never offers legacy session CRUD or a second local search UI',async()=>{
    const daemon=mockHome('key',{conversation:chat('a'),turns:[turn('Hello',{reply:'Hi'})]})
    render(<HomeView {...props} selectModel={vi.fn()}/>);await screen.findByText('Hi')
    for(const name of ['Chats','New chat','Search chats','Find records and memory','Pin Chat a','Rename Chat a','Delete Chat a']) expect(screen.queryByRole('button',{name})).toBeNull()
    expect(screen.queryByRole('searchbox',{name:'Search records and memory'})).toBeNull();expect(daemon.ask).not.toHaveBeenCalled()
  })

  it('rates a saved answer under it, stays quiet about it later, and offers no thumbs where no answer is saved',async()=>{
    const daemon=mockHome('key',{conversation:chat('a'),turns:[turn('When does it fly?',{id:7,reply:'On Monday.',pages:['03-mtm/heron.md']}),turn('Not saved',{reply:'Never kept'}),turn('Nobody',{id:9,reply:NO_AI_TEXTS.none,modelUsed:'solum-local'})]})
    const rated=(rating?:Rated)=>daemon.set({turns:daemon.read().turns.map(item=>item.id===7?{...item,rated:rating}:item)})
    const rate=vi.spyOn(api,'rateAnswer').mockImplementation(async(_chat,_turn,rating,reason)=>{const made={id:'r',rating,...(reason&&{reason})};rated(made);return {rated:made}})
    const unrate=vi.spyOn(api,'unrateAnswer').mockImplementation(async()=>{rated();return {removed:true}}),add=vi.spyOn(api,'addEvalCase').mockResolvedValue({case:{} as SavedEvalCase})
    const view=render(<HomeView {...props} selectModel={vi.fn()}/>)
    await screen.findByText('Never kept')
    expect(screen.getAllByRole('button',{name:'Copy answer'})).toHaveLength(3)
    expect(screen.getAllByRole('group',{name:'Rate this answer'})).toHaveLength(1)
    expect(screen.queryByRole('button',{name:'It is wrong'})).toBeNull()
    // A look at Home that began before the rating knows nothing of it.
    let late!:(value:HomeSnapshot)=>void
    const before=structuredClone(daemon.read())
    daemon.get.mockImplementationOnce(()=>new Promise(resolve=>{late=resolve}))
    await act(async()=>{window.dispatchEvent(new Event('focus'))})
    await click('Bad answer');await act(async()=>late?.(before))
    await waitFor(()=>expect(screen.getByRole('button',{name:'Bad answer'}).getAttribute('aria-pressed')).toBe('true'))
    await click('It is wrong')
    expect(rate.mock.calls).toEqual([['a',7,'down',undefined],['a',7,'down','wrong']])
    vi.spyOn(api,'answerSources').mockResolvedValue({model:'claude',records:{}})
    await click('Test this again later…')
    fireEvent.click(screen.getByLabelText('It cites these sources'));await click('Save')
    expect(add).toHaveBeenCalledExactlyOnceWith('r',{question:'When does it fly?',runWith:'claude',expectation:{kind:'cites',recordIds:[],pageIds:['03-mtm/heron.md']}})
    view.unmount();render(<HomeView {...props} selectModel={vi.fn()}/>)
    expect((await screen.findByRole('button',{name:'Bad answer'})).getAttribute('aria-pressed')).toBe('true')
    expect(screen.queryByRole('button',{name:/It is wrong/})).toBeNull();expect(screen.getByRole('button',{name:'Test this again later…'})).toBeTruthy()
    await click('Bad answer')
    expect(unrate).toHaveBeenCalledExactlyOnceWith('a',7);expect(screen.getByRole('button',{name:'Bad answer'}).getAttribute('aria-pressed')).toBe('false')
    expect(screen.queryByRole('button',{name:'Test this again later…'})).toBeNull()
  })

  it('offers no rating in incognito, where no answer is saved',async()=>{
    vi.spyOn(api,'conversation').mockResolvedValue({conversation:chat('held'),turns:[turn('Quietly',{id:7,reply:'Unsaved answer'})]})
    const incognito={session:{id:'s',reads:true},chats:[{...chat('held'),incognito:true}]} as unknown as Bootstrap['incognito']
    render(<HomeView {...props} data={{...data,incognito}} selectModel={vi.fn()}/>)
    await screen.findByText('Unsaved answer')
    expect(screen.getByRole('button',{name:'Copy answer'})).toBeTruthy();expect(screen.queryByRole('group',{name:'Rate this answer'})).toBeNull()
  })

  it('offers a one-time preview for old history even when nothing is queued',async()=>{
    const daemon=mockHome('key',{legacyHistory:true,conversation:chat('a'),turns:[turn('Old fixture',{reply:'Old answer'})]})
    const preview=vi.spyOn(api,'previewHomeReset').mockResolvedValue({token:'fixture-token',conversations:4,imported:3,turns:9,queued:0,files:2})
    const cleared=homeSnapshot('key',{legacyHistory:false})
    const reset=vi.spyOn(api,'confirmHomeReset').mockImplementation(async()=>{daemon.replace(cleared);return {cleared:true,state:cleared}})
    render(<HomeView {...props} selectModel={vi.fn()}/>)
    await screen.findByText('Old answer')
    // Before anything is cleared, what is there can be read.
    HTMLDialogElement.prototype.showModal=function(){this.open=true};HTMLDialogElement.prototype.close=function(){this.open=false}
    vi.spyOn(api,'conversations').mockResolvedValue({conversations:[],shared:'a'})
    await click('Show older chats')
    const older=await screen.findByRole('dialog',{name:'Older chats'})
    expect(within(older).getByRole('searchbox',{name:'Search chats'})).toBeTruthy()
    await act(async()=>{fireEvent.click(within(older).getByRole('button',{name:'Close'}))})
    expect(screen.queryByRole('dialog',{name:'Older chats'})).toBeNull()
    await click('Review old conversation history')
    expect(preview).toHaveBeenCalledOnce()
    // It says that older and imported chats go as well, and what else goes with them.
    screen.getByText(/every chat in this workspace, not only the one shown here\? That is 4 chats \(3 of them imported from other apps\) with 9 questions and answers.* 2 files/)
    expect(reset).not.toHaveBeenCalled()
    await click('Clear conversation history')
    await waitFor(()=>expect(reset).toHaveBeenCalledExactlyOnceWith('fixture-token'))
    await waitFor(()=>expect(screen.queryByRole('button',{name:'Review old conversation history'})).toBeNull())
  })

  it('shares a revisioned draft across windows and preserves private intent on reopening',async()=>{
    const daemon=mockHome()
    const first=render(<HomeView {...props} data={policy(true)} selectModel={vi.fn()}/>)
    await ready();fireEvent.change(box(),{target:{value:'Private draft fixture'}})
    await waitFor(()=>expect(daemon.read().draft).toMatchObject({value:'Private draft fixture',onDevice:true}))
    expect(daemon.read().draft.revision).toBeGreaterThan(0)
    first.unmount();render(<HomeView {...props} data={policy(false,true)} selectModel={vi.fn()}/>)
    await waitFor(()=>expect(box().value).toBe('Private draft fixture'));privateNote()
    await click('Send message')
    await waitFor(()=>expect(daemon.ask).toHaveBeenCalledTimes(1))
    expect(daemon.ask.mock.lastCall![0]).toMatchObject({message:'Private draft fixture',onDevice:true})
    expect(daemon.ask.mock.lastCall![0].web).toBeUndefined()
    await waitFor(()=>expect(daemon.read().draft.value).toBe(''))
  })

  it('isolates the shared draft by workspace, even when an earlier workspace read is delayed',async()=>{
    const daemon=mockHome('key')
    const view=render(<HomeView {...props} selectModel={vi.fn()}/>);await ready()
    fireEvent.change(box(),{target:{value:'A draft'}})
    await waitFor(()=>expect(daemon.read().draft.value).toBe('A draft'))
    const a=structuredClone(daemon.read())
    daemon.replace(homeSnapshot('other',{draft:{value:'B draft',onDevice:false,attachmentIds:[],attachments:[],revision:4}}))
    view.rerender(<HomeView {...props} data={{...data,workspaceKey:'other'}} selectModel={vi.fn()}/>)
    await waitFor(()=>expect(box().value).toBe('B draft'))
    expect(daemon.ask).not.toHaveBeenCalled()
    daemon.replace(a);view.rerender(<HomeView {...props} selectModel={vi.fn()}/>)
    await waitFor(()=>expect(box().value).toBe('A draft'))
  })

  it('renders retained imported turn shapes without fabricating empty chat messages',async()=>{
    mockHome('key',{conversation:chat('a'),turns:[turn('',{reply:'Welcome',modelUsed:'ChatGPT (gpt-5)',imported:true}),turn('Look',{reply:'',modelUsed:'ChatGPT',files:[{id:'',name:'heron.png'}],imported:true})]})
    const {container}=render(<HomeView {...props} selectModel={vi.fn()}/>)
    expect(await screen.findByText('Welcome')).toBeTruthy();expect(screen.getByText('ChatGPT (gpt-5)')).toBeTruthy();expect(screen.getByText('heron.png')).toBeTruthy()
    expect([container.querySelectorAll('.message-user').length,container.querySelectorAll('.message-assistant').length]).toEqual([1,1])
  })

  it('does not admit a message when the shared Home read fails; retries on window return',async()=>{
    const daemon=mockHome('key',{conversation:chat('a'),turns:[turn('Hello',{reply:'ok'})]})
    daemon.get.mockRejectedValueOnce(new Error('Canonical Home could not load'))
    const view=render(<HomeView {...props} selectModel={vi.fn()}/>)
    await screen.findByText(/Canonical Home could not load/);expect(sendButton().disabled).toBe(true)
    fireEvent.click(sendButton());expect(daemon.ask).not.toHaveBeenCalled()
    view.rerender(<HomeView {...props} visible={false} selectModel={vi.fn()}/>)
    view.rerender(<HomeView {...props} visible selectModel={vi.fn()}/>)
    await screen.findByText('Hello',undefined,{timeout:2500});expect(screen.queryByText(/Canonical Home could not load/)).toBeNull()
  })

  it('migrates an unsent legacy draft once and never resurrects it after the other window submits it',async()=>{
    const daemon=mockHome()
    localStorage.setItem('solum.chat-draft.key','Legacy unsent text')
    const view=render(<HomeView {...props} selectModel={vi.fn()}/>);await ready()
    await waitFor(()=>expect(daemon.read().draft.value).toBe('Legacy unsent text'))
    await waitFor(()=>expect(localStorage.getItem('solum.chat-draft.key')).toBeNull())
    const draft=daemon.read().draft
    // An overlay sends the exact shared draft while Home is closed.
    view.unmount()
    daemon.accept({message:draft.value,onDevice:draft.onDevice,modelId:draft.modelId,attachmentIds:draft.attachmentIds,expectedRevision:draft.revision})
    render(<HomeView {...props} selectModel={vi.fn()}/>);await screen.findByText('Answer')
    expect(box().value).toBe('');expect(screen.getAllByText('Legacy unsent text')).toHaveLength(1)
    expect(daemon.ask).not.toHaveBeenCalled()
  })

  it('reflects another window model change without replacing the shared draft or starting another conversation',async()=>{
    const daemon=mockHome('key',{conversation:chat('a'),turns:[turn('Established',{reply:'Earlier answer'})],draft:{value:'Correction draft',onDevice:false,modelId:'claude',attachmentIds:[],attachments:[],revision:2}})
    const page=render(<HomeView {...props} selectModel={vi.fn()}/>);await screen.findByText('Earlier answer')
    expect(box().value).toBe('Correction draft')
    const shared=daemon.read().draft
    daemon.set({draft:{...shared,modelId:'quota',revision:shared.revision+1}})
    page.unmount();render(<HomeView {...props} selectModel={vi.fn()}/>);await ready()
    expect(chosenIn('Provider')).toBe('Quota · Claude')
    expect(box().value).toBe('Correction draft');expect(screen.getByText('Earlier answer')).toBeTruthy()
    await click('Send message');await screen.findByText('Answer')
    expect(daemon.ask).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({message:'Correction draft',modelId:'quota'}))
    expect(daemon.read().conversation?.id).toBe('a')
  })

  it('retains a failed offline draft and sends only on explicit retry',async()=>{
    const daemon=mockHome();daemon.ask.mockRejectedValueOnce(new Error('Service offline'))
    render(<HomeView {...props} selectModel={vi.fn()}/>);await write('Not delivered')
    await waitFor(()=>expect(box().value).toBe('Not delivered'))
    expect(daemon.read().draft.value).toBe('Not delivered');expect(daemon.ask).toHaveBeenCalledTimes(1)
    await click('Send message')
    await screen.findByText('Answer');expect(daemon.ask).toHaveBeenCalledTimes(2)
    expect(daemon.read().turns.filter(item=>item.message==='Not delivered')).toHaveLength(1)
  })

  it('shows an active turn from the other window, does not send it twice, and preserves it on close',async()=>{
    const daemon=mockHome('key',{conversation:chat('a'),active:{id:'request-1',message:'Shared active',onDevice:false,phase:'running',startedAt:'2026-12-01'}})
    const cancel=vi.spyOn(api,'cancelHome').mockResolvedValue({})
    const view=render(<HomeView {...props} selectModel={vi.fn()}/>)
    await screen.findByText('Shared active');expect(sendButton().disabled).toBe(true)
    fireEvent.click(sendButton());expect(daemon.ask).not.toHaveBeenCalled()
    view.unmount();expect(cancel).not.toHaveBeenCalled()
    render(<HomeView {...props} selectModel={vi.fn()}/>);await screen.findByText('Shared active');expect(screen.getAllByText('Shared active')).toHaveLength(1)
    expect(daemon.ask).not.toHaveBeenCalled()
    await click('Cancel');expect(cancel).toHaveBeenCalledExactlyOnceWith('request-1')
  })

  it('does not overwrite a newer shared draft or send a stale revision; use the remote version only on explicit choice',async()=>{
    const daemon=mockHome('key',{draft:{value:'Shared base',onDevice:false,attachmentIds:[],attachments:[],revision:2}})
    render(<HomeView {...props} selectModel={vi.fn()}/>);await waitFor(()=>expect(box().value).toBe('Shared base'))
    const save=daemon.save
    save.mockImplementationOnce(async()=>{
      daemon.set({draft:{value:'Other window',onDevice:true,attachmentIds:[],attachments:[],revision:3}})
      throw Object.assign(new Error('Another window changed the draft. Refresh it.'),{status:409})
    })
    fireEvent.change(box(),{target:{value:'My unsaved edit'}})
    await screen.findByText('The draft changed in another window. Choose which version to keep.')
    expect(daemon.ask).not.toHaveBeenCalled();expect(daemon.read().draft.value).toBe('Other window')
    await click('Use shared draft');await waitFor(()=>expect(box().value).toBe('Other window'))
    privateNote();expect(daemon.ask).not.toHaveBeenCalled()
  })

  it('restores an interrupted draft without replay and permits only an explicit retry',async()=>{
    const daemon=mockHome('key',{conversation:chat('a'),draft:{value:'Interrupted fixture',onDevice:false,attachmentIds:[],attachments:[],revision:3},active:{id:'previous',message:'Interrupted fixture',onDevice:false,phase:'interrupted',startedAt:''}})
    render(<HomeView {...props} selectModel={vi.fn()}/>);await waitFor(()=>expect(box().value).toBe('Interrupted fixture'))
    expect(daemon.ask).not.toHaveBeenCalled();expect(screen.getByText('Interrupted')).toBeTruthy()
    await click('Send message');await screen.findByText('Answer')
    expect(daemon.ask).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({message:'Interrupted fixture',expectedRevision:3}))
    expect(daemon.read().turns).toHaveLength(1)
  })

  it('exposes adopted legacy queued turns without sending or silently changing them',async()=>{
    const queue:HomeSnapshot['queue']=[{id:1,message:'Legacy waiting',chosen:'claude',web:false,files:[],state:'waiting',createdAt:''},{id:2,message:'Legacy held',chosen:'claude',web:false,files:[],state:'held',reason:'Kept here',createdAt:''}]
    const daemon=mockHome('key',{conversation:chat('a'),queue})
    const back=vi.spyOn(api,'takeBack'),hold=vi.spyOn(api,'holdChat')
    render(<HomeView {...props} selectModel={vi.fn()}/>);await screen.findByText('Legacy waiting');expect(screen.getByText('Legacy held')).toBeTruthy()
    expect(sendButton().disabled).toBe(true);fireEvent.click(sendButton());expect(daemon.ask).not.toHaveBeenCalled()
    expect(back).not.toHaveBeenCalled();expect(hold).not.toHaveBeenCalled()
  })

  it('gives a message on a right click Copy, Reply and Make a task of it, and sends nothing by itself',async()=>{
    const stop=installContextMenu({development:false,onRefresh:vi.fn()})
    try{
      const writeText=vi.fn(async()=>undefined)
      Object.defineProperty(navigator,'clipboard',{value:{writeText},configurable:true})
      const daemon=mockHome('key',{conversation:chat('a'),turns:[turn('Question to me',{reply:'The answer text'})]})
      const create=vi.spyOn(api,'create').mockResolvedValue({record:{id:'t1'}} as never)
      render(<><ContextMenuLayer/><HomeView {...props} selectModel={vi.fn()}/></>)
      await screen.findByText('The answer text')
      const question=screen.getByText('Question to me').closest('.message-user')!
      fireEvent(question,createEvent.contextMenu(question))
      expect(screen.getAllByRole('menuitem').map(item=>item.textContent)).toEqual(['Copy','Reply','Make a task of it'])
      // Reply quotes the message in the field, and sends nothing.
      fireEvent.click(screen.getByRole('menuitem',{name:'Reply'}))
      await waitFor(()=>expect(box().value).toBe('> Question to me\n\n'))
      expect(document.activeElement).toBe(box());expect(daemon.ask).not.toHaveBeenCalled()
      // The answer has the same menu, and a task is made of what it says.
      const answer=screen.getByText('The answer text').closest('.message-assistant')!
      fireEvent(answer,createEvent.contextMenu(answer))
      fireEvent.click(screen.getByRole('menuitem',{name:'Copy'}))
      expect(writeText).toHaveBeenCalledWith('The answer text')
      fireEvent(answer,createEvent.contextMenu(answer))
      fireEvent.click(screen.getByRole('menuitem',{name:'Make a task of it'}))
      await waitFor(()=>expect(create).toHaveBeenCalledWith({type:'task',title:'The answer text',body:'',status:'inbox',tags:[],provenance:'user_direct'}))
      expect(daemon.ask).not.toHaveBeenCalled()
    }finally{stop()}
  })
})
