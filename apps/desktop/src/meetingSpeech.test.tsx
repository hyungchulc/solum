// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { Api, MeetingSpeechState, OneDbRecord } from './api'
import type { SpeechFailure } from '../../../packages/core/src/meetings/meetingCompletion'
import { MeetingSpeech } from './components/MeetingSpeech'
import { initializeI18n } from './i18n'
import { requestSpeechPermission } from './speechPermission'
import { WorkspaceApi } from './workspace'

vi.mock('./speechPermission', () => ({ requestSpeechPermission: vi.fn(), SPEECH_SETTINGS: 'x-apple.systempreferences:speech' }))
const permission = vi.mocked(requestSpeechPermission)
const state = (completion: Partial<NonNullable<MeetingSpeechState['completion']>> | null, speech: Partial<MeetingSpeechState['speech']> = {}): MeetingSpeechState =>
  ({ completion: completion && { state: 'waiting_transcript', createdAt: '', ...completion }, speech: { here: true, canAsk: true, ...speech } })
const api = { autoSummary: vi.fn(async () => state(null)), retryAutoSummary: vi.fn(async () => state({ state: 'transcribing' }, { canAsk: false })), cancelAutoSummary: vi.fn(async () => state({ state: 'cancelled' })) }
const refresh = vi.fn(async () => {})
const show = async (first: MeetingSpeechState, more: Partial<{ hasTranscript: boolean; visible: boolean; endAt: string | null }> = {}) => {
  api.autoSummary.mockResolvedValue(first)
  const { endAt = '2026-12-29T10:00:00Z', ...props } = more
  render(<WorkspaceApi value={api as unknown as Api}><MeetingSpeech meeting={{ id: 'm', endAt, updatedAt: '' } as OneDbRecord} hasTranscript={false} spoken="ko-KR" visible refresh={refresh} {...props}/></WorkspaceApi>)
  await act(async () => {})
}
const button = (name: string) => screen.getByRole('button', { name }) as HTMLButtonElement
const press = async (name: string) => { await act(async () => { fireEvent.click(button(name)) }) }
const wait = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })

beforeEach(() => { vi.useFakeTimers(); vi.clearAllMocks(); act(() => initializeI18n().setPreference('en')) })
afterEach(() => { cleanup(); vi.useRealTimers() })

it('shows how far it is, and loads the meeting again once the transcript is there', async () => {
  await show(state({ state: 'transcribing' }, { canAsk: false, progress: { doneMs: 61_000, totalMs: 600_000 } }))
  expect(screen.getByRole('status').textContent).toBe('Writing down what was said, on this computer…')
  expect(screen.getByText('01:01 of 10:00')).toBeTruthy()
  api.autoSummary.mockRejectedValueOnce(new Error('Away for a moment.'))
  await wait(2000); expect(screen.getByRole('status')).toBeTruthy()
  api.autoSummary.mockResolvedValue(state({ state: 'done' }, { canAsk: false }))
  await wait(4000)
  expect(refresh).toHaveBeenCalledOnce(); expect(document.body.textContent).toBe('')
  const looks = api.autoSummary.mock.calls.length
  await wait(20_000); expect(api.autoSummary.mock.calls.length).toBe(looks)
})

it('can be stopped, and started again in another language once the program has ended', async () => {
  await show(state({ state: 'transcribing' }, { canAsk: false }))
  api.cancelAutoSummary.mockResolvedValueOnce(state({ state: 'cancelled' }, { canAsk: false }))
  await press('Stop'); expect(api.cancelAutoSummary).toHaveBeenCalledExactlyOnceWith('m')
  expect([screen.queryByRole('status'), screen.queryByRole('button')]).toEqual([null, null])
  api.autoSummary.mockResolvedValue(state({ state: 'cancelled' })); await wait(2000)
  fireEvent.change(screen.getByRole('combobox', { name: 'Spoken language' }), { target: { value: 'ja-JP' } })
  await press('Transcribe the recording'); expect(api.retryAutoSummary).toHaveBeenCalledExactlyOnceWith('m', 'ja-JP')
  expect(screen.getByRole('status')).toBeTruthy()
})

it('starts one that was waiting when Solum was closed only after a press', async () => {
  await show(state({ state: 'waiting_transcript', language: 'ja-JP' }))
  await wait(20_000); expect(api.autoSummary).toHaveBeenCalledOnce(); expect(api.retryAutoSummary).not.toHaveBeenCalled()
  await press('Transcribe the recording'); expect(api.retryAutoSummary).toHaveBeenCalledExactlyOnceWith('m', 'ja-JP')
})

it('asks macOS only after a press, and goes on by itself after a yes', async () => {
  await show(state({ state: 'failed', reason: 'authorizationNotDetermined' }))
  expect(permission).not.toHaveBeenCalled(); expect(screen.queryByRole('alert')).toBeNull()
  permission.mockResolvedValueOnce('prompt'); await press('Allow speech recognition')
  expect([screen.getByRole('alert').textContent, api.retryAutoSummary.mock.calls.length]).toEqual(['macOS has no answer yet. Try again.', 0])
  permission.mockResolvedValueOnce('granted'); await press('Allow speech recognition')
  expect(api.retryAutoSummary).toHaveBeenCalledExactlyOnceWith('m', 'ko-KR'); expect(screen.getByRole('status')).toBeTruthy()
})

it('says what to do after a no, and looks whether it is allowed by now', async () => {
  await show(state({ state: 'failed', reason: 'authorizationUnknown' }))
  permission.mockResolvedValueOnce('denied'); await press('Allow speech recognition')
  expect(screen.getByRole('alert').textContent).toMatch(/^Speech recognition is switched off for Solum\./)
  expect(screen.getByRole('link', { name: 'Open System Settings' }).getAttribute('href')).toBe('x-apple.systempreferences:speech')
  permission.mockResolvedValueOnce('denied'); await press('Try again'); expect(api.retryAutoSummary).not.toHaveBeenCalled()
  permission.mockResolvedValueOnce('granted'); await press('Try again'); expect(api.retryAutoSummary).toHaveBeenCalledOnce()
})

it.each<[SpeechFailure, RegExp, boolean, boolean]>([
  ['authorizationDenied', /switched off for Solum/, true, false], ['authorizationRestricted', /does not allow/, true, false], ['onDeviceUnsupported', /cannot recognize this language/, true, true], ['invalidLocale', /cannot recognize this language/, true, true],
  ['emptyTranscript', /No speech was found/, true, true], ['fileTooLarge', /too long/, false, false], ['busy', /Another recording/, true, false], ['timedOut', /It is kept/, true, false], ['helperUnavailable', /It is kept/, true, false],
])('explains %s in one sentence', async (reason, text, again, picker) => {
  await show(state({ state: 'failed', reason, language: 'ja-JP' }))
  expect(screen.getByRole('alert').textContent).toMatch(text)
  expect([!!screen.queryByRole('button', { name: 'Try again' }), !!screen.queryByRole('combobox')]).toEqual([again, picker])
  // Nothing changes by itself, so nobody looks again and again.
  await wait(20_000); expect(api.autoSummary).toHaveBeenCalledOnce()
  if (again && !reason.startsWith('auth')) { await press('Try again'); expect(api.retryAutoSummary).toHaveBeenCalledExactlyOnceWith('m', 'ja-JP') }
})

it('shows why the start was refused', async () => {
  await show(state({ state: 'cancelled' })); api.retryAutoSummary.mockRejectedValueOnce(new Error('The recording cannot be retried now.'))
  await press('Transcribe the recording'); expect(screen.getByRole('alert').textContent).toBe('The recording cannot be retried now.')
  expect(button('Transcribe the recording').disabled).toBe(false)
})

it('offers nothing that cannot work, and does not look when there is nothing to see', async () => {
  await show(state({ state: 'waiting_transcript' }, { here: false, canAsk: false }))
  expect(screen.getByText(/cannot transcribe a recording by itself/)).toBeTruthy(); expect(screen.queryByRole('button')).toBeNull()
  // One from before is not begun by itself, whatever else is there.
  for (const canAsk of [true, false]) { cleanup(); await show(state(null, { canAsk })); expect(document.body.textContent).toBe('') }
  // The setting was switched off in the meantime. It does not wait for something that never comes.
  cleanup(); api.autoSummary.mockClear(); await show(state({ state: 'waiting_transcript' }, { canAsk: false })); await wait(120_000)
  expect(screen.queryByRole('status')).toBeNull(); expect(api.autoSummary).toHaveBeenCalledTimes(15)
  for (const more of [{ hasTranscript: true }, { visible: false }, { endAt: null }]) {
    cleanup(); api.autoSummary.mockClear(); await show(state({ state: 'failed' }), more); expect(api.autoSummary).not.toHaveBeenCalled(); expect(document.body.textContent).toBe('')
  }
})
