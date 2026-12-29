// @vitest-environment jsdom
import {act,cleanup,fireEvent,render,screen,waitFor} from '@testing-library/react'
import {afterEach,beforeEach,describe,expect,it,vi} from 'vitest'
import {api} from './api'
import {DEFAULT_SOLUM_SETTINGS} from '../../../packages/core/src/settings/settings'
import {NativeTimelineWindow} from './components/NativeTimelineWindow'
import {nativeTimelineWindow,timelineInsets} from './nativeTimelineWindow'

const callbacks=vi.hoisted(()=>new Map<string,(event:{payload:number})=>void>())
vi.mock('@tauri-apps/api/event',()=>({listen:vi.fn(async(name:string,handler:(event:{payload:number})=>void)=>{callbacks.set(name,handler);return()=>callbacks.delete(name)})}))
type HomeSnapshot=Awaited<ReturnType<typeof api.homeConversation>>
let home:HomeSnapshot
const context=(workspaceKey:string)=>({workspaceKey,shortcut:'CommandOrControl+Shift+Space',language:'en' as const,homeLocalOnly:false,identity:{assistantName:'',assistantIcon:'solum' as const},appearance:DEFAULT_SOLUM_SETTINGS.appearance})
beforeEach(()=>{
  HTMLDialogElement.prototype.showModal=function(){this.open=true}
  HTMLDialogElement.prototype.close=function(){this.open=false}
  window.matchMedia=vi.fn(()=>Object.assign(new EventTarget(),{matches:false})) as unknown as typeof window.matchMedia
  vi.spyOn(api,'timelineContext').mockResolvedValue(context('fixture'))
  vi.spyOn(api,'timeline').mockResolvedValue({frames:[],older:false,newer:false})
  vi.spyOn(nativeTimelineWindow,'close').mockResolvedValue()
  callbacks.clear()
  home={workspaceKey:'fixture',conversation:null,turns:[],queue:[],draft:{value:'',onDevice:false,attachmentIds:[],attachments:[],revision:0}}
  vi.spyOn(api,'homeConversation').mockImplementation(async()=>home)
  vi.spyOn(api,'saveHomeDraft').mockImplementation(async(value,onDevice,attachmentIds,expectedRevision)=>{
    if(expectedRevision!==home.draft.revision)throw new Error('stale')
    home={...home,draft:{...home.draft,value,onDevice,attachmentIds,revision:expectedRevision+1}}
    return {draft:home.draft}
  })
  vi.spyOn(api,'askHome').mockResolvedValue({} as Awaited<ReturnType<typeof api.askHome>>)
  vi.spyOn(nativeTimelineWindow,'expandHome').mockResolvedValue()
  vi.spyOn(nativeTimelineWindow,'finishClose').mockResolvedValue()
  vi.spyOn(nativeTimelineWindow,'ready').mockResolvedValue()
})
afterEach(()=>{cleanup();vi.restoreAllMocks();vi.useRealTimers()})

describe('protected native timeline window',()=>{
  it('reads minimal context, not full bootstrap or record writes, and focuses a real control when empty',async()=>{
    const full=vi.spyOn(api,'bootstrap').mockRejectedValue(new Error('must not run'))
    const record=vi.spyOn(api,'create').mockRejectedValue(new Error('must not run'))
    render(<NativeTimelineWindow/>)
    await screen.findByRole('heading',{name:'Nothing is captured yet'})
    expect(screen.getByRole('slider').tabIndex).toBe(-1)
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
    await screen.findByRole('heading',{name:'Nothing is captured yet'})
    await waitFor(()=>expect(nativeTimelineWindow.ready).toHaveBeenCalledExactlyOnceWith('dark'))
  })
  it('closes rather than displaying another workspace generation',async()=>{
    vi.mocked(api.timelineContext).mockResolvedValueOnce(context('fixture')).mockResolvedValue(context('restored'))
    render(<NativeTimelineWindow/>)
    await screen.findByRole('heading',{name:'Nothing is captured yet'})
    await waitFor(()=>expect(nativeTimelineWindow.close).toHaveBeenCalledOnce(),{timeout:2500})
    expect(screen.queryByRole('heading',{name:'Nothing is captured yet'})).toBeNull()
  })
  it('edits the shared draft and Cmd+Enter expands Home without submitting',async()=>{
    render(<NativeTimelineWindow/>)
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
    const input=await screen.findByRole('textbox',{name:'Message Solum'})
    await waitFor(()=>expect((input as HTMLTextAreaElement).disabled).toBe(false))
    fireEvent.change(input,{target:{value:'invented question'}})
    fireEvent.click(screen.getByRole('button',{name:'Ask'}))
    await waitFor(()=>expect(api.askHome).toHaveBeenCalledExactlyOnceWith({message:'invented question',modelId:'fixture-model',attachmentIds:[],onDevice:false,expectedRevision:1}))
    expect(nativeTimelineWindow.expandHome).not.toHaveBeenCalled()
  })
  it('does not send when the accepted draft model changed after clicking Ask',async()=>{
    home={...home,draft:{...home.draft,modelId:'fixture-model'}}
    let finish!:(value:{draft:HomeSnapshot['draft']})=>void
    vi.mocked(api.saveHomeDraft).mockImplementationOnce(()=>new Promise(resolve=>{finish=resolve}))
    render(<NativeTimelineWindow/>)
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
    const input=await screen.findByRole('textbox',{name:'Message Solum'})
    await waitFor(()=>expect((input as HTMLTextAreaElement).disabled).toBe(false))
    expect(screen.queryByText('Only on this computer')).toBeNull()
    fireEvent.change(input,{target:{value:'newly shareable fixture'}})
    fireEvent.click(screen.getByRole('button',{name:'Ask'}))
    await waitFor(()=>expect(api.askHome).toHaveBeenCalledWith(expect.objectContaining({message:'newly shareable fixture',onDevice:false,modelId:'claude'})))
  })
  it('inherits local-only workspace policy without a separate privacy switch',async()=>{
    vi.mocked(api.timelineContext).mockResolvedValue({...context('fixture'),homeLocalOnly:true})
    render(<NativeTimelineWindow/>)
    const input=await screen.findByRole('textbox',{name:'Message Solum'})
    await waitFor(()=>expect((input as HTMLTextAreaElement).disabled).toBe(false))
    expect(screen.queryByRole('checkbox')).toBeNull()
    expect(screen.getByText('Only on this computer')).toBeTruthy()
    fireEvent.change(input,{target:{value:'invented local question'}})
    fireEvent.click(screen.getByRole('button',{name:'Ask'}))
    await waitFor(()=>expect(api.askHome).toHaveBeenCalledWith(expect.objectContaining({message:'invented local question',onDevice:true})))
  })
  it('restricts monitor inset values to finite nonnegative display padding',()=>{
    expect(timelineInsets('?top=24&right=-5&bottom=99999&left=NaN')).toEqual({top:24,right:0,bottom:300,left:0})
  })
})
