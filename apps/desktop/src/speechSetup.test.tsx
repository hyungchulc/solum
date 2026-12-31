// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { Api } from './api'
import type { SpeechSetup as Setup } from '../../../packages/core/src/models/speechModels'
import { SpeechSetup } from './components/SpeechSetup'
import { initializeI18n } from './i18n'
import { WorkspaceApi } from './workspace'

const MB = 1e6, large = 'Whisper large-v3-turbo', small = 'Whisper small'
const setup = (more: Partial<Setup> = {}, there: string[] = [], part = 0): Setup => ({
  ready: false, program: 'found', folder: 'C:\\Users\\홍 길동\\AppData\\Local\\Programs\\whisper.cpp', freeBytes: 900 * MB,
  models: [{ id: 'large-v3-turbo-q5_0', name: large, bytes: 547 * MB, there: there.includes(large), partBytes: part }, { id: 'small-q5_1', name: small, bytes: 181 * MB, there: there.includes(small), partBytes: 0 }], ...more,
})
const downloading = (doneBytes: number) => setup({ download: { model: 'large-v3-turbo-q5_0', state: 'running', step: 'downloading', doneBytes, totalBytes: 547 * MB } })
const api = { speechSetup: vi.fn(async (): Promise<Setup | null> => null), getSpeechModel: vi.fn(async (_model: string, _bytes: number) => downloading(0)), stopSpeechModel: vi.fn(async () => setup()), removeSpeechModel: vi.fn(async (_model: string) => setup()) }
const ready = vi.fn()
const show = async (first: Setup | null, all = false) => { api.speechSetup.mockResolvedValue(first); render(<WorkspaceApi value={api as unknown as Api}><SpeechSetup ready={ready} all={all}/></WorkspaceApi>); await act(async () => {}) }
const press = (name: string | RegExp) => act(async () => { fireEvent.click(screen.getByRole('button', { name })) })
const wait = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })
const body = () => document.body.textContent
beforeEach(() => { vi.useFakeTimers(); vi.clearAllMocks(); act(() => initializeI18n().setPreference('en')) })
afterEach(() => { cleanup(); vi.useRealTimers() })

it('shows nothing where the system does it, and nothing more when both are there', async () => {
  await show(null); expect(body()).toBe(''); cleanup()
  await show(setup({ ready: true }, [large])); expect(body()).toBe(''); expect(ready).not.toHaveBeenCalled()
})
it('says where the program is to get and to put, and looks again after a press', async () => {
  await show(setup({ program: 'missing' }))
  expect(body()).toContain('unpack it into this folder: C:\\Users\\홍 길동\\AppData\\Local\\Programs\\whisper.cpp')
  expect((screen.getByRole('link') as HTMLAnchorElement).href).toBe('https://github.com/ggml-org/whisper.cpp/releases')
  api.speechSetup.mockResolvedValue(setup({ program: 'unusable' })); await press('Check again'); expect(screen.getByRole('alert').textContent).toContain('does not start or is too old')
  await wait(60_000); expect(api.speechSetup).toHaveBeenCalledTimes(2)
})
it('gets a model only after a press on the button with its size, shows how far it is, and says when all is there', async () => {
  await show(setup()); expect(body()).toContain('comes from huggingface.co'); expect(api.getSpeechModel).not.toHaveBeenCalled()
  await press(/large-v3-turbo: Download 547/); expect(api.getSpeechModel).toHaveBeenCalledExactlyOnceWith('large-v3-turbo-q5_0', 547 * MB)
  api.speechSetup.mockResolvedValue(downloading(100 * MB)); await wait(1000)
  expect(screen.getByRole('progressbar').getAttribute('value')).toBe(String(100 * MB))
  expect((screen.getByRole('button', { name: /small: Download/ }) as HTMLButtonElement).disabled).toBe(true)
  api.speechSetup.mockResolvedValue(setup({ ready: true }, [large])); await wait(1000)
  expect(ready).toHaveBeenCalledOnce(); expect(body()).toBe('')
  const looks = api.speechSetup.mock.calls.length; await wait(10_000); expect(api.speechSetup).toHaveBeenCalledTimes(looks)
})
it('can be stopped, goes on with what is left, and says why it failed', async () => {
  await show(downloading(100 * MB))
  api.stopSpeechModel.mockResolvedValue(setup({ download: { model: 'large-v3-turbo-q5_0', state: 'failed', step: 'downloading', doneBytes: 0, totalBytes: 1, error: 'Hugging Face could not be reached.', errorText: { key: '{maker} could not be reached. Check the connection and try again.', params: { maker: 'Hugging Face' } } } }, [], 100 * MB))
  await press(/Stop the download/); expect(screen.getByRole('alert').textContent).toBe('Hugging Face could not be reached. Check the connection and try again.')
  await press(/large-v3-turbo: Download 447/); expect(api.getSpeechModel).toHaveBeenCalledWith('large-v3-turbo-q5_0', 547 * MB)
})
it('has a way to delete a model in the settings, after a question', async () => {
  await show(setup({ ready: true }, [large]), true)
  await press('Delete ' + large); expect(api.removeSpeechModel).not.toHaveBeenCalled(); await press('Cancel')
  await press('Delete ' + large); await press('Remove for good'); expect(api.removeSpeechModel).toHaveBeenCalledExactlyOnceWith('large-v3-turbo-q5_0'); expect(ready).toHaveBeenCalledOnce()
})
