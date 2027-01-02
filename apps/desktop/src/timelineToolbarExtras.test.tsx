// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { CaptureStatus } from '../../../packages/core/src/capture/captureConsent'
import { initializeI18n } from './i18n'
import { COPY_FEEDBACK_MS, CopyTextButton, PlaybackButton, RecordingControls, TimelineMoreMenu, captureWords, copyScreenText } from './components/TimelineToolbarExtras'

const capture = (state: CaptureStatus['state'], extra: Partial<CaptureStatus> = {}): CaptureStatus =>
  ({ supported: true, state, permission: 'allowed', ...extra })

beforeEach(() => { act(() => initializeI18n().setPreference('en')) })
afterEach(() => { cleanup(); vi.useRealTimers(); vi.clearAllMocks() })

describe('copying the text of the screen', () => {
  it('copies the text as it is and refuses nothing to copy', async () => {
    const write = vi.fn(async () => true)
    expect(await copyScreenText('Screen 1', write)).toBe(true)
    expect(write).toHaveBeenCalledWith('Screen 1')
    expect(await copyScreenText('   \n', write)).toBe(false)
    expect(write).toHaveBeenCalledTimes(1)
  })

  it('shows Copied for a moment after a copy, and says what to do when the clipboard is refused', async () => {
    vi.useFakeTimers()
    const copy = vi.fn(async () => true)
    render(<CopyTextButton text="Words on the screen" copy={copy}/>)
    const button = screen.getByRole('button', { name: 'Copy text' }) as HTMLButtonElement
    expect(button.disabled).toBe(false)
    await act(async () => { fireEvent.click(button) })
    expect(copy).toHaveBeenCalledWith('Words on the screen')
    expect(button.textContent).toBe('Copied')
    expect(button.querySelector('svg')).not.toBeNull()
    act(() => vi.advanceTimersByTime(COPY_FEEDBACK_MS - 1))
    expect(button.textContent).toBe('Copied')
    act(() => vi.advanceTimersByTime(1))
    expect(button.textContent).toBe('Copy text')
    copy.mockResolvedValueOnce(false)
    await act(async () => { fireEvent.click(button) })
    expect(button.textContent).toBe('Select and copy manually')
  })

  it('is disabled when there is no text, and clears its feedback when another capture is shown', async () => {
    vi.useFakeTimers()
    const copy = vi.fn(async () => true)
    const page = render(<CopyTextButton text="Screen 1" copy={copy}/>)
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Copy text' })) })
    expect(screen.getByRole('button').textContent).toBe('Copied')
    page.rerender(<CopyTextButton text="Screen 2" copy={copy}/>)
    expect(screen.getByRole('button').textContent).toBe('Copy text')
    page.rerender(<CopyTextButton text="  " copy={copy}/>)
    expect((screen.getByRole('button') as HTMLButtonElement).disabled).toBe(true)
    page.unmount()
    act(() => vi.advanceTimersByTime(COPY_FEEDBACK_MS))
  })
})

describe('playback button', () => {
  it('plays when it is stopped and pauses while it plays', () => {
    const toggle = vi.fn()
    const page = render(<PlaybackButton playing={false} onToggle={toggle}/>)
    fireEvent.click(screen.getByRole('button', { name: 'Play the captures' }))
    expect(toggle).toHaveBeenCalledTimes(1)
    page.rerender(<PlaybackButton playing onToggle={toggle}/>)
    fireEvent.click(screen.getByRole('button', { name: 'Pause' }))
    expect(toggle).toHaveBeenCalledTimes(2)
    page.rerender(<PlaybackButton playing={false} disabled onToggle={toggle}/>)
    expect((screen.getByRole('button', { name: 'Play the captures' }) as HTMLButtonElement).disabled).toBe(true)
  })
})

describe('recording controls', () => {
  it('shows nothing on a computer that does not record the screen', () => {
    const { container } = render(<RecordingControls capture={{ supported: false, state: 'off', permission: 'unknown' }}/>)
    expect(container.innerHTML).toBe('')
  })

  it('names the state of the screen recording and offers the change that fits it', () => {
    const change = vi.fn()
    const page = render(<RecordingControls capture={capture('recording')} onChangeCapture={change}/>)
    expect(screen.getByText('Recording the screen')).toBeTruthy()
    expect(screen.getByText('Recording the screen').closest('.timeline-capture')!.getAttribute('data-state')).toBe('recording')
    const pause = screen.getByRole('button', { name: 'Pause capture' })
    expect(pause.hasAttribute('data-active')).toBe(true)
    fireEvent.click(pause)
    expect(change).toHaveBeenLastCalledWith({ paused: true })

    page.rerender(<RecordingControls capture={capture('paused')} onChangeCapture={change}/>)
    expect(screen.getByText('Capture paused')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Resume capture' }))
    expect(change).toHaveBeenLastCalledWith({ paused: false })

    page.rerender(<RecordingControls capture={capture('off', { permission: 'unknown' })} onChangeCapture={change}/>)
    expect(screen.getByText('Off')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Record the screen' }))
    expect(change).toHaveBeenLastCalledWith({ on: true })

    page.rerender(<RecordingControls capture={capture('waiting', { why: 'scope' })} onChangeCapture={change}/>)
    fireEvent.click(screen.getByRole('button', { name: 'Record the whole screen' }))
    expect(change).toHaveBeenLastCalledWith({ on: true })
  })

  it('says with one sign that it records, and everything else in words', () => {
    const words = () => document.querySelector('.timeline-capture > :not(.recording-dot)')!.className
    const page = render(<RecordingControls capture={capture('recording')}/>)
    expect([words(), document.querySelectorAll('.recording-dot').length]).toEqual(['sr-only', 1])
    // The button that pauses it is a sign of its own.
    page.rerender(<RecordingControls capture={capture('recording')} onChangeCapture={vi.fn()}/>)
    expect([words(), document.querySelectorAll('.recording-dot').length]).toEqual(['sr-only', 0])
    page.rerender(<RecordingControls capture={capture('paused')}/>)
    expect([words(), document.querySelectorAll('.recording-dot').length]).toEqual(['', 1])
  })

  it('keeps the button still while waiting for permission or while a change is on its way', () => {
    const change = vi.fn()
    const page = render(<RecordingControls capture={capture('waiting', { why: 'permission' })} onChangeCapture={change}/>)
    expect(screen.getByText('Recording needs your permission')).toBeTruthy()
    const waiting = screen.getByRole('button', { name: 'Recording needs your permission' }) as HTMLButtonElement
    expect(waiting.disabled).toBe(true)
    fireEvent.click(waiting)
    expect(change).not.toHaveBeenCalled()
    page.rerender(<RecordingControls capture={capture('recording')} busy onChangeCapture={change}/>)
    expect((screen.getByRole('button', { name: 'Pause capture' }) as HTMLButtonElement).disabled).toBe(true)
    // Without a handler the chip still tells how the recording stands.
    page.rerender(<RecordingControls capture={capture('recording')}/>)
    expect(screen.getByText('Recording the screen')).toBeTruthy()
    expect(screen.queryByRole('button')).toBeNull()
  })

  it('names the states of a recording and lets it start and end', () => {
    const toggle = vi.fn()
    const page = render(<RecordingControls capture={capture('off')} meeting="off" onToggleMeeting={toggle}/>)
    fireEvent.click(screen.getByRole('button', { name: 'Record a meeting' }))
    expect(toggle).toHaveBeenCalledTimes(1)
    page.rerender(<RecordingControls meeting="starting" onToggleMeeting={toggle}/>)
    expect((screen.getByRole('button', { name: 'Starting the recording…' }) as HTMLButtonElement).disabled).toBe(true)
    page.rerender(<RecordingControls meeting="recording" onToggleMeeting={toggle}/>)
    const end = screen.getByRole('button', { name: 'End the recording' })
    expect(end.hasAttribute('data-active')).toBe(true)
    fireEvent.click(end)
    expect(toggle).toHaveBeenCalledTimes(2)
    page.rerender(<RecordingControls meeting="ending" onToggleMeeting={toggle}/>)
    expect((screen.getByRole('button', { name: 'Keeping the recording…' }) as HTMLButtonElement).disabled).toBe(true)
  })

  it('translates the states of the capture status', () => {
    const t = (key: string) => key
    expect(captureWords(capture('recording'), t)).toBe('Recording the screen')
    expect(captureWords(capture('paused'), t)).toBe('Capture paused')
    expect(captureWords(capture('waiting', { why: 'preparing' }), t)).toBe('Getting text recognition ready. This can take a minute or two the first time.')
    expect(captureWords(capture('waiting', { why: 'permission' }), t)).toBe('Recording needs your permission')
  })
})

describe('more menu', () => {
  it('stays out of the way when there is nothing to offer', () => {
    const { container } = render(<TimelineMoreMenu/>)
    expect(container.innerHTML).toBe('')
  })

  it('lists import, export, delete and settings, runs the one chosen, and closes', () => {
    const actions = { onImport: vi.fn(), onExport: vi.fn(), onDelete: vi.fn(), onSettings: vi.fn() }
    render(<TimelineMoreMenu {...actions}/>)
    const more = screen.getByRole('button', { name: 'More' })
    expect(more.getAttribute('aria-haspopup')).toBe('menu')
    expect(more.getAttribute('aria-expanded')).toBe('false')
    expect(screen.queryByRole('menu')).toBeNull()
    fireEvent.click(more)
    expect(more.getAttribute('aria-expanded')).toBe('true')
    expect(screen.getAllByRole('menuitem').map(item => item.textContent)).toEqual(['Import', 'Export everything', 'Delete', 'Settings'])
    expect(document.activeElement).toBe(screen.getByRole('menuitem', { name: 'Import' }))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Export everything' }))
    expect(actions.onExport).toHaveBeenCalledTimes(1)
    expect(screen.queryByRole('menu')).toBeNull()
    fireEvent.click(more)
    fireEvent.click(screen.getByRole('menuitem', { name: 'Settings' }))
    expect(actions.onSettings).toHaveBeenCalledTimes(1)
    expect(actions.onDelete).not.toHaveBeenCalled()
  })

  it('disables delete when no capture is shown, and closes on Esc or a click elsewhere', () => {
    const onDelete = vi.fn()
    render(<TimelineMoreMenu onDelete={onDelete} deleteDisabled/>)
    const more = screen.getByRole('button', { name: 'More' })
    fireEvent.click(more)
    const item = screen.getByRole('menuitem', { name: 'Delete' }) as HTMLButtonElement
    expect(item.disabled).toBe(true)
    fireEvent.click(item)
    expect(onDelete).not.toHaveBeenCalled()
    // Esc closes the menu first, and the focus goes back to the button that opened it.
    fireEvent.keyDown(item, { key: 'Escape' })
    expect(screen.queryByRole('menu')).toBeNull()
    expect(document.activeElement).toBe(more)
    // A press elsewhere closes it too.
    fireEvent.click(more)
    expect(screen.getByRole('menu')).toBeTruthy()
    fireEvent.pointerDown(document.body)
    expect(screen.queryByRole('menu')).toBeNull()
  })
})
