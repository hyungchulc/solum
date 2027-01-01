// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { MICROPHONE_SETTINGS, microphonePermission, requestMicrophonePermission } from './microphonePermission'

const invoke = vi.hoisted(() => vi.fn())
vi.mock('@tauri-apps/api/core', () => ({ invoke }))

beforeEach(() => { vi.stubGlobal('__TAURI_INTERNALS__', {}) })
afterEach(() => { vi.unstubAllGlobals(); invoke.mockReset() })

it('reads what macOS says about the microphone without asking, and asks only through its own call', async () => {
  expect(MICROPHONE_SETTINGS).toBe('x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone')
  for (const answer of ['granted', 'denied', 'restricted', 'prompt'] as const) {
    invoke.mockResolvedValueOnce(answer)
    expect(await microphonePermission()).toBe(answer)
  }
  expect(invoke.mock.calls).toEqual([['microphone_permission'], ['microphone_permission'], ['microphone_permission'], ['microphone_permission']])
  invoke.mockResolvedValueOnce('granted')
  expect(await requestMicrophonePermission()).toBe('granted')
  expect(invoke).toHaveBeenLastCalledWith('request_microphone_permission')
})

it('answers nothing where the call failed or did not give one of its answers', async () => {
  invoke.mockResolvedValueOnce(true)
  expect(await microphonePermission()).toBeUndefined()
  invoke.mockRejectedValueOnce(new Error('unavailable'))
  expect(await requestMicrophonePermission()).toBeUndefined()
})

it('does not call the native side outside the Mac app', async () => {
  vi.unstubAllGlobals()
  expect([await microphonePermission(), await requestMicrophonePermission(), invoke.mock.calls.length]).toEqual([undefined, undefined, 0])
})
