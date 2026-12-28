// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { api, showWorkspace } from './api'

afterEach(() => { showWorkspace(undefined); vi.unstubAllGlobals() })

it('sends the workspace that is shown with every request, and only asks which one is open without it', async () => {
  const send = vi.fn(async (_url: string, _init: RequestInit) => new Response('{}'))
  vi.stubGlobal('fetch', send)
  const headers = () => send.mock.lastCall![1].headers
  await api.usage()
  expect(headers()).toBeUndefined()
  showWorkspace('one')
  await api.bootstrap()
  expect(headers()).toBeUndefined()
  await api.usage()
  expect(headers()).toEqual({ 'X-Solum-Workspace': 'one' })
  await api.updateSettings({})
  expect(headers()).toEqual({ 'Content-Type': 'application/json', 'X-Solum-Workspace': 'one' })
  await api.doctor()
  expect(headers()).toEqual({ 'X-Solum-Request': '1', 'X-Solum-Workspace': 'one' })
})

it('gives nobody an answer of the workspace from before', async () => {
  let answer!: (response: Response) => void
  vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>(resolve => { answer = resolve })))
  showWorkspace('one')
  const late = api.updateSettings({})
  showWorkspace('two')
  answer(new Response('{"settings":{}}'))
  await expect(late).rejects.toThrow('Solum has opened another workspace meanwhile.')
})
