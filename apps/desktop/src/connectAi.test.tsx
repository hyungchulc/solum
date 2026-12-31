// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest'
import { DEFAULT_SOLUM_SETTINGS } from '../../../packages/core/src/settings/settings'
import type { AiInstallState } from '../../../packages/core/src/onboarding/install'
import { api, apiOf, showWorkspace, type Bootstrap, type OnboardingConnections } from './api'
import { OnboardingModal } from './components/OnboardingModal'
import { WorkspaceApi } from './workspace'

const installs = { claude: { product: 'Claude Code', maker: 'Anthropic', page: 'https://example.com/claude', from: 'downloads.claude.ai', signIn: true }, codex: { product: 'Codex', maker: 'OpenAI', page: 'https://example.com/codex', from: 'releases.openai.com', signIn: true } }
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

let install: MockInstance<typeof api.installAi>, signIn: MockInstance<typeof api.signInAi>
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
  install = vi.spyOn(api, 'installAi').mockImplementation(async id => { now = { id: id as 'claude', run: 'r', step: 'download' }; return { install: { ...now } } })
  signIn = vi.spyOn(api, 'signInAi').mockImplementation(async id => { now = { id: id as 'claude', run: 'r', step: 'sign_in', installed: true }; return { install: { ...now } } })
})
afterEach(() => { cleanup(); showWorkspace(undefined); vi.useRealTimers(); vi.restoreAllMocks() })
const goes = async (next: AiInstallState, text: string) => { now = next; await act(async () => { await vi.advanceTimersByTimeAsync(1100) }); expect(await screen.findByText(text)).toBeTruthy() }

describe('Setup without an AI', () => {
  /** With more on this pretended computer than Claude and Codex. */
  const others = (installed: Record<string, boolean>) => {
    const more = (checked: boolean) => { const all = connections(checked); all.connections.clis.push(
      { id: 'opencode', name: 'OpenCode', command: 'opencode', installed: false, runnable: false, signedIn: null, note: '', install: { product: 'OpenCode', maker: 'Anomaly', page: 'https://example.com/opencode', from: 'registry.npmjs.org' } },
      { id: 'grok', name: 'Grok', command: 'grok', installed: !!installed.grok, runnable: false, signedIn: checked ? false : null, note: '', install: { product: 'Grok CLI', maker: 'xAI', page: 'https://example.com/grok', from: 'x.ai', unasked: true } },
      { id: 'cursor-agent', name: 'Cursor', command: 'cursor-agent', installed: false, runnable: false, signedIn: null, note: '', install: { product: 'Cursor CLI', maker: 'Cursor', page: 'https://example.com/cursor', unasked: true } },
    ); if (installed.opencode) all.connections.clis = all.connections.clis.filter(cli => cli.id !== 'opencode'); return all }
    vi.spyOn(api, 'onboarding').mockImplementation(async () => more(false)); vi.spyOn(api, 'onboardingSignIn').mockImplementation(async () => more(true))
  }

  it('chooses the first free model of OpenCode that needs no yes, and starts no sign-in for it', async () => {
    const has: Record<string, boolean> = {}; others(has)
    const models = [{ id: 'opencode/one', name: 'One (OpenCode)', kind: 'cli', available: true, note: '', learns: true }, { id: 'opencode/two', name: 'Two (OpenCode)', kind: 'cli', available: true, note: '' }]
    const full = () => ({ ...data(), models: [...data().models, ...(has.opencode ? models : [])] }) as Bootstrap
    vi.spyOn(api, 'bootstrap').mockImplementation(async () => full())
    const ui = () => <OnboardingModal data={full()} refresh={async () => { view.rerender(ui()) }} defaultModel="solum-local" firstRun close={() => {}} complete={() => {}}/>
    const view = render(ui())
    fireEvent.click(await screen.findByRole('button', { name: 'Install OpenCode' }))
    await screen.findByText('Getting OpenCode from Anomaly…'); has.opencode = true
    await goes({ id: 'opencode', run: 'r', step: 'done', installed: true }, 'OpenCode is ready.')
    await waitFor(() => expect((screen.getByRole('radio', { name: /^Two/ }) as HTMLInputElement).checked).toBe(true))
    expect(signIn).not.toHaveBeenCalled()
  })

  it('keeps those that Solum does not use yet apart, says so, and never chooses one', async () => {
    const has: Record<string, boolean> = {}; others(has); open()
    fireEvent.click(await screen.findByText('Others that Solum does not use yet'))
    expect(screen.getAllByText(/Solum sends nothing to it yet\./)).toHaveLength(2)
    // Cursor's page is the page of Grok Build by now, so the button does not promise Cursor alone.
    expect(screen.getByText(/Its page can lead to Grok Build now/)).toBeTruthy()
    expect(screen.getByRole('link', { name: 'Get Cursor CLI' }).getAttribute('href')).toBe('https://example.com/cursor')
    fireEvent.click(button('Install Grok CLI')); await screen.findByText('Getting Grok CLI from xAI…'); has.grok = true
    await goes({ id: 'grok', run: 'r', step: 'done', installed: true }, 'Grok CLI is installed.')
    await waitFor(() => expect(screen.queryByRole('button', { name: /Grok CLI$/ })).toBeNull())
    expect(signIn).not.toHaveBeenCalled(); expect((screen.getByRole('radio', { name: /^Solum Local/ }) as HTMLInputElement).checked).toBe(true)
  })

  it('installs one after a press on its name, goes on to the sign-in, and chooses it', async () => {
    open()
    expect(await screen.findByText(/From Anthropic, at downloads\.claude\.ai\./)).toBeTruthy()
    // Nothing is fetched before that.
    expect(install).not.toHaveBeenCalled()
    fireEvent.click(button('Install Claude Code'))
    expect(await screen.findByText('Getting Claude Code from Anthropic…')).toBeTruthy()
    expect(install).toHaveBeenCalledExactlyOnceWith('claude')
    expect(button('Install Codex').disabled).toBe(true)
    await goes({ id: 'claude', run: 'r', step: 'install' }, 'Installing Claude Code… This can take a few minutes.')
    // It goes on while another step is looked at, and Setup waits for it.
    fireEvent.click(button('Next'))
    expect(screen.getByText(/^Installing Claude Code/)).toBeTruthy(); expect(button('Finish setup').disabled).toBe(true)
    fireEvent.click(button('Back'))
    expect(signIn).not.toHaveBeenCalled()
    await goes({ id: 'claude', run: 'r', step: 'installed', installed: true }, 'Finish the sign-in in your browser. Solum goes on by itself.')
    expect(signIn).toHaveBeenCalledExactlyOnceWith('claude', 'r')
    has.claude = { installed: true, signedIn: true }
    await goes({ id: 'claude', run: 'r', step: 'done', installed: true }, 'Claude Code is ready.')
    await waitFor(() => expect(claude().checked).toBe(true))
    expect(screen.queryByRole('button', { name: 'Install Claude Code' })).toBeNull()
    fireEvent.click(button('Next')); expect(button('Finish setup').disabled).toBe(false)
  })

  it('says why it did not work, and tries again', async () => {
    open(); await screen.findByRole('button', { name: 'Install Claude Code' })
    fireEvent.click(button('Install Claude Code')); await screen.findByText('Getting Claude Code from Anthropic…')
    await goes({ id: 'claude', run: 'r', step: 'failed', problem: { key: '{maker} could not be reached. Check the connection and try again.', params: { maker: 'Anthropic' } } }, 'Anthropic could not be reached. Check the connection and try again.')
    // Its maker's page is the other way.
    expect(screen.getByRole('link', { name: 'Get Claude Code' }).getAttribute('href')).toMatch(/^https:/)
    fireEvent.click(button('Try again')); await waitFor(() => expect(install).toHaveBeenCalledTimes(2))
  })

  it('can be stopped', async () => {
    const stop = vi.spyOn(api, 'stopInstall').mockImplementation(async () => ({ install: now = { id: 'claude', run: 'r', step: 'stopped' } }))
    open(); await screen.findByRole('button', { name: 'Install Claude Code' })
    fireEvent.click(button('Install Claude Code')); fireEvent.click(await screen.findByRole('button', { name: 'Stop' }))
    expect(await screen.findByText('Stopped. What was installed by then stays.')).toBeTruthy(); expect(stop).toHaveBeenCalledOnce()
  })

  it('does not sign in after a press on Stop, although the installation has ended by then', async () => {
    let answer = () => {}
    vi.spyOn(api, 'stopInstall').mockImplementation(() => new Promise(resolve => { answer = () => resolve({ install: now = { id: 'claude', run: 'r', step: 'stopped', installed: true } }) }))
    open(); await screen.findByRole('button', { name: 'Install Claude Code' })
    fireEvent.click(button('Install Claude Code')); fireEvent.click(await screen.findByRole('button', { name: 'Stop' }))
    await goes({ id: 'claude', run: 'r', step: 'installed', installed: true }, 'Claude Code is installed.')
    await act(async () => { answer() }); await act(async () => { await vi.advanceTimersByTimeAsync(3000) })
    expect(signIn).not.toHaveBeenCalled()
  })

  it('does not go on from an installation of another window', async () => {
    open(); await screen.findByRole('button', { name: 'Install Claude Code' })
    fireEvent.click(button('Install Claude Code')); await screen.findByText('Getting Claude Code from Anthropic…')
    await goes({ id: 'claude', run: 'other', step: 'installed', installed: true }, 'Claude Code is installed.'); expect(signIn).not.toHaveBeenCalled()
  })

  it('says when one is from elsewhere', async () => {
    has.codex.installed = true
    vi.spyOn(api, 'onboardingSignIn').mockImplementation(async () => { const { connections: found } = connections(true); found.clis.forEach(cli => { if (cli.id === 'codex') cli.install = { ...cli.install!, elsewhere: true } }); return { connections: found } })
    open(); expect(await screen.findByText(/^It is on this computer from elsewhere/)).toBeTruthy()
  })

  it('only signs in to one that is here already', async () => {
    has.codex.installed = true
    open()
    fireEvent.click(await screen.findByRole('button', { name: 'Sign in to Codex' }))
    await waitFor(() => expect(signIn).toHaveBeenCalledExactlyOnceWith('codex', undefined)); expect(install).not.toHaveBeenCalled()
    await goes({ id: 'codex', run: 'r', step: 'failed', installed: true }, 'Codex is not ready yet.')
    fireEvent.click(button('Try again')); await waitFor(() => expect(signIn).toHaveBeenCalledTimes(2)); expect(install).not.toHaveBeenCalled()
  })

  it('opens no browser for an installation that ends when its window is gone', async () => {
    const view = open(); await screen.findByRole('button', { name: 'Install Claude Code' })
    fireEvent.click(button('Install Claude Code')); await screen.findByText('Getting Claude Code from Anthropic…')
    view.unmount(); now = { id: 'claude', run: 'r', step: 'installed', installed: true }; has.claude = { installed: true, signedIn: false }
    await act(async () => { await vi.advanceTimersByTimeAsync(3000) }); expect(signIn).not.toHaveBeenCalled()
    // It waits for a press in the next one.
    open(); await screen.findByRole('button', { name: 'Sign in to Claude Code' })
    await act(async () => { await vi.advanceTimersByTimeAsync(3000) }); expect(signIn).not.toHaveBeenCalled()
  })

  it('shows the page of the maker where Solum cannot fetch it', async () => {
    vi.spyOn(api, 'onboarding').mockImplementation(async () => { const { connections: found } = connections(false); found.clis.forEach(cli => { cli.install = { ...cli.install!, from: undefined } }); return { connections: found } })
    vi.spyOn(api, 'onboardingSignIn').mockImplementation(async () => { const { connections: found } = connections(true); found.clis.forEach(cli => { cli.install = { ...cli.install!, from: undefined } }); return { connections: found } })
    open()
    expect((await screen.findByRole('link', { name: 'Get Codex' })).getAttribute('href')).toBe('https://example.com/codex')
    expect(screen.queryByRole('button', { name: 'Install Codex' })).toBeNull()
  })

  it('leads to the page of the maker when the one that is here is a script that Windows cannot start', async () => {
    has.codex.installed = true
    const script = (checked: boolean) => { const all = connections(checked); all.connections.clis.forEach(cli => { cli.install = { ...cli.install!, from: undefined, ...(cli.id === 'codex' && { elsewhere: true, script: true }) }; cli.signedIn = null }); return all }
    vi.spyOn(api, 'onboarding').mockImplementation(async () => script(false)); vi.spyOn(api, 'onboardingSignIn').mockImplementation(async () => script(true))
    open(); expect(await screen.findByText(/^Codex is here only as a script, such as from npm/)).toBeTruthy()
    expect(screen.getByRole('link', { name: 'Get Codex' })).toBeTruthy(); expect(screen.queryByRole('button', { name: 'Sign in to Codex' })).toBeNull()
  })

  it('fetches the program itself beside such a script where Solum can', async () => {
    has.codex.installed = true
    const script = (checked: boolean) => { const all = connections(checked); all.connections.clis.forEach(cli => { if (cli.id === 'codex') cli.install = { ...cli.install!, elsewhere: true, script: true }; cli.signedIn = null }); return all }
    vi.spyOn(api, 'onboarding').mockImplementation(async () => script(false)); vi.spyOn(api, 'onboardingSignIn').mockImplementation(async () => script(true))
    open(); expect(await screen.findByText(/^It is here only as a script, such as from npm.*From OpenAI, at releases\.openai\.com\./)).toBeTruthy()
    fireEvent.click(button('Install Codex')); await waitFor(() => expect(install).toHaveBeenCalledWith('codex'))
  })

  it('ends the sign-in when Setup is closed, also one whose answer comes after that, but no installation', async () => {
    const stop = vi.spyOn(api, 'stopInstall').mockImplementation(async () => ({ install: now = { id: 'codex', run: 'r', step: 'stopped', installed: true } }))
    has.codex.installed = true
    const first = open(); fireEvent.click(await screen.findByRole('button', { name: 'Sign in to Codex' })); await screen.findByText(/^Finish the sign-in in your browser/)
    expect(stop).not.toHaveBeenCalled(); first.unmount(); expect(stop).toHaveBeenCalledTimes(1)

    let answer = () => {}
    signIn.mockImplementationOnce(() => new Promise(resolve => { answer = () => resolve({ install: { id: 'codex', run: 's', step: 'check' } }) }))
    const second = open(); fireEvent.click(await screen.findByRole('button', { name: 'Sign in to Codex' })); second.unmount()
    expect(stop).toHaveBeenCalledTimes(1); await act(async () => { answer() }); expect(stop).toHaveBeenCalledTimes(2)

    const third = open(); fireEvent.click(await screen.findByRole('button', { name: 'Install Claude Code' })); await screen.findByText('Getting Claude Code from Anthropic…')
    third.unmount(); await act(async () => { await vi.advanceTimersByTimeAsync(100) }); expect(stop).toHaveBeenCalledTimes(2)

    // One that was begun in Settings for another account.
    now = { id: 'codex', run: 't', step: 'sign_in', installed: true, account: 'codex@1a2b3c4d' }
    const fourth = open(); await screen.findByText(/^Finish the sign-in in your browser/); fourth.unmount()
    await act(async () => { await vi.advanceTimersByTimeAsync(100) }); expect(stop).toHaveBeenCalledTimes(2)
  })

  it('opens the browser only when somebody looks at the window, and not after a stop', async () => {
    let seen: DocumentVisibilityState = 'visible'; vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() => seen)
    open(); await screen.findByRole('button', { name: 'Install Claude Code' })
    fireEvent.click(button('Install Claude Code')); await screen.findByText('Getting Claude Code from Anthropic…')
    seen = 'hidden'
    await goes({ id: 'claude', run: 'r', step: 'installed', installed: true }, 'Claude Code is installed.'); expect(signIn).not.toHaveBeenCalled()
    seen = 'visible'; await act(async () => { document.dispatchEvent(new Event('visibilitychange')) })
    expect(signIn).toHaveBeenCalledExactlyOnceWith('claude', 'r')
  })

  it('does not go on with the installation of another workspace', async () => {
    // The window shows one workspace, and then another one, while the first one's installation ends.
    showWorkspace('one')
    const ui = (key: string) => <WorkspaceApi value={apiOf(key)}><OnboardingModal data={data()} refresh={async () => {}} defaultModel="solum-local" firstRun close={() => {}} complete={() => {}}/></WorkspaceApi>
    const view = render(ui('one'))
    fireEvent.click(await screen.findByRole('button', { name: 'Install Claude Code' }))
    await screen.findByText('Getting Claude Code from Anthropic…')
    showWorkspace('two'); view.rerender(ui('two'))
    has.claude = { installed: true, signedIn: false }
    now = { id: 'claude', run: 'r', step: 'installed', installed: true }
    await act(async () => { await vi.advanceTimersByTimeAsync(3000) })
    expect(signIn).not.toHaveBeenCalled()
    expect(screen.queryByText('Claude Code is installed.')).toBeNull()
  })

  it('goes on with one that was under way before', async () => {
    now = { id: 'claude', run: 'r', step: 'install' }
    open()
    expect(await screen.findByText(/^Installing Claude Code/)).toBeTruthy()
    has.claude = { installed: true, signedIn: true }
    await goes({ id: 'claude', run: 'r', step: 'done', installed: true }, 'Claude Code is ready.')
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

it('tells how to choose another workspace folder only where solumd is started by hand', async () => {
  const note = () => screen.queryByText(/SOLUM_WORKSPACE_DIR/, { ignore: false })
  open(); await screen.findByRole('dialog', { name: 'Setup Wizard' }); expect(note()).toBeTruthy(); cleanup()
  vi.stubEnv('DEV', false); vi.stubGlobal('__TAURI_INTERNALS__', {})
  try { open(); await screen.findByRole('dialog', { name: 'Setup Wizard' }); expect(screen.getByLabelText('Workspace directory')).toBeTruthy(); expect(note()).toBeNull() }
  finally { cleanup(); vi.unstubAllGlobals(); vi.unstubAllEnvs() }
})
