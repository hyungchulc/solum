// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { DEFAULT_SOLUM_SETTINGS } from '../../../packages/core/src/settings/settings'
import { api, type Bootstrap, type SentEntry } from './api'
import { SentView } from './components/SentView'
import { SettingsModal } from './components/SettingsModal'
import { initializeI18n } from './i18n'

const models = [{ id: 'claude', name: 'Claude Code', kind: 'cli', available: true, note: '' }] as Bootstrap['models']
const entry = (id: string, values: Partial<SentEntry> = {}): SentEntry => ({
  id, number: Number(id), at: '2026-12-29T01:00:00Z', usedFor: 'chat', name: 'claude', place: { at: 'provider', name: 'Claude' }, reason: 'Chosen by you.', characters: 1234, web: false, status: 'ok', outcome: 'sent',
  parts: [{ kind: 'message' }, { kind: 'earlier', count: 2 }, { kind: 'memory', names: ['Heron', 'Trip'] }], tokens: { input: 300, output: 20, source: 'measured' }, hasText: false, ...values,
})
const page = (entries: SentEntry[], next?: number) => ({ entries, next, names: ['claude', 'Mail: find'] })
const openSettings = vi.fn()
const view = (privacy: Partial<Bootstrap['settings']['privacy']> = {}) => render(<SentView models={models} privacy={{ ...DEFAULT_SOLUM_SETTINGS.privacy, ...privacy }} openSettings={openSettings}/>)
const items = () => [...document.querySelectorAll<HTMLElement>('.routing-feed > li')]
beforeEach(() => {
  window.matchMedia = vi.fn(() => Object.assign(new EventTarget(), { matches: false })) as unknown as typeof window.matchMedia
  HTMLDialogElement.prototype.showModal = function () { this.open = true }
  HTMLDialogElement.prototype.close = function () { this.open = false }
  act(() => initializeI18n().setPreference('en'))
  vi.spyOn(api, 'sent').mockResolvedValue(page([entry('2'), entry('1', { usedFor: 'tool', name: 'Mail: find', place: { at: 'program', name: 'npx' }, parts: [{ kind: 'input' }], tokens: undefined, reason: undefined, status: 'running' })]))
})
afterEach(() => { cleanup(); vi.restoreAllMocks(); openSettings.mockClear() })

it('says of each request where it went, what was in it and what came of it', async () => {
  view(); await waitFor(() => expect(items()).toHaveLength(2))
  const [chat, tool] = items()
  for (const text of ['Claude Code', 'Left this computer: to Claude and its provider', 'Your message', 'Earlier messages (2)', 'Memory pages: Heron · Trip', '1,234 characters · 300 tokens in, 20 out', 'Answered']) expect(chat!.textContent).toContain(text)
  for (const text of ['Mail: find', 'To the program npx on this computer, which can send it on', 'No answer yet, or Solum was stopped']) expect(tool!.textContent).toContain(text)
  expect(screen.queryByText('Exactly what was sent')).toBeNull()
  expect(document.body.textContent).toContain('Entries go away after 30 days.')
  fireEvent.click(screen.getByRole('button', { name: 'Change this in Settings' })); expect(openSettings).toHaveBeenCalled()
})

it('says how long it was asked to think and which yes allowed it, once each', async () => {
  vi.mocked(api.sent).mockResolvedValue(page([
    entry('4', { effort: 'low', allowed: [{ yes: 'list' }, { yes: 'billing', version: '2026-12-30', at: '2026-12-30T12:00:00Z' }] }), entry('3', { effort: 'high', reason: 'Chosen by you. Thinking: High.', allowed: [{ yes: 'model' }, { yes: 'cli_bypass', version: '2.1.0' }] }),
    entry('2', { usedFor: 'tool', name: 'Mail: find', allowed: [{ yes: 'call' }] }), entry('1'),
  ]))
  view(); await waitFor(() => expect(items()).toHaveLength(4))
  const [list, picked, tool, old] = items().map(({ textContent }) => textContent!)
  expect(list).toContain('Thinking: Low'); expect(list).toMatch(/Allowed by: the programs that Solum may choose · your yes to the bill of your own API key \(version 2026-12-30, .*2026\)/)
  expect(picked!.match(/Thinking/g)).toHaveLength(1); expect(picked).toContain('Allowed by: your choice of this model · your yes to “Bypass permissions” for version 2.1.0')
  expect(tool).toContain('Allowed by: your yes to exactly this call')
  expect(old).not.toMatch(/Thinking|Allowed by/)
})

it('names the model of a Mac when it could not be started, and says that an answer of it stayed here', async () => {
  vi.mocked(api.sent).mockResolvedValue(page([entry('2', { name: 'apple-intelligence', place: { at: 'here' }, status: 'unsent' }), entry('1', { name: 'apple-intelligence', place: { at: 'here' } })]))
  render(<SentView models={[...models, { id: 'apple-intelligence', name: 'Apple Intelligence', kind: 'local', available: true, note: '' }]} privacy={DEFAULT_SOLUM_SETTINGS.privacy} openSettings={openSettings}/>)
  await waitFor(() => expect(items()).toHaveLength(2))
  expect(items()[0]!.textContent).toContain('Nothing was sent, because Apple Intelligence could not be started or reached')
  expect(items()[1]!.textContent).toMatch(/Stayed on this computer/)
})

it('claims that something has left only when there was an answer',async () => {
  vi.mocked(api.sent).mockResolvedValue(page([entry('3', { status: 'unsent', hasText: true }), entry('2', { status: 'error', hasText: true }), entry('1', { status: 'stopped', place: { at: 'host', name: 'studio.local' } })]))
  view({ keepSentText: true }); await waitFor(() => expect(items()).toHaveLength(3))
  const [unsent, failed, stopped] = items().map(({ textContent }) => textContent)
  expect(unsent).toContain('Not sent'); expect(unsent).toContain('Nothing was sent, because Claude could not be started or reached'); expect(unsent).toContain('What would have been sent')
  expect(failed).toContain('Given to Claude, which sends it to its provider. Whether it got there is not known'); expect(failed).toContain('Exactly what was handed over')
  expect(stopped).toContain('Meant for studio.local. Whether it got there is not known')
  expect(document.body.textContent).not.toContain('Left this computer')
})

it('says what it searched the web for, and shows the exact words only when they are kept and asked for', async () => {
  vi.mocked(api.sent).mockResolvedValue(page([entry('1', { web: true, searched: ['heron flight'], hasText: true }), entry('0', { web: true })]))
  const text = vi.spyOn(api, 'sentText').mockResolvedValue({ text: { system: 'You are Solum', prompt: '<b>Hello</b>' } })
  view({ keepSentText: true, sentRetentionDays: 0 }); await waitFor(() => expect(items()).toHaveLength(2))
  expect(items()[0]!.textContent).toContain('Searched the web for: heron flight'); expect(items()[1]!.textContent).toContain('It could search the web.')
  expect(document.body.textContent).toContain('Entries stay until you delete them.')
  expect(text).not.toHaveBeenCalled()
  const details = items()[0]!.querySelector('details')!; details.open = true; fireEvent(details, new Event('toggle'))
  expect(await screen.findByText('<b>Hello</b>')).toBeTruthy(); expect(text).toHaveBeenCalledWith('1')
  text.mockResolvedValue({ text: null }); details.open = false; fireEvent(details, new Event('toggle')); details.open = true; fireEvent(details, new Event('toggle'))
  expect(await screen.findByText('It is not kept any more.')).toBeTruthy()
})

it('filters, goes on, and never shows a late answer to an earlier filter', async () => {
  vi.mocked(api.sent).mockResolvedValue(page([entry('9')], 9)); view(); await waitFor(() => expect(items()).toHaveLength(1))
  expect(vi.mocked(api.sent).mock.calls[0]![0]).toEqual({ since: expect.any(String) })
  vi.mocked(api.sent).mockResolvedValue(page([entry('3')])); fireEvent.click(screen.getByRole('button', { name: 'Show more' })); await waitFor(() => expect(items()).toHaveLength(2))
  expect(vi.mocked(api.sent).mock.lastCall![1]).toBe(9); expect(screen.queryByRole('button', { name: 'Show more' })).toBeNull()

  let late!: (value: ReturnType<typeof page>) => void
  vi.mocked(api.sent).mockReturnValueOnce(new Promise(done => { late = done })); fireEvent.change(screen.getByRole('combobox', { name: 'What for' }), { target: { value: 'tool' } })
  vi.mocked(api.sent).mockResolvedValue(page([])); fireEvent.click(screen.getByRole('checkbox')); fireEvent.change(screen.getByRole('combobox', { name: 'Since when' }), { target: { value: '0' } }); fireEvent.change(screen.getByRole('combobox', { name: 'Model or tool' }), { target: { value: 'claude' } })
  expect(await screen.findByText('Nothing here.')).toBeTruthy(); expect(vi.mocked(api.sent).mock.lastCall![0]).toEqual({ usedFor: 'tool', name: 'claude', left: true })
  await act(async () => late(page([entry('5')]))); expect(items()).toHaveLength(0)
  // An empty filter is not an empty list.
  expect((screen.getByRole('button', { name: 'Delete the list' }) as HTMLButtonElement).disabled).toBe(false)
})

it('exports all of it, and deletes only after a yes', async () => {
  const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {}), made = vi.fn(() => 'blob:x')
  Object.assign(URL, { createObjectURL: made, revokeObjectURL: vi.fn() })
  const exported = vi.spyOn(api, 'exportSent').mockResolvedValue({ content: 'at\r\n' }), gone = vi.spyOn(api, 'deleteSent').mockResolvedValue({ removed: 2 })
  view(); await waitFor(() => expect(items()).toHaveLength(2))
  fireEvent.click(screen.getByRole('button', { name: 'Export as CSV' })); await waitFor(() => expect(click).toHaveBeenCalled()); expect(exported).toHaveBeenCalledWith('csv', { since: expect.any(String) })
  expect(document.body.textContent).toContain('An export has all that these filters find, also what is not shown yet.')
  fireEvent.click(screen.getByRole('button', { name: 'Delete the list' })); expect(gone).not.toHaveBeenCalled()
  vi.mocked(api.sent).mockResolvedValue({ entries: [], names: [] })
  fireEvent.click(within(screen.getByRole('group', { name: 'Delete the list' })).getByRole('button', { name: 'Delete' }))
  expect(await screen.findByText('Nothing here.')).toBeTruthy(); expect(gone).toHaveBeenCalledOnce()
})

it('is opened from Settings, where the words are not kept unless the user says so', async () => {
  const settings = structuredClone(DEFAULT_SOLUM_SETTINGS), openSent = vi.fn()
  const patch = vi.spyOn(api, 'updateSettings').mockImplementation(async () => ({ settings: { ...settings, privacy: { ...settings.privacy, keepSentText: true } } }))
  render(<SettingsModal data={{ settings, models, memoryStatuses: [], jobs: [], capture: { supported: false, state: "off", permission: "unknown" } } as unknown as Bootstrap} initialTab="privacy" close={vi.fn()} onSettings={vi.fn()} openSent={openSent}/>)
  const keep = screen.getByRole('switch', { name: 'Keep the exact words, too' }); expect(keep.getAttribute('aria-checked')).toBe('false')
  fireEvent.click(keep); await waitFor(() => expect(patch).toHaveBeenCalledWith({ privacy: { keepSentText: true } }))
  fireEvent.click(screen.getByRole('button', { name: 'Open the list' })); expect(openSent).toHaveBeenCalled()
})

it('says what private mode has taken out of a request, by kind and number', async () => {
  vi.mocked(api.sent).mockResolvedValue(page([entry('4', { parts: [{ kind: 'message' }, { kind: 'hidden', count: 3, kinds: { email: 1, person: 2 } }] }), entry('3', { parts: [{ kind: 'message' }, { kind: 'hidden', count: 0, kinds: {} }] })]))
  view(); await waitFor(() => expect(items()).toHaveLength(2)); expect(items()[0]!.textContent).toContain('Taken out by private mode (3): names 2 · email addresses 1')
})

it('shows a sent annotation crop by its numbers only, where it went and what it was for', async () => {
  vi.mocked(api.sent).mockResolvedValue(page([entry('8', { usedFor: 'annotation', name: 'claude-sonnet-4.5', place: { at: 'provider', name: 'Anthropic' }, parts: [{ kind: 'crop', includesImage: true, regionAreaRatio: 0.0156, destination: 'cloud' }], tokens: undefined, reason: undefined })]))
  view(); await waitFor(() => expect(items()).toHaveLength(1))
  const [crop] = items().map(({ textContent }) => textContent)
  for (const text of ['Capture of the screen', 'claude-sonnet-4.5', 'Left this computer: to Anthropic and its provider', '1,234 characters', 'Answered']) expect(crop).toContain(text)
  expect(crop).not.toContain('Capture of the screen (1)')
})

it('shows in the settings what private mode would send, without switching anything on', async () => {
  const settings = structuredClone(DEFAULT_SOLUM_SETTINGS), patch = vi.spyOn(api, 'updateSettings').mockImplementation(async change => ({ settings: { ...settings, privacy: { ...settings.privacy, ...change.privacy } } }))
  const tried = vi.spyOn(api, 'tryPrivateMode').mockResolvedValue({ text: 'Ask [PERSON_1]', counts: { person: 1 } })
  render(<SettingsModal data={{ settings, models, memoryStatuses: [], jobs: [], capture: { supported: false, state: "off", permission: "unknown" } } as unknown as Bootstrap} initialTab="privacy" close={vi.fn()} onSettings={vi.fn()}/>)
  expect(screen.getByRole('switch', { name: 'Private mode' }).getAttribute('aria-checked')).toBe('false'); screen.getByText(/Other names, street addresses and dates of birth it takes out where the words around them make it sure, .* It misses some, and does not recognize health or money matters\./)
  const box = screen.getByRole('textbox', { name: 'A text to try' }), show = screen.getByRole<HTMLButtonElement>('button', { name: 'Show what would be sent' }); expect(show.disabled).toBe(true)
  fireEvent.change(box, { target: { value: 'Ask Kim' } }); fireEvent.click(show); await screen.findByText('Ask [PERSON_1]'); expect(tried).toHaveBeenCalledExactlyOnceWith('Ask Kim'); expect(document.body.textContent).toContain('Taken out: names 1'); expect(patch).not.toHaveBeenCalled()
  // What is shown is always about the text above it.
  fireEvent.change(box, { target: { value: 'Ask' } }); expect(screen.queryByText('Ask [PERSON_1]')).toBeNull()
  tried.mockResolvedValueOnce({ text: 'Ask', counts: {} }); fireEvent.click(show); await screen.findByText(/Nothing in it was recognized/)
  fireEvent.change(screen.getByRole('textbox', { name: 'Names and words to take out: New entry' }), { target: { value: 'Kim' } }); fireEvent.keyDown(screen.getByRole('textbox', { name: 'Names and words to take out: New entry' }), { key: 'Enter' })
  await waitFor(() => expect(patch).toHaveBeenCalledWith({ privacy: { privateNames: ['Kim'] } })); fireEvent.click(screen.getByRole('switch', { name: 'Private mode' })); await waitFor(() => expect(patch).toHaveBeenLastCalledWith({ privacy: { privateMode: true } }))
})
