// @vitest-environment jsdom
import { act, cleanup, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { api } from './api'
import { OfflineNotice } from './components/OfflineNotice'
import { initializeI18n } from './i18n'

let online = true
const setOnline = (value: boolean) => {
  online = value
  act(() => { window.dispatchEvent(new Event(value ? 'online' : 'offline')) })
}

beforeEach(() => {
  online = true
  Object.defineProperty(window.navigator, 'onLine', { configurable: true, get: () => online })
  act(() => initializeI18n().setPreference('en'))
})
afterEach(() => { cleanup(); vi.restoreAllMocks() })

it('shows an offline notice while disconnected and hides it when the network comes back', () => {
  const told = vi.spyOn(api, 'cameOnline').mockRejectedValue(new Error('gone'))
  render(<OfflineNotice/>)
  expect(screen.queryByRole('status')).toBeNull()
  setOnline(false)
  const notice = screen.getByRole('status')
  expect(notice.className).toContain('offline-notice')
  expect(notice.textContent).toContain('Offline')
  expect(notice.textContent).toContain('Local models, memory, records and notes keep working')
  expect(notice.querySelector('svg')?.getAttribute('aria-hidden')).toBe('true')
  expect(told).not.toHaveBeenCalled()
  setOnline(true)
  expect(screen.queryByRole('status')).toBeNull()
  // solumd gets a hint, once.
  expect(told).toHaveBeenCalledTimes(1)
  setOnline(false)
  expect(screen.getByRole('status').textContent).toContain('Offline')
})
