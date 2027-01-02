// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest'
import { api, type RecoveryState } from './api'
import { AfterStop } from './components/AfterStop'
import { RecoveryPanel } from './components/RecoveryPanel'
import { initializeI18n, translate } from './i18n'

const at='2026-12-28T10:00:00.000Z', reason={kind:'TypeError',place:'outside',version:'0.1.0'}
const state=(more:Partial<RecoveryState>={}):RecoveryState=>({safeMode:{on:false},running:true,uncleanShutdown:true,crashes:[],errors:[],restartRequired:false,...more})
const work=[{kind:'home',title:'What is due?'},{kind:'task',recordId:'t',title:'Compare the offers'},{kind:'recording',recordId:'m',title:'Bank'},{kind:'import',what:'reprise'},
  {kind:'job',job:{id:'nightly_maintenance',type:'nightly_maintenance',name:'Nightly Memory Maintenance'}}] satisfies NonNullable<RecoveryState['stop']>['work']
const stop=(more:Partial<NonNullable<RecoveryState['stop']>>={})=>({id:at,at,work,tell:true,closed:false,...more}) as NonNullable<RecoveryState['stop']>
const go=vi.fn(), openLog=vi.fn(), changed=vi.fn(async()=>{})
const settle=()=>act(async()=>{ await Promise.resolve() })
const button=(name:string|RegExp)=>screen.getByRole('button',{name})
const answer=(recovery:RecoveryState)=>vi.spyOn(api,'recovery').mockResolvedValue({recovery})
let see:MockInstance<typeof api.seeStop>, safe:MockInstance<typeof api.setSafeMode>
beforeEach(()=>{
  vi.clearAllMocks();localStorage.clear();act(()=>initializeI18n().setPreference('en'))
  see=vi.spyOn(api,'seeStop').mockResolvedValue({recovery:state()})
  safe=vi.spyOn(api,'setSafeMode').mockImplementation(async on=>({recovery:state({safeMode:on?{on,source:'file'}:{on}})}))
})
afterEach(()=>{cleanup();vi.restoreAllMocks()})
const show=async(asked=0)=>{ const view=render(<AfterStop asked={asked} fresh={1} go={go} openLog={openLog} changed={changed}/>);await settle();return view }

describe('after a crash',()=>{
  it('names what was cut off, each with its way on, tells solumd that it is told, and closes for good',async()=>{
    answer(state({stop:stop()}));await show()
    const items=within(screen.getByRole('status',{name:'After a crash'})).getAllByRole('listitem').map(item=>item.textContent)
    expect(items).toEqual([expect.stringMatching(/^What is due\?It was not sent again/),expect.stringMatching(/^Compare the offersOpen the task and press “Run again”/),expect.stringMatching(/^BankWhat was recorded/),
      expect.stringMatching(/^Import from RepriseStart it again/),expect.stringMatching(/^Nightly Memory MaintenanceIt runs again/)])
    expect(see).toHaveBeenCalledExactlyOnceWith(at,'told')
    for (const name of [/^Open Home: /,/^Open the record: /,/^Open Meetings: /,/^Open Settings: /,/^Open Scheduler: /]) fireEvent.click(button(name))
    expect(go.mock.calls).toEqual([['Home',undefined],['One DB','t'],['Meetings','m'],['Import',undefined],['Scheduler',undefined]])
    fireEvent.click(button('View log'));expect(openLog).toHaveBeenCalledOnce()
    // None of the buttons sends or starts anything.
    expect(safe).not.toHaveBeenCalled()
    fireEvent.click(button('Got it'));await settle()
    expect(screen.queryByRole('status')).toBeNull();expect(see).toHaveBeenLastCalledWith(at,'closed');expect(changed).toHaveBeenCalledOnce()
  })

  it('says of a job with one time only that it needs a new one, and names the reading of Notion',async()=>{
    answer(state({stop:stop({work:[{kind:'job',job:{id:'own-1',type:'own',name:'Look at the lease'},over:true},{kind:'job',job:{id:'own-2',type:'own',name:'Plan of the day'}},{kind:'import',what:'notion'}]})}));await show()
    expect(screen.getAllByRole('listitem').map(item=>item.textContent)).toEqual([expect.stringMatching(/^Look at the leaseIt had only this one time/),expect.stringMatching(/^Plan of the dayIt runs again/),expect.stringMatching(/^Read from NotionStart it again/)])
  })

  it('says nothing by itself when nothing was cut off or it was told before, and shows it again from the bell',async()=>{
    for (const quiet of [state(),state({stop:stop({work:[]})}),state({stop:stop({tell:false})})]) { answer(quiet);await show();expect(screen.queryByRole('status')).toBeNull();cleanup() }
    expect(see).not.toHaveBeenCalled()
    answer(state({stop:stop({tell:false,closed:true})}))
    const view=await show()
    view.rerender(<AfterStop asked={1} fresh={1} go={go} openLog={openLog} changed={changed}/>);await settle()
    expect(screen.getAllByRole('listitem')).toHaveLength(5);expect(document.activeElement).toBe(screen.getByRole('status'))
  })

  it('asks about safe mode first after two of them, until one of both is chosen',async()=>{
    for (const [name,on] of [['Start in safe mode',true],['Start everything',false]] as const) {
      answer(state({safeMode:{on:true,source:'question'},stop:stop({work:work.slice(0,1)})}));await show()
      expect(screen.getByRole('alert').textContent).toMatch(/^Solum stopped twice within a few minutes.*they wait until you choose.*What is due\?/)
      expect(screen.queryByRole('button',{name:'Got it'})).toBeNull()
      fireEvent.click(button(name));await settle()
      expect(safe).toHaveBeenLastCalledWith(on);expect(screen.queryByRole('alert')).toBeNull()
      cleanup()
    }
  })

  it('keeps the question when the answer did not arrive',async()=>{
    answer(state({safeMode:{on:true,source:'question'}}));safe.mockRejectedValueOnce(new Error('No connection'));await show()
    fireEvent.click(button('Start in safe mode'));await settle()
    expect(within(screen.getByRole('alert',{name:'After a crash'})).getByRole('alert').textContent).toBe('No connection')
    expect(button('Start in safe mode')).toBeTruthy()
  })
})

describe.each(['en','ko','ja'] as const)('the place in the settings (%s)',locale=>{
  const t=(key:Parameters<typeof translate>[1])=>translate(locale,key)
  beforeEach(()=>act(()=>initializeI18n().setPreference(locale)))
  it('switches safe mode on and off, and shows, copies and empties the log',async()=>{
    const write=vi.fn(async(_:string)=>{});vi.stubGlobal('navigator',Object.assign(Object.create(navigator),{clipboard:{writeText:write}}))
    answer(state({crashes:[{at,kind:'unclean_stop',reason},{at:'2026-12-29T10:00:00.000Z',kind:'unclean_stop'}],errors:[{at,...reason,count:2,fatal:true},{at,kind:'RangeError',place:'HomeView',version:'0.1.0',count:3,from:'app'}]}))
    const clear=vi.spyOn(api,'clearCrashLog').mockResolvedValue({recovery:state()})
    render(<RecoveryPanel changed={changed}/>);await settle()
    const toggle=screen.getByRole('switch',{name:t('Safe mode')})
    for (const on of [true,false]) { fireEvent.click(toggle);await settle();expect(safe).toHaveBeenLastCalledWith(on);expect(toggle.getAttribute('aria-checked')).toBe(String(on)) }
    expect(changed).toHaveBeenCalledTimes(2)
    cleanup();render(<RecoveryPanel/>);await settle()
    const log=within(screen.getByRole('region',{name:t('Crash log')})), items=log.getAllByRole('listitem').map(item=>item.textContent)
    expect(items).toHaveLength(3);expect(items[0]).toContain(t('Reason not known, such as a forced quit or a power cut.'))
    expect(items[1]).toContain('TypeError · outside · 0.1.0');expect(items[1]).toContain(t('This was in code outside Solum, such as a plugin.'))
    expect(items[2]).toContain('RangeError · HomeView · 0.1.0')
    fireEvent.click(log.getByRole('button',{name:t('Copy')}));await settle()
    expect(write.mock.calls[0]![0].split('\n')).toEqual(expect.arrayContaining([`${at} stopped without a clean end · TypeError · outside · 0.1.0`,`${at} error in the window · RangeError · HomeView · 0.1.0 · 3x`]))
    fireEvent.click(log.getByRole('button',{name:t('Empty the crash log')}));await settle()
    expect(clear).toHaveBeenCalledOnce();expect(log.queryByRole('listitem')).toBeNull();expect(log.getByText(t('No crash and no error is noted.'))).toBeTruthy()
    vi.unstubAllGlobals()
  })
})

it('cannot switch off safe mode that a variable has switched on, and asks for a restart when a plugin ran already',async()=>{
  answer(state({safeMode:{on:true,source:'environment'},restartRequired:true}));render(<RecoveryPanel/>);await settle()
  expect((screen.getByRole('switch',{name:'Safe mode'}) as HTMLButtonElement).disabled).toBe(true)
  expect(screen.getByText(/SOLUM_SAFE_MODE/)).toBeTruthy();expect(screen.getByText(/Quit Solum and open it again/)).toBeTruthy()
})
