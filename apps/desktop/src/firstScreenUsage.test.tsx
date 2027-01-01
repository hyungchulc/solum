// @vitest-environment jsdom
import { act, cleanup, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { DEFAULT_SOLUM_SETTINGS } from '../../../packages/core/src/settings/settings'
import { api, type Bootstrap, type UsageReport } from './api'
import { FirstScreenUsage } from './components/FirstScreenUsage'
import { initializeI18n } from './i18n'

const data = { settings: DEFAULT_SOLUM_SETTINGS, records: [], models: [], workspaceKey: 'key', budget: { limitUsd: 0, spentUsd: 0, callsWithoutCost: 0, warning: false, usedUp: false, models: [] } } as unknown as Bootstrap
const key = (days: number) => { const day = new Date(Date.now() - days * 86_400_000); return [String(day.getFullYear()).padStart(4, '0'), String(day.getMonth() + 1).padStart(2, '0'), String(day.getDate()).padStart(2, '0')].join('-') }
const day = (date: string, inputTokens: number, outputTokens: number, calls: number, failures = 0) => ({ date, model: 'claude', inputTokens, outputTokens, calls, failures, estimatedCalls: 0, unknownCalls: 0, costUsd: 0 } as unknown as UsageReport['daily'][number])

beforeEach(() => { act(() => initializeI18n().setPreference('en')) })
afterEach(() => { cleanup(); vi.useRealTimers(); vi.restoreAllMocks() })

it('shows the week that the sidebar does not, from the daily totals of the last seven days only', async () => {
  const report = { days: 30, daily: [day(key(0), 100, 20, 2, 1), day(key(6), 30, 10, 1), day(key(7), 999, 999, 9), day(key(20), 500, 500, 4)], totals: [], budget: data.budget, calls: [], limits: [] } as unknown as UsageReport
  vi.spyOn(api, 'usage').mockResolvedValue(report)
  const open = vi.fn()
  render(<FirstScreenUsage data={data} open={open}/>)
  await act(async () => {})
  const week = document.querySelector('.first-week')!
  expect(week.textContent).toContain('Last 7 days')
  expect(week.textContent).toContain('160 tokens')
  expect(week.textContent).toContain('3 requests · 1 failed')
  // The same quota block stays a button that opens Usage, without a card inside the card.
  expect(screen.getByRole('button', { name: /Usage/ })).toBeTruthy()
})

it('keeps the quotas when the week cannot be read', async () => {
  vi.spyOn(api, 'usage').mockRejectedValue(new Error('away'))
  render(<FirstScreenUsage data={data} open={() => {}}/>)
  await act(async () => {})
  expect(document.querySelector('.first-week')).toBeNull()
  expect(document.querySelector('.compact-usage')).toBeTruthy()
})
