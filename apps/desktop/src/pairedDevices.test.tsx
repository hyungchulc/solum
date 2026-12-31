// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { Api, DevicesState } from './api'
import { PairedDevices } from './components/PairedDevices'
import { initializeI18n } from './i18n'
import { readQrCode } from './qrReader'
import { WorkspaceApi } from './workspace'

const closed:DevicesState = {door:{enabled:false,open:false,port:47824,address:'',refused:0,questions:50,awake:false,asked:0},waiting:[],wishes:[],devices:[]}
const open:DevicesState = {...closed,door:{...closed.door,enabled:true,open:true,address:'https://mac.tail1.ts.net:9443'}}
const waiting = [{id:'w1',name:'Phone',may:['note','today'] as const,check:'012345',until:'2026-12-01T00:05:00Z'},{id:'w2',name:'Phone',may:['today'] as const,check:'999999',until:'2026-12-01T00:05:00Z'}].map(one=>({...one,may:[...one.may]}))
const api = {devices:vi.fn(),changeDevices:vi.fn(),newDeviceCode:vi.fn(),allowDevice:vi.fn(),refuseDevice:vi.fn(),endDevice:vi.fn(),homeNetworks:vi.fn(),letHomeIn:vi.fn(),closeHome:vi.fn(),allowDeviceWish:vi.fn(),refuseDeviceWish:vi.fn(),setDeviceRight:vi.fn(),setDeviceReads:vi.fn()}
const click = async(name:string|RegExp,index=0) => act(async()=>{ fireEvent.click(screen.getAllByRole('button',{name})[index]!) })
const show = async(state:DevicesState) => {
  api.devices.mockResolvedValue(state)
  const view = render(<WorkspaceApi value={api as unknown as Api}><PairedDevices/></WorkspaceApi>)
  await screen.findByRole('article',{name:'Your phone and other devices'})
  return view
}
beforeEach(()=>{ for (const mock of Object.values(api)) mock.mockReset();initializeI18n().setPreference('en') })
afterEach(()=>{ cleanup();vi.useRealTimers() })

it('lets devices in only after saying what that opens, and makes a code only with an address',async()=>{
  await show(closed)
  fireEvent.click(screen.getByRole('switch',{name:'Let devices in'}))
  const group = within(screen.getByRole('group',{name:'Let devices in?'}))
  group.getByText(/can do nothing there until you have said yes/); expect(api.changeDevices).not.toHaveBeenCalled()
  api.changeDevices.mockResolvedValueOnce({...open,door:{...open.door,address:''}})
  await act(async()=>{ fireEvent.click(group.getByRole('button',{name:'Let devices in'})) })
  expect(api.changeDevices).toHaveBeenCalledExactlyOnceWith({enabled:true,port:47824})
  screen.getByText('tailscale serve --bg --https=9443 http://127.0.0.1:47824')
  expect((screen.getByRole('button',{name:'Pair a device'}) as HTMLButtonElement).disabled).toBe(true)
  fireEvent.change(screen.getByLabelText(/Address of this computer/),{target:{value:open.door.address}})
  api.changeDevices.mockResolvedValueOnce(open); await click('Save')
  expect(api.changeDevices).toHaveBeenLastCalledWith({address:open.door.address})
  api.changeDevices.mockResolvedValueOnce(closed)
  await act(async()=>{ fireEvent.click(screen.getByRole('switch',{name:'Let devices in'})) })
  expect(api.changeDevices).toHaveBeenLastCalledWith({enabled:false})
})

const HOME = 'In my home network, without Tailscale', home = {id:'n1',subnet:'192.168.1.0/24',router:'192.168.1.1',address:'192.168.1.23',sure:true,yes:false}, noTailscale = {...open,door:{...open.door,address:''}}
const inHome = (more:object):DevicesState => ({...noTailscale,door:{...noTailscale.door,home:{open:true,at:['192.168.1.23:47824'],networks:[{...home,yes:true}],...more}}})
const on = (name:string) => screen.getByRole('switch',{name}).getAttribute('aria-checked')
it('lets devices in from the home network only after a yes to the network that it shows, and then pairs without another address',async()=>{
  await show(noTailscale)
  expect([on(HOME),(screen.getByRole('button',{name:'Pair a device'}) as HTMLButtonElement).disabled]).toEqual(['false',true])
  screen.getByText('Everybody in this network can reach the door, and nobody comes in without your yes.')
  api.homeNetworks.mockResolvedValueOnce([home]); await turn(HOME)
  const asked = within(screen.getByRole('group',{name:'Network 192.168.1.0/24, router 192.168.1.1'}))
  asked.getByText(/Your yes counts only for this network/); expect(asked.queryByText(/cannot tell this router/)).toBeNull(); expect(api.letHomeIn).not.toHaveBeenCalled()
  await click('Cancel'); expect([screen.queryByText(/Your yes counts only/),on(HOME)]).toEqual([null,'false'])
  // One that it could take for another one.
  api.homeNetworks.mockResolvedValueOnce([{...home,sure:false}]); await turn(HOME); screen.getByText(/cannot tell this router/)
  api.letHomeIn.mockResolvedValueOnce(inHome({})); await click('Let them in from here')
  expect(api.letHomeIn).toHaveBeenCalledExactlyOnceWith('n1')
  screen.getByText('Open at 192.168.1.23:47824')
  expect([on(HOME),screen.queryByText(/Your yes counts only/),(screen.getByRole('button',{name:'Pair a device'}) as HTMLButtonElement).disabled]).toEqual(['true',null,false])
  api.closeHome.mockResolvedValueOnce(noTailscale); await turn(HOME); expect(api.closeHome).toHaveBeenCalledOnce(); expect(on(HOME)).toBe('false')
  api.homeNetworks.mockResolvedValueOnce([]); await turn(HOME); screen.getByText('Solum finds no home network now, so this way is closed.')
})
it('says that it is closed in another network, and asks for that one anew',async()=>{
  await show(inHome({open:false,at:[],networks:[{...home,id:'n2'}]}))
  expect(on(HOME)).toBe('true'); within(screen.getByRole('group',{name:/^Network/})).getByText('Solum does not know this network, so this way is closed here.')
  expect((screen.getByRole('button',{name:'Pair a device'}) as HTMLButtonElement).disabled).toBe(true)
  api.letHomeIn.mockResolvedValueOnce(inHome({open:false,at:[],problem:{error:'Another program uses port 47824. Choose another one.',text:{key:'Another program uses port {port}. Choose another one.',params:{port:47824}}}}))
  await click('Let them in from here'); expect(api.letHomeIn).toHaveBeenCalledExactlyOnceWith('n2')
  expect(screen.getByRole('alert').textContent).toBe('Another program uses port 47824. Choose another one.')
})

it('shows the code only while it is good, and not when another window has made a newer one',async()=>{
  vi.useFakeTimers({shouldAdvanceTime:true,now:new Date('2026-12-01T00:00:00Z')})
  await show(open)
  api.newDeviceCode.mockResolvedValueOnce({...open,codeUntil:'2026-12-01T00:05:00Z',code:'solum://pair?made-up'})
  await click('Pair a device'); within(screen.getByRole('group',{name:'Code for pairing'})).getByText('solum://pair?made-up')
  api.devices.mockResolvedValue({...open,codeUntil:'2026-12-01T00:09:00Z'})
  await act(async()=>{ await vi.advanceTimersByTimeAsync(3_100) })
  expect(screen.queryByText('solum://pair?made-up')).toBeNull()
})

/** The squares of the picture, as a camera sees them: what is drawn, on white. */
const squares = (picture:Element) => {
  const [left,top,size] = picture.getAttribute('viewBox')!.split(' ').map(Number) as [number,number,number], [paper,ink] = [...picture.children]
  expect([left,top,paper!.getAttribute('width'),paper!.getAttribute('fill'),ink!.getAttribute('fill')]).toEqual([-4,-4,String(size),'white','black'])
  const rows = Array.from({length:size-8},()=>Array<boolean>(size-8).fill(false))
  for (const [,x,y,run] of ink!.getAttribute('d')!.matchAll(/M(\d+) (\d+)h(\d+)v1h-\3z/g)) rows[Number(y)]!.fill(true,Number(x),Number(x)+Number(run))
  return rows
}
it('shows the code as a picture for a camera too, which goes away with the text in time',async()=>{
  vi.useFakeTimers({shouldAdvanceTime:true,now:new Date('2026-12-01T00:00:00Z')})
  const text = 'solum://pair?v=1&address=https%3A%2F%2Fmac.tail1.ts.net%3A9443&secret=solum_pair_'+'x'.repeat(43), good = {...open,codeUntil:'2026-12-01T00:05:00Z'}
  const view = await show(open), make = async() => { api.devices.mockResolvedValue(good);api.newDeviceCode.mockResolvedValueOnce({...good,code:text});await click('Pair a device') }
  const passes = (ms:number) => act(async()=>{ await vi.advanceTimersByTimeAsync(ms) })
  const gone = () => { expect(screen.queryByRole('img',{name:'QR code for pairing'})).toBeNull();expect(view.container.innerHTML).not.toContain('solum_pair_') }
  await make()
  const picture = within(screen.getByRole('group',{name:'Code for pairing'})).getByRole('img',{name:'QR code for pairing'})
  expect(readQrCode(squares(picture)).text).toBe(text)
  await passes(20_000); screen.getByRole('img',{name:'QR code for pairing'})
  // Used.
  api.devices.mockResolvedValue({...open,waiting:[waiting[0]!]}); await passes(5_000); gone()
  // Over, while solumd cannot say so.
  await make(); api.devices.mockRejectedValue(new Error('solumd is away'))
  await passes(4*60_000); screen.getByRole('img',{name:'QR code for pairing'})
  await passes(60_000); gone()
})

it('asks about exactly one device, with its number and what it wants, and says yes or no to that one',async()=>{
  await show({...open,waiting})
  const [one,two] = screen.getAllByRole('group',{name:'Phone wants to be let in'}).map(group=>within(group))
  one!.getByText('012345'); one!.getByText(/Write quick notes/); one!.getByText(/See the tasks/); two!.getByText('999999')
  expect(two!.queryByText(/Write quick notes/)).toBeNull()
  api.refuseDevice.mockResolvedValueOnce({...open,waiting:[waiting[1]!]})
  await click('No, not Phone'); expect(api.refuseDevice).toHaveBeenCalledExactlyOnceWith('w1'); expect(api.allowDevice).not.toHaveBeenCalled()
  api.allowDevice.mockResolvedValueOnce({...open,devices:[{id:'w2',name:'Phone',may:['today'],mayNot:[],reads:{kinds:[],tags:null},since:{today:'2026-12-01T00:00:00Z'},pairedAt:'2026-12-01T00:00:00Z'}]})
  await click('Yes, let Phone in'); expect(api.allowDevice).toHaveBeenCalledExactlyOnceWith('w2',['today'])
  screen.getByText(/Not used yet/)
  api.endDevice.mockRejectedValueOnce(new Error('solumd is away')); await click('End Phone'); screen.getByText('solumd is away')
  api.endDevice.mockResolvedValueOnce(open); await click('End Phone'); expect(api.endDevice).toHaveBeenLastCalledWith('w2'); screen.getByText('No device is paired.')
})

const tablet:DevicesState['devices'][number] = {id:'d1',name:'Tablet',may:['note'],mayNot:['done'],reads:{kinds:[],tags:null},since:{note:'2026-12-01T00:00:00Z'},pairedAt:'2026-12-01T00:00:00Z'}
const turn = (name:string|RegExp) => act(async()=>{ fireEvent.click(screen.getByRole('switch',{name})) })
it('has a switch for each right at the pairing, all on, and says yes to what is left on',async()=>{
  await show({...open,waiting:[{...waiting[0]!,may:['note','today','done']}]})
  const group = within(screen.getByRole('group',{name:'Phone wants to be let in'})), yes = group.getByRole('button',{name:'Yes, let Phone in'}) as HTMLButtonElement
  expect(group.getAllByRole('switch').map(one=>[one.getAttribute('aria-label'),one.getAttribute('aria-checked')])).toEqual([['Phone may: Write quick notes','true'],['Phone may: See the tasks and events that are due today or overdue','true'],['Phone may: Check off tasks that are due today or overdue','true']])
  await turn(/Check off/); await turn(/Write quick/); await turn(/See the/); expect(yes.disabled).toBe(true)
  await turn(/Write quick/); await turn(/See the/); expect(yes.disabled).toBe(false)
  api.allowDevice.mockResolvedValueOnce(open); await click('Yes, let Phone in')
  expect(api.allowDevice).toHaveBeenCalledExactlyOnceWith('w1',['note','today'])
})

it('shows the two weeks and the photos as rights of their own, at the pairing and in the list',async()=>{
  const weeks = 'Phone may: See the titles and times of the tasks and events of the next two weeks', photos = 'Phone may: Send photos, spoken notes and files'
  await show({...open,waiting:[{...waiting[0]!,may:['note','ahead','files']}]})
  await turn(photos); api.allowDevice.mockResolvedValueOnce({...open,devices:[{...tablet,name:'Phone',may:['note','ahead'],mayNot:['files'],since:{note:'2026-12-01T00:00:00Z',ahead:'2026-12-01T00:00:00Z'}}]})
  await click('Yes, let Phone in'); expect(api.allowDevice).toHaveBeenCalledExactlyOnceWith('w1',['note','ahead'])
  const row = within(screen.getByRole('list',{name:'Paired devices'}))
  expect([weeks,photos].map(name=>row.getByRole('switch',{name}).getAttribute('aria-checked'))).toEqual(['true','false'])
  await turn(photos); expect(api.setDeviceRight).toHaveBeenLastCalledWith('d1','files',true)
})

it('asks about more for a device that is let in, with what it may already, and answers exactly that question',async()=>{
  await show({...open,wishes:[{id:'q1',device:'d1',name:'Tablet',may:['note'],more:['today','done'],until:'2026-12-01T00:05:00Z'}],devices:[tablet]})
  const group = () => within(screen.getByRole('group',{name:'Tablet wants to do more'}))
  group().getByText('It may already: Write quick notes'); expect(group().queryByRole('switch',{name:/Write quick notes/})).toBeNull()
  await act(async()=>{ fireEvent.click(group().getByRole('switch',{name:/See the tasks/})) })
  api.allowDeviceWish.mockRejectedValueOnce(new Error('It is over')); await click('Yes, allow it for Tablet'); screen.getByText('It is over')
  expect(api.allowDeviceWish).toHaveBeenLastCalledWith('q1',['done'])
  api.refuseDeviceWish.mockResolvedValueOnce({...open,devices:[tablet]}); await click('No, nothing more for Tablet')
  expect(api.refuseDeviceWish).toHaveBeenCalledExactlyOnceWith('q1'); expect(screen.queryByRole('group',{name:'Tablet wants to do more'})).toBeNull()
  expect(api.setDeviceRight).not.toHaveBeenCalled()
})

it('takes one right away or gives it back with its switch, and says since when each is on',async()=>{
  await show({...open,devices:[tablet]})
  const row = within(screen.getByRole('list',{name:'Paired devices'})), on = () => row.getAllByRole('switch').map(one=>one.getAttribute('aria-checked'))
  expect(on()).toEqual(['true','false']); expect(row.getAllByText(/Since/)).toHaveLength(1)
  api.setDeviceRight.mockResolvedValueOnce({...open,devices:[{...tablet,may:[],mayNot:['note','done'],since:{}}]})
  await turn('Tablet may: Write quick notes'); expect(api.setDeviceRight).toHaveBeenLastCalledWith('d1','note',false)
  expect(on()).toEqual(['false','false']); expect(row.queryByText(/Since/)).toBeNull()
  api.setDeviceRight.mockResolvedValueOnce({...open,devices:[{...tablet,may:['done'],mayNot:['note'],since:{done:'2026-12-02T00:00:00Z'}}]})
  await turn('Tablet may: Check off tasks that are due today or overdue'); expect(api.setDeviceRight).toHaveBeenLastCalledWith('d1','done',true)
  expect(on()).toEqual(['false','true'])
})

it('lets the user choose the kinds and tags of records for one device, with nothing on at first',async()=>{
  const phone = {...tablet,name:'Phone',may:['note'] as DevicesState['devices'][number]['may'],mayNot:['records','change'] as DevicesState['devices'][number]['may']}, given = (reads:typeof phone.reads) => ({...open,devices:[{...phone,may:['note','records'] as typeof phone.may,reads},{...tablet,id:'d2'}]})
  await show({...open,devices:[phone,{...tablet,id:'d2'}]})
  expect(screen.queryByRole('group',{name:/may read/})).toBeNull()
  api.setDeviceRight.mockResolvedValueOnce(given({kinds:[],tags:null})); await turn('Phone may: Read the records that you choose for it')
  const group = () => within(screen.getByRole('group',{name:'What Phone may read'})), on = () => group().getAllByRole('switch').filter(one=>one.getAttribute('aria-checked')==='true').map(one=>one.getAttribute('aria-label')!.split(': ')[1])
  expect(on()).toEqual([]); group().getByText('It can read nothing yet.'); expect(screen.getAllByRole('group',{name:/may read/})).toHaveLength(1)
  api.setDeviceReads.mockResolvedValueOnce(given({kinds:['note'],tags:null})); await turn('Phone may read: Notes')
  expect(api.setDeviceReads).toHaveBeenLastCalledWith('d1',{kinds:['note'],tags:null}); expect(on()).toEqual(['Notes']); expect(group().queryByText('It can read nothing yet.')).toBeNull()
  api.setDeviceReads.mockResolvedValueOnce(given({kinds:['note'],tags:[]})); await turn('Phone may read: Only with certain tags')
  expect(api.setDeviceReads).toHaveBeenLastCalledWith('d1',{kinds:['note'],tags:[]}); group().getByText('It can read nothing yet.')
  fireEvent.change(group().getByLabelText('Tags'),{target:{value:'home, , shop'}})
  api.setDeviceReads.mockResolvedValueOnce(given({kinds:['note'],tags:['home','shop']})); await click('Save: Tags')
  expect(api.setDeviceReads).toHaveBeenLastCalledWith('d1',{kinds:['note'],tags:['home','shop']}); expect((group().getByLabelText('Tags') as HTMLInputElement).value).toBe('home, shop')
  api.setDeviceReads.mockRejectedValueOnce(new Error('solumd is away')); await turn('Phone may read: Screen captures'); screen.getByText('solumd is away'); expect(on()).toEqual(['Notes','Only with certain tags'])
})

it('says of the chat what it opens and that it costs, and lets the number of questions a day be changed',async()=>{
  const chat = 'Phone may: Ask your AI through this computer and answer its questions. That uses up your plans, and it can do what a chat in the app can do.'
  await show({...open,door:{...open.door,asked:12},waiting:[{...waiting[0]!,may:['note','chat']}]})
  await turn(chat); api.allowDevice.mockResolvedValueOnce(open); await click('Yes, let Phone in')
  expect(api.allowDevice).toHaveBeenCalledExactlyOnceWith('w1',['note'])
  cleanup();await show({...open,door:{...open.door,asked:12}})
  screen.getByText('In the last 24 hours: 12. Each one uses up your plans.')
  const field = screen.getByLabelText('Questions a day from your devices') as HTMLInputElement, save = screen.getByRole('button',{name:'Save: Questions a day from your devices'}) as HTMLButtonElement
  expect([field.value,save.disabled]).toEqual(['50',true])
  fireEvent.change(field,{target:{value:'20'}}); api.changeDevices.mockResolvedValueOnce({...open,door:{...open.door,questions:20}})
  await act(async()=>{ fireEvent.click(save) })
  expect(api.changeDevices).toHaveBeenLastCalledWith({questions:20}); expect(field.value).toBe('20')
})

it('has the switch that keeps the computer awake only where that can be done, and says so while it does it',async()=>{
  const name = 'Keep this computer awake while devices are let in'
  await show(open); expect(screen.queryByRole('switch',{name})).toBeNull()
  cleanup();await show({...open,door:{...open.door,keepsAwake:false}})
  screen.getByText(/^Only while it is on power/)
  api.changeDevices.mockResolvedValueOnce({...open,door:{...open.door,awake:true,keepsAwake:true}}); await turn(name)
  expect(api.changeDevices).toHaveBeenLastCalledWith({awake:true}); screen.getByText('Solum keeps this computer awake now, as long as it is on power.')
})
