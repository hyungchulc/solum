// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_SOLUM_SETTINGS } from '../../../packages/core/src/settings/settings'
import { api, type Bootstrap, type MemoryAdapterStatus, type MemorySearchHit, type OneDbRecord, type RecordAnswer, type RecordSearchHit } from './api'
import App from './App'
import { SchedulerView } from './components/SchedulerView'
import { SearchView } from './components/SearchView'
import { mockHome,homeConversationFixture,homeTurnFixture } from './homeTestFixture'
import { initializeI18n } from './i18n'
import { translate } from './i18n'
import { menuButton } from './menuTestFixture'
import { describeSchedule, readSchedule, writeSchedule } from './schedule'

const record=(id:string,title:string,more:Partial<OneDbRecord>={}):OneDbRecord=>({id,title,type:'note',body:'Text of '+title,status:'inbox',priority:'medium',tags:[],properties:{},provenance:'user_direct',attachments:[],createdAt:'2026-12-20T10:00:00Z',updatedAt:'2026-12-20T10:00:00Z',...more})
const hit=(recordId:string,title:string):RecordSearchHit=>({recordId,title,type:'note',at:'2026-12-20',excerpt:'…about '+title,inText:true,score:1})
const fixture=():Bootstrap=>({
  settings:{...structuredClone(DEFAULT_SOLUM_SETTINGS),general:{...DEFAULT_SOLUM_SETTINGS.general,onboardingCompleted:true}},workspaceDir:'/workspace',workspaceKey:'key',databaseRights:'private',nextRuns:{},schedulerTimeZone:'Asia/Seoul',
  budget:{limitUsd:0,spentUsd:0,callsWithoutCost:0,since:'2026-12-01T00:00:00Z',resetsAt:'2027-01-01T00:00:00Z',warning:false,usedUp:false,models:[]},
  models:[
    {id:'solum-local',name:'Solum Local',kind:'builtin',available:true,note:''},{id:'claude',name:'Claude',kind:'cli',available:true,note:''},
    {id:'ollama/small',name:'Small',kind:'local',available:true,note:''},{id:'quota',name:'Quota',kind:'builtin',available:true,note:''},
  ],
  savedViews: [], captures: {total:0,listed:0}, records:[record('a','Budget'),record('b','Trip',{bookmarkedAt:'2026-12-21T10:00:00Z'})],
  dashboards:[],evaluatedDashboards:[],activeMemorySystem:'memory-forest',memoryStatuses:[],memoryProposals:[],
  jobs:[
    {id:'nightly',name:'Nightly',type:'nightly_maintenance',schedule:'0 3 * * *',owner:'solum_daemon',enabled:false,description:''},
    {id:'theirs',name:'Theirs',type:'brief',schedule:'*/10 1-5 * * 1',owner:'external_mcp',enabled:true,description:''},
  ],runs:[],overlaps:[],channels:[],agentServices:[],
  grokBotBridge: { command: 'ssh …' }, grokBotMcpConfig:{mcpServers:{solum:{type:'http',url:''}}},exclusionRules:{excludeApps:[],excludeNotifications:{apps:[],keywords:[]}},audit:[],
  incognito: { chats: [], holds: { chats: 0, turns: 0, files: 0, unanswered: 0 }, mark: ':0' },
  capture: { supported: false, state: 'off', permission: 'unknown' },
})
const activeMemory=(instance='forest-one',kind:Bootstrap['activeMemorySystem']='memory-forest'):MemoryAdapterStatus=>({kind,instance,rootDir:'/fixture/'+instance,fileCount:1,pendingProposals:0,currentRevision:'r1'})
const memoryHit=(more:Partial<MemorySearchHit>={}):MemorySearchHit=>({path:'02-ltm/a.md',title:'Memory A',layer:'ltm',line:4,excerpt:'About memory A',system:'memory-forest',score:.72,scores:{keyword:1,hierarchy:.25,rerank:.5},...more})
const withMemory=(memory=activeMemory()):Bootstrap=>({...fixture(),activeMemorySystem:memory.kind,memoryStatuses:[memory]})
const refresh=vi.fn(async()=>{}), openRecord=vi.fn()
const saved={id:'s1',query:'old words',filters:{app:'Notes'},searchedAt:'2026-12-22T10:00:00Z',hitCount:1}
beforeEach(()=>{
  vi.clearAllMocks()
  window.matchMedia=vi.fn(()=>Object.assign(new EventTarget(),{matches:false})) as unknown as typeof window.matchMedia
  HTMLDialogElement.prototype.showModal=function(){this.open=true}
  HTMLDialogElement.prototype.close=function(){this.open=false}
  localStorage.clear();act(()=>initializeI18n().setPreference('en'))
  vi.spyOn(api,'searches').mockResolvedValue({searches:[saved]})
  vi.spyOn(api,'searchRecords').mockResolvedValue({hits:[hit('a','Budget')]})
  vi.spyOn(api,'search').mockResolvedValue([])
  const sessions=new Map<string,Awaited<ReturnType<typeof api.createLocalSearch>>>()
  vi.spyOn(api,'createLocalSearch').mockImplementation(async(workspaceKey,query,filters,signal,instance,includeMemory)=>{
    const system=instance==='wiki'?'llm-wiki':instance?.startsWith('plugin')?'custom:notes':'memory-forest'
    const [records,memory]=await Promise.allSettled([api.searchRecords(query,filters,signal),includeMemory ? api.search(query,signal!,instance):Promise.resolve([])])
    const session={sessionId:'fixture-'+(sessions.size+1),workspaceKey,query,filters,createdAt:'2026-12-22T10:00:00Z',
      records:records.status==='fulfilled'?records.value.hits:[],recordProblem:records.status==='rejected',
      memory:{system:system as Bootstrap['activeMemorySystem'],instance,hits:memory.status==='fulfilled'?memory.value.filter(x=>x.system===system):[],skipped:!includeMemory,problem:memory.status==='rejected'}}
    sessions.set(session.sessionId,session);return session
  })
  vi.spyOn(api,'rememberLocalSearch').mockResolvedValue({search:saved})
})
afterEach(()=>{cleanup();vi.restoreAllMocks();openRecord.mockClear()})

const button=(name:string|RegExp)=>screen.getByRole('button',{name})
const type=(text:string)=>fireEvent.change(screen.getByRole('searchbox',{name:'Search records and memory'}),{target:{value:text}})
const open=async(props:Partial<Parameters<typeof SearchView>[0]>={})=>{
  const view=render(<SearchView data={fixture()} refresh={refresh} visible openRecord={openRecord} {...props}/>)
  await screen.findByText('old words')
  return view
}

describe('Search',()=>{
  it('says when new records are still missing, and searches again on request',async()=>{
    const answer=await api.createLocalSearch('key','budget',{});vi.mocked(api.createLocalSearch).mockResolvedValueOnce({...answer,indexing:41_000})
    await open();type('budget');fireEvent.click(button('Search'))
    const missing=await screen.findByText(/41000 left\), so some can be missing here/)
    fireEvent.click(within(missing).getByRole('button',{name:'Search'}))
    await waitFor(()=>expect(screen.queryByText(/missing here/)).toBeNull())
    expect(vi.mocked(api.createLocalSearch).mock.calls.at(-1)!.slice(0,3)).toEqual(['key','budget',{}])
    expect(screen.getByText('…about Budget')).toBeTruthy()
  })

  it('searches with the chosen filters and leaves the models alone',async()=>{
    const ask=vi.spyOn(api,'ask');await open();type(' budget ')
    fireEvent.click(screen.getByText('Record filters'));fireEvent.change(screen.getByRole('combobox',{name:'Type'}),{target:{value:'note'}})
    fireEvent.change(screen.getByLabelText('From'),{target:{value:'2026-12-01'}})
    fireEvent.click(button('Search'))
    expect(await screen.findByText('…about Budget')).toBeTruthy()
    expect(api.searchRecords).toHaveBeenCalledWith('budget',{type:'note',since:'2026-12-01'},expect.any(AbortSignal))
    expect(ask).not.toHaveBeenCalled()
    fireEvent.click(button('Budget'));expect(openRecord).toHaveBeenCalledExactlyOnceWith('a')
  })
  it('one explicit Search finds records and pinned active memory, keeps the scores and opens the exact source',async()=>{
    const openMemory=vi.fn(),ask=vi.spyOn(api,'ask')
    vi.mocked(api.search).mockResolvedValue([memoryHit(),memoryHit({system:'llm-wiki',title:'Wrong memory'})])
    await open({data:withMemory(),openMemory});type(' budget ')
    expect(api.search).not.toHaveBeenCalled()
    fireEvent.click(button('Search'))
    await screen.findByText('About memory A')
    expect(api.search).toHaveBeenCalledExactlyOnceWith('budget',expect.any(AbortSignal),'forest-one')
    expect(api.searchRecords).toHaveBeenCalledExactlyOnceWith('budget',{},expect.any(AbortSignal))
    expect(ask).not.toHaveBeenCalled()
    expect(screen.queryByText('Wrong memory')).toBeNull()
    expect(screen.getByText('…about Budget')).toBeTruthy()
    const details=screen.getByText('Score details').closest('details')!
    expect(details.open).toBe(false)
    expect(within(details).getAllByRole('progressbar',{hidden:true}).map(bar=>[bar.getAttribute('aria-label'),(bar as HTMLProgressElement).value])).toEqual([['Words',1],['Names and links',.25],['Words close together',.5]])
    expect(details.textContent).toContain('02-ltm/a.md · Line 4')
    expect(details.textContent).toContain('Total: 72')
    fireEvent.click(button('Memory A'));expect(openMemory).toHaveBeenCalledWith(memoryHit(),'forest-one')
  })
  it('discards stale memory, including a switch away and back, and never searches automatically',async()=>{
    let finish: (hits:MemorySearchHit[])=>void=()=>{}
    vi.mocked(api.search).mockImplementationOnce(()=>new Promise(resolve=>{finish=resolve})).mockResolvedValue([memoryHit()])
    const data=withMemory(),view=await open({data})
    type('budget');fireEvent.click(button('Search'))
    const signal=vi.mocked(api.search).mock.lastCall![1]
    view.rerender(<SearchView data={withMemory(activeMemory('wiki','llm-wiki'))} refresh={refresh} visible openRecord={openRecord}/>)
    expect(signal.aborted).toBe(true)
    await act(async()=>finish([memoryHit()]))
    expect(screen.queryByText('About memory A')).toBeNull()
    view.rerender(<SearchView data={data} refresh={refresh} visible openRecord={openRecord}/>)
    expect(api.search).toHaveBeenCalledTimes(1)
    fireEvent.click(button('Search'));await screen.findByText('About memory A')
    view.rerender(<SearchView data={withMemory(activeMemory('wiki','llm-wiki'))} refresh={refresh} visible openRecord={openRecord}/>)
    expect(screen.queryByText('About memory A')).toBeNull()
    view.rerender(<SearchView data={data} refresh={refresh} visible openRecord={openRecord}/>)
    expect(screen.queryByText('About memory A')).toBeNull()
    expect(screen.getByText('The active memory changed. Search again for current pages.')).toBeTruthy()
  })
  it('preserves partial record matches if memory fails, and stops ignored pending results',async()=>{
    vi.mocked(api.search).mockRejectedValueOnce(Object.assign(new Error('Memory moved'),{status:409}))
    await open({data:withMemory()});type('budget');fireEvent.click(button('Search'))
    expect(await screen.findByText('Local search could not read some memory pages.')).toBeTruthy()
    expect(screen.getByText('…about Budget')).toBeTruthy()
    let finish:(hits:MemorySearchHit[])=>void=()=>{}
    vi.mocked(api.search).mockImplementationOnce(()=>new Promise(resolve=>{finish=resolve}))
    type('more');fireEvent.click(button('Search'));fireEvent.click(button('Stop'))
    expect(vi.mocked(api.search).mock.lastCall![1].aborted).toBe(true)
    await act(async()=>finish([memoryHit()]))
    expect(screen.queryByText('About memory A')).toBeNull()
  })
  it('does not search unavailable memory or an unapproved plugin; plugin consent is instance-bound',async()=>{
    const plugin=activeMemory('plugin-one','custom:notes'), view=await open({data:withMemory(plugin)})
    vi.mocked(api.search).mockResolvedValue([memoryHit({system:'custom:notes',score:12.5,scores:undefined})])
    type('budget');fireEvent.click(button('Search'));await screen.findByText('Memory was not searched. Check the active memory and search again.')
    expect(api.search).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('checkbox',{name:/Also search/}));fireEvent.click(button('Search'))
    await screen.findByText('About memory A')
    expect(api.search).toHaveBeenCalledExactlyOnceWith('budget',expect.any(AbortSignal),'plugin-one')
    expect(screen.getByText('Score details').closest('details')!.textContent).toContain('This memory ranks its pages itself.Total: 12.5')
    view.rerender(<SearchView data={withMemory(activeMemory('plugin-two','custom:notes'))} refresh={refresh} visible openRecord={openRecord}/>)
    expect((screen.getByRole('checkbox',{name:/Also search/}) as HTMLInputElement).checked).toBe(false)
    fireEvent.click(button('Search'));await screen.findByText('Memory was not searched. Check the active memory and search again.')
    expect(api.search).toHaveBeenCalledTimes(1)
    view.rerender(<SearchView data={withMemory({...activeMemory(),unavailableDir:'/away'})} refresh={refresh} visible openRecord={openRecord}/>)
    fireEvent.click(button('Search'));await screen.findByText('Memory was not searched. Check the active memory and search again.')
    expect(api.search).toHaveBeenCalledTimes(1)
  })
  it('replays saved record searches without asking a model or running memory',async()=>{
    const ask=vi.spyOn(api,'ask')
    vi.spyOn(api,'reopenSearch').mockResolvedValue({search:saved,hits:[hit('a','Budget')]})
    await open({data:withMemory()});fireEvent.click(button(/^old words/));await screen.findByText(/found on Dec 22/)
    expect(api.search).not.toHaveBeenCalled()
    expect(ask).not.toHaveBeenCalled()
  })
  it('also opens and marks an older capture, which the app does not hold, at its moment in the timeline',async()=>{
    const old=(more={})=>record('old','A page',{type:'capture',body:'All of the page',...more})
    const capture={...hit('old','A page'),type:'capture' as const}
    vi.mocked(api.searchRecords).mockResolvedValue({hits:[hit('a','Budget'),capture,hit('gone','Deleted')]})
    const recordsOf=vi.spyOn(api,'recordsOf').mockResolvedValue({records:[old()]}),mark=vi.spyOn(api,'bookmark').mockResolvedValue({record:old()})
    const openCapture=vi.fn(),data=fixture(),view=await open({data,openCapture});type('page');fireEvent.click(button('Search'))
    await waitFor(()=>expect((button('A page') as HTMLButtonElement).disabled).toBe(false))
    await waitFor(()=>expect(button('Bookmark A page')).toBeTruthy())
    expect([recordsOf.mock.calls,(button('Deleted') as HTMLButtonElement).disabled]).toEqual([[[['old','gone']]],true])
    fireEvent.click(button('Bookmark A page'));await waitFor(()=>expect(refresh).toHaveBeenCalled());expect(mark).toHaveBeenCalledWith('old',true)
    // The moment is its own group, and opens in the timeline, not in a form of One DB (#957).
    expect(within(screen.getByRole('region',{name:'Moments'})).getByRole('button',{name:'A page'})).toBeTruthy()
    fireEvent.click(button('A page'));expect(openCapture).toHaveBeenLastCalledWith(capture)
    expect(openRecord).not.toHaveBeenCalled()
    // With the star, it is among the bookmarks, and opens at its moment too.
    view.rerender(<SearchView data={{...data,records:[...data.records,old({bookmarkedAt:'2026-12-22T10:00:00Z'})]}} refresh={refresh} visible openRecord={openRecord} openCapture={openCapture}/>)
    await waitFor(()=>expect(recordsOf).toHaveBeenLastCalledWith(['gone']))
    fireEvent.click(button('Close results'))
    const bookmarks=screen.getByRole('heading',{name:'Bookmarks'}).closest('section')!
    fireEvent.click(within(bookmarks).getByRole('button',{name:/^A page/}))
    expect(openCapture).toHaveBeenLastCalledWith(expect.objectContaining({recordId:'old',type:'capture'}))
  })
  it('shows a found capture at its moment in the timeline, and says when there may be more than it shows',async()=>{
    const openCapture=vi.fn(),capture={...hit('old','A page'),type:'capture' as const,at:'2026-12-20T10:00:00Z'}
    vi.spyOn(api,'recordsOf').mockResolvedValue({records:[record('old','A page',{type:'capture'})]})
    vi.mocked(api.searchRecords).mockResolvedValue({hits:[capture,hit('a','Budget')]})
    await open({openCapture});type('page');fireEvent.click(button('Search'))
    fireEvent.click(await screen.findByRole('button',{name:'Open in Timeline'}))
    expect(openCapture).toHaveBeenCalledExactlyOnceWith(capture)
    expect(screen.queryByText(/^Only the best/)).toBeNull()
    vi.mocked(api.searchRecords).mockResolvedValue({hits:Array.from({length:50},(_,i)=>hit('n'+i,'Found '+i))})
    fireEvent.click(button('Search'));await screen.findByText(/^Only the best 50 records are shown/)
  })
  it('opens a search of a question about meetings again, with its filters in view, and can search with them',async()=>{
    // A question can be saved with a filter that this page does not have.
    const meetings={...saved,filters:{type:'event' as const,meeting:true as const}}
    vi.mocked(api.searches).mockResolvedValue({searches:[meetings]});vi.spyOn(api,'reopenSearch').mockResolvedValue({search:meetings,hits:[hit('a','Budget')]})
    await open();fireEvent.click(button(/^old words/));await screen.findByText(/Memory pages are not kept with a search/)
    expect((screen.getByRole('combobox',{name:'Type'}) as HTMLSelectElement).value).toBe('event')
    expect(screen.getByText('Record filters').closest('details')!.open).toBe(true)
    fireEvent.click(button('Search'))
    await waitFor(()=>expect(api.createLocalSearch).toHaveBeenCalledWith('key','old words',{type:'event'},expect.any(AbortSignal),undefined,false))
  })
  it('says so when the memory changes during a search, instead of showing nothing',async()=>{
    vi.mocked(api.search).mockImplementation(()=>new Promise(()=>{}))
    const view=await open({data:withMemory()});type('budget');fireEvent.click(button('Search'));await screen.findByText('Searching…')
    view.rerender(<SearchView data={withMemory({...activeMemory(),currentRevision:'r2'})} refresh={refresh} visible openRecord={openRecord}/>)
    expect((await screen.findByRole('alert')).textContent).toBe('The active memory changed. Search again for current pages.')
    expect(screen.queryByText('Searching…')).toBeNull()
  })
  it('forgets what was looked for in incognito when that ends',async()=>{
    const secret:Bootstrap={...fixture(),incognito:{...fixture().incognito,session:{id:'s',reads:true,since:'2026-12-22T10:00:00Z'}} as Bootstrap['incognito']}
    const view=await open({data:secret});type('budget');fireEvent.click(button('Search'));await screen.findByText('…about Budget')
    expect(screen.getByText(/so this search is not kept/)).toBeTruthy()
    view.rerender(<SearchView data={fixture()} refresh={refresh} visible openRecord={openRecord}/>)
    expect(screen.queryByText('…about Budget')).toBeNull()
    expect((screen.getByRole('searchbox',{name:'Search records and memory'}) as HTMLInputElement).value).toBe('')
  })
  it('reopens and forgets searches',async()=>{
    vi.spyOn(api,'reopenSearch').mockResolvedValue({search:saved,hits:[hit('a','Budget')]})
    const forget=vi.spyOn(api,'forgetSearches').mockResolvedValue({forgotten:1})
    await open();fireEvent.click(button(/^old words/))
    expect(await screen.findByText(/found on Dec 22, 2026/)).toBeTruthy()
    expect((screen.getByLabelText('App') as HTMLInputElement).value).toBe('Notes');expect(api.searchRecords).not.toHaveBeenCalled()
    fireEvent.click(button('Close results'))
    await act(async()=>{fireEvent.click(button('Forget old words'))});expect(forget).toHaveBeenLastCalledWith('s1')
    await act(async()=>{fireEvent.click(button('Forget all'))});expect(forget).toHaveBeenLastCalledWith(undefined)
  })
  it('bookmarks a result and lists bookmarks',async()=>{
    const bookmark=vi.spyOn(api,'bookmark').mockResolvedValue({record:record('a','Budget')})
    await open();expect(button('Bookmark Trip').getAttribute('aria-pressed')).toBe('true')
    await act(async()=>{fireEvent.click(button('Bookmark Trip'))});expect(bookmark).toHaveBeenLastCalledWith('b',false)
    type('budget');fireEvent.click(button('Search'));await screen.findByText('…about Budget')
    await act(async()=>{fireEvent.click(button('Bookmark Budget'))});expect(bookmark).toHaveBeenLastCalledWith('a',true)
  })
  it('has one composer for a lookup question and never opens a separate search panel or sends while typing',async()=>{
    vi.spyOn(api,'bootstrap').mockImplementation(async()=>{const data=withMemory();return {...data,settings:{...data.settings,models:{...data.settings.models,routingMode:'manual',defaultProvider:'claude'}}}})
    const daemon=mockHome()
    render(<App/>);await screen.findByRole('heading',{name:'Home'})
    const composer=screen.getByRole('textbox',{name:'Message Solum'}) as HTMLTextAreaElement
    await waitFor(()=>expect(menuButton('Provider').disabled).toBe(false))
    fireEvent.change(composer,{target:{value:'quarterly budget'}})
    expect(screen.queryByRole('button',{name:'Find records and memory'})).toBeNull()
    expect(screen.queryByRole('searchbox',{name:'Search records and memory'})).toBeNull()
    expect(daemon.ask).not.toHaveBeenCalled();expect(api.createLocalSearch).not.toHaveBeenCalled()
    fireEvent.click(button('Send message'))
    await waitFor(()=>expect(daemon.ask).toHaveBeenCalledTimes(1))
    expect(daemon.ask.mock.lastCall![0]).toMatchObject({message:'quarterly budget'})
  })
  it('opens with all results from the command palette, shows what is pressed over them, and goes back to where it began',async()=>{
    HTMLElement.prototype.scrollIntoView=vi.fn()
    vi.spyOn(api,'bootstrap').mockImplementation(async()=>withMemory())
    vi.spyOn(api,'memoryPages').mockImplementation(async instance=>({instance,readOnly:false,listed:true,pages:[],dailyNotes:[],dailyFolder:'05-daily'}))
    const page=vi.spyOn(api,'memoryPage').mockImplementation(async(instance,path)=>({instance,path,title:'Memory A',layer:'ltm',content:'# Memory A',seen:'',readOnly:false,listed:true,links:[],backlinks:[],backlinkCount:0}))
    vi.mocked(api.search).mockResolvedValue([memoryHit()])
    const daemon=mockHome();render(<App/>);await screen.findByRole('heading',{name:'Home'})
    fireEvent.click(within(screen.getByRole('navigation')).getByRole('button',{name:'Rules'}))
    const palette=async()=>{fireEvent.keyDown(window,{key:'k',ctrlKey:true});return within(await screen.findByRole('dialog',{name:'Command palette'}))}
    let inside=await palette()
    // Nothing to show all of yet.
    expect(inside.queryByRole('option',{name:/^Show all results/})).toBeNull()
    fireEvent.change(inside.getByRole('combobox'),{target:{value:' budget '}})
    await inside.findByRole('option',{name:/Memory A/})
    // The last one, and not the one that Enter takes by itself.
    const all=inside.getAllByRole('option').at(-1)!
    expect([all.textContent,all.getAttribute('aria-selected')]).toEqual([expect.stringMatching(/^Show all resultsbudgetCtrl\+Enter$/),'false'])
    expect(api.rememberLocalSearch).not.toHaveBeenCalled()
    fireEvent.keyDown(inside.getByRole('combobox'),{key:'Enter',ctrlKey:true})
    await screen.findByRole('heading',{name:'Search',level:1})
    expect((screen.getByRole('searchbox',{name:'Search records and memory'}) as HTMLInputElement).value).toBe('budget')
    await screen.findByText('…about Budget')
    expect(api.createLocalSearch).toHaveBeenCalledExactlyOnceWith('key','budget',{},expect.any(AbortSignal),'forest-one',true)
    expect(api.rememberLocalSearch).toHaveBeenCalledTimes(1)
    // A page of the memory and a record lie over the results, which are as they were after that.
    fireEvent.click(button('Memory A'))
    const memory=within(await screen.findByRole('dialog',{name:'Memory'}));await waitFor(()=>expect(page).toHaveBeenCalledWith('forest-one','02-ltm/a.md'))
    fireEvent.click(memory.getByRole('button',{name:'Close'}))
    fireEvent.click(button('Budget'));fireEvent.click(within(await screen.findByRole('dialog',{name:'Edit record'})).getByRole('button',{name:'Close'}))
    await waitFor(()=>expect(screen.queryByRole('dialog')).toBeNull());expect(screen.getByRole('heading',{level:1}).textContent).toBe('Search')
    expect(screen.getByText('…about Budget').closest('[hidden]')).toBeNull();expect(api.createLocalSearch).toHaveBeenCalledTimes(1)
    fireEvent.click(button('Back'));await screen.findByRole('heading',{name:'Rules',level:1})
    // Without words: as it was left, with the field ready.
    inside=await palette();fireEvent.change(inside.getByRole('combobox'),{target:{value:'recent searches'}})
    fireEvent.click(await inside.findByRole('option',{name:'Search records and memory'}))
    await screen.findByRole('heading',{name:'Search',level:1})
    await waitFor(()=>expect(document.activeElement).toBe(screen.getByRole('searchbox',{name:'Search records and memory'})))
    expect(api.createLocalSearch).toHaveBeenCalledTimes(1)
    fireEvent.click(button('Close results'));expect(screen.getByRole('button',{name:/^old words/})).toBeTruthy()
    expect(daemon.ask).not.toHaveBeenCalled()
  })

  it('keeps canonical conversation history across views and filters One DB by bookmark',async()=>{
    vi.spyOn(api,'bootstrap').mockImplementation(async()=>fixture())
    const daemon=mockHome('key',{conversation:homeConversationFixture(),turns:[homeTurnFixture('Budget lookup',{reply:'Fixture answer'})]})
    render(<App/>);await screen.findByRole('heading',{name:'Home'})
    const go=(name:string)=>fireEvent.click(within(screen.getByRole('navigation')).getByRole('button',{name}))
    expect(within(screen.getByRole('navigation')).queryByRole('button',{name:'Search'})).toBeNull()
    await screen.findByText('Fixture answer')
    go('One DB');expect(screen.getByRole('button',{name:'Budget'})).toBeTruthy()
    fireEvent.click(button('Bookmarks'));expect(screen.queryByRole('button',{name:'Budget'})).toBeNull();expect(screen.getByRole('button',{name:'Trip'})).toBeTruthy()
    go('Home');expect((await screen.findByText('Fixture answer')).closest('[hidden]')).toBeNull();expect(daemon.ask).not.toHaveBeenCalled()
  })
})

describe('schedules',()=>{
  const words=(schedule:string,locale:'en'|'ko'='en')=>describeSchedule(schedule,locale,(key,params)=>translate(locale,key,params)).replace(/\s/g,' ')
  it('reads and writes the same schedule, and says it in words',()=>{
    for(const schedule of ['0 3 * * *','5 23 * * 0','15 * * * *','@memory-change','*/10 1-5 * * 1','0 0 29 2 *','0 9 * * 1,2']) expect(writeSchedule(readSchedule(schedule))).toBe(schedule)
    expect(words('0 3 * * *')).toBe('Every day at 3:00 AM');expect(words('5 23 * * 7')).toBe('Every Sunday at 11:05 PM')
    expect(words('5 * * * *')).toBe('Every hour at :05');expect(words('@memory-change')).toBe('When memory changes')
    expect(words('*/10 1-5 * * 1')).toBe('*/10 1-5 * * 1');expect(words('61 3 * * *')).toBe('61 3 * * *')
    expect(words('30 9 * * 1','ko')).toBe('매주 월요일 오전 9:30')
  })
  it('never turns a wrong minute into another one',async()=>{
    const schedule=vi.spyOn(api,'schedule').mockResolvedValue({job:fixture().jobs[0]})
    render(<SchedulerView data={fixture()} refresh={refresh}/>);fireEvent.click(button('Change the schedule of Nightly'))
    fireEvent.change(screen.getByLabelText('Runs'),{target:{value:'hour'}})
    const minute=screen.getByLabelText('Minute') as HTMLInputElement
    for(const wrong of ['100','60','-1','1.5','']){
      fireEvent.change(minute,{target:{value:wrong}});expect(minute.value).toBe(wrong)
      fireEvent.click(button('Save schedule'));expect(minute.checkValidity()).toBe(false)
    }
    expect(schedule).not.toHaveBeenCalled()
    fireEvent.change(minute,{target:{value:'59'}});await act(async()=>{fireEvent.click(button('Save schedule'))})
    expect(schedule).toHaveBeenCalledExactlyOnceWith('nightly','59 * * * *')
  })
  it('changes when a job runs, and keeps the form open when that is refused',async()=>{
    const schedule=vi.spyOn(api,'schedule').mockRejectedValueOnce(new Error('Invalid schedule')).mockResolvedValue({job:fixture().jobs[0]})
    render(<SchedulerView data={fixture()} refresh={refresh}/>)
    expect(screen.queryByRole('button',{name:'Change the schedule of Theirs'})).toBeNull()
    fireEvent.click(button('Change the schedule of Nightly'))
    const dialog=within(screen.getByRole('dialog'))
    expect((dialog.getByLabelText('Time') as HTMLInputElement).value).toBe('03:00')
    expect(dialog.getByText(/Asia\/Seoul/)).toBeTruthy();expect(dialog.getByText(/This job is off/)).toBeTruthy()
    fireEvent.change(dialog.getByLabelText('Runs'),{target:{value:'week'}});fireEvent.change(dialog.getByLabelText('Day'),{target:{value:'5'}});fireEvent.change(dialog.getByLabelText('Time'),{target:{value:'18:30'}})
    fireEvent.click(button('Save schedule'));expect(await dialog.findByRole('alert')).toBeTruthy()
    expect(schedule).toHaveBeenCalledWith('nightly','30 18 * * 5')
    fireEvent.click(button('Save schedule'));await waitFor(()=>expect(screen.queryByRole('dialog')).toBeNull())
  })
})
