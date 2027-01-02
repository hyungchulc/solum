// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { CaptureStatus } from '../../../packages/core/src/capture/captureConsent'
import type { TimelineFrame, TimelineLines } from '../../../packages/core/src/timeline/timeline'
import type { Api } from './api'
import { Timeline } from './components/Timeline'
import { WorkspaceApi } from './workspace'
import { initializeI18n } from './i18n'

const start = new Date(2026, 11, 1, 9).getTime()
const history = (count: number): TimelineFrame[] => Array.from({ length: count }, (_, i) => ({
  id: 'c' + i, at: start + i * 10_000, app: i % 2 ? 'Safari' : 'Code', title: 'Window ' + i, text: 'Screen ' + i, bookmarked: false,
}))

let all: TimelineFrame[]
const asked: string[] = []
const timeline = vi.fn(async (place: Parameters<Api['timeline']>[0]) => {
  asked.push(place.before ? 'before ' + place.before.id : place.after ? 'after ' + place.after.id : place.around === undefined ? 'newest' : 'around')
  const near = all.findIndex(frame => frame.at >= (place.around ?? 0)), middle = near < 0 ? all.length : near
  const [from, to] = place.around === undefined ? [all.length - 200, all.length] : [middle - 100, middle + 100]
  return { frames: all.slice(Math.max(0, from), to), older: false, newer: false }
})
const capture = vi.fn(async (): Promise<CaptureStatus> => ({ supported: false, state: 'off', permission: 'unknown' }))
const changeCapture = vi.fn(async (change: { on: boolean } | { paused: boolean }): Promise<CaptureStatus> => ({ supported: true, state: 'on' in change ? 'recording' : change.paused ? 'paused' : 'recording', permission: 'allowed' }))
const remove = vi.fn(async () => ({ deleted: true }))
const timelineLines = vi.fn(async (_place: Parameters<Api['timelineLines']>[0]): Promise<TimelineLines> => ({ lines: [] }))
const picture = vi.fn(async () => ({ dataUrl: 'data:image/png;base64,eA==' }))
const close = vi.fn()
const strip = () => screen.getByRole('slider')
const title = () => screen.getByRole('figure').querySelector('.timeline-title')!.textContent

const api = () => ({ timeline, timelineLines, picture, capture, changeCapture, remove }) as unknown as Api
const show = async (flags: { nativeOverlay?: boolean } = {}) => {
  render(<WorkspaceApi value={api()}><Timeline shortcut="CommandOrControl+Shift+Space" close={close} {...flags}/></WorkspaceApi>)
  await waitFor(() => expect(document.querySelector('.timeline-image-stage')?.getAttribute('aria-busy')).toBe('false'))
}
const tick = async (ms: number) => { await act(async () => { await vi.advanceTimersByTimeAsync(ms) }) }

beforeEach(() => {
  all = history(10); asked.length = 0
  act(() => initializeI18n().setPreference('en'))
  capture.mockResolvedValue({ supported: false, state: 'off', permission: 'unknown' })
  changeCapture.mockClear(); remove.mockClear(); close.mockClear()
  HTMLDialogElement.prototype.showModal = function () { this.open = true }
  HTMLDialogElement.prototype.close = function () { this.open = false }
})
afterEach(() => {
  cleanup(); vi.useRealTimers(); vi.clearAllMocks()
  delete document.documentElement.dataset.reducedMotion
})

describe('Timeline auto-play', () => {
  it('moves one capture back every 0.65 s when Continue is pressed and can be paused again', async () => {
    vi.useFakeTimers()
    render(<WorkspaceApi value={api()}><Timeline shortcut="CommandOrControl+Shift+Space" close={close}/></WorkspaceApi>)
    await act(async () => {})
    expect(title()).toBe('Window 9')
    const play = screen.getByRole('button', { name: 'Continue' })
    fireEvent.click(play)
    expect(screen.getByRole('button', { name: 'Pause' }).getAttribute('aria-pressed')).toBe('true')
    await tick(649)
    expect(title()).toBe('Window 9')
    await tick(1)
    expect(title()).toBe('Window 8')
    await tick(650)
    expect(title()).toBe('Window 7')
    fireEvent.click(screen.getByRole('button', { name: 'Pause' }))
    expect(screen.getByRole('button', { name: 'Continue' }).getAttribute('aria-pressed')).toBe('false')
    await tick(1950)
    expect(title()).toBe('Window 7')
  })

  it('stops at the oldest capture that is loaded', async () => {
    vi.useFakeTimers()
    render(<WorkspaceApi value={api()}><Timeline shortcut="CommandOrControl+Shift+Space" close={close}/></WorkspaceApi>)
    await act(async () => {})
    fireEvent.click(screen.getByRole('button', { name: 'Continue' }))
    await tick(650 * 9)
    expect(title()).toBe('Window 0')
    expect(screen.getByRole('button', { name: 'Pause' })).toBeTruthy()
    await tick(650)
    expect(title()).toBe('Window 0')
    expect(screen.getByRole('button', { name: 'Continue' })).toBeTruthy()
    // At the end it does not start again by itself.
    await tick(650 * 3)
    expect(screen.getByRole('button', { name: 'Continue' })).toBeTruthy()
  })

  it('pauses at once when the user scrolls, drags the strip, or opens a panel', async () => {
    vi.useFakeTimers()
    vi.stubGlobal('PointerEvent', MouseEvent)
    try {
      render(<WorkspaceApi value={api()}><Timeline shortcut="CommandOrControl+Shift+Space" close={close}/></WorkspaceApi>)
      await act(async () => {})
      // A scroll takes over.
      fireEvent.click(screen.getByRole('button', { name: 'Continue' }))
      await tick(650)
      expect(title()).toBe('Window 8')
      fireEvent.wheel(strip(), { deltaY: -136 })
      expect(title()).toBe('Window 7')
      expect(screen.getByRole('button', { name: 'Continue' })).toBeTruthy()
      await tick(1300)
      expect(title()).toBe('Window 7')
      // A drag takes over.
      fireEvent.click(screen.getByRole('button', { name: 'Continue' }))
      fireEvent.pointerDown(strip(), { clientX: 400, button: 0 })
      fireEvent.pointerUp(strip(), { clientX: 400, button: 0 })
      expect(screen.getByRole('button', { name: 'Continue' })).toBeTruthy()
      const held = title()
      await tick(1300)
      expect(title()).toBe(held)
      // A panel over the picture takes over.
      fireEvent.click(screen.getByRole('button', { name: 'Continue' }))
      fireEvent.click(screen.getByRole('button', { name: 'Text on this screen' }))
      expect(screen.getByRole('button', { name: 'Continue' })).toBeTruthy()
      const shown = title()
      await tick(1300)
      expect(title()).toBe(shown)
    } finally { vi.unstubAllGlobals() }
  })

  it('does not play by itself while motion is reduced', async () => {
    vi.useFakeTimers()
    document.documentElement.dataset.reducedMotion = 'on'
    render(<WorkspaceApi value={api()}><Timeline shortcut="CommandOrControl+Shift+Space" close={close}/></WorkspaceApi>)
    await act(async () => {})
    fireEvent.click(screen.getByRole('button', { name: 'Continue' }))
    expect(screen.getByRole('button', { name: 'Continue' })).toBeTruthy()
    await tick(1950)
    expect(title()).toBe('Window 9')
    expect(screen.getByRole('button', { name: 'Continue' })).toBeTruthy()
  })
})

describe('Timeline copy, recording and more', () => {
  it('copies the screen text from its panel and shows Copied', async () => {
    const writeText = vi.fn(async () => undefined)
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })
    try {
      await show()
      fireEvent.click(screen.getByRole('button', { name: 'Text on this screen' }))
      const panel = screen.getByRole('region', { name: 'Text on this screen' })
      fireEvent.click(screen.getByRole('button', { name: 'Copy text' }))
      await waitFor(() => expect(writeText).toHaveBeenCalledWith('Screen 9'))
      expect(panel.querySelector('.btn')!.textContent).toBe('Copied')
    } finally { Reflect.deleteProperty(navigator, 'clipboard') }
  })

  it('shows the recording state at the top and pauses and resumes the recording from it', async () => {
    capture.mockResolvedValue({ supported: true, state: 'recording', permission: 'allowed' })
    changeCapture.mockResolvedValueOnce({ supported: true, state: 'paused', permission: 'allowed' })
      .mockResolvedValueOnce({ supported: true, state: 'recording', permission: 'allowed' })
    await show()
    expect(await screen.findByText('Recording the screen')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Pause capture' }))
    await waitFor(() => expect(changeCapture).toHaveBeenCalledWith({ paused: true }))
    expect(await screen.findByText('Capture paused')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Resume capture' }))
    await waitFor(() => expect(changeCapture).toHaveBeenLastCalledWith({ paused: false }))
    expect(await screen.findByText('Recording the screen')).toBeTruthy()
  })

  it('offers only the switch on in the native overlay, which may not pause a recording', async () => {
    capture.mockResolvedValue({ supported: true, state: 'recording', permission: 'allowed' })
    await show({ nativeOverlay: true })
    expect(await screen.findByText('Recording the screen')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Pause capture' })).toBeNull()
    cleanup()
    capture.mockResolvedValue({ supported: true, state: 'off', permission: 'allowed' })
    changeCapture.mockResolvedValueOnce({ supported: true, state: 'recording', permission: 'allowed' })
    await show({ nativeOverlay: true })
    fireEvent.click(await screen.findByRole('button', { name: 'Record the screen' }))
    await waitFor(() => expect(changeCapture).toHaveBeenCalledWith({ on: true }))
  })

  it('opens the More menu at the top and deletes the capture that is shown', async () => {
    await show()
    expect(screen.queryByRole('menu')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'More' }))
    expect(screen.getAllByRole('menuitem').map(item => item.textContent)).toEqual(['Delete'])
    const before = asked.length
    fireEvent.click(screen.getByRole('menuitem', { name: 'Delete' }))
    await waitFor(() => expect(remove).toHaveBeenCalledWith('c9'))
    await waitFor(() => expect(asked.length).toBe(before + 1))
    expect(screen.queryByRole('menu')).toBeNull()
    expect(title()).toBe('Window 9')
  })
})
