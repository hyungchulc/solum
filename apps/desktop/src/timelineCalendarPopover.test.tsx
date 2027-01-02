// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TimelineCalendarPopover } from './components/TimelineCalendarPopover'
import { initializeI18n } from './i18n'

const at = (iso: string) => Date.parse(iso)
const seoul = 'Asia/Seoul'

function mount(props: Partial<Parameters<typeof TimelineCalendarPopover>[0]> = {}) {
  const onChange = vi.fn(), onJump = vi.fn()
  const view = render(<TimelineCalendarPopover timeZone={seoul} now={at('2027-01-15T12:00:00+09:00')} value={at('2027-01-10T09:30:00+09:00')}
    recorded={[at('2027-01-03T10:00:00+09:00'), at('2027-01-10T09:05:00+09:00')]} onChange={onChange} onJump={onJump} {...props}/>)
  return { ...view, onChange, onJump }
}
const dayButton = (name: string) => screen.getByRole('button', { name })
const hourButton = (name: string) => screen.getByRole('button', { name })

beforeEach(() => { initializeI18n().setPreference('en') })
afterEach(() => { cleanup(); vi.clearAllMocks() })

describe('the Timeline calendar popover', () => {
  it('shows the chosen day, its zone and time, and the month around it', () => {
    mount()
    expect(screen.getByRole('dialog', { name: 'Calendar' })).toBeTruthy()
    expect(screen.getByText('Sunday, January 10')).toBeTruthy()
    expect(screen.getByText('Asia/Seoul')).toBeTruthy()
    expect(screen.getByText('9:30 AM')).toBeTruthy()
    expect(screen.getByText('January 2027')).toBeTruthy()
    // The chosen day is pressed and focusable; today is named as the date.
    const selected = dayButton('Sunday, January 10, 2027')
    expect(selected.getAttribute('aria-pressed')).toBe('true')
    expect(selected.tabIndex).toBe(0)
    expect(selected.hasAttribute('data-selected')).toBe(true)
    expect(dayButton('Friday, January 15, 2027').getAttribute('aria-current')).toBe('date')
    expect(dayButton('Saturday, January 16, 2027')).toHaveProperty('disabled', true)
    expect(dayButton('Friday, January 15, 2027')).toHaveProperty('disabled', false)
    // Days outside the month are shown, dimmed.
    expect(dayButton('Sunday, December 27, 2026').hasAttribute('data-outside')).toBe(true)
  })

  it('marks the days and hours that have a capture', () => {
    mount()
    expect(dayButton('Sunday, January 3, 2027').hasAttribute('data-recorded')).toBe(true)
    expect(dayButton('Sunday, January 10, 2027').hasAttribute('data-recorded')).toBe(true)
    expect(dayButton('Monday, January 11, 2027').hasAttribute('data-recorded')).toBe(false)
    expect(hourButton('9 AM').hasAttribute('data-recorded')).toBe(true)
    expect(hourButton('8 AM').hasAttribute('data-recorded')).toBe(false)
  })

  it('moves to the previous and the next month, and keeps the chosen moment while browsing', () => {
    const { onChange } = mount()
    fireEvent.click(screen.getByRole('button', { name: 'Next' }))
    expect(screen.getByText('February 2027')).toBeTruthy()
    // February is after today, so none of its days may be chosen.
    expect(dayButton('Monday, February 1, 2027')).toHaveProperty('disabled', true)
    fireEvent.click(screen.getByRole('button', { name: 'Previous' }))
    fireEvent.click(screen.getByRole('button', { name: 'Previous' }))
    expect(screen.getByText('December 2026')).toBeTruthy()
    expect(onChange).not.toHaveBeenCalled()
    // A day in the browsed month brings the month with it, keeping the time of day.
    fireEvent.click(dayButton('Thursday, December 31, 2026'))
    expect(onChange).toHaveBeenLastCalledWith(at('2026-12-31T09:30:00+09:00'))
    expect(screen.getByRole('dialog', { name: 'Calendar' }).textContent).toContain('Thursday, December 31')
    expect(screen.getByText('December 2026')).toBeTruthy()
  })

  it('chooses a day, an hour and a minute, and only the button below hands the moment on', () => {
    const { onChange, onJump } = mount()
    fireEvent.click(dayButton('Tuesday, January 12, 2027'))
    expect(onChange).toHaveBeenLastCalledWith(at('2027-01-12T09:30:00+09:00'))
    fireEvent.change(screen.getByRole('combobox', { name: 'Minute' }), { target: { value: '45' } })
    expect(onChange).toHaveBeenLastCalledWith(at('2027-01-12T09:45:00+09:00'))
    fireEvent.click(hourButton('3 PM'))
    expect(onChange).toHaveBeenLastCalledWith(at('2027-01-12T15:45:00+09:00'))
    expect(onJump).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Go to this moment' }))
    expect(onJump).toHaveBeenCalledWith(at('2027-01-12T15:45:00+09:00'))
  })

  it('disables the hours that are still to come today', () => {
    mount({ value: at('2027-01-15T10:15:00+09:00'), now: at('2027-01-15T12:00:00+09:00') })
    expect(hourButton('10 AM')).toHaveProperty('disabled', false)
    expect(hourButton('12 PM')).toHaveProperty('disabled', false)
    expect(hourButton('1 PM')).toHaveProperty('disabled', true)
    expect(hourButton('11 PM')).toHaveProperty('disabled', true)
    // The minute picker still holds every minute of the chosen hour.
    expect(screen.getByRole('combobox', { name: 'Minute' }).querySelectorAll('option')).toHaveLength(60)
  })

  it('goes back to today, and opens the calendar on the month of today when it has moved on', () => {
    const now = at('2027-01-15T12:00:00+09:00')
    const { onChange } = mount({ value: at('2026-11-20T08:00:00+09:00'), now })
    expect(screen.getByText('November 2026')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Today' }))
    expect(onChange).toHaveBeenLastCalledWith(now)
    expect(screen.getByText('January 2027')).toBeTruthy()
    expect(screen.getByText('Friday, January 15')).toBeTruthy()
    expect(dayButton('Friday, January 15, 2027').getAttribute('aria-pressed')).toBe('true')
  })

  it('moves the chosen day with the arrow keys and stops at today', () => {
    const { onChange } = mount({ value: at('2027-01-15T10:15:00+09:00') })
    const today = dayButton('Friday, January 15, 2027')
    today.focus()
    fireEvent.keyDown(today, { key: 'ArrowRight' })
    expect(onChange).not.toHaveBeenCalled()
    fireEvent.keyDown(today, { key: 'ArrowLeft' })
    expect(onChange).toHaveBeenLastCalledWith(at('2027-01-14T10:15:00+09:00'))
    const focused = document.activeElement as HTMLElement
    expect(focused.dataset.day).toBe(String(at('2027-01-14T00:00:00+09:00')))
    fireEvent.keyDown(focused, { key: 'ArrowUp' })
    expect(onChange).toHaveBeenLastCalledWith(at('2027-01-07T10:15:00+09:00'))
    expect((document.activeElement as HTMLElement).dataset.day).toBe(String(at('2027-01-07T00:00:00+09:00')))
    fireEvent.keyDown(document.activeElement as HTMLElement, { key: 'ArrowDown' })
    fireEvent.keyDown(document.activeElement as HTMLElement, { key: 'ArrowRight' })
    expect(onChange).toHaveBeenLastCalledWith(at('2027-01-15T10:15:00+09:00'))
  })

  it('keeps both hours that share a clock time on the day a clock is set back', () => {
    const zone = 'America/New_York'
    const first = at('2026-11-01T01:30:00-04:00')
    const { onChange } = mount({ timeZone: zone, now: at('2026-11-02T12:00:00-05:00'), value: first, recorded: [] })
    const edt = hourButton('1 AM, EDT'), est = hourButton('1 AM, EST')
    expect(edt.getAttribute('aria-pressed')).toBe('true')
    expect(est.getAttribute('aria-pressed')).toBe('false')
    fireEvent.click(est)
    expect(onChange).toHaveBeenLastCalledWith(at('2026-11-01T01:30:00-05:00'))
  })

  it('speaks the language of the app and reuses its words', () => {
    initializeI18n().setPreference('ko')
    mount()
    expect(screen.getByRole('button', { name: '오늘' })).toBeTruthy()
    expect(screen.getByRole('button', { name: '이 순간으로 이동' })).toBeTruthy()
    expect(screen.getByRole('button', { name: '이전' })).toBeTruthy()
    expect(screen.getByRole('combobox', { name: '분' })).toBeTruthy()
  })
})
