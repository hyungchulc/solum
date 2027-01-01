// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { Api, CalendarAccountInfo, CalendarInfo, TaskListInfo } from './api'
import { CalendarAccounts } from './components/CalendarAccounts'
import { initializeI18n } from './i18n'
import { openedConnection } from './openedConnection'
import { WorkspaceApi } from './workspace'

const one:CalendarInfo = {id:'w',name:'Work',chosen:false,events:0,unread:0,unreadNames:[],withheld:0,writes:false,readonly:false,takesNew:false,tells:false,onlyRead:0,refused:0,missing:0,asks:[],changes:[]}
const account:CalendarAccountInfo = {id:'k',kind:'caldav',name:'iCloud',host:'caldav.icloud.com',username:'ann',enabled:true,running:false,calendars:[one],taskLists:[]}
const api = {calendars:vi.fn(),addCalendar:vi.fn(),changeCalendar:vi.fn(),removeCalendar:vi.fn(),lookForCalendars:vi.fn(),syncCalendar:vi.fn(),googleAccounts:vi.fn(),askGoogleForChanges:vi.fn(),endGoogleChanges:vi.fn(),openDesktopLink:vi.fn()}
const show = () => render(<WorkspaceApi value={api as unknown as Api}><CalendarAccounts/></WorkspaceApi>)
const click = (name:string|RegExp) => act(async()=>{ fireEvent.click(screen.getByRole('button',{name})) })
const write = (label:string,value:string) => fireEvent.change(screen.getByLabelText(label),{target:{value}})

beforeEach(()=>{ act(()=>initializeI18n().setPreference('en')); api.calendars.mockResolvedValue({accounts:[account]}) })
afterEach(()=>{ cleanup();vi.clearAllMocks();vi.useRealTimers() })

it('connects an account, keeps what was written when that fails, and forgets the password afterwards',async()=>{
  api.calendars.mockResolvedValue({accounts:[]})
  show()
  await click('Add a calendar')
  fireEvent.click(screen.getByRole('radio',{name:'An account with calendars'}))
  screen.getByText(/caldav\.icloud\.com, for Fastmail/)
  write('Server or mail address',' caldav.icloud.com ');write('Name at the server','ann');write('Password for apps','p w')
  expect(screen.getByLabelText('Password for apps').getAttribute('type')).toBe('password')
  api.addCalendar.mockRejectedValueOnce(new Error('Could not reach x.'))
  await click('Connect')
  expect([screen.getByRole('alert').textContent,(screen.getByLabelText('Password for apps') as HTMLInputElement).value]).toEqual(['Could not reach x.','p w'])
  api.addCalendar.mockResolvedValueOnce({account})
  await click('Connect')
  expect(api.addCalendar).toHaveBeenLastCalledWith({kind:'caldav',address:'caldav.icloud.com',username:'ann',password:'p w'})
  const card = within(screen.getByRole('article',{name:'iCloud'}))
  // Nothing is read before the user has chosen.
  expect([(card.getByRole('checkbox',{name:/^Work/}) as HTMLInputElement).checked,(card.getByRole('button',{name:'Read now'}) as HTMLButtonElement).disabled]).toEqual([false,true])
  await click('Add a calendar')
  fireEvent.click(screen.getByRole('radio',{name:'An account with calendars'}))
  expect((screen.getByLabelText('Password for apps') as HTMLInputElement).value).toBe('')
})

it('shows a calendar while it is read until it is done, with what was left out and what went wrong',async()=>{
  vi.useFakeTimers({shouldAdvanceTime:true})
  show()
  const card = within(await screen.findByRole('article',{name:'iCloud'}))
  api.changeCalendar.mockResolvedValue({account:{...account,running:true,calendars:[{...one,chosen:true}]}})
  api.calendars.mockResolvedValue({accounts:[{...account,running:true,calendars:[{...one,chosen:true}]}]})
  await act(async()=>{ fireEvent.click(card.getByRole('checkbox',{name:/^Work/})) })
  expect(api.changeCalendar).toHaveBeenCalledWith('k',{calendar:'w',chosen:true})
  expect(card.getAllByText('Reading')).toHaveLength(2)
  api.calendars.mockResolvedValue({accounts:[{...account,nextAt:'2026-12-29T10:00:00Z',lastOk:'2026-12-28T10:00:00Z',problem:{at:'',error:'Could not reach x.'},calendars:[{...one,chosen:true,events:12,unread:3,unreadNames:[{title:'Dinner',date:'2026-03-10'},{date:'2026-03-11'},{title:'Swim'}],withheld:1}]}]})
  await act(()=>vi.advanceTimersByTimeAsync(1600))
  await waitFor(()=>card.getByText('Did not answer'))
  expect(card.getByRole('status').textContent).toMatch(/^Could not reach x\.Solum tries again at /)
  card.getByText('Events: 12');card.getByText(/could not read in full: 3/);card.getByText('Such as: “Dinner” 2026-03-10, 2026-03-11, “Swim”');card.getByText(/whose notes they keep out: 1/);card.getByText(/^Last read/)
  // Once it is done, nobody asks any more.
  await act(()=>vi.advanceTimersByTimeAsync(1600))
  const {length} = api.calendars.mock.calls
  await act(()=>vi.advanceTimersByTimeAsync(10_000))
  expect(api.calendars.mock.calls.length).toBe(length)
})

it('asks what should happen to the events before it removes a calendar',async()=>{
  show()
  await screen.findByRole('article',{name:'iCloud'})
  await click('Remove iCloud')
  expect(api.removeCalendar).not.toHaveBeenCalled()
  await click('Cancel');await click('Remove iCloud')
  api.removeCalendar.mockResolvedValue({removed:true})
  await click('Move them to the trash')
  expect([api.removeCalendar.mock.calls,screen.queryByRole('article')]).toEqual([[['k','trash']],null])
})

it('reads a task list, writes to it and puts new tasks there only after a choice for each, and asks about one deleted task at a time',async()=>{
  const list:TaskListInfo = {id:'l',name:'Errands',chosen:false,writes:false,readonly:false,takesNew:false,tasks:0,unread:0,onlyRead:0,withheld:0,refused:0,missing:0,asks:[],places:[]}
  const answer = (...changes:Partial<TaskListInfo>[]) => ({account:{...account,taskLists:changes.map(change=>({...list,...change}))}})
  api.calendars.mockResolvedValue({accounts:[answer({},{id:'s',name:'Shared',chosen:true,readonly:true}).account]})
  show()
  const group = within(await screen.findByRole('group',{name:'Errands'})), shared = within(screen.getByRole('group',{name:'Shared'})), tick = (name:string|RegExp) => act(async()=>{ fireEvent.click(group.getByRole('checkbox',{name})) })
  expect([group.getAllByRole('checkbox').length,(shared.getByRole('checkbox',{name:/Write my changes/}) as HTMLInputElement).disabled]).toEqual([1,true])
  shared.getByText('The server only lets you read this list.')
  api.changeCalendar.mockResolvedValueOnce(answer({chosen:true,tasks:3}))
  await tick(/^Errands/)
  const writes = group.getByRole('checkbox',{name:'Write my changes to this list'}) as HTMLInputElement
  expect([writes.checked,group.queryByRole('checkbox',{name:/new tasks/})]).toEqual([false,null])
  api.changeCalendar.mockResolvedValueOnce(answer({chosen:true,writes:true,tasks:3}))
  await tick(/^Write my/)
  api.changeCalendar.mockResolvedValueOnce(answer({chosen:true,writes:true,takesNew:true,tasks:3,missing:12,refused:1,onlyRead:2,asks:[{id:'x',title:'Call Bo'},{id:'y',title:'Milk'}]}))
  await tick(/^Put new/)
  group.getByText(/^12 tasks are missing/);group.getByText(/did not accept: 1/);group.getByText(/only reads.*: 2/)
  api.changeCalendar.mockResolvedValue(answer({chosen:true,writes:true}))
  const about = within(group.getByRole('group',{name:'Milk'}))
  about.getByText('You deleted “Milk” here. It is still in this list.')
  await act(async()=>{ fireEvent.click(about.getByRole('button',{name:'Delete it there too'})) })
  expect(api.changeCalendar.mock.calls).toEqual([{chosen:true},{writes:true},{takesNew:true},{task:'y',there:'delete'}].map(change=>['k',{taskList:'l',...change}]))
})

it('tells of what is in a calendar, a list or a subscription only after a choice, whatever else is allowed there',async()=>{
  const list = {id:'l',name:'Errands',chosen:true,writes:false,readonly:false,takesNew:false,tells:false,tasks:3,unread:0,onlyRead:0,withheld:0,refused:0,missing:0,asks:[],places:[]}
  const feed:CalendarAccountInfo = {...account,id:'f',kind:'ics',name:'Feed',calendars:[{...one,id:'g',name:'Feed',chosen:true}]}, both:CalendarAccountInfo = {...account,calendars:[{...one,chosen:true,readonly:true}],taskLists:[list]}
  api.calendars.mockResolvedValue({accounts:[both,feed]})
  show()
  const box = (name:string) => within(screen.getByRole(name==='Feed'?'article':'group',{name})).getByRole('checkbox',{name:/^Tell me/}) as HTMLInputElement, tick = (name:string) => act(async()=>{ fireEvent.click(box(name)) })
  await screen.findByRole('group',{name:'Work'})
  expect(['Work','Errands','Feed'].map(name=>[box(name).checked,box(name).disabled])).toEqual([[false,false],[false,false],[false,false]])
  api.changeCalendar.mockResolvedValueOnce({account:{...both,calendars:[{...both.calendars[0],tells:true}]}}); await tick('Work')
  expect(box('Work').checked).toBe(true)
  api.changeCalendar.mockResolvedValueOnce({account:both}); await tick('Errands')
  api.changeCalendar.mockResolvedValueOnce({account:{...feed,calendars:[{...feed.calendars[0],tells:true}]}}); await tick('Feed')
  api.changeCalendar.mockResolvedValueOnce({account:feed}); await tick('Feed')
  expect(api.changeCalendar.mock.calls).toEqual([['k',{calendar:'w',tells:true}],['k',{taskList:'l',tells:true}],['f',{calendar:'g',tells:true}],['f',{calendar:'g',tells:false}]])
})

it('writes to a calendar and puts new events there only after a choice for each, and shows no such choice for a subscription',async()=>{
  const answer = (change:Partial<CalendarInfo>) => ({account:{...account,calendars:[{...one,...change}]}})
  api.calendars.mockResolvedValue({accounts:[{...answer({}).account,taskLists:[]},{...account,id:'f',kind:'ics',name:'Feed',calendars:[{...one,id:'g',chosen:true}]}]})
  show()
  const group = within(await screen.findByRole('group',{name:'Work'})), tick = (name:string|RegExp) => act(async()=>{ fireEvent.click(group.getByRole('checkbox',{name})) })
  expect([group.getAllByRole('checkbox').length,within(screen.getByRole('article',{name:'Feed'})).getAllByRole('checkbox').map(box=>box.parentElement!.textContent)]).toEqual([1,['Tell me before its events begin']])
  api.changeCalendar.mockResolvedValueOnce(answer({chosen:true,events:3}))
  await tick(/^Work/)
  expect([(group.getByRole('checkbox',{name:'Write my changes to this calendar'}) as HTMLInputElement).checked,group.queryByRole('checkbox',{name:/new events/})]).toEqual([false,null])
  api.changeCalendar.mockResolvedValueOnce(answer({chosen:true,writes:true,events:3}))
  await tick(/^Write my/)
  api.changeCalendar.mockResolvedValueOnce(answer({chosen:true,writes:true,takesNew:true,events:3,missing:12,refused:1,onlyRead:2,asks:[{id:'x',title:'Dinner'},{id:'y',title:'Swim'}]}))
  await tick(/^Put new/)
  group.getByText(/^12 events are missing/);group.getByText(/could not be written there: 1/);group.getByText(/never changes there by itself: 2\..*Solum asks what to do/)
  api.changeCalendar.mockResolvedValueOnce(answer({chosen:true,writes:true,missing:12,asks:[{id:'x',title:'Dinner'}]}))
  await act(async()=>{ fireEvent.click(within(group.getByRole('group',{name:'Swim'})).getByRole('button',{name:'Delete it in the calendar too'})) })
  api.changeCalendar.mockResolvedValueOnce(answer({chosen:true,writes:true,readonly:true}))
  await act(async()=>{ fireEvent.click(group.getByRole('button',{name:'Keep them here'})) })
  expect((group.getByRole('checkbox',{name:/^Write my/}) as HTMLInputElement).disabled).toBe(true)
  group.getByText('The server only lets you read this calendar.')
  expect(api.changeCalendar.mock.calls).toEqual([{chosen:true},{writes:true},{takesNew:true},{event:'y',there:'delete'},{missing:'keep'}].map(change=>['k',{calendar:'w',...change}]))
})

it('is where a notice about this account leads, and not where one of another or an old one does',async()=>{
  api.calendars.mockResolvedValue({accounts:[account,{...account,id:'other',name:'Fastmail'}]})
  const led = async (source:string,id:string,later=0) => {
    cleanup(); openedConnection.set({source,account:id}); vi.setSystemTime(Date.now()+later)
    show(); await screen.findByRole('article',{name:'iCloud'})
    // Its card goes to itself once it is drawn.
    await act(async()=>{})
    return document.activeElement?.getAttribute('aria-label')??null
  }
  vi.useFakeTimers({shouldAdvanceTime:true})
  expect([await led('calendar','other'),openedConnection.get()]).toEqual(['Fastmail',undefined])
  expect(await led('mcp','k')).toBeNull()
  expect([await led('calendar','k',60_000),openedConnection.get()]).toEqual([null,undefined])
})

it('chooses which projects and views have their new tasks in a list, once it may be written to',async()=>{
  const house={place:'project:p',kind:'project' as const,name:'House'}, work={place:'view:v',kind:'view' as const,name:'Work'}
  const list={id:'l',name:'Errands',chosen:true,writes:true,readonly:false,takesNew:false,tells:false,tasks:0,unread:0,onlyRead:0,withheld:0,refused:0,missing:0,asks:[],places:[house]}, other={...account,id:'o',name:'Other',taskLists:[{...list,id:'m',name:'Their list',places:[work]}]}
  api.calendars.mockResolvedValue({accounts:[{...account,taskLists:[list,{...list,id:'n',name:'Read only',writes:false}]},other],places:[house,work]})
  show()
  const group=within(await screen.findByRole('group',{name:'Errands'}))
  expect([within(screen.getByRole('group',{name:'Read only'})).queryByRole('combobox'),group.getAllByRole('option').map(({textContent})=>textContent)]).toEqual([null,['Choose a project or a view…','View: Work']])
  api.changeCalendar.mockResolvedValueOnce({account:{...account,taskLists:[{...list,places:[house,work]}]}})
  await act(async()=>{ fireEvent.change(group.getByRole('combobox'),{target:{value:'view:v'}}) })
  expect(api.changeCalendar).toHaveBeenLastCalledWith('k',{taskList:'l',place:'view:v',on:true})
  expect(within(screen.getByRole('group',{name:'Their list'})).queryByRole('button',{name:'Remove Work'})).toBeNull()
  api.changeCalendar.mockResolvedValueOnce({account:{...account,taskLists:[{...list,places:[work]}]}})
  await click('Remove House')
  expect(api.changeCalendar).toHaveBeenLastCalledWith('k',{taskList:'l',place:'project:p',on:false})
})

it('adds a Google account that is signed in already, and asks Google by itself before anything can be changed there',async()=>{
  vi.useFakeTimers({shouldAdvanceTime:true})
  const service={serviceId:'calendar',state:'connected',enabled:{read:true,write:false,send:false}}, google={...account,id:'g',kind:'google' as const,name:'Google',host:'calendar.google.com',username:'me@example.com',google:{accountId:'legacy',events:false,tasks:false},calendars:[{...one,chosen:true,readonly:true}]}
  api.calendars.mockResolvedValue({accounts:[]})
  api.googleAccounts.mockResolvedValueOnce({accounts:[{accountId:'acct_x',services:[{...service,enabled:{read:false}}]}]})
  show()
  await click('Add a calendar')
  await act(async()=>{ fireEvent.click(screen.getByRole('radio',{name:'A Google account'})) })
  screen.getByText('Open the packaged Solum app to manage Google accounts.')
  screen.getByRole('button',{name:'Refresh accounts'})
  expect((screen.getByRole('button',{name:'Connect'}) as HTMLButtonElement).disabled).toBe(true)
  fireEvent.click(screen.getByRole('radio',{name:'A calendar by its address'}))
  api.googleAccounts.mockResolvedValueOnce({accounts:[{accountId:'legacy',account:{account:'me@example.com'},services:[service]}]})
  await act(async()=>{ fireEvent.click(screen.getByRole('radio',{name:'A Google account'})) })
  api.addCalendar.mockResolvedValueOnce({account:google})
  await click('Connect')
  expect(api.addCalendar).toHaveBeenLastCalledWith({kind:'google',accountId:'legacy'})
  const card=within(screen.getByRole('article',{name:'Google'}))
  expect([card.queryByRole('button',{name:'Change the password'}),card.queryByText('The server only lets you read this calendar.'),(card.getByRole('checkbox',{name:'Write my changes to this calendar'}) as HTMLInputElement).disabled]).toEqual([null,null,true])
  api.askGoogleForChanges.mockResolvedValueOnce({signIn:{address:'https://accounts.google.com/x',scopes:[]}});api.openDesktopLink.mockResolvedValueOnce(true)
  api.calendars.mockResolvedValue({accounts:[google]})
  await click('Ask Google to let Solum change events')
  expect([api.askGoogleForChanges.mock.calls,api.openDesktopLink.mock.calls]).toEqual([[['legacy','calendar']],[['https://accounts.google.com/x','en']]])
  await act(()=>vi.advanceTimersByTimeAsync(1600))
  screen.getByText('Say yes on the page of Google that has opened. Solum waits for it.')
  expect(api.lookForCalendars).not.toHaveBeenCalled()
  const allowed={...google,google:{accountId:'legacy',events:true,tasks:false},calendars:[{...one,chosen:true}]}
  api.calendars.mockResolvedValue({accounts:[allowed]});api.lookForCalendars.mockResolvedValue({account:allowed})
  await act(()=>vi.advanceTimersByTimeAsync(1600))
  expect(api.lookForCalendars).toHaveBeenCalledWith('g')
  // Google's yes is not the user's yes for a calendar.
  expect((card.getByRole('checkbox',{name:'Write my changes to this calendar'}) as HTMLInputElement)).toMatchObject({disabled:false,checked:false})
  api.lookForCalendars.mockResolvedValue({account:google})
  await click('Stop changing events at Google')
  expect(api.endGoogleChanges).toHaveBeenCalledWith('legacy','calendar')
  card.getByRole('button',{name:'Ask Google to let Solum change events'})
})

it('has the calendars of this Mac only where the Mac app can ask, once, and with what there is to know of each',async()=>{
  api.calendars.mockResolvedValue({accounts:[],mac:false})
  const {unmount} = show()
  await click('Add a calendar')
  expect(screen.queryByRole('radio',{name:'Calendar and Reminders on this Mac'})).toBeNull()
  unmount()
  api.calendars.mockResolvedValue({accounts:[],mac:true})
  show()
  await screen.findByRole('button',{name:'Add a calendar'})
  await act(async()=>{})
  await click('Add a calendar')
  fireEvent.click(screen.getByRole('radio',{name:'Calendar and Reminders on this Mac'}))
  expect(screen.queryByRole('textbox')).toBeNull()
  const twice = {account:'Google',name:'Work'}
  const mac:CalendarAccountInfo = {id:'m',kind:'mac',name:'Apple Calendar',host:'this-mac',enabled:true,running:false,
    calendars:[{...one,id:'w',name:'Work',chosen:true,writes:true,mac:{source:'iCloud',twice:{...twice,sure:true}}},{...one,id:'g',name:'Home',mac:{source:'Google',twice:{...twice,name:'Home',sure:false}}},{...one,id:'b',name:'Birthdays',chosen:true,readonly:true,mac:{source:'Other',special:'birthdays'}},{...one,id:'s',name:'Shared',chosen:true,readonly:true,missing:4,mac:{source:'iCloud'}}],
    taskLists:[{...one,id:'l',name:'Errands',chosen:true,writes:true,tasks:2,places:[],mac:{source:'iCloud'}} as unknown as TaskListInfo&{tells:boolean}]}
  api.addCalendar.mockResolvedValueOnce({account:mac})
  await click('Connect')
  expect(api.addCalendar).toHaveBeenLastCalledWith({kind:'mac'})
  const card = within(screen.getByRole('article',{name:'Calendar and Reminders on this Mac'})), group = (name:string) => within(card.getByRole('group',{name}))
  group('Work').getByText('From iCloud');expect(group('Work').getByRole('status').textContent).toBe('It also comes in as “Work” from Google, so everything in it is here twice. Switch one of the two off.')
  expect(group('Home').getByRole('status').textContent).toMatch(/^This looks like “Home” from Google/)
  group('Birthdays').getByText(/birthdays in Contacts\. It can only be read/);group('Shared').getByText('macOS only lets Solum read this one.')
  expect((group('Birthdays').getByRole('checkbox',{name:'Write my changes to this calendar'}) as HTMLInputElement).disabled).toBe(true)
  // It is asked about what is missing all at once also where Solum only reads.
  group('Shared').getByText(/^4 events are missing/);group('Shared').getByRole('button',{name:'Keep them here'})
  // It changes what is there, and makes nothing new. It has no address and no password.
  for (const name of ['Put new events into this calendar','Put new tasks into this list']) expect(card.queryByRole('checkbox',{name})).toBeNull()
  expect([card.queryByRole('button',{name:'Change the password'}),card.queryByText(/this-mac/)]).toEqual([null,null])
  fireEvent.click(card.getByRole('button',{name:'Remove Calendar and Reminders on this Mac'}))
  card.getByText(/Nothing changes in Calendar and Reminders\./)
  // There is one Mac.
  await click('Add a calendar')
  expect(screen.queryByRole('radio',{name:'Calendar and Reminders on this Mac'})).toBeNull()
})
