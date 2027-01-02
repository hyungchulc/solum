// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Api, ToolCall } from './api'
import { AllowCall, homeDecision, type Decision } from './components/ChatTools'
import { initializeI18n } from './i18n'
import { WorkspaceApi } from './workspace'

const api = { pictureQuestion: vi.fn() }
const shown = (part: React.ReactNode) => act(async () => { render(<WorkspaceApi value={api as unknown as Api}>{part}</WorkspaceApi>) })
const click = (name: string | RegExp) => act(async () => { fireEvent.click(screen.getByRole('button', { name })) })
const text = () => document.body.textContent!

beforeEach(() => {
  act(() => initializeI18n().setPreference('en'))
  api.pictureQuestion.mockResolvedValue({ dataUrl: 'data:image/jpeg;base64,/9j/' })
})
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.resetAllMocks() })

describe('a picture of the marked part that would go to a model outside this computer', () => {
  const call = (to: NonNullable<ToolCall['picture']>['to'] = { kind: 'company', name: 'Ollama' }): ToolCall => ({
    id: 'p1', server: { id: 'solum', name: 'Solum' }, tool: 'picture_consent', readOnly: true, input: {},
    picture: { model: 'ollama/seer:1b', to, attachmentId: 'part-1', attachmentName: '2026-12-30 14.00 Browser.jpg' },
  })
  const decide = vi.fn<(decision: Decision) => void>()
  const ask = async (to?: NonNullable<ToolCall['picture']>['to']) => {
    await shown(<AllowCall call={call(to)} model="Seer (Ollama)" busy={false} decide={decide} />)
  }

  it('shows the picture, the model and the company that gets it, and each answer sends its own choice', async () => {
    await ask()
    expect(api.pictureQuestion).toHaveBeenCalledWith('p1', expect.anything())
    expect(screen.getByAltText('The part that you marked').getAttribute('src')).toBe('data:image/jpeg;base64,/9j/')
    expect(text()).toContain('Seer (Ollama) would get the picture of the part that you marked.')
    expect(text()).toContain('It goes to Ollama, a company outside this computer.')
    // Three short answers, and what each one does is said where the pointer rests. The other choices are in Settings.
    const answers = [['Only the text', 'text_only'], ['Always', 'always'], ['This time only', 'this_time']] as const
    expect(screen.getAllByRole('button').map(button => button.textContent)).toEqual(answers.map(([name]) => name))
    expect(screen.getByRole('button', { name: 'Always' }).title).toContain('A picture can show what Solum hides in the text, such as a password or a name.')
    for (const [name, choice] of answers) {
      await click(name)
      expect(homeDecision(call(), decide.mock.calls.at(-1)![0])).toEqual(['p1', true, undefined, { pictureChoice: choice }])
    }
  })

  it('shows the whole screen beside the marked part when both go out, and never passes over a missing whole screen (#954)', async () => {
    const both: ToolCall = {
      id: 'p2', server: { id: 'solum', name: 'Solum' }, tool: 'picture_consent', readOnly: true, input: {},
      picture: {
        model: 'ollama/seer:1b', to: { kind: 'company', name: 'Ollama' },
        attachmentId: 'part-1', attachmentName: '2026-12-30 14.00 Browser.jpg',
        wholeAttachmentId: 'whole-1', wholeAttachmentName: '2026-12-30 14.00 Browser (whole screen).jpg',
      },
    }
    api.pictureQuestion.mockResolvedValueOnce({ dataUrl: 'data:image/jpeg;base64,/9j/crop', wholeDataUrl: 'data:image/jpeg;base64,/9j/whole' })
    await shown(<AllowCall call={both} model="Seer (Ollama)" busy={false} decide={decide} />)
    expect(screen.getByAltText('The whole screen').getAttribute('src')).toBe('data:image/jpeg;base64,/9j/whole')
    expect(screen.getByAltText('The part that you marked').getAttribute('src')).toBe('data:image/jpeg;base64,/9j/crop')
    expect(text()).toContain('Seer (Ollama) would get the whole screen and the part that you marked.')
    expect(screen.getAllByRole('button')).toHaveLength(3)
    cleanup()
    // A whole screen that was promised but not given is said aloud, and only the part that is really there is shown.
    api.pictureQuestion.mockResolvedValueOnce({ dataUrl: 'data:image/jpeg;base64,/9j/crop' })
    await shown(<AllowCall call={both} model="Seer (Ollama)" busy={false} decide={decide} />)
    expect(await screen.findByRole('alert')).toBeTruthy()
    expect(text()).toContain('The picture of the whole screen cannot be used.')
    expect(screen.queryByAltText('The whole screen')).toBeNull()
    expect(screen.getByAltText('The part that you marked')).toBeTruthy()
  })

  it('names another computer, and says when it cannot tell where the model runs', async () => {
    await ask({ kind: 'computer', name: 'ollama.elsewhere.test' })
    expect(text()).toContain('It goes to the computer ollama.elsewhere.test, which is not this computer.')
    cleanup()
    await ask({ kind: 'unknown' })
    expect(text()).toContain('Solum cannot say where this model runs. It may be outside this computer.')
  })
})
