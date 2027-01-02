// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_SOLUM_SETTINGS } from '../../../packages/core/src/settings/settings'
import { NO_AI_TEXTS } from '../../../packages/core/src/models/noAi'
import type { Bootstrap } from './api'
import { ChatAnswer } from './components/ChatAnswer'
import { HomeView } from './components/HomeView'
import { homeConversationFixture, homeTurnFixture, mockHome, type HomeSnapshot } from './homeTestFixture'
import { initializeI18n } from './i18n'

const OLD = 'No language model was used. Solum Local cannot choose search tools or reason over workspace sources. Select an available model to ask the assistant.'
const local = { id: 'solum-local', name: 'Solum Local', kind: 'local', available: true, note: '' } as Bootstrap['models'][number]
const claude = { id: 'claude', name: 'Claude', kind: 'cli', available: true, note: '' } as Bootstrap['models'][number]
afterEach(() => { cleanup(); vi.restoreAllMocks(); act(() => initializeI18n().setPreference('en')) })

/** `asked` is a question that nobody could answer. */
function home(models: Bootstrap['models'], openSetup?: () => void, asked?: string, state: Partial<HomeSnapshot> = {}, defaultModel = 'solum-local', openLocalModels?: () => void) {
  const canonical = mockHome('key', { ...state, ...(asked ? { conversation: homeConversationFixture(), turns: [homeTurnFixture(asked, { reply: NO_AI_TEXTS.none, modelUsed: 'solum-local' })] } : {}) })
  render(<HomeView data={{ settings: DEFAULT_SOLUM_SETTINGS, workspaceKey: 'key', models, conversations: [], evaluatedDashboards: [], records: [] } as unknown as Bootstrap}
    refresh={async () => {}} visible picked="" defaultModel={defaultModel} selectModel={() => {}} openSetup={openSetup} openLocalModels={openLocalModels}/>)
  return canonical
}
const connect = () => screen.queryAllByRole('button', { name: 'Connect an AI' })
describe('Home without an AI', () => {
  it('says what is missing before the first question, with a button that connects one', async () => {
    const openSetup = vi.fn()
    home([local], openSetup)
    expect(await screen.findByText(NO_AI_TEXTS.none, { exact: false })).toBeTruthy()
    expect(connect()).toHaveLength(1)
    fireEvent.click(connect()[0])
    expect(openSetup).toHaveBeenCalledOnce()
  })

  it('says it once after a question', async () => {
    const openSetup = vi.fn()
    home([local], openSetup, 'What is due on Friday?')
    expect(await screen.findByText(NO_AI_TEXTS.none)).toBeTruthy()
    expect(screen.getAllByText(NO_AI_TEXTS.none, { exact: false })).toHaveLength(1)
    expect(connect()).toHaveLength(1)
    fireEvent.click(connect()[0])
    expect(openSetup).toHaveBeenCalledOnce()
  })

  it('only opens Setup: what is written, its files, its model and its privacy stay, and nothing comes back from an old question', async () => {
    const draft = { value: 'Second', onDevice: true, attachmentIds: ['f1'], attachments: [], revision: 3, modelId: 'solum-local', effort: 'high' as const }
    const canonical = home([local], () => {}, 'A private question', { draft })
    await screen.findByText(NO_AI_TEXTS.none)
    await act(async () => { fireEvent.click(connect()[0]); await Promise.resolve() })
    expect(canonical.save).not.toHaveBeenCalled(); expect(canonical.ask).not.toHaveBeenCalled()
    expect(canonical.read().draft).toEqual(draft)
    expect((screen.getByRole('textbox') as HTMLTextAreaElement).value).toBe('Second')
  })

  it('offers it too when Quota has nobody to ask', async () => {
    home([local, { ...local, id: 'quota', name: 'Quota', kind: 'builtin', available: false }], () => {}, undefined, {}, 'quota')
    expect(await screen.findByText(NO_AI_TEXTS.none, { exact: false })).toBeTruthy(); expect(connect()).toHaveLength(1)
    expect(screen.getByRole('button', { name: 'Send message' })).toHaveProperty('disabled', true)
  })

  it('leads to the models of Ollama when the chosen one is of those and is not here, and for no other', async () => {
    const open = vi.fn(), link = () => screen.queryByRole('button', { name: 'Local models in Ollama' })
    const canonical = home([local, claude], () => {}, undefined, { draft: { value: 'Kept', onDevice: false, attachmentIds: [], attachments: [], revision: 1, modelId: 'ollama/gemma3:4b' } }, 'claude', open)
    expect(await screen.findByText(/This model is not available now/)).toBeTruthy()
    fireEvent.click(link()!)
    expect([open.mock.calls.length, canonical.save.mock.calls.length, (screen.getByRole('textbox') as HTMLTextAreaElement).value]).toEqual([1, 0, 'Kept'])
    cleanup(); home([local, claude], () => {}, undefined, {}, 'codex', open)
    expect(await screen.findByText(/model.* is not available now/)).toBeTruthy(); expect(link()).toBeNull()
    // Without any other AI too, beside the way to connect one.
    cleanup(); home([local], () => {}, undefined, {}, 'ollama/gemma3:4b', open)
    expect(await screen.findByText(NO_AI_TEXTS.none, { exact: false })).toBeTruthy(); expect([connect().length, !!link()]).toEqual([1, true])
  })

  it('tells apart that there is an AI, but Solum Local is chosen', async () => {
    home([local, claude], () => {})
    expect(await screen.findByText(NO_AI_TEXTS.picked, { exact: false })).toBeTruthy()
  })
})

describe('an answer without an AI', () => {
  const show = (reply: string, onConnect?: () => void, modelUsed = 'solum-local') => {
    cleanup()
    render(<ChatAnswer answer={{ reply, modelUsed, context: [] }} modelName={id => id} onConnect={onConnect}/>)
  }
  it('is shown with the new words where a chat holds the old ones, in each language', () => {
    for (const [language, text] of [['en', NO_AI_TEXTS.none], ['ko', '아직 연결된 AI가 없어요. AI를 연결하면 답할 수 있어요.'], ['ja', 'まだ AI が接続されていません。接続すると、質問に答えられます。']] as const) {
      act(() => initializeI18n().setPreference(language))
      for (const reply of [OLD, NO_AI_TEXTS.none]) { show(reply); expect(screen.getByText(text)).toBeTruthy() }
    }
  })
  it('has the button only for that answer, and only where Setup can be opened', () => {
    show(NO_AI_TEXTS.nobody, () => {}); expect(connect()).toHaveLength(1)
    show(NO_AI_TEXTS.none); expect(connect()).toHaveLength(0)
    show('From your workspace\n\n- Milk', () => {}); expect(connect()).toHaveLength(0)
    show(NO_AI_TEXTS.none, () => {}, 'claude'); expect(connect()).toHaveLength(0)
  })
})
