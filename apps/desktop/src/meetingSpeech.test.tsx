// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { Api, MeetingSpeechState, OneDbRecord } from './api'
import { MeetingSpeech } from './components/MeetingSpeech'
import { initializeI18n } from './i18n'
import { requestSpeechPermission } from './speechPermission'
import { WorkspaceApi } from './workspace'

vi.mock('./speechPermission', () => ({ requestSpeechPermission: vi.fn(), SPEECH_SETTINGS: 'x-apple.systempreferences:speech' }))
const permission = vi.mocked(requestSpeechPermission)
const state = (completion: Partial<NonNullable<MeetingSpeechState['completion']>> | null, speech: Partial<MeetingSpeechState['speech']> = {}): MeetingSpeechState =>
  ({ completion: completion && { state: 'waiting_transcript', createdAt: '', ...completion }, speech: { here: true, canAsk: true, ...speech } })
const api = { autoSummary: vi.fn(async () => state(null)), transcribe: vi.fn(async () => state({ state: 'transcribing' })), cancelAutoSummary: vi.fn(async () => state({ state: 'cancelled' })) }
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
  await show(state({ state: 'transcribing' }, { progress: { doneMs: 61_000, totalMs: 600_000 } }))
  expect(screen.getByRole('status').textContent).toBe('Writing down what was said, on this computer…')
  expect(screen.getByText('01:01 of 10:00')).toBeTruthy()
  api.autoSummary.mockRejectedValueOnce(new Error('Away for a moment.'))
  await wait(2000); expect(screen.getByRole('status')).toBeTruthy()
  api.autoSummary.mockResolvedValue(state({ state: 'done' }, { canAsk: false }))
  await wait(4000)
  expect(refresh).toHaveBeenCalledOnce()
  const looks = api.autoSummary.mock.calls.length
  await wait(20_000); expect(api.autoSummary.mock.calls.length).toBe(looks)
})

it('can be stopped, and started again in another language', async () => {
  await show(state({ state: 'transcribing' }))
  await press('Stop'); expect(api.cancelAutoSummary).toHaveBeenCalledExactlyOnceWith('m')
  expect(screen.queryByRole('status')).toBeNull()
  fireEvent.change(screen.getByRole('combobox', { name: 'Spoken language' }), { target: { value: 'ja-JP' } })
  await press('Transcribe the recording'); expect(api.transcribe).toHaveBeenCalledExactlyOnceWith('m', 'ja-JP')
  expect(screen.getByRole('status')).toBeTruthy()
})

it('asks macOS only after a press, and goes on by itself after a yes', async () => {
  await show(state({ problem: 'permission' }))
  expect(permission).not.toHaveBeenCalled(); expect(screen.queryByRole('alert')).toBeNull()
  permission.mockResolvedValueOnce('prompt'); await press('Allow speech recognition')
  expect([screen.getByRole('alert').textContent, api.transcribe.mock.calls.length]).toEqual(['macOS has no answer yet. Try again.', 0])
  permission.mockResolvedValueOnce('granted'); await press('Allow speech recognition')
  expect(api.transcribe).toHaveBeenCalledExactlyOnceWith('m', 'ko-KR'); expect(screen.getByRole('status')).toBeTruthy()
})

it('says what to do after a no', async () => {
  await show(state({ problem: 'permission' }))
  permission.mockResolvedValueOnce('denied'); await press('Allow speech recognition')
  expect(screen.getByRole('alert').textContent).toMatch(/^Speech recognition is switched off for Solum\./)
  expect(screen.getByRole('link', { name: 'Open System Settings' }).getAttribute('href')).toBe('x-apple.systempreferences:speech')
  await press('Try again'); expect(api.transcribe).toHaveBeenCalledOnce()
})

it.each([
  ['restricted', /does not allow/, false, false], ['language', /cannot recognize this language/, true, true], ['silent', /No speech was found/, true, true], ['failed', /It is kept/, true, false],
] as const)('explains %s in one sentence', async (problem, text, again, picker) => {
  await show(state({ state: problem === 'restricted' ? 'waiting_transcript' : 'failed', problem, language: 'ja-JP' }))
  expect(screen.getByRole('alert').textContent).toMatch(text)
  expect([!!screen.queryByRole('button', { name: 'Try again' }), !!screen.queryByRole('combobox')]).toEqual([again, picker])
  // Nothing changes by itself, so nobody looks again and again.
  await wait(20_000); expect(api.autoSummary).toHaveBeenCalledOnce()
  if (again) { await press('Try again'); expect(api.transcribe).toHaveBeenCalledWith('m', 'ja-JP') }
})

it('shows why the start was refused', async () => {
  await show(state(null)); api.transcribe.mockRejectedValueOnce(new Error('Its recording is not there any more.'))
  await press('Transcribe the recording'); expect(screen.getByRole('alert').textContent).toBe('Its recording is not there any more.')
  expect(button('Transcribe the recording').disabled).toBe(false)
})

it('offers nothing that cannot work, and does not look when there is nothing to see', async () => {
  await show(state({ state: 'waiting_transcript' }, { here: false }))
  expect(screen.getByText(/cannot transcribe a recording by itself/)).toBeTruthy(); expect(screen.queryByRole('button')).toBeNull()
  cleanup(); await show(state(null, { canAsk: false })); expect(screen.queryByRole('button')).toBeNull()
  for (const more of [{ hasTranscript: true }, { visible: false }, { endAt: null }]) {
    cleanup(); api.autoSummary.mockClear(); await show(state(null), more); expect(api.autoSummary).not.toHaveBeenCalled(); expect(document.body.textContent).toBe('')
  }
})
