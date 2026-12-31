// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { DEFAULT_SOLUM_SETTINGS } from '../../../packages/core/src/settings/settings'
import { api, type Bootstrap } from './api'
import { SettingsModal } from './components/SettingsModal'

const invoke = vi.hoisted(() => vi.fn())
vi.mock('@tauri-apps/api/core', () => ({ invoke }))

let os: string
const sets = () => invoke.mock.calls.filter(([name]) => name === 'set_login_item').map(([, input]) => input.enabled)
const show = () => render(<SettingsModal data={{ settings: structuredClone(DEFAULT_SOLUM_SETTINGS), models: [], memoryStatuses: [], jobs: [], workspaceKey: 'key' } as unknown as Bootstrap} close={vi.fn()} onSettings={vi.fn()}/>)
const login = () => screen.getByRole('switch', { name: 'Launch at login' }) as HTMLButtonElement
const ready = () => waitFor(() => expect(login().disabled).toBe(false))

beforeEach(() => {
  HTMLDialogElement.prototype.showModal = function () { this.open = true }
  HTMLDialogElement.prototype.close = function () { this.open = false }
  window.matchMedia = vi.fn(() => Object.assign(new EventTarget(), { matches: false })) as unknown as typeof window.matchMedia
  vi.stubGlobal('__TAURI_INTERNALS__', {})
  vi.spyOn(navigator, 'platform', 'get').mockReturnValue('MacIntel')
  vi.spyOn(api, 'updateSettings')
  os = 'disabled'
  invoke.mockReset().mockImplementation(async (name: string, input?: { enabled: boolean }) => {
    if (name === 'login_item_status') return os
    if (name === 'set_login_item') os = input!.enabled ? 'enabled' : 'disabled'
  })
})
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals() })

it('shows what macOS says, changes it only when pressed, and saves nothing in the workspace', async () => {
  os = 'enabled'
  show()
  await waitFor(() => expect(login().getAttribute('aria-checked')).toBe('true'))
  expect(sets()).toEqual([])
  fireEvent.click(login())
  await waitFor(() => expect(login().getAttribute('aria-checked')).toBe('false'))
  await ready()
  fireEvent.click(login())
  await waitFor(() => expect(login().getAttribute('aria-checked')).toBe('true'))
  expect(sets()).toEqual([false, true])
  expect(api.updateSettings).not.toHaveBeenCalled()
})

it('follows a change in System Settings when the window gets the focus again', async () => {
  show(); await ready()
  os = 'enabled'
  act(() => { window.dispatchEvent(new Event('focus')) })
  await waitFor(() => expect(login().getAttribute('aria-checked')).toBe('true'))
  expect(sets()).toEqual([])
})

it('says so and stays off when macOS refuses, and asks for the permission that macOS waits for', async () => {
  const answer = invoke.getMockImplementation()!
  invoke.mockImplementation(async (name: string, input) => { if (name === 'set_login_item') throw new Error('Operation not permitted'); return answer(name, input) })
  show(); await ready()
  fireEvent.click(login())
  expect((await screen.findByRole('alert')).textContent).toBe('macOS did not change this. It is as it was before.')
  expect(login().getAttribute('aria-checked')).toBe('false')
  invoke.mockImplementation(async (name: string) => { if (name === 'set_login_item') os = 'requires-approval'; return os })
  await ready(); fireEvent.click(login())
  expect(await screen.findByText(/macOS still waits for your permission/)).toBeTruthy()
  expect(screen.queryByRole('alert')).toBeNull()
  expect(login().getAttribute('aria-checked')).toBe('false')
})

it('cannot be pressed when macOS has no such service or the state cannot be read', async () => {
  os = 'unsupported'
  const first = show()
  expect(await screen.findByText('This needs macOS 13 or later and the installed app.')).toBeTruthy()
  expect(login().disabled).toBe(true)
  first.unmount()
  invoke.mockRejectedValue(new Error('Unavailable'))
  show()
  expect((await screen.findByRole('alert')).textContent).toContain('could not find out')
  expect(login().disabled).toBe(true)
})

it('has the switch on Linux too, in words that fit there', async () => {
  vi.spyOn(navigator, 'platform', 'get').mockReturnValue('Linux x86_64')
  const answer = invoke.getMockImplementation()!
  show(); await ready()
  expect(screen.getByText('Opens Solum when you log in to this computer.')).toBeTruthy()
  fireEvent.click(login())
  await waitFor(() => expect(login().getAttribute('aria-checked')).toBe('true'))
  expect(sets()).toEqual([true])
  // Switched off in the system while Solum was behind.
  os = 'disabled'
  act(() => { window.dispatchEvent(new Event('focus')) })
  await waitFor(() => expect(login().getAttribute('aria-checked')).toBe('false'))
  invoke.mockImplementation(async (name: string, input) => { if (name === 'set_login_item') throw new Error('The system refused the change'); return answer(name, input) })
  await ready(); fireEvent.click(login())
  expect((await screen.findByRole('alert')).textContent).toBe('The system did not change this. It is as it was before.')
  cleanup()
  os = 'unsupported'
  show()
  expect(await screen.findByText(/This needs the installed app, in a folder/)).toBeTruthy()
  expect(login().disabled).toBe(true)
  expect(document.body.textContent).not.toMatch(/macOS did not|macOS 13|this Mac\./)
})

it('has no switch in a browser or on another system, and asks nothing', async () => {
  vi.spyOn(navigator, 'platform', 'get').mockReturnValue('Win32')
  show()
  expect(screen.queryByRole('switch', { name: 'Launch at login' })).toBeNull()
  cleanup()
  vi.spyOn(navigator, 'platform', 'get').mockReturnValue('MacIntel')
  Reflect.deleteProperty(window, '__TAURI_INTERNALS__')
  show()
  expect(screen.queryByRole('switch', { name: 'Launch at login' })).toBeNull()
  expect(invoke).not.toHaveBeenCalledWith('login_item_status')
})
