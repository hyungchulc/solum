// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest'
import {
  api, type Api, type ModelDefaultComparison, type ModelSuggestion, type ModelSuggestionStateView, type ModelSuggestionsAnswer,
  type ModelSuggestionSummaryAnswer, type ModelUpdateState,
} from './api'
import { ModelSuggestions } from './components/ModelSuggestions'
import { openedModels } from './openedModels'
import { WorkspaceApi } from './workspace'
import { DEFAULT_SOLUM_SETTINGS, mergeSettings } from '../../../packages/core/src/settings/settings'
import type { SettingsPatch } from '../../../packages/core/src/types'
import { initializeI18n } from './i18n'

const EMPTY_STATE: ModelUpdateState = { version: 1, decisions: {}, mutedProviders: [] }

const FINGERPRINT: Record<string, string> = {
  'ollama/qwen4:72b': '1111111111111111',
  'ollama/qwen5:32b': '2222222222222222',
  'ollama/qwen6:14b': '3333333333333333',
}

function makeSuggestion(modelId: string, more: Partial<ModelSuggestion> = {}): ModelSuggestion {
  const provider = more.provider ?? 'ollama'
  const fingerprint = more.fingerprint ?? FINGERPRINT[modelId] ?? 'aaaaaaaaaaaaaaaa'
  return {
    id: `model-update:${provider}:${modelId}:${fingerprint}`,
    provider,
    providerName: 'Ollama',
    providerKind: 'local',
    modelId,
    fingerprint,
    discoveredAt: '2026-12-30T03:00:00Z',
    facts: {
      name: null, version: null, contextLength: null, efforts: [], fast: null, learns: false, pricingNote: null, releasedAt: null,
      ...more.facts,
    },
    options: { reasoning: false, fast: false },
    autoSwitched: false,
    requiresConsent: false,
    consent: null,
    actions: ['use_default', 'use_role', 'try_in_chat', 'ignore', 'snooze', 'mute_provider'],
    comparison: { defaultModel: 'solum-local', comparison: null, unavailable: 'default-not-in-catalog' },
    ...more,
  }
}

type Comparison = NonNullable<ModelDefaultComparison['comparison']>
const compare = (more: Partial<Comparison> = {}): Comparison => ({
  fromModelId: 'ollama/qwen3:32b', toModelId: 'ollama/qwen4:72b',
  contextLength: { from: 8192, to: 262144, delta: 253952 },
  efforts: { from: [], to: [], added: [], removed: [] },
  fast: { from: null, to: null },
  learns: { from: false, to: false },
  pricingNote: { from: null, to: null },
  version: { from: null, to: null },
  ...more,
})

const summaryOf = (count: number, more: Partial<ModelSuggestionSummaryAnswer> = {}): ModelSuggestionSummaryAnswer => ({
  count, byProvider: count ? { ollama: count } : {}, requiresConsent: 0, baseline: false,
  checkedAt: '2026-12-30T03:00:00Z', enabled: true, mutedProviders: [], ...more,
})

const answerOf = (suggestions: ModelSuggestion[], more: Partial<ModelSuggestionsAnswer> = {}): ModelSuggestionsAnswer => ({
  suggestions, baseline: false, checkedAt: '2026-12-30T03:00:00Z', enabled: true, stored: true, mutedProviders: [], ...more,
})

const stateOf = (entries: ModelSuggestionStateView['entries'] = [], more: Partial<ModelSuggestionStateView> = {}): ModelSuggestionStateView => ({
  entries, mutedProviders: [], counts: { ignored: 0, dismissed: 0, snoozed: 0, expiredSnoozes: 0 }, ...more,
})

const entry = (modelId: string, status: ModelSuggestionStateView['entries'][number]['status'], more: Partial<ModelSuggestionStateView['entries'][number]> = {}): ModelSuggestionStateView['entries'][number] => ({
  provider: 'ollama', modelId, status, fingerprint: FINGERPRINT[modelId] ?? 'aaaaaaaaaaaaaaaa', updatedAt: '2026-12-30T03:10:00Z', expired: false, ...more,
})

let summary: ModelSuggestionSummaryAnswer, listAnswer: ModelSuggestionsAnswer, state: ModelSuggestionStateView
let summaryMock: MockInstance<typeof api.modelSuggestionsSummary>
let listMock: MockInstance<typeof api.modelSuggestions>

beforeEach(() => {
  summary = summaryOf(0)
  listAnswer = answerOf([])
  state = stateOf()
  summaryMock = vi.spyOn(api, 'modelSuggestionsSummary').mockImplementation(async () => summary)
  listMock = vi.spyOn(api, 'modelSuggestions').mockImplementation(async () => listAnswer)
  vi.spyOn(api, 'modelSuggestionState').mockImplementation(async () => state)
  vi.spyOn(api, 'ignoreModelSuggestion').mockResolvedValue({ state: EMPTY_STATE })
  vi.spyOn(api, 'dismissModelSuggestion').mockResolvedValue({ state: EMPTY_STATE })
  vi.spyOn(api, 'snoozeModelSuggestion').mockResolvedValue({ state: EMPTY_STATE })
  vi.spyOn(api, 'dismissAllModelSuggestions').mockResolvedValue({ dismissed: 0, state: EMPTY_STATE })
  vi.spyOn(api, 'unignoreModelSuggestion').mockResolvedValue({ reopened: true, state: EMPTY_STATE })
  vi.spyOn(api, 'muteModelNotices').mockResolvedValue({ state: { ...EMPTY_STATE, mutedProviders: ['ollama'] } })
  vi.spyOn(api, 'resumeModelNotices').mockResolvedValue({ state: EMPTY_STATE })
})

afterEach(() => { cleanup(); vi.restoreAllMocks(); act(() => initializeI18n().setPreference('en')) })

async function show(more: Parameters<typeof ModelSuggestions>[0] = {}) {
  const view = render(<ModelSuggestions pollMs={0} {...more} />)
  await act(async () => { await Promise.resolve() })
  return view
}

const button = (name: string) => screen.getByRole('button', { name }) as HTMLButtonElement
const press = async (name: string) => act(async () => { fireEvent.click(button(name)) })

async function openList(name: string) {
  await press(name)
  await waitFor(() => expect(listMock).toHaveBeenCalled())
  await act(async () => { await Promise.resolve() })
}

describe('new model suggestions (#527 desktop UI)', () => {
  it('shows the non-consuming summary as a badge and reads the suggestion list only when the user opens it', async () => {
    summary = summaryOf(2, { requiresConsent: 1 })
    await show()
    await waitFor(() => expect(screen.getByText('2 new')).toBeTruthy())
    expect(screen.getByLabelText('New model suggestions: 2')).toBeTruthy()
    expect(button('Review new models (2)')).toBeTruthy()
    // The badge poll is the non-consuming summary; nothing was checked for real yet.
    expect(summaryMock).toHaveBeenCalledTimes(1)
    expect(listMock).not.toHaveBeenCalled()

    listAnswer = answerOf([makeSuggestion('ollama/qwen4:72b'), makeSuggestion('ollama/qwen5:32b')])
    await openList('Review new models (2)')
    expect(listMock).toHaveBeenCalledTimes(1)
    expect(screen.getByRole('button', { name: 'Close' })).toBeTruthy()
    expect(screen.getByText('ollama/qwen4:72b')).toBeTruthy()
    expect(screen.getByText('ollama/qwen5:32b')).toBeTruthy()
    // Two waiting cards keep the count visible while they wait for a decision.
    expect(screen.getByLabelText('New model suggestions: 2')).toBeTruthy()
  })

  it('shows verified facts, what changed since the previous version, and the comparison with the current default', async () => {
    summary = summaryOf(2)
    const full = makeSuggestion('ollama/qwen4:72b', {
      facts: { name: 'Qwen 4 72B', version: 'v4', contextLength: 262144, efforts: ['low', 'high'], fast: true, learns: false, pricingNote: 'Free on this computer', releasedAt: '2026-12-29T00:00:00Z' },
      changedFields: [
        { field: 'version', from: 'v3', to: 'v4' },
        { field: 'contextLength', from: 8192, to: 262144 },
      ],
      comparison: {
        defaultModel: 'ollama/qwen3:32b',
        comparison: compare({
          efforts: { from: ['low'], to: ['low', 'high'], added: ['high'], removed: [] },
          fast: { from: null, to: true },
          pricingNote: { from: null, to: 'Free on this computer' },
        }),
      },
    })
    const sameDefault = makeSuggestion('ollama/qwen3:32b', {
      providerName: null,
      facts: { name: 'Qwen 3 32B', version: 'v3b', contextLength: 16384, efforts: [], fast: null, learns: false, pricingNote: null, releasedAt: null },
      changedFields: [{ field: 'contextLength', from: 8192, to: 16384 }],
      comparison: { defaultModel: 'ollama/qwen3:32b', comparison: null, unavailable: 'same-as-default' },
      requiresConsent: true,
      consent: 'learns-training',
    })
    listAnswer = answerOf([full, sameDefault])
    await show()
    await waitFor(() => expect(screen.getByText('2 new')).toBeTruthy())
    await openList('Review new models (2)')

    // Facts of the first suggestion.
    expect(screen.getByText('Qwen 4 72B')).toBeTruthy()
    expect(screen.getByText('Ollama')).toBeTruthy()
    expect(screen.getByText(/Context: 262,144 tokens.*Thinking: low, high.*Fast mode: Yes.*Version: v4.*Price: Free on this computer/)).toBeTruthy()
    // What changed from the version Solum saw before.
    expect(screen.getAllByText('What changed since Solum last saw this model').length).toBe(2)
    expect(screen.getByText('Version: v3 → v4')).toBeTruthy()
    expect(screen.getByText('Context length: 8,192 → 262,144')).toBeTruthy()
    // Verified comparison with the current manual default.
    expect(screen.getByText('Compared with your current default model (ollama/qwen3:32b)')).toBeTruthy()
    expect(screen.getByText('Context: 8,192 → 262,144 tokens (+253,952)')).toBeTruthy()
    expect(screen.getByText('Thinking levels added: high')).toBeTruthy()
    expect(screen.getByText('Fast mode: not stated → Yes')).toBeTruthy()
    expect(screen.getByText('Price: not stated → Free on this computer')).toBeTruthy()
    // The default model itself: nothing to compare with, but its change and consent are shown.
    expect(screen.getByText(/This is your current default model, so there is no other model to compare with/)).toBeTruthy()
    expect(screen.getByText('Context length: 8,192 → 16,384')).toBeTruthy()
    expect(screen.getByText('This model trains on what you send it. Solum asks for your agreement before any chat uses it.')).toBeTruthy()
    expect(screen.getByText('Asks for consent')).toBeTruthy()
  })

  it('explains why a comparison is unavailable instead of inventing one', async () => {
    summary = summaryOf(2)
    listAnswer = answerOf([
      makeSuggestion('ollama/qwen4:72b', { comparison: { defaultModel: 'quota', comparison: null, unavailable: 'not-manual' } }),
      makeSuggestion('ollama/qwen5:32b', { comparison: { defaultModel: 'claude/opus', comparison: null, unavailable: 'default-not-in-catalog' } }),
    ])
    await show()
    await waitFor(() => expect(screen.getByText('2 new')).toBeTruthy())
    await openList('Review new models (2)')
    expect(screen.getByText('With Quota, there is no single model to compare with.')).toBeTruthy()
    expect(screen.getByText(/Solum cannot verify the facts of your current default model \(claude\/opus\)/)).toBeTruthy()
    expect(screen.queryByText(/Compared with your current default model/)).toBeNull()
  })

  it('ignores, snoozes and dismisses one suggestion each and updates the list locally', async () => {
    summary = summaryOf(3)
    const one = makeSuggestion('ollama/qwen4:72b', { facts: { name: 'Qwen 4 72B', version: null, contextLength: null, efforts: [], fast: null, learns: false, pricingNote: null, releasedAt: null } })
    const two = makeSuggestion('ollama/qwen5:32b')
    const three = makeSuggestion('ollama/qwen6:14b')
    listAnswer = answerOf([one, two, three])
    const changed = vi.fn()
    await show({ onChanged: changed })
    await waitFor(() => expect(screen.getByText('3 new')).toBeTruthy())
    await openList('Review new models (3)')

    await press('Ignore ollama/qwen4:72b')
    expect(api.ignoreModelSuggestion).toHaveBeenCalledWith({ provider: 'ollama', modelId: 'ollama/qwen4:72b', fingerprint: '1111111111111111' })
    await waitFor(() => expect(screen.queryByText('Qwen 4 72B')).toBeNull())
    expect(screen.getByText('“Qwen 4 72B” is ignored. Solum will not ask about this version again.')).toBeTruthy()
    expect(screen.getByLabelText('New model suggestions: 2')).toBeTruthy()

    await press('Snooze ollama/qwen5:32b for 7 days')
    expect(api.snoozeModelSuggestion).toHaveBeenCalledWith({ provider: 'ollama', modelId: 'ollama/qwen5:32b', fingerprint: '2222222222222222' })
    await waitFor(() => expect(screen.queryByText('ollama/qwen5:32b')).toBeNull())
    expect(screen.getByText('“ollama/qwen5:32b” is snoozed. Solum will ask again in 7 days.')).toBeTruthy()
    expect(screen.getByLabelText('New model suggestions: 1')).toBeTruthy()

    await press('Dismiss ollama/qwen6:14b')
    expect(api.dismissModelSuggestion).toHaveBeenCalledWith({ provider: 'ollama', modelId: 'ollama/qwen6:14b', fingerprint: '3333333333333333' })
    await waitFor(() => expect(screen.getByText('No new models right now.')).toBeTruthy())
    expect(screen.getByText('“ollama/qwen6:14b” is dismissed. Solum will not ask about this version again.')).toBeTruthy()
    expect(screen.queryByLabelText(/New model suggestions/)).toBeNull()
    expect(changed).toHaveBeenCalledTimes(3)
  })

  it('dismisses every listed suggestion in one call and clears the badge', async () => {
    summary = summaryOf(2)
    listAnswer = answerOf([makeSuggestion('ollama/qwen4:72b'), makeSuggestion('ollama/qwen5:32b')])
    const changed = vi.fn()
    await show({ onChanged: changed })
    await waitFor(() => expect(screen.getByText('2 new')).toBeTruthy())
    await openList('Review new models (2)')
    vi.mocked(api.dismissAllModelSuggestions).mockResolvedValue({ dismissed: 2, state: EMPTY_STATE })

    await press('Dismiss all')
    expect(api.dismissAllModelSuggestions).toHaveBeenCalledWith([
      { provider: 'ollama', modelId: 'ollama/qwen4:72b', fingerprint: '1111111111111111' },
      { provider: 'ollama', modelId: 'ollama/qwen5:32b', fingerprint: '2222222222222222' },
    ])
    await waitFor(() => expect(screen.getByText('Dismissed 2.')).toBeTruthy())
    expect(screen.getByText('No new models right now.')).toBeTruthy()
    expect(screen.queryByText('ollama/qwen4:72b')).toBeNull()
    expect(screen.queryByLabelText(/New model suggestions/)).toBeNull()
    expect(changed).toHaveBeenCalledTimes(1)
    expect(button('Dismiss all').disabled).toBe(true)
  })

  it('shows the empty state, the baseline message and detection switched off', async () => {
    const view = await show()
    await waitFor(() => expect(screen.getByText('No new models right now.')).toBeTruthy())
    expect(button('Check for new models')).toBeTruthy()

    summary = summaryOf(0, { baseline: true })
    view.unmount()
    await show()
    await waitFor(() => expect(screen.getByText(/Solum recorded the models that are here now/)).toBeTruthy())

    summary = summaryOf(0, { enabled: false })
    cleanup()
    await show()
    await waitFor(() => expect(screen.getByText('Telling you about new models is switched off in Settings → Models.')).toBeTruthy())

    // The list itself reports detection off as well when it is opened.
    summary = summaryOf(1)
    listAnswer = answerOf([], { enabled: false })
    cleanup()
    await show()
    await waitFor(() => expect(screen.getByText('1 new')).toBeTruthy())
    await openList('Review new models (1)')
    expect(screen.getAllByText('Telling you about new models is switched off in Settings → Models.').length).toBeGreaterThan(0)
    expect(screen.queryByText('No new models right now.')).toBeNull()
  })

  it('reports a failed summary check with the daemon message and retries', async () => {
    summaryMock.mockRejectedValueOnce(new Error('solumd did not answer'))
    await show()
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('Could not check for new models. solumd did not answer'))
    expect(listMock).not.toHaveBeenCalled()

    summary = summaryOf(1)
    await press('Try again')
    await waitFor(() => expect(screen.getByText('1 new')).toBeTruthy())
    expect(screen.queryByRole('alert')).toBeNull()
    expect(listMock).not.toHaveBeenCalled()
  })

  it('reports a failed suggestion list without losing the open panel, and retries', async () => {
    summary = summaryOf(1)
    listMock.mockRejectedValueOnce(new Error('provider check failed'))
    await show()
    await waitFor(() => expect(screen.getByText('1 new')).toBeTruthy())
    await act(async () => { fireEvent.click(button('Review new models (1)')) })
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('Could not read the new models. provider check failed'))
    // Nothing was recorded, so the count is still there for the retry.
    expect(screen.getByLabelText('New model suggestions: 1')).toBeTruthy()

    listAnswer = answerOf([makeSuggestion('ollama/qwen4:72b')])
    await press('Try again')
    await waitFor(() => expect(screen.getByText('ollama/qwen4:72b')).toBeTruthy())
    expect(screen.queryByRole('alert')).toBeNull()
    expect(listMock).toHaveBeenCalledTimes(2)
  })

  it('keeps the card and shows the message when a decision call fails', async () => {
    summary = summaryOf(1)
    listAnswer = answerOf([makeSuggestion('ollama/qwen4:72b')])
    vi.mocked(api.ignoreModelSuggestion).mockRejectedValueOnce(new Error('another workspace is open'))
    const changed = vi.fn()
    await show({ onChanged: changed })
    await waitFor(() => expect(screen.getByText('1 new')).toBeTruthy())
    await openList('Review new models (1)')

    await press('Ignore ollama/qwen4:72b')
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('That action did not finish. another workspace is open'))
    expect(screen.getByText('ollama/qwen4:72b')).toBeTruthy()
    expect(screen.getByLabelText('New model suggestions: 1')).toBeTruthy()
    expect(changed).not.toHaveBeenCalled()
  })

  it('lists ignored, dismissed and snoozed models and shows one again through unignore', async () => {
    summary = summaryOf(0)
    state = stateOf([
      entry('ollama/qwen4:72b', 'ignored'),
      entry('ollama/qwen5:32b', 'snoozed', { snoozedUntil: '2027-01-06T00:00:00.000Z' }),
      entry('ollama/qwen6:14b', 'snoozed', { snoozedUntil: '2026-12-29T00:00:00.000Z', expired: true }),
    ], { mutedProviders: ['opencode'] })
    listAnswer = answerOf([], { mutedProviders: ['opencode'] })
    await show()
    await waitFor(() => expect(screen.getByText('No new models right now.')).toBeTruthy())
    await press('Check for new models')
    await waitFor(() => expect(screen.getByText('Already decided')).toBeTruthy())
    expect(screen.getByText('Ignored')).toBeTruthy()
    expect(screen.getAllByText(/Snoozed until/).length).toBe(1)
    expect(screen.getByText('Snooze ended — asks again on the next check')).toBeTruthy()
    expect(screen.getByText('Asking about new models from these providers is muted: opencode')).toBeTruthy()

    listAnswer = answerOf([makeSuggestion('ollama/qwen4:72b')])
    vi.mocked(api.modelSuggestionState).mockResolvedValue(stateOf([entry('ollama/qwen5:32b', 'snoozed', { snoozedUntil: '2027-01-06T00:00:00.000Z' })]))
    await press('Show ollama/qwen4:72b again')
    expect(api.unignoreModelSuggestion).toHaveBeenCalledWith({ provider: 'ollama', modelId: 'ollama/qwen4:72b' })
    await waitFor(() => expect(screen.getByText('“ollama/qwen4:72b” will be shown again.')).toBeTruthy())
    // Showing again asks right away, so the reopened suggestion is back in the list.
    await waitFor(() => expect(screen.getByText('ollama/qwen4:72b')).toBeTruthy())
    expect(listMock).toHaveBeenCalledTimes(2)
  })

  it('uses the authoritative pending list, hiding unavailable models and restoring them when eligible', async () => {
    summary = summaryOf(1)
    const one = makeSuggestion('ollama/qwen4:72b'), two = makeSuggestion('ollama/qwen5:32b')
    listMock.mockResolvedValueOnce(answerOf([one])).mockResolvedValueOnce(answerOf([])).mockResolvedValueOnce(answerOf([one, two]))
    await show()
    await openList('Review new models (1)')
    expect(screen.getByText('ollama/qwen4:72b')).toBeTruthy()
    await press('Check again')
    await waitFor(() => expect(screen.queryByText('ollama/qwen4:72b')).toBeNull())
    expect(screen.getByText('No new models right now.')).toBeTruthy()
    await press('Check again')
    await waitFor(() => expect(screen.getByText('ollama/qwen5:32b')).toBeTruthy())
    expect(screen.getByText('ollama/qwen4:72b')).toBeTruthy()
    expect(screen.getByLabelText('New model suggestions: 2')).toBeTruthy()
  })

  it('replaces an undecided card with the newer version of the same model instead of stacking fingerprints', async () => {
    summary = summaryOf(1)
    const older = makeSuggestion('ollama/qwen4:72b', {
      fingerprint: '1111111111111111',
      facts: { name: null, version: 'v3', contextLength: 8192, efforts: [], fast: null, learns: false, pricingNote: null, releasedAt: null },
    })
    const newer = makeSuggestion('ollama/qwen4:72b', {
      fingerprint: '9999999999999999',
      facts: { name: null, version: 'v4', contextLength: 32768, efforts: [], fast: null, learns: false, pricingNote: null, releasedAt: null },
      previousFingerprint: '1111111111111111',
      changedFields: [{ field: 'contextLength', from: 8192, to: 32768 }],
    })
    listMock.mockImplementationOnce(async () => answerOf([older])).mockImplementationOnce(async () => answerOf([newer]))
    await show()
    await waitFor(() => expect(screen.getByText('1 new')).toBeTruthy())
    await openList('Review new models (1)')
    expect(screen.getByText(/Version: v3/)).toBeTruthy()

    await press('Check again')
    await waitFor(() => expect(screen.getByText('Context length: 8,192 → 32,768')).toBeTruthy())
    // One current card for that model: the superseded version is gone and the count stays 1.
    expect(screen.getAllByText('ollama/qwen4:72b').length).toBe(1)
    expect(screen.queryByText(/Version: v3/)).toBeNull()
    expect(screen.getByText(/Version: v4/)).toBeTruthy()
    expect(screen.getByLabelText('New model suggestions: 1')).toBeTruthy()

    // Dismiss all names only the current version that the card actually shows.
    await press('Dismiss all')
    expect(api.dismissAllModelSuggestions).toHaveBeenCalledWith([
      { provider: 'ollama', modelId: 'ollama/qwen4:72b', fingerprint: '9999999999999999' },
    ])
  })

  it('drops every card, summary and decision from the previous workspace when the bound api changes', async () => {
    summary = summaryOf(1)
    listAnswer = answerOf([makeSuggestion('ollama/qwen4:72b')])
    const otherList = vi.fn(async () => answerOf([
      makeSuggestion('openai/gpt-6', { provider: 'openai', providerName: 'OpenAI', providerKind: 'api', fingerprint: 'bbbbbbbbbbbbbbbb' }),
    ]))
    const otherState = vi.fn(async () => stateOf())
    const otherApi: Api = {
      ...api,
      modelSuggestionsSummary: vi.fn(async () => summaryOf(0)),
      modelSuggestions: otherList,
      modelSuggestionState: otherState,
    }
    const view = render(<WorkspaceApi value={api}><ModelSuggestions pollMs={0} defaultOpen /></WorkspaceApi>)
    await waitFor(() => expect(screen.getByText('ollama/qwen4:72b')).toBeTruthy())
    expect(screen.getByLabelText('New model suggestions: 1')).toBeTruthy()

    view.rerender(<WorkspaceApi value={otherApi}><ModelSuggestions pollMs={0} defaultOpen /></WorkspaceApi>)
    await waitFor(() => expect(screen.getByText('openai/gpt-6')).toBeTruthy())
    expect(screen.queryByText('ollama/qwen4:72b')).toBeNull()
    expect(otherList).toHaveBeenCalledTimes(1)
    expect(screen.getByLabelText('New model suggestions: 1')).toBeTruthy()
  })

  it('does not apply a late action completion or failure to a different workspace', async () => {
    summary = summaryOf(1)
    const item = makeSuggestion('ollama/qwen4:72b')
    listAnswer = answerOf([item])
    let failOld!: (error: Error) => void
    vi.mocked(api.ignoreModelSuggestion).mockImplementationOnce(() => new Promise((_, reject) => { failOld = reject }))
    const otherApi: Api = { ...api, modelSuggestionsSummary: vi.fn(async () => summaryOf(1)),
      modelSuggestions: vi.fn(async () => answerOf([item])), modelSuggestionState: vi.fn(async () => stateOf()) }
    const changed = vi.fn()
    const view = render(<WorkspaceApi value={api}><ModelSuggestions pollMs={0} defaultOpen onChanged={changed}/></WorkspaceApi>)
    await screen.findByText('ollama/qwen4:72b')
    await press('Ignore ollama/qwen4:72b')
    view.rerender(<WorkspaceApi value={otherApi}><ModelSuggestions pollMs={0} defaultOpen onChanged={changed}/></WorkspaceApi>)
    await waitFor(() => expect(otherApi.modelSuggestions).toHaveBeenCalledTimes(1))
    await act(async()=>{failOld(new Error('old workspace failure'))})
    expect(screen.queryByText(/old workspace failure/)).toBeNull()
    expect(screen.getByText('ollama/qwen4:72b')).toBeTruthy()
    expect(button('Ignore ollama/qwen4:72b').disabled).toBe(false)
    expect(changed).not.toHaveBeenCalled()
  })

  it('lets a caller supply translated labels without editing the component', async () => {
    summary = summaryOf(1)
    listAnswer = answerOf([makeSuggestion('ollama/qwen4:72b')])
    await show({ labels: { title: '새 모델', review: '새 모델 {count}개 보기', badge: '새 모델 {count}개', badgeLabel: '새 모델 제안: {count}' } })
    await waitFor(() => expect(screen.getByText('새 모델 1개')).toBeTruthy())
    expect(screen.getByRole('heading', { name: /새 모델/ })).toBeTruthy()
    await openList('새 모델 1개 보기')
    expect(screen.getByRole('button', { name: 'Ignore ollama/qwen4:72b' })).toBeTruthy()
  })
})


describe('provider notice controls in the mounted model suggestions panel', () => {
  it('mutes only the reviewed provider and resumes future notices without changing models', async () => {
    const ollama = makeSuggestion('ollama/qwen4:72b')
    const claude = makeSuggestion('claude/next', {provider:'claude',providerName:'Claude'})
    summary = summaryOf(3)
    listAnswer = answerOf([ollama, makeSuggestion('ollama/qwen5:32b'), claude])
    await show(); await openList('Review new models (3)')
    expect(screen.getAllByRole('button',{name:'Mute new-model notices for ollama'})).toHaveLength(1)
    expect(screen.getByRole('button',{name:'Mute new-model notices for claude'})).toBeTruthy()
    listAnswer = answerOf([claude], {mutedProviders:['ollama']}); state=stateOf([], {mutedProviders:['ollama']})
    await press('Mute new-model notices for ollama')
    await waitFor(()=>expect(screen.getByRole('button',{name:'Resume new-model notices for ollama'})).toBeTruthy())
    expect(vi.mocked(api.muteModelNotices)).toHaveBeenCalledWith('ollama',expect.any(AbortSignal))
    expect(screen.queryByText('ollama/qwen4:72b')).toBeNull()
    expect(screen.getByText('claude/next')).toBeTruthy()
    expect(vi.mocked(api.ignoreModelSuggestion)).not.toHaveBeenCalled()
    listAnswer = answerOf([claude]); state=stateOf()
    await press('Resume new-model notices for ollama')
    await waitFor(()=>expect(screen.queryByRole('button',{name:'Resume new-model notices for ollama'})).toBeNull())
    expect(vi.mocked(api.resumeModelNotices)).toHaveBeenCalledWith('ollama',expect.any(AbortSignal))
    expect(screen.getByText('claude/next')).toBeTruthy()
  })
  it('does not borrow a stale provider mute completion into a new workspace', async () => {
    const card = makeSuggestion('ollama/qwen4:72b')
    listAnswer = answerOf([card]); summary=summaryOf(1)
    let finish!: (value: {state:ModelUpdateState})=>void
    vi.mocked(api.muteModelNotices).mockImplementationOnce(()=>new Promise(resolve=>{finish=resolve}))
    const next:Api={...api,modelSuggestions:vi.fn(async()=>answerOf([card])),modelSuggestionsSummary:vi.fn(async()=>summaryOf(1)),modelSuggestionState:vi.fn(async()=>stateOf())}
    const changed=vi.fn()
    const view=render(<WorkspaceApi value={api}><ModelSuggestions pollMs={0} defaultOpen onChanged={changed}/></WorkspaceApi>)
    await screen.findByRole('button',{name:'Mute new-model notices for ollama'})
    await press('Mute new-model notices for ollama')
    const signal=vi.mocked(api.muteModelNotices).mock.calls[0]![1]!
    view.rerender(<WorkspaceApi value={next}><ModelSuggestions pollMs={0} defaultOpen onChanged={changed}/></WorkspaceApi>)
    await waitFor(()=>expect(next.modelSuggestions).toHaveBeenCalledTimes(1))
    expect(signal.aborted).toBe(true)
    await act(async()=>finish({state:{...EMPTY_STATE,mutedProviders:['ollama']}}))
    expect(screen.getByText('ollama/qwen4:72b')).toBeTruthy()
    expect(screen.queryByRole('button',{name:'Resume new-model notices for ollama'})).toBeNull()
    expect(changed).not.toHaveBeenCalled()
  })
  it('does not display a successful decision when the daemon contradicts the reviewed provider', async () => {
    const card=makeSuggestion('ollama/qwen4:72b');listAnswer=answerOf([card]);summary=summaryOf(1)
    vi.mocked(api.muteModelNotices).mockResolvedValueOnce({state:{...EMPTY_STATE,mutedProviders:['claude']}})
    await show();await openList('Review new models (1)');await press('Mute new-model notices for ollama')
    await waitFor(()=>expect(screen.getByRole('alert')).toBeTruthy())
    expect(screen.queryByRole('button',{name:'Resume new-model notices for ollama'})).toBeNull()
    expect(button('Mute new-model notices for ollama').disabled).toBe(true)
  })
});

describe('Use it', () => {
  const codex = (modelId: string, fast: boolean | null = null) => makeSuggestion(modelId, { provider: 'codex', providerName: 'Codex', providerKind: 'cli', facts: { ...makeSuggestion(modelId).facts, name: modelId.slice(6).toUpperCase(), fast } })
  const names: Record<string, string> = { 'codex/gpt-5': 'GPT-5 (Codex)', 'codex/gpt-5/fast': 'GPT-5 (Codex) · Fast' }
  const settingsOf = (models: SettingsPatch['models']) => mergeSettings(DEFAULT_SOLUM_SETTINGS, { models })
  const pick = vi.fn((_: string, apply: () => void) => apply()), used = vi.fn()
  const show = (models: SettingsPatch['models']) => {
    const view = (of: SettingsPatch['models']) => <ModelSuggestions pollMs={0} defaultOpen use={{ settings: settingsOf(of).models, nameOf: id => names[id] ?? id, pick, used }}/>
    const { rerender } = render(view(models))
    return (of: SettingsPatch['models']) => rerender(view(of))
  }
  beforeEach(() => { act(() => initializeI18n().setPreference('en')); pick.mockClear(); used.mockClear() })
  afterEach(cleanup)

  it('says what would change, changes exactly that by one press, and compares with the new default afterwards', async () => {
    const card = codex('codex/gpt-6', true), after = settingsOf({ defaultProvider: 'codex/gpt-6/fast' })
    listAnswer = answerOf([card])
    const use = vi.spyOn(api, 'useModelSuggestion').mockResolvedValue({ settings: after })
    const again = show({ defaultProvider: 'codex/gpt-5/fast' })
    await screen.findByText('Default model: GPT-5 (Codex) · Fast → codex/gpt-6/fast')
    listAnswer = answerOf([])
    fireEvent.click(screen.getByRole('button', { name: /^Use codex\/gpt-6: / }))
    await waitFor(() => expect(used).toHaveBeenCalledExactlyOnceWith(after))
    expect(pick).toHaveBeenCalledExactlyOnceWith('codex/gpt-6/fast', expect.any(Function))
    expect(use).toHaveBeenCalledExactlyOnceWith({ provider: 'codex', modelId: 'codex/gpt-6', fingerprint: card.fingerprint }, { from: 'codex/gpt-5/fast', to: 'codex/gpt-6/fast', places: ['default'] })
    const calls = listMock.mock.calls.length
    again({ defaultProvider: 'codex/gpt-6/fast' })
    await waitFor(() => expect(listMock.mock.calls.length).toBe(calls + 1))
    expect(screen.getByText(/^“GPT-6” is used now\./)).toBeTruthy()
    expect(screen.queryByRole('button', { name: /^Use codex/ })).toBeNull()
  })

  it('has one press for each model that stands in a role, and none where nothing of the provider does', async () => {
    listAnswer = answerOf([codex('codex/gpt-6')])
    const again = show({ routingMode: 'quota', taskOverrides: { chat: 'codex/gpt-5', coding: 'codex/gpt-5', writing: 'codex/gpt-4' } })
    expect((await screen.findByRole('button', { name: 'Use codex/gpt-6: Other work, Coding: GPT-5 (Codex) → GPT-6' })).textContent).toBe('Use instead of GPT-5 (Codex)')
    expect(screen.getByRole('button', { name: 'Use codex/gpt-6: Writing: codex/gpt-4 → GPT-6' })).toBeTruthy()
    again({ routingMode: 'quota', taskOverrides: { chat: 'claude' } })
    expect(screen.getByText(/^With Quota, Solum chooses among the programs\./)).toBeTruthy()
    expect(screen.queryByRole('button', { name: /^Use codex/ })).toBeNull()
    again({ routingMode: 'quota', taskOverrides: { chat: 'codex/gpt-6' } })
    expect(screen.getByText('You use this model already.')).toBeTruthy()
  })

  it('names what it is when the default is of another provider, waits for the yes to its terms, and keeps the card when it is refused', async () => {
    listAnswer = answerOf([codex('codex/gpt-6')])
    const use = vi.spyOn(api, 'useModelSuggestion').mockRejectedValue(new Error('Your choice of models has changed since this was shown.'))
    let yes = () => {}
    pick.mockImplementationOnce((_, apply) => { yes = apply })
    show({ defaultProvider: 'claude' })
    const button = await screen.findByRole('button', { name: 'Use codex/gpt-6: Default model: claude → GPT-6' })
    expect(button.textContent).toBe('Use as default model')
    fireEvent.click(button)
    expect(use).not.toHaveBeenCalled()
    await act(async () => yes())
    expect(await screen.findByText(/Your choice of models has changed/)).toBeTruthy()
    expect(used).not.toHaveBeenCalled()
    expect(screen.getByText('GPT-6')).toBeTruthy()
  })

  it('opens by itself when the notice has led there', async () => {
    listAnswer = answerOf([codex('codex/gpt-6')])
    openedModels.set()
    render(<ModelSuggestions pollMs={0}/>)
    expect(await screen.findByText('GPT-6')).toBeTruthy()
    // Without the settings there is no such button.
    expect(screen.queryByRole('button', { name: /^Use / })).toBeNull()
  })
})
