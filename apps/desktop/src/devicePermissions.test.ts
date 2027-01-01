// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { appleConnectionClient } from './appleConnections'
import { readDevicePermissions } from './devicePermissions'

const invoke = vi.hoisted(() => vi.fn())
vi.mock('@tauri-apps/api/core', () => ({ invoke }))

const microphone = async () => (await readDevicePermissions()).find(({ id }) => id === 'microphone')?.state

beforeEach(() => {
  vi.spyOn(navigator, 'platform', 'get').mockReturnValue('MacIntel')
  vi.stubGlobal('__TAURI_INTERNALS__', {})
})
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); invoke.mockReset() })

it('shows the microphone state that macOS gives, not the state of the web engine', async () => {
  vi.spyOn(appleConnectionClient, 'here').mockReturnValue(true)
  for (const [answer, state] of [['granted', 'granted'], ['prompt', 'prompt'], ['denied', 'denied'], ['restricted', 'denied']] as const) {
    invoke.mockImplementation(async command => command === 'device_permission_status' ? { microphone: answer } : undefined)
    expect(await microphone()).toBe(state)
    expect(invoke).toHaveBeenCalledWith('device_permission_status')
  }
  invoke.mockRejectedValue(new Error('unavailable'))
  expect(await microphone()).toBe('unknown')
})

it('falls back to the engine of the window where the Mac app is not there', async () => {
  vi.unstubAllGlobals()
  Object.defineProperty(navigator, 'permissions', { configurable: true, value: { query: async () => ({ state: 'granted' }) } })
  expect([await microphone(), invoke.mock.calls.length]).toEqual(['granted', 0])
})
