// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { RecordingState } from '../../../packages/core/src/meetings/recordings'
import { DEFAULT_SOLUM_SETTINGS } from '../../../packages/core/src/settings/settings'
import type { Api, Bootstrap, OneDbRecord } from './api'
import { MeetingsView } from './components/MeetingsView'
import { RecordingBar, RecordingProblem } from './components/RecordingBar'
import { initializeI18n } from './i18n'
import { recorder } from './recorder'
import { WorkspaceApi } from './workspace'

const meeting = (id: string, more: Partial<OneDbRecord> = {}): OneDbRecord => ({
  id, type: 'event', title: 'Meeting ' + id, body: '', status: 'inbox', priority: 'medium', tags: [], properties: { kind: 'meeting' }, provenance: 'user_direct', attachments: [],
  startAt: `2026-12-0${id}T09:00:00Z`, createdAt: '2026-12-01T00:00:00Z', updatedAt: '2026-12-01T00:00:00Z', ...more,
})
const sound = { id: 'wav', name: 'Meeting.wav', mimeType: 'audio/wav', sizeBytes: 3 * 1024 * 1024, relativePath: 'uploads/wav', kind: 'file' as const, uploadedAt: '' }
const body = 'My notes\n\n## Transcript\n\n- [00:01] A: Hello\n- [00:10] B: Hi\n- And more\n'
const api = {
  recording: vi.fn(async (): Promise<{ recording: RecordingState | null }> => ({ recording: null })), endRecording: vi.fn(async () => ({ record: meeting('1') })),
  audio: vi.fn(async (_id: string, _signal?: AbortSignal) => '/api/attachments/wav/audio?workspace=key'), update: vi.fn(async () => ({ record: meeting('1') })),
}
const refresh = vi.fn(async () => {}), open = vi.fn(), start = vi.fn()
const play = vi.fn(async () => {})
const show = async (records: OneDbRecord[], opened?: string) => {
  const data = { records, settings: DEFAULT_SOLUM_SETTINGS } as unknown as Bootstrap
  render(<WorkspaceApi value={api as unknown as Api}><MeetingsView data={data} refresh={refresh} opened={opened} open={open} start={start}/></WorkspaceApi>)
  await act(async () => {})
}
const button = (name: string | RegExp) => screen.getByRole('button', { name }) as HTMLButtonElement

beforeEach(() => {
  vi.clearAllMocks(); act(() => initializeI18n().setPreference('en'))
  HTMLMediaElement.prototype.play = play
})
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks() })

it('lists the meetings, and shows the transcript of the newest or the chosen one', async () => {
  await show([meeting('1', { body }), meeting('2'), meeting('3', { properties: {} })])
  expect(within(screen.getByRole('list', { name: 'Meetings' })).getAllByRole('button').map(item => item.textContent)).toEqual(['Meeting 2Dec 2, 2026', 'Meeting 1Dec 1, 2026'])
  expect([screen.getByText('There is no transcript yet.').tagName, screen.getByText('This meeting has no recording.').tagName]).toEqual(['P', 'P'])
  fireEvent.click(button(/^Meeting 1/)); expect(open).toHaveBeenCalledWith('1')
  cleanup(); await show([meeting('1', { body }), meeting('2')], '1')
  expect(within(screen.getByRole('list', { name: 'Transcript' })).getAllByRole('listitem').map(item => item.textContent)).toEqual(['00:01A Hello', '00:10B Hi', 'And more'])
  expect(button('Play from 00:01').disabled).toBe(true)
})

it('loads the recording only to play it, from where one wants, and follows it in the transcript', async () => {
  await show([meeting('1', { body, attachments: [sound] })])
  expect(api.audio).not.toHaveBeenCalled(); button('Play the recording (3 MB)')
  fireEvent.click(button('Play from 00:10'))
  const player = await screen.findByLabelText('Recording of Meeting 1') as HTMLAudioElement
  fireEvent.loadedMetadata(player); expect([player.currentTime, play.mock.calls.length]).toEqual([10, 1])
  fireEvent.timeUpdate(player)
  expect(screen.getByText('Hi').closest('li')!.getAttribute('aria-current')).toBe('true')
  fireEvent.click(button('Play from 00:01')); expect([player.currentTime, api.audio.mock.calls.length]).toEqual([1, 1])
  expect([player.getAttribute('src'), player.preload, player.crossOrigin]).toEqual(['/api/attachments/wav/audio?workspace=key', 'metadata', 'anonymous'])
  fireEvent.error(player)
  expect([screen.getByRole('alert').textContent, screen.queryByLabelText('Recording of Meeting 1')]).toEqual(['The recording could not be played.', null])
  cleanup()
  api.audio.mockRejectedValueOnce(new Error('The file of this recording is missing.'))
  await show([meeting('1', { attachments: [sound] })]); fireEvent.click(button(/^Play the recording/))
  expect((await screen.findByRole('alert')).textContent).toBe('The file of this recording is missing.')
})

it('says how much of a recording is missing', async () => {
  await show([meeting('1', { properties: { kind: 'meeting', missingRecordingMs: 61_000 } })])
  expect(screen.getByRole('note').textContent).toBe('01:01 of this recording is missing.')
})

it('names speakers and takes a transcript, only over the text that it was made from', async () => {
  await show([meeting('1', { body })])
  fireEvent.click(button('Rename A'))
  const name = screen.getByRole('textbox', { name: 'New name for A' })
  fireEvent.change(name, { target: { value: 'a: b' } }); fireEvent.submit(name)
  expect([(await screen.findByRole('alert')).textContent, api.update.mock.calls.length]).toEqual(['A name can have letters, numbers and spaces, up to 40 of them.', 0])
  fireEvent.change(name, { target: { value: 'Ana Kim' } }); fireEvent.submit(name)
  await waitFor(() => expect(api.update).toHaveBeenLastCalledWith('1', { body: body.replace('] A:', '] Ana Kim:') }, { body }))

  fireEvent.click(button('Replace the transcript'))
  expect(button('Save the transcript').disabled).toBe(true)
  fireEvent.change(screen.getByRole('textbox', { name: 'Transcript' }), { target: { value: 'WEBVTT\n\n00:02.000 --> 00:03.000\n<v Bo>Good morning' } })
  expect(screen.getByRole('status').textContent).toBe('Lines: 1. Speakers: Bo.')
  api.update.mockRejectedValueOnce(new Error('Stale record: it was changed elsewhere since it was opened. Nothing was saved.'))
  fireEvent.click(button('Save the transcript')); await screen.findByText(/^Stale record/)
  // What was pasted is still there.
  fireEvent.click(button('Save the transcript'))
  await waitFor(() => expect(api.update).toHaveBeenLastCalledWith('1', { body: 'My notes\n\n## Transcript\n\n- [00:02] Bo: Good morning\n' }, { body }))
  await waitFor(() => expect(screen.queryByRole('group', { name: 'Add a transcript' })).toBeNull())
  fireEvent.click(button('Replace the transcript'))
  fireEvent.change(screen.getByLabelText('Choose a file'), { target: { files: [{ size: 9_000_000 }] } })
  await screen.findByText('This transcript is too long.')
})

it('ends the recording of another window, or finishes one that was interrupted', async () => {
  const state: RecordingState = { recordId: 'r', title: 'Weekly', startedAt: '', ms: 65_000, alive: true }
  api.recording.mockResolvedValueOnce({ recording: state })
  await show([])
  expect([screen.getByRole('status').textContent, button('Record a meeting').disabled]).toEqual(['Another window is recording “Weekly”. 01:05End it here', true])
  fireEvent.click(button('End it here')); await waitFor(() => expect(open).toHaveBeenCalledWith('1'))
  expect(api.endRecording).toHaveBeenCalledWith({ recordId: 'r' })
  cleanup(); api.recording.mockResolvedValueOnce({ recording: { ...state, alive: false } }); await show([])
  expect([button('Finish it').disabled, button('Record a meeting').disabled]).toEqual([false, false])
  fireEvent.change(screen.getByRole('textbox', { name: 'Name of the meeting' }), { target: { value: ' Planning ' } })
  fireEvent.click(button('Record a meeting')); expect(start).toHaveBeenCalledWith('Planning')
})

it('shows on every page that it records, and why it does not any more', async () => {
  const states = { step: 'recording' as const, ms: 65_000, keptMs: 0, quiet: true, waiting: false, record: meeting('1') }
  const get = vi.spyOn(recorder, 'get').mockReturnValue(states)
  render(<><RecordingBar/><RecordingProblem/></>)
  const bar = screen.getByRole('group', { name: 'Recording of Meeting 1' })
  expect([bar.textContent, within(bar).getAllByRole('button').map(item => item.getAttribute('aria-label'))]).toEqual(['Recording · no sound01:05', ['Pause the recording', 'End the recording']])
  const leave = new Event('beforeunload', { cancelable: true }); window.dispatchEvent(leave); expect(leave.defaultPrevented).toBe(true)
  cleanup()
  const end = vi.spyOn(recorder, 'stop').mockReturnValue(undefined), leave2 = vi.spyOn(recorder, 'leaveRest').mockReturnValue(undefined)
  get.mockReturnValue({ ...states, step: 'starting', ms: 0, quiet: false }); render(<RecordingBar/>)
  fireEvent.click(button('Cancel')); expect(end).toHaveBeenCalledTimes(1)
  cleanup()
  get.mockReturnValue({ ...states, step: 'ending', keptMs: 5000, waiting: true }); render(<RecordingBar/>)
  expect(screen.getByRole('status').textContent).toBe('Keeping the recording… · waiting for solumd, which does not have the last 01:00')
  fireEvent.click(button('End without the rest')); expect(leave2).toHaveBeenCalledTimes(1)
  cleanup()
  const none = { step: 'off' as const, ms: 0, keptMs: 0, quiet: false, waiting: false, problem: new Error('No microphone was found.'), lostMs: 61_000 }
  get.mockReturnValue(none); render(<><RecordingBar/><RecordingProblem/></>)
  expect([screen.queryByRole('group'), screen.getByRole('alert').textContent]).toEqual([null, 'No microphone was found. The last 01:01 may be missing.Close'])
})
