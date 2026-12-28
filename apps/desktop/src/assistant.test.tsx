// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { useState } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { api } from './api'
import { assistantShortcutFromEvent, matchesAssistantShortcut, MeetingAssistant } from './components/MeetingAssistant'
import { DEFAULT_ASSISTANT_PREFS, type AssistantPrefs } from '../../../packages/core/src/assistant/meetingAssistant'

afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.useRealTimers() })
beforeEach(() => { localStorage.clear() })

function Host({ initial = DEFAULT_ASSISTANT_PREFS }: { initial?: AssistantPrefs }) {
  const [prefs, setPrefs] = useState(initial)
  const [open, setOpen] = useState(true)
  return <MeetingAssistant open={open} close={() => setOpen(false)} prefs={prefs} savePrefs={async patch => { setPrefs(now => ({ ...now, ...patch })) }}/>
}

function addLines(text: string) {
  fireEvent.change(screen.getByLabelText('Add transcript lines'), { target: { value: text } })
  fireEvent.click(screen.getByRole('button', { name: 'Add lines' }))
}

const reply = (answer: string, answeredIds: string[], withheldIds: string[] = []) => ({ answer, answeredIds, withheldIds, modelUsed: 'claude', onDevice: false })

it('answers the latest turn on request and marks its lines answered', async () => {
  const answer = vi.spyOn(api, 'answerMeetingTurn').mockResolvedValue(reply('About 20 million won.', ['l2']))
  render(<Host initial={{ ...DEFAULT_ASSISTANT_PREFS, autoAnswer: false }}/>)
  addLines('Mina: Shall we start?\nJoon: What is the budget?')
  fireEvent.click(screen.getByRole('button', { name: 'Answer latest turn' }))
  await screen.findByText('About 20 million won.')
  expect(answer).toHaveBeenCalledWith(expect.objectContaining({ answeredIds: [], lines: [{ id: 'l1', text: 'Mina: Shall we start?' }, { id: 'l2', text: 'Joon: What is the budget?' }] }))
  expect(screen.getAllByText('Answered')).toHaveLength(1)
  expect((screen.getByRole('button', { name: 'Answer latest turn' }) as HTMLButtonElement).disabled).toBe(true)
})

it('leaves answered lines out of the next request', async () => {
  const answer = vi.spyOn(api, 'answerMeetingTurn')
    .mockResolvedValueOnce(reply('First answer.', ['l1']))
    .mockResolvedValueOnce(reply('Second answer.', ['l2']))
  render(<Host initial={{ ...DEFAULT_ASSISTANT_PREFS, autoAnswer: false }}/>)
  addLines('Joon: First question?')
  fireEvent.click(screen.getByRole('button', { name: 'Answer latest turn' }))
  await screen.findByText('First answer.')
  addLines('Mina: Second question?')
  fireEvent.click(screen.getByRole('button', { name: 'Answer latest turn' }))
  await screen.findByText('Second answer.')
  expect(answer).toHaveBeenLastCalledWith(expect.objectContaining({ answeredIds: ['l1'], earlierAnswers: ['First answer.'] }))
})

it('answers by itself after the silence pause', async () => {
  vi.useFakeTimers()
  const answer = vi.spyOn(api, 'answerMeetingTurn').mockResolvedValue(reply('Auto answer.', ['l1']))
  render(<Host initial={{ ...DEFAULT_ASSISTANT_PREFS, silencePauseMs: 2500 }}/>)
  addLines('Joon: When do we ship?')
  await act(async () => { vi.advanceTimersByTime(2000) })
  expect(answer).not.toHaveBeenCalled()
  await act(async () => { vi.advanceTimersByTime(600) })
  expect(answer).toHaveBeenCalledTimes(1)
  vi.useRealTimers()
  await screen.findByText('Auto answer.')
})

it('does not add lines on Ctrl+Enter while Korean is being composed', () => {
  render(<Host initial={{ ...DEFAULT_ASSISTANT_PREFS, autoAnswer: false }}/>)
  const field = screen.getByLabelText('Add transcript lines')
  fireEvent.change(field, { target: { value: '민수: 안녕하세요' } })
  fireEvent.keyDown(field, { key: 'Enter', ctrlKey: true, isComposing: true })
  expect(document.querySelector('.assistant-line')).toBeNull()
  fireEvent.keyDown(field, { key: 'Enter', ctrlKey: true })
  expect(screen.getByText('민수: 안녕하세요')).toBeTruthy()
})

it('shows lines the privacy rules left out', async () => {
  vi.spyOn(api, 'answerMeetingTurn').mockResolvedValue(reply('Fine.', ['l3'], ['l2']))
  render(<Host initial={{ ...DEFAULT_ASSISTANT_PREFS, autoAnswer: false }}/>)
  addLines('Mina: Hi\nYour code is 1234\nJoon: Ready?')
  fireEvent.click(screen.getByRole('button', { name: 'Answer latest turn' }))
  await screen.findByText('Fine.')
  expect(screen.getByText('Left out by privacy rules')).toBeTruthy()
})

it('saves the silence pause and keeping answers on this computer', async () => {
  render(<Host/>)
  fireEvent.click(screen.getByRole('button', { name: 'Assistant settings' }))
  const pause = screen.getByLabelText('Silence pause (seconds)')
  fireEvent.change(pause, { target: { value: '4' } })
  fireEvent.blur(pause)
  await waitFor(() => expect((screen.getByLabelText('Silence pause (seconds)') as HTMLInputElement).value).toBe('4'))
  fireEvent.click(screen.getByLabelText('Keep answers on this computer'))
  expect((screen.getByLabelText('Keep answers on this computer') as HTMLInputElement).checked).toBe(true)
})

it('matches the toggle shortcut only with its modifiers and never while composing', () => {
  const key = (init: KeyboardEventInit) => new KeyboardEvent('keydown', init)
  expect(matchesAssistantShortcut(key({ code: 'KeyA', ctrlKey: true, shiftKey: true }), 'Mod+Shift+A')).toBe(!/Mac/.test(navigator.platform))
  expect(matchesAssistantShortcut(key({ code: 'KeyA', ctrlKey: true }), 'Mod+Shift+A')).toBe(false)
  expect(matchesAssistantShortcut(key({ code: 'KeyA', ctrlKey: true, shiftKey: true, isComposing: true } as KeyboardEventInit), 'Mod+Shift+A')).toBe(false)
  expect(assistantShortcutFromEvent(key({ code: 'KeyK', ctrlKey: true, shiftKey: true }))).toBe(/Mac/.test(navigator.platform) ? 'Ctrl+Shift+K' : 'Mod+Shift+K')
})
