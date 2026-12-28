// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { DEFAULT_SOLUM_SETTINGS } from '../../../packages/core/src/settings/settings'
import type { Api, Bootstrap, SolumSettings } from './api'
import { nowPlaying } from './captions'
import { Captions } from './components/Captions'
import { initializeI18n } from './i18n'
import { speech, type SpeechState } from './speech'
import { WorkspaceApi } from './workspace'

const models = [{ id: 'auto', name: 'Auto', kind: 'builtin', available: true }, { id: 'claude', name: 'Claude', kind: 'cli', available: true }]
const api = { translateCaptions: vi.fn(async ({ lines }: { lines: string[] }, _signal: AbortSignal) => ({ translations: lines.map(line => line.toUpperCase()), modelUsed: 'claude' })) }
const save = vi.fn(async (_: Partial<SolumSettings['appearance']>) => {}), close = vi.fn()
const start = vi.spyOn(speech, 'start'), clear = vi.spyOn(speech, 'clear'), here = vi.spyOn(speech, 'staysHere')
let state: SpeechState, tell: () => void
const hear = (next: Partial<SpeechState>) => act(() => { state = { ...state, ...next }; tell() })
const show = async (look: Partial<SolumSettings['appearance']> = {}) => {
  const data = { workspaceKey: 'key', models, settings: { ...DEFAULT_SOLUM_SETTINGS, appearance: { ...DEFAULT_SOLUM_SETTINGS.appearance, ...look } } } as unknown as Bootstrap
  const page = render(<WorkspaceApi value={api as unknown as Api}><Captions data={data} defaultModel="claude" save={save} close={close}/></WorkspaceApi>)
  await act(async () => {})
  return page
}
const button = (name: string) => screen.getByRole('button', { name }) as HTMLButtonElement
const box = () => screen.getByRole('region', { name: 'Live captions' })
const shown = () => [...box().querySelectorAll('.captions-lines p')].map(line => line.textContent)
const said = (...texts: string[]) => texts.map((text, id) => ({ id, text, at: 0 }))

beforeEach(() => {
  act(() => initializeI18n().setPreference('en'))
  state = { step: 'off', lines: [], interim: '', local: true }
  vi.spyOn(speech, 'supported').mockReturnValue(true); vi.spyOn(speech, 'get').mockImplementation(() => state)
  vi.spyOn(speech, 'watch').mockImplementation(listener => { tell = listener; return () => {} })
  start.mockReturnValue(undefined); clear.mockReturnValue(undefined); here.mockResolvedValue(false)
})
afterEach(() => { cleanup(); act(() => nowPlaying.set(undefined)); vi.clearAllMocks() })

it('listens only after a yes when the sound may leave this computer, and asks again the next time', async () => {
  await show({ captionSpoken: 'ko-KR' })
  expect([button('Listen').disabled, here.mock.calls]).toEqual([true, [['ko-KR']]])
  fireEvent.click(screen.getByRole('checkbox', { name: /Send the sound away for this/ })); fireEvent.click(button('Listen'))
  expect(start).toHaveBeenCalledExactlyOnceWith('key', 'ko-KR', false)
  cleanup(); expect(clear).toHaveBeenCalled()
  await show(); expect([button('Listen').disabled, start.mock.calls.length]).toEqual([true, 1])
  cleanup(); here.mockResolvedValue(true); await show()
  screen.getByText('The speech is recognized on this computer.'); fireEvent.click(button('Listen'))
  expect(start).toHaveBeenLastCalledWith('key', 'en-US', true)
})

it('translates only after a press, on this computer unless one chooses otherwise, and stops when it is closed', async () => {
  const page = await show({ captionTarget: 'ko-KR' })
  hear({ step: 'listening', lines: said('one', 'two', 'three'), interim: 'fo' })
  expect([shown(), api.translateCaptions.mock.calls.length]).toEqual([['two', 'three', 'fo'], 0])
  screen.getByText('Only a model on this computer gets the captions.')
  fireEvent.click(screen.getByRole('checkbox', { name: 'Only on this computer' }))
  screen.getByText('Claude gets every caption while this is on. That can be many requests.')
  fireEvent.click(button('Translate'))
  await waitFor(() => expect(shown()).toEqual(['TWOtwo', 'THREEthree', 'fo']))
  expect(api.translateCaptions.mock.calls[0]![0]).toEqual({ lines: ['two', 'three'], to: 'ko-KR', modelId: 'claude', onDevice: false })
  hear({ lines: said('two', 'three', 'four'), interim: '' })
  await waitFor(() => expect(shown()).toEqual(['THREEthree', 'FOURfour']))
  expect(api.translateCaptions.mock.calls.map(([{ lines }]) => lines)).toEqual([['two', 'three'], ['four']])
  // What was translated is not shown once that was stopped.
  fireEvent.click(button('Stop translating')); expect(shown()).toEqual(['three', 'four'])
  api.translateCaptions.mockImplementationOnce(() => new Promise(() => {}))
  fireEvent.click(button('Translate')); page.unmount()
  expect(api.translateCaptions.mock.calls.at(-1)![1].aborted).toBe(true)
})

it('says why nothing is translated any more', async () => {
  await show({ captionTarget: 'ko-KR' }); hear({ step: 'listening', lines: said('one') })
  vi.useFakeTimers()
  try {
    api.translateCaptions.mockRejectedValueOnce(new Error('Limit')).mockRejectedValueOnce(new Error('Limit'))
    fireEvent.click(button('Translate')); await act(() => vi.advanceTimersByTimeAsync(2000))
    expect(screen.getByRole('alert').textContent).toBe('Limit Try again')
    fireEvent.click(button('Try again')); await act(() => vi.advanceTimersByTimeAsync(0))
    expect([screen.queryByRole('alert'), shown()]).toEqual([null, ['ONEone']])
  } finally { vi.useRealTimers() }
})

it('follows a recording that is played, and translates what comes next', async () => {
  await show({ captionTarget: 'ko-KR', captionLines: 1 }); hear({ lines: said('from before') })
  act(() => nowPlaying.set({ title: 'Weekly', lines: ['a', 'b', 'c'], index: 1 }))
  expect([shown(), within(box()).getByRole('status').textContent]).toEqual([['b'], 'Weekly'])
  fireEvent.click(button('Translate')); await waitFor(() => expect(shown()).toEqual(['Bb']))
  expect(api.translateCaptions.mock.calls[0]![0].lines).toEqual(['b', 'c'])
  act(() => nowPlaying.set({ title: 'Weekly', lines: ['a', 'b', 'c'], index: 2 })); expect(shown()).toEqual(['Cc'])
})

it('can be moved with the keys and the mouse, but never out of the window', async () => {
  await show({ captionX: 97, captionY: 50 })
  const grip = button('Move the captions')
  fireEvent.keyDown(grip, { key: 'ArrowRight' }); expect(save).toHaveBeenLastCalledWith({ captionX: 100, captionY: 50 })
  await act(async () => {})
  vi.spyOn(box(), 'getBoundingClientRect').mockReturnValue({ left: 100, top: 100, width: 224, height: 168 } as DOMRect)
  // jsdom has no PointerEvent.
  const at = (type: string, clientX: number, clientY: number) => fireEvent(grip, new MouseEvent(type, { bubbles: true, clientX, clientY }))
  at('pointerdown', 110, 110); at('pointermove', 410, 310); at('pointermove', 9999, -50)
  expect([box().style.left, box().style.top]).toEqual(['100%', '0%'])
  at('pointermove', 410, 310); at('pointerup', 410, 310)
  expect(save).toHaveBeenLastCalledWith({ captionX: 50, captionY: 50 })
})

it('changes its look', async () => {
  await show(); fireEvent.click(button('Options'))
  fireEvent.change(screen.getByRole('combobox', { name: 'Text size' }), { target: { value: '42' } })
  fireEvent.change(screen.getByRole('combobox', { name: 'Text color' }), { target: { value: 'black' } })
  expect(save.mock.calls).toEqual([[{ captionSize: 42 }], [{ captionColor: 'black' }]])
  const lines = box().querySelector<HTMLElement>('.captions-lines')!
  expect([lines.style.fontSize, lines.dataset.color]).toEqual(['42px', 'black'])
  fireEvent.click(button('Close')); expect(close).toHaveBeenCalled()
})
