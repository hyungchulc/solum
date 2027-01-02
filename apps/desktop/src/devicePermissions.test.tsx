// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { appleConnectionClient, appleServices } from './appleConnections'
import { DevicePermissionLink, DevicePermissions, PermissionSummary } from './components/DevicePermissions'
import { readDevicePermissions, readNativePermissions, type NativePermissions } from './devicePermissions'
import { consumePermissionResume, permissionEvent, reopenForPermissions } from './macPermissions'
import { apiOf, type Bootstrap } from './api'
import { newlyMissing, usePermissionNavigation } from './usePermissionNavigation'

const { invoke, api } = vi.hoisted(() => ({ invoke: vi.fn(), api: { capturePermission: vi.fn() } }))
vi.mock('@tauri-apps/api/core', () => ({ invoke }))
vi.mock('./workspace', () => ({ useApi: () => api }))
const granted = (): NativePermissions => ({ screen: 'granted', speech: 'granted', microphone: 'granted', notifications: 'granted' })
let native: NativePermissions
const row = (name: string) => within(screen.getByRole('article', { name }))

beforeEach(() => {
  native = granted()
  vi.stubGlobal('__TAURI_INTERNALS__', { invoke })
  vi.stubEnv('DEV', false)
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Macintosh')
  vi.spyOn(appleConnectionClient, 'here').mockReturnValue(true)
  api.capturePermission.mockResolvedValue({ permission: 'unknown' })
  invoke.mockImplementation(async (command: string) => {
    if (command === 'device_permission_status') return native
    if (command === 'quick_write_accessibility') return { scope: 'all', pane: 'control' }
    if (command === 'apple_connection_permissions') return appleServices.map(service => ({ service, permission: 'not-asked', pending: false }))
    if (command === 'check_apple_mail_read_permission' || command === 'check_apple_notes_read_permission') return 'target-not-running'
    if (command === 'request_speech_recognition') { native.speech = 'denied'; return 'denied' }
    if (command === 'quick_write_settings') return true
    if (command === 'device_permission_action' || command === 'reopen_for_permissions') return
    throw Error(command)
  })
})
afterEach(() => {
  cleanup()
  localStorage.clear()
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
  vi.resetAllMocks()
  vi.useRealTimers()
})

describe('Mac authorization', () => {
  it('says in the row of the closed list what is allowed and what is missing, and never leaves it empty', async () => {
    const visit = vi.fn(), original = invoke.getMockImplementation()!
    window.addEventListener(permissionEvent, visit, { once: true })
    native.microphone = 'prompt'
    render(<PermissionSummary/>)
    expect(screen.getByText('Checking…')).toBeTruthy()
    expect(await screen.findByText('4 of 5 allowed. Missing: Microphone.')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Configure: Permissions of this computer' }))
    expect(visit).toHaveBeenCalledOnce()
    native.microphone = 'granted'
    fireEvent.focus(window)
    expect(await screen.findByText('All allowed.')).toBeTruthy()
    // As in the list, the helper that has just been started knows better about the screen, and a connection counts once it was asked for.
    api.capturePermission.mockResolvedValue({ supported: true, permission: 'missing' })
    invoke.mockImplementation(async (command: string) => command === 'apple_connection_permissions'
      ? [{ service: 'calendar', permission: 'denied', pending: false }, { service: 'reminders', permission: 'allowed', pending: false }, { service: 'contacts', permission: 'not-asked', pending: false }] : original(command))
    fireEvent.focus(window)
    expect(await screen.findByText('5 of 7 allowed. Missing: Screen & System Audio Recording, Calendar.')).toBeTruthy()
    invoke.mockRejectedValue(Error('no answer'))
    api.capturePermission.mockRejectedValue(Error('no answer'))
    fireEvent.focus(window)
    expect(await screen.findByText(/^Not known: Screen & System Audio Recording, Microphone, /)).toBeTruthy()
  })

  it('closes the list from the row of its other buttons', async () => {
    const close = vi.fn()
    render(<DevicePermissions done={close}/>)
    const done = await screen.findByRole('button', { name: 'Done' })
    expect([...done.parentElement!.children].map(button => button.textContent)).toEqual(['Allow all', 'Check again', 'Done'])
    fireEvent.click(done)
    expect(close).toHaveBeenCalledOnce()
  })

  it('uses only native answers, including the pane and per-app access, and rejects malformed grants', async () => {
    const summary = await readDevicePermissions()
    expect(summary.find(row => row.id === 'accessibility')).toMatchObject({ access: { scope: 'all', pane: 'control' }, state: 'granted' })
    expect(summary.find(row => row.id === 'microphone')?.state).toBe('granted')
    invoke.mockResolvedValueOnce({ microphone: true, notifications: 3, screen: 'allowed', speech: 'limited' })
    expect(Object.values(await readNativePermissions())).toEqual(['unknown', 'unknown', 'unknown', 'unknown'])
  })

  it('only checks on mount, rechecks on a timer, and leaves unchecked services and Messages alone', async () => {
    render(<DevicePermissions/>)
    expect(await screen.findAllByRole('article')).toHaveLength(13)
    expect(row('Calendar').getByRole<HTMLInputElement>('checkbox').checked).toBe(false)
    expect(row('Messages').queryByRole('button')).toBeNull()
    expect(row('Apple Notes').getByText('Open Notes to check access.')).toBeTruthy()
    expect(row('Apple Notes').queryByRole('button')).toBeNull()
    expect(row('Mail').getByText('Mail must already be open.')).toBeTruthy()
    expect(row('Device Control and Data Access').getByText('All apps')).toBeTruthy()
    native.microphone = 'denied'
    expect(await row('Microphone').findByText('Not allowed', {}, { timeout: 2200 })).toBeTruthy()
    expect(api.capturePermission).toHaveBeenCalledWith(false)
    expect(invoke.mock.calls.every(([command]) => ['device_permission_status', 'quick_write_accessibility', 'apple_connection_permissions', 'check_apple_mail_read_permission', 'check_apple_notes_read_permission'].includes(command))).toBe(true)
  })

  it('shows all five device permissions on first setup and offers the separate optional connections without starting them', async () => {
    render(<DevicePermissions selection={{ chosen: new Set(), change: vi.fn() }}/>)
    const items = await screen.findAllByRole('article')
    expect(items).toHaveLength(5)
    for (const name of ['Screen & System Audio Recording', 'Microphone', 'Speech Recognition', 'Device Control and Data Access', 'System notifications']) {
      expect(row(name).getByRole('checkbox')).toBeTruthy()
    }
    expect(screen.getByText(/Accessibility ·/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: /Connections/ }))
    expect(row('Calendar').getByRole<HTMLInputElement>('checkbox').checked).toBe(false)
    expect(row('Apple Notes').getByText('Open Notes to check access.')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: /This computer/ }))
    expect(screen.getAllByRole('article')).toHaveLength(5)
    expect(invoke.mock.calls.some(([command]) => command.startsWith('request_'))).toBe(false)
  })

  it('checks Notes separately and only requests its Automation permission on an explicit press', async () => {
    let granted = false
    vi.spyOn(appleConnectionClient, 'notesPreflight').mockImplementation(async () => granted ? 'event-permitted' : 'consent-required')
    const original = invoke.getMockImplementation()!
    invoke.mockImplementation(async (command, args) => {
      if (command !== 'request_notes_automation') return original(command, args)
      granted = true
    })
    render(<DevicePermissions/>)
    await screen.findByRole('article', { name: 'Apple Notes' })
    expect(row('Apple Notes').getByRole<HTMLInputElement>('checkbox').checked).toBe(false)
    expect(granted).toBe(false)
    fireEvent.click(row('Apple Notes').getByRole('button', { name: 'Allow' }))
    expect(await row('Apple Notes').findByText('Allowed')).toBeTruthy()
    expect(invoke.mock.calls.filter(([command]) => command.startsWith('request_'))).toEqual([['request_notes_automation']])
    expect(row('Mail').getByText('Mail must already be open.')).toBeTruthy()
  })

  it('asks the OS once per selected permission, waits for the answer, and routes refusal to Settings only on another press', async () => {
    native.microphone = native.speech = 'prompt'
    render(<DevicePermissions/>)
    await screen.findByRole('article', { name: 'Microphone' })
    fireEvent.click(screen.getByRole('button', { name: 'Allow all' }))
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('device_permission_action', { action: 'microphone' }))
    expect(invoke).not.toHaveBeenCalledWith('request_speech_recognition')
    native.microphone = 'granted'
    await waitFor(() => expect(row('Speech Recognition').getByText('Not allowed')).toBeTruthy())
    expect(invoke.mock.calls.filter(([name]) => name === 'request_speech_recognition')).toHaveLength(1)
    expect(invoke.mock.calls.some(([name]) => name === 'request_apple_connection_permission' || name === 'quick_write_settings')).toBe(false)
    fireEvent.click(row('Speech Recognition').getByRole('button', { name: 'Open System Settings' }))
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('quick_write_settings', { pane: 'speech' }))
  })

  it.each(['stop', 'leave'])('cancels the next request when you %s', async how => {
    native.microphone = native.speech = 'prompt'
    vi.useFakeTimers()
    await act(async () => { render(<DevicePermissions/>); await vi.advanceTimersByTimeAsync(0) })
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Allow all' })) })
    expect(invoke).toHaveBeenCalledWith('device_permission_action', { action: 'microphone' })
    if (how === 'stop') fireEvent.click(screen.getByRole('button', { name: 'Stop' }))
    else cleanup()
    native.microphone = 'granted'
    await act(async () => { await vi.advanceTimersByTimeAsync(1500) })
    expect(invoke.mock.calls.some(([name]) => name === 'request_speech_recognition')).toBe(false)
  })

  it('keeps a fresh screen result across stale app polls and offers a restart only after a grant', async () => {
    native.screen = 'missing'
    api.capturePermission.mockResolvedValue({ supported: true, permission: 'allowed' })
    vi.useFakeTimers()
    await act(async () => {
      render(<DevicePermissions reopen={<button type="button">Restart</button>}/>)
      await vi.advanceTimersByTimeAsync(1200)
    })
    const recording = row('Screen & System Audio Recording')
    expect(recording.getByText('Allowed')).toBeTruthy()
    expect(recording.getByRole('button', { name: 'Restart' })).toBeTruthy()
    api.capturePermission.mockResolvedValue({ supported: true, permission: 'missing' })
    await act(async () => { fireEvent.focus(window) })
    expect(recording.queryByText('Allowed')).toBeNull()
    expect(recording.queryByRole('button', { name: 'Restart' })).toBeNull()
  })

  it('marks a restart for just this workspace and consumes it only once', async () => {
    await reopenForPermissions('test-A')
    expect(consumePermissionResume('test-B')).toBe(false)
    expect(consumePermissionResume('test-A')).toBe(true)
    expect(consumePermissionResume('test-A')).toBe(false)
    invoke.mockRejectedValueOnce(Error('cannot restart'))
    await expect(reopenForPermissions('test-A')).rejects.toThrow()
    expect(consumePermissionResume('test-A')).toBe(false)
  })

  it('shows a loss once and forgets it only after an observed recovery or switch-off', () => {
    expect(newlyMissing('test', { screen: true })).toBe(false)
    expect(newlyMissing('test', { screen: false })).toBe(false)
    expect(newlyMissing('test', { screen: undefined })).toBe(false)
    expect(newlyMissing('other', { screen: true })).toBe(false)
    expect(newlyMissing('test', { screen: true })).toBe(true)
    expect(newlyMissing('test', { screen: true })).toBe(false)
    expect(newlyMissing('test', { screen: false })).toBe(false)
    expect(newlyMissing('test', { screen: 'off' })).toBe(false)
    expect(newlyMissing('test', { screen: true })).toBe(false)
  })

  it('uses the shared navigation event and keeps native-only controls off other computers', async () => {
    vi.mocked(appleConnectionClient.here).mockReturnValue(false)
    const visit = vi.fn()
    window.addEventListener(permissionEvent, visit, { once: true })
    render(<><DevicePermissionLink/><DevicePermissions/></>)
    fireEvent.click(screen.getByRole('button', { name: 'Permissions of this computer' }))
    expect(visit).toHaveBeenCalledOnce()
    expect(screen.getByText('Microphone')).toBeTruthy()
    expect(screen.queryByText('Allow all')).toBeNull()
    expect(invoke).not.toHaveBeenCalled()
  })
})

it('leaves the dashboard visible after Setup and visits Settings if access is later lost', async () => {
  const visit = vi.fn(), meetingWatch = vi.fn().mockResolvedValue({ others: false, own: [] })
  vi.spyOn(await import('./api'), 'apiOf').mockReturnValue({ meetingWatch } as unknown as ReturnType<typeof apiOf>)
  function Page({ done }: { done: boolean }) {
    const data = { workspaceKey: 'fresh', settings: { general: { onboardingCompleted: done } },
      capture: { supported: true, state: 'on' } } as Bootstrap
    usePermissionNavigation(data, !done, visit)
    return null
  }
  const key = 'solum.permissions.granted.fresh'
  native.screen = 'missing'
  const view = render(<Page done={false}/>)
  view.rerender(<Page done={true}/>)
  await waitFor(() => expect(localStorage.getItem(key)).toBe(''))
  expect(visit).not.toHaveBeenCalled()
  native.screen = 'granted'
  fireEvent.focus(window)
  await waitFor(() => expect(localStorage.getItem(key)).toBe('screen'))
  native.screen = 'missing'
  fireEvent.focus(window)
  await waitFor(() => expect(visit).toHaveBeenCalledOnce())
})
