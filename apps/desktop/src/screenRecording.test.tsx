// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { CaptureStatus } from '../../../packages/core/src/capture/captureConsent'
import { apiOf, showWorkspace } from './api'
import { CaptureNotice, RecordingOffer, ScreenRecording } from './components/ScreenRecording'
import { Timeline } from './components/Timeline'
import { initializeI18n } from './i18n'
import { WorkspaceApi } from './workspace'

/** What solumd would say, and what macOS would answer. */
let now: CaptureStatus, answer: CaptureStatus['permission'], refuse: boolean
const settle = () => { if (now.state === 'waiting' && now.permission === 'allowed') now = { ...now, state: 'recording', why: undefined } }
const send = vi.fn(async (url: string, init: RequestInit = {}) => {
  const path = url.replace('/api/', ''), body = init.body ? JSON.parse(init.body as string) : undefined
  if (path.startsWith('timeline')) return Response.json(path.includes('lines') ? { lines: [] } : { frames: [], older: false, newer: false })
  if (init.method !== undefined && init.method !== 'GET' && new Headers(init.headers).get('X-Solum-Request') !== '1') return Response.json({ error: 'No.' }, { status: 403 })
  if (path === 'capture/permission') { now = { ...now, permission: body.ask ? answer : now.permission === 'unknown' ? 'missing' : now.permission }; settle() }
  else if (path !== 'capture') return Response.json({ error: 'Not for this test.' }, { status: 404 })
  else if (init.method === 'PATCH') {
    if (refuse) return Response.json({ error: 'Only the Mac app can record the screen.' }, { status: 409 })
    if (body.on === true) { now = { ...now, state: 'waiting', why: now.permission === 'allowed' ? 'starting' : 'permission', since: '2026-12-31T03:00:00Z' }; settle() }
    else if (body.on === false) now = { supported: true, state: 'off', permission: now.permission }
    else now = { ...now, state: body.paused ? 'paused' : 'recording' }
  }
  return Response.json({ capture: now })
})
const asked = () => send.mock.calls.filter(([, init]) => init?.method && init.method !== 'GET').map(([url, init]) => `${init!.method} ${url.replace('/api/', '')} ${init!.body as string}`)
const refresh = vi.fn(async () => {})
const show = (what: React.ReactElement) => act(async () => { render(<WorkspaceApi value={apiOf('key')}>{what}</WorkspaceApi>) })
const panel = () => show(<ScreenRecording first={now} refresh={refresh}><p>the interval</p></ScreenRecording>)
const later = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })
const press = (name: string) => act(async () => { fireEvent.click(screen.getByRole('button', { name })) })
const flip = () => act(async () => { fireEvent.click(screen.getByRole('switch', { name: 'Record the screen' })) })
const pills = () => [...document.querySelectorAll('.status-pill')].map(({ textContent }) => textContent)

beforeEach(() => {
  now = { supported: true, state: 'off', permission: 'unknown' }; answer = 'missing'; refuse = false
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }); vi.stubGlobal('fetch', send)
  showWorkspace('key'); act(() => initializeI18n().setPreference('en'))
  window.matchMedia = vi.fn(() => Object.assign(new EventTarget(), { matches: false })) as unknown as typeof window.matchMedia
  HTMLDialogElement.prototype.showModal = function () { this.open = true }; HTMLDialogElement.prototype.close = function () { this.open = false }
})
afterEach(() => { cleanup(); showWorkspace(undefined); send.mockClear(); refresh.mockClear(); vi.useRealTimers(); vi.unstubAllGlobals() })

it('is off, and only looks what macOS allows without asking the user', async () => {
  await panel()
  expect(pills()).toEqual(['Off', 'Not allowed'])
  expect(asked()).toEqual(['POST capture/permission {"ask":false}'])
  expect([screen.queryByRole('button', { name: 'Pause capture' }), screen.getByText('the interval').tagName]).toEqual([null, 'P'])
})

it('keeps consent separate from macOS permission, and goes on by itself after a grant', async () => {
  await panel(); send.mockClear(); await flip()
  expect(asked()).toEqual(['PATCH capture {"on":true}'])
  expect(refresh).toHaveBeenCalledOnce()
  expect(pills()).toEqual(['Recording needs your permission', 'Not allowed'])
  expect(screen.queryByRole('button', { name: 'Pause capture' })).toBeNull()
  screen.getByText('macOS does not allow it yet.'); screen.getByText(/Switch Solum on in System Settings, under Screen Recording/)
  expect(screen.queryByRole('link', { name: 'Open System Settings' })).toBeNull()
  expect(screen.queryByRole('button', { name: 'Ask macOS' })).toBeNull()
  const go = vi.fn()
  window.addEventListener('solum:device-permissions', go, { once: true })
  fireEvent.click(screen.getByRole('button', { name: 'Permissions of this computer' }))
  expect(go).toHaveBeenCalledOnce()
  // The user was there, and comes back.
  now = { ...now, permission: 'allowed' }; send.mockClear()
  await act(async () => { window.dispatchEvent(new Event('focus')) })
  expect(asked()).toEqual(['POST capture/permission {"ask":false}'])
  expect(pills()).toEqual(['Recording the screen', 'Allowed'])
  expect(screen.queryByRole('button', { name: 'Ask macOS' })).toBeNull()
})

it('pauses, goes on and is switched off, and shows what the menu bar did meanwhile', async () => {
  now = { supported: true, state: 'recording', permission: 'allowed', since: '2026-12-31T03:00:00Z', last: '2026-12-31T03:00:10Z' }
  await panel(); screen.getByText(/^Last capture: /)
  await press('Pause capture'); expect(pills()[0]).toBe('Capture paused')
  await press('Resume capture'); expect(pills()[0]).toBe('Recording the screen')
  now = { ...now, state: 'paused' }; await later(3000); expect(pills()[0]).toBe('Capture paused')
  await flip(); expect(pills()[0]).toBe('Off')
  expect(asked()).toEqual(['PATCH capture {"paused":true}', 'PATCH capture {"paused":false}', 'PATCH capture {"on":false}'])
})

it('has no switch where no app is that could look at the screen, and says why when it is refused', async () => {
  now = { supported: false, state: 'off', permission: 'unknown' }
  await panel(); await later(10_000)
  expect([screen.queryByRole('switch'), asked(), send.mock.calls.length]).toEqual([null, [], 1])
  screen.getByText('Only the Mac app can record the screen.')
  cleanup(); now = { supported: true, state: 'off', permission: 'allowed' }; refuse = true
  await panel(); await flip()
  expect([screen.getByRole('alert').textContent, pills()[0]]).toEqual(['Only the Mac app can record the screen.', 'Off'])
})

it('keeps the empty Timeline short and shows the scope before the first recording', async () => {
  now = { supported: true, state: 'off', permission: 'allowed' }
  await show(<Timeline shortcut="Mod+Shift+T" close={() => {}}/>)
  const setup = 'Set up screen recording'
  const trigger = screen.getByRole('button', { name: setup })
  expect(trigger.getAttribute('aria-expanded')).toBe('false')
  expect(screen.queryByText(/keeps a picture of the whole screen/)).toBeNull()
  expect(screen.queryByRole('button', { name: 'Record the screen' })).toBeNull()
  await press(setup)
  expect(trigger.getAttribute('aria-expanded')).toBe('true')
  await press(setup)
  expect(screen.queryByRole('button', { name: 'Record the screen' })).toBeNull()
  await press(setup)
  expect(asked()).toEqual([])
  screen.getByText(/keeps a picture of the whole screen that you are using and the text in it.*An AI that you ask later can get what fits/)
  await press('Record the screen')
  screen.getByText('Solum does not record itself. Switch to another app for the first capture.')
  const before = send.mock.calls.filter(([url]) => url.startsWith('/api/timeline')).length
  now = { ...now, last: '2026-12-31T03:00:10Z' }; await later(3000)
  expect(send.mock.calls.filter(([url]) => url.startsWith('/api/timeline')).length).toBe(before + 1)
})

it('leaves out the way to the System Settings in the window that cannot open them', async () => {
  now = { supported: true, state: 'waiting', why: 'permission', permission: 'missing' }
  await show(<RecordingOffer settingsLink={false} stored={() => {}}/>)
  expect([screen.queryByRole('link'), screen.getByRole('button', { name: 'Ask macOS' }).tagName]).toEqual([null, 'BUTTON'])
})

it('asks once for a yes to the whole screen in a workspace that recorded the window in front', async () => {
  now = { supported: true, state: 'waiting', why: 'scope', permission: 'allowed' }
  await panel()
  expect(pills()).toEqual(['Waiting', 'Allowed'])
  screen.getByText(/So far Solum kept a picture of one window/)
  expect(screen.queryByRole('button', { name: 'Pause capture' })).toBeNull()
  await press('Record the whole screen')
  expect(asked()).toEqual(['PATCH capture {"on":true}'])
})

it('shows the one-line question in the empty Timeline and lets the person answer it', async () => {
  now = { supported: true, state: 'waiting', why: 'scope', permission: 'allowed' }
  await show(<RecordingOffer settingsLink stored={() => {}}/>)
  screen.getByText(/So far Solum kept a picture of one window/)
  await press('Record the whole screen')
  expect(asked()).toEqual(['PATCH capture {"on":true}'])
})

it('keeps the whole-screen consent visible and opens the explanation without granting access (#1009)', async () => {
  now = { supported: true, state: 'waiting', why: 'scope', permission: 'allowed' }
  const open = vi.fn()
  await show(<CaptureNotice first={now} openSettings={open}/>)
  expect(screen.getByRole('status').textContent).toContain('Whole-screen recording needs your permission.')
  expect(screen.queryByText(/So far Solum kept a picture of one window/)).toBeNull()
  await press('Review access…')
  expect(open).toHaveBeenCalledOnce()
  expect(asked()).toEqual([])
  expect(now.state).toBe('waiting')
})

it('keeps the permission action visible outside Settings until granted, and restores it on revocation', async () => {
  now = { supported: true, state: 'waiting', why: 'permission', permission: 'missing' }
  const open = vi.fn()
  await show(<CaptureNotice first={now} openSettings={open}/>)
  expect(screen.getByRole('status').textContent).toContain('Recording needs your permission')
  await press('Open the settings for it')
  expect(open).toHaveBeenCalledOnce()
  await later(30_000)
  expect(asked()).toEqual([])
  now = { ...now, permission: 'allowed' }
  await act(async () => { window.dispatchEvent(new Event('focus')) })
  expect(asked()).toEqual(['POST capture/permission {"ask":false}'])
  expect(screen.queryByRole('status')).toBeNull()
  now = { supported: true, state: 'waiting', why: 'preparing', permission: 'allowed' }
  await later(10_000)
  screen.getByText(/Getting text recognition ready/)
  expect(screen.queryByRole('button')).toBeNull()
  now = { supported: true, state: 'waiting', why: 'permission', permission: 'missing' }
  await later(10_000)
  screen.getByText('Recording needs your permission')
})

it('does not probe or show recording actions on an unsupported computer', async () => {
  now = { supported: false, state: 'off', permission: 'unknown' }
  await show(<CaptureNotice first={now} openSettings={vi.fn()}/>)
  await act(async () => { window.dispatchEvent(new Event('focus')) })
  await later(60_000)
  expect([screen.queryByRole('status'), asked(), send.mock.calls.length]).toEqual([null, [], 1])
})
