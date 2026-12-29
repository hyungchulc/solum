// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest'
import { DEFAULT_SOLUM_SETTINGS } from '../../../packages/core/src/settings/settings'
import type { AiInstallState } from '../../../packages/core/src/onboarding/install'
import { api, type Bootstrap, type OnboardingConnections } from './api'
import { OnboardingModal } from './components/OnboardingModal'

const installs = { claude: { product: 'Claude Code', maker: 'Anthropic', from: 'claude.ai' }, codex: { product: 'Codex', maker: 'OpenAI', from: 'chatgpt.com' } }
/** What this pretended computer has. */
let has: Record<'claude' | 'codex', { installed: boolean; signedIn: boolean }>, now: AiInstallState | null
const connections = (signInChecked: boolean): { connections: OnboardingConnections } => ({ connections: {
  clis: (['claude', 'codex'] as const).map(id => ({ id, name: id === 'claude' ? 'Claude' : 'Codex', command: id, installed: has[id].installed, runnable: has[id].installed, signedIn: signInChecked && has[id].installed ? has[id].signedIn : null, note: '', install: installs[id] })),
  ollama: { installed: false, running: false, modelCount: 0, note: '' }, agents: [], inboxOpen: false, signInChecked,
} })
const data = () => ({
  models: [{ id: 'solum-local', name: 'Solum Local', kind: 'local', available: true, note: '' }, ...(['claude', 'codex'] as const).map(id => ({ id, name: id === 'claude' ? 'Claude' : 'Codex', kind: 'cli', available: has[id].installed, note: '' }))],
  memoryStatuses: [], activeMemorySystem: 'memory-forest', workspaceKey: 'key', settings: structuredClone(DEFAULT_SOLUM_SETTINGS), exclusionRules: { excludeApps: [], excludeNotifications: { apps: [], keywords: [] } },
}) as unknown as Bootstrap
const button = (name: string) => screen.getByRole('button', { name }) as HTMLButtonElement
const claude = () => screen.getByRole('radio', { name: /^Claude/ }) as HTMLInputElement

let install: MockInstance<typeof api.installAi>
function open() {
  const ui = () => <OnboardingModal data={data()} refresh={async () => { view.rerender(ui()) }} defaultModel="solum-local" firstRun close={() => {}} complete={() => {}}/>
  const view = render(ui())
  return view
}
beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  has = { claude: { installed: false, signedIn: false }, codex: { installed: false, signedIn: false } }; now = null
  vi.spyOn(api, 'onboarding').mockImplementation(async () => connections(false))
  vi.spyOn(api, 'onboardingSignIn').mockImplementation(async () => connections(true))
  vi.spyOn(api, 'installState').mockImplementation(async () => ({ install: now && { ...now } }))
  install = vi.spyOn(api, 'installAi').mockImplementation(async id => { now = { id: id as 'claude', step: 'download' }; return { install: { ...now } } })
})
afterEach(() => { cleanup(); vi.useRealTimers(); vi.restoreAllMocks() })
const goes = async (next: AiInstallState, text: string) => { now = next; await act(async () => { await vi.advanceTimersByTimeAsync(1100) }); expect(await screen.findByText(text)).toBeTruthy() }

describe('Setup without an AI', () => {
  it('installs one after a press on its name, goes on to the sign-in, and chooses it', async () => {
    open()
    expect(await screen.findByText(/From Anthropic, at claude\.ai\./)).toBeTruthy()
    // Nothing is fetched before that.
    expect(install).not.toHaveBeenCalled()
    fireEvent.click(button('Install Claude Code'))
    expect(await screen.findByText('Getting the installer from Anthropic…')).toBeTruthy()
    expect(install).toHaveBeenCalledExactlyOnceWith('claude')
    expect(button('Install Codex').disabled).toBe(true)
    await goes({ id: 'claude', step: 'install' }, 'Installing Claude Code… This can take a few minutes.')
    // It goes on while another step is looked at, and Setup waits for it.
    fireEvent.click(button('Next'))
    expect(screen.getByText(/^Installing Claude Code/)).toBeTruthy(); expect(button('Finish setup').disabled).toBe(true)
    fireEvent.click(button('Back'))
    await goes({ id: 'claude', step: 'sign_in', installed: true }, 'Finish the sign-in in your browser. Solum goes on by itself.')
    has.claude = { installed: true, signedIn: true }
    await goes({ id: 'claude', step: 'done', installed: true }, 'Claude Code is ready.')
    await waitFor(() => expect(claude().checked).toBe(true))
    expect(screen.queryByRole('button', { name: 'Install Claude Code' })).toBeNull()
    fireEvent.click(button('Next')); expect(button('Finish setup').disabled).toBe(false)
  })

  it('says why it did not work, and tries again', async () => {
    open(); await screen.findByRole('button', { name: 'Install Claude Code' })
    fireEvent.click(button('Install Claude Code')); await screen.findByText('Getting the installer from Anthropic…')
    await goes({ id: 'claude', step: 'failed', problem: { key: '{maker} could not be reached. Check the connection and try again.', params: { maker: 'Anthropic' } } }, 'Anthropic could not be reached. Check the connection and try again.')
    fireEvent.click(button('Try again')); await waitFor(() => expect(install).toHaveBeenCalledTimes(2))
  })

  it('can be stopped', async () => {
    const stop = vi.spyOn(api, 'stopInstall').mockImplementation(async () => ({ install: now = { id: 'claude', step: 'stopped' } }))
    open(); await screen.findByRole('button', { name: 'Install Claude Code' })
    fireEvent.click(button('Install Claude Code')); fireEvent.click(await screen.findByRole('button', { name: 'Stop' }))
    expect(await screen.findByText('Stopped. What was installed by then stays.')).toBeTruthy(); expect(stop).toHaveBeenCalledOnce()
  })

  it('only signs in to one that is here already', async () => {
    has.codex.installed = true
    open()
    fireEvent.click(await screen.findByRole('button', { name: 'Sign in to Codex' }))
    await waitFor(() => expect(install).toHaveBeenCalledExactlyOnceWith('codex'))
  })

  it('goes on with one that was under way before', async () => {
    now = { id: 'claude', step: 'install' }
    open()
    expect(await screen.findByText(/^Installing Claude Code/)).toBeTruthy()
    has.claude = { installed: true, signedIn: true }
    await goes({ id: 'claude', step: 'done', installed: true }, 'Claude Code is ready.')
    await waitFor(() => expect(claude().checked).toBe(true))
  })
})

it('offers another AI only folded, once one is signed in', async () => {
  has.claude = { installed: true, signedIn: true }
  open()
  const title = await screen.findByText('Add another AI')
  expect(title.closest('details')!.open).toBe(false)
  expect(screen.queryByRole('region', { name: 'Connect an AI' })).toBeNull()
})
