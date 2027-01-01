// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { DEFAULT_SOLUM_SETTINGS } from '../../../packages/core/src/settings/settings'
import { meaningAgreed, meaningConsent } from '../../../packages/core/src/memory/meaningOptions'
import type { Api, MeaningReply } from './api'
import { MeaningSearch } from './components/MeaningSearch'
import { initializeI18n } from './i18n'
import { WorkspaceApi } from './workspace'

const api = { meaning: vi.fn(), localModels: vi.fn(), getModel: vi.fn() }
const settings = (memory: Partial<typeof DEFAULT_SOLUM_SETTINGS.memory> = {}) => {
  const next = structuredClone(DEFAULT_SOLUM_SETTINGS); Object.assign(next.memory, memory); return next
}
const reply = (more: Partial<MeaningReply> = {}): MeaningReply => ({
  status: { model: '', state: 'off', ready: 0, total: 0, sent: 0, requests: 0, tokens: 0, costUsd: 0, running: false },
  choice: 'off', agreed: false, model: 'text-embedding-3-small', sources: ['pages', 'records'], consent: meaningConsent('text-embedding-3-small', ['pages', 'records']),
  estimate: { model: 'text-embedding-3-small', sources: ['pages', 'records'], items: 12, passages: 20, characters: 4000, tokens: 4000000, usd: 0.08, usdPerMillionTokens: 0.02, priceDate: '2026-12-30', already: 0 },
  key: { saved: true, ready: true, label: 'OpenAI API', vendor: 'OpenAI API' },
  budget: { limitUsd: 0, spentUsd: 0, usedUp: false }, ...more,
})
let save: ReturnType<typeof vi.fn>, changed: ReturnType<typeof vi.fn>
const show = (memory: Partial<typeof DEFAULT_SOLUM_SETTINGS.memory> = {}) => render(
  <WorkspaceApi value={api as unknown as Api}>
    <MeaningSearch settings={settings(memory)} save={save} busy={false} onData={changed}/>
  </WorkspaceApi>,
)
const click = (name: string | RegExp) => act(async () => { fireEvent.click(screen.getByRole('button', { name })) })

beforeEach(() => {
  act(() => initializeI18n().setPreference('en'))
  save = vi.fn().mockResolvedValue(true); changed = vi.fn().mockResolvedValue(undefined)
  api.meaning.mockResolvedValue(reply())
  api.localModels.mockResolvedValue({ local: { state: 'ready', models: [], downloads: [] }, downloads: [] })
  api.getModel.mockResolvedValue({ id: 'job' })
})
afterEach(() => { cleanup(); vi.clearAllMocks() })

it('offers one choice and turns on the Ollama model, getting a small one when there is none', async () => {
  show()
  expect(screen.getAllByRole('radio').map(button => button.textContent)).toEqual(['Off', 'On this computer', 'OpenAI'])
  expect(screen.getByRole<HTMLButtonElement>('radio', { name: 'Off' }).getAttribute('aria-checked')).toBe('true')
  await act(async () => { fireEvent.click(screen.getByRole('radio', { name: 'On this computer' })) })
  expect(save).toHaveBeenCalledWith({ memory: { openaiEmbedding: '', openaiEmbeddingAgreed: '', embeddingModel: 'bge-m3' } })
})

it('gets a small model in Ollama with one press when there is none', async () => {
  show({ embeddingModel: 'bge-m3' })
  api.localModels.mockResolvedValue({ local: { state: 'ready', endpoint: 'http://127.0.0.1:11434', generation: 'g1', models: [], downloads: [] }, downloads: [] })
  await click('Get a small one: bge-m3')
  expect(api.getModel).toHaveBeenCalledWith('bge-m3', undefined, { endpoint: 'http://127.0.0.1:11434', generation: 'g1', allowInitialPull: true })
})

it('shows what goes out and what it costs before anything is agreed, with captures not chosen from the start', async () => {
  api.meaning.mockResolvedValue(reply({ choice: 'openai', model: 'text-embedding-3-small' }))
  show({ openaiEmbedding: 'text-embedding-3-small' })
  expect(await screen.findByText(/Your memory pages, records and captures go to OpenAI once/)).toBeTruthy()
  const boxes = screen.getAllByRole<HTMLInputElement>('checkbox').map(box => [box.closest('label')!.textContent, box.checked])
  expect(boxes).toEqual([['Memory pages', true], ['Records', true], ['Captures', false]])
  // The estimate arrives with the answer of the daemon; its own status says so until then.
  const estimate = await screen.findByTestId('meaning-estimate')
  expect(estimate.textContent).toContain('about 4,000,000 tokens, about $0.08')
  expect(estimate.textContent).toContain('$0.02 per million tokens, as of Dec 30, 2026')
  expect(estimate.textContent).toContain('monthly budget')
  // Captures can be chosen; the agreement is then another one.
  await act(async () => { fireEvent.click(screen.getByRole<HTMLInputElement>('checkbox', { name: 'Captures' })) })
  expect(save).toHaveBeenCalledWith({ memory: { openaiEmbeddingSources: ['pages', 'records', 'captures'] } })
  // The agreement is exactly the model and the places shown.
  await click('Agree and turn on')
  expect(save).toHaveBeenLastCalledWith({ memory: { openaiEmbeddingAgreed: meaningConsent('text-embedding-3-small', ['pages', 'records']) } })
  expect(changed).toHaveBeenCalled()
})

it('asks for a stored OpenAI key before it can be turned on, and shows how far the index is after', async () => {
  api.meaning.mockResolvedValue(reply({ choice: 'openai', key: { saved: false, ready: false, vendor: 'OpenAI API' } }))
  const { unmount } = show({ openaiEmbedding: 'text-embedding-3-small' })
  expect(await screen.findByText('Add an OpenAI API key under Models in the settings first. Nothing goes out without it.')).toBeTruthy()
  expect(screen.queryByRole('button', { name: 'Agree and turn on' })).toBeNull()
  unmount()

  const agreed = meaningConsent('text-embedding-3-small', ['pages', 'records'])
  expect(meaningAgreed(settings({ openaiEmbedding: 'text-embedding-3-small', openaiEmbeddingAgreed: agreed }))).toBe(true)
  api.meaning.mockResolvedValue(reply({
    choice: 'openai', agreed: true, model: 'text-embedding-3-small',
    status: { model: 'openai-api/text-embedding-3-small', state: 'building', ready: 12, total: 40, sent: 12, requests: 2, tokens: 5000, costUsd: 0.0001, running: true, searchModel: 'openai/text-embedding-3-large' },
  }))
  show({ openaiEmbedding: 'text-embedding-3-small', openaiEmbeddingAgreed: agreed })
  expect(await screen.findByText('Preparing the index: 12 of 40 texts.')).toBeTruthy()
  expect(screen.getByText('Until the new index is complete, the earlier one answers searches.')).toBeTruthy()
})
