// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { todosOf } from '../../../packages/core/src/meetings/todos'
import { summaryOf, transcriptOf, withSummary } from '../../../packages/core/src/meetings/transcript'
import type { RecordingState } from '../../../packages/core/src/meetings/recordings'
import { computerAbilities } from '../../../packages/core/src/onboarding/computer'
import { DEFAULT_SOLUM_SETTINGS } from '../../../packages/core/src/settings/settings'
import type { Api, Bootstrap, OneDbRecord } from './api'
import { nowPlaying } from './captions'
import { MeetingsView } from './components/MeetingsView'
import { RecordingBar, RecordingProblem } from './components/RecordingBar'
import { ComputerHere } from './computer'
import { initializeI18n } from './i18n'
import { recorder, RecorderProblem } from './recorder'
import { WorkspaceApi } from './workspace'

const meeting = (id: string, more: Partial<OneDbRecord> = {}): OneDbRecord => ({
  id, type: 'event', title: 'Meeting ' + id, body: '', status: 'inbox', priority: 'medium', tags: [], properties: { kind: 'meeting' }, provenance: 'user_direct', attachments: [],
  startAt: `2026-12-0${id}T09:00:00Z`, createdAt: '2026-12-01T00:00:00Z', updatedAt: '2026-12-01T00:00:00Z', ...more,
})
const sound = { id: 'wav', name: 'Meeting.wav', mimeType: 'audio/wav', sizeBytes: 3 * 1024 * 1024, relativePath: 'uploads/wav', kind: 'file' as const, uploadedAt: '' }
const body = 'My notes\n\n## Transcript\n\n- [00:01] A: Hello\n- [00:10] B: Hi\n- And more\n'
const api = {
  recording: vi.fn(async (): Promise<{ recording: RecordingState | null }> => ({ recording: null })), endRecording: vi.fn(async () => ({ record: meeting('1') })),
  audio: vi.fn(async (_id: string, _signal?: AbortSignal) => '/api/attachments/wav/audio?workspace=key'), update: vi.fn(async (..._: unknown[]) => ({ record: meeting('1') })), summarize: vi.fn(),
  makeMeetingTasks: vi.fn(), undoMeetingTasks: vi.fn(),
  autoSummary: vi.fn(async () => ({ completion: null, speech: { here: false, canAsk: false } })),
  beginFile: vi.fn(async (..._: unknown[]) => ({ id: 'pieces' })), addToFile: vi.fn(async (..._: unknown[]) => ({})), dropFile: vi.fn(async (..._: unknown[]) => ({})),
  addRecordedFile: vi.fn(async ({ title }: { title: string }, _signal?: AbortSignal) => ({ record: meeting('9', { title }) })),
}
const models = [{ id: 'auto', name: 'Solum chooses', available: true, kind: 'builtin', provider: '' }, { id: 'solum-local', name: 'Solum Local', kind: 'local', provider: 'local' }, { id: 'claude', name: 'Claude', available: true, kind: 'cloud', provider: 'anthropic' }]
const refresh = vi.fn(async () => {}), open = vi.fn(), start = vi.fn(), openRecord = vi.fn()
const play = vi.fn(async () => {})
const show = async (records: OneDbRecord[], opened?: string, more: Partial<Bootstrap> = {}) => {
  const data = { records, models, settings: DEFAULT_SOLUM_SETTINGS, ...more } as unknown as Bootstrap
  const page = (visible: boolean, records: OneDbRecord[], opened?: string) => <WorkspaceApi value={api as unknown as Api}><MeetingsView data={{ ...data, records }} visible={visible} defaultModel="claude" refresh={refresh} opened={opened} open={open} start={start} openRecord={openRecord}/></WorkspaceApi>
  const { rerender } = render(page(true, records, opened))
  await act(async () => {})
  return (visible: boolean, now = records, id = opened) => rerender(page(visible, now, id))
}
const button = (name: string | RegExp) => screen.getByRole('button', { name }) as HTMLButtonElement

beforeEach(() => {
  vi.clearAllMocks(); act(() => initializeI18n().setPreference('en'))
  HTMLMediaElement.prototype.play = play
})
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks() })

it('says when and why the sound of a meeting is gone', async () => {
  await show([meeting('1', { body, properties: { kind: 'meeting', soundRemovedAt: '2026-12-20T10:00:00Z' } })])
  screen.getByText('The recording was deleted on Dec 20, 2026, because your settings keep sound only for a time.')
  expect([screen.queryByText('This meeting has no recording.'), screen.getByRole('list', { name: 'Transcript' }).children.length > 0]).toEqual([null, true])
})

it('lists the meetings, and shows the transcript of the newest or the chosen one', async () => {
  await show([meeting('1', { body }), meeting('2'), meeting('3', { properties: {} })])
  expect(within(screen.getByRole('list', { name: 'Meetings' })).getAllByRole('button').map(item => item.textContent)).toEqual(['Meeting 2Dec 2, 2026', 'Meeting 1Dec 1, 2026'])
  expect([screen.getByText('There is no transcript yet.').tagName, screen.getByText('This meeting has no recording.').tagName]).toEqual(['P', 'P'])
  fireEvent.click(button(/^Meeting 1/)); expect(open).toHaveBeenCalledWith('1')
  cleanup(); await show([meeting('1', { body }), meeting('2')], '1')
  expect(within(screen.getByRole('list', { name: 'Transcript' })).getAllByRole('listitem').map(item => item.textContent)).toEqual(['00:01A Hello', '00:10B Hi', 'And more'])
  expect(button('Play from 00:01').disabled).toBe(true)
})

it('lists a meeting whose start cannot be read without a date', async () => {
  await show([meeting('1', { startAt: 'next Tuesday or so' }), meeting('2')])
  expect(within(screen.getByRole('list', { name: 'Meetings' })).getAllByRole('button').map(item => item.textContent)).toEqual(['Meeting 1', 'Meeting 2Dec 2, 2026'])
})

it('loads the recording only to play it, from where one wants, and follows it in the transcript', async () => {
  await show([meeting('1', { body, attachments: [sound] })])
  expect(api.audio).not.toHaveBeenCalled(); button('Play the recording (3 MB)')
  fireEvent.click(button('Play from 00:10'))
  const player = await screen.findByLabelText('Recording of Meeting 1') as HTMLAudioElement
  fireEvent.loadedMetadata(player); expect([player.currentTime, play.mock.calls.length]).toEqual([10, 1])
  fireEvent.play(player); fireEvent.timeUpdate(player)
  // The captions can follow it, for as long as it plays.
  expect(nowPlaying.get()).toEqual({ key: '1', title: 'Meeting 1', lines: ['A: Hello', 'B: Hi', 'And more'], index: 1 })
  fireEvent.pause(player); expect(nowPlaying.get()).toBeUndefined()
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

it('begins where the last press was, also when that came while the recording was loading', async () => {
  let answer = (_: string) => {}
  api.audio.mockImplementationOnce(() => new Promise(resolve => { answer = resolve }))
  await show([meeting('1', { body, attachments: [sound] })])
  fireEvent.click(button('Play from 00:01')); fireEvent.click(button('Play from 00:10')); await act(async () => answer('/api/attachments/wav/audio'))
  const player = await screen.findByLabelText('Recording of Meeting 1') as HTMLAudioElement
  fireEvent.loadedMetadata(player); expect([player.currentTime, api.audio.mock.calls.length]).toEqual([10, 1])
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
  // In Safari, the Escape that lets go of a Korean or Japanese word has only this code.
  fireEvent.change(name, { target: { value: 'Ana Kim' } }); fireEvent.keyDown(name, { key: 'Escape', keyCode: 229 }); expect(name.isConnected).toBe(true)
  fireEvent.submit(name)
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
  expect(screen.getByRole('status').textContent).toBe('Keeping the recording… · waiting to save the last 01:00')
  fireEvent.click(button('End without the rest')); expect(leave2).toHaveBeenCalledTimes(1)
  cleanup()
  const none = { step: 'off' as const, ms: 0, keptMs: 0, quiet: false, waiting: false, problem: new Error('No microphone was found.'), lostMs: 61_000 }
  get.mockReturnValue(none); render(<><RecordingBar/><RecordingProblem/></>)
  expect([screen.queryByRole('group'), screen.getByRole('alert').textContent]).toEqual([null, 'No microphone was found. The last 01:01 may be missing.Close'])
  cleanup(); get.mockReturnValue({ ...none, lostMs: undefined, problem: new RecorderProblem('Solum may not use the microphone. Allow it in the settings of your computer, and try again.') })
  render(<ComputerHere value={computerAbilities('linux')}><RecordingProblem/></ComputerHere>); expect(screen.getByRole('alert').textContent).toBe('Solum may not use the microphone. Try again and choose “Allow”.Close')
  // The microphone gave nothing for a while. Nothing else went wrong, and it is said all the same.
  cleanup(); const seen = vi.spyOn(recorder, 'seen').mockReturnValue(undefined)
  get.mockReturnValue({ ...none, problem: undefined, lostMs: undefined, gapMs: 61_000 }); render(<RecordingProblem/>)
  expect(screen.getByRole('alert').textContent).toBe('The microphone gave nothing for 01:01, such as while the computer slept. That time is not in the recording.Close')
  fireEvent.click(button('Close')); expect(seen).toHaveBeenCalledTimes(1)
  cleanup(); get.mockReturnValue({ ...states, quiet: false, gapMs: 61_000 }); render(<><RecordingBar/><RecordingProblem/></>)
  expect([screen.getByRole('status').textContent, screen.queryByRole('alert')]).toEqual(['Recording · 01:01 of this recording is missing.', null])
})

describe('a summary', () => {
  const summary = { decisions: ['Ship on Friday'], todos: ['Ana: write to Bob'], points: [], modelsUsed: ['claude'], rules: [] }
  const box = () => screen.getByRole('textbox', { name: 'Summary' }) as HTMLTextAreaElement
  const part = () => within(screen.getByRole('region', { name: 'Summary' }))

  it('is made on this computer unless one picks another model, and says what that one gets', async () => {
    await show([meeting('1', { body })])
    part().getByText(/No model gets the transcript/)
    fireEvent.change(part().getByRole('combobox'), { target: { value: 'claude' } })
    part().getByText('Claude gets the name of the meeting and the whole transcript, 15 characters.')
    expect(api.summarize).not.toHaveBeenCalled()
    api.summarize.mockResolvedValueOnce({ summary })
    fireEvent.click(button('Summarize'))
    await waitFor(() => box())
    expect(api.summarize.mock.calls[0]!.slice(0, 2)).toEqual(['1', { seen: { title: 'Meeting 1', body }, modelId: 'claude', onDevice: false }])
    part().getByText('Written by Claude. Check it before you save it.')
    expect([box().value, api.update.mock.calls.length]).toEqual(['**Decisions**\n\n- Ship on Friday\n\n**To do**\n\n- Ana: write to Bob', 0])
    fireEvent.change(box(), { target: { value: 'Ship on Monday' } }); fireEvent.click(button('Save the summary'))
    await waitFor(() => expect(screen.queryByRole('textbox', { name: 'Summary' })).toBeNull())
    const [id, change, seen] = api.update.mock.calls[0]! as [string, { body: string }, unknown]
    expect([id, seen]).toEqual(['1', { title: 'Meeting 1', body }])
    expect([summaryOf(change.body), transcriptOf(change.body)]).toEqual(['Ship on Monday', transcriptOf(body)])
  })

  it('stays with its meeting while one looks elsewhere, and is not lost when it cannot be saved', async () => {
    const both = [meeting('1', { body }), meeting('2', { body })]
    let answer = (_: unknown) => {}
    api.summarize.mockImplementationOnce(() => new Promise(resolve => { answer = resolve }))
    const look = await show(both, '1')
    fireEvent.click(button('Summarize')); part().getByText('Writing the summary…')
    look(true, both, '2'); expect(button('Summarize').disabled).toBe(false)
    look(false, both, '2')
    await act(async () => answer({ summary }))
    look(true, both, '1')
    fireEvent.change(box(), { target: { value: 'Mine' } })
    api.update.mockRejectedValueOnce(new Error('Stale record'))
    fireEvent.click(button('Save the summary'))
    expect((await screen.findByRole('alert')).textContent).toBe('Stale record')
    expect(box().value).toBe('Mine')
    fireEvent.click(button('Discard')); expect(screen.queryByRole('textbox', { name: 'Summary' })).toBeNull()
  })

  it('is not saved as a summary of something else', async () => {
    const changed = (more: Partial<OneDbRecord>) => [meeting('1', { body, ...more })]
    let answer = (_: unknown) => {}
    api.summarize.mockImplementationOnce(() => new Promise(resolve => { answer = resolve }))
    const look = await show(changed({}))
    fireEvent.click(button('Summarize'))
    // It changes while the summary is made. The text that comes is kept, and marked.
    const other = body.replace('Hello', 'Goodbye')
    look(true, changed({ body: other })); await act(async () => answer({ summary }))
    expect([part().getByRole('alert').textContent, box().value]).toEqual([expect.stringContaining('has changed since this was written'), expect.stringContaining('Ship on Friday')])
    expect(screen.queryByRole('button', { name: 'Save the summary' })).toBeNull()
    fireEvent.change(box(), { target: { value: 'I compared them' } }); fireEvent.click(button('Save it anyway'))
    await waitFor(() => expect(api.update).toHaveBeenCalledTimes(1))
    const [, change, seen] = api.update.mock.calls[0]! as [string, { body: string }, unknown]
    expect([seen, transcriptOf(change.body), summaryOf(change.body)]).toEqual([{ title: 'Meeting 1', body: other }, transcriptOf(other), 'I compared them'])
  })

  it('knows a change of the name or of the summary, and leaves room for new notes', async () => {
    api.summarize.mockResolvedValue({ summary })
    const look = await show([meeting('1', { body })])
    fireEvent.click(button('Summarize')); await waitFor(() => box())
    const now = (more: Partial<OneDbRecord>) => { look(true, [meeting('1', { body, ...more })]); return part().queryByRole('alert') !== null }
    expect([now({ title: 'Other' }), now({ body: withSummary(body, 'By somebody else', 'Summary') }), now({ body: 'More notes\n\n' + body }), now({})]).toEqual([true, true, false, false])
    now({ body: 'More notes\n\n' + body }); fireEvent.click(button('Save the summary'))
    await waitFor(() => expect(api.update).toHaveBeenCalledTimes(1))
    const [, change, seen] = api.update.mock.calls[0]! as [string, { body: string }, unknown]
    expect([seen, change.body.startsWith('More notes\n\n')]).toEqual([{ title: 'Meeting 1', body: 'More notes\n\n' + body }, true])
  })

  it('says that several models can get the parts when Solum chooses', async () => {
    await show([meeting('1', { body })])
    fireEvent.change(part().getByRole('combobox'), { target: { value: 'auto' } })
    part().getByText(/to the models that it picks\. .* more than one model can get them\./)
  })

  it('can be stopped, and says why there is none', async () => {
    await show([meeting('1', { body })])
    api.summarize.mockImplementationOnce((_id: string, _to: unknown, signal: AbortSignal) => new Promise((_, reject) => signal.addEventListener('abort', () => reject(new Error('aborted')))))
    fireEvent.click(button('Summarize')); fireEvent.click(button('Stop'))
    await waitFor(() => button('Summarize')); expect(part().queryByRole('alert')).toBeNull()
    api.summarize.mockRejectedValueOnce(new Error('Claude is not signed in.')); fireEvent.click(button('Summarize'))
    expect((await part().findByRole('alert')).textContent).toBe('Claude is not signed in.')
    api.summarize.mockResolvedValueOnce({ summary: { ...summary, decisions: [], todos: [] } }); fireEvent.click(button('Summarize'))
    await part().findByText('Nothing was found that stands out.')
  })
})

it('says what is recorded and where calls can be noticed, and begins nothing by itself', async () => {
  await show([])
  screen.getByText(/^The microphone is recorded, and the sound of the call app only if you have switched that on\./); screen.getByText(/^Solum can notice calls and offer to record them\./)
  expect(screen.queryByRole('switch')).toBeNull()
  expect(start).not.toHaveBeenCalled()
  fireEvent.click(button('Record a meeting'));expect(start).toHaveBeenCalledOnce()
})

describe('a recording from elsewhere', () => {
  const memo = new File(['first'], 'Voice memo.m4a', { type: 'audio/mp4', lastModified: 1_798_880_400_000 }), film = new File(['second'], 'Trip.mov', { type: 'video/quicktime', lastModified: 5 })
  const chooser = () => document.querySelector<HTMLInputElement>('input[type=file]')!
  const name = () => screen.getByRole('textbox', { name: 'Name of the meeting' }) as HTMLInputElement
  const drop = (files: File[]) => fireEvent.drop(document.querySelector('.page')!, { dataTransfer: { types: ['Files'], items: [], files } })
  const made = () => api.addRecordedFile.mock.calls.map(([file]) => file)

  it('becomes a meeting with the name that stands in the field, and is shown', async () => {
    await show([meeting('1')], undefined, { settings: { ...DEFAULT_SOLUM_SETTINGS, general: { ...DEFAULT_SOLUM_SETTINGS.general, voiceLanguage: 'ko-KR' } } })
    const click = vi.spyOn(chooser(), 'click'); fireEvent.click(button('Add a recording')); expect(click).toHaveBeenCalledOnce()
    let here = (_: object) => {}
    api.addToFile.mockReturnValueOnce(new Promise(resolve => { here = resolve }))
    fireEvent.change(name(), { target: { value: ' Interview ' } }); fireEvent.change(chooser(), { target: { files: [memo] } })
    expect((await screen.findByRole('status')).textContent).toBe('Adding “Voice memo.m4a”…Cancel'); expect([name().value, button('Add a recording').disabled, button('Record a meeting').disabled]).toEqual(['', true, false])
    here({}); await waitFor(() => expect(open).toHaveBeenCalledWith('9')); await waitFor(() => expect(screen.queryByRole('status')).toBeNull())
    expect(api.beginFile.mock.calls[0]!.slice(0, 2)).toEqual(['Voice memo.m4a', 5]); expect(api.addToFile.mock.calls[0]!.slice(0, 3)).toEqual(['pieces', 0, btoa('first')])
    expect(made()).toEqual([{ pieces: 'pieces', title: 'Interview', changedAt: 1_798_880_400_000, language: 'ko-KR' }]); expect([refresh.mock.calls.length, api.dropFile.mock.calls.length]).toEqual([1, 0])
  })

  it('is taken where it is dropped, one after the other, and one that is none says so', async () => {
    await show([]); api.addRecordedFile.mockRejectedValueOnce(new Error('There is no sound in this file.'))
    fireEvent.change(name(), { target: { value: 'Mine' } }); drop([film, memo])
    await waitFor(() => expect(made().map(({ title }) => title)).toEqual(['Trip', 'Voice memo'])); await waitFor(() => expect(screen.queryByRole('status')).toBeNull())
    expect([screen.getByRole('alert').textContent, name().value, open.mock.calls.length]).toEqual(['Trip.mov: There is no sound in this file.', 'Mine', 1])
    drop([memo]); await waitFor(() => expect(made().at(-1)!.title).toBe('Mine')); expect(screen.queryByRole('alert')).toBeNull()
  })

  it('can be cancelled, and then nothing of it is kept or said', async () => {
    await show([]); api.addToFile.mockImplementationOnce(async (_id, _at, _piece, signal) => { (signal as AbortSignal).throwIfAborted(); return new Promise((_, no) => (signal as AbortSignal).addEventListener('abort', () => no(new DOMException('Aborted', 'AbortError')))) })
    drop([film, memo]); fireEvent.click(await screen.findByRole('button', { name: 'Cancel' }))
    await waitFor(() => expect(screen.queryByRole('status')).toBeNull())
    expect([api.dropFile.mock.calls, made(), screen.queryByRole('alert')]).toEqual([[['pieces']], [], null])
    drop([memo]); await waitFor(() => expect(made()).toHaveLength(1))
  })

  it('waits while Solum is incognito, and sends nothing', async () => {
    await show([], undefined, { incognito: { session: { id: 's', startedAt: '', allowCloud: false } } } as unknown as Partial<Bootstrap>); drop([memo])
    expect(screen.getByRole('alert').textContent).toBe('Solum is incognito, so this waits until you leave that. Nothing was saved.'); expect(api.beginFile).not.toHaveBeenCalled()
  })
})

it('discloses default local completion and clearly marks a missed speech segment while retaining playback',async()=>{
  await show([meeting('1',{body:'## Transcript\n\n- [01:00] Speech: (This part could not be transcribed.)\n',attachments:[sound],endAt:'2026-12-01T10:00:00Z'})])
  expect(screen.getByText(/After a normal Stop/)).toBeTruthy()
  expect(screen.getByRole('note').textContent).toBe('Some parts could not be transcribed. The recording is kept.')
  expect(screen.getByText('(This part could not be transcribed.)')).toBeTruthy()
  expect(button('Play from 01:00').disabled).toBe(false)
})

it('makes tasks of the to-dos that the user leaves ticked, once, and takes them back', async () => {
  const text = withSummary('', '**To do**\n\n- Call Ana\n- Send the plan\n\n**Main points**\n\n- Late', 'Summary'), one = meeting('1', { body: text })
  const [ana, plan] = todosOf(text).map(({ key }) => key), task = (id: string, key?: string) => meeting(id, { type: 'task', title: id, partOf: ['1'], properties: { meetingTodo: key } })
  const next = await show([one]), group = () => within(screen.getByRole('group', { name: 'Tasks from this summary' }))
  expect(group().getAllByRole('checkbox')).toHaveLength(2); expect(api.makeMeetingTasks).not.toHaveBeenCalled()
  fireEvent.click(group().getByLabelText('Send the plan')); const made = [{ id: 't1', updatedAt: 'then' }]
  api.makeMeetingTasks.mockResolvedValueOnce({ made, there: 0 })
  fireEvent.click(button('Make tasks: 1')); await waitFor(() => expect(api.makeMeetingTasks).toHaveBeenCalledExactlyOnceWith('1', [ana])); await screen.findByText('Tasks made in One DB: 1')
  next(true, [one, task('t1', ana)]); expect((group().getByLabelText(/^Call Ana/) as HTMLInputElement).disabled).toBe(true); group().getByText(/is a task already/); expect(button('Make tasks: 0').disabled).toBe(true)
  api.undoMeetingTasks.mockResolvedValueOnce({ undone: 0, kept: 1 })
  fireEvent.click(button('Undo')); await waitFor(() => expect(api.undoMeetingTasks).toHaveBeenCalledExactlyOnceWith('1', made)); await screen.findByText('Changed since, so they stay: 1'); expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull()
  next(true, [one, task('t1', ana), task('t2', plan)]); expect(screen.queryByRole('button', { name: /^Make tasks/ })).toBeNull()
  cleanup(); await show([meeting('1', { body: withSummary('', '**Main points**\n\n- Late', 'Summary') })]); expect(screen.queryByRole('group', { name: 'Tasks from this summary' })).toBeNull()
})

describe('what follows from a summary', () => {
  const said = '## Transcript\n\n- [00:01] Ana: Hello\n- [01:05] Bob: I will send it by Friday\n- [02:00] Ana: Who pays?\n'
  const text = '**To do**\n\n- [ ] Send it · Who: Bob · Due: 2027-01-01 (inferred) · [01:05] [59:59]\n- [ ] Book a room · not found in the recording\n\n**Open questions**\n\n- [ ] Who pays? · [02:00]'
  const whole = withSummary(said, text, 'Summary'), group = () => within(screen.getByRole('group', { name: 'Tasks from this summary' }))
  const changed = () => summaryOf((api.update.mock.calls.at(-1)![1] as { body: string }).body)

  it('is written with where each thing was said, for the user to check', async () => {
    await show([meeting('1', { body: said })])
    api.summarize.mockResolvedValueOnce({ summary: { decisions: [], points: [], modelsUsed: ['claude'], rules: [], withheld: 2, questions: [{ text: 'Who pays?', places: [{ ms: 120_000 }] }], todos: [
      { text: 'Send it', places: [{ ms: 65_400 }, { ms: 3_599_000 }], who: { name: 'Bob' }, due: { day: '2027-01-01', inferred: true } }, { text: 'Book a room', places: [], unfound: true }] } })
    fireEvent.click(button('Summarize'))
    expect((await screen.findByRole('textbox', { name: 'Summary' }) as HTMLTextAreaElement).value).toBe(text)
    screen.getByText('Lines that were not sent because of your excluded words: 2.')
    fireEvent.click(button('Save the summary')); await waitFor(() => expect(api.update).toHaveBeenCalledTimes(1)); expect(changed()).toBe(text)
  })

  it('goes to the place of an item and plays it, and only to one that the transcript has', async () => {
    const scroll = vi.fn(); HTMLElement.prototype.scrollIntoView = scroll
    await show([meeting('1', { body: whole, attachments: [sound] })])
    const summary = within(screen.getByRole('region', { name: 'Summary' }))
    expect(summary.queryByRole('button', { name: '[59:59]' })).toBeNull(); summary.getByText(/\[59:59\]/)
    fireEvent.click(summary.getByRole('button', { name: '[01:05]' }))
    const player = await screen.findByLabelText('Recording of Meeting 1') as HTMLAudioElement
    fireEvent.loadedMetadata(player); expect([player.currentTime, play.mock.calls.length, scroll.mock.calls.length]).toEqual([65, 1, 1])
    expect(document.activeElement!.textContent).toBe('01:05Bob I will send it by Friday')
    fireEvent.click(summary.getByRole('button', { name: '[02:00]' })); expect([player.currentTime, api.audio.mock.calls.length]).toEqual([120, 1])
    cleanup(); vi.clearAllMocks()
    // Without the sound, and with a transcript without times, it shows the line.
    await show([meeting('1', { body: withSummary('## Transcript\n\n- Ana: Hello\n- Bob: Bye\n', '**Decisions**\n\n- Go · [#2] · [#9]', 'Summary') })])
    fireEvent.click(screen.getByRole('button', { name: '[#2]' })); expect([document.activeElement!.textContent, play.mock.calls.length, api.audio.mock.calls.length]).toEqual(['Bob Bye', 0, 0])
    expect(screen.queryByRole('button', { name: '[#9]' })).toBeNull()
  })

  it('is ticked in the summary, one at a time or all that is left', async () => {
    const task = meeting('t1', { type: 'task', partOf: ['1'], properties: { meetingTodo: todosOf(whole)[1]!.key } }), one = meeting('1', { body: whole })
    await show([one, task]); screen.getByText('Not dealt with yet: 2')
    fireEvent.click(screen.getByRole('checkbox', { name: /^Who pays/ })); await waitFor(() => expect(api.update).toHaveBeenLastCalledWith('1', { body: whole.replace('[ ] Who pays', '[x] Who pays') }, { body: whole }))
    // That which is a task already is dealt with there.
    await waitFor(() => expect(button('Tick the rest').disabled).toBe(false)); fireEvent.click(button('Tick the rest')); await waitFor(() => expect(api.update).toHaveBeenCalledTimes(2)); expect(changed()).toBe(text.replace('[ ] Send', '[x] Send').replace('[ ] Who', '[x] Who'))
    cleanup(); await show([meeting('1', { body: whole.replaceAll('[ ]', '[x]') })])
    expect([screen.queryByText(/^Not dealt with yet/), screen.queryByRole('group', { name: 'Tasks from this summary' })]).toEqual([null, null])
  })

  it('becomes a task with who and until when as they stand there, or as the user changes them first', async () => {
    const [send, book] = todosOf(whole).map(({ key }) => key), one = meeting('1', { body: whole })
    await show([one]); group().getByText('Bob · Jan 1, 2027 (inferred)')
    api.makeMeetingTasks.mockResolvedValue({ made: [], there: 0 })
    fireEvent.click(button('Make tasks: 2')); await waitFor(() => expect(api.makeMeetingTasks).toHaveBeenLastCalledWith('1', [send, book], [{ key: send, title: 'Send it', who: 'Bob', due: '2027-01-01' }]))
    fireEvent.click(button('Change “Send it” before it becomes a task')); fireEvent.click(button('Change “Book a room” before it becomes a task'))
    const own = (name: string) => within(group().getByRole('group', { name }))
    fireEvent.change(own('Send it').getByLabelText('Due date'), { target: { value: '' } }); fireEvent.change(own('Book a room').getByLabelText('Who does it'), { target: { value: 'Ana' } }); fireEvent.change(own('Book a room').getByLabelText('Title'), { target: { value: 'Book the big room' } })
    await waitFor(() => expect(button('Make tasks: 2').disabled).toBe(false)); fireEvent.click(button('Make tasks: 2'))
    await waitFor(() => expect(api.makeMeetingTasks).toHaveBeenLastCalledWith('1', [send, book], [{ key: send, title: 'Send it', who: 'Bob', due: '' }, { key: book, title: 'Book the big room', who: 'Ana', due: '' }]))
  })

  it('is not ticked for a second task when a new summary says the same in other words', async () => {
    const [, book] = todosOf(whole).map(({ key }) => key)
    await show([meeting('1', { body: whole }), meeting('t1', { type: 'task', title: 'Post it', partOf: ['1'], properties: { meetingTodo: 'before', meetingAt: '01:05' } })])
    group().getByText('There is a task from the same moment: Post it'); expect(button('Make tasks: 1').disabled).toBe(false)
    api.makeMeetingTasks.mockResolvedValueOnce({ made: [], there: 0 }); fireEvent.click(button('Make tasks: 1')); await waitFor(() => expect(api.makeMeetingTasks).toHaveBeenCalledExactlyOnceWith('1', [book]))
    fireEvent.click(group().getByRole('checkbox', { name: 'Send it' })); button('Make tasks: 2')
  })
})
