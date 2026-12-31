// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { useState } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { api, type Bootstrap, type Rated, type RatedAnswer, type SavedEvalCase } from './api'
import { AnswerRating } from './components/AnswerRating'
import { RatedAnswers } from './components/RatedAnswers'
import { SavedCases } from './components/SavedCases'
import { refreshManagedDaemon, resetManagedDaemon } from './daemonConnection'
import { initializeI18n } from './i18n'
const invoke = vi.hoisted(() => vi.fn())
vi.mock('@tauri-apps/api/core', () => ({ invoke }))

const models = [
  { id: 'solum-local', name: 'Solum Local', kind: 'builtin', available: true }, { id: 'claude', name: 'Claude', kind: 'cli', available: true }, { id: 'grok', name: 'Grok', kind: 'cli', available: false },
  { id: 'ollama/a', name: 'a (Ollama)', kind: 'local', available: true }, { id: 'auto', name: 'Auto', kind: 'builtin', available: true },
] as Bootstrap['models']
beforeEach(() => {
  HTMLDialogElement.prototype.showModal = function () { this.open = true }
  HTMLDialogElement.prototype.close = function () { this.open = false }
  localStorage.clear(); act(() => initializeI18n().setPreference('en'))
})
afterEach(() => { cleanup(); vi.restoreAllMocks() })

function Under({ onDevice = false, pages = ['03-mtm/heron.md'] }: { onDevice?: boolean; pages?: string[] }) {
  const [rated, setRated] = useState<Rated>()
  return <AnswerRating chat="c" turn={7} rated={rated} question="When does it fly?" pages={pages} onDevice={onDevice} models={models} changed={setRated}/>
}
const press = async (name: string | RegExp) => act(async () => { fireEvent.click(screen.getByRole('button', { name })) })

it('rates an answer, takes a reason only for a bad one, and takes the rating back', async () => {
  const rate = vi.spyOn(api, 'rateAnswer').mockImplementation(async (_chat, _turn, rating, reason) => ({ rated: { id: 'r', rating, ...(reason && { reason }) } })), unrate = vi.spyOn(api, 'unrateAnswer').mockResolvedValue({ removed: true })
  render(<Under/>)
  expect(screen.queryByRole('button', { name: 'Test this again later…' })).toBeNull()
  await press('Good answer')
  expect(screen.getByRole('button', { name: 'Good answer' }).getAttribute('aria-pressed')).toBe('true')
  expect(screen.queryByRole('button', { name: 'It is wrong' })).toBeNull()
  await press('Bad answer'); await press('It is wrong')
  expect(rate.mock.calls).toEqual([['c', 7, 'up', undefined], ['c', 7, 'down', undefined], ['c', 7, 'down', 'wrong']])
  expect(screen.getByRole('button', { name: /It is wrong/ }).getAttribute('aria-pressed')).toBe('true')
  await press('Bad answer')
  expect(unrate).toHaveBeenCalledExactlyOnceWith('c', 7)
  expect(screen.getByRole('button', { name: 'Bad answer' }).getAttribute('aria-pressed')).toBe('false')
  rate.mockRejectedValueOnce(new Error('The turn is gone'))
  await press('Good answer')
  expect(screen.getByRole('alert').textContent).toContain('The turn is gone')
})

it('saves a case that says who would get it, for the model that answered unless the user picks another', async () => {
  vi.spyOn(api, 'rateAnswer').mockResolvedValue({ rated: { id: 'r', rating: 'down' } })
  const add = vi.spyOn(api, 'addEvalCase').mockResolvedValue({ case: {} as SavedEvalCase }), sources = vi.spyOn(api, 'answerSources').mockResolvedValue({ model: 'claude', records: { trip: 'Trip to Oslo' } })
  render(<Under/>)
  await press('Bad answer'); await press('Test this again later…')
  const form = within(screen.getByRole('form'))
  expect(sources).toHaveBeenCalledExactlyOnceWith('r')
  // Solum Local cannot answer as Home does.
  expect([...form.getByLabelText<HTMLSelectElement>('Who answers').options].map(({ value }) => value)).toEqual(['claude', 'ollama/a'])
  expect(form.getByLabelText<HTMLSelectElement>('Who answers').value).toBe('claude')
  expect(form.getByText(/Each run asks Claude as on Home, without saving a chat/)).toBeTruthy()
  fireEvent.change(form.getByLabelText('Who answers'), { target: { value: 'ollama/a' } })
  expect(form.getByText(/Nothing leaves this computer when it runs/)).toBeTruthy()
  fireEvent.change(form.getByLabelText('Who answers'), { target: { value: 'claude' } })
  fireEvent.click(form.getByLabelText('It says this'))
  expect(form.getByRole<HTMLButtonElement>('button', { name: 'Save' }).disabled).toBe(true)
  fireEvent.change(form.getByLabelText('The right answer'), { target: { value: ' On Friday ' } })
  await act(async () => { fireEvent.click(form.getByRole('button', { name: 'Save' })) })
  expect(add).toHaveBeenCalledExactlyOnceWith('r', { question: 'When does it fly?', runWith: 'claude', expectation: { kind: 'expected-answer', text: 'On Friday' } })
  expect(screen.getByRole('status').textContent).toContain('Saved.')
})

it('lets a case go by a record like by a page, and names it by its title', async () => {
  vi.spyOn(api, 'rateAnswer').mockResolvedValue({ rated: { id: 'r', rating: 'down' } })
  vi.spyOn(api, 'answerSources').mockResolvedValue({ model: 'gone', records: { trip: 'Trip to Oslo' } })
  const add = vi.spyOn(api, 'addEvalCase').mockResolvedValue({ case: {} as SavedEvalCase })
  render(<Under/>)
  await press('Bad answer'); await press('Test this again later…')
  fireEvent.click(screen.getByLabelText('03-mtm/heron.md')); expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Save' }).disabled).toBe(true)
  fireEvent.click(screen.getByLabelText('Trip to Oslo'))
  await press('Save')
  expect(add).toHaveBeenCalledExactlyOnceWith('r', { question: 'When does it fly?', runWith: 'claude', expectation: { kind: 'cites', recordIds: ['trip'], pageIds: [] } })
  cleanup()
  vi.spyOn(api, 'evalCases').mockResolvedValue({ records: { trip: 'Trip to Oslo' }, cases: [{ version: 1, id: 'k', createdAt: '', updatedAt: '', revision: 1, question: 'Where to?', cited: { recordIds: ['trip'], pageIds: [] }, model: 'claude',
    expectation: { kind: 'cites', recordIds: ['trip', 'lost'], pageIds: [] }, source: { feedbackId: 'r', conversationId: 'c', turnId: 7, rating: 'down' }, runWith: 'claude', onDevice: false, results: [] }] })
  render(<SavedCases models={models}/>)
  expect(await screen.findByText(/It cites these sources: Trip to Oslo, A record that is gone/)).toBeTruthy()
})

it('offers no pages where none are known, and only this computer for a question that was for it', async () => {
  vi.spyOn(api, 'rateAnswer').mockResolvedValue({ rated: { id: 'r', rating: 'up' } })
  vi.spyOn(api, 'answerSources').mockResolvedValue({ model: 'claude', records: {} })
  render(<Under onDevice pages={[]}/>)
  await press('Good answer'); await press('Test this again later…')
  const form = within(screen.getByRole('form'))
  expect(form.queryByLabelText('It cites these sources')).toBeNull()
  expect([...form.getByLabelText<HTMLSelectElement>('Who answers').options].map(({ value }) => value)).toEqual(['ollama/a'])
  expect(form.getByText(/for this computer only/)).toBeTruthy()
})

it('lists what was rated down with what it was made from, and saves the file only on a press', async () => {
  const answer: RatedAnswer = { id: 'r', conversationId: 'c', turnId: 7, rating: 'down', reason: 'wrong', model: 'claude', createdAt: '2026-12-29T01:00:00Z', updatedAt: '2026-12-29T01:00:00Z', chat: 'Birds', question: 'When does it fly?', answer: 'On **Monday**.', context: ['It flies on Friday.'], pages: ['03-mtm/heron.md'], onDevice: false }
  vi.spyOn(api, 'ratedAnswers').mockResolvedValue({ answers: [answer] })
  const file = vi.spyOn(api, 'exportRated').mockResolvedValue({ jsonl: '{}\n' }), open = vi.fn(), close = vi.fn(), names: string[] = []
  URL.createObjectURL = vi.fn(() => 'blob:x'); URL.revokeObjectURL = vi.fn()
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) { names.push(this.download) })
  render(<RatedAnswers models={models} open={open} close={close}/>)
  expect(await screen.findByText('When does it fly?')).toBeTruthy()
  expect(screen.getByText(/^Claude · .* · It is wrong$/)).toBeTruthy()
  expect(screen.getByText('It flies on Friday.')).toBeTruthy(); expect(screen.getByText('03-mtm/heron.md')).toBeTruthy()
  expect(file).not.toHaveBeenCalled()
  await press('Save as JSONL for other tools')
  expect(file).toHaveBeenCalledExactlyOnceWith(['r']); expect(names[0]).toMatch(/^solum-rated-answers-\d{4}-\d{2}-\d{2}\.jsonl$/)
  expect(await screen.findByText(`${names[0]} should be in your downloads now.`)).toBeTruthy()
  await press('Open the chat “Birds”')
  expect(open).toHaveBeenCalledExactlyOnceWith('c'); expect(close).toHaveBeenCalled()
})

it('opens the answers rated down from the saved cases, and in the packaged app leaves the file to its own command', async () => {
  vi.spyOn(api, 'evalCases').mockResolvedValue({ cases: [], records: {} })
  const list = vi.spyOn(api, 'ratedAnswers').mockResolvedValue({ answers: [{ id: 'r', conversationId: 'c', turnId: 7, rating: 'down', model: 'claude', createdAt: '2026-12-29T01:00:00Z', updatedAt: '2026-12-29T01:00:00Z', chat: 'Birds', question: 'When does it fly?', answer: 'On Monday.', context: [], pages: [], onDevice: false }] })
  vi.spyOn(api, 'exportRated').mockResolvedValue({ jsonl: '{}\n' })
  const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {}), native = vi.spyOn(api, 'saveDesktopFile')
  render(<SavedCases models={models}/>)
  expect(list).not.toHaveBeenCalled()
  await press('Answers rated down')
  expect(await screen.findByText('When does it fly?')).toBeTruthy()
  // There is one chat, and no other to open from here.
  expect(screen.queryByRole('button', { name: /^Open the chat/ })).toBeNull()
  vi.stubEnv('DEV', false); vi.stubGlobal('__TAURI_INTERNALS__', {})
  try {
    invoke.mockResolvedValue({ state: 'ready' }); await refreshManagedDaemon()
    // This press is not one of a person, so nothing is saved, and nothing says so.
    await press('Save as JSONL for other tools')
    expect(click).not.toHaveBeenCalled(); expect(native).not.toHaveBeenCalled()
    expect(screen.queryByText(/should be in your downloads/)).toBeNull()
  } finally { resetManagedDaemon(); vi.unstubAllGlobals(); vi.unstubAllEnvs() }
})

it('shows how each saved case went, in the language of the app, and changes and deletes one', async () => {
  const one: SavedEvalCase = {
    version: 1, id: 'k', createdAt: '', updatedAt: '', revision: 1, question: 'When does it fly?', cited: { recordIds: [], pageIds: ['03-mtm/heron.md'] }, model: 'claude', expectation: { kind: 'says-it-does-not-know' }, source: { feedbackId: 'r', conversationId: 'c', turnId: 7, rating: 'down' }, runWith: 'solum-local', onDevice: false,
    results: [{ at: '2026-12-29T01:00:00Z', outcome: 'error', model: 'claude', answer: "This month's budget of $5 is used up.", problem: { key: "This month's budget of ${limit} is used up.", params: { limit: 5 } } }, { at: '2026-12-28T01:00:00Z', outcome: 'pass', model: 'solum-local', answer: 'I do not know.' }],
  }
  const read = vi.spyOn(api, 'evalCases').mockResolvedValue({ cases: [one], records: { trip: 'Trip to Oslo' } })
  const change = vi.spyOn(api, 'changeEvalCase').mockImplementation(async (_id, made) => ({ case: { ...one, ...made, results: [] } as SavedEvalCase })), remove = vi.spyOn(api, 'deleteEvalCase').mockResolvedValue({ deleted: true })
  const view = render(<SavedCases models={models} latest="1"/>)
  expect(await screen.findByText('Results (2)')).toBeTruthy()
  expect(screen.getAllByText(/^No answer/)[0]).toBeTruthy()
  act(() => initializeI18n().setPreference('ko'))
  expect(screen.queryByText("This month's budget of $5 is used up.")).toBeNull()
  act(() => initializeI18n().setPreference('en'))
  view.rerender(<SavedCases models={models} latest="2"/>)
  await waitFor(() => expect(read).toHaveBeenCalledTimes(2))
  await press('Change When does it fly?')
  await act(async () => { fireEvent.click(screen.getByLabelText('It cites these sources')) })
  // It was saved for Solum Local before, which says no more than that it cannot.
  expect(screen.getByText(/Solum Local cannot answer as Home does/)).toBeTruthy()
  expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Save' }).disabled).toBe(true)
  fireEvent.change(screen.getByLabelText('Who answers'), { target: { value: 'claude' } })
  await press('Save')
  expect(change).toHaveBeenCalledExactlyOnceWith('k', { question: 'When does it fly?', runWith: 'claude', expectation: { kind: 'cites', recordIds: [], pageIds: ['03-mtm/heron.md'] } })
  expect(screen.getByText('Not run yet')).toBeTruthy()
  await press('Delete When does it fly?'); await press('Delete')
  expect(remove).toHaveBeenCalledExactlyOnceWith('k')
  expect(screen.queryByText('When does it fly?')).toBeNull()
})
