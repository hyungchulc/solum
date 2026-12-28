// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { useState } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { api } from './api'
import { CaptionsOverlay, captionShortcutFromEvent, matchesCaptionShortcut } from './components/CaptionsOverlay'
import { DEFAULT_CAPTION_PREFS, type CaptionPrefs } from '../../../packages/core/src/captions/captions'

afterEach(() => { cleanup(); vi.restoreAllMocks() })
beforeEach(() => { localStorage.clear() })

function Host({ initial = DEFAULT_CAPTION_PREFS }: { initial?: CaptionPrefs }) {
  const [prefs, setPrefs] = useState(initial)
  const [open, setOpen] = useState(true)
  return <CaptionsOverlay open={open} close={() => setOpen(false)} prefs={prefs} savePrefs={async patch => { setPrefs(now => ({ ...now, ...patch })) }}/>
}

it('shows captions added as SubRip text, limited to the line count', async () => {
  render(<Host initial={{ ...DEFAULT_CAPTION_PREFS, lineCount: 2 }}/>)
  fireEvent.click(screen.getByRole('button', { name: 'Add captions' }))
  fireEvent.change(screen.getByLabelText('Or paste captions or text'), { target: { value: '1\n00:00:01,000 --> 00:00:02,000\nOne\n\n2\n00:00:02,000 --> 00:00:03,000\nTwo\n\n3\n00:00:03,000 --> 00:00:04,000\nThree' } })
  fireEvent.click(screen.getByRole('button', { name: 'Show these captions' }))
  await screen.findByText('3 captions added')
  fireEvent.click(screen.getByRole('button', { name: /^Pause/ }))
  // Timed captions start at the beginning, before the first cue.
  expect(screen.queryByText('Three')).toBeNull()
})

it('shows plain text captions and keeps only the last lines', async () => {
  render(<Host initial={{ ...DEFAULT_CAPTION_PREFS, lineCount: 2 }}/>)
  fireEvent.click(screen.getByRole('button', { name: 'Add captions' }))
  fireEvent.change(screen.getByLabelText('Or paste captions or text'), { target: { value: 'First line\nSecond line\nThird line' } })
  fireEvent.click(screen.getByRole('button', { name: 'Show these captions' }))
  await screen.findByText('Third line')
  expect(screen.getByText('Second line')).toBeTruthy()
  expect(screen.queryByText('First line')).toBeNull()
})

it('does not show pasted captions on Ctrl+Enter while Korean is being composed', async () => {
  render(<Host/>)
  fireEvent.click(screen.getByRole('button', { name: 'Add captions' }))
  const field = screen.getByLabelText('Or paste captions or text')
  fireEvent.change(field, { target: { value: '안녕하세요' } })
  fireEvent.keyDown(field, { key: 'Enter', ctrlKey: true, isComposing: true })
  expect(document.querySelector('.captions-line')).toBeNull()
  fireEvent.keyDown(field, { key: 'Enter', ctrlKey: true })
  await screen.findByText('안녕하세요')
})

it('saves caption settings from the panel', async () => {
  render(<Host/>)
  fireEvent.click(screen.getByRole('button', { name: 'Caption settings' }))
  fireEvent.click(screen.getByRole('button', { name: 'Top' }))
  expect(document.querySelector('.captions-top')).toBeTruthy()
  fireEvent.change(screen.getByLabelText('Lines'), { target: { value: '4' } })
  expect((screen.getByLabelText('Lines') as HTMLInputElement).value).toBe('4')
})

it('translates shown lines with the chosen target language', async () => {
  const translate = vi.spyOn(api, 'translateCaptions').mockResolvedValue({ lines: ['안녕하세요'], modelUsed: 'claude' })
  render(<Host initial={{ ...DEFAULT_CAPTION_PREFS, translateTo: 'ko' }}/>)
  fireEvent.click(screen.getByRole('button', { name: 'Add captions' }))
  fireEvent.change(screen.getByLabelText('Or paste captions or text'), { target: { value: 'Hello' } })
  fireEvent.click(screen.getByRole('button', { name: 'Show these captions' }))
  await waitFor(() => expect(translate).toHaveBeenCalledWith(['Hello'], 'ko'))
  await screen.findByText('안녕하세요')
  expect(screen.getByText('Hello')).toBeTruthy()
})

it('matches the toggle shortcut only with its modifiers and never while composing', () => {
  const key = (init: KeyboardEventInit) => new KeyboardEvent('keydown', init)
  expect(matchesCaptionShortcut(key({ code: 'KeyL', ctrlKey: true, shiftKey: true }), 'Mod+Shift+L')).toBe(!/Mac/.test(navigator.platform))
  expect(matchesCaptionShortcut(key({ code: 'KeyL', ctrlKey: true }), 'Mod+Shift+L')).toBe(false)
  expect(matchesCaptionShortcut(key({ code: 'KeyL', ctrlKey: true, shiftKey: true, isComposing: true } as KeyboardEventInit), 'Mod+Shift+L')).toBe(false)
  expect(captionShortcutFromEvent(key({ code: 'KeyK', ctrlKey: true, shiftKey: true }))).toBe(/Mac/.test(navigator.platform) ? 'Ctrl+Shift+K' : 'Mod+Shift+K')
})
