// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { buildPrivacySummary, privacySummaryMarkdown, type PrivacySummary } from '../../../packages/core/src/privacy/privacySummary'
import { DEFAULT_SOLUM_SETTINGS, mergeSettings } from '../../../packages/core/src/settings/settings'
import type { SolumSettings } from '../../../packages/core/src/types'
import { api, type Bootstrap } from './api'
import { PrivacyOverview, privacyPlace } from './components/PrivacyOverview'
import { SettingsModal } from './components/SettingsModal'
import { initializeI18n } from './i18n'

let stored: SolumSettings
const made = (settings = stored): PrivacySummary => buildPrivacySummary({
  appVersion: '0.1.0', generatedAt: '2026-12-29T01:02:03.000Z', settings, database: { bytes: 3_145_728, encrypted: false, filePermissionsPrivate: true },
  counts: { records: 7, chats: 2, chatMessages: 9, memoryPages: 4, captures: 1, meetings: 0, attachments: 0, trash: 0 }, backups: { encrypted: false },
  models: { providers: [{ id: 'claude', available: true, usedLast30Days: 3 }], ollama: 'absent' }, mcp: { servers: { enabled: 0, programs: 0, remoteAddresses: 0, toolsAsk: 0, toolsFree: 0 } },
  inbox: { open: false }, messengers: [],
})
beforeEach(() => {
  stored = structuredClone(DEFAULT_SOLUM_SETTINGS)
  HTMLDialogElement.prototype.showModal = function () { this.open = true }
  HTMLDialogElement.prototype.close = function () { this.open = false }
  localStorage.clear(); act(() => initializeI18n().setPreference('en'))
})
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals() })
const modal = (openSent = vi.fn()) => {
  const data = () => ({ settings: stored, models: [], memoryStatuses: [], jobs: [], capture: { supported: false, state: 'off', permission: 'unknown' } } as unknown as Bootstrap)
  const props = { close: vi.fn(), openSent, onSettings: (settings: SolumSettings) => { stored = settings; view.rerender(<SettingsModal data={data()} initialTab="privacy" {...props}/>) } }
  const view = render(<SettingsModal data={data()} initialTab="privacy" {...props}/>)
  return openSent
}

it('shows how things are, in the language of the app, and reads it again after a setting has changed', async () => {
  const read = vi.spyOn(api, 'privacyOverview').mockImplementation(async () => ({ summary: made() }))
  vi.spyOn(api, 'updateSettings').mockImplementation(async patch => ({ settings: mergeSettings(stored, patch) }))
  modal()
  expect(await screen.findByText('Records in One DB: 7')).toBeTruthy()
  expect(screen.getByText(/Execution gate: standard/)).toBeTruthy()
  const before = read.mock.calls.length
  fireEvent.change(screen.getByLabelText('Execution Gate strictness'), { target: { value: 'strict' } })
  expect(await screen.findByText(/Execution gate: strict/)).toBeTruthy()
  expect(read.mock.calls.length).toBe(before + 1)
  act(() => initializeI18n().setPreference('ko'))
  expect(screen.getByText('One DB 기록: 7개')).toBeTruthy()
})

it('leads each line to what controls it', async () => {
  vi.spyOn(api, 'privacyOverview').mockImplementation(async () => ({ summary: made() }))
  const openSent = modal()
  await screen.findByText('Records in One DB: 7')
  // Where it only opens a page, such as the list of what was sent, nothing is set there.
  const go = (line: RegExp, does = 'Configure') => fireEvent.click(within(screen.getByText(line).closest('li')!).getByRole('button', { name: new RegExp(`^${does}: `) }))
  go(/Execution gate: standard/)
  expect(document.activeElement).toBe(screen.getByLabelText('Execution Gate strictness'))
  go(/search the web by themselves/)
  expect(document.activeElement).toBe(screen.getByRole('switch', { name: 'Allow automatic web search in Home' }))
  go(/^Left out before/)
  expect(document.activeElement?.id).toBe('settings-privacy-excludeApps')
  go(/^A problem report/, 'Open')
  expect(openSent).toHaveBeenCalledOnce()
  go(/^Deleted records/)
  expect(screen.getByRole('tab', { selected: true }).textContent).toBe('Advanced')
  await waitFor(() => expect(document.activeElement?.id).toBe('settings-advanced-trashRetentionDays'))
  expect(privacyPlace({ screen: 'storage' })).toEqual({ tab: 'advanced' })
  expect(privacyPlace({})).toBeUndefined()
})

it('copies and saves exactly the summary that is shown', async () => {
  vi.spyOn(api, 'privacyOverview').mockResolvedValue({ summary: made() })
  const writeText = vi.fn(async () => {}), blobs: Blob[] = [], names: string[] = []
  vi.stubGlobal('navigator', Object.assign(Object.create(navigator), { clipboard: { writeText } }))
  URL.createObjectURL = vi.fn((blob: Blob) => { blobs.push(blob); return 'blob:x' }) as typeof URL.createObjectURL; URL.revokeObjectURL = vi.fn()
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) { names.push(this.download) })
  render(<PrivacyOverview settings={stored} open={vi.fn()}/>)
  await screen.findByText('Records in One DB: 7')
  // Without the list there is nowhere to go for it.
  expect(within(screen.getByText(/^A problem report/).closest('li')!).queryByRole('button')).toBeNull()
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Copy' })) })
  expect(writeText).toHaveBeenCalledExactlyOnceWith(privacySummaryMarkdown(made(), 'en'))
  fireEvent.click(screen.getByRole('button', { name: 'Save as a file' }))
  expect(names).toEqual(['solum-privacy-2026-12-29.md'])
  expect(blobs[0]!.size).toBe(new Blob([privacySummaryMarkdown(made(), 'en')]).size)
  writeText.mockRejectedValueOnce(new Error('no'))
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Copy' })) })
  expect(screen.getByText('It could not be copied. Save it as a file instead.')).toBeTruthy()
})

it('shows nothing old when it cannot be read any more', async () => {
  const read = vi.spyOn(api, 'privacyOverview').mockResolvedValueOnce({ summary: made() }).mockRejectedValueOnce(new Error('solumd is gone'))
  render(<PrivacyOverview settings={stored} open={vi.fn()}/>)
  await screen.findByText('Records in One DB: 7')
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Refresh' })) })
  expect(screen.getByRole('alert').textContent).toContain('solumd is gone')
  expect(screen.queryByText('Records in One DB: 7')).toBeNull()
  expect(screen.queryByRole('button', { name: 'Copy' })).toBeNull()
  read.mockImplementation(() => new Promise(() => {}))
  fireEvent.click(screen.getByRole('button', { name: 'Refresh' }))
  const signal = read.mock.calls.at(-1)![0]!; cleanup(); expect(signal.aborted).toBe(true)
})
