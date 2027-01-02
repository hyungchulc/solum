// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { api, type Notice, type NoticeList } from './api'
import { NoticeCenter } from './components/NoticeCenter'
import { formatMoment, initializeI18n } from './i18n'
import { nativeNotices } from './nativeNotices'
import { openedConnection } from './openedConnection'
import { openedModels } from './openedModels'

const at='2026-12-28T10:00:00Z', job={id:'nightly',type:'nightly_maintenance' as const,name:'Nightly'}
const failed=(id:string,seen=false):Notice=>({id,at,seen,kind:'job_failed',run:'run-'+id,job,summary:'Out of reach',since:at,runs:1})
const proposal:Notice={id:'p',at,seen:false,kind:'proposal',system:'llm-wiki',title:'Travel',change:'add',authorModel:'claude'}
const go=vi.fn()
const button=(name:string|RegExp)=>screen.getByRole('button',{name})
const settle=()=>act(async()=>{ await Promise.resolve() })
beforeEach(()=>{vi.useFakeTimers();go.mockClear();localStorage.clear();act(()=>initializeI18n().setPreference('en'))})
afterEach(()=>{cleanup();vi.useRealTimers();vi.restoreAllMocks()})

it('counts what is new behind the bell, and opens the view that it is about',async()=>{
  vi.spyOn(api,'notices').mockResolvedValue({notices:[
    failed('a'),proposal,{id:'e',at,seen:true,kind:'eval_low',run:'run-e',job:{...job,name:'Search'},score:41.5,mark:60},{id:'b',at,seen:false,kind:'budget',usedUp:true,spentUsd:10,limitUsd:10}],unchecked:[]})
  const see=vi.spyOn(api,'seeNotices').mockResolvedValue({notices:[failed('a',true)],unchecked:[]})
  render(<NoticeCenter fresh={1} popups memory="llm-wiki" go={go}/>); await settle()
  // What was there before the app opened does not pop up.
  expect(screen.getByRole('status').textContent).toBe('')
  fireEvent.click(button('Notices, 3 new'))
  const items=within(screen.getByRole('region',{name:'Notices'})).getAllByRole('listitem').map(item=>item.textContent)
  // What waits for a yes comes before all news.
  expect(items).toEqual([expect.stringMatching(/^Claude Code wants to add to “Travel”Nothing is changed before your yes\./),expect.stringMatching(/^Nightly failedOut of reach/),
    expect.stringMatching(/^Search scored 41\.5%That is below your mark of 60%/),expect.stringMatching(/budget is used up\$10\.00 of \$10\.00/)])
  fireEvent.click(button('Open: Claude Code wants to add to “Travel”')); await settle()
  expect(go).toHaveBeenCalledExactlyOnceWith('Memory'); expect(see).toHaveBeenCalledExactlyOnceWith(['p'])
  expect(screen.queryByRole('region')).toBeNull()
  fireEvent.click(button('Notices')); fireEvent.keyDown(document,{key:'Escape'}); expect(screen.queryByRole('region')).toBeNull()
})

it('lists everything that waits for a yes together, each with the way to its answer, and does not pop up for a task that the chat has just shown',async()=>{
  const waiting:Notice[]=[{id:'t',at,seen:false,kind:'task_waiting',recordId:'record-1',title:'Compare two offers'},{id:'q',at,seen:false,kind:'agent_change',tool:'create_record'},
    {id:'f',at,seen:false,kind:'forest_ask',agentId:'pickle',agent:'Pickle'},proposal,{id:'u',at,seen:true,kind:'agent_change',tool:'create_record',unclear:true}]
  const get=vi.spyOn(api,'notices').mockResolvedValue({notices:[],unchecked:[]})
  vi.spyOn(api,'seeNotices').mockResolvedValue({notices:[],unchecked:[]})
  const {rerender}=render(<NoticeCenter fresh={1} popups memory="llm-wiki" go={go}/>); await settle()
  get.mockResolvedValue({notices:[failed('a',true),waiting[0]],unchecked:[]})
  rerender(<NoticeCenter fresh={2} popups memory="llm-wiki" go={go}/>); await settle()
  expect(screen.getByRole('status').textContent).toBe('')
  get.mockResolvedValue({notices:[failed('a',true),...waiting],unchecked:[]})
  rerender(<NoticeCenter fresh={3} popups={false} memory="llm-wiki" go={go}/>); await settle()
  fireEvent.click(button(/^Notices/))
  const panel=within(screen.getByRole('region',{name:'Notices'})),[asks,news]=panel.getAllByRole('list')
  expect(panel.getAllByRole('heading').map(({textContent})=>textContent)).toEqual(['Notices','Waits for your yes','News'])
  expect(within(asks!).getAllByRole('listitem').map(item=>[item.querySelector('strong')!.textContent,[...item.querySelectorAll('button')].at(-1)!.textContent])).toEqual([
    ['A task waits for you to start it','Open the record'],['An agent wants to change something','Open'],['An agent wants to read your memory','Open'],['Claude Code wants to add to “Travel”','Open']])
  expect(within(news!).getAllByRole('listitem')).toHaveLength(2)
  fireEvent.click(button('Open the record')); await settle()
  expect(go).toHaveBeenCalledExactlyOnceWith('One DB','record-1')
})

it('says once which job takes very long, that nobody knows whether it hangs, and leads to the Scheduler',async()=>{
  vi.spyOn(api,'notices').mockResolvedValue({notices:[{id:'long:r1',at,seen:false,kind:'job_long',run:'r1',job:{id:'backup',type:'backup',name:'Workspace Backup'}}],unchecked:[]})
  vi.spyOn(api,'seeNotices').mockResolvedValue({notices:[],unchecked:[]})
  render(<NoticeCenter fresh={1} popups memory="llm-wiki" go={go}/>); await settle()
  fireEvent.click(button('Notices, 1 new'))
  expect(screen.getByRole('listitem').textContent).toMatch(/^A job is taking very longWorkspace Backup has been at work.*may hang.*stop it in Live activity/)
  fireEvent.click(button('Open: A job is taking very long')); await settle()
  expect(go).toHaveBeenCalledExactlyOnceWith('Scheduler','r1','backup')
})

it('rings once for an outage, whatever is added to it, and says since when, for which jobs and what to do',async()=>{
  const outage=(runs:number,more={}):Notice=>({id:'run:r1',at,seen:false,kind:'job_failed',run:'r'+runs,job,summary:'Claude: Not logged in',since:at,runs,signIn:['Claude'],...more})
  const get=vi.spyOn(api,'notices').mockResolvedValue({notices:[],unchecked:[]}), native=vi.spyOn(nativeNotices,'observe').mockResolvedValue(undefined)
  vi.spyOn(api,'seeNotices').mockResolvedValue({notices:[],unchecked:[]})
  const {rerender}=render(<NoticeCenter fresh={0} popups memory="llm-wiki" go={go}/>); await settle()
  const popups:string[]=[]
  for(let n=1;n<=10;n++){
    get.mockResolvedValue({notices:[outage(n,n>7?{others:[{id:'backup',type:'backup',name:'Backup'}]}:{})],unchecked:[]})
    rerender(<NoticeCenter fresh={n} popups memory="llm-wiki" go={go}/>); await settle()
    popups.push(screen.getByRole('status').textContent!)
    if(n===1)fireEvent.click(button('Close'))
  }
  expect(popups).toEqual([expect.stringMatching(/^Nightly failedSign in to Claude again.*Claude: Not logged in/),...Array(9).fill('')])
  expect(native.mock.calls.filter(([hasNew])=>hasNew)).toHaveLength(1)
  fireEvent.click(button('Notices, 1 new'))
  expect(screen.getByRole('listitem').textContent).toMatch(/^2 jobs failed10 failed runs since .*Sign in to Claude again, then it can go on at the next time\. Nightly, .+\. Claude: Not logged in/)
  // Several jobs are in the list of the Scheduler.
  fireEvent.click(button('Open: 2 jobs failed')); await settle()
  expect(go).toHaveBeenCalledExactlyOnceWith('Scheduler')
})

it('says how a task in the background ended, and leads to its record',async()=>{
  const task=(outcome:'done'|'partly'|'failed'|'interrupted'):Notice=>({id:'task:'+outcome,at,seen:false,kind:'task_ended',recordId:'r-'+outcome,title:'Compare the offers',outcome})
  const get=vi.spyOn(api,'notices').mockResolvedValue({notices:[],unchecked:[]}), native=vi.spyOn(nativeNotices,'observe').mockResolvedValue(undefined)
  const see=vi.spyOn(api,'seeNotices').mockResolvedValue({notices:[],unchecked:[]})
  const {rerender}=render(<NoticeCenter fresh={1} popups memory="llm-wiki" go={go}/>); await settle()
  get.mockResolvedValue({notices:[task('done'),task('failed'),task('interrupted'),task('partly')],unchecked:[]})
  rerender(<NoticeCenter fresh={2} popups memory="llm-wiki" go={go}/>); await settle()
  // One generic message to the system for all of them, and none when the same list comes again.
  rerender(<NoticeCenter fresh={3} popups memory="llm-wiki" go={go}/>); await settle()
  expect(native.mock.calls.map(([hasNew])=>hasNew)).toEqual([false,true,false])
  fireEvent.click(button('Notices, 4 new'))
  expect(screen.getAllByRole('listitem').map(item=>item.textContent)).toEqual([expect.stringMatching(/^A task is finishedCompare the offers/),expect.stringMatching(/^A task did not succeed/),
    expect.stringMatching(/^A task was cut offCompare the offers · Solum stopped while it ran\. Open it to run it again\./),expect.stringMatching(/^A task is partly doneCompare the offers/)])
  fireEvent.click(screen.getAllByRole('button',{name:'Open the record'})[1]!); await settle()
  expect(go).toHaveBeenCalledExactlyOnceWith('One DB','r-failed'); expect(see).toHaveBeenCalledExactlyOnceWith(['task:failed'])
})

it('tells of ended work as soon as it has ended, and does not stay over the page',async()=>{
  const get=vi.spyOn(api,'notices').mockResolvedValue({notices:[],unchecked:[]})
  const view=(ended:string)=><NoticeCenter fresh={1} ended={ended} popups memory="llm-wiki" go={go}/>
  const {rerender}=render(view('')); await settle()
  get.mockResolvedValue({notices:[{id:'task:1',at,seen:false,kind:'task_ended',recordId:'r',title:'Compare the offers',outcome:'done'}],unchecked:[]})
  rerender(view('task-1')); await settle()
  const shown=()=>screen.getByRole('status').textContent
  expect(shown()).toContain('Compare the offers')
  // Whoever points at it can read on.
  fireEvent.mouseEnter(screen.getByRole('status').firstElementChild!); act(()=>{ vi.advanceTimersByTime(30_000) }); expect(shown()).toContain('Compare the offers')
  // Another look in between does not begin its time anew.
  fireEvent.mouseLeave(screen.getByRole('status').firstElementChild!); act(()=>{ vi.advanceTimersByTime(8_000) }); rerender(view('task-1 task-2')); await settle(); expect(get).toHaveBeenCalledTimes(3)
  expect(shown()).toContain('Compare the offers'); act(()=>{ vi.advanceTimersByTime(4_000) }); expect(shown()).toBe('')
  expect(button('Notices, 1 new')).toBeTruthy()
})

it('names what a crash has cut off in one line, and leads to it, or only to the log',async()=>{
  const stopped=(work:Extract<Notice,{kind:'stopped'}>['work']):Notice=>({id:'stop:'+work.length,at,seen:false,kind:'stopped',work})
  vi.spyOn(api,'notices').mockResolvedValue({notices:[stopped([{kind:'home',title:'What is due?'},{kind:'import',what:'reprise'},{kind:'job',job:{id:'nightly_maintenance',type:'nightly_maintenance',name:'Nightly Memory Maintenance'}}]),stopped([])],unchecked:[]})
  vi.spyOn(api,'seeNotices').mockResolvedValue({notices:[],unchecked:[]})
  render(<NoticeCenter fresh={1} popups memory="llm-wiki" go={go}/>); await settle()
  // It is behind the bell and does not pop up.
  expect(screen.getByRole('status').textContent).toBe('')
  fireEvent.click(button('Notices, 2 new'))
  expect(screen.getAllByRole('listitem').map(item=>item.textContent)).toEqual([expect.stringMatching(/^Solum stopped unexpectedlyCut off: What is due\?, Import from Reprise, Nightly Memory Maintenance/),expect.stringMatching(/^Solum stopped unexpectedlyNothing was cut off\./)])
  fireEvent.click(button('Show what was cut off')); expect(go).toHaveBeenLastCalledWith('Stop'); await settle()
})

it('says what is gone when the list of a memory was damaged, and where the old one is',async()=>{
  vi.spyOn(api,'notices').mockResolvedValue({notices:[{id:'m',at,seen:false,kind:'memory_list',system:'memory-forest',file:'/w/state-damaged.json'}],unchecked:[]})
  render(<NoticeCenter fresh={1} popups memory="llm-wiki" go={go}/>); await settle()
  fireEvent.click(button('Notices, 1 new'))
  expect(screen.getByRole('listitem').textContent).toMatch(/^Solum began a new list of proposals for Memory Forest.*What waited for your approval there is not in the new list.*\/w\/state-damaged\.json/)
})

it('says which connection has stopped, since when and what is missing, and leads to its card without a word of it to the system',async()=>{
  const since='2026-12-28T00:00:00Z', stopped=(id:string,more:object)=>({id,at:since,since,seen:false,kind:'connection_stopped',account:id,...more}) as unknown as Notice
  const get=vi.spyOn(api,'notices').mockResolvedValue({notices:[],unchecked:[]}), native=vi.spyOn(nativeNotices,'observe').mockResolvedValue(undefined)
  vi.spyOn(api,'seeNotices').mockResolvedValue({notices:[],unchecked:[]})
  const {rerender}=render(<NoticeCenter fresh={1} popups memory="llm-wiki" go={go}/>); await settle()
  const list=[stopped('work',{source:'calendar',of:'calendar',name:'Work of Ann',cause:'sign_in',lastRead:'2026-12-27T09:00:00Z'}),stopped('bot',{source:'telegram',of:'messages',name:'Telegram',cause:'away'}),
    stopped('g',{source:'google',of:'service',name:'Google Workspace',cause:'sign_in',parts:['Gmail','Google Calendar']}),stopped('m',{source:'mcp',of:'tools',name:'Team',cause:'sign_in'})]
  get.mockResolvedValue({notices:list,unchecked:[]})
  rerender(<NoticeCenter fresh={2} popups memory="llm-wiki" go={go}/>); await settle()
  // The system hears that there is something new, and nothing else. The ids stay in this window, see nativeNotices.test.ts.
  expect(native.mock.calls.at(-1)).toEqual([true,'en',expect.any(Function),['work','bot','g','m']])
  fireEvent.click(button('Notices, 4 new'))
  const [from,read]=[since,'2026-12-27T09:00:00Z'].map(time=>formatMoment('en',time))
  expect(screen.getAllByRole('listitem').map(item=>[item.querySelector('strong')!.textContent,item.querySelector('p')!.textContent])).toEqual([
    ['Work of Ann no longer lets Solum in',`Since ${from}. Only you can fix this. Nothing new has come in since ${read}, so what you see of it can be out of date.`],
    ['Telegram is not working',`Since ${from}. Solum goes on trying. Messages there get no answer.`],
    ['Google Workspace no longer lets Solum in',`Since ${from}. Only you can fix this. Out of reach now: Gmail, Google Calendar.`],
    ['Team no longer lets Solum in',`Since ${from}. Only you can fix this. Its tools cannot be used until then.`]])
  fireEvent.click(button('Open: Work of Ann no longer lets Solum in')); await settle()
  expect([go.mock.calls,openedConnection.get()]).toEqual([[['Connections']],{source:'calendar',account:'work'}])
  openedConnection.set(undefined)
})

it('says that devices cannot come in from another network, and leads to where the user can allow it',async()=>{
  vi.spyOn(api,'notices').mockResolvedValue({notices:[{id:'d',at,seen:false,kind:'devices_elsewhere'}],unchecked:[]}); vi.spyOn(api,'seeNotices').mockResolvedValue({notices:[],unchecked:[]})
  render(<NoticeCenter fresh={1} popups memory="llm-wiki" go={go}/>); await settle()
  fireEvent.click(button('Notices, 1 new'))
  expect(screen.getByRole('listitem').textContent).toMatch(/^Your devices cannot come in from this network.*if you trust this network/)
  fireEvent.click(button(/^Open: Your devices/)); await settle()
  expect(go).toHaveBeenCalledExactlyOnceWith('Connections')
})

it('says that a chat of a messenger has paused, and leads to its card',async()=>{
  vi.spyOn(api,'notices').mockResolvedValue({notices:[{id:'c',at,seen:false,kind:'channel_paused',name:'Telegram'}],unchecked:[]}); vi.spyOn(api,'seeNotices').mockResolvedValue({notices:[],unchecked:[]})
  render(<NoticeCenter fresh={1} popups memory="llm-wiki" go={go}/>); await settle()
  fireEvent.click(button('Notices, 1 new'))
  expect(screen.getByRole('listitem').textContent).toMatch(/^Solum has paused in Telegram.*writes there again after a minute/)
  fireEvent.click(button(/^Open: Solum has paused/)); await settle()
  expect(go).toHaveBeenCalledExactlyOnceWith('Connections')
})

it('announces only what comes up while the app is open, once',async()=>{
  const get=vi.spyOn(api,'notices').mockResolvedValue({notices:[failed('a')],unchecked:[]})
  const see=vi.spyOn(api,'seeNotices').mockResolvedValue({notices:[failed('a',true),{...proposal,seen:true}],unchecked:[]})
  const {rerender}=render(<NoticeCenter fresh={1} popups memory="llm-wiki" go={go}/>); await settle()
  get.mockResolvedValue({notices:[proposal,failed('b'),failed('a')],unchecked:[]})
  await act(async()=>{ await vi.advanceTimersByTimeAsync(60_000) })
  const popup=()=>screen.getByRole('status').textContent
  expect(popup()).toMatch(/^Claude Code wants to add to “Travel”.*And 1 more/)
  fireEvent.click(button('Close')); rerender(<NoticeCenter fresh={2} popups memory="llm-wiki" go={go}/>); await settle()
  expect(popup()).toBe('')
  get.mockResolvedValue({notices:[failed('c'),proposal,failed('b'),failed('a')],unchecked:[]})
  rerender(<NoticeCenter fresh={3} popups={false} memory="llm-wiki" go={go}/>); await settle()
  expect(popup()).toBe('')
  // Nothing is saved up for when they are on again.
  rerender(<NoticeCenter fresh={3} popups memory="llm-wiki" go={go}/>)
  expect([popup(),button('Notices, 4 new')]).toEqual(['',expect.anything()])
  get.mockResolvedValue({notices:[failed('d'),failed('c'),proposal],unchecked:[]}); rerender(<NoticeCenter fresh={3.5} popups memory="llm-wiki" go={go}/>); await settle()
  expect(popup()).toMatch(/^Nightly failed(?!.*more)/)
  // It goes away by itself when the job works again.
  get.mockResolvedValue({notices:[proposal],unchecked:[]}); rerender(<NoticeCenter fresh={4} popups memory="llm-wiki" go={go}/>); await settle()
  expect(popup()).toBe('')
  fireEvent.click(button('Notices, 1 new')); fireEvent.click(button('Mark all as seen')); await settle()
  expect(see).toHaveBeenCalledExactlyOnceWith(['p'])
  expect(button('Notices')).toBeTruthy()
})

it('says where to decide on a page of another memory, and does not take going there for seeing it',async()=>{
  vi.spyOn(api,'notices').mockResolvedValue({notices:[proposal],unchecked:[]})
  const see=vi.spyOn(api,'seeNotices').mockResolvedValue({notices:[{...proposal,seen:true}],unchecked:[]})
  render(<NoticeCenter fresh={1} popups memory="memory-forest" go={go}/>); await settle()
  fireEvent.click(button('Notices, 1 new'))
  expect(screen.getByText(/Memory shows Memory Forest now\. Choose LLM Wiki there to decide\./)).toBeTruthy()
  fireEvent.click(button('Open: Claude Code wants to add to “Travel”')); await settle()
  expect(go).toHaveBeenCalledExactlyOnceWith('Memory'); expect(see).not.toHaveBeenCalled()
  fireEvent.click(button('Notices, 1 new')); fireEvent.click(button('Mark all as seen')); await settle()
  expect(see).toHaveBeenCalledExactlyOnceWith(['p'])
})

it('does not say that all is well about a memory that did not answer',async()=>{
  vi.spyOn(api,'notices').mockResolvedValue({notices:[],unchecked:['llm-wiki','custom:notes']})
  render(<NoticeCenter fresh={1} popups memory="llm-wiki" go={go}/>); await settle()
  fireEvent.click(button('Notices'))
  expect(screen.getByText('Not looked at, because it is out of reach: LLM Wiki, notes.')).toBeTruthy()
  expect(screen.queryByText('Nothing needs you.')).toBeNull()
})

it('keeps the last list while solumd is out of reach, and says when marking fails',async()=>{
  const get=vi.spyOn(api,'notices').mockResolvedValueOnce({notices:[failed('a')],unchecked:[]}).mockRejectedValue(new Error('Away'))
  vi.spyOn(api,'seeNotices').mockRejectedValue(new Error('Could not save'))
  const {rerender}=render(<NoticeCenter fresh={1} popups memory="llm-wiki" go={go}/>); await settle()
  rerender(<NoticeCenter fresh={2} popups memory="llm-wiki" go={go}/>); await settle()
  expect(get).toHaveBeenCalledTimes(2)
  fireEvent.click(button('Notices, 1 new'))
  expect(screen.getByText(/could not look again just now/)).toBeTruthy()
  fireEvent.click(button('Mark as seen: Nightly failed')); await settle()
  expect(screen.getByRole('alert').textContent).toBe('Could not save')
  expect(button('Notices, 1 new')).toBeTruthy()
})

it('does not show an empty list before the first answer, or without one',async()=>{
  let fail=()=>{}
  const get=vi.spyOn(api,'notices').mockImplementationOnce(()=>new Promise((_,reject)=>{fail=()=>reject(new Error('Away'))}))
  const {rerender}=render(<NoticeCenter fresh={1} popups memory="llm-wiki" go={go}/>)
  fireEvent.click(button('Notices')); const panel=()=>screen.getByRole('region').textContent
  expect(panel()).toBe('NoticesLoading…')
  fail(); await settle()
  expect(panel()).toMatch(/could not look for notices/); expect(panel()).not.toMatch(/Nothing needs you/)
  get.mockResolvedValue({notices:[],unchecked:[]}); rerender(<NoticeCenter fresh={2} popups memory="llm-wiki" go={go}/>); await settle()
  expect(panel()).toBe('NoticesNothing needs you.')
})


it('tells the native delivery only whether something is new, the language and which notices it is about, independent of in-app popups',async()=>{
  const native=vi.spyOn(nativeNotices,'observe').mockResolvedValue(undefined)
  const get=vi.spyOn(api,'notices').mockResolvedValue({notices:[failed('existing')],unchecked:[]})
  const {rerender,unmount}=render(<NoticeCenter fresh={1} popups={false} memory="memory-forest" go={go}/>);await settle()
  expect(native).toHaveBeenLastCalledWith(false,'en',expect.any(Function),expect.any(Array))
  get.mockResolvedValue({notices:[proposal,failed('existing')],unchecked:[]})
  rerender(<NoticeCenter fresh={2} popups={false} memory="memory-forest" go={go}/>);await settle()
  expect(native).toHaveBeenLastCalledWith(true,'en',expect.any(Function),expect.any(Array))
  const current=native.mock.calls.at(-1)![2]!
  expect(current()).toBe(true)
  rerender(<NoticeCenter fresh={3} popups={false} memory="memory-forest" go={go}/>);await settle()
  expect(native).toHaveBeenLastCalledWith(false,'en',expect.any(Function),expect.any(Array));expect(current()).toBe(true)
  // A second refresh completed while permission was pending. The original unread notice is still eligible.
  get.mockResolvedValue({notices:[{...proposal,seen:true}],unchecked:[]})
  rerender(<NoticeCenter fresh={4} popups={false} memory="memory-forest" go={go}/>);await settle()
  expect(current()).toBe(false)
  get.mockResolvedValue({notices:[failed('new')],unchecked:[]})
  rerender(<NoticeCenter fresh={5} popups={false} memory="memory-forest" go={go}/>);await settle()
  const current2=native.mock.calls.at(-1)![2]!
  expect(current2()).toBe(true)
  expect(screen.getByRole('status').textContent).toBe('')
  unmount();expect(current2()).toBe(false)
})

it('localizes only verified canonical scheduler notice labels, keeping custom names and summaries',async()=>{
  const canonical={...failed('canonical'),job:{id:'nightly_maintenance',type:'nightly_maintenance' as const,name:'Nightly Memory Maintenance'},summary:'Synthetic summary stays English'}
  const sameTextCustom={...failed('custom'),job:{...canonical.job,id:'custom'}}
  const renamed={...failed('renamed'),job:{...canonical.job,name:'My personal routine'}}
  vi.spyOn(api,'notices').mockResolvedValue({notices:[canonical,sameTextCustom,renamed],unchecked:[]})
  act(()=>initializeI18n().setPreference('ko'))
  render(<NoticeCenter fresh={1} popups memory="memory-forest" go={go}/>); await settle()
  fireEvent.click(screen.getByRole('button',{name:'알림, 새 알림 3개'}))
  expect(screen.getByText('야간 메모리 정리 실패')).toBeTruthy()
  expect(screen.getByText('Nightly Memory Maintenance 실패')).toBeTruthy()
  expect(screen.getByText('My personal routine 실패')).toBeTruthy()
  expect(screen.getByText('Synthetic summary stays English')).toBeTruthy()
  act(()=>initializeI18n().setPreference('en'))
  expect(screen.getAllByText('Nightly Memory Maintenance failed')).toHaveLength(2)
})

it('warns of a limit with its window and its reset, and leads to the usage',async()=>{
  const resetsAt=new Date(Date.now()+3_600_000).toISOString(), near:Notice={id:'l',kind:'limit',at:resetsAt,seen:false,model:'claude',window:'seven_day',usedPct:81,reached:false,resetsAt}
  vi.spyOn(api,'notices').mockResolvedValue({notices:[near,{...near,id:'m',model:'codex',window:undefined,usedPct:undefined,reached:true}],unchecked:[]})
  vi.spyOn(api,'seeNotices').mockResolvedValue({notices:[],unchecked:[]})
  render(<NoticeCenter fresh={1} popups memory="memory-forest" go={go}/>); await settle()
  fireEvent.click(button('Notices, 2 new'))
  expect(screen.getByText('Claude Code: weekly limit almost used up').nextSibling!.textContent).toBe(`81% used · resets ${formatMoment('en',resetsAt)}`)
  expect(screen.getByText('Codex: limit reached').nextSibling!.textContent).toBe(`resets ${formatMoment('en',resetsAt)}`)
  fireEvent.click(button('Open: Claude Code: weekly limit almost used up'))
  expect(go).toHaveBeenLastCalledWith('Usage')
})

it('keeps checking local notices while offline, and shows one that comes up then',async()=>{
  let online=false
  Object.defineProperty(window.navigator,'onLine',{configurable:true,get:()=>online})
  const get=vi.spyOn(api,'notices').mockResolvedValue({notices:[failed('a')],unchecked:[]})
  render(<NoticeCenter fresh={1} popups memory="memory-forest" go={go}/>); await settle()
  // solumd works out the notices on this computer, so the first look is made also while offline.
  expect(get).toHaveBeenCalledTimes(1)
  fireEvent.click(button('Notices, 1 new'))
  const panel=within(screen.getByRole('region',{name:'Notices'}))
  expect(panel.getByText('Nightly failed')).toBeTruthy()
  expect(panel.queryByText(/back online/)).toBeNull()
  // A job that fails while the computer is offline is still noticed on the next minute.
  get.mockResolvedValue({notices:[failed('a'),proposal],unchecked:[]})
  await act(async()=>{ await vi.advanceTimersByTimeAsync(60_000) })
  expect(get).toHaveBeenCalledTimes(2)
  expect(button('Notices, 2 new')).toBeTruthy()
  // Going offline in the middle does not stop the check either.
  await act(async()=>{ window.dispatchEvent(new Event('offline')); await vi.advanceTimersByTimeAsync(60_000) })
  expect(get).toHaveBeenCalledTimes(3)
})

it('waits longer between tries while solumd cannot be reached, and tries at once when the connection is back',async()=>{
  let online=true
  Object.defineProperty(window.navigator,'onLine',{configurable:true,get:()=>online})
  const get=vi.spyOn(api,'notices').mockResolvedValueOnce({notices:[failed('a')],unchecked:[]}).mockRejectedValue(new Error('Away'))
  render(<NoticeCenter fresh={1} popups memory="memory-forest" go={go}/>); await settle()
  expect(get).toHaveBeenCalledTimes(1)
  // First minute: the look fails, and the last list stays with a stale note.
  await act(async()=>{ await vi.advanceTimersByTimeAsync(60_000) })
  expect(get).toHaveBeenCalledTimes(2)
  fireEvent.click(button('Notices, 1 new'))
  const panel=()=>within(screen.getByRole('region',{name:'Notices'}))
  expect(panel().getByText(/could not look again just now/)).toBeTruthy()
  expect(panel().getByText('Nightly failed')).toBeTruthy()
  // Next try a minute later, then the wait doubles: 2 minutes, then 4.
  await act(async()=>{ await vi.advanceTimersByTimeAsync(60_000) })
  expect(get).toHaveBeenCalledTimes(3)
  await act(async()=>{ await vi.advanceTimersByTimeAsync(60_000) })
  expect(get).toHaveBeenCalledTimes(3)
  await act(async()=>{ await vi.advanceTimersByTimeAsync(60_000) })
  expect(get).toHaveBeenCalledTimes(4)
  await act(async()=>{ await vi.advanceTimersByTimeAsync(60_000) })
  expect(get).toHaveBeenCalledTimes(4)
  // Back online: try again at once instead of waiting out the four minutes.
  get.mockResolvedValue({notices:[failed('a'),proposal],unchecked:[]})
  await act(async()=>{ online=false; window.dispatchEvent(new Event('offline')) })
  await act(async()=>{ online=true; window.dispatchEvent(new Event('online')); await Promise.resolve() })
  expect(get).toHaveBeenCalledTimes(5)
  expect(button('Notices, 2 new')).toBeTruthy()
  // And the usual minute check runs again.
  await act(async()=>{ await vi.advanceTimersByTimeAsync(60_000) })
  expect(get).toHaveBeenCalledTimes(6)
})

it('opens the Notices panel outside the toolbar so the inspector cannot clip it',async()=>{
  vi.spyOn(api,'notices').mockResolvedValue({notices:[failed('a')],unchecked:[]})
  render(<div className="workspace-window"><div className="workspace-main">
    <header className="unified-toolbar"><NoticeCenter fresh={1} popups memory="memory-forest" go={go}/></header>
    <div className="workspace-body"><main><button className="btn">Refresh</button></main><aside className="inspector">Workspace</aside></div>
  </div></div>)
  await settle()
  fireEvent.click(button('Notices, 1 new'))
  const panel=screen.getByRole('region',{name:'Notices'})
  // The toolbar's backdrop-filter traps z-index, so a panel left inside it paints under the inspector and page buttons.
  expect(panel.closest('.unified-toolbar')).toBeNull()
  expect(panel.parentElement).toBe(document.body)
  fireEvent.pointerDown(panel)
  expect(screen.getByRole('region',{name:'Notices'})).toBeTruthy()
  fireEvent.pointerDown(document.body)
  expect(screen.queryByRole('region',{name:'Notices'})).toBeNull()
})

it('keeps polling when marking a notice seen overlaps a look that was already on its way',async()=>{
  let release: (value: NoticeList) => void = () => {}
  const get=vi.spyOn(api,'notices')
    .mockResolvedValueOnce({notices:[failed('a')],unchecked:[]})
    .mockImplementationOnce(()=>new Promise(resolve=>{ release=resolve }))
    .mockRejectedValue(new Error('Away'))
  const see=vi.spyOn(api,'seeNotices').mockResolvedValue({notices:[failed('a',true)],unchecked:[]})
  render(<NoticeCenter fresh={1} popups memory="memory-forest" go={go}/>); await settle()
  expect(get).toHaveBeenCalledTimes(1)
  // The one-minute look is held in flight while the user marks the notice seen.
  await act(async()=>{ await vi.advanceTimersByTimeAsync(60_000) })
  expect(get).toHaveBeenCalledTimes(2)
  fireEvent.click(button('Notices, 1 new'))
  await act(async()=>{ fireEvent.click(button('Mark as seen: Nightly failed')); await Promise.resolve() })
  expect(see).toHaveBeenCalledTimes(1)
  // The held look returns late with the old list; it must not strand the next look.
  await act(async()=>{ release({notices:[failed('a')],unchecked:[]}); await Promise.resolve() })
  await act(async()=>{ await vi.advanceTimersByTimeAsync(60_000) })
  expect(get).toHaveBeenCalledTimes(3)
  // The failure that follows still gets its own retry a minute later.
  await act(async()=>{ await vi.advanceTimersByTimeAsync(60_000) })
  expect(get).toHaveBeenCalledTimes(4)
})

it('announces a completed local meeting only after winning its durable claim, even across an app restart',async()=>{
  const meeting:Notice={id:'meeting-summary:fixture',kind:'meeting_summary',recordId:'fixture',title:'Synthetic meeting',at,seen:false}
  vi.spyOn(api,'notices').mockResolvedValue({notices:[meeting],unchecked:[]})
  const claim=vi.spyOn(api,'claimMeetingNotice').mockResolvedValueOnce({claimed:true}).mockResolvedValue({claimed:false})
  vi.spyOn(api,'seeNotices').mockResolvedValue({notices:[{...meeting,seen:true}],unchecked:[]})
  const first=render(<NoticeCenter fresh={1} popups memory="memory-forest" go={go}/>);await settle();await settle()
  expect(screen.getByRole('status').textContent).toContain('Meeting summary saved on this computer')
  expect(claim).toHaveBeenCalledExactlyOnceWith('fixture')
  first.unmount()
  render(<NoticeCenter fresh={1} popups memory="memory-forest" go={go}/>);await settle();await settle()
  expect(screen.getByRole('status').textContent).toBe('')
  fireEvent.click(button('Notices, 1 new'));fireEvent.click(button('Open: Meeting summary saved on this computer'));await settle()
  expect(go).toHaveBeenCalledExactlyOnceWith('Meetings','fixture')
})

it('says how much of a meeting is left to follow up, and leads to it',async()=>{
  const left:Notice={id:'meeting-summary:m',kind:'meeting_summary',recordId:'m',title:'Weekly',at,seen:false,todos:2,questions:1}
  vi.spyOn(api,'notices').mockResolvedValue({notices:[left,{...left,id:'meeting-summary:n',recordId:'n',title:'Only a question',todos:0}],unchecked:[]});vi.spyOn(api,'claimMeetingNotice').mockResolvedValue({claimed:false})
  vi.spyOn(api,'seeNotices').mockResolvedValue({notices:[],unchecked:[]})
  render(<NoticeCenter fresh={1} popups memory="memory-forest" go={go}/>);await settle()
  // One that the user has just saved comes without a message over the page.
  expect(screen.getByRole('status').textContent).toBe('')
  fireEvent.click(button('Notices, 2 new'));const list=within(screen.getByRole('region',{name:'Notices'}))
  expect(list.getAllByText('A meeting has something to follow up')).toHaveLength(2);list.getByText('To-dos: 2 · Open questions: 1 · Weekly');list.getByText('Open questions: 1 · Only a question')
  fireEvent.click(list.getAllByRole('button',{name:'Open: A meeting has something to follow up'})[0]!);await settle();expect(go).toHaveBeenCalledExactlyOnceWith('Meetings','m')
})

it('tells once what is due, at its time and after a restart, and leads to the record',async()=>{
  const began=new Date(at); vi.setSystemTime(began)
  const day='2026-12-28', due=(id:string,when:'ahead'|'now'|'late',...records:Extract<Notice,{kind:'due'}>['records']):Notice=>({id,at:new Date().toISOString(),seen:false,kind:'due',when,records})
  const get=vi.spyOn(api,'notices').mockResolvedValue({notices:[],unchecked:[],nextAt:new Date(began.getTime()+20_000).toISOString()}), see=vi.spyOn(api,'seeNotices').mockResolvedValue({notices:[],unchecked:[]})
  const claimed=new Set<string>(), claim=vi.spyOn(api,'claimNotice').mockImplementation(async id=>{const first=!claimed.has(id);claimed.add(id);return {claimed:first}}), native=vi.spyOn(nativeNotices,'observe').mockResolvedValue(undefined)
  const pass=(ms:number)=>act(async()=>{ await vi.advanceTimersByTimeAsync(ms) }), popup=()=>screen.getByRole('status').textContent, show=()=>render(<NoticeCenter fresh={1} popups memory="llm-wiki" go={go}/>)
  const first=show();await settle()
  await pass(19_000); expect(get).toHaveBeenCalledOnce()
  // It does not wait for the minute to be over.
  const one=due('due:1','now',{id:'t',type:'task',due:'2026-12-28T10:00:20.000Z',title:'Dentist'})
  get.mockResolvedValue({notices:[one],unchecked:[]}); await pass(1_000)
  expect(popup()).toMatch(/^A task is dueDentist · Dec 28/)
  expect(native.mock.calls.filter(([hasNew])=>hasNew)).toHaveLength(1)
  await pass(120_000); expect(claim).toHaveBeenCalledExactlyOnceWith('due:1')
  first.unmount(); show(); await settle(); expect(popup()).toBe('')
  cleanup()
  // What came while Solum was off is one message, also at the first look.
  const many=due('due:2','late',{id:'a',type:'task',due:day,title:'Tax'},{id:'b',type:'event',due:'2026-12-28T09:30:00.000Z',title:'Team'})
  get.mockResolvedValue({notices:[many],unchecked:[]}); show(); await settle()
  expect(popup()).toMatch(/^2 tasks and events came due while you were awayTax · Team/)
  fireEvent.click(button('Show them'))
  const list=within(screen.getByRole('region',{name:'Notices'}))
  expect([popup(),list.queryByRole('button',{name:'Open the record'}),list.getByRole('button',{name:/^Tax/}).textContent]).toEqual(['',null,'Tax · Dec 28'])
  fireEvent.click(list.getByRole('button',{name:/^Team/})); await settle()
  expect(go).toHaveBeenLastCalledWith('One DB','b'); expect(see).toHaveBeenLastCalledWith(['due:2'])
  cleanup()
  // Incognito it says that something is due and not what. An old message is only behind the bell.
  get.mockResolvedValue({notices:[due('due:3','now',{id:'a',type:'event',due:day}),{...due('due:4','now',{id:'c',type:'task',due:day},{id:'d',type:'task',due:day}),at:new Date(Date.now()-600_000).toISOString()}],unchecked:[]}); show(); await settle()
  expect(popup()).toMatch(/^An event is todayDec 28Open/); expect(claimed.has('due:4')).toBe(false)
  fireEvent.click(button(/^Notices/)); expect(screen.getByRole('region').textContent).toMatch(/2 tasks and events are due/)
  fireEvent.click(button('Open the record')); await settle(); expect(go).toHaveBeenLastCalledWith('One DB','a')
})

it('opens the notices list when the system notification is clicked',async()=>{
  // Nobody knows what the clicked notification was for, so the list opens, where the notice leads to its view.
  let tap: ((about:readonly string[])=>void)|undefined
  const off=vi.fn()
  const subscribe=vi.spyOn(nativeNotices,'onTap').mockImplementation(handler=>{ tap=handler; return off })
  vi.spyOn(api,'notices').mockResolvedValue({notices:[proposal],unchecked:[]})
  const see=vi.spyOn(api,'seeNotices').mockResolvedValue({notices:[],unchecked:[]})
  const {unmount}=render(<NoticeCenter fresh={1} popups memory="llm-wiki" go={go}/>); await settle()
  expect(subscribe).toHaveBeenCalledOnce()
  expect(screen.queryByRole('region',{name:'Notices'})).toBeNull()
  await act(async()=>{ tap?.([]); await Promise.resolve() })
  const panel=within(screen.getByRole('region',{name:'Notices'}))
  expect(panel.getByText('Claude Code wants to add to “Travel”')).toBeTruthy()
  // Nothing is marked seen by opening the list.
  expect(see).not.toHaveBeenCalled()
  unmount()
  expect(off).toHaveBeenCalledOnce()
})

it('opens what a clicked system notification was about, and the list when that was more than one thing or is over',async()=>{
  let tap: ((about:readonly string[])=>void)|undefined
  vi.spyOn(nativeNotices,'onTap').mockImplementation(handler=>{ tap=handler; return ()=>{} })
  const observe=vi.spyOn(nativeNotices,'observe').mockResolvedValue(undefined)
  const task:Notice={id:'task:x',at,seen:false,kind:'task_ended',recordId:'record-x',title:'Compare',outcome:'done'}
  const get=vi.spyOn(api,'notices').mockResolvedValue({notices:[],unchecked:[]})
  const see=vi.spyOn(api,'seeNotices').mockResolvedValue({notices:[failed('a')],unchecked:[]})
  const {rerender}=render(<NoticeCenter fresh={1} popups memory="llm-wiki" go={go}/>); await settle()
  get.mockResolvedValue({notices:[task,failed('a')],unchecked:[]}); rerender(<NoticeCenter fresh={2} popups memory="llm-wiki" go={go}/>); await settle()
  // It is told which notices the notification is for. The system is not.
  expect(observe.mock.lastCall![3]).toEqual(['task:x','a'])
  const click=(...about:string[])=>act(async()=>{ tap!(about); await Promise.resolve() }), list=()=>screen.queryByRole('region',{name:'Notices'})
  await click('task:x','a')
  expect(list()).toBeTruthy();expect(go).not.toHaveBeenCalled();expect(see).not.toHaveBeenCalled()
  await click('task:x')
  expect(go).toHaveBeenCalledExactlyOnceWith('One DB','record-x');expect(see).toHaveBeenCalledExactlyOnceWith(['task:x'])
  expect(list()).toBeNull()
  await click('a')
  expect(go).toHaveBeenLastCalledWith('Scheduler','run-a','nightly')
  // It is decided or gone by now, or of another workspace.
  go.mockClear();await click('task:x')
  expect(go).not.toHaveBeenCalled();expect(list()).toBeTruthy()
})

it('says why jobs did not run on time, as far as Solum knows, and leads to the run',async()=>{
  const due='2026-12-28T02:00:00Z',since='2026-12-27T23:00:00Z',until='2026-12-28T08:00:00Z',time=(value:string)=>formatMoment('en',value)
  const late=(id:string,more:object,...jobs:object[]):Notice=>({id,at,seen:false,kind:'jobs_late',jobs:jobs.map((item,index)=>({...job,run:'r'+index,due,...item})),...more} as Notice)
  vi.spyOn(api,'notices').mockResolvedValue({notices:[late('one',{why:'started',until},{missed:2}),late('two',{why:'asleep',since,until},{},{id:'x',name:'Search'}),late('three',{},{missed:20}),late('four',{why:'safe_mode'},{})],unchecked:[]})
  vi.spyOn(api,'seeNotices').mockResolvedValue({notices:[],unchecked:[]})
  render(<NoticeCenter fresh={1} popups memory="llm-wiki" go={go}/>); await settle()
  fireEvent.click(button('Notices, 4 new'))
  const words=screen.getAllByRole('listitem').map(item=>[item.querySelector('strong')!.textContent,item.querySelector('p')!.textContent])
  expect(words).toEqual([
    ['Nightly did not run on time',`Planned for ${time(due)}. Solum was not started until ${time(until)}. Earlier times without a run: 2. Only the last one is caught up.`],
    ['2 jobs did not run on time',`The computer was asleep, or Solum could not go on, from ${time(since)} to ${time(until)}. Nightly, Search`],
    ['Nightly did not run on time',`Planned for ${time(due)}. Solum does not know why. Earlier times without a run: 20 or more. Only the last one is caught up.`],
    ['Nightly did not run on time',`Planned for ${time(due)}. Solum was in safe mode then.`],
  ])
  fireEvent.click(button('Open: 2 jobs did not run on time')); await settle()
  expect(go).toHaveBeenLastCalledWith('Scheduler')
  fireEvent.click(button(/^Notices/));await settle()
})

it('leads to the Task that a job has put down, and says when a job has ended by itself',async()=>{
  const done=(id:string,more:object):Notice=>({id,at,seen:false,kind:'job_done',run:id,job,...more} as Notice)
  vi.spyOn(api,'notices').mockResolvedValue({notices:[done('one',{taskId:'t1'}),done('two',{ended:true})],unchecked:[]})
  vi.spyOn(api,'seeNotices').mockResolvedValue({notices:[],unchecked:[]})
  render(<NoticeCenter fresh={1} popups memory="llm-wiki" go={go}/>); await settle()
  fireEvent.click(button('Notices, 2 new'))
  expect(screen.getAllByRole('listitem').map(item=>item.querySelector('strong')!.textContent)).toEqual(['Nightly: a Task waits for you','Nightly has ended'])
  go.mockClear();fireEvent.click(button('Open the record')); await settle()
  expect(go).toHaveBeenCalledExactlyOnceWith('One DB','t1')
})

it('tells of new models by name, together when one check has found several, and leads to them',async()=>{
  const found=(id:string,...names:string[]):Notice=>({id,at,seen:false,kind:'new_models',models:names.map(name=>({provider:'codex',name}))})
  vi.spyOn(api,'notices').mockResolvedValue({notices:[found('new-models:2','GPT-6'),found('new-models:1','A','B')],unchecked:[]})
  const see=vi.spyOn(api,'seeNotices').mockResolvedValue({notices:[],unchecked:[]})
  render(<NoticeCenter fresh={1} popups memory="llm-wiki" go={go}/>); await settle()
  fireEvent.click(button('Notices, 2 new'))
  expect(screen.getAllByRole('listitem').map(item=>item.textContent)).toEqual([
    expect.stringMatching(/^A new model is there: GPT-6Solum has changed nothing\./),expect.stringMatching(/^New models are there: 2A, B\. Solum has changed nothing\./)])
  expect(openedModels.take()).toBe(false)
  fireEvent.click(screen.getAllByRole('button',{name:'Look at them'})[0]!); await settle()
  expect(go).toHaveBeenCalledExactlyOnceWith('Models'); expect(see).toHaveBeenCalledExactlyOnceWith(['new-models:2'])
  expect([openedModels.take(),openedModels.take()]).toEqual([true,false])
})

it('asks the keychain again only for a press on Try again, says when it still gives no answer, and lets the notice go when it does',async()=>{
  const locked:Notice={id:'passwords:1',at,seen:false,kind:'passwords_locked'}, text=/^Solum cannot read its saved passwordsThe keychain is locked, or the system is asking you in a window that may be behind this one\. What needs a password waits\. Everything else goes on\./
  const get=vi.spyOn(api,'notices').mockResolvedValue({notices:[],unchecked:[]}), native=vi.spyOn(nativeNotices,'onTap')
  let answer!:(list:NoticeList&{answered:boolean})=>void
  const ask=vi.spyOn(api,'askKeychainAgain').mockImplementation(()=>new Promise(resolve=>{answer=resolve}))
  vi.spyOn(api,'seeNotices').mockResolvedValue({notices:[locked],unchecked:[]})
  const {rerender}=render(<NoticeCenter fresh={1} popups memory="llm-wiki" go={go}/>); await settle()
  get.mockResolvedValue({notices:[locked],unchecked:[]}); rerender(<NoticeCenter fresh={2} popups memory="llm-wiki" go={go}/>); await settle()
  expect(screen.getByRole('status').textContent).toMatch(text)
  // A tap on the message of the system only shows it.
  act(()=>native.mock.calls[0]![0](['passwords:1'])); await settle()
  expect([ask.mock.calls.length,screen.getByRole('listitem').textContent]).toEqual([0,expect.stringMatching(text)])
  fireEvent.click(button('Try again')); await settle()
  expect((button('Try again') as HTMLButtonElement).disabled).toBe(true)
  await act(async()=>answer({answered:false,notices:[locked],unchecked:[]}))
  expect(screen.getByRole('alert').textContent).toBe('There is still no answer, so nothing has changed. Unlock the keychain and try again.')
  fireEvent.click(button('Try again')); await settle()
  await act(async()=>answer({answered:true,notices:[],unchecked:[]}))
  expect([screen.queryByRole('alert'),screen.queryByRole('listitem'),ask.mock.calls.length]).toEqual([null,null,2])
  expect(go).not.toHaveBeenCalled()
  // Windows has no keychain to unlock.
  get.mockResolvedValue({notices:[{...locked,id:'passwords:2',windows:true}],unchecked:[]}); rerender(<NoticeCenter fresh={3} popups={false} memory="llm-wiki" go={go}/>); await settle()
  expect(screen.getByRole('listitem').textContent).toMatch(/Windows does not hand them over now\./)
})

it('says how full the disk is and what has stopped, with what Solum uses only once it is looked at',async()=>{
  const disk=(paused:boolean):Notice=>({id:'disk:'+paused,at,seen:false,kind:'disk_space',paused,freeBytes:paused?1_000_000_000:8_000_000_000})
  const get=vi.spyOn(api,'notices').mockResolvedValue({notices:[disk(false)],unchecked:[]}), see=vi.spyOn(api,'seeNotices').mockResolvedValue({notices:[],unchecked:[]})
  const use=vi.spyOn(api,'spaceUse').mockResolvedValue({uses:[{kind:'sound',bytes:41_000_000_000},{kind:'database',bytes:900_000_000}],room:{free:8_000_000_000,total:500_000_000_000}})
  const {rerender}=render(<NoticeCenter fresh={1} popups memory="llm-wiki" go={go}/>); await settle()
  expect(use).not.toHaveBeenCalled()
  get.mockResolvedValue({notices:[disk(true)],unchecked:[]})
  rerender(<NoticeCenter fresh={2} popups memory="llm-wiki" go={go}/>); await settle()
  expect(screen.getByRole('status').textContent).toMatch(/^The disk is almost full, so Solum has stopped what can wait1 GB are free\. No captures.*Chats and notes go on/)
  fireEvent.click(button('Notices, 1 new')); await settle()
  expect(within(screen.getByRole('list',{name:'What Solum uses, by kind'})).getAllByRole('listitem').map(item=>item.textContent)).toEqual(['Sound of meetings41 GB','Texts and the database900 MB'])
  expect(screen.getByText(/Solum uses 41\.9 GB on this disk\. 8 GB are free\./)).toBeTruthy()
  fireEvent.click(button('Open the settings for it')); await settle()
  expect(go).toHaveBeenCalledExactlyOnceWith('Storage'); expect(see).toHaveBeenCalledExactlyOnceWith(['disk:true'])
})

it('tells a recording for which macOS gives no picture any more from one that has not begun',async()=>{
  const delayed=(failed?:true):Notice=>({id:'capture:'+(failed?2:1),at,seen:false,kind:'capture_delayed',permission:false,...(failed&&{failed})})
  const get=vi.spyOn(api,'notices').mockResolvedValue({notices:[],unchecked:[]})
  const {rerender}=render(<NoticeCenter fresh={1} popups memory="llm-wiki" go={go}/>);await settle()
  get.mockResolvedValue({notices:[delayed(true)],unchecked:[]})
  rerender(<NoticeCenter fresh={2} popups memory="llm-wiki" go={go}/>);await settle()
  const failed=screen.getByRole('status').textContent
  expect(failed).toContain('The part of the app that looks at the screen does not answer. Solum tries it again by itself.')
  get.mockResolvedValue({notices:[delayed()],unchecked:[]})
  rerender(<NoticeCenter fresh={3} popups memory="llm-wiki" go={go}/>);await settle()
  expect(screen.getByRole('status').textContent).not.toContain('does not answer')
})

it('announces one permission interruption only once and opens its settings',async()=>{
  const notice:Notice={id:'capture:1',at,seen:false,kind:'capture_delayed',permission:true}
  const get=vi.spyOn(api,'notices').mockResolvedValue({notices:[],unchecked:[]})
  vi.spyOn(api,'seeNotices').mockResolvedValue({notices:[{...notice,seen:true}],unchecked:[]})
  const {rerender}=render(<NoticeCenter fresh={1} popups memory="llm-wiki" go={go}/>);await settle()
  get.mockResolvedValue({notices:[notice],unchecked:[]})
  rerender(<NoticeCenter fresh={2} popups memory="llm-wiki" go={go}/>);await settle()
  expect(screen.getByRole('status').textContent).toContain('Recording needs your permission')
  fireEvent.click(button('Close'))
  await act(async()=>{await vi.advanceTimersByTimeAsync(61_000)})
  expect(screen.getByRole('status').textContent).toBe('')
  fireEvent.click(button(/^Notices/))
  fireEvent.click(button('Open the settings for it'));await settle()
  expect(go).toHaveBeenCalledExactlyOnceWith('Capture')
})
