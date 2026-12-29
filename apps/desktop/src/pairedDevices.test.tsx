// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { Api, DevicesState } from './api'
import { PairedDevices } from './components/PairedDevices'
import { initializeI18n } from './i18n'
import { WorkspaceApi } from './workspace'

const closed:DevicesState = {door:{enabled:false,open:false,port:47824,address:'',refused:0},waiting:[],devices:[]}
const open:DevicesState = {...closed,door:{...closed.door,enabled:true,open:true,address:'https://mac.tail1.ts.net:9443'}}
const waiting = [{id:'w1',name:'Phone',may:['note','today'] as const,check:'012345',until:'2026-12-01T00:05:00Z'},{id:'w2',name:'Phone',may:['today'] as const,check:'999999',until:'2026-12-01T00:05:00Z'}].map(one=>({...one,may:[...one.may]}))
const api = {devices:vi.fn(),changeDevices:vi.fn(),newDeviceCode:vi.fn(),allowDevice:vi.fn(),refuseDevice:vi.fn(),endDevice:vi.fn()}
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

it('shows the code only while it is good, and not when another window has made a newer one',async()=>{
  vi.useFakeTimers({shouldAdvanceTime:true})
  await show(open)
  api.newDeviceCode.mockResolvedValueOnce({...open,codeUntil:'2026-12-01T00:05:00Z',code:'solum://pair?made-up'})
  await click('Pair a device'); within(screen.getByRole('group',{name:'Code for pairing'})).getByText('solum://pair?made-up')
  api.devices.mockResolvedValue({...open,codeUntil:'2026-12-01T00:09:00Z'})
  await act(async()=>{ await vi.advanceTimersByTimeAsync(3_100) })
  expect(screen.queryByText('solum://pair?made-up')).toBeNull()
})

it('asks about exactly one device, with its number and what it wants, and says yes or no to that one',async()=>{
  await show({...open,waiting})
  const [one,two] = screen.getAllByRole('group',{name:'Phone wants to be let in'}).map(group=>within(group))
  one!.getByText('012345'); one!.getByText(/Write quick notes · See the tasks/); two!.getByText('999999')
  expect(two!.queryByText(/Write quick notes/)).toBeNull()
  api.refuseDevice.mockResolvedValueOnce({...open,waiting:[waiting[1]!]})
  await click('No, not Phone'); expect(api.refuseDevice).toHaveBeenCalledExactlyOnceWith('w1'); expect(api.allowDevice).not.toHaveBeenCalled()
  api.allowDevice.mockResolvedValueOnce({...open,devices:[{id:'w2',name:'Phone',may:['today'],pairedAt:'2026-12-01T00:00:00Z'}]})
  await click('Yes, let Phone in'); expect(api.allowDevice).toHaveBeenCalledExactlyOnceWith('w2')
  screen.getByText(/Not used yet/)
  api.endDevice.mockRejectedValueOnce(new Error('solumd is away')); await click('End Phone'); screen.getByText('solumd is away')
  api.endDevice.mockResolvedValueOnce(open); await click('End Phone'); expect(api.endDevice).toHaveBeenLastCalledWith('w2'); screen.getByText('No device is paired.')
})
