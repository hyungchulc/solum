// @vitest-environment jsdom
import {readFileSync} from 'node:fs'
import {join} from 'node:path'
import {cleanup,fireEvent,render,screen,waitFor} from '@testing-library/react'
import {afterEach,describe,expect,it,vi} from 'vitest'
import {AppleConnections} from './components/AppleConnections'
import {appleServices,createAppleConnectionClient,type AppleConnectionClient,type ApplePermissionRow} from './appleConnections'

afterEach(()=>cleanup())
const rows:ApplePermissionRow[]=appleServices.map(service=>({service,permission:'not-asked',pending:false}))
describe('Apple connection permissions',()=>{
  it('native Mail bridge is fixed to local Mail and cannot send an event or ask consent',()=>{
    const source=readFileSync(join(import.meta.dirname,'../src-tauri/src/apple_connections.m'),'utf8')
    const preflight=source.slice(source.indexOf('int solum_apple_mail_read_preflight(void)'))
    expect(preflight).toContain('runningApplicationsWithBundleIdentifier:@"com.apple.mail"')
    expect(preflight).toContain('AECreateDesc(typeKernelProcessID, &pid, sizeof(pid), &address)')
    expect(preflight).toContain('AEDeterminePermissionToAutomateTarget(&address, kAECoreSuite, kAEGetData, false)')
    expect(preflight).not.toMatch(/AESend|NSAppleScript|launchApplication|openApplicationAtURL|requestAccess|sqlite|osascript/)
  })
  it('only checks fixed Mail read-event preflight on explicit click and never claims mailbox access',async()=>{
    const client:AppleConnectionClient={here:()=>true,status:vi.fn().mockResolvedValue(rows),request:vi.fn(),openSettings:vi.fn(),verify:vi.fn(),mailPreflight:vi.fn().mockResolvedValue('event-permitted')}
    render(<AppleConnections client={client}/>)
    const check=await screen.findByRole('button',{name:'Check Mail read-event permission'})
    expect(client.mailPreflight).not.toHaveBeenCalled()
    fireEvent.click(check)
    await screen.findByText('Mail read-event preflight permitted. Mailbox access has not been verified.')
    expect(client.mailPreflight).toHaveBeenCalledExactlyOnceWith()
    expect(client.request).not.toHaveBeenCalled()
    expect(client.verify).not.toHaveBeenCalled()
    expect(screen.getByRole('heading',{name:'Mail'}).closest('article')?.textContent).toContain('Mail is looked for under Apple Mail, below.')
    fireEvent.blur(window)
    expect(screen.queryByText('Mail read-event preflight permitted. Mailbox access has not been verified.')).toBeNull()
  })
  it('validates fixed native command and rejects unknown values or incompatible windows',async()=>{
    const invoke=vi.fn().mockResolvedValue('consent-required')
    const client=createAppleConnectionClient(invoke,()=>true)
    expect(await client.mailPreflight()).toBe('consent-required')
    expect(invoke).toHaveBeenCalledExactlyOnceWith('check_apple_mail_read_permission')
    invoke.mockResolvedValue('connected')
    await expect(client.mailPreflight()).rejects.toThrow('Invalid Mail')
    const inaccessible=createAppleConnectionClient(invoke,()=>false)
    await expect(inaccessible.mailPreflight()).rejects.toThrow('not available')
    expect(invoke).toHaveBeenCalledTimes(2)
  })

  it('does not prompt or verify on mount; requests only clicked service; counts only on explicit verify',async()=>{
    const client:AppleConnectionClient={
      here:()=>true,
      status:vi.fn().mockResolvedValue(rows),
      request:vi.fn().mockResolvedValue(undefined),
      openSettings:vi.fn().mockResolvedValue(undefined),
      verify:vi.fn().mockResolvedValue(2),
      mailPreflight:vi.fn(),
    }
    render(<AppleConnections client={client}/>)
    await screen.findAllByRole('button',{name:'Allow on Mac'})
    expect(client.request).not.toHaveBeenCalled()
    expect(client.verify).not.toHaveBeenCalled()
    // Only photos have nothing that reads them.
    expect(screen.getAllByText('Data connector not ready yet')).toHaveLength(1)
    screen.getByText('Once it is allowed, you choose the calendars under Calendars, above.')
    screen.getByText('Once it is allowed, you choose the lists under Calendars, above.')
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
    expect(screen.getByRole('heading',{name:'Mail'}).closest('article')?.textContent).toContain('Mail is looked for under Apple Mail, below.')
    // What macOS has for Messages can only send, so it is not something that comes later.
    expect(screen.getByRole('heading',{name:'Messages'}).closest('article')?.textContent).toMatch(/Unavailable.*no way to read it.*BlueBubbles/)
    expect(screen.queryByText('Not available yet')).toBeNull()
  })
  it('leads to the choice of calendars only once macOS allows it, and only with a press',async()=>{
    const client:AppleConnectionClient={here:()=>true,status:vi.fn().mockResolvedValue(rows),request:vi.fn(),openSettings:vi.fn(),verify:vi.fn(),mailPreflight:vi.fn()}, openCalendars=vi.fn().mockResolvedValue(undefined)
    const {unmount}=render(<AppleConnections client={client} openCalendars={openCalendars}/>)
    await screen.findAllByRole('button',{name:'Allow on Mac'})
    expect(screen.queryByRole('button',{name:'Choose calendars'})).toBeNull()
    unmount()
    // Only adding events is not reading them.
    client.status=vi.fn().mockResolvedValue(rows.map(row=>({...row,permission:row.service==='calendar'?'write-only':'allowed'})))
    render(<AppleConnections client={client} openCalendars={openCalendars}/>)
    const lists=await screen.findByRole('button',{name:'Choose lists'})
    expect(screen.queryByRole('button',{name:'Choose calendars'})).toBeNull()
    expect(openCalendars).not.toHaveBeenCalled()
    fireEvent.click(lists)
    await waitFor(()=>expect(openCalendars).toHaveBeenCalledOnce())
    openCalendars.mockRejectedValueOnce(new Error('No answer.'))
    fireEvent.click(await screen.findByRole('button',{name:'Choose lists'}))
    expect((await screen.findByRole('alert')).textContent).toBe('No answer.')
    expect(client.request).not.toHaveBeenCalled()
  })
  it('does not invoke native methods outside a supported window',()=>{
    const client:AppleConnectionClient={here:()=>false,status:vi.fn(),request:vi.fn(),openSettings:vi.fn(),verify:vi.fn(),mailPreflight:vi.fn()}
    render(<AppleConnections client={client}/>)
    expect(screen.getByText('Apple permission controls require the packaged macOS app.')).toBeTruthy()
    expect(client.status).not.toHaveBeenCalled()
    expect(screen.queryByRole('button',{name:'Allow on Mac'})).toBeNull()
  })
  it('validates exact native status and count; location cannot be verified',async()=>{
    const invoke=vi.fn().mockResolvedValue(rows)
    const client=createAppleConnectionClient(invoke,()=>true)
    expect(await client.status()).toEqual(rows)
    invoke.mockResolvedValue([...rows.slice(0,4),rows[0]])
    await expect(client.status()).rejects.toThrow('Invalid')
    const calls=invoke.mock.calls.length
    await expect(client.verify('location')).rejects.toThrow('does not support')
    await expect(client.verify('photos')).rejects.toThrow('does not support')
    expect(invoke).toHaveBeenCalledTimes(calls)
    invoke.mockResolvedValue(-1)
    await expect(client.verify('contacts')).rejects.toThrow('Invalid')
  })
  it('keeps the last rows when a passive check fails and waits for a fresh grant before verifying',async()=>{
    const allowed=rows.map(row=>row.service==='calendar'?{...row,permission:'allowed' as const}:row)
    const status=vi.fn().mockResolvedValue(allowed)
    const client:AppleConnectionClient={here:()=>true,status,request:vi.fn(),openSettings:vi.fn(),verify:vi.fn(),mailPreflight:vi.fn()}
    render(<AppleConnections client={client}/>)
    const verify=await screen.findByRole('button',{name:'Verify local access'}) as HTMLButtonElement
    status.mockRejectedValueOnce(new Error('offline'))
    fireEvent.focus(window)
    await waitFor(()=>expect(verify.disabled).toBe(true))
    expect(screen.getByRole('button',{name:'Verify local access'})).toBe(verify)
    fireEvent.focus(window)
    await waitFor(()=>expect(verify.disabled).toBe(false))
    expect(client.verify).not.toHaveBeenCalled()
  })
  it('refreshes lost permission on focus, clears historic counts and opens only the chosen OS settings pane',async()=>{
    const allowed=rows.map(row=>row.service==='calendar'?{...row,permission:'allowed' as const}:row)
    const denied=rows.map(row=>row.service==='calendar'?{...row,permission:'denied' as const}:row)
    const client:AppleConnectionClient={here:()=>true,status:vi.fn().mockResolvedValue(allowed),request:vi.fn(),openSettings:vi.fn().mockResolvedValue(undefined),verify:vi.fn().mockResolvedValue(2),mailPreflight:vi.fn()}
    render(<AppleConnections client={client}/>)
    fireEvent.click(await screen.findByRole('button',{name:'Verify local access'}))
    expect(await screen.findByText('Local access checked. Available containers or lists: 2')).toBeTruthy()
    ;(client.status as ReturnType<typeof vi.fn>).mockResolvedValue(denied)
    fireEvent.focus(window)
    const card=screen.getByRole('heading',{name:'Calendar'}).closest('article')!
    await waitFor(()=>expect(card.textContent).toContain('Not allowed'))
    expect(screen.queryByText('Local access checked. Available containers or lists: 2')).toBeNull()
    expect(screen.queryByRole('button',{name:'Verify local access'})).toBeNull()
    fireEvent.click(Array.from(card.querySelectorAll('button')).find(button=>button.textContent==='Open System Settings')!)
    await waitFor(()=>expect(client.openSettings).toHaveBeenCalledExactlyOnceWith('calendar'))
    expect(client.request).not.toHaveBeenCalled()
    expect(client.verify).toHaveBeenCalledTimes(1)
  })
  it('does not preserve permission-allowed UI on status failure and never verifies Photos assets',async()=>{
    const allowed=rows.map(row=>row.service==='photos'?{...row,permission:'allowed' as const}:row)
    const client:AppleConnectionClient={here:()=>true,status:vi.fn().mockResolvedValue(allowed),request:vi.fn(),openSettings:vi.fn(),verify:vi.fn(),mailPreflight:vi.fn()}
    render(<AppleConnections client={client}/>)
    await screen.findByText('Permission allowed')
    const photos=screen.getByRole('heading',{name:'Photos'}).closest('article')!
    expect(photos.textContent).toContain('Data connector not ready yet')
    expect(photos.textContent).not.toContain('Verify local access')
    ;(client.status as ReturnType<typeof vi.fn>).mockRejectedValue(Error('unavailable'))
    fireEvent.click(screen.getByRole('button',{name:'Check permissions again'}))
    await screen.findByRole('alert')
    expect(screen.queryByText('Permission allowed')).toBeNull()
    expect(client.request).not.toHaveBeenCalled();expect(client.verify).not.toHaveBeenCalled()
  })

  it('discards a local access count if the permission changes during verification',async()=>{
    const allowed=rows.map(row=>row.service==='contacts'?{...row,permission:'allowed' as const}:row)
    const limited=rows.map(row=>row.service==='contacts'?{...row,permission:'limited' as const}:row)
    const status=vi.fn().mockResolvedValue(allowed)
    const client:AppleConnectionClient={here:()=>true,status,request:vi.fn(),openSettings:vi.fn(),verify:vi.fn().mockImplementation(async()=>{status.mockResolvedValue(limited);return 8}),mailPreflight:vi.fn()}
    render(<AppleConnections client={client}/>)
    fireEvent.click(await screen.findByRole('button',{name:'Verify local access'}))
    await screen.findByText('Limited permission')
    expect(screen.queryByText('Local access checked. Available containers or lists: 8')).toBeNull()
    expect(client.request).not.toHaveBeenCalled()
  })

})
