// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { DEFAULT_SOLUM_SETTINGS } from '../../../packages/core/src/settings/settings'
import { api, type Bootstrap } from './api'
import { HomeView } from './components/HomeView'
import { mockHome } from './homeTestFixture'
import { initializeI18n } from './i18n'

const models = [{ id: 'claude', name: 'Claude', kind: 'cli', available: true, note: '' }] as Bootstrap['models']
const data = { settings: DEFAULT_SOLUM_SETTINGS, workspaceKey: 'key', workspaceDir: '/synthetic', models, homeModels: models, evaluatedDashboards: [], records: [], savedViews: [], memoryStatuses: [] } as unknown as Bootstrap
const home = () => <HomeView data={data} refresh={async () => {}} visible picked="" defaultModel="claude" selectModel={() => {}} />
const button = (name: string) => screen.getByRole('button', { name }) as HTMLButtonElement
const access = () => button('Full access')
const field = () => screen.getByRole('textbox', { name: 'Message Solum' }) as HTMLTextAreaElement
const scope = { available: true, scopeDigest: 'a'.repeat(64), maxWorkers: 2, budget: { maxTokens: 56000, maxCostMicros: 175000 }, recipients: [{ model: 'claude/sonnet', place: { at: 'provider', name: 'Claude (personal)' } }] } as const
async function send(message: string) {
  fireEvent.change(field(), { target: { value: message } })
  await waitFor(() => expect(button('Send message').disabled).toBe(false))
  fireEvent.click(button('Send message'))
  await waitFor(() => expect(field().value).toBe(''))
}
beforeEach(() => {
  initializeI18n().setPreference('en')
  HTMLDialogElement.prototype.showModal = function () { this.open = true }
  HTMLDialogElement.prototype.close = function () { this.open = false }
})
afterEach(() => { cleanup(); vi.restoreAllMocks(); localStorage.clear() })

it('binds Full access to an explicit Home send after disclosure, leaves the draft alone and turns off in one click', async () => {
  const daemon = mockHome(), preview = vi.spyOn(api, 'previewTaskAccess').mockResolvedValue({ ...scope, recipients: [...scope.recipients] })
  const view = render(home())
  await waitFor(() => expect(access().disabled).toBe(false))
  expect(access().nextElementSibling).toBe(button('Private mode for this message'))
  expect(access().getAttribute('aria-pressed')).toBe('false')
  expect(preview).not.toHaveBeenCalled()
  await send('An ordinary question')
  expect(daemon.ask.mock.calls[0]![0]).not.toHaveProperty('taskAccess')
  fireEvent.click(access())
  expect(await screen.findByText('Claude (personal) · claude/sonnet')).toBeTruthy()
  expect(screen.getByText(/56000 tokens and USD 0.175/)).toBeTruthy()
  expect(button('Turn on Full access').disabled).toBe(true)
  fireEvent.click(button('Cancel'))
  expect(access().getAttribute('aria-pressed')).toBe('false')
  fireEvent.click(access())
  fireEvent.click(await screen.findByRole('checkbox', { name: 'I accept these estimated limits.' }))
  fireEvent.click(button('Turn on Full access'))
  expect(access().getAttribute('aria-pressed')).toBe('true')
  await send('Compare alternatives')
  expect(daemon.ask.mock.calls[1]![0].taskAccess).toEqual({ scopeDigest: scope.scopeDigest, acceptsSoftBudget: true })
  expect(JSON.stringify(daemon.save.mock.calls)).not.toContain(scope.scopeDigest)
  fireEvent.click(button('Private mode for this message'))
  await send('Private comparison')
  expect(daemon.ask.mock.calls[2]![0]).not.toHaveProperty('taskAccess')
  fireEvent.click(access())
  await send('Back to review')
  expect(daemon.ask.mock.calls[3]![0]).not.toHaveProperty('taskAccess')
  fireEvent.click(access())
  fireEvent.click(await screen.findByRole('checkbox'))
  fireEvent.click(button('Turn on Full access'))
  view.unmount()
  render(home())
  await waitFor(() => expect(access().disabled).toBe(false))
  expect(access().getAttribute('aria-pressed')).toBe('false')
})

it('offers no approval when destination discovery fails and keeps the compact model controls reachable', async () => {
  mockHome()
  vi.spyOn(api, 'previewTaskAccess').mockRejectedValue(new Error('unavailable'))
  render(home())
  await waitFor(() => expect(access().disabled).toBe(false))
  fireEvent.click(access())
  expect((await screen.findByRole('alert')).textContent).toContain('Full access is off')
  expect(screen.queryByRole('checkbox')).toBeNull()
  fireEvent.click(button('Close'))
  expect(access().getAttribute('aria-pressed')).toBe('false')
  fireEvent.click(button('Answer model'))
  expect(screen.getByRole('dialog', { name: 'Answer model' }).contains(screen.getByRole('combobox', { name: 'Chat model' }))).toBe(true)
})
