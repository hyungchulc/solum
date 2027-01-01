// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { TelemetryPreview } from '../../../packages/core/src/telemetry/payload'
import { TELEMETRY_SCHEMA, TELEMETRY_TERMS_VERSION, type TelemetryPayload } from '../../../packages/core/src/telemetry/schema'
import { DEFAULT_SOLUM_SETTINGS } from '../../../packages/core/src/settings/settings'
import { api, type Bootstrap } from './api'
import { SettingsModal } from './components/SettingsModal'
import { TelemetryPanel } from './components/TelemetryPanel'
import { initializeI18n } from './i18n'

const payload = (installId = '11111111-1111-4111-8111-111111111111'): TelemetryPayload => ({
  schema: 1, installId, version: '0.1.0', channel: 'stable', platform: 'macos', osVersion: '26.1', arch: 'arm64',
  language: 'en', locale: 'en-US', firstSeenDay: '2027-01-01', lastSeenDay: '2027-01-01', crashes: [],
})
const off = (): TelemetryPreview => ({
  allowed: false, gate: { allowed: false, share: false, crash: false, reason: 'off' },
  consent: { share: false, crash: false, termsVersion: null, since: null },
  schema: TELEMETRY_SCHEMA, next: null, last: null, history: [], transport: 'none',
})
const on = (overrides: Partial<TelemetryPreview> = {}): TelemetryPreview => ({
  allowed: true, gate: { allowed: true, share: true, crash: false },
  consent: { share: true, crash: false, termsVersion: TELEMETRY_TERMS_VERSION, since: '2027-01-01T00:00:00.000Z' },
  schema: TELEMETRY_SCHEMA, next: payload(), last: null, history: [], transport: 'none', ...overrides,
})

beforeEach(() => {
  localStorage.clear(); act(() => initializeI18n().setPreference('en'))
})
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals() })

describe('TelemetryPanel', () => {
  it('shows the off gate, that nothing is sent, no payload, and both public field-list links', async () => {
    const read = vi.spyOn(api, 'telemetry').mockResolvedValue(off())
    render(<TelemetryPanel />)
    expect(await screen.findByText('This version sends no usage data and no crash reports.')).toBeTruthy()
    expect(screen.queryByText(/sends nothing over the network/i)).toBeNull()
    expect(screen.getByText('transport: "none"')).toBeTruthy()
    expect(screen.getByText('Sharing is off')).toBeTruthy()
    const share = screen.getByRole('switch', { name: 'Share anonymous usage data' }) as HTMLButtonElement
    expect([share.getAttribute('aria-checked'), share.disabled]).toEqual(['false', false])
    const crash = screen.getByRole('switch', { name: 'Include crash summaries' }) as HTMLButtonElement
    expect([crash.getAttribute('aria-checked'), crash.disabled]).toEqual(['false', true])
    expect(screen.getByText('Not consented to field list version 1')).toBeTruthy()
    expect(screen.getByText('No payload is built while sharing is off.')).toBeTruthy()
    expect(screen.getAllByText('Nothing has been sent yet.')).toHaveLength(2)
    expect((screen.getByRole('button', { name: 'Reset install ID' }) as HTMLButtonElement).disabled).toBe(true)
    expect(screen.getByRole('link', { name: 'What Solum collects (English)' }).getAttribute('href')).toBe('https://solum.sh/docs/collect/')
    expect(screen.getByRole('link', { name: 'What Solum collects (Korean)' }).getAttribute('href')).toBe('https://solum.sh/ko/docs/collect/')
    expect(read).toHaveBeenCalledOnce()
    act(() => initializeI18n().setPreference('ko'))
    expect(screen.getByText('이 버전은 사용 데이터와 크래시 보고를 보내지 않습니다.')).toBeTruthy()
    expect(screen.getByRole('switch', { name: '익명 사용 데이터 공유' })).toBeTruthy()
  })

  it('records an explicit consent with the terms version, then shows the exact next payload', async () => {
    vi.spyOn(api, 'telemetry').mockResolvedValue(off())
    const save = vi.spyOn(api, 'saveTelemetryConsent').mockResolvedValue(on())
    const changed = vi.fn()
    render(<TelemetryPanel changed={changed} />)
    await screen.findByText('Sharing is off')
    fireEvent.click(screen.getByRole('switch', { name: 'Share anonymous usage data' }))
    await waitFor(() => expect(save).toHaveBeenCalledExactlyOnceWith({ share: true, crash: false, termsVersion: TELEMETRY_TERMS_VERSION }))
    expect(await screen.findByText('Sharing is on (preview only)')).toBeTruthy()
    expect(screen.getByText('Consented to field list version 1')).toBeTruthy()
    expect(screen.getByRole('switch', { name: 'Share anonymous usage data' }).getAttribute('aria-checked')).toBe('true')
    expect(JSON.parse(screen.getByLabelText('Next payload (preview)').textContent!)).toEqual(payload())
    expect(screen.getByRole('switch', { name: 'Include crash summaries' }).getAttribute('aria-checked')).toBe('false')
    expect((screen.getByRole('button', { name: 'Reset install ID' }) as HTMLButtonElement).disabled).toBe(false)
    await waitFor(() => expect(changed).toHaveBeenCalledOnce())
  })

  it('includes or leaves out scrubbed crash summaries only while sharing is on', async () => {
    vi.spyOn(api, 'telemetry').mockResolvedValue(on())
    const withCrash = on({
      gate: { allowed: true, share: true, crash: true }, consent: { ...on().consent, crash: true },
      next: { ...payload(), crashes: [{ day: '2027-01-01', errorType: 'TypeError', where: 'core/telemetry.ts', count: 2, fatal: false, version: '0.1.0' }] },
    })
    const save = vi.spyOn(api, 'saveTelemetryConsent').mockResolvedValue(withCrash)
    render(<TelemetryPanel />)
    await screen.findByText('Sharing is on (preview only)')
    const crash = screen.getByRole('switch', { name: 'Include crash summaries' }) as HTMLButtonElement
    expect(crash.disabled).toBe(false)
    fireEvent.click(crash)
    await waitFor(() => expect(save).toHaveBeenCalledExactlyOnceWith({ share: true, crash: true, termsVersion: TELEMETRY_TERMS_VERSION }))
    await waitFor(() => expect(screen.getByRole('switch', { name: 'Include crash summaries' }).getAttribute('aria-checked')).toBe('true'))
    expect(screen.getByLabelText('Next payload (preview)').textContent).toContain('"errorType": "TypeError"')
  })

  it('revokes consent and returns to the off preview', async () => {
    vi.spyOn(api, 'telemetry').mockResolvedValue(on())
    const save = vi.spyOn(api, 'saveTelemetryConsent').mockResolvedValue(off())
    render(<TelemetryPanel />)
    await screen.findByText('Sharing is on (preview only)')
    fireEvent.click(screen.getByRole('switch', { name: 'Share anonymous usage data' }))
    await waitFor(() => expect(save).toHaveBeenCalledExactlyOnceWith({ share: false }))
    expect(await screen.findByText('Sharing is off')).toBeTruthy()
    expect(screen.getByText('No payload is built while sharing is off.')).toBeTruthy()
  })

  it('resets the install ID and shows the new ID in the next payload', async () => {
    const oldId = payload('11111111-1111-4111-8111-111111111111'), newId = payload('22222222-2222-4222-8222-222222222222')
    vi.spyOn(api, 'telemetry').mockResolvedValue(on({ next: oldId }))
    const reset = vi.spyOn(api, 'resetTelemetryInstallId').mockResolvedValue(on({ next: newId }))
    render(<TelemetryPanel />)
    await screen.findByText('Sharing is on (preview only)')
    expect(screen.getByLabelText('Next payload (preview)').textContent).toContain(oldId.installId)
    fireEvent.click(screen.getByRole('button', { name: 'Reset install ID' }))
    await waitFor(() => expect(reset).toHaveBeenCalledOnce())
    expect(await screen.findByRole('status')).toHaveProperty('textContent', 'A new install ID was made.')
    await waitFor(() => expect(screen.getByLabelText('Next payload (preview)').textContent).toContain(newId.installId))
    expect(screen.getByLabelText('Next payload (preview)').textContent).not.toContain(oldId.installId)
  })

  it('shows the last payload and the list of what was sent with its time', async () => {
    const first = payload('33333333-3333-4333-8333-333333333333'), second = payload('44444444-4444-4444-8444-444444444444')
    vi.spyOn(api, 'telemetry').mockResolvedValue(on({
      next: second, last: second,
      history: [{ at: '2027-01-01T01:00:00.000Z', payload: first }, { at: '2027-01-01T02:00:00.000Z', payload: second }],
    }))
    render(<TelemetryPanel />)
    await screen.findByText('Sharing is on (preview only)')
    expect(JSON.parse(screen.getByLabelText('Last sent payload').textContent!)).toEqual(second)
    const sent = within(screen.getByRole('list', { name: 'Send history' }))
    expect(sent.getAllByRole('listitem')).toHaveLength(2)
    expect(sent.getAllByText((_, element) => element?.tagName === 'SUMMARY')[0]!.textContent).toBeTruthy()
    expect(screen.queryByText('Nothing has been sent yet.')).toBeNull()
  })

  it('says what failed when the preview cannot be read or a change is refused, and keeps what is shown', async () => {
    vi.spyOn(api, 'telemetry').mockRejectedValueOnce(new Error('solumd is gone'))
    render(<TelemetryPanel />)
    expect((await screen.findByRole('alert')).textContent).toContain('solumd is gone')
    cleanup(); vi.restoreAllMocks()

    vi.spyOn(api, 'telemetry').mockResolvedValue(off())
    vi.spyOn(api, 'saveTelemetryConsent').mockRejectedValueOnce(new Error('Consent was refused.'))
    render(<TelemetryPanel />)
    await screen.findByText('Sharing is off')
    fireEvent.click(screen.getByRole('switch', { name: 'Share anonymous usage data' }))
    expect((await screen.findByRole('alert')).textContent).toContain('Consent was refused.')
    expect(screen.getByText('Sharing is off')).toBeTruthy()
  })
})

describe('Settings → Privacy & Security → Anonymous usage', () => {
  it('mounts the panel and changes consent through the telemetry API, not through settings', async () => {
    HTMLDialogElement.prototype.showModal = function () { this.open = true }
    HTMLDialogElement.prototype.close = function () { this.open = false }
    const settings = structuredClone(DEFAULT_SOLUM_SETTINGS)
    vi.spyOn(api, 'telemetry').mockResolvedValue(off())
    vi.spyOn(api, 'privacyOverview').mockRejectedValue(new Error('not asked here'))
    const save = vi.spyOn(api, 'saveTelemetryConsent').mockResolvedValue(on())
    const update = vi.spyOn(api, 'updateSettings')
    render(<SettingsModal data={{ workspaceKey: 'key', settings, models: [], memoryStatuses: [], jobs: [], capture: { supported: false, state: 'off', permission: 'unknown' } } as unknown as Bootstrap} initialTab="privacy" close={vi.fn()} onSettings={vi.fn()} />)
    expect(await screen.findByText('This version sends no usage data and no crash reports.')).toBeTruthy()
    expect(screen.getByRole('heading', { name: 'Anonymous usage' })).toBeTruthy()
    fireEvent.click(screen.getByRole('switch', { name: 'Share anonymous usage data' }))
    await waitFor(() => expect(save).toHaveBeenCalledExactlyOnceWith({ share: true, crash: false, termsVersion: TELEMETRY_TERMS_VERSION }))
    expect(update).not.toHaveBeenCalled()
  })
})
