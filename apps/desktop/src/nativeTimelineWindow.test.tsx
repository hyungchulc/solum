// @vitest-environment jsdom
import {cleanup,render,screen,waitFor} from '@testing-library/react'
import {afterEach,beforeEach,describe,expect,it,vi} from 'vitest'
import {api} from './api'
import {DEFAULT_SOLUM_SETTINGS} from '../../../packages/core/src/settings/settings'
import {NativeTimelineWindow} from './components/NativeTimelineWindow'
import {nativeTimelineWindow,timelineInsets} from './nativeTimelineWindow'

const context=(workspaceKey:string)=>({workspaceKey,shortcut:'CommandOrControl+Shift+Space',language:'en' as const,appearance:DEFAULT_SOLUM_SETTINGS.appearance})
beforeEach(()=>{
  HTMLDialogElement.prototype.showModal=function(){this.open=true}
  HTMLDialogElement.prototype.close=function(){this.open=false}
  window.matchMedia=vi.fn(()=>Object.assign(new EventTarget(),{matches:false})) as unknown as typeof window.matchMedia
  vi.spyOn(api,'timelineContext').mockResolvedValue(context('fixture'))
  vi.spyOn(api,'timeline').mockResolvedValue({frames:[],older:false,newer:false})
  vi.spyOn(nativeTimelineWindow,'close').mockResolvedValue()
  vi.spyOn(nativeTimelineWindow,'takeSearch').mockResolvedValue(null)
  vi.spyOn(nativeTimelineWindow,'ready').mockResolvedValue()
})
afterEach(()=>{cleanup();vi.restoreAllMocks();vi.useRealTimers()})

describe('read-only native timeline window',()=>{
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
  it('restricts monitor inset values to finite nonnegative display padding',()=>{
    expect(timelineInsets('?top=24&right=-5&bottom=99999&left=NaN')).toEqual({top:24,right:0,bottom:300,left:0})
  })
})
