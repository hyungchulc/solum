// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_SOLUM_SETTINGS } from '../../../packages/core/src/settings/settings'
import { NO_AI_TEXTS } from '../../../packages/core/src/models/noAi'
import type { Bootstrap } from './api'
import { ChatAnswer } from './components/ChatAnswer'
import { HomeView } from './components/HomeView'
import { mockHome } from './homeTestFixture'
import { initializeI18n } from './i18n'

const OLD = 'No language model was used. Solum Local cannot choose search tools or reason over workspace sources. Select an available model to ask the assistant.'
const local = { id: 'solum-local', name: 'Solum Local', kind: 'local', available: true, note: '' } as Bootstrap['models'][number]
const claude = { id: 'claude', name: 'Claude', kind: 'cli', available: true, note: '' } as Bootstrap['models'][number]
afterEach(() => { cleanup(); vi.restoreAllMocks(); act(() => initializeI18n().setPreference('en')) })

function home(models: Bootstrap['models'], openSetup?: () => void) {
  const canonical = mockHome('key')
  render(<HomeView data={{ settings: DEFAULT_SOLUM_SETTINGS, workspaceKey: 'key', models, conversations: [], evaluatedDashboards: [], records: [] } as unknown as Bootstrap}
    refresh={async () => {}} visible picked="" defaultModel="solum-local" selectModel={() => {}} openSetup={openSetup}/>)
  return canonical
}
const composer = () => screen.getByRole('textbox') as HTMLTextAreaElement
const connect = () => screen.queryAllByRole('button', { name: 'Connect an AI' })
async function ask(canonical: ReturnType<typeof mockHome>, message: string, reply: string) {
  canonical.ask.mockImplementationOnce(async req => canonical.accept(req, { reply, modelUsed: 'solum-local', contextSnippets: [] } as never))
  await waitFor(() => expect(composer().disabled).toBe(false))
  fireEvent.change(composer(), { target: { value: message } })
  await waitFor(() => expect(screen.getByRole('button', { name: 'Send message' })).toHaveProperty('disabled', false))
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Send message' })) })
}

describe('Home without an AI', () => {
  it('says what is missing before the first question, with a button that connects one', async () => {
    const openSetup = vi.fn()
    home([local], openSetup)
    expect(await screen.findByText(NO_AI_TEXTS.none, { exact: false })).toBeTruthy()
    expect(connect()).toHaveLength(1)
    fireEvent.click(connect()[0])
    expect(openSetup).toHaveBeenCalledOnce()
  })

  it('says it once after a question, and puts the question back to be sent again', async () => {
    const openSetup = vi.fn(), canonical = home([local], openSetup)
    await ask(canonical, 'What is due on Friday?', NO_AI_TEXTS.none)
    expect(await screen.findByText(NO_AI_TEXTS.none)).toBeTruthy()
    expect(screen.getAllByText(NO_AI_TEXTS.none, { exact: false })).toHaveLength(1)
    expect(connect()).toHaveLength(1)
    expect(composer().value).toBe('')
    await act(async () => { fireEvent.click(connect()[0]) })
    expect(openSetup).toHaveBeenCalledOnce()
    expect(composer().value).toBe('What is due on Friday?')
  })

  it('keeps what was written meanwhile', async () => {
    const canonical = home([local], () => {})
    await ask(canonical, 'First', NO_AI_TEXTS.none)
    fireEvent.change(composer(), { target: { value: 'Second' } })
    await act(async () => { fireEvent.click(connect()[0]) })
    expect(composer().value).toBe('Second')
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
