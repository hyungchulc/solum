// @vitest-environment jsdom
import {act,cleanup,fireEvent,render,screen,waitFor,within} from '@testing-library/react'
import {afterEach,beforeEach,describe,expect,it,vi} from 'vitest'
import {api} from './api'
import {DEFAULT_SOLUM_SETTINGS} from '../../../packages/core/src/settings/settings'
import {NativeTimelineWindow} from './components/NativeTimelineWindow'
import {nativeTimelineWindow,timelineTop} from './nativeTimelineWindow'

const callbacks=vi.hoisted(()=>new Map<string,(event:{payload:number})=>void>())
vi.mock('@tauri-apps/api/event',()=>({listen:vi.fn(async(name:string,handler:(event:{payload:number})=>void)=>{callbacks.set(name,handler);return()=>callbacks.delete(name)})}))
type HomeSnapshot=Awaited<ReturnType<typeof api.homeConversation>>
let home:HomeSnapshot
const context=(workspaceKey:string)=>({workspaceKey,shortcut:'CommandOrControl+Shift+Space',language:'en' as const,homeLocalOnly:false,defaultModel:'auto',pictureOutside:'' as const,identity:{assistantName:'',assistantIcon:'solum' as const},appearance:DEFAULT_SOLUM_SETTINGS.appearance,voice:{language:'' as const,elsewhere:false,privateMode:false,speaksHere:false,incognito:false}})
beforeEach(()=>{
  HTMLDialogElement.prototype.showModal=function(){this.open=true}
  HTMLDialogElement.prototype.close=function(){this.open=false}
  window.matchMedia=vi.fn(()=>Object.assign(new EventTarget(),{matches:false})) as unknown as typeof window.matchMedia
  vi.spyOn(api,'timelineContext').mockResolvedValue(context('fixture'))
  vi.spyOn(api,'homeModelChoices').mockResolvedValue({workspaceKey:'fixture',defaultModel:'auto',models:[
    {id:'auto',name:'Auto',kind:'builtin',available:true,note:''},
    {id:'fixture-model',name:'Fixture Model',kind:'cli',available:true,note:'',efforts:['low','high']},
    {id:'claude',name:'Claude',kind:'cli',available:true,note:'',efforts:['low','medium']},
    {id:'codex',name:'Codex',kind:'cli',available:true,note:'',efforts:['low','high']},
    {id:'agy',name:'Gemini',kind:'cli',available:true,note:'',efforts:['low']},
    {id:'grok',name:'Grok',kind:'cli',available:false,note:''},
    {id:'solum-local',name:'Solum Local',kind:'builtin',available:true,note:''},
    {id:'ollama/test',name:'Test (Ollama)',kind:'local',available:true,note:''},
    {id:'ollama/cloud',name:'Cloud (Ollama)',kind:'api',available:true,note:''},
  ]})
  vi.spyOn(api,'timeline').mockResolvedValue({frames:[],older:false,newer:false})
  vi.spyOn(nativeTimelineWindow,'close').mockResolvedValue()
  callbacks.clear();localStorage.clear()
  home={workspaceKey:'fixture',conversation:null,turns:[],queue:[],draft:{value:'',onDevice:false,attachmentIds:[],attachments:[],revision:0}}
  vi.spyOn(api,'homeConversation').mockImplementation(async()=>home)
  vi.spyOn(api,'saveHomeDraft').mockImplementation(async(value,onDevice,attachmentIds,expectedRevision,selection)=>{
    if(expectedRevision!==home.draft.revision)throw new Error('stale')
    home={...home,draft:{...home.draft,value,onDevice,attachmentIds,...(selection&&Object.hasOwn(selection,'modelId')&&{modelId:selection.modelId}),...(selection&&Object.hasOwn(selection,'effort')&&{effort:selection.effort}),revision:expectedRevision+1}}
    return {draft:home.draft}
  })
  vi.spyOn(api,'askHome').mockResolvedValue({} as Awaited<ReturnType<typeof api.askHome>>)
  vi.spyOn(nativeTimelineWindow,'expandHome').mockResolvedValue()
  vi.spyOn(nativeTimelineWindow,'finishClose').mockResolvedValue()
  vi.spyOn(nativeTimelineWindow,'ready').mockResolvedValue()
})
afterEach(()=>{cleanup();vi.restoreAllMocks();vi.useRealTimers();window.history.replaceState({},'','/')})

/** The conversation lies over the picture only when it is wanted (#956). */
const openChat=async()=>{const button=await screen.findByRole('button',{name:'Find a moment'});if(button.getAttribute('aria-pressed')!=='true')fireEvent.click(button)}

describe('protected native timeline window',()=>{
  it('reads minimal context, not full bootstrap or record writes, and focuses a real control when empty',async()=>{
    const full=vi.spyOn(api,'bootstrap').mockRejectedValue(new Error('must not run'))
    const record=vi.spyOn(api,'create').mockRejectedValue(new Error('must not run'))
    render(<NativeTimelineWindow/>)
    await screen.findByRole('heading',{name:'No captures yet'})
    expect(screen.queryByRole('slider')).toBeNull()
    expect(document.activeElement).toBe(screen.getByRole('button',{name:'Close'}))
    expect(full).not.toHaveBeenCalled();expect(record).not.toHaveBeenCalled()
    expect(screen.queryByRole('button',{name:'Open the record'})).toBeNull()
  })
  it('signals readiness once after the themed context and dialog have rendered',async()=>{
    let finish!:(value:ReturnType<typeof context>)=>void
    vi.mocked(api.timelineContext).mockImplementationOnce(()=>new Promise(resolve=>{finish=resolve}))
    render(<NativeTimelineWindow/>)
    expect(nativeTimelineWindow.ready).not.toHaveBeenCalled()
    finish({...context('fixture'),appearance:{...DEFAULT_SOLUM_SETTINGS.appearance,theme:'dark'}})
    await screen.findByRole('heading',{name:'No captures yet'})
    await waitFor(()=>expect(nativeTimelineWindow.ready).toHaveBeenCalledExactlyOnceWith('dark'))
  })
  it('closes rather than displaying another workspace generation',async()=>{
    vi.mocked(api.timelineContext).mockResolvedValueOnce(context('fixture')).mockResolvedValue(context('restored'))
    render(<NativeTimelineWindow/>)
    await screen.findByRole('heading',{name:'No captures yet'})
    await waitFor(()=>expect(nativeTimelineWindow.close).toHaveBeenCalledOnce(),{timeout:2500})
    expect(screen.queryByRole('heading',{name:'No captures yet'})).toBeNull()
  })
  it('takes the moment on the screen along only when asked to, shows it, and leaves it out again',async()=>{
    const frame=(id:string,text:string,app:string)=>({id,at:Date.parse('2026-12-30T05:00:00Z'),app,title:'Invented page',text,bookmarked:false})
    vi.mocked(api.timeline).mockResolvedValue({frames:[frame('silent','','Camera'),frame('moment','Invented words','Browser')],older:false,newer:false})
    const take=vi.spyOn(api,'homeMoment').mockResolvedValue({attachment:{id:'file-1',name:'2026-12-30 14.00 Browser.txt',kind:'file'} as never})
    render(<NativeTimelineWindow/>)
    await openChat()
    fireEvent.click(await screen.findByRole('button',{name:/^Ask about this moment: .* · Browser$/}))
    await screen.findByText('2026-12-30 14.00 Browser.txt')
    expect(take).toHaveBeenCalledExactlyOnceWith('moment')
    expect(screen.queryByRole('button',{name:/^Ask about this moment/})).toBeNull()
    await waitFor(()=>expect(home.draft.attachmentIds).toEqual(['file-1']))
    expect(api.askHome).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button',{name:'Remove 2026-12-30 14.00 Browser.txt'}))
    await waitFor(()=>expect(home.draft.attachmentIds).toEqual([]))
    // One without text has nothing to ask about.
    await screen.findByRole('button',{name:/^Ask about this moment/})
    fireEvent.keyDown(screen.getByRole('slider'),{key:'ArrowLeft'})
    await waitFor(()=>expect(screen.queryByRole('button',{name:/^Ask about this moment/})).toBeNull())
  })
  describe('drawing on the picture of a moment',()=>{
    const frame=(id:string,text:string,picture?:string,before=0)=>({id,at:Date.parse('2026-12-30T05:00:00Z')-before,app:'Browser',title:'Page '+id,text,bookmarked:false,...(picture&&{picture})})
    const files=(n:number)=>({attachment:{id:'text-'+n,name:'2026-12-30 14.00 Browser.txt',kind:'file'},picture:{id:'part-'+n,name:'2026-12-30 14.00 Browser.jpg',kind:'image'}}) as never
    const surface=()=>screen.getByRole('application',{name:'Picture of the screen to draw on'}),question=()=>screen.getByRole<HTMLTextAreaElement>('textbox',{name:'Message Solum'})
    const pointer=(type:'pointerDown'|'pointerMove'|'pointerUp'|'pointerCancel',clientX=0,clientY=0)=>fireEvent[type](surface(),{clientX,clientY,button:0,pointerId:1})
    const circle=()=>{pointer('pointerDown',200,100);pointer('pointerMove',600,100);pointer('pointerMove',600,300);pointer('pointerMove',200,300);pointer('pointerUp',200,300)}
    const draw=async()=>{await openChat();const button=await screen.findByRole<HTMLButtonElement>('button',{name:'Draw to ask'});await waitFor(()=>expect(button.disabled).toBe(false));fireEvent.click(button);return surface()}
    const button=(name:string|RegExp)=>screen.getByRole<HTMLButtonElement>('button',{name})
    beforeEach(()=>{
      vi.mocked(api.timeline).mockResolvedValue({frames:[frame('bare','Words',undefined,20_000),frame('silent','','p-silent',10_000),frame('moment','Invented words','p-moment')],older:false,newer:false})
      vi.spyOn(api,'picture').mockResolvedValue({dataUrl:'data:image/png;base64,eA=='})
      // jsdom has no pointer events with a place of their own.
      Object.assign(document.defaultView!,{PointerEvent:class extends MouseEvent{pointerId=1}})
      // A picture of 1000 by 500 in a box of the same shape.
      vi.spyOn(HTMLImageElement.prototype,'naturalWidth','get').mockReturnValue(1000)
      vi.spyOn(HTMLImageElement.prototype,'naturalHeight','get').mockReturnValue(500)
      vi.spyOn(Element.prototype,'getBoundingClientRect').mockReturnValue({left:0,top:0,width:1000,height:500} as DOMRect)
      vi.spyOn(HTMLCanvasElement.prototype,'getContext').mockReturnValue({drawImage:vi.fn()} as never)
      vi.spyOn(HTMLCanvasElement.prototype,'toDataURL').mockReturnValue('data:image/jpeg;base64,/9j/')
    })
    it('takes the marked part along with a question that can be changed, and sends nothing by itself',async()=>{
      const take=vi.spyOn(api,'homeMoment').mockResolvedValueOnce({attachment:{id:'whole',name:'2026-12-30 14.00 Browser.txt',kind:'file'} as never}).mockResolvedValueOnce(files(1)).mockResolvedValueOnce(files(2))
      render(<NativeTimelineWindow/>)
      await openChat()
      fireEvent.click(await screen.findByRole('button',{name:/^Ask about this moment/}))
      await waitFor(()=>expect(home.draft.attachmentIds).toEqual(['whole']))
      await waitFor(()=>expect(button('Draw to ask').disabled).toBe(false))
      const area=await draw()
      expect(document.activeElement).toBe(area)
      expect(screen.getByText(/A model on this computer that can see pictures gets the picture of the marked part/)).toBeTruthy()
      expect(button('Use this part').disabled).toBe(true)
      circle()
      expect(area.querySelectorAll('.timeline-draw-line')).toHaveLength(1)
      expect(screen.getByText('Marked: 20% to 60% from the left, 20% to 60% from the top.')).toBeTruthy()
      fireEvent.click(button('Use this part'))
      // What was taken of this moment before is replaced.
      await waitFor(()=>expect(home.draft).toMatchObject({attachmentIds:['text-1','part-1'],value:'Explain the part that I marked.'}))
      expect(take.mock.lastCall).toEqual(['moment',{region:{x:0.2,y:0.2,width:expect.closeTo(0.4),height:expect.closeTo(0.4)},picture:'/9j/',whole:'/9j/'}])
      await waitFor(()=>expect(screen.queryByRole('application')).toBeNull())
      expect(document.activeElement).toBe(question())
      expect(screen.getByText(/A model on this computer that can see pictures gets the picture of the marked part/)).toBeTruthy()
      // The user's own question stays.
      fireEvent.change(question(),{target:{value:'What is this?'}})
      await draw();circle();fireEvent.click(button('Use this part'))
      await waitFor(()=>expect(home.draft).toMatchObject({attachmentIds:['text-2','part-2'],value:'What is this?'}))
      expect(api.askHome).not.toHaveBeenCalled()
    })
    it('undoes and clears, keeps nothing of a click or a line that was taken away, and leaves by Escape before Timeline closes',async()=>{
      const take=vi.spyOn(api,'homeMoment')
      render(<NativeTimelineWindow/>)
      const area=await draw(),lines=()=>area.querySelectorAll('.timeline-draw-line').length
      pointer('pointerDown',10,10);pointer('pointerUp',10,10);expect(lines()).toBe(0)
      pointer('pointerDown',10,10);pointer('pointerMove',90,90);pointer('pointerCancel');expect(lines()).toBe(0)
      circle();circle();expect(lines()).toBe(2)
      fireEvent.click(button('Undo'));expect(lines()).toBe(1)
      circle();fireEvent.click(button('Clear the drawing'));expect(lines()).toBe(0)
      fireEvent.wheel(area,{deltaY:-400});expect(screen.getByText('Page moment')).toBeTruthy()
      // Also from the question, which can be typed while the drawing is there.
      fireEvent.keyDown(question(),{key:'Escape'})
      expect(screen.queryByRole('application')).toBeNull();expect(nativeTimelineWindow.close).not.toHaveBeenCalled()
      // The conversation over the picture closes first, and the Timeline after it.
      fireEvent.keyDown(screen.getByRole('slider'),{key:'Escape'})
      await waitFor(()=>expect(screen.queryByRole('textbox',{name:'Message Solum'})).toBeNull())
      expect(nativeTimelineWindow.close).not.toHaveBeenCalled()
      fireEvent.keyDown(screen.getByRole('slider'),{key:'Escape'})
      await waitFor(()=>expect(nativeTimelineWindow.close).toHaveBeenCalledOnce())
      expect(take).not.toHaveBeenCalled()
    })
    it('marks a part by the keyboard alone',async()=>{
      const take=vi.spyOn(api,'homeMoment').mockResolvedValue(files(1))
      render(<NativeTimelineWindow/>)
      const area=await draw()
      fireEvent.keyDown(area,{key:'Enter'});expect(take).not.toHaveBeenCalled()
      fireEvent.keyDown(area,{key:'ArrowRight'})
      expect(screen.getByText('Marked: 35% to 65% from the left, 35% to 65% from the top.')).toBeTruthy()
      fireEvent.keyDown(area,{key:'ArrowRight'});fireEvent.keyDown(area,{key:'ArrowUp',shiftKey:true})
      expect(screen.getByText('Marked: 37% to 67% from the left, 35% to 63% from the top.')).toBeTruthy()
      expect(screen.getByText('Page moment')).toBeTruthy()
      fireEvent.keyDown(area,{key:'Enter'})
      await waitFor(()=>expect(home.draft.attachmentIds).toEqual(['text-1','part-1']))
      expect(api.askHome).not.toHaveBeenCalled()
    })
    it('keeps the drawing when the part could not be taken',async()=>{
      vi.spyOn(api,'homeMoment').mockRejectedValue(new Error('Invented failure'))
      render(<NativeTimelineWindow/>)
      await draw();circle();fireEvent.click(button('Use this part'))
      await screen.findByText('Invented failure')
      await waitFor(()=>expect(button('Use this part').disabled).toBe(false))
      expect(surface().querySelectorAll('.timeline-draw-line')).toHaveLength(1);expect(home.draft).toMatchObject({attachmentIds:[],value:''})
    })
    it('is there only for a moment with a picture and text, and ends when another one is shown',async()=>{
      render(<NativeTimelineWindow/>)
      await draw();circle()
      // The controls would lie over the part that is marked.
      expect(screen.queryByRole('slider')).toBeNull()
      fireEvent.click(button('Cancel'));expect(screen.getByRole('slider')).toBeTruthy()
      await draw();circle()
      fireEvent.wheel(document.querySelector('.timeline-stage')!,{deltaY:2.5})
      await screen.findByText('Page silent')
      await waitFor(()=>expect(screen.queryByRole('application')).toBeNull())
      expect(screen.queryByRole('button',{name:'Draw to ask'})).toBeNull()
      fireEvent.keyDown(screen.getByRole('slider'),{key:'ArrowLeft'})
      await screen.findByText('Page bare');expect(screen.queryByRole('button',{name:'Draw to ask'})).toBeNull()
      fireEvent.keyDown(screen.getByRole('slider'),{key:'End'})
      expect((await screen.findByRole('button',{name:'Draw to ask'})).getAttribute('aria-pressed')).toBe('false')
      expect(screen.queryByRole('application')).toBeNull()
    })
  })
  it('edits the shared draft and Cmd+Enter expands Home without submitting',async()=>{
    render(<NativeTimelineWindow/>)
    await openChat()
    const input=await screen.findByRole('textbox',{name:'Message Solum'})
    await waitFor(()=>expect((input as HTMLTextAreaElement).disabled).toBe(false))
    fireEvent.change(input,{target:{value:'invented shared draft'}})
    for(const extra of [{repeat:true},{isComposing:true},{keyCode:229},{shiftKey:true},{altKey:true}])
      fireEvent.keyDown(input,{key:'Enter',metaKey:true,...extra})
    expect(nativeTimelineWindow.expandHome).not.toHaveBeenCalled()
    const search=document.createElement('input');search.setAttribute('data-timeline-search','');document.body.append(search)
    try {fireEvent.keyDown(search,{key:'Enter',metaKey:true})} finally {search.remove()}
    expect(nativeTimelineWindow.expandHome).not.toHaveBeenCalled()
    fireEvent.keyDown(input,{key:'Enter',metaKey:true})
    await waitFor(()=>expect(nativeTimelineWindow.expandHome).toHaveBeenCalledExactlyOnceWith('fixture'))
    expect(home.draft.value).toBe('invented shared draft')
    expect(api.askHome).not.toHaveBeenCalled()
  })
  it('flushes the accepted draft on bounded native close ticket without submitting',async()=>{
    render(<NativeTimelineWindow/>)
    await openChat()
    const input=await screen.findByRole('textbox',{name:'Message Solum'})
    await waitFor(()=>expect((input as HTMLTextAreaElement).disabled).toBe(false))
    await waitFor(()=>expect(callbacks.has('solum:timeline-before-close')).toBe(true))
    fireEvent.change(input,{target:{value:'invented unflushed draft'}})
    await act(async()=>{callbacks.get('solum:timeline-before-close')!({payload:5})})
    await waitFor(()=>expect(nativeTimelineWindow.finishClose).toHaveBeenCalledExactlyOnceWith(5,true))
    expect(home.draft.value).toBe('invented unflushed draft')
    expect(api.askHome).not.toHaveBeenCalled()
  })
  it('only sends a canonical turn on explicit Ask with the accepted draft revision and shared model',async()=>{
    home={...home,draft:{...home.draft,modelId:'fixture-model'}}
    render(<NativeTimelineWindow/>)
    await openChat()
    const input=await screen.findByRole('textbox',{name:'Message Solum'})
    await waitFor(()=>expect((input as HTMLTextAreaElement).disabled).toBe(false))
    fireEvent.change(input,{target:{value:'invented question'}})
    fireEvent.click(screen.getByRole('button',{name:'Ask'}))
    await waitFor(()=>expect(api.askHome).toHaveBeenCalledExactlyOnceWith({message:'invented question',modelId:'fixture-model',attachmentIds:[],onDevice:false,expectedRevision:1}))
    expect(nativeTimelineWindow.expandHome).not.toHaveBeenCalled()
  })
  it('hides historical exchanges and changes the actual shared model and effort without sending',async()=>{
    home={...home,turns:[
      {message:'prior one',reply:'reply',modelUsed:'agy',onDevice:false,context:[],files:[],createdAt:'2030-01-01'},
      {message:'prior two',reply:'reply',modelUsed:'codex',onDevice:false,context:[],files:[],createdAt:'2030-01-02'}
    ],draft:{...home.draft,modelId:'claude',effort:'medium',value:'Shared unsent'}}
    render(<NativeTimelineWindow/>)
    await openChat()
    fireEvent.click(screen.getByRole('button',{name:'Options'}))
    const model=await screen.findByRole('combobox',{name:'Chat model'})
    expect(screen.getByRole('log').textContent).not.toContain('prior one')
    expect(screen.getByRole('log').textContent).not.toContain('prior two')
    expect(screen.getByRole('log').textContent).not.toContain('Gemini')
    expect(home.turns).toHaveLength(2)
    expect((model as HTMLSelectElement).value).toBe('claude')
    expect(screen.queryByRole('option',{name:/Grok CLI/})).toBeNull()
    fireEvent.change(model,{target:{value:'codex'}})
    const effort=await screen.findByRole('combobox',{name:'Thinking'})
    fireEvent.change(effort,{target:{value:'high'}})
    await waitFor(()=>expect(home.draft).toMatchObject({value:'Shared unsent',modelId:'codex',effort:'high'}))
    expect(api.askHome).not.toHaveBeenCalled()
    expect(api.homeModelChoices).toHaveBeenCalledTimes(1)
    fireEvent.click(screen.getByRole('button',{name:'Ask'}))
    await waitFor(()=>expect(api.askHome).toHaveBeenCalledWith(expect.objectContaining({message:'Shared unsent',modelId:'codex',effort:'high'})))
  })
  it('never submits while model inventory is not available',async()=>{
    vi.mocked(api.homeModelChoices).mockRejectedValue(new Error('fixture inventory unavailable'))
    render(<NativeTimelineWindow/>)
    await openChat()
    const input=await screen.findByRole('textbox',{name:'Message Solum'})
    await waitFor(()=>expect((input as HTMLTextAreaElement).disabled).toBe(false))
    fireEvent.change(input,{target:{value:'Unsent'}})
    await screen.findByText('fixture inventory unavailable')
    expect((screen.getByRole('button',{name:'Ask'}) as HTMLButtonElement).disabled).toBe(true)
    expect(api.askHome).not.toHaveBeenCalled()
  })
  it('does not send when the accepted draft model changed after clicking Ask',async()=>{
    home={...home,draft:{...home.draft,modelId:'fixture-model'}}
    let finish!:(value:{draft:HomeSnapshot['draft']})=>void
    vi.mocked(api.saveHomeDraft).mockImplementationOnce(()=>new Promise(resolve=>{finish=resolve}))
    render(<NativeTimelineWindow/>)
    await openChat()
    const input=await screen.findByRole('textbox',{name:'Message Solum'})
    await waitFor(()=>expect((input as HTMLTextAreaElement).disabled).toBe(false))
    fireEvent.change(input,{target:{value:'invented question'}})
    fireEvent.click(screen.getByRole('button',{name:'Ask'}))
    await waitFor(()=>expect(finish).toBeTypeOf('function'))
    await act(async()=>{home={...home,draft:{...home.draft,value:'invented question',modelId:'other-model',revision:1}};finish({draft:home.draft})})
    await screen.findByText('The shared draft changed. Review it before sending.')
    expect(api.askHome).not.toHaveBeenCalled()
  })
  it('uses the current draft policy after a previous private turn, like Home',async()=>{
    home={...home,conversation:{id:'canonical',title:'Prior fixture',onDevice:true,pinned:false,createdAt:'2030-01-01',updatedAt:'2030-01-01'},
      draft:{...home.draft,modelId:'claude'}}
    render(<NativeTimelineWindow/>)
    await openChat()
    const input=await screen.findByRole('textbox',{name:'Message Solum'})
    await waitFor(()=>expect((input as HTMLTextAreaElement).disabled).toBe(false))
    expect(screen.queryByText('Only on this computer')).toBeNull()
    fireEvent.change(input,{target:{value:'newly shareable fixture'}})
    fireEvent.click(screen.getByRole('button',{name:'Ask'}))
    await waitFor(()=>expect(api.askHome).toHaveBeenCalledWith(expect.objectContaining({message:'newly shareable fixture',onDevice:false,modelId:'claude'})))
  })
  it('shows and sends local-only Auto rather than a stale external shared selection',async()=>{
    vi.mocked(api.timelineContext).mockResolvedValue({...context('fixture'),homeLocalOnly:true,defaultModel:'claude'})
    home={...home,draft:{...home.draft,modelId:'claude',effort:'medium',value:'Privacy fixture'}}
    render(<NativeTimelineWindow/>)
    await openChat()
    fireEvent.click(screen.getByRole('button',{name:'Options'}))
    const model=await screen.findByRole('combobox',{name:'Chat model'})
    expect((model as HTMLSelectElement).value).toBe('auto')
    await waitFor(()=>expect((screen.getByRole('button',{name:'Ask'}) as HTMLButtonElement).disabled).toBe(false))
    fireEvent.click(screen.getByRole('button',{name:'Ask'}))
    await waitFor(()=>expect(api.askHome).toHaveBeenCalledWith(expect.objectContaining({message:'Privacy fixture',modelId:'auto',onDevice:true,effort:undefined})))
  })
  it('inherits local-only workspace policy without a separate privacy switch',async()=>{
    vi.mocked(api.timelineContext).mockResolvedValue({...context('fixture'),homeLocalOnly:true})
    render(<NativeTimelineWindow/>)
    await openChat()
    const input=await screen.findByRole('textbox',{name:'Message Solum'})
    await waitFor(()=>expect((input as HTMLTextAreaElement).disabled).toBe(false))
    expect(screen.queryByRole('checkbox')).toBeNull()
    fireEvent.click(screen.getByRole('button',{name:'Options'}))
    expect(screen.getByText('Only on this computer')).toBeTruthy()
    const model=await screen.findByRole('combobox',{name:'Chat model'})
    expect(model.textContent).not.toContain('Cloud (Ollama)')
    expect(model.textContent).not.toContain('Claude')
    expect(within(within(model).getByRole('group',{name:'Ollama'})).getByRole('option',{name:'Test'})).toBeTruthy()
    fireEvent.change(input,{target:{value:'invented local question'}})
    fireEvent.click(screen.getByRole('button',{name:'Ask'}))
    await waitFor(()=>expect(api.askHome).toHaveBeenCalledWith(expect.objectContaining({message:'invented local question',onDevice:true})))
  })
  it('opens the frozen screen from the overlay and takes one picture of the screen then (#954)',async()=>{
    const freeze=vi.spyOn(api,'freezeScreen').mockResolvedValue({freeze:{state:'frozen',id:'12345678-1234-4234-8234-123456789abc',at:'2027-01-02T01:30:00.000Z',app:'Browser',title:'A page',text:'Words',picture:'/9j/AAAA'}})
    vi.spyOn(api,'releaseFreeze').mockResolvedValue({released:true})
    render(<NativeTimelineWindow/>)
    await screen.findByRole('heading',{name:'No captures yet'})
    fireEvent.click(screen.getByRole('button',{name:'Freeze screen'}))
    expect(await screen.findByRole('application',{name:'Frozen screen to draw on'})).toBeTruthy()
    expect(freeze).toHaveBeenCalledExactlyOnceWith(false)
    expect(screen.queryByRole('heading',{name:'No captures yet'})).toBeNull()
  })
  it('opens straight into the frozen screen from the freeze shortcut, without the timeline first (#954)',async()=>{
    window.history.replaceState({},'','/?timeline=window&quickAsk=0&freeze=1&generation=3')
    const freeze=vi.spyOn(api,'freezeScreen').mockResolvedValue({freeze:{state:'frozen',id:'12345678-1234-4234-8234-123456789abc',at:'2027-01-02T01:30:00.000Z',app:'Browser',title:'A page',text:'Words',picture:'/9j/AAAA'}})
    vi.spyOn(api,'releaseFreeze').mockResolvedValue({released:true})
    const timeline=vi.spyOn(api,'timeline')
    render(<NativeTimelineWindow/>)
    expect(await screen.findByRole('application',{name:'Frozen screen to draw on'})).toBeTruthy()
    expect(freeze).toHaveBeenCalledExactlyOnceWith(false)
    expect(timeline).not.toHaveBeenCalled()
    expect(screen.queryByRole('heading',{name:'No captures yet'})).toBeNull()
    // It paints at once and does not wait for a timeline picture.
    await waitFor(()=>expect(nativeTimelineWindow.ready).toHaveBeenCalledOnce())
  })
  it('marks a part of the frozen screen with the free pen alone, and lifting it opens the question with the focus (#954)',async()=>{
    Object.assign(document.defaultView!,{PointerEvent:class extends MouseEvent{pointerId=1}})
    vi.spyOn(HTMLImageElement.prototype,'naturalWidth','get').mockReturnValue(1000)
    vi.spyOn(HTMLImageElement.prototype,'naturalHeight','get').mockReturnValue(500)
    vi.spyOn(Element.prototype,'getBoundingClientRect').mockReturnValue({left:0,top:0,width:1000,height:500,right:1000,bottom:500,x:0,y:0,toJSON:()=>({})} as DOMRect)
    vi.spyOn(HTMLCanvasElement.prototype,'getContext').mockReturnValue({drawImage:vi.fn()} as never)
    vi.spyOn(HTMLCanvasElement.prototype,'toDataURL').mockReturnValue('data:image/jpeg;base64,/9j/')
    vi.spyOn(api,'freezeScreen').mockResolvedValue({freeze:{state:'frozen',id:'12345678-1234-4234-8234-123456789abc',at:'2027-01-02T01:30:00.000Z',app:'Browser',title:'A page',text:'Words',picture:'/9j/AAAA'}})
    vi.spyOn(api,'releaseFreeze').mockResolvedValue({released:true})
    const take=vi.spyOn(api,'homeMoment').mockResolvedValue({attachment:{id:'text-1',name:'A page.txt',kind:'file'},picture:{id:'part-1',name:'A page.jpg',kind:'image'}} as never)
    render(<NativeTimelineWindow/>)
    await screen.findByRole('heading',{name:'No captures yet'})
    fireEvent.click(screen.getByRole('button',{name:'Freeze screen'}))
    const svg=await screen.findByRole('application',{name:'Frozen screen to draw on'})
    fireEvent.load(svg.parentElement!.querySelector('img')!)
    // The question panel loads the shared draft on its own; the pen can hand over a mark only once the field is ready.
    await waitFor(()=>expect((screen.getByRole<HTMLTextAreaElement>('textbox',{name:'Message Solum',hidden:true})).disabled).toBe(false))
    // The pen is the one tool: no circle, arrow or highlighter to pick.
    expect(screen.queryByRole('button',{name:'Circle'})).toBeNull()
    expect(screen.queryByRole('button',{name:'Arrow'})).toBeNull()
    expect(screen.queryByRole('button',{name:'Highlighter'})).toBeNull()
    const pointer=(type:'pointerDown'|'pointerMove'|'pointerUp',x:number,y:number)=>fireEvent[type](svg,{clientX:x,clientY:y,button:0,pointerId:1})
    pointer('pointerDown',200,100);pointer('pointerMove',600,300);pointer('pointerUp',600,300)
    await waitFor(()=>expect(take).toHaveBeenCalledExactlyOnceWith('12345678-1234-4234-8234-123456789abc',expect.objectContaining({region:{x:0.2,y:0.2,width:0.4,height:0.4}})))
    const field=await screen.findByRole<HTMLTextAreaElement>('textbox',{name:'Message Solum'})
    await waitFor(()=>expect(document.activeElement).toBe(field))
    expect(document.querySelector('.screen-freeze')!.getAttribute('data-stage')).toBe('ask')
    expect(screen.getByText('Marked: 20% to 60% from the left, 20% to 60% from the top.')).toBeTruthy()
  })
  it('takes only a height of the menu bar that can be one',()=>{
    expect(['?top=24','?top=-5','?top=99999','?top=NaN',''].map(search=>timelineTop(search))).toEqual([24,0,300,0,0])
  })
})
