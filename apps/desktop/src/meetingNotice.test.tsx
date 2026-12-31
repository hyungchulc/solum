// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { MeetingWatchStatus } from '../../../packages/core/src/meetings/meetingWatch'
import { apiOf, showWorkspace } from './api'
import { MeetingNotice } from './components/MeetingNotice'
import { MeetingSettings } from './components/MeetingSettings'
import { RecordingBar } from './components/RecordingBar'
import { initializeI18n } from './i18n'
import { microphone } from './microphone'
import type { RecorderState } from './recorder'
import { WorkspaceApi } from './workspace'

const OFF: RecorderState = { step: 'off', ms: 0, keptMs: 0, quiet: false, waiting: false }
const fake = vi.hoisted(() => ({ state: undefined as unknown, listeners: new Set<() => void>(), stop: vi.fn(), notice: vi.fn(async () => {}) }))
vi.mock('./recorder', () => ({
  recorder: { get: () => fake.state, watch: (listener: () => void) => { fake.listeners.add(listener); return () => { fake.listeners.delete(listener) } }, stop: fake.stop },
  problemOn: () => '', RecorderProblem: class {},
}))
vi.mock('./nativeNotices', () => ({ nativeNotices: { observe: fake.notice, enabled: () => false } }))
const record = (next: Partial<RecorderState>) => { fake.state = { ...OFF, ...next }; fake.listeners.forEach(listener => listener()) }

/** What solumd says, and what macOS would answer. */
let now: MeetingWatchStatus, answer: MeetingWatchStatus['permission'], stale: boolean
const send = vi.fn(async (url: string, init: RequestInit = {}) => {
  const path = url.replace('/api/meetings/watch', ''), body = init.body ? JSON.parse(init.body as string) : undefined
  if (init.method && init.method !== 'GET' && new Headers(init.headers).get('X-Solum-Request') !== '1') return Response.json({ error: 'No.' }, { status: 403 })
  if (path === '/call') {
    if (stale) return Response.json({ error: 'Stale call' }, { status: 409 })
    now = { ...now, call: { ...now.call!, state: 'taken' } }
  } else if (path === '/permission') { if (body.ask) now = { ...now, permission: answer } }
  else if (path !== '') return Response.json({ error: 'Not for this test.' }, { status: 404 })
  else if (init.method === 'PATCH') now = 'app' in body ? { ...now, own: body.own ? [...now.own, body.app] : now.own.filter(id => id !== body.app) } : { ...now, ...body }
  return Response.json({ meetings: now })
})
const asked = () => send.mock.calls.filter(([, init]) => init?.method && init.method !== 'GET').map(([url, init]) => `${url.replace('/api/meetings/watch', '')} ${init!.body as string}`)
const begin = vi.fn((_app: string, own?: string) => { record({ step: 'recording', own }) })
const show = (what: React.ReactElement) => act(async () => { render(<WorkspaceApi value={apiOf('key')}>{what}</WorkspaceApi>) })
const later = (ms = 3000) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })
const press = (name: string) => act(async () => { fireEvent.click(screen.getByRole('button', { name })) })
const call = (state: NonNullable<MeetingWatchStatus['call']>['state'], id = 'a') => { now = { ...now, call: { id, app: 'Zoom', state } } }

beforeEach(() => {
  now = { supported: true, notice: true, own: [], others: false, permission: 'unknown' }; answer = 'missing'; stale = false; fake.state = OFF
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }); vi.stubGlobal('fetch', send)
  showWorkspace('key'); act(() => initializeI18n().setPreference('en'))
})
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); vi.clearAllMocks(); fake.listeners.clear(); showWorkspace(undefined) })

describe('the notice of a call', () => {
  const notice = () => show(<MeetingNotice begin={begin}/>)
  const words = () => screen.queryByRole('status')?.textContent ?? ''

  it('offers to record, and begins only after the press', async () => {
    await notice(); expect(words()).toBe('')
    call('ask'); await later(); await later()
    expect(words()).toContain('Zoom is using the microphone. That may be a meeting.')
    expect([begin.mock.calls.length, asked(), fake.notice.mock.calls.length]).toEqual([0, [], 1])
    await press('Record it')
    expect([asked(), begin.mock.calls]).toEqual([['/call {"id":"a","what":"record"}'], [['Zoom']]])
    expect(words()).toBe('')
  })
  it('goes with Not now, and records nothing', async () => {
    call('ask'); await notice(); await press('Not now'); await later()
    expect([words(), asked(), begin.mock.calls.length]).toEqual(['', ['/call {"id":"a","what":"no"}'], 0])
  })
  it('records nothing when another window was first', async () => {
    call('ask'); await notice(); stale = true; await press('Record it'); expect(begin).not.toHaveBeenCalled()
    cleanup(); call('own', 'b'); await notice(); expect(begin).not.toHaveBeenCalled()
  })
  it('begins by itself once, says so with a notification, and ends when the call is over or gone', async () => {
    call('own'); await notice(); await later(); await later()
    expect([begin.mock.calls, asked(), fake.notice.mock.calls.length, fake.stop.mock.calls.length]).toEqual([[['Zoom', 'a']], ['/call {"id":"a","what":"own"}'], 1, 0])
    call('over'); await later(); expect(fake.stop).toHaveBeenCalledTimes(1)
    expect(words()).toBe('')
    // Such as after a locked screen, a workspace that says no, or a new solumd that knows this call by another name.
    for (const gone of [undefined, { id: 'other', app: 'Zoom', state: 'ask' as const }]) { fake.stop.mockClear(); now = { ...now, call: gone }; await later(); expect(fake.stop).toHaveBeenCalledTimes(1) }
  })
  it('asks instead of beginning by itself while captions or a spoken message have the microphone', async () => {
    const hold = microphone.hold('captions', true, () => {})
    call('own'); await notice(); await later(); await later()
    expect([begin.mock.calls.length, asked(), words().includes('Do you want to record it?')]).toEqual([0, [], true])
    hold.release(); await later(); expect(begin.mock.calls).toEqual([['Zoom', 'a']])
  })
  it('offers the end of a recording that was begun by hand, and leaves it alone otherwise', async () => {
    call('taken'); record({ step: 'recording' }); await notice(); await later()
    call('over'); await later()
    expect([words().includes('the meeting is probably over. Solum is still recording.'), fake.stop.mock.calls.length]).toEqual([true, 0])
    await press('Keep recording'); await later(); expect(words()).toBe('')
    // The next recording began after that call, so its end says nothing.
    await act(async () => record({ step: 'off' })); await act(async () => record({ step: 'recording' })); await later(); expect(words()).toBe('')
    call('taken', 'b'); await later(); call('over', 'b'); await later(); await press('End the recording')
    expect(fake.stop).toHaveBeenCalledTimes(1)
  })
  it('asks no more on a computer that cannot tell, and goes on after an answer that did not come', async () => {
    now = { ...now, supported: false }; await notice(); await later(60_000); expect(send).toHaveBeenCalledTimes(1)
    cleanup(); send.mockClear(); send.mockRejectedValueOnce(new TypeError('Failed to fetch')); now = { ...now, supported: true }; call('ask')
    await notice(); await later(); expect(words()).toContain('Zoom')
  })
})

it('shows in the bar that a recording began by itself and what is in it', async () => {
  const bar = () => within(screen.getByRole('group')).getByRole('status').textContent
  record({ step: 'recording', own: 'a', others: { state: 'waiting' } }); await show(<RecordingBar/>)
  expect(bar()).toBe('Recording, begun by itself · only the microphone')
  await act(async () => record({ step: 'recording', others: { state: 'on', app: 'Zoom', heard: false } })); expect(bar()).toBe('Recording · nothing heard from Zoom yet')
  await act(async () => record({ step: 'recording', others: { state: 'on', app: 'Zoom', heard: true } })); expect(bar()).toBe('Recording · with the sound of Zoom')
  await act(async () => record({ step: 'recording' })); expect(bar()).toBe('Recording')
  // The microphone was unplugged, and the recording goes on with another one. Not each one has a name.
  await act(async () => record({ step: 'recording', moved: 'MacBook Microphone' })); expect(bar()).toBe('Recording · the microphone is now MacBook Microphone')
  await act(async () => record({ step: 'recording', moved: '' })); expect(bar()).toBe('Recording · another microphone is used now')
  screen.getByRole('button', { name: 'End the recording' })
})

describe('the settings', () => {
  const flip = (name: string) => act(async () => { fireEvent.click(screen.getByRole('switch', { name })) })
  beforeEach(() => { now = { ...now, notice: false } })
  it('takes each yes on its own, and offers no browser for a recording by itself', async () => {
    await show(<MeetingSettings/>)
    expect(screen.queryByRole('group', { name: 'Record without asking' })).toBeNull()
    await flip('Notice calls')
    const apps = within(screen.getByRole('group', { name: 'Record without asking' })).getAllByRole('button')
    expect([apps.map(({ textContent }) => textContent).includes('Google Chrome'), apps.every(app => app.getAttribute('aria-pressed') === 'false')]).toEqual([false, true])
    await press('Zoom')
    expect([screen.getByRole('button', { name: 'Zoom' }).getAttribute('aria-pressed'), asked()]).toEqual(['true', [' {"notice":true}', ' {"app":"zoom","own":true}']])
  })
  it('asks macOS when the sound of the others is switched on, and not before', async () => {
    await show(<MeetingSettings/>); expect(asked()).toEqual([])
    await flip('Record the sound of the others')
    expect(asked()).toEqual([' {"others":true}', '/permission {"ask":true}'])
    screen.getByText('Not allowed'); answer = 'allowed'; await press('Ask macOS'); screen.getByText('Allowed')
    expect(screen.queryByRole('button', { name: 'Ask macOS' })).toBeNull()
  })
  it('says what is wrong, and that another computer cannot do it', async () => {
    now = { ...now, notice: true, problem: 'system' }; await show(<MeetingSettings/>); screen.getByText(/^This version of macOS cannot tell/)
    cleanup(); now = { ...now, supported: false }; await show(<MeetingSettings/>); screen.getByText('Only the Mac app can notice calls.'); expect(screen.queryByRole('switch')).toBeNull()
  })
})

it('looks once every three seconds, however often a recording has begun and ended meanwhile', async () => {
  await show(<MeetingNotice begin={begin}/>)
  for (let i = 0; i < 4; i++) { await act(async () => record({ step: 'recording' })); await act(async () => record({ step: 'off' })) }
  // All at once, before any answer.
  await act(async () => { record({ step: 'recording' }) })
  send.mockClear(); await later(9000); expect(send).toHaveBeenCalledTimes(3)
})
