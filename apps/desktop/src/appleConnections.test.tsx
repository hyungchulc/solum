// @vitest-environment jsdom
import {cleanup,fireEvent,render,screen,waitFor} from '@testing-library/react'
import {afterEach,describe,expect,it,vi} from 'vitest'
import {AppleConnections} from './components/AppleConnections'
import {appleServices,createAppleConnectionClient,type AppleConnectionClient,type ApplePermissionRow} from './appleConnections'

afterEach(()=>cleanup())
const rows:ApplePermissionRow[]=appleServices.map(service=>({service,permission:'not-asked',pending:false}))
describe('Apple connection permissions',()=>{
  it('does not prompt or verify on mount; requests only clicked service; counts only on explicit verify',async()=>{
    const client:AppleConnectionClient={
      here:()=>true,
      status:vi.fn().mockResolvedValue(rows),
      request:vi.fn().mockResolvedValue(undefined),
      verify:vi.fn().mockResolvedValue(2),
    }
    render(<AppleConnections client={client}/>)
    await screen.findAllByRole('button',{name:'Allow on Mac'})
    expect(client.request).not.toHaveBeenCalled()
    expect(client.verify).not.toHaveBeenCalled()
    expect(screen.getAllByText('Data connector not ready yet')).toHaveLength(4)
    const calendar=screen.getByRole('heading',{name:'Calendar'}).closest('article')!
    const button=calendar.querySelector('button')!
    ;(client.status as ReturnType<typeof vi.fn>).mockResolvedValue(rows.map(row=>row.service==='calendar'?{...row,permission:'allowed'}:row))
    fireEvent.click(button)
    await waitFor(()=>expect(client.request).toHaveBeenCalledExactlyOnceWith('calendar'))
    await screen.findByRole('button',{name:'Verify local access'})
    expect(client.verify).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button',{name:'Verify local access'}))
    expect(await screen.findByText('Local access checked. Available containers or lists: 2')).toBeTruthy()
    expect(client.verify).toHaveBeenCalledExactlyOnceWith('calendar')
    expect(screen.getByRole('heading',{name:'Mail'}).closest('article')?.textContent).toContain('Not available yet')
    expect(screen.getByRole('heading',{name:'Messages'}).closest('article')?.textContent).toContain('Not available yet')
  })
  it('does not invoke native methods outside a supported window',()=>{
    const client:AppleConnectionClient={here:()=>false,status:vi.fn(),request:vi.fn(),verify:vi.fn()}
    render(<AppleConnections client={client}/>)
    expect(screen.getByText('Apple permission controls require the packaged macOS app.')).toBeTruthy()
    expect(client.status).not.toHaveBeenCalled()
    expect(screen.queryByRole('button',{name:'Allow on Mac'})).toBeNull()
  })
  it('validates exact native status and count; location cannot be verified',async()=>{
    const invoke=vi.fn().mockResolvedValue(rows)
    const client=createAppleConnectionClient(invoke,()=>true)
    expect(await client.status()).toEqual(rows)
    invoke.mockResolvedValue([...rows.slice(0,3),rows[0]])
    await expect(client.status()).rejects.toThrow('Invalid')
    const calls=invoke.mock.calls.length
    await expect(client.verify('location')).rejects.toThrow('does not support')
    expect(invoke).toHaveBeenCalledTimes(calls)
    invoke.mockResolvedValue(-1)
    await expect(client.verify('contacts')).rejects.toThrow('Invalid')
  })
})
